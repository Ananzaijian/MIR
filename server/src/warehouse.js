// 库位：按布局配置生成 / 更新货架和货架层。
import { db, bad, HttpError } from './db.js';
import { computeShelves, normalizeLayout, parseLocation } from '../../shared/layout.js';
import { worstStatus } from '../../shared/rules.js';

export function floorView(f) {
  return { id: f.id, name: f.name, sort: f.sort, layout: normalizeLayout(JSON.parse(f.layout)) };
}

export function listFloors() {
  return db.prepare('SELECT * FROM floors ORDER BY sort, name').all().map(floorView);
}

export function checkFloorName(name) {
  const n = String(name || '').trim().toUpperCase();
  if (!/^\d{1,2}F$/.test(n) || Number(n.slice(0, -1)) < 1) throw bad('楼层名称格式应为 1F、2F 这样');
  return `${Number(n.slice(0, -1))}F`;
}

/** 保存楼层并让货架、货架层与布局一致。已绑定物料的库位不能删除。 */
export function saveFloor(id, name, rawLayout) {
  const layout = normalizeLayout(rawLayout);
  name = checkFloorName(name);
  return db.transaction(() => {
    const dup = db.prepare('SELECT id FROM floors WHERE name = ? AND id != ?').get(name, id || 0);
    if (dup) throw bad(`楼层 ${name} 已存在`);
    if (id) {
      if (!db.prepare('SELECT 1 FROM floors WHERE id = ?').get(id)) throw new HttpError(404, '楼层不存在');
      db.prepare('UPDATE floors SET name = ?, sort = ?, layout = ? WHERE id = ?').run(name, Number(name.slice(0, -1)), JSON.stringify(layout), id);
    } else {
      id = Number(db.prepare('INSERT INTO floors (name, sort, layout) VALUES (?,?,?)').run(name, Number(name.slice(0, -1)), JSON.stringify(layout)).lastInsertRowid);
    }
    const want = computeShelves(layout);
    const wantCodes = new Set(want.map((s) => s.code));
    const existing = db.prepare('SELECT * FROM shelves WHERE floor_id = ?').all(id);
    const byCode = new Map(existing.map((s) => [s.code, s]));

    // 要删除的库位上不能有物料
    const blocked = db
      .prepare(
        `SELECT sl.code, COUNT(*) AS n FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id
         WHERE s.floor_id = ? AND m.deleted = 0 GROUP BY sl.id`,
      )
      .all(id)
      .filter((r) => {
        const loc = parseLocation(r.code.replace(/^\d+F/, '1F'));
        return !loc || !wantCodes.has(loc.shelf) || loc.level > layout.levels;
      });
    if (blocked.length) {
      throw new HttpError(409, `有 ${blocked.length} 个库位已绑定物料，不能删除：${blocked.slice(0, 8).map((b) => b.code).join('、')}${blocked.length > 8 ? ' 等' : ''}。请先把物料移走。`);
    }
    // 已删除的物料不再占用库位
    db.prepare(
      `UPDATE materials SET shelf_level_id = NULL WHERE deleted = 1 AND shelf_level_id IN
       (SELECT sl.id FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ?)`,
    ).run(id);

    for (const s of existing) if (!wantCodes.has(s.code)) db.prepare('DELETE FROM shelves WHERE id = ?').run(s.id);
    for (const s of want) {
      let sid = byCode.get(s.code)?.id;
      if (sid) db.prepare('UPDATE shelves SET gx = ?, gy = ?, facing = ?, row = ?, idx = ? WHERE id = ?').run(s.gx, s.gy, s.facing, s.row, s.idx, sid);
      else sid = Number(db.prepare('INSERT INTO shelves (floor_id, row, idx, code, gx, gy, facing) VALUES (?,?,?,?,?,?,?)').run(id, s.row, s.idx, s.code, s.gx, s.gy, s.facing).lastInsertRowid);
      db.prepare('DELETE FROM shelf_levels WHERE shelf_id = ? AND level > ?').run(sid, layout.levels);
      for (let lv = 1; lv <= layout.levels; lv++) {
        db.prepare(
          `INSERT INTO shelf_levels (shelf_id, level, code) VALUES (?,?,?) ON CONFLICT(shelf_id, level) DO UPDATE SET code = excluded.code`,
        ).run(sid, lv, `${name}-${s.code}-${lv}`);
      }
    }
    return id;
  })();
}

export function deleteFloor(id) {
  const n = db
    .prepare(
      `SELECT COUNT(*) AS n FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ? AND m.deleted = 0`,
    )
    .get(id).n;
  if (n) throw new HttpError(409, `该楼层还有 ${n} 种物料，不能删除`);
  db.transaction(() => {
    db.prepare(
      `UPDATE materials SET shelf_level_id = NULL WHERE shelf_level_id IN (SELECT sl.id FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ?)`,
    ).run(id);
    db.prepare('DELETE FROM floors WHERE id = ?').run(id);
  })();
}

/** 库位编码 → shelf_level_id；格式不对或不存在时抛错 */
export function resolveLocation(text) {
  if (text == null || String(text).trim() === '') return null;
  const loc = parseLocation(text);
  if (!loc) throw bad(`库位格式不对：${text}（应为 2F-A03-2 这样）`);
  const row = db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(`${loc.floor}-${loc.shelf}-${loc.level}`);
  if (!row) throw bad(`库位不存在：${loc.floor}-${loc.shelf}-${loc.level}`);
  return row.id;
}

/**
 * 楼层 → 货架 → 层，带每层物料数（手机端逐级选择用）。
 * levelStatus：Map(levelId → 状态)，传了就给货架层和货架带上状态，货架取各层里最严重的。
 */
export function locationTree(levelStatus) {
  const floors = db.prepare('SELECT id, name FROM floors ORDER BY sort, name').all();
  const shelves = db.prepare('SELECT id, floor_id, code FROM shelves ORDER BY row, idx').all();
  const levels = db
    .prepare(
      `SELECT sl.id, sl.shelf_id, sl.level, sl.code, (SELECT COUNT(*) FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0) AS count
       FROM shelf_levels sl ORDER BY sl.level`,
    )
    .all();
  const lvBy = Map.groupBy(levels, (l) => l.shelf_id);
  const shBy = Map.groupBy(shelves, (s) => s.floor_id);
  return floors.map((f) => ({
    ...f,
    shelves: (shBy.get(f.id) || []).map((s) => {
      const lv = (lvBy.get(s.id) || []).map(({ id, level, code, count }) => ({ id, level, code, count, status: levelStatus?.get(id) || 'empty' }));
      return { id: s.id, code: s.code, count: lv.reduce((a, b) => a + b.count, 0), status: worstStatus(lv.map((l) => l.status)), levels: lv };
    }),
  }));
}
