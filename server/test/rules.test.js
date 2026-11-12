import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { hamming, isSimilar, detectCopy, isOffsite, materialStatus, shelfStatus, worstStatus, popcount32 } from '../../shared/rules.js';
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

// ---------- 感知哈希 ----------
test('汉明距离与相似判定', () => {
  assert.equal(hamming('0000000000000000', '0000000000000000'), 0);
  assert.equal(hamming('ffffffffffffffff', '0000000000000000'), 64);
  assert.equal(hamming('00000000000000ff', '0000000000000000'), 8);
  assert.equal(isSimilar('00000000000000ff', '0000000000000000', 8), true); // 恰好等于阈值算相似
  assert.equal(isSimilar('00000000000001ff', '0000000000000000', 8), false);
  assert.equal(popcount32(0xffffffff), 32);
  assert.equal(popcount32(0x80000001), 2);
});

test('dHash：同一张图重新压缩后仍相似，不同的图不相似', async () => {
  const { dhash } = await import('../src/photos.js');
  const make = (seed) => {
    const raw = Buffer.alloc(12 * 9 * 3);
    let s = seed;
    for (let i = 0; i < raw.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      raw[i] = s % 256;
    }
    return sharp(raw, { raw: { width: 12, height: 9, channels: 3 } }).resize(480, 360, { kernel: 'cubic' }).jpeg({ quality: 85 }).toBuffer();
  };
  const a = await make(1);
  const b = await make(2);
  const a2 = await sharp(a).resize(320).jpeg({ quality: 50 }).toBuffer(); // 缩小 + 重压缩
  const ha = await dhash(a);
  assert.match(ha, /^[0-9a-f]{16}$/);
  assert.ok(hamming(ha, await dhash(a2)) <= 8, '翻拍 / 重压缩应判为相似');
  assert.ok(hamming(ha, await dhash(b)) > 8, '不同的图不应判为相似');
});

// ---------- 数量照抄 ----------
test('数量照抄：≥90% 相同且条目数 ≥5 才标记', () => {
  const items = (same, diff, fresh = 0) => [
    ...Array.from({ length: same }, () => ({ qty: 10, prevQty: 10 })),
    ...Array.from({ length: diff }, () => ({ qty: 10, prevQty: 12 })),
    ...Array.from({ length: fresh }, () => ({ qty: 10, prevQty: null })),
  ];
  assert.equal(detectCopy(items(10, 0)).flagged, true);
  assert.equal(detectCopy(items(9, 1)).flagged, true); // 正好 90%
  assert.equal(detectCopy(items(8, 2)).flagged, false);
  assert.equal(detectCopy(items(4, 0)).flagged, false); // 条目数不足
  assert.equal(detectCopy(items(5, 0)).flagged, true);
  assert.equal(detectCopy(items(0, 0, 6)).flagged, false); // 第一次登记不算照抄
  assert.equal(detectCopy(items(3, 0), 0.9, 3).flagged, true); // 参数可配置
  assert.equal(detectCopy(items(7, 3), 0.7, 5).flagged, true);
  assert.equal(detectCopy([{ qty: '10', prevQty: 10 }], 0.9, 1).flagged, true); // 字符串数字
});

// ---------- 非现场 ----------
test('非现场照片判定', () => {
  const now = Date.now();
  assert.equal(isOffsite(null, now, 10), true); // 读不到拍摄时间
  assert.equal(isOffsite(now - 5 * 60000, now, 10), false);
  assert.equal(isOffsite(now - 11 * 60000, now, 10), true);
  assert.equal(isOffsite(now + 60000, now, 10), false); // 手机时钟略快不算
});

// ---------- 货架状态 ----------
test('物料状态', () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime();
  const at = (daysAgo, h = 10) => new Date(2026, 10, 12 - daysAgo, h).getTime();
  assert.equal(materialStatus({ lastAt: at(0), pending: 0 }, now), 'done');
  assert.equal(materialStatus({ lastAt: at(1, 23), pending: 0 }, now), 'idle');
  assert.equal(materialStatus({ lastAt: at(7), pending: 0 }, now), 'idle'); // 正好 7 天不算超期
  assert.equal(materialStatus({ lastAt: at(8), pending: 0 }, now), 'overdue');
  assert.equal(materialStatus({ lastAt: at(3), pending: 0 }, now, 2), 'overdue'); // 天数可配置
  assert.equal(materialStatus({ lastAt: null, pending: 0 }, now), 'overdue'); // 从没巡检过
  assert.equal(materialStatus({ lastAt: at(0), pending: 1 }, now), 'pending'); // 有待审核优先
});

test('货架状态取最严重的', () => {
  const now = new Date(2026, 10, 12, 15, 0).getTime();
  const at = (daysAgo) => new Date(2026, 10, 12 - daysAgo, 10).getTime();
  const done = { lastAt: at(0), pending: 0 };
  const idle = { lastAt: at(2), pending: 0 };
  const overdue = { lastAt: at(20), pending: 0 };
  const pending = { lastAt: at(0), pending: 2 };
  assert.equal(shelfStatus([], now), 'empty');
  assert.equal(shelfStatus([done, done], now), 'done');
  assert.equal(shelfStatus([done, idle], now), 'idle'); // 还有没巡检的就不算完成
  assert.equal(shelfStatus([done, idle, overdue], now), 'overdue');
  assert.equal(shelfStatus([done, idle, overdue, pending], now), 'pending');
  assert.equal(worstStatus(['empty', 'done']), 'done');
});
