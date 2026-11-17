import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialStatus, shelfStatus, worstStatus, bigChanges } from '../../shared/rules.js';
import { parseLocation, computeShelves, normalizeLayout, locationCode, normalizeAreaName, areaSort } from '../../shared/layout.js';

// ---------- 库位解析 ----------
test('库位解析：标准格式', () => {
  assert.deepEqual(parseLocation('2F-A03-2'), { floor: '2F', row: 'A', idx: 3, level: 2, shelf: 'A03' });
  assert.deepEqual(parseLocation(' 1f-b12-4 '), { floor: '1F', row: 'B', idx: 12, level: 4, shelf: 'B12' });
  assert.equal(parseLocation('2F－A3－2').shelf, 'A03'); // 全角横线、不补零
  assert.equal(locationCode('2F', 'A', 3, 2), '2F-A03-2');
});

test('库位解析：区域可以是字母或楼层', () => {
  assert.deepEqual(parseLocation('A-B03-2'), { floor: 'A', row: 'B', idx: 3, level: 2, shelf: 'B03' });
  assert.deepEqual(parseLocation('c-a1-1'), { floor: 'C', row: 'A', idx: 1, level: 1, shelf: 'A01' });
  assert.equal(parseLocation('B1-A01-1').floor, 'B1');
  assert.equal(parseLocation('02F-A01-1').floor, '2F'); // 楼层写法去掉前导 0
  assert.equal(locationCode('A', 'B', 3, 2), 'A-B03-2');
});

test('区域名称：规范化与排序', () => {
  assert.equal(normalizeAreaName(' a '), 'A');
  assert.equal(normalizeAreaName('1f'), '1F');
  assert.equal(normalizeAreaName('02F'), '2F');
  for (const bad of ['', null, '0F', 'A-1', 'ABCDE', '一区', 'A B']) assert.equal(normalizeAreaName(bad), null, String(bad));
  const names = ['B', '2F', 'A', '10F', '1F'];
  names.sort((x, y) => areaSort(x) - areaSort(y) || x.localeCompare(y));
  assert.deepEqual(names, ['1F', '2F', '10F', 'A', 'B']);
});

test('库位解析：非法格式返回 null', () => {
  for (const bad of ['', null, 'A03-2', '2F-A03', '2F-03-2', '2F-AA03-2', '2F-A00-2', '2F-A03-0', '0F-A01-1', '二楼A03']) {
    assert.equal(parseLocation(bad), null, String(bad));
  }
});

// ---------- 布局 ----------
test('布局：按排、偏移、通道生成货架坐标', () => {
  const shelves = computeShelves({
    rowCount: 2, perRow: 4, levels: 3, colGaps: [2],
    rows: [{ gapBefore: 1 }, { offset: 1, facing: 'N', count: 3, gapBefore: 0 }],
  });
  assert.equal(shelves.length, 7);
  assert.deepEqual(shelves.slice(0, 4).map((s) => [s.code, s.gx, s.gy]), [['A01', 0, 1], ['A02', 1, 1], ['A03', 3, 1], ['A04', 4, 1]]);
  assert.deepEqual(shelves.slice(4).map((s) => [s.code, s.gx, s.gy, s.facing]), [['B01', 1, 2, 'N'], ['B02', 2, 2, 'N'], ['B03', 4, 2, 'N']]);
});

test('布局：规范化会夹住越界值', () => {
  const l = normalizeLayout({ rowCount: 99, perRow: 0, levels: 'x' });
  assert.equal(l.rowCount, 26);
  assert.equal(l.perRow, 1);
  assert.equal(l.levels, 4);
  assert.equal(l.rows.length, 26);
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
