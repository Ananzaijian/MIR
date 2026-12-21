// 看板右侧：巡检员卡片和巡检日历。
// 看板是用来确认“人确实去巡检了”，所以按人、按天看，不按物料算覆盖率。
import { db, dayStart, fmtDate, getSettings } from './db.js';
import { VALID } from './service.js';

const DAY = 86400000;

const inspectors = () => db.prepare(`SELECT id, name FROM users WHERE role = 'inspector' AND enabled = 1 ORDER BY id`).all();

/**
 * 每个在用巡检员一张卡片：
 * - last：最近一次提交的巡检（时间、巡了几种、在哪些区域、那次的 3 张照片）
 * - overdue：他负责的大类/小类里，超过“超期天数”没人去过的（按分配粒度各自算，任何人巡过都算去过），从未巡过的 days 为 null
 * - rejected：他还没重交的驳回条数
 * 排序：有超期的在前（最久没去的最前），其余按最近一次巡检从新到旧。
 */
export function inspectorCards(now = Date.now()) {
  const limit = getSettings().overdue_days;
  const today = dayStart(now);
  const bigIdsAll = new Set(db.prepare('SELECT id FROM categories WHERE parent_id IS NULL').all().map((r) => r.id));
  // 只算有物料的大类/小类：空类别没东西可巡
  const bigs = new Map(
    db
      .prepare(
        `SELECT cb.id, cb.name FROM categories cb JOIN categories c ON c.parent_id = cb.id JOIN materials m ON m.category_id = c.id AND m.deleted = 0
         WHERE cb.parent_id IS NULL GROUP BY cb.id`,
      )
      .all()
      .map((b) => [b.id, b.name]),
  );
  const smalls = new Map(
    db
      .prepare(
        `SELECT c.id, cb.name || '_' || c.name AS name FROM categories c JOIN categories cb ON cb.id = c.parent_id JOIN materials m ON m.category_id = c.id AND m.deleted = 0
         GROUP BY c.id`,
      )
      .all()
      .map((s) => [s.id, s.name]),
  );
  const lastOfBig = new Map(
    db
      .prepare(
        `SELECT c.parent_id AS id, MAX(ins.submitted_at) AS at FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
         JOIN materials m ON m.id = it.material_id JOIN categories c ON c.id = m.category_id WHERE ${VALID} GROUP BY c.parent_id`,
      )
      .all()
      .map((r) => [r.id, r.at]),
  );
  const lastOfSmall = new Map(
    db
      .prepare(
        `SELECT m.category_id AS id, MAX(ins.submitted_at) AS at FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
         JOIN materials m ON m.id = it.material_id WHERE m.category_id IS NOT NULL AND ${VALID} GROUP BY m.category_id`,
      )
      .all()
      .map((r) => [r.id, r.at]),
  );
  const assigned = Map.groupBy(db.prepare('SELECT user_id, category_id FROM user_categories').all(), (r) => r.user_id);
  const lastIns = db.prepare(`SELECT id, submitted_at AS at, offline FROM inspections WHERE user_id = ? AND status = 'submitted' ORDER BY submitted_at DESC, id DESC LIMIT 1`);
  const insInfo = db.prepare(
    `SELECT COUNT(DISTINCT it.material_id) AS n, GROUP_CONCAT(DISTINCT f.name) AS floors
     FROM inspection_items it JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
     LEFT JOIN shelves s ON s.id = sl.shelf_id LEFT JOIN floors f ON f.id = s.floor_id WHERE it.inspection_id = ?`,
  );
  const insPhotos = db.prepare(
    `SELECT p.thumb, p.file FROM photos p JOIN inspection_items it ON it.id = p.item_id
     WHERE it.inspection_id = ? AND p.replaced = 0 AND p.purged = 0 ORDER BY p.id LIMIT 3`,
  );
  const pending = db.prepare(
    `SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.user_id = ? AND ins.status = 'submitted' AND it.status = 'rejected'`,
  );

  const cards = inspectors().map((u) => {
    const mine = (assigned.get(u.id) || []).map((r) => r.category_id);
    const bigCount = mine.filter((id) => bigIdsAll.has(id)).length;
    const smallCount = mine.length - bigCount;
    const overdue = mine
      .filter((id) => bigs.has(id) || smalls.has(id))
      .map((id) => {
        const isBig = bigs.has(id);
        const at = isBig ? lastOfBig.get(id) : lastOfSmall.get(id);
        return { name: isBig ? bigs.get(id) : smalls.get(id), days: at ? Math.round((today - dayStart(at)) / DAY) : null };
      })
      .filter((b) => b.days == null || b.days > limit)
      .sort((a, b) => (b.days ?? Infinity) - (a.days ?? Infinity));
    const li = lastIns.get(u.id);
    let last = null;
    if (li) {
      const info = insInfo.get(li.id);
      last = {
        at: li.at,
        offline: !!li.offline,
        count: info.n,
        floors: (info.floors || '').split(',').filter(Boolean).sort(),
        photos: insPhotos.all(li.id).map((p) => ({ thumb: `/photos/${p.thumb}`, url: `/photos/${p.file}` })),
      };
    }
    return { id: u.id, name: u.name, bigs: bigCount, smalls: smallCount, last, overdue, rejected: pending.get(u.id).n };
  });
  const worst = (c) => (c.overdue.length ? (c.overdue[0].days ?? Infinity) : -1);
  return cards.sort((a, b) => worst(b) - worst(a) || (b.last?.at || 0) - (a.last?.at || 0) || a.id - b.id);
}

/**
 * 巡检日历：近 30 天，每人每天一格。
 * 格子的值：巡了几种（只算没被驳回的）；那天交了记录但全被驳回是 -1；没去是 0。
 */
export function inspectionCalendar(now = Date.now()) {
  const today = dayStart(now);
  const start = new Date(today);
  start.setDate(start.getDate() - 29);
  const dates = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    dates.push(fmtDate(d.getTime()));
  }
  const cells = new Map(
    db
      .prepare(
        `SELECT ins.user_id AS u, strftime('%Y-%m-%d', ins.submitted_at / 1000, 'unixepoch', 'localtime') AS d,
                COUNT(DISTINCT CASE WHEN it.status = 'normal' THEN it.material_id END) AS ok
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id
         WHERE ins.status = 'submitted' AND ins.submitted_at >= ? GROUP BY u, d`,
      )
      .all(start.getTime())
      .map((r) => [`${r.u} ${r.d}`, r.ok || -1]),
  );
  return {
    dates,
    rows: inspectors().map((u) => ({ id: u.id, name: u.name, days: dates.map((d) => cells.get(`${u.id} ${d}`) || 0) })),
  };
}
