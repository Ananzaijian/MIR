// 巡检的核心业务：提交、撤回、驳回、重交、自动结案、明细视图。路由、种子数据和测试共用。
import { db, audit, bad, dayStart, getSettings, HttpError, OFFLINE_AFTER } from './db.js';
import { photoView, deletePhoto } from './photos.js';
import { materialStatus, levelStatus } from '../../shared/rules.js';
import { CATEGORY_COLS, CATEGORY_JOIN } from './categories.js';

/** “有效记录”的条件：巡检未撤回，且该条没被驳回过（驳回待重交、已重交、已被覆盖的都作废） */
export const VALID = `ins.status = 'submitted' AND it.status = 'normal'`;
/** “待重交”的条件 */
export const PENDING = `ins.status = 'submitted' AND it.status = 'rejected'`;

export const MATERIAL_COLS = `m.id, m.code, m.name, m.spec, m.unit, m.remark, m.shelf_level_id AS levelId, sl.code AS location, lsh.name AS locationName, ${CATEGORY_COLS}`;
export const MATERIAL_FROM = `materials m LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id LEFT JOIN shelves lsh ON lsh.id = sl.shelf_id ${CATEGORY_JOIN}`;

/** 该物料在 before（巡检时间）及以前、上一次有效登记的数量 */
export function prevQty(materialId, excludeInspectionId = 0, before = Number.MAX_SAFE_INTEGER) {
  const r = db
    .prepare(
      `SELECT it.qty FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
       WHERE it.material_id = ? AND ins.id != ? AND ins.submitted_at <= ? AND ${VALID} ORDER BY ins.submitted_at DESC, it.id DESC LIMIT 1`,
    )
    .get(materialId, excludeInspectionId, before);
  return r ? r.qty : null;
}

/** 离线记录晚到、插在别人更晚的记录前面时：那条更晚记录的“上次数量”改成这条 */
function relinkNext(materialId, inspectionId, at, qty) {
  const next = db
    .prepare(
      `SELECT it.id FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
       WHERE it.material_id = ? AND ins.id != ? AND ins.submitted_at > ? AND ${VALID} ORDER BY ins.submitted_at, it.id LIMIT 1`,
    )
    .get(materialId, inspectionId, at);
  if (next) db.prepare('UPDATE inspection_items SET prev_qty = ? WHERE id = ?').run(qty, next.id);
}

/**
 * 手机上记的时间换成服务器时间。clientNow 是手机发这个请求时的时钟：它和服务器时间的差当作手机钟的偏差，
 * 手机上记的时间都减掉偏差；结果不晚于服务器现在。没传 clientNow 就当没有偏差。
 */
export function clientClock(clientNow, now = Date.now()) {
  const n = Number(clientNow);
  const skew = Number.isFinite(n) && n > 0 ? Math.round(n - now) : 0;
  const fix = (t, fallback = now) => {
    const x = Number(t);
    return Number.isFinite(x) && x > 0 ? Math.min(now, Math.round(x - skew)) : fallback;
  };
  return { skew, fix };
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

/**
 * 自动结案：被驳回、还没重交的记录，如果同一物料有一条更晚的有效记录（不管是谁登记的），
 * 就标为“已由他人覆盖”，不用再重交。驳回时、以及每次产生新的有效记录时调用。
 */
export function autoClose(materialIds, now = Date.now()) {
  const ids = [...new Set(materialIds)].filter(Boolean);
  if (!ids.length) return 0;
  return db
    .prepare(
      `UPDATE inspection_items SET status = 'covered', closed_at = ?, updated_at = ?
       WHERE status = 'rejected' AND material_id IN (${ids.map(() => '?').join(',')}) AND EXISTS (
         SELECT 1 FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
         WHERE it.material_id = inspection_items.material_id AND ${VALID}
           AND ins.submitted_at > (SELECT o.submitted_at FROM inspections o WHERE o.id = inspection_items.inspection_id))`,
    )
    .run(now, now, ...ids).changes;
}

/**
 * autoClose 的反操作：覆盖它的记录没了（被撤回）之后，“已由他人覆盖”的记录如果不再有更晚的有效记录，恢复为待重交。
 * 物料已删除的不恢复（那种是删物料时结的案）。
 */
export function reopenCovered(materialIds, now = Date.now()) {
  const ids = [...new Set(materialIds)].filter(Boolean);
  if (!ids.length) return 0;
  return db
    .prepare(
      `UPDATE inspection_items SET status = 'rejected', closed_at = NULL, updated_at = ?
       WHERE status = 'covered' AND material_id IN (${ids.map(() => '?').join(',')})
         AND EXISTS (SELECT 1 FROM materials m WHERE m.id = inspection_items.material_id AND m.deleted = 0)
         AND NOT EXISTS (
           SELECT 1 FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
           WHERE it.material_id = inspection_items.material_id AND ${VALID}
             AND ins.submitted_at > (SELECT o.submitted_at FROM inspections o WHERE o.id = inspection_items.inspection_id))`,
    )
    .run(now, ...ids).changes;
}

/**
 * 提交一次巡检。payload = { clientId, clientNow, startedAt, submittedAt, items: [{ materialId, qty, at, photoIds }], replaceId? }
 * - 手机端先存本地、有网再传（可能隔了几个小时）：巡检时间用手机上的 submittedAt（按 clientNow 校正手机钟偏差），
 *   服务器收到的时间另记；同一个 clientId 重复提交（断网重试）只入库一次。
 * - 物料在这期间被删除的，那条跳过，在 skipped 里返回；其余照常入库。
 * replaceId：当天撤回后重新提交，覆盖原巡检。
 */
export function submitInspection(user, payload, now = Date.now()) {
  const items = payload?.items;
  if (!Array.isArray(items) || !items.length) throw bad('至少登记一条物料');
  if (new Set(items.map((i) => i.materialId)).size !== items.length) throw bad('同一次巡检里物料不能重复');
  const clientId = payload.clientId ? String(payload.clientId).slice(0, 64) : null;
  if (clientId) {
    const dup = db.prepare('SELECT id FROM inspections WHERE user_id = ? AND client_id = ?').get(user.id, clientId);
    if (dup) return { id: dup.id, count: db.prepare('SELECT COUNT(*) AS n FROM inspection_items WHERE inspection_id = ?').get(dup.id).n, covered: 0, skipped: [], duplicate: true };
  }
  const clock = clientClock(payload.clientNow, now);
  const at = clock.fix(payload.submittedAt);
  const startedAt = Math.min(clock.fix(payload.startedAt, at), at);
  const offline = now - at > OFFLINE_AFTER ? 1 : 0;
  const stale = [];
  const skipped = [];

  const result = db.transaction(() => {
    let inspId = 0;
    if (payload.replaceId) {
      const old = db.prepare('SELECT * FROM inspections WHERE id = ?').get(payload.replaceId);
      if (!old || old.user_id !== user.id) throw new HttpError(404, '巡检不存在');
      if (old.status !== 'withdrawn') throw bad('只有已撤回的巡检才能重新提交');
      if (dayStart(old.submitted_at) !== dayStart(now)) throw bad('已过当天，不能重新提交');
      inspId = old.id;
    }
    const prepared = items
      .map((it) => {
        const m = db.prepare('SELECT id, name FROM materials WHERE id = ? AND deleted = 0').get(it.materialId);
        if (!m) {
          skipped.push({ materialId: Number(it.materialId) || null, reason: '物料已在系统里删除' });
          return null;
        }
        return { m, qty: checkQty(it.qty), at: Math.min(clock.fix(it.at, at), at), photos: loadPhotos(user, it.photoIds, inspId || -1) };
      })
      .filter(Boolean);
    if (!prepared.length) return { id: null, count: 0, covered: 0 };

    if (inspId) {
      const before = db.prepare('SELECT id, material_id, qty FROM inspection_items WHERE inspection_id = ?').all(inspId);
      const keep = new Set(prepared.flatMap((p) => p.photos.map((x) => x.id)));
      for (const r of db.prepare('SELECT p.id FROM photos p JOIN inspection_items it ON it.id = p.item_id WHERE it.inspection_id = ?').all(inspId)) {
        if (!keep.has(r.id)) stale.push(r.id);
      }
      db.prepare('DELETE FROM inspection_items WHERE inspection_id = ?').run(inspId);
      db.prepare(`UPDATE inspections SET status = 'submitted', submitted_at = ?, received_at = ?, clock_skew = ?, offline = ?, client_id = ? WHERE id = ?`).run(at, now, clock.skew, offline, clientId, inspId);
      audit(user.id, 'resubmit', 'inspection', inspId, { before });
    } else {
      inspId = Number(
        db
          .prepare('INSERT INTO inspections (user_id, started_at, submitted_at, received_at, client_id, clock_skew, offline) VALUES (?,?,?,?,?,?,?)')
          .run(user.id, startedAt, at, now, clientId, clock.skew, offline).lastInsertRowid,
      );
      audit(user.id, 'submit', 'inspection', inspId, { items: prepared.length, ...(offline ? { offline: true } : {}), ...(skipped.length ? { skipped: skipped.length } : {}) });
    }

    const insItem = db.prepare(`INSERT INTO inspection_items (inspection_id, material_id, qty, prev_qty, updated_at, at) VALUES (?,?,?,?,?,?)`);
    const attach = db.prepare('UPDATE photos SET item_id = ?, material_id = ? WHERE id = ?');
    for (const p of prepared) {
      const itemId = insItem.run(inspId, p.m.id, p.qty, prevQty(p.m.id, inspId, at), now, p.at).lastInsertRowid;
      for (const ph of p.photos) attach.run(itemId, p.m.id, ph.id);
      relinkNext(p.m.id, inspId, at, p.qty);
    }
    const covered = autoClose(prepared.map((p) => p.m.id), now);
    return { id: inspId, count: prepared.length, covered };
  })();

  for (const pid of stale) deletePhoto(pid);
  return { ...result, skipped };
}

/** 这次巡检里有没有被驳回过的记录，或者本身是重交产生的记录（这两种都不能撤回） */
function withdrawBlock(inspectionId) {
  if (db.prepare(`SELECT 1 FROM inspection_items WHERE inspection_id = ? AND status != 'normal' LIMIT 1`).get(inspectionId)) {
    return '这次巡检里有被驳回的记录，不能整次撤回；请直接重交被驳回的那条';
  }
  if (
    db
      .prepare(`SELECT 1 FROM inspection_items o JOIN inspection_items n ON n.id = o.resubmit_item_id WHERE n.inspection_id = ? LIMIT 1`)
      .get(inspectionId)
  ) {
    return '这是驳回后重交的记录，不能撤回';
  }
  return '';
}

/** 当天撤回整次巡检 */
export function withdrawInspection(user, id, now = Date.now()) {
  const ins = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
  if (!ins || ins.user_id !== user.id) throw new HttpError(404, '巡检不存在');
  if (ins.status !== 'submitted') throw bad('该巡检已撤回');
  if (dayStart(ins.submitted_at) !== dayStart(now)) throw bad('已过当天，巡检已锁定，不能撤回');
  const block = withdrawBlock(id);
  if (block) throw bad(block);
  db.transaction(() => {
    db.prepare(`UPDATE inspections SET status = 'withdrawn' WHERE id = ?`).run(id);
    // 这次巡检如果覆盖过别人的驳回记录，撤回后那些记录要重新变回待重交
    const reopened = reopenCovered(db.prepare('SELECT material_id FROM inspection_items WHERE inspection_id = ?').all(id).map((r) => r.material_id), now);
    audit(user.id, 'withdraw', 'inspection', id, reopened ? { reopened } : null);
  })();
}

/**
 * 管理员驳回记录（单条或批量），必须填原因。被驳回的记录作废。
 * 已经有更晚有效记录的，或者物料已经删除的，当场结案，不用重交。返回 { rejected, covered, skipped }。
 */
export function rejectItems(admin, itemIds, reason, now = Date.now()) {
  const why = String(reason || '').trim();
  if (!why) throw bad('请填写驳回原因');
  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [itemIds]).map(Number))].filter(Number.isInteger);
  if (!ids.length) throw bad('请选择要驳回的记录');
  if (ids.length > 500) throw bad('一次最多驳回 500 条');
  return db.transaction(() => {
    const get = db.prepare(
      `SELECT it.id, it.material_id, it.status, ins.status AS ins_status, m.deleted
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN materials m ON m.id = it.material_id WHERE it.id = ?`,
    );
    const close = db.prepare(`UPDATE inspection_items SET status = 'covered', closed_at = ? WHERE id = ?`);
    const upd = db.prepare(`UPDATE inspection_items SET status = 'rejected', reject_reason = ?, rejected_by = ?, rejected_at = ?, updated_at = ? WHERE id = ?`);
    const mats = [];
    let rejected = 0;
    let skipped = 0;
    let gone = 0;
    for (const id of ids) {
      const it = get.get(id);
      if (!it) throw new HttpError(404, '记录不存在');
      if (it.status !== 'normal' || it.ins_status !== 'submitted') {
        skipped++; // 已经驳回过，或者巡检已撤回
        continue;
      }
      upd.run(why, admin.id, now, now, id);
      audit(admin.id, 'reject', 'item', id, { reason: why });
      rejected++;
      if (it.deleted) {
        close.run(now, id); // 物料已删除，没法重交
        gone++;
      } else mats.push(it.material_id);
    }
    if (!rejected) throw bad('选中的记录都已经驳回过了，或者巡检已撤回');
    return { rejected, skipped, covered: gone + autoClose(mats, now) };
  })();
}

/** 撤销驳回：只有还在“待重交”的记录可以撤销，恢复为正常 */
export function unrejectItem(admin, itemId, now = Date.now()) {
  return db.transaction(() => {
    const it = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(itemId);
    if (!it) throw new HttpError(404, '记录不存在');
    if (it.status !== 'rejected') throw bad('只有待重交的记录才能撤销驳回');
    db.prepare(`UPDATE inspection_items SET status = 'normal', reject_reason = NULL, rejected_by = NULL, rejected_at = NULL, updated_at = ? WHERE id = ?`).run(now, itemId);
    audit(admin.id, 'unreject', 'item', itemId, { reason: it.reject_reason });
    autoClose([it.material_id], now); // 它恢复有效后，可能覆盖更早的驳回记录
    return { ok: true };
  })();
}

/**
 * 重交被驳回的记录：重新填数量、重新拍照，不限当天。
 * 重交按重交时间算一次新的巡检；原记录标为“已重交”并关联到新记录。
 */
export function resubmitItem(user, itemId, payload, now = Date.now()) {
  return db.transaction(() => {
    const it = db
      .prepare(`SELECT it.*, ins.user_id, ins.status AS ins_status FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE it.id = ?`)
      .get(itemId);
    if (!it || it.user_id !== user.id) throw new HttpError(404, '记录不存在');
    if (it.status !== 'rejected' || it.ins_status !== 'submitted') throw bad('这条记录不需要重交（可能已经重交，或已由他人巡检覆盖）');
    if (!db.prepare('SELECT 1 FROM materials WHERE id = ? AND deleted = 0').get(it.material_id)) throw bad('物料已删除，不用重交了');
    const qty = checkQty(payload?.qty);
    const photos = loadPhotos(user, payload?.photoIds, -1);
    const inspId = Number(db.prepare('INSERT INTO inspections (user_id, started_at, submitted_at, received_at) VALUES (?,?,?,?)').run(user.id, now, now, now).lastInsertRowid);
    const newId = Number(
      db
        .prepare(`INSERT INTO inspection_items (inspection_id, material_id, qty, prev_qty, updated_at, at) VALUES (?,?,?,?,?,?)`)
        .run(inspId, it.material_id, qty, prevQty(it.material_id, inspId), now, now).lastInsertRowid,
    );
    for (const p of photos) db.prepare('UPDATE photos SET item_id = ?, material_id = ? WHERE id = ?').run(newId, it.material_id, p.id);
    db.prepare(`UPDATE inspection_items SET status = 'resubmitted', resubmit_item_id = ?, closed_at = ?, updated_at = ? WHERE id = ?`).run(newId, now, now, itemId);
    audit(user.id, 'resubmit', 'item', itemId, { before: { qty: it.qty, reason: it.reject_reason }, after: { itemId: newId, inspectionId: inspId, qty } });
    autoClose([it.material_id], now); // 同一物料上别人更早的驳回记录也随之结案
    return { id: newId, inspectionId: inspId };
  })();
}

export function itemPhotos(itemId) {
  return db
    .prepare(`SELECT id FROM photos WHERE item_id = ? AND replaced = 0 ORDER BY id`)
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
  };
}

const ITEM_COLS = `it.id, it.inspection_id AS inspectionId, it.qty, it.prev_qty AS prevQty, it.status, it.reject_reason AS rejectReason,
  it.rejected_at AS rejectedAt, it.closed_at AS closedAt, it.resubmit_item_id AS resubmitItemId,
  m.id AS materialId, m.code, m.name, m.spec, m.unit, sl.code AS location`;

export function inspectionDetail(id, now = Date.now()) {
  const ins = db.prepare('SELECT ins.*, u.name AS user_name FROM inspections ins JOIN users u ON u.id = ins.user_id WHERE ins.id = ?').get(id);
  if (!ins) return null;
  const items = db
    .prepare(
      `SELECT ${ITEM_COLS},
         (SELECT n.inspection_id FROM inspection_items n WHERE n.id = it.resubmit_item_id) AS resubmitInspectionId,
         (SELECT o.id FROM inspection_items o WHERE o.resubmit_item_id = it.id) AS resubmitOf
       FROM inspection_items it JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
       WHERE it.inspection_id = ? ORDER BY it.id`,
    )
    .all(id)
    .map((it) => ({ ...it, photos: itemPhotos(it.id) }));
  const head = inspectionHead(ins, now);
  const block = head.canWithdraw ? withdrawBlock(id) : '';
  return { ...head, canWithdraw: head.canWithdraw && !block, withdrawBlock: block, items };
}

/** 我的巡检记录（分页），附带首页要用的两个汇总数 */
export function myInspections(userId, { page = 1, size = 10 } = {}, now = Date.now()) {
  size = Math.min(50, Math.max(1, Math.round(Number(size)) || 10));
  page = Math.max(1, Math.round(Number(page)) || 1);
  const total = db.prepare('SELECT COUNT(*) AS n FROM inspections WHERE user_id = ?').get(userId).n;
  const sum = db
    .prepare(
      `SELECT COALESCE(SUM(it.status = 'normal' AND ins.submitted_at >= ?), 0) AS todayItems, COALESCE(SUM(it.status = 'rejected'), 0) AS rejected
       FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.user_id = ? AND ins.status = 'submitted'`,
    )
    .get(dayStart(now), userId);
  const rows = db
    .prepare(
      `SELECT ins.*, u.name AS user_name,
        (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id) AS n,
        (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id AND it.status = 'rejected') AS rejected,
        (SELECT COUNT(*) FROM inspection_items o JOIN inspection_items x ON x.id = o.resubmit_item_id WHERE x.inspection_id = ins.id) AS resubmits
       FROM inspections ins JOIN users u ON u.id = ins.user_id WHERE ins.user_id = ? ORDER BY ins.submitted_at DESC, ins.id DESC LIMIT ? OFFSET ?`,
    )
    .all(userId, size, (page - 1) * size)
    .map((r) => ({ ...inspectionHead(r, now), count: r.n, rejected: r.rejected, isResubmit: r.resubmits > 0 }));
  return { total, page, size, rows, todayItems: sum.todayItems, rejected: sum.rejected };
}

/** 我被驳回的记录：待重交的全部列出，已处理的只给最近 20 条 */
export function myRejections(userId) {
  const q = (where, tail) =>
    db
      .prepare(
        `SELECT ${ITEM_COLS}, ins.submitted_at AS submittedAt,
           (SELECT n.inspection_id FROM inspection_items n WHERE n.id = it.resubmit_item_id) AS resubmitInspectionId
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
         JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
         WHERE ins.user_id = ? AND ins.status = 'submitted' AND ${where} ${tail}`,
      )
      .all(userId)
      .map((it) => ({ ...it, photos: itemPhotos(it.id) }));
  return {
    pending: q(`it.status = 'rejected'`, 'ORDER BY it.rejected_at DESC, it.id DESC'),
    closed: q(`it.status IN ('resubmitted','covered')`, 'ORDER BY it.closed_at DESC, it.id DESC LIMIT 20'),
  };
}

/**
 * 每种物料的最新有效数量、上一次数量，以及待重交的驳回记录数。
 * rejectedOf：只数某个人的待重交记录（手机端：红色只有本人看得到）；不传则数全部（看板、后台）。
 * ids：只算这些物料（手机端搜索只要几十条，不用扫全部记录）。
 */
export function currentRows({ rejectedOf, ids } = {}) {
  if (ids && !ids.length) return [];
  const only = ids ? `IN (${ids.map(Number).filter(Number.isInteger).join(',') || 'NULL'})` : '';
  return db
    .prepare(
      `WITH v AS (
         SELECT it.material_id, it.qty, ins.submitted_at, u.name AS user_name, ins.user_id,
                ROW_NUMBER() OVER (PARTITION BY it.material_id ORDER BY ins.submitted_at DESC, it.id DESC) AS rn
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
         WHERE ${VALID} ${ids ? `AND it.material_id ${only}` : ''}
       ),
       -- 每种物料一行：最新一次和上一次。v 只被引用一次、先分组，SQLite 会物化并自动建索引；
       -- 以前对 v 连接两次（rn = 1、rn = 2），记录多了以后是“物料数 × 记录数”，几十万条记录时要几分钟
       last AS (
         SELECT material_id,
                MAX(CASE WHEN rn = 1 THEN qty END) AS qty, MAX(CASE WHEN rn = 1 THEN submitted_at END) AS submitted_at,
                MAX(CASE WHEN rn = 1 THEN user_name END) AS user_name, MAX(CASE WHEN rn = 1 THEN user_id END) AS user_id,
                MAX(CASE WHEN rn = 2 THEN qty END) AS prev_qty
         FROM v WHERE rn <= 2 GROUP BY material_id
       )
       SELECT ${MATERIAL_COLS}, a.qty AS qty, a.submitted_at AS lastAt, a.user_name AS lastUser, a.user_id AS lastUserId, a.prev_qty AS prevQty,
              (SELECT COUNT(*) FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
               WHERE it.material_id = m.id AND ${PENDING} ${rejectedOf ? 'AND ins.user_id = ?' : ''}) AS rejected
       FROM ${MATERIAL_FROM}
       LEFT JOIN last a ON a.material_id = m.id
       WHERE m.deleted = 0 ${ids ? `AND m.id ${only}` : ''} ORDER BY sl.code IS NULL, sl.code, m.code`,
    )
    .all(...(rejectedOf ? [rejectedOf] : []))
    .map((r) => ({ ...r, delta: r.qty != null && r.prevQty != null ? r.qty - r.prevQty : null }));
}

/**
 * 手机端按库位浏览用的状态：今天全队有人巡检过算已巡检；红色只算本人的待重交。
 * 返回 { byMaterial: Map(id → {status,lastAt,lastUser,…}), byLevel: Map(levelId → status) }
 * ids：只算这些物料（这时 byLevel 只对这些物料所在、且物料全在 ids 里的货架层准确）。
 */
export function locationStatus(userId, now = Date.now(), ids) {
  const days = getSettings().overdue_days;
  const byMaterial = new Map();
  const lists = new Map();
  for (const r of currentRows({ rejectedOf: userId, ids })) {
    const status = materialStatus(r, now, days);
    byMaterial.set(r.id, { status, lastAt: r.lastAt, lastUser: r.lastUser, lastUserId: r.lastUserId, myRejected: r.rejected });
    if (r.levelId) {
      if (!lists.has(r.levelId)) lists.set(r.levelId, []);
      lists.get(r.levelId).push({ lastAt: r.lastAt, rejected: r.rejected });
    }
  }
  // 库位只看有没有人来过（见 levelStatus），不要求每种物料都巡到
  const byLevel = new Map([...lists].map(([id, list]) => [id, levelStatus(list, now, days)]));
  return { byMaterial, byLevel };
}
