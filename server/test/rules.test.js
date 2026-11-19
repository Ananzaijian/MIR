import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialStatus, shelfStatus, worstStatus, levelStatus, visitedStatus, bigChanges } from '../../shared/rules.js';
import { parseLocation, computeShelves, normalizeLayout, levelCode, rowLabel, normalizeAreaName, areaSort, defaultSegments, shelfLabel, shelfShort } from '../../shared/layout.js';

// ---------- 库位解析 ----------
test('库位解析：货架区 A033-04-05 是 排-层-架', () => {
  assert.deepEqual(parseLocation('A033-04-05'), { kind: 'rack', area: 'A', row: 33, level: 4, shelf: 5, shelfCode: 'A033/05', code: 'A033-04-05' });
  assert.equal(parseLocation(' b12-3-4 ').code, 'B012-03-04'); // 小写、不补零
  assert.equal(parseLocation('H006－08－03').code, 'H006-08-03'); // 全角横线
  assert.equal(levelCode('rack', 'A', 5, 2, 3), 'A005-03-02'); // 第 5 排、第 2 架、第 3 层
  assert.equal(rowLabel('rack', 'A', 5), 'A005');
  assert.equal(shelfLabel('A033/05'), 'A033 排 05 架');
  assert.equal(shelfLabel('F32'), 'F32');
  assert.deepEqual(['A033/01', 'A033/05', 'F32'].map(shelfShort), ['A033', '05', 'F32']);
});

test('库位解析：堆放区 F32', () => {
  assert.deepEqual(parseLocation('F32'), { kind: 'spot', area: 'F', row: 32, shelf: 1, level: 1, shelfCode: 'F32', code: 'F32' });
  assert.equal(parseLocation('e6').code, 'E06');
  assert.equal(levelCode('spot', 'F', 6, 1, 1), 'F06');
});

test('区域名称：1 个字母', () => {
  assert.equal(normalizeAreaName(' a '), 'A');
  for (const bad of ['', null, '1F', 'AB', '一区', 'A1']) assert.equal(normalizeAreaName(bad), null, String(bad));
  assert.ok(areaSort('A') < areaSort('B'));
});

test('库位解析：非法格式返回 null', () => {
  for (const bad of ['', null, 'A000-01-01', 'A001-00-01', 'A001-01-00', 'A1001-01-01', 'AB01', '2F-A03-2', 'F区_F-12', 'F38（卸货平台）', 'F0', 'A001-01']) {
    assert.equal(parseLocation(bad), null, String(bad));
  }
});

// ---------- 布局 ----------
test('布局：U 型两列，01 号货架靠中间，排号一列往下一列往上', () => {
  const l = { kind: 'rack', rowFrom: 1, rowTo: 4, shelves: 3, levels: 2, segments: [
    { from: 1, to: 2, dir: 'down', start: 'right', rowGap: 'pair' },
    { from: 3, to: 4, dir: 'up', start: 'left', rowGap: 'pair', gapBefore: 2 },
  ] };
  const at = Object.fromEntries(computeShelves(l, 'A').map((s) => [s.code, [s.gx, s.gy, s.facing]]));
  // 左列：A001 在上，01 号货架在最右（x=2）；A002 背靠背在下面
  assert.deepEqual(at['A001/01'], [2, 1, 'N']);
  assert.deepEqual(at['A001/03'], [0, 1, 'N']);
  assert.deepEqual(at['A002/01'], [2, 2, 'S']);
  // 右列隔 2 格通道：从下往上，A004 和 A001 同一行，01 号货架在最左（x=5）
  assert.deepEqual(at['A004/01'], [5, 1, 'N']);
  assert.deepEqual(at['A003/01'], [5, 2, 'S']);
  assert.deepEqual(at['A004/03'], [7, 1, 'N']);
});

test('布局：个别排货架数、层数不同；没分段的排补在最右', () => {
  const l = normalizeLayout({ kind: 'rack', rowFrom: 1, rowTo: 5, shelves: 4, levels: 3, overrides: [{ row: 2, shelves: 2, levels: 5 }, { row: 3, shelves: 4, levels: 3 }], segments: [{ from: 1, to: 3 }] });
  assert.deepEqual(l.overrides, [{ row: 2, shelves: 2, levels: 5 }]); // 和默认一样的去掉
  assert.deepEqual(l.segments.map((s) => [s.from, s.to]), [[1, 3], [4, 5]]);
  const sh = computeShelves(l, 'B');
  assert.equal(sh.filter((s) => s.row === 2).length, 2);
  assert.equal(sh.find((s) => s.row === 2).levels, 5);
  assert.equal(sh.length, 4 + 2 + 4 + 4 + 4);
});

test('布局：段重叠时后面的段裁掉重叠部分；默认分段折成 U 型', () => {
  const l = normalizeLayout({ rowFrom: 1, rowTo: 10, segments: [{ from: 1, to: 6 }, { from: 5, to: 10 }] });
  assert.deepEqual(l.segments.map((s) => [s.from, s.to]), [[1, 6], [7, 10]]);
  const d = defaultSegments('rack', 1, 109);
  assert.deepEqual(d.map((s) => [s.from, s.to, s.dir, s.start]), [[1, 55, 'down', 'right'], [56, 109, 'up', 'left']]);
  const sp = normalizeLayout({ kind: 'spot', rowFrom: 1, rowTo: 25, shelves: 9 });
  assert.equal(sp.shelves, 1);
  assert.equal(sp.segments.length, 3);
  assert.equal(computeShelves(sp, 'F').length, 25);
});

test('布局：规范化会夹住越界值', () => {
  const l = normalizeLayout({ rowFrom: 0, rowTo: 99999, shelves: 0, levels: 'x' });
  assert.equal(l.rowFrom, 1);
  assert.equal(l.rowTo, 300);
  assert.equal(l.shelves, 1);
  assert.equal(l.levels, 4);
});

// ---------- 货架状态 ----------
test('物料状态', () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime();
  const at = (daysAgo, h = 10) => new Date(2026, 10, 12 - daysAgo, h).getTime();
  assert.equal(materialStatus({ lastAt: at(0), rejected: 0 }, now), 'done');
  assert.equal(materialStatus({ lastAt: at(1, 23), rejected: 0 }, now), 'idle');
  assert.equal(materialStatus({ lastAt: at(7), rejected: 0 }, now), 'idle'); // 正好 7 天不算超期
  assert.equal(materialStatus({ lastAt: at(8), rejected: 0 }, now), 'overdue');
  assert.equal(materialStatus({ lastAt: at(3), rejected: 0 }, now, 2), 'overdue'); // 天数可配置
  assert.equal(materialStatus({ lastAt: null, rejected: 0 }, now), 'overdue'); // 从没巡检过
  assert.equal(materialStatus({ lastAt: at(0), rejected: 1 }, now), 'rejected'); // 有驳回待重交优先，不管今天有没有人巡检过
  assert.equal(materialStatus({ lastAt: null, rejected: 2 }, now), 'rejected');
});

test('货架状态取最严重的', () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime();
  const at = (daysAgo) => new Date(2026, 10, 12 - daysAgo, 10).getTime();
  const done = { lastAt: at(0), rejected: 0 };
  const idle = { lastAt: at(2), rejected: 0 };
  const overdue = { lastAt: at(20), rejected: 0 };
  const rejected = { lastAt: at(0), rejected: 2 };
  assert.equal(shelfStatus([], now), 'empty');
  assert.equal(shelfStatus([done, done], now), 'done');
  assert.equal(shelfStatus([done, idle], now), 'idle'); // 还有没巡检的就不算完成
  assert.equal(shelfStatus([done, idle, overdue], now), 'overdue');
  assert.equal(shelfStatus([done, idle, overdue, rejected], now), 'rejected');
  assert.equal(worstStatus(['empty', 'done']), 'done');
});

test('数量变化最大：按变化比例排，只列达到门槛的', () => {
  const t = 1000;
  const rows = [
    { id: 1, prevQty: 2000, qty: 1900, lastAt: t }, // 差 100，只有 5%
    { id: 2, prevQty: 5, qty: 0, lastAt: t }, // 缺货：100%
    { id: 3, prevQty: 0, qty: 8, lastAt: t }, // 从无到有：排最前
    { id: 4, prevQty: 100, qty: 130, lastAt: t }, // 正好 30%
    { id: 5, prevQty: 10, qty: 13, lastAt: t }, // 也是 30%，但绝对数小，排在 4 后面
    { id: 6, prevQty: 10, qty: 50, lastAt: 0 }, // 太早了
    { id: 7, prevQty: null, qty: 50, lastAt: t }, // 第一次登记，没有上次
    { id: 8, prevQty: 40, qty: 40, lastAt: t }, // 没变
  ];
  const out = bigChanges(rows, { since: 500, minPct: 30 });
  assert.deepEqual(out.map((r) => r.id), [3, 2, 4, 5]);
  assert.equal(out[0].pct, null);
  assert.equal(out[1].pct, 100);
  assert.equal(out[1].delta, -5);
  assert.equal(out[2].pct, 30);
  assert.deepEqual(bigChanges(rows, { since: 500, minPct: 1 }).map((r) => r.id), [3, 2, 4, 5, 1]);
});

test('布局：按段设架数（U 型两列架数不同），个别排再单独设', () => {
  const l = normalizeLayout({ kind: 'rack', rowFrom: 1, rowTo: 6, shelves: 4, levels: 4,
    segments: [{ from: 1, to: 3, shelves: 5 }, { from: 4, to: 6 }],
    overrides: [{ row: 2, shelves: 5, levels: 4 }, { row: 6, shelves: 5, levels: 4 }] });
  assert.deepEqual(l.segments.map((s) => [s.shelves, s.levels]), [[5, null], [null, null]]);
  assert.deepEqual(l.overrides, [{ row: 6, shelves: 5, levels: 4 }]); // 第 2 排和所在段一样，去掉
  const n = (row) => computeShelves(l, 'A').filter((s) => s.row === row).length;
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n), [5, 5, 5, 4, 4, 5]);
});

test('库位状态：有人来过就算，不要求每种物料都巡到；有待重交的仍然是红', () => {
  const now = new Date(2026, 10, 19, 15).getTime();
  const today = new Date(2026, 10, 19, 9).getTime();
  const day = 86400000;
  // 6 种物料只巡了 1 种：库位算今天已巡检
  assert.equal(levelStatus([{ lastAt: today }, { lastAt: null }, { lastAt: null }, { lastAt: today - 20 * day }, { lastAt: null }, { lastAt: null }], now, 7), 'done');
  // 最近一次来过在 N 天内：灰蓝；超过 N 天、或从没人来过：橙
  assert.equal(levelStatus([{ lastAt: today - 3 * day }, { lastAt: null }], now, 7), 'idle');
  assert.equal(levelStatus([{ lastAt: today - 9 * day }, { lastAt: null }], now, 7), 'overdue');
  assert.equal(levelStatus([{ lastAt: null }, { lastAt: null }], now, 7), 'overdue');
  // 有待重交的：红，哪怕今天有人来过
  assert.equal(levelStatus([{ lastAt: today }, { lastAt: today - day, rejected: 1 }], now, 7), 'rejected');
  // 没放物料
  assert.equal(levelStatus([], now, 7), 'empty');
});

test('货架顶面：有一层有人来过就绿；有待重交的仍然红；全是空层是 empty', () => {
  assert.equal(visitedStatus(['done', 'overdue', 'empty', 'empty']), 'done');
  assert.equal(visitedStatus(['overdue', 'idle']), 'idle');
  assert.equal(visitedStatus(['overdue', 'empty']), 'overdue');
  assert.equal(visitedStatus(['done', 'rejected']), 'rejected');
  assert.equal(visitedStatus(['empty', 'empty']), 'empty');
});
