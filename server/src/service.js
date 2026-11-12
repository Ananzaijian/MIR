// 巡检的核心业务：提交、撤回、重新提交、明细视图。路由和种子数据共用。
import { db, audit, bad, dayStart, getSettings, HttpError } from './db.js';
import { photoView, deletePhoto } from './photos.js';
import { detectCopy } from '../../shared/rules.js';

/** “有效记录”的条件：巡检未撤回，且该条未被驳回 */
export const VALID = `ins.status = 'submitted' AND it.review_status != 'rejected'`;

export const MATERIAL_COLS = `m.id, m.code, m.name, m.spec, m.unit, m.remark, m.shelf_level_id AS levelId, sl.code AS location`;
export const MATERIAL_FROM = `materials m LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id`;

/** 该物料上一次有效登记的数量 */
export function prevQty(materialId, excludeInspectionId = 0) {
  const r = db
    .prepare(
      `SELECT it.qty FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
       WHERE it.material_id = ? AND ins.id != ? AND ${VALID} ORDER BY ins.submitted_at DESC, it.id DESC LIMIT 1`,
    )
    .get(materialId, excludeInspectionId);
  return r ? r.qty : null;
}

function checkQty(q) {
  const n = Number(q);
  if (q === '' || q == null || !Number.isFinite(n) || n < 0) throw bad('数量必须是不小于 0 的数字');
  return n;
}

function loadPhotos(user, photoIds, allowInspectionId) {
  if (!Array.isArray(photoIds) || photoIds.length < 1 || photoIds.length > 3) throw bad('每条记录需要 1～3 张照片');
  if (new Set(photoIds).size !== photoIds.length) throw bad('照片重复');
  return photoIds.map((pid) => {
    const p = db
      .prepare(`SELECT p.*, it.inspection_id FROM photos p LEFT JOIN inspection_items it ON it.id = p.item_id WHERE p.id = ?`)
      .get(pid);
    if (!p || p.user_id !== user.id || p.replaced || p.purged) throw bad('照片不存在或已失效，请重新拍照');
    if (p.item_id && p.inspection_id !== allowInspectionId) throw bad('照片已用于其他记录，请重新拍照');
    return p;
  });
}

const flagsOf = (photos) => ({
  dup: photos.some((p) => p.similar_photo_id) ? 1 : 0,
  offsite: photos.some((p) => p.offsite) ? 1 : 0,
});

/**
 * 提交一次巡检。payload = { startedAt, items: [{ materialId, qty, photoIds }], replaceId? }
 * replaceId：当天撤回后重新提交，覆盖原巡检。
 */
export function submitInspection(user, payload, now = Date.now()) {
  const items = payload?.items;
  if (!Array.isArray(items) || !items.length) throw bad('至少登记一条物料');
  if (new Set(items.map((i) => i.materialId)).size !== items.length) throw bad('同一次巡检里物料不能重复');
  const s = getSettings();
  const stale = [];

  const result = db.transaction(() => {
    let inspId = 0;
    if (payload.replaceId) {
      const old = db.prepare('SELECT * FROM inspections WHERE id = ?').get(payload.replaceId);
      if (!old || old.user_id !== user.id) throw new HttpError(404, '巡检不存在');
      if (old.status !== 'withdrawn') throw bad('只有已撤回的巡检才能重新提交');
      if (dayStart(old.submitted_at) !== dayStart(now)) throw bad('已过当天，不能重新提交');
      inspId = old.id;
    }
    const prepared = items.map((it) => {
      const m = db.prepare('SELECT id, name FROM materials WHERE id = ? AND deleted = 0').get(it.materialId);
      if (!m) throw bad('物料不存在或已删除');
      return { m, qty: checkQty(it.qty), photos: loadPhotos(user, it.photoIds, inspId || -1) };
    });

    if (inspId) {
      const before = db.prepare('SELECT id, material_id, qty, review_status FROM inspection_items WHERE inspection_id = ?').all(inspId);
      const keep = new Set(prepared.flatMap((p) => p.photos.map((x) => x.id)));
      for (const r of db.prepare('SELECT p.id FROM photos p JOIN inspection_items it ON it.id = p.item_id WHERE it.inspection_id = ?').all(inspId)) {
        if (!keep.has(r.id)) stale.push(r.id);
      }
      db.prepare('DELETE FROM inspection_items WHERE inspection_id = ?').run(inspId);
      db.prepare(`UPDATE inspections SET status = 'submitted', submitted_at = ?, copy_flag = 0, copy_same = 0, copy_review = NULL, copy_reason = NULL WHERE id = ?`).run(now, inspId);
      audit(user.id, 'resubmit', 'inspection', inspId, { before });
    } else {
      inspId = Number(
        db.prepare('INSERT INTO inspections (user_id, started_at, submitted_at) VALUES (?,?,?)').run(user.id, Math.min(Number(payload.startedAt) || now, now), now).lastInsertRowid,
      );
      audit(user.id, 'submit', 'inspection', inspId, { items: items.length });
    }

    const insItem = db.prepare(
      `INSERT INTO inspection_items (inspection_id, material_id, qty, prev_qty, review_status, flag_dup, flag_offsite, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
    );
    const attach = db.prepare('UPDATE photos SET item_id = ?, material_id = ? WHERE id = ?');
    let suspects = 0;
    const forCopy = [];
    for (const p of prepared) {
      const prev = prevQty(p.m.id, inspId);
      const f = flagsOf(p.photos);
      const suspect = f.dup || f.offsite;
      if (suspect) suspects++;
      const itemId = insItem.run(inspId, p.m.id, p.qty, prev, suspect ? 'suspect' : 'normal', f.dup, f.offsite, now).lastInsertRowid;
      for (const ph of p.photos) attach.run(itemId, p.m.id, ph.id);
      forCopy.push({ qty: p.qty, prevQty: prev });
    }
    const copy = detectCopy(forCopy, s.copy_ratio, s.copy_min_items);
    if (copy.flagged) {
      db.prepare(`UPDATE inspections SET copy_flag = 1, copy_same = ?, copy_review = 'pending' WHERE id = ?`).run(copy.same, inspId);
    }
    return { id: inspId, suspects, copy };
  })();

  for (const pid of stale) deletePhoto(pid);
  return result;
}

/** 当天撤回整次巡检 */
export function withdrawInspection(user, id, now = Date.now()) {
  const ins = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
  if (!ins || ins.user_id !== user.id) throw new HttpError(404, '巡检不存在');
  if (ins.status !== 'submitted') throw bad('该巡检已撤回');
  if (dayStart(ins.submitted_at) !== dayStart(now)) throw bad('已过当天，巡检已锁定，不能撤回');
  db.prepare(`UPDATE inspections SET status = 'withdrawn' WHERE id = ?`).run(id);
  audit(user.id, 'withdraw', 'inspection', id, null);
}

/** 被驳回的记录重新提交（换数量和照片） */
export function resubmitItem(user, itemId, payload, now = Date.now()) {
  return db.transaction(() => {
    const it = db
      .prepare(`SELECT it.*, ins.user_id, ins.status AS ins_status FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE it.id = ?`)
      .get(itemId);
    if (!it || it.user_id !== user.id) throw new HttpError(404, '记录不存在');
    if (it.review_status !== 'rejected' || it.ins_status !== 'submitted') throw bad('只有被驳回的记录才能重新提交');
    const qty = checkQty(payload?.qty);
    const photos = loadPhotos(user, payload?.photoIds, -1);
    const oldPhotos = db.prepare('SELECT id FROM photos WHERE item_id = ? AND replaced = 0').all(itemId).map((p) => p.id);
    db.prepare('UPDATE photos SET replaced = 1 WHERE item_id = ? AND replaced = 0').run(itemId);
    for (const p of photos) db.prepare('UPDATE photos SET item_id = ?, material_id = ? WHERE id = ?').run(itemId, it.material_id, p.id);
    const f = flagsOf(photos);
    const status = f.dup || f.offsite ? 'suspect' : 'normal';
    db.prepare(
      `UPDATE inspection_items SET qty = ?, review_status = ?, flag_dup = ?, flag_offsite = ?, reject_reason = NULL, reviewed_by = NULL, reviewed_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(qty, status, f.dup, f.offsite, now, itemId);
    audit(user.id, 'resubmit', 'item', itemId, { before: { qty: it.qty, photos: oldPhotos, reason: it.reject_reason }, after: { qty, photos: photos.map((p) => p.id) } });
    return { id: itemId, reviewStatus: status };
  })();
}

export function itemPhotos(itemId, includeReplaced = false) {
  return db
    .prepare(`SELECT id FROM photos WHERE item_id = ? ${includeReplaced ? '' : 'AND replaced = 0'} ORDER BY id`)
    .all(itemId)
    .map((r) => photoView(r.id));
}

function inspectionHead(ins, now) {
  const today = dayStart(ins.submitted_at) === dayStart(now);
  return {
    id: ins.id,
    userId: ins.user_id,
    userName: ins.user_name,
    startedAt: ins.started_at,
    submittedAt: ins.submitted_at,
    status: ins.status === 'withdrawn' ? 'withdrawn' : today ? 'submitted' : 'locked',
    canWithdraw: ins.status === 'submitted' && today,
    canResubmit: ins.status === 'withdrawn' && today,
    copyFlag: !!ins.copy_flag,
    copySame: ins.copy_same,
    copyReview: ins.copy_review,
    copyReason: ins.copy_reason,
  };
}

export function inspectionDetail(id, now = Date.now()) {
  // 在函数里准备语句：模块加载时表可能还没建好
  const prevStmt = db.prepare(
    `SELECT ins.submitted_at AS at, u.name AS userName
     FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
     WHERE it.material_id = ? AND ins.id != ? AND ins.submitted_at <= ? AND ${VALID}
     ORDER BY ins.submitted_at DESC, it.id DESC LIMIT 1`,
  );
  const ins = db.prepare('SELECT ins.*, u.name AS user_name FROM inspections ins JOIN users u ON u.id = ins.user_id WHERE ins.id = ?').get(id);
  if (!ins) return null;
  const items = db
    .prepare(
      `SELECT it.id, it.qty, it.prev_qty AS prevQty, it.review_status AS reviewStatus, it.flag_dup AS flagDup, it.flag_offsite AS flagOffsite,
              it.reject_reason AS rejectReason, ${MATERIAL_COLS.replace('m.id,', 'm.id AS materialId,')}
       FROM inspection_items it JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
       WHERE it.inspection_id = ? ORDER BY it.id`,
    )
    .all(id)
    .map((it) => {
      // 上一次有效登记的时间和登记人（看“数量疑似照抄”时用）
      const prev = prevStmt.get(it.materialId, id, ins.submitted_at);
      return { ...it, flagDup: !!it.flagDup, flagOffsite: !!it.flagOffsite, prevAt: prev?.at ?? null, prevUser: prev?.userName ?? null, photos: itemPhotos(it.id) };
    });
  return { ...inspectionHead(ins, now), items };
}

/** 我的巡检记录（分页），附带首页要用的两个汇总数 */
export function myInspections(userId, { page = 1, size = 10 } = {}, now = Date.now()) {
  size = Math.min(50, Math.max(1, Math.round(Number(size)) || 10));
  page = Math.max(1, Math.round(Number(page)) || 1);
  const total = db.prepare('SELECT COUNT(*) AS n FROM inspections WHERE user_id = ?').get(userId).n;
  const sum = db
    .prepare(
      `SELECT COALESCE(SUM(ins.submitted_at >= ?), 0) AS todayItems, COALESCE(SUM(it.review_status = 'rejected'), 0) AS rejected
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.user_id = ? AND ins.status = 'submitted'`,
    )
    .get(dayStart(now), userId);
  const rows = db
    .prepare(
      `SELECT ins.*, u.name AS user_name,
        (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id) AS n,
        (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id AND it.review_status = 'rejected') AS rejected,
        (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id AND it.review_status = 'suspect') AS suspect
       FROM inspections ins JOIN users u ON u.id = ins.user_id WHERE ins.user_id = ? ORDER BY ins.submitted_at DESC, ins.id DESC LIMIT ? OFFSET ?`,
    )
    .all(userId, size, (page - 1) * size)
    .map((r) => ({ ...inspectionHead(r, now), count: r.n, rejected: r.rejected, suspect: r.suspect }));
  return { total, page, size, rows, todayItems: sum.todayItems, rejected: sum.rejected };
}

/** 每种物料的最新有效数量和上一次数量 */
export function currentRows() {
  return db
    .prepare(
      `WITH v AS (
         SELECT it.material_id, it.qty, ins.submitted_at, u.name AS user_name,
                ROW_NUMBER() OVER (PARTITION BY it.material_id ORDER BY ins.submitted_at DESC, it.id DESC) AS rn
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
         WHERE ${VALID}
       )
       SELECT ${MATERIAL_COLS}, a.qty AS qty, a.submitted_at AS lastAt, a.user_name AS lastUser, b.qty AS prevQty,
              (SELECT COUNT(*) FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
               WHERE it.material_id = m.id AND ins.status = 'submitted' AND it.review_status = 'suspect') AS pending
       FROM ${MATERIAL_FROM}
       LEFT JOIN v a ON a.material_id = m.id AND a.rn = 1
       LEFT JOIN v b ON b.material_id = m.id AND b.rn = 2
       WHERE m.deleted = 0 ORDER BY sl.code IS NULL, sl.code, m.code`,
    )
    .all()
    .map((r) => ({ ...r, delta: r.qty != null && r.prevQty != null ? r.qty - r.prevQty : null }));
}
