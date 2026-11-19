import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, PHOTO_DIR, fmtTime, fmtDate, getSettings, bad, OFFLINE_AFTER } from './db.js';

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
 * 照片处理管线：压到长边 1600 → 叠水印 → 出缩略图 → 入库。不保留原图。
 * takenAt：拍照时间（已按手机钟偏差校正）；水印写拍照时间，收到时已经过了 2 分钟以上的标“离线”。
 */
export async function processPhoto(buffer, { user, material, now = Date.now(), takenAt = now, clientId = null }) {
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw bad('无法识别的图片文件');
  }
  if (!meta.width || !meta.height) throw bad('无法识别的图片文件');

  const base = sharp(buffer).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true });
  const { data, info } = await base.toBuffer({ resolveWithObject: true });
  const lines = [material.name, `${user.name} · ${fmtTime(takenAt)}${now - takenAt > OFFLINE_AFTER ? ' 离线' : ''}`];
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

  const id = db
    .prepare('INSERT INTO photos (user_id, material_id, file, thumb, uploaded_at, taken_at, client_id) VALUES (?,?,?,?,?,?,?)')
    .run(user.id, material.id, file, thumbFile, now, takenAt, clientId).lastInsertRowid;
  return photoView(Number(id));
}

const url = (f) => (f ? `/photos/${f}` : null);

export function photoView(id) {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
  if (!p) return null;
  return { id: p.id, url: p.purged ? null : url(p.file), thumb: p.purged ? null : url(p.thumb), purged: !!p.purged, uploadedAt: p.uploaded_at };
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
}

/** 清掉超过 2 天还没挂到记录上的草稿照片 */
export function cleanOrphans() {
  const rows = db.prepare('SELECT id FROM photos WHERE item_id IS NULL AND replaced = 0 AND purged = 0 AND uploaded_at < ?').all(Date.now() - 2 * 86400000);
  for (const r of rows) deletePhoto(r.id);
  return rows.length;
}

/** 过期照片：只删文件，记录保留 */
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
