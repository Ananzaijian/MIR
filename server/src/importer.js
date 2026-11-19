// 物料 Excel 导入：认系统自己的模板，也认 ERP 导出的表（货位、存货编码、存货、规格型号、主单位、物料类别）。
// 两步：先预览（整表校验，列出将新建的类别、区域、排和货架、堆放位名称，以及要管理员选的重复编码），确认后再执行。
import ExcelJS from 'exceljs';
import { db, bad } from './db.js';
import { parseLocation, parseNamedSpot } from '../../shared/layout.js';
import { parseCategory, categoryText } from '../../shared/category.js';
import { planLocations, applyPlans, listFloors } from './warehouse.js';
import { ensureCategory, findCategoryByText } from './categories.js';

const HEAD = {
  编码: 'code', 物料编码: 'code', 存货编码: 'code',
  名称: 'name', 物料名称: 'name', 存货: 'name', 存货名称: 'name',
  规格型号: 'spec', 规格: 'spec', 型号: 'spec',
  单位: 'unit', 主单位: 'unit', 计量单位: 'unit',
  库位: 'location', 货位: 'location',
  类别: 'category', 物料类别: 'category', 存货分类: 'category',
  备注: 'remark',
};

// 导入时写进备注的说明，用方括号括起来；再次导入时先去掉旧的再写新的，不会越积越多
const NOTE_RE = /\s*\[(原货位|另见货位)：[^\]]*\]/g;
// 管理员手工改过的备注里已经写了同样的“原货位：X”（比如去掉了方括号），就不再加，免得重复
const withNotes = (remark, notes) => {
  const base = String(remark || '').replace(NOTE_RE, '').trim();
  return [base, ...notes.filter(([k, v]) => !base.includes(`${k}：${v}`)).map(([k, v]) => `[${k}：${v}]`)].filter(Boolean).join(' ');
};

function cellText(cell) {
  const v = cell.value;
  if (v && typeof v === 'object' && 'error' in v) return String(v.error); // #N/A 之类
  return String(cell.text ?? '').trim();
}

/**
 * 读表：每行整理好，同一编码出现多次的放进 groups 等管理员选。返回 { singles, groups, errors, total }。
 * 行：{ row, code, name, spec, unit, category: {big,small}|null|undefined, loc, locText, remark? }
 * - loc：标准库位（parseLocation），或者“字母+数字+中文”的堆放位（parseNamedSpot，多一个 name）；认不出是 null
 * - category 为 undefined / null 表示表里没这一列、这一格空着或是 #N/A（都不改已有类别）
 * - groups：[{ code, rows: [行…], suggested }]，suggested 是建议保留的行（标准库位优先）
 */
export async function readSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw bad('无法读取这个文件，请使用 .xlsx 格式（可以先下载导入模板）');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw bad('文件里没有工作表');
  const head = {};
  ws.getRow(1).eachCell((cell, col) => {
    const key = HEAD[cellText(cell).replace(/\s/g, '')];
    if (key && !head[key]) head[key] = col;
  });
  if (!head.code || !head.name) throw bad('表头缺少必需的列：编码（或“存货编码”）、名称（或“存货”）。请参考导入模板。');

  const errors = [];
  const byCode = new Map();
  let total = 0;
  for (let i = 2; i <= ws.rowCount; i++) {
    const row = ws.getRow(i);
    const b = {};
    for (const [k, col] of Object.entries(head)) b[k] = cellText(row.getCell(col));
    if (!Object.values(b).some(Boolean)) continue; // 空行
    total++;
    if (!b.code) {
      errors.push({ row: i, code: '', message: '编码不能为空' });
      continue;
    }
    if (!b.name) {
      errors.push({ row: i, code: b.code, message: '名称不能为空' });
      continue;
    }
    let category;
    if (head.category && b.category) {
      category = parseCategory(b.category);
      if (category && (category.big.length > 40 || category.small.length > 40)) {
        errors.push({ row: i, code: b.code, message: `类别名称太长：${b.category}` });
        continue;
      }
    }
    const locText = b.location || '';
    const loc = locText ? parseLocation(locText) || parseNamedSpot(locText) : null;
    const r = { row: i, code: b.code, name: b.name, spec: b.spec || '', unit: b.unit || '', category, loc, locText, remark: head.remark ? b.remark : undefined };
    const key = b.code.toLowerCase();
    if (!byCode.has(key)) byCode.set(key, []);
    byCode.get(key).push(r);
  }

  const singles = [];
  const groups = [];
  for (const list of byCode.values()) {
    if (list.length === 1) singles.push(list[0]);
    else groups.push({ code: list[0].code, rows: list, suggested: Math.max(0, list.findIndex((r) => r.loc)) });
  }
  return { singles, groups, errors, total };
}

/**
 * 按管理员的选择定下每个编码用哪一行。choices：{ 编码: 行序号 | -1（都不导入） }，没选的用建议行。
 * 返回 { rows, dupes, skipped }；dupes 给前端列出来让管理员选。
 */
function resolveRows(sheet, choices = {}) {
  const rows = [...sheet.singles];
  const dupes = [];
  let skipped = 0;
  for (const g of sheet.groups) {
    const c = Number(choices[g.code]);
    const choice = Number.isInteger(c) && c >= -1 && c < g.rows.length ? c : g.suggested;
    dupes.push({
      code: g.code,
      suggested: g.suggested,
      choice,
      rows: g.rows.map((r) => ({
        row: r.row,
        location: r.locText,
        name: r.name,
        spec: r.spec,
        unit: r.unit,
        category: r.category ? categoryText(r.category.big, r.category.small) : '',
      })),
    });
    if (choice >= 0) rows.push(g.rows[choice]);
    else skipped++;
  }
  return { rows, dupes, skipped };
}

/** 预览：校验、算出要新建的东西。choices 见 resolveRows。出错时 ok=false 带 errors。 */
export function previewImport(sheet, choices) {
  const errors = [...sheet.errors];
  const { rows: picked, dupes, skipped } = resolveRows(sheet, choices);
  // 带中文名的堆放位写法，字母是货架区的（已有的货架区，或者表里这个字母用的是货架库位）：不认，进备注
  // 不带括号的（如 `C99国内收料区`）只认已经有的堆放位：分不清数字归谁，不能拿它扩区域
  const floors = new Map(listFloors().map((f) => [f.name, f.layout]));
  const rackInFile = new Set(picked.filter((r) => r.loc?.kind === 'rack').map((r) => r.loc.area));
  const isRack = (a) => floors.get(a)?.kind === 'rack' || (!floors.has(a) && rackInFile.has(a));
  // “已经有”也算上同一张表里其他认得出的库位会建出来的（区域扩到的范围）
  const span = new Map();
  for (const r of picked) {
    if (r.loc?.kind !== 'spot' || r.loc.bare) continue;
    const [lo, hi] = span.get(r.loc.area) || [Infinity, -Infinity];
    span.set(r.loc.area, [Math.min(lo, r.loc.row), Math.max(hi, r.loc.row)]);
  }
  const inRange = (loc) => {
    const l = floors.get(loc.area);
    if (l && l.kind !== 'spot') return false;
    const [lo, hi] = span.get(loc.area) || [Infinity, -Infinity];
    const from = Math.min(l ? l.rowFrom : Infinity, lo);
    const to = Math.max(l ? l.rowTo : -Infinity, hi);
    return loc.row >= from && loc.row <= to;
  };
  const bareRejected = new Map();
  // 管理员删掉的物料：导入不恢复，整个不动
  const existing = new Map(db.prepare('SELECT code, id, deleted FROM materials').all().map((m) => [m.code.toLowerCase(), m]));
  const deletedSkipped = [];
  const rows = [];
  for (const r of picked) {
    const ex = existing.get(r.code.toLowerCase());
    if (ex?.deleted) {
      deletedSkipped.push({ code: r.code, name: r.name });
      continue;
    }
    let loc = r.loc;
    if (loc?.name && isRack(loc.area)) loc = null;
    else if (loc?.bare && !inRange(loc)) {
      bareRejected.set(r.locText, (bareRejected.get(r.locText) || 0) + 1);
      loc = null;
    }
    rows.push({ ...r, loc, notes: r.locText && !loc ? [['原货位', r.locText]] : [] });
  }
  const locs = rows.filter((r) => r.loc).map((r) => r.loc);
  const plan = planLocations(locs);
  for (const c of plan.conflicts) errors.push({ row: 0, code: '', message: c });

  let created = 0;
  let updated = 0;
  for (const r of rows) {
    if (existing.has(r.code.toLowerCase())) updated++;
    else created++;
  }
  const newCats = new Map();
  for (const r of rows) {
    if (!r.category) continue;
    const t = categoryText(r.category.big, r.category.small);
    if (findCategoryByText(t) === undefined) newCats.set(t, (newCats.get(t) || 0) + 1);
  }

  // 堆放位名称：没有名称的用表里的；已有名称不覆盖；表里同一个堆放位写了不同名称的都不用
  const named = new Map();
  for (const r of rows) {
    if (!r.loc?.name) continue;
    if (!named.has(r.loc.code)) named.set(r.loc.code, new Set());
    named.get(r.loc.code).add(r.loc.name);
  }
  const haveName = new Map(db.prepare(`SELECT code, name FROM shelves WHERE name != ''`).all().map((s) => [s.code, s.name]));
  const spotNames = [];
  const nameConflicts = [];
  for (const [code, set] of [...named].sort((a, b) => a[0].localeCompare(b[0]))) {
    const names = [...set];
    if (names.length > 1) nameConflicts.push({ code, names, existing: haveName.get(code) || '', reason: '表里写了不同的名称，都不用' });
    else if (haveName.has(code) && haveName.get(code) !== names[0]) nameConflicts.push({ code, names, existing: haveName.get(code), reason: '已有名称，不覆盖' });
    else if (!haveName.has(code)) spotNames.push({ code, name: names[0] });
  }

  return {
    ok: !errors.length,
    errors: errors.sort((a, b) => a.row - b.row),
    total: sheet.total,
    materials: rows.length,
    created,
    updated,
    placed: locs.length,
    freeText: rows.filter((r) => r.locText && !r.loc).length,
    unplaced: rows.filter((r) => !r.locText).length,
    skipped,
    dupes,
    deletedSkipped,
    bareRejected: [...bareRejected].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count),
    spotNames,
    nameConflicts,
    newCategories: [...newCats].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    newAreas: plan.newAreas,
    newRows: plan.newRows,
    newShelves: plan.newShelves,
    areaChanges: plan.changes,
    plan,
    rows,
  };
}

/**
 * 执行导入（一个事务）：先补建区域和货架、给堆放位起名，再建类别，再写物料。
 * - 表里有库位的：放到这个库位；货位是文字或空着的：已有物料保持原库位不动，原文写进备注
 * - 类别空着的：已有物料保持原类别
 * - 表里没有的旧物料不删；重复编码选了“都不导入”的、管理员删掉的物料，整个不动
 */
export function runImport(preview) {
  let created = 0;
  let updated = 0;
  db.transaction(() => {
    applyPlans(preview.plan.plans);
    const setName = db.prepare(`UPDATE shelves SET name = ? WHERE code = ? AND name = ''`);
    for (const s of preview.spotNames) setName.run(s.name, s.code);
    const levelId = new Map(db.prepare('SELECT id, code FROM shelf_levels').all().map((l) => [l.code, l.id]));
    const catId = new Map();
    const cat = (c) => {
      const t = categoryText(c.big, c.small);
      if (!catId.has(t)) catId.set(t, ensureCategory(c.big, c.small));
      return catId.get(t);
    };
    const find = db.prepare('SELECT id, deleted, remark, shelf_level_id, category_id FROM materials WHERE code = ? COLLATE NOCASE');
    const upd = db.prepare('UPDATE materials SET code = ?, name = ?, spec = ?, unit = ?, remark = ?, shelf_level_id = ?, category_id = ? WHERE id = ?');
    const ins = db.prepare('INSERT INTO materials (code, name, spec, unit, remark, shelf_level_id, category_id, created_at) VALUES (?,?,?,?,?,?,?,?)');
    const now = Date.now();
    for (const r of preview.rows) {
      const ex = find.get(r.code);
      if (ex?.deleted) continue; // 预览之后才被删掉的，也不恢复
      const lv = r.loc ? levelId.get(r.loc.code) : ex ? ex.shelf_level_id : null;
      const c = r.category ? cat(r.category) : ex ? ex.category_id : null; // #N/A、空着：不改已有类别
      const remark = withNotes(r.remark !== undefined ? r.remark : ex ? ex.remark : '', r.notes);
      if (ex) {
        upd.run(r.code, r.name, r.spec, r.unit, remark, lv ?? null, c ?? null, ex.id);
        updated++;
      } else {
        ins.run(r.code, r.name, r.spec, r.unit, remark, lv ?? null, c ?? null, now);
        created++;
      }
    }
  })();
  return { created, updated };
}

/** 去掉 plan、rows（plan 里有 Map，rows 太大，都不回给前端） */
export function previewView(p) {
  const { plan, rows, ...rest } = p;
  return rest;
}
