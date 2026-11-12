import sharp from 'sharp';
import exifr from 'exifr';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, PHOTO_DIR, fmtTime, fmtDate, getSettings, bad } from './db.js';
import { popcount32, isOffsite } from '../../shared/rules.js';

// ---------- 感知哈希（dHash，64 位） ----------
export async function dhash(input) {
  const px = await sharp(input).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let hex = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

// 全部历史哈希常驻内存，查重时全量扫描（百万级也只需几毫秒）
let index = null;
function loadIndex() {
  if (index) return index;
  index = new Map();
  for (const r of db.prepare('SELECT id, phash FROM photos').all()) index.set(r.id, split(r.phash));
  return index;
}
const split = (hex) => [parseInt(hex.slice(0, 8), 16), parseInt(hex.slice(8), 16)];
export function indexAdd(id, hex) {
  loadIndex().set(id, split(hex));
}
export function indexRemove(id) {
  loadIndex().delete(id);
}

/** 在全部历史照片里找最相似的一张，距离超过阈值返回 null */
export function findSimilar(hex, threshold, excludeId) {
  const [hi, lo] = split(hex);
  let best = null;
  for (const [id, h] of loadIndex()) {
    if (id === excludeId) continue;
    const d = popcount32((h[0] ^ hi) >>> 0) + popcount32((h[1] ^ lo) >>> 0);
    if (d <= threshold && (!best || d < best.dist)) best = { id, dist: d };
  }
  return best;
}

// ---------- EXIF ----------
export async function readExifTime(buffer) {
  try {
    const exif = await exifr.parse(buffer, ['DateTimeOriginal', 'CreateDate']);
    const t = exif && (exif.DateTimeOriginal || exif.CreateDate);
    const ms = t instanceof Date ? t.getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

// ---------- 水印 ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

function watermarkSvg(w, h, lines) {
  const fs_ = Math.max(13, Math.round(Math.max(w, h) / 46));
  const pad = Math.round(fs_ * 0.7);
  const lh = Math.round(fs_ * 1.45);
  const bandH = pad * 2 + lh * lines.length - Math.round(fs_ * 0.3);
  const text = lines
    .map((t, i) => `<text x="${pad}" y="${h - bandH + pad + fs_ + i * lh - Math.round(fs_ * 0.15)}" font-size="${fs_}" fill="#fff" font-weight="${i === 0 ? 700 : 400}">${esc(t)}</text>`)
    .join('');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Microsoft YaHei, PingFang SC, Noto Sans CJK SC, WenQuanYi Micro Hei, sans-serif">` +
      `<rect x="0" y="${h - bandH}" width="${w}" height="${bandH}" fill="#000" fill-opacity="0.45"/>${text}</svg>`,
  );
}

/**
 * 照片处理管线：读 EXIF → 算哈希 → 压到长边 1600 → 叠水印 → 出缩略图 → 查重 → 入库。
 * 不保留原图。opts.exifTime 仅供种子数据覆盖。
 */
export async function processPhoto(buffer, { user, material, now = Date.now(), exifTime }) {
  const s = getSettings();
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw bad('无法识别的图片文件');
  }
  if (!meta.width || !meta.height) throw bad('无法识别的图片文件');
  const shotAt = exifTime !== undefined ? exifTime : await readExifTime(buffer);
  const hash = await dhash(buffer);

  const base = sharp(buffer).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true });
  const { data, info } = await base.toBuffer({ resolveWithObject: true });
  const lines = [material.name, `${user.name} · ${fmtTime(now)}`];
  const marked = await sharp(data)
    .composite([{ input: watermarkSvg(info.width, info.height, lines), top: 0, left: 0 }])
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(marked).resize(360, 360, { fit: 'inside' }).jpeg({ quality: 72 }).toBuffer();

  const dir = fmtDate(now).slice(0, 7);
  fs.mkdirSync(path.join(PHOTO_DIR, dir), { recursive: true });
  const name = `${fmtDate(now).replace(/-/g, '')}-${crypto.randomBytes(9).toString('hex')}`;
  const file = `${dir}/${name}.jpg`;
  const thumbFile = `${dir}/${name}.t.jpg`;
  fs.writeFileSync(path.join(PHOTO_DIR, file), marked);
  fs.writeFileSync(path.join(PHOTO_DIR, thumbFile), thumb);

  const similar = findSimilar(hash, s.phash_threshold);
  const offsite = isOffsite(shotAt, now, s.offsite_minutes) ? 1 : 0;
  const id = db
    .prepare(
      `INSERT INTO photos (user_id, material_id, file, thumb, phash, exif_time, uploaded_at, similar_photo_id, similar_dist, offsite)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(user.id, material.id, file, thumbFile, hash, shotAt, now, similar?.id ?? null, similar?.dist ?? null, offsite).lastInsertRowid;
  indexAdd(Number(id), hash);
  return photoView(Number(id));
}

const url = (f) => (f ? `/photos/${f}` : null);

/** 照片及其相似照片的展示信息 */
export function photoView(id) {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
  if (!p) return null;
  const out = {
    id: p.id,
    url: p.purged ? null : url(p.file),
    thumb: p.purged ? null : url(p.thumb),
    purged: !!p.purged,
    uploadedAt: p.uploaded_at,
    exifTime: p.exif_time,
    offsite: !!p.offsite,
    similar: null,
  };
  if (p.similar_photo_id) {
    const sp = db
      .prepare(
        `SELECT p.id, p.file, p.thumb, p.purged, p.uploaded_at, u.name AS user_name, m.name AS material_name
         FROM photos p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN materials m ON m.id = p.material_id WHERE p.id = ?`,
      )
      .get(p.similar_photo_id);
    out.similar = {
      photoId: p.similar_photo_id,
      dist: p.similar_dist,
      at: sp?.uploaded_at ?? null,
      userName: sp?.user_name ?? '（已删除）',
      materialName: sp?.material_name ?? '',
      url: sp && !sp.purged ? url(sp.file) : null,
      thumb: sp && !sp.purged ? url(sp.thumb) : null,
    };
  }
  return out;
}

export function removePhotoFiles(p) {
  for (const f of [p.file, p.thumb]) {
    if (f) fs.rmSync(path.join(PHOTO_DIR, f), { force: true });
  }
}

/** 彻底删除一张照片（仅用于未提交的草稿照片） */
export function deletePhoto(id) {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
  if (!p) return;
  removePhotoFiles(p);
  db.prepare('DELETE FROM photos WHERE id = ?').run(id);
  indexRemove(id);
}

/** 清掉超过 2 天还没挂到记录上的草稿照片 */
export function cleanOrphans() {
  const rows = db.prepare('SELECT id FROM photos WHERE item_id IS NULL AND replaced = 0 AND purged = 0 AND uploaded_at < ?').all(Date.now() - 2 * 86400000);
  for (const r of rows) deletePhoto(r.id);
  return rows.length;
}

/** 过期照片：只删文件，保留哈希 */
export function expiredPhotos() {
  const cutoff = Date.now() - getSettings().photo_retain_days * 86400000;
  return db.prepare('SELECT id, file, thumb FROM photos WHERE purged = 0 AND uploaded_at < ?').all(cutoff);
}

export function purgeExpired() {
  const rows = expiredPhotos();
  for (const p of rows) removePhotoFiles(p);
  const upd = db.prepare('UPDATE photos SET purged = 1, file = NULL, thumb = NULL WHERE id = ?');
  db.transaction(() => rows.forEach((p) => upd.run(p.id)))();
  return rows.length;
}
