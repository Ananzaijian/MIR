// 库位：按布局配置生成 / 更新货架和货架层；导入时自动补建；手机端逐级浏览。
import { db, bad, HttpError } from './db.js';
import { computeShelves, normalizeLayout, parseLocation, normalizeAreaName, areaSort, levelCode, rowShape, rowLabel, defaultSegments, shelfLabel, normalizeSpotName, locationText } from '../../shared/layout.js';
import { worstStatus, visitedStatus } from '../../shared/rules.js';

export function floorView(f) {
  return { id: f.id, name: f.name, sort: f.sort, layout: normalizeLayout(JSON.parse(f.layout)) };
}

export function listFloors() {
  return db.prepare('SELECT * FROM floors ORDER BY sort, name').all().map(floorView);
}

export function checkFloorName(name) {
  const n = normalizeAreaName(name);
  if (!n) throw bad('区域名称是 1 个字母，如 A、B、H');
  return n;
}

/** 某个堆放区里有名称的堆放位：{ 编码: 名称 } */
export function spotNames(floorId) {
  return Object.fromEntries(db.prepare(`SELECT code, name FROM shelves WHERE floor_id = ? AND name != ''`).all(floorId).map((s) => [s.code, s.name]));
}


/**
 * 保存区域（表里仍叫 floors）并让货架、货架层与布局一致。已绑定物料的库位不能删除。
 * names：堆放区的 { 编码: 名称 }，传了就整体替换（没列出的清空）；货架区忽略。
 */
export function saveFloor(id, name, rawLayout, names) {
  const layout = normalizeLayout(rawLayout);
  name = checkFloorName(name);
  const nameMap = new Map();
  if (names && layout.kind === 'spot') {
    for (const [code, raw] of Object.entries(names)) {
      const n = normalizeSpotName(raw);
      if (n === null) throw bad(`${code} 的名称不对：只能写中文（可以夹数字），最多 20 个字`);
      if (n) nameMap.set(String(code).toUpperCase(), n);
    }
  }
  return db.transaction(() => {
    const dup = db.prepare('SELECT id FROM floors WHERE name = ? AND id != ?').get(name, id || 0);
    if (dup) throw bad(`区域 ${name} 已存在`);
    if (id) {
      if (!db.prepare('SELECT 1 FROM floors WHERE id = ?').get(id)) throw new HttpError(404, '区域不存在');
      db.prepare('UPDATE floors SET name = ?, sort = ?, layout = ? WHERE id = ?').run(name, areaSort(name), JSON.stringify(layout), id);
    } else {
      id = Number(db.prepare('INSERT INTO floors (name, sort, layout) VALUES (?,?,?)').run(name, areaSort(name), JSON.stringify(layout)).lastInsertRowid);
    }
    const want = computeShelves(layout, name);
    const wantLevels = new Set(want.flatMap((s) => Array.from({ length: s.levels }, (_, i) => levelCode(layout.kind, name, s.row, s.shelf, i + 1))));
    const wantCodes = new Set(want.map((s) => s.code));
    const existing = db.prepare('SELECT * FROM shelves WHERE floor_id = ?').all(id);
    const byCode = new Map(existing.map((s) => [s.code, s]));

    // 已删除的物料不再占用库位
    db.prepare(
      `UPDATE materials SET shelf_level_id = NULL WHERE deleted = 1 AND shelf_level_id IN
       (SELECT sl.id FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ?)`,
    ).run(id);
    // 要删除的库位上不能有物料
    const blocked = db
      .prepare(
        `SELECT sl.code, COUNT(*) AS n FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id
         WHERE s.floor_id = ? AND m.deleted = 0 GROUP BY sl.id`,
      )
      .all(id)
      .filter((r) => !wantLevels.has(r.code));
    if (blocked.length) {
      throw new HttpError(409, `有 ${blocked.length} 个库位已绑定物料，不能删除：${blocked.slice(0, 8).map((b) => b.code).join('、')}${blocked.length > 8 ? ' 等' : ''}。请先把物料移走。`);
    }

    const del = db.prepare('DELETE FROM shelves WHERE id = ?');
    for (const s of existing) if (!wantCodes.has(s.code)) del.run(s.id);
    const upd = db.prepare('UPDATE shelves SET gx = ?, gy = ?, facing = ?, row = ?, idx = ? WHERE id = ?');
    const ins = db.prepare('INSERT INTO shelves (floor_id, row, idx, code, gx, gy, facing) VALUES (?,?,?,?,?,?,?)');
    const delLv = db.prepare('DELETE FROM shelf_levels WHERE shelf_id = ? AND level > ?');
    const upLv = db.prepare(`INSERT INTO shelf_levels (shelf_id, level, code) VALUES (?,?,?) ON CONFLICT(shelf_id, level) DO UPDATE SET code = excluded.code`);
    for (const s of want) {
      const row = String(s.row).padStart(3, '0');
      let sid = byCode.get(s.code)?.id;
      if (sid) upd.run(s.gx, s.gy, s.facing, row, s.shelf, sid);
      else sid = Number(ins.run(id, row, s.shelf, s.code, s.gx, s.gy, s.facing).lastInsertRowid);
      delLv.run(sid, s.levels);
      for (let lv = 1; lv <= s.levels; lv++) upLv.run(sid, lv, levelCode(layout.kind, name, s.row, s.shelf, lv));
    }
    if (layout.kind === 'rack') db.prepare(`UPDATE shelves SET name = '' WHERE floor_id = ?`).run(id); // 货架区不起名
    else if (names) {
      const setName = db.prepare('UPDATE shelves SET name = ? WHERE floor_id = ? AND code = ?');
      for (const s of db.prepare('SELECT code FROM shelves WHERE floor_id = ?').all(id)) setName.run(nameMap.get(s.code) || '', id, s.code);
    }
    return id;
  })();
}

/**
 * 导入前算一下：这些库位里，哪些区域、排、货架、层还没有，需要新建。
 * locs：parseLocation 的结果。返回 { plans: Map(区域 → { id, layout }), conflicts: [文字], newAreas, newRows, newShelves }。
 * 已有区域只扩不缩：排号范围、货架数、层数取已有和表里的较大值；新区域用表里出现过的最大值、默认分段。
 */
export function planLocations(locs) {
  const floors = new Map(listFloors().map((f) => [f.name, f]));
  const plans = new Map();
  const conflicts = [];
  let newAreas = 0;
  for (const [area, list] of Map.groupBy(locs, (l) => l.area)) {
    const kinds = new Set(list.map((l) => l.kind));
    const f = floors.get(area);
    const kind = f ? f.layout.kind : list[0].kind;
    if (kinds.size > 1 || !kinds.has(kind)) {
      const r = list.find((l) => l.kind === 'rack')?.code;
      const s = list.find((l) => l.kind === 'spot')?.code;
      conflicts.push(f ? `${area} 区是${kind === 'spot' ? '堆放区' : '货架区'}，表里却有 ${kind === 'spot' ? r : s} 这样的库位` : `${area} 区里同时有货架库位（如 ${r}）和堆放位（如 ${s}）`);
      continue;
    }
    const maxRow = Math.max(...list.map((l) => l.row));
    const minRow = Math.min(...list.map((l) => l.row));
    if (!f) {
      newAreas++;
      const lay = { kind, rowFrom: Math.min(1, minRow), rowTo: maxRow, shelves: Math.max(...list.map((l) => l.shelf)), levels: Math.max(...list.map((l) => l.level)) };
      lay.segments = defaultSegments(kind, lay.rowFrom, lay.rowTo);
      plans.set(area, { id: 0, layout: normalizeLayout(lay) });
      continue;
    }
    const lay = structuredClone(f.layout);
    let changed = false;
    if (maxRow > lay.rowTo) {
      extendSegments(lay, maxRow);
      [lay.rowTo, changed] = [maxRow, true];
    }
    if (minRow < lay.rowFrom) {
      extendSegmentsDown(lay, minRow);
      [lay.rowFrom, changed] = [minRow, true];
    }
    if (kind === 'rack') {
      for (const [row, rl] of Map.groupBy(list, (l) => l.row)) {
        const cur = rowShape(lay, row);
        const sh = Math.max(cur.shelves, ...rl.map((l) => l.shelf));
        const lv = Math.max(cur.levels, ...rl.map((l) => l.level));
        if (sh === cur.shelves && lv === cur.levels) continue;
        changed = true;
        lay.overrides = lay.overrides.filter((o) => o.row !== row);
        lay.overrides.push({ row, shelves: sh, levels: lv });
      }
    }
    if (changed) plans.set(area, { id: f.id, layout: normalizeLayout(lay) });
  }
  let newRows = 0;
  let newShelves = 0;
  const changes = []; // 每个区域怎么变：给导入预览逐条列出来，免得一个写错的库位（如 C99）悄悄把区域扩出几十个位置
  for (const [area, p] of plans) {
    const have = db.prepare('SELECT s.code, s.row FROM shelves s JOIN floors f ON f.id = s.floor_id WHERE f.name = ?').all(area);
    const haveCodes = new Set(have.map((s) => s.code));
    const haveRows = new Set(have.map((s) => Number(s.row)));
    const want = computeShelves(p.layout, area);
    const addShelves = want.filter((s) => !haveCodes.has(s.code)).length;
    const addRows = new Set(want.filter((s) => !haveRows.has(s.row)).map((s) => s.row)).size;
    newShelves += addShelves;
    newRows += addRows;
    const old = floors.get(area)?.layout;
    changes.push({
      area,
      kind: p.layout.kind,
      before: old ? `${old.rowFrom}–${old.rowTo}` : null,
      after: `${p.layout.rowFrom}–${p.layout.rowTo}`,
      newRows: addRows,
      newShelves: addShelves,
    });
  }
  return { plans, conflicts, newAreas, newRows, newShelves, changes };
}

/**
 * 区域往后扩排号时，新的排接在最后一段后面，不单独成一列：
 * 货架区直接把最后一段延长；堆放区先把最后一列补满 10 个，再每 10 个一列往右排（和默认布局一样）。
 */
function extendSegments(lay, newTo) {
  const last = lay.segments.find((s) => s.to === lay.rowTo);
  if (!last) return; // 最后一排不在任何段的末尾（手工调过），交给 normalizeLayout 补一列
  if (lay.kind !== 'spot') {
    last.to = newTo;
    return;
  }
  last.to = Math.min(newTo, Math.max(last.to, last.from + 9));
  for (let a = last.to + 1; a <= newTo; a += 10) {
    lay.segments.push({ from: a, to: Math.min(newTo, a + 9), dir: last.dir, start: 'left', rowGap: 'none', gapBefore: 1, offset: last.offset || 0 });
  }
}

/** 区域往前扩排号（表里出现比现有更小的排号）：新的排并进第一段，不单独成一列 */
function extendSegmentsDown(lay, newFrom) {
  const first = lay.segments.find((s) => s.from === lay.rowFrom);
  if (first) first.from = newFrom;
}

/** 执行 planLocations 的结果 */
export function applyPlans(plans) {
  for (const [area, p] of plans) saveFloor(p.id, area, p.layout);
}

export function deleteFloor(id) {
  const n = db
    .prepare(
      `SELECT COUNT(*) AS n FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id WHERE s.floor_id = ? AND m.deleted = 0`,
    )
    .get(id).n;
  if (n) throw new HttpError(409, `该区域还有 ${n} 种物料，不能删除`);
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
  if (!loc) throw bad(`库位格式不对：${text}（货架区如 A033-04-05，堆放区如 F32）`);
  const row = db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(loc.code);
  if (!row) throw bad(`库位不存在：${loc.code}。请先在“仓库布局”里建好`);
  return row.id;
}

/** 某个区域所有货架层，带物料数：[{ id, shelfId, shelfCode, row, shelf, level, code, count }] */
export function areaLevels(floorId, row) {
  return db
    .prepare(
      `SELECT sl.id, s.id AS shelfId, s.code AS shelfCode, s.name AS shelfName, CAST(s.row AS INTEGER) AS row, s.idx AS shelf, sl.level, sl.code,
         (SELECT COUNT(*) FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0) AS count
       FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id
       WHERE s.floor_id = ? ${row != null ? 'AND s.row = ?' : ''} ORDER BY s.row, s.idx, sl.level`,
    )
    .all(floorId, ...(row != null ? [String(row).padStart(3, '0')] : []));
}

/**
 * 手机端逐级浏览第一步：区域 → 排，每排带物料数和状态（取最严重的）。
 * levelStatus：Map(levelId → 状态)。
 */
export function locationTree(levelStatus) {
  return listFloors().map((f) => {
    const rows = [...Map.groupBy(areaLevels(f.id), (l) => l.row)].map(([row, lv]) => ({
      row,
      label: rowLabel(f.layout.kind, f.name, row),
      name: lv[0].shelfName || '',
      count: lv.reduce((a, b) => a + b.count, 0),
      status: worstStatus(lv.map((l) => levelStatus?.get(l.id) || 'empty')),
    }));
    return { id: f.id, name: f.name, kind: f.layout.kind, rows };
  });
}

/**
 * 第二步：某一排的 货架 × 层，每格带物料数和状态。
 * statusOf(ids)：只给这一排的物料算状态，返回 Map(levelId → 状态)，不用把全部物料都算一遍。
 */
export function rowDetail(floorId, row, statusOf) {
  const f = db.prepare('SELECT * FROM floors WHERE id = ?').get(floorId);
  if (!f) throw new HttpError(404, '区域不存在');
  const ids = db
    .prepare(`SELECT m.id FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id JOIN shelves s ON s.id = sl.shelf_id
      WHERE m.deleted = 0 AND s.floor_id = ? AND s.row = ?`)
    .all(floorId, String(row).padStart(3, '0'))
    .map((r) => r.id);
  const levelStatus = statusOf ? statusOf(ids) : null;
  const kind = floorView(f).layout.kind;
  const shelves = [...Map.groupBy(areaLevels(floorId, row), (l) => l.shelfId)].map(([id, lv]) => {
    const levels = lv.map(({ id, level, code, count }) => ({ id, level, code, count, status: levelStatus?.get(id) || 'empty' }));
    return { id, shelf: lv[0].shelf, code: kind === 'spot' ? locationText(lv[0].code, lv[0].shelfName) : shelfLabel(lv[0].shelfCode), name: lv[0].shelfName || '', count: levels.reduce((a, b) => a + b.count, 0), status: visitedStatus(levels.map((l) => l.status)), levels };
  });
  return { floorId, area: f.name, kind, row, label: rowLabel(kind, f.name, row), shelves };
}

/**
 * 打字联想库位：
 * - 没有横线（如 `A10`）：列出排号以它开头的排（`A010`、`A100`…`A109`）；堆放区直接列出堆放位
 * - 有横线（如 `A109-0`）：列出以它开头的货架层（编码是 排-层-架，按字面前缀匹配）
 * 返回 [{ code, kind: 'row' | 'level', count }]，最多 limit 条。
 */
export function suggestLocations(q, limit = 40) {
  const s = String(q || '').trim().toUpperCase().replace(/[－—–_]/g, '-').replace(/\s+/g, '');
  if (!s) return listFloors().map((f) => ({ code: f.name, kind: 'area', count: null }));
  // 打了中文：按堆放位名称找
  if (/[\u4e00-\u9fff]/.test(s)) {
    return db
      .prepare(
        `SELECT sl.code, 'level' AS kind, s.name, (SELECT COUNT(*) FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0) AS count
         FROM shelves s JOIN shelf_levels sl ON sl.shelf_id = s.id WHERE s.name LIKE ? ORDER BY sl.code LIMIT ?`,
      )
      .all(`%${s.replace(/[%_]/g, '')}%`, limit);
  }
  if (!s.includes('-')) {
    const rows = db
      .prepare(
        `SELECT f.name AS area, f.layout, CAST(s.row AS INTEGER) AS row, MIN(sl.code) AS first, MAX(s.name) AS name,
           SUM((SELECT COUNT(*) FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0)) AS count
         FROM shelves s JOIN floors f ON f.id = s.floor_id JOIN shelf_levels sl ON sl.shelf_id = s.id
         WHERE f.name = ? GROUP BY s.floor_id, s.row ORDER BY s.row`,
      )
      .all(s[0]);
    const num = s.slice(1);
    return rows
      .map((r) => {
        const spot = JSON.parse(r.layout).kind === 'spot';
        return { code: spot ? r.first : `${r.area}${String(r.row).padStart(3, '0')}`, kind: spot ? 'level' : 'row', name: spot ? r.name : '', count: r.count, row: r.row };
      })
      .filter((r) => !num || r.code.slice(1).startsWith(num) || r.row === Number(num))
      .slice(0, limit)
      .map(({ row, ...r }) => r);
  }
  // 补零：`A1-2` → `A001-02`（第二段是层，第三段是架）
  const parts = s.split('-');
  const m = /^([A-Z])(\d{1,3})$/.exec(parts[0]);
  if (!m) return [];
  const row = `${m[1]}${m[2].padStart(3, '0')}`;
  const pad2 = (x) => (x.length === 1 ? [x, `0${x}`] : [x]); // 只打了一位：`2` 可能是 02，也可能是 20 开头
  const levelOpts = parts.length > 2 ? [parts[1].padStart(2, '0')] : pad2(parts[1] || '');
  const prefixes = levelOpts.flatMap((lv) => (parts.length > 2 ? pad2(parts[2]).map((sh) => `${row}-${lv}-${sh}`) : [`${row}-${lv}`]));
  return db
    .prepare(
      `SELECT sl.code, 'level' AS kind, (SELECT COUNT(*) FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0) AS count
       FROM shelf_levels sl WHERE ${prefixes.map(() => 'sl.code LIKE ?').join(' OR ')} ORDER BY sl.code LIMIT ?`,
    )
    .all(...prefixes.map((p) => `${p}%`), limit);
}
