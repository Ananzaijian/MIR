// 物料导入（ERP 表）、自动建货架、批量设库位前的库位联想，以及看板把长条区域横过来。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { rotateArea, computeShelves, boardView } from '../../shared/layout.js';
import { buildGrid, standSpot } from '../../shared/walk.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, imp, wh;
before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  imp = await import('../src/importer.js');
  wh = await import('../src/warehouse.js');
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function xlsx(rows, head = ['货位', '存货编码', '存货', '规格型号', '主单位', '物料类别', '期末结存']) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('第一页');
  ws.addRow(head);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const mat = (code) =>
  db.prepare(`SELECT m.*, sl.code AS location, cb.name || '_' || c.name AS category FROM materials m LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
    LEFT JOIN categories c ON c.id = m.category_id LEFT JOIN categories cb ON cb.id = c.parent_id WHERE m.code = ?`).get(code);

test('ERP 表：预览不写库；确认后建区域、货架、类别，放好库位', async () => {
  const buf = await xlsx([
    ['A003-02-04', 'E1', '断路器', 'C16', '个', '电料类_断路器', 5],
    ['A001-01-01', 'E2', '轴承', '6205', '个', '专机件-锂业项目', 1],
    ['F32', 'E3', '编织袋', '', '个', '制钉_辅材', 100],
    ['F区_F区F-13', 'E4', '链条', '', '条', '笔', 2],
    ['H区_H7带钢现场', 'E5', '轴承座', '', '个', '#N/A', 1],
    ['F区_F区F-13', 'E6', '输送链', '', '条', '专机件_链条', 3],
    ['B002-05-01', 'E6', '输送链', '', '条', '专机件_链条', 2],
  ]);
  const sheet = await imp.readSheet(buf);
  const p = imp.previewImport(sheet);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.materials, 6);
  assert.equal(p.created, 6);
  assert.equal(p.placed, 4); // E1 E2 E3 E6
  assert.equal(p.freeText, 2); // E4 E5
  assert.equal(p.newAreas, 3); // A B F
  assert.deepEqual(p.newCategories.map((c) => c.name).sort(), ['电料类_断路器', '专机件_锂业项目', '制钉_辅材', '笔_其他', '专机件_链条'].sort());
  // E6 出现两行：默认建议留标准库位那行（第 2 行，序号 1）
  assert.equal(p.dupes.length, 1);
  assert.deepEqual([p.dupes[0].code, p.dupes[0].suggested, p.dupes[0].choice], ['E6', 1, 1]);
  assert.deepEqual(p.dupes[0].rows.map((r) => r.location), ['F区_F区F-13', 'B002-05-01']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM materials').get().n, 0, '预览不能写库');

  imp.runImport(p);
  assert.equal(mat('E1').location, 'A003-02-04');
  assert.equal(mat('E1').category, '电料类_断路器');
  assert.equal(mat('E2').category, '专机件_锂业项目');
  assert.equal(mat('E3').location, 'F32');
  assert.equal(mat('E4').location, null);
  assert.match(mat('E4').remark, /\[原货位：F区_F区F-13\]/);
  assert.equal(mat('E4').category, '笔_其他');
  assert.equal(mat('E5').category, null);
  assert.equal(mat('E6').location, 'B002-05-01');
  assert.doesNotMatch(mat('E6').remark, /货位/); // 管理员选过了，没选的行直接丢弃
  // A 区按表里出现的最大值建（库位是 排-层-架）：3 排、每排 4 个架、2 层
  const a = wh.listFloors().find((f) => f.name === 'A').layout;
  assert.deepEqual([a.kind, a.rowFrom, a.rowTo, a.shelves, a.levels], ['rack', 1, 3, 4, 2]);
  // A003-02-04 挂在 A003 排第 04 架的第 2 层
  const lv = db.prepare(`SELECT sl.level, s.idx, s.code FROM shelf_levels sl JOIN shelves s ON s.id = sl.shelf_id WHERE sl.code = 'A003-02-04'`).get();
  assert.deepEqual([lv.level, lv.idx, lv.code], [2, 4, 'A003/04']);
  assert.equal(wh.listFloors().find((f) => f.name === 'F').layout.kind, 'spot');
});

test('再导一次：不重复建，备注不越积越多；手工放好的库位和类别不被空值冲掉', async () => {
  // 管理员在系统里给 E4 分配了库位
  db.prepare('UPDATE materials SET shelf_level_id = (SELECT id FROM shelf_levels WHERE code = ?) WHERE code = ?').run('A001-02-01', 'E4');
  const buf = await xlsx([
    ['F区_F区F-13', 'E4', '链条', '', '条', '', 2],
    ['A005-03-02', 'E1', '断路器', 'C16 新规格', '个', '电料类_断路器', 5],
  ]);
  const sheet = await imp.readSheet(buf);
  const p = imp.previewImport(sheet);
  assert.equal(p.updated, 2);
  assert.equal(p.newCategories.length, 0);
  assert.ok(p.newShelves > 0); // A 区要扩到第 5 排，这一排第 3 层
  imp.runImport(p);
  assert.equal(mat('E4').location, 'A001-02-01');
  assert.equal(mat('E4').category, '笔_其他');
  assert.equal((mat('E4').remark.match(/原货位/g) || []).length, 1);
  // 管理员把备注改成了不带方括号的写法，再导也不会重复加
  db.prepare(`UPDATE materials SET remark = '原货位：F区_F区F-13' WHERE code = 'E4'`).run();
  const again = imp.previewImport(await imp.readSheet(buf));
  imp.runImport(again);
  assert.equal(mat('E4').remark, '原货位：F区_F区F-13');
  assert.equal(mat('E1').location, 'A005-03-02');
  assert.equal(mat('E1').spec, 'C16 新规格');
  const a = wh.listFloors().find((f) => f.name === 'A').layout;
  assert.equal(a.rowTo, 5);
  assert.ok(a.overrides.some((o) => o.row === 5 && o.levels === 3));
});

test('区域类型冲突要报错；缺编码、名称要报错', async () => {
  const p = imp.previewImport(await imp.readSheet(await xlsx([['A12', 'X1', '物料', '', '', '', 0], ['', '', '没编码', '', '', '', 0]])));
  assert.equal(p.ok, false);
  assert.ok(p.errors.some((e) => /货架区/.test(e.message)));
  assert.ok(p.errors.some((e) => /编码不能为空/.test(e.message)));
  await assert.rejects(imp.readSheet(await xlsx([['x']], ['乱写'])), /表头缺少/);
});

test('库位联想：排号补零、一位数的货架号两种都试', () => {
  assert.deepEqual(wh.suggestLocations('A00').map((s) => s.code), ['A001', 'A002', 'A003', 'A004', 'A005']);
  assert.ok(wh.suggestLocations('a3-2').every((s) => s.code.startsWith('A003-02')));
  assert.deepEqual(wh.suggestLocations('F3').map((s) => s.code), ['F03', 'F30', 'F31', 'F32']); // 堆放区 1～32 都建了
});

test('看板横过来画：逆时针转 90°，原来的上边到左边，取货面跟着转，小人还能站到取货面前', () => {
  const shelves = computeShelves({ kind: 'rack', rowFrom: 1, rowTo: 4, shelves: 2, levels: 2, segments: [{ from: 1, to: 4, rowGap: 'pair' }] }, 'A');
  const r = rotateArea(shelves, [{ type: 'door', x: 0, y: 0, w: 2, h: 1 }]);
  const at = (rows, code) => rows.find((s) => s.code === code);
  // A001-01 原来在 (0,1) 朝上 → 转后在 (1, 1) 朝左
  assert.deepEqual([at(shelves, 'A001/01').gx, at(shelves, 'A001/01').gy, at(shelves, 'A001/01').facing], [0, 1, 'N']);
  assert.deepEqual([at(r.shelves, 'A001/01').gx, at(r.shelves, 'A001/01').gy, at(r.shelves, 'A001/01').facing], [1, 1, 'W']);
  assert.deepEqual(at(r.shelves, 'A002/01').facing, 'E');
  assert.deepEqual(r.obstacles[0], { type: 'door', x: 0, y: 0, w: 1, h: 2 });
  const grid = buildGrid(r.shelves, r.obstacles);
  const spot = standSpot(grid, at(r.shelves, 'A001/01'));
  assert.deepEqual(spot.cell, { x: 0, y: 1 }); // 站在左边
});

test('看板方向：竖长区域才横过来，后台预览和看板用同一条规则', () => {
  const tall = computeShelves({ kind: 'rack', rowFrom: 1, rowTo: 40, shelves: 2, levels: 2, segments: [{ from: 1, to: 40, rowGap: 'pair' }] }, 'A');
  const wide = computeShelves({ kind: 'rack', rowFrom: 1, rowTo: 2, shelves: 8, levels: 2, segments: [{ from: 1, to: 2, rowGap: 'pair' }] }, 'B');
  assert.equal(boardView(tall).rotated, true);
  assert.equal(boardView(wide).rotated, false);
  assert.equal(boardView(wide).shelves, wide);
});

test('按排看状态：只给这一排的物料算', () => {
  const a = wh.listFloors().find((f) => f.name === 'A');
  let asked;
  const r = wh.rowDetail(a.id, 3, (ids) => ((asked = ids), new Map()));
  const want = db.prepare(`SELECT m.id FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE sl.code LIKE 'A003-%'`).all().map((x) => x.id);
  assert.deepEqual(asked.sort(), want.sort());
  assert.ok(r.shelves.length > 0);
});

test('堆放位中文名：只认 字母+数字+中文；货架区的进备注；已有名称不覆盖，表里名称打架都不用', async () => {
  db.prepare(`UPDATE shelves SET name = '老名字' WHERE code = 'F32'`).run();
  const buf = await xlsx([
    ['F38（卸货平台）', 'N1', '钢管', '', '根', '', 0],
    ['F38卸货平台', 'N2', '角钢', '', '根', '', 0],
    ['F39(装车口)', 'N3', '槽钢', '', '根', '', 0],
    ['F39外围', 'N4', '扁钢', '', '根', '', 0],
    ['F32（新名字）', 'N5', '圆钢', '', '根', '', 0],
    ['A7带钢现场', 'N6', '带钢', '', '卷', '', 0], // A 是货架区
    ['D区_D-22(钢筋成品仓侧)', 'N7', '钢筋', '', '吨', '', 0], // 带前缀，不认
    ['F04A货架', 'N8', '螺栓', '', '个', '', 0], // 字母后跟英文，不认
  ]);
  const p = imp.previewImport(await imp.readSheet(buf));
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.placed, 5);
  assert.equal(p.freeText, 3);
  assert.deepEqual(p.spotNames, [{ code: 'F38', name: '卸货平台' }]);
  assert.deepEqual(p.nameConflicts.map((c) => [c.code, c.reason]), [['F32', '已有名称，不覆盖'], ['F39', '表里写了不同的名称，都不用']]);
  imp.runImport(p);
  const nameOf = (code) => db.prepare('SELECT name FROM shelves WHERE code = ?').get(code)?.name;
  assert.deepEqual([nameOf('F38'), nameOf('F39'), nameOf('F32')], ['卸货平台', '', '老名字']);
  assert.equal(mat('N1').location, 'F38');
  assert.equal(mat('N4').location, 'F39'); // 名称不定，物料照样挂上
  assert.equal(mat('N6').location, null);
  assert.match(mat('N6').remark, /\[原货位：A7带钢现场\]/);
  assert.match(mat('N7').remark, /\[原货位：D区_D-22\(钢筋成品仓侧\)\]/);
});

test('重复编码：管理员可以改选另一行，也可以都不导入', async () => {
  const buf = await xlsx([
    ['F38', 'D1', '新名称甲', '', '个', '', 0],
    ['F39', 'D1', '新名称乙', '', '个', '', 0],
    ['F38', 'D2', '不该出现', '', '个', '', 0],
    ['F39', 'D2', '不该出现', '', '个', '', 0],
  ]);
  const sheet = await imp.readSheet(buf);
  const p = imp.previewImport(sheet, { D1: 1, D2: -1 });
  assert.deepEqual([p.materials, p.skipped], [1, 1]);
  imp.runImport(p);
  assert.deepEqual([mat('D1').name, mat('D1').location], ['新名称乙', 'F39']);
  assert.equal(mat('D2'), undefined);
});

test('堆放位名称：布局页保存时可以改，格式不对报错；按名称能联想到库位', () => {
  const f = wh.listFloors().find((x) => x.name === 'F');
  wh.saveFloor(f.id, 'F', f.layout, { F38: '卸货平台', F39: '2号装车口', F32: '' });
  const names = wh.spotNames(f.id);
  assert.deepEqual(names, { F38: '卸货平台', F39: '2号装车口' });
  assert.throws(() => wh.saveFloor(f.id, 'F', f.layout, { F38: 'Bay 1' }), /名称不对/);
  assert.deepEqual(wh.suggestLocations('装车').map((s) => [s.code, s.name]), [['F39', '2号装车口']]);
  assert.equal(wh.suggestLocations('F38')[0].name, '卸货平台');
  // 不传 names（比如导入时自动扩建）不动已有名称
  wh.saveFloor(f.id, 'F', f.layout);
  assert.equal(wh.spotNames(f.id).F38, '卸货平台');
});

test('区域往后扩：新的堆放位接在最后一列，补满 10 个再另起一列；货架区延长最后一段', async () => {
  const f = wh.listFloors().find((x) => x.name === 'F');
  wh.saveFloor(f.id, 'F', { ...f.layout, rowTo: 39, segments: [{ from: 1, to: 10 }, { from: 11, to: 20 }, { from: 21, to: 30 }, { from: 31, to: 39 }] });
  const p = imp.previewImport(await imp.readSheet(await xlsx([['F45', 'X9', '钢板', '', '张', '', 0], ['A009-01-01', 'X10', '螺母', '', '个', '', 0]])));
  imp.runImport(p);
  const segs = (n) => wh.listFloors().find((x) => x.name === n).layout.segments.map((s) => `${s.from}-${s.to}`);
  assert.deepEqual(segs('F'), ['1-10', '11-20', '21-30', '31-40', '41-45']);
  assert.equal(segs('A').at(-1).split('-')[1], '9');
  assert.equal(segs('A').length, 1);
});

test('不带括号的名称只认已有堆放位，不拿它扩区域；管理员删掉的物料导入不恢复', async () => {
  const f = wh.listFloors().find((x) => x.name === 'F');
  const before = f.layout.rowTo;
  db.prepare(`INSERT INTO materials (code, name, spec, unit, remark, deleted, created_at) VALUES ('DEL1', '已删物料', '', '个', '', 1, 0)`).run();
  const p = imp.previewImport(await imp.readSheet(await xlsx([
    [`F${before + 50}收料区`, 'B1', '扁铁', '', '块', '', 0], // 超出现有范围、又没括号：不认
    ['F38卸货平台', 'B2', '圆钢', '', '根', '', 0], // F38 已有：认
    ['F38', 'DEL1', '已删物料', '', '个', '', 0],
  ])));
  assert.deepEqual(p.bareRejected, [{ text: `F${before + 50}收料区`, count: 1 }]);
  assert.deepEqual(p.deletedSkipped, [{ code: 'DEL1', name: '已删物料' }]);
  assert.equal(p.newShelves, 0);
  imp.runImport(p);
  assert.equal(mat('B1').location, null);
  assert.equal(mat('B2').location, 'F38');
  assert.equal(mat('DEL1').deleted, 1);
  assert.equal(wh.listFloors().find((x) => x.name === 'F').layout.rowTo, before);
});

test('区域往前扩：新的排并进第一段，不单独成一列', async () => {
  const g = wh.listFloors().find((x) => x.name === 'F');
  const id = wh.saveFloor(0, 'K', { kind: 'spot', rowFrom: 5, rowTo: 12, segments: [{ from: 5, to: 12 }] });
  const p = imp.previewImport(await imp.readSheet(await xlsx([['K02', 'K-1', '垫片', '', '个', '', 0]])));
  imp.runImport(p);
  const k = wh.listFloors().find((x) => x.id === id).layout;
  assert.deepEqual(k.segments.map((s) => `${s.from}-${s.to}`), ['2-12']);
  assert.ok(g);
});
