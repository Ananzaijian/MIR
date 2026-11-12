import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialStatus, shelfStatus, worstStatus, isCovered } from '../../shared/rules.js';
import { parseLocation, computeShelves, normalizeLayout, locationCode } from '../../shared/layout.js';

// ---------- 库位解析 ----------
test('库位解析：标准格式', () => {
  assert.deepEqual(parseLocation('2F-A03-2'), { floor: '2F', row: 'A', idx: 3, level: 2, shelf: 'A03' });
  assert.deepEqual(parseLocation(' 1f-b12-4 '), { floor: '1F', row: 'B', idx: 12, level: 4, shelf: 'B12' });
  assert.equal(parseLocation('2F－A3－2').shelf, 'A03'); // 全角横线、不补零
  assert.equal(locationCode('2F', 'A', 3, 2), '2F-A03-2');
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

test('自动结案的判定：之后有更晚的有效记录才算覆盖', () => {
  assert.equal(isCovered(1000, []), false);
  assert.equal(isCovered(1000, [500, 1000]), false); // 更早的、同一时刻的都不算
  assert.equal(isCovered(1000, [500, 1001]), true);
});
