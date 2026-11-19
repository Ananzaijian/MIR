// 看板小人：在线超时判定、寻路，以及操作日志导出的日期过滤。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildGrid, findPath, standSpot, entranceCell, nearestFree, PILLAR_INSET, route, reached } from '../../shared/walk.js';
// 寻路测试只关心货架占哪些格子：沿用旧的“几排 × 每排几个”的摆法生成货架格子
function computeShelves(l) {
  const out = [];
  let gy = 0;
  for (let i = 0; i < l.rowCount; i++) {
    const r = l.rows?.[i] || {};
    gy += r.gapBefore ?? (i > 0 && i % 2 === 0 ? 1 : 0);
    const row = String.fromCharCode(65 + i);
    for (let n = 1; n <= (r.count ?? l.perRow); n++) {
      const gaps = (l.colGaps || []).filter((g) => g < n).length;
      out.push({ row, idx: n, code: `${row}${String(n).padStart(2, '0')}`, gx: (r.offset || 0) + n - 1 + gaps, gy, facing: r.facing === 'N' ? 'N' : 'S' });
    }
    gy += 1;
  }
  return out;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-crew-'));
process.env.MIR_DATA = dir;

let db, presence, app, adminToken, zhang, shelfId, levelId;

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  presence = await import('../src/presence.js');
  const { saveFloor } = await import('../src/warehouse.js');
  saveFloor(0, 'A', { kind: 'rack', rowFrom: 1, rowTo: 2, shelves: 3, levels: 2 });
  zhang = { id: Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('zhang','x','张三','inspector',0)`).run().lastInsertRowid), role: 'inspector', name: '张三' };
  const lv = db.prepare(`SELECT id, shelf_id FROM shelf_levels WHERE code = 'A001-02-01'`).get();
  levelId = lv.id;
  shelfId = lv.shelf_id;
  const { buildApp } = await import('../src/index.js');
  app = await buildApp();
  const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin'`).get();
  adminToken = 'test-admin-token';
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run(adminToken, admin.id, Date.now());
});

after(async () => {
  await app?.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('心跳上线，超过 2 分钟没心跳算下线', () => {
  presence._reset();
  const events = [];
  const off = presence.subscribe((e) => events.push(e));
  const t = 1_000_000;
  presence.beat(zhang, t);
  assert.equal(presence.snapshot(t).people.find((p) => p.id === zhang.id).online, true);
  presence.sweep(t + presence.BEAT_TIMEOUT); // 正好 2 分钟还算在线
  assert.equal(presence.snapshot(t + presence.BEAT_TIMEOUT).people[0].online, true);
  presence.sweep(t + presence.BEAT_TIMEOUT + 1);
  assert.equal(presence.snapshot(t + presence.BEAT_TIMEOUT + 1).people[0].online, false);
  assert.deepEqual(events.map((e) => e.type), ['online', 'offline']);
  off();
});

test('点进货架层或拍照：记录到哪个货架，并算作在线', () => {
  presence._reset();
  const events = [];
  const off = presence.subscribe((e) => events.push(e));
  const t = 2_000_000;
  presence.arrive(zhang, presence.shelfOfLevel(levelId), 'browse', t);
  let p = presence.snapshot(t).people[0];
  assert.equal(p.online, true);
  assert.equal(p.at.shelfId, shelfId);
  assert.equal(p.at.kind, 'browse');
  presence.arrive(zhang, shelfId, 'photo', t + 1000);
  p = presence.snapshot(t + 1000).people[0];
  assert.equal(p.at.kind, 'photo');
  presence.leave(zhang, t + 2000);
  p = presence.snapshot(t + 2000).people[0];
  assert.equal(p.online, false);
  assert.equal(p.at, null);
  assert.deepEqual(events.map((e) => e.type), ['online', 'at', 'at', 'offline']);
  off();
});

test('管理员不算巡检员，不会出现在小人里', () => {
  presence._reset();
  presence.beat({ id: 999, role: 'admin' });
  assert.ok(presence.snapshot().people.every((p) => p.id !== 999));
});

// ---------- 寻路 ----------
// 两排背靠背的货架，第三排前面留一格；第三排南边有根柱子，再往南是一条通道
const layout = { rowCount: 3, perRow: 4, levels: 2, rows: [{}, {}, { gapBefore: 1 }], obstacles: [{ type: 'pillar', x: 2, y: 4, w: 1, h: 1 }, { type: 'aisle', x: 0, y: 5, w: 5, h: 1 }] };

test('寻路绕开货架和柱子，不斜穿墙角', () => {
  const shelves = computeShelves(layout);
  const grid = buildGrid(shelves, layout.obstacles);
  const from = { x: 0, y: 4 };
  const to = { x: 3, y: 4 };
  const path = findPath(grid, from, to);
  assert.ok(path, '应该能走到');
  for (const c of path) assert.ok(grid.free(c.x, c.y), `(${c.x},${c.y}) 不能走`);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    assert.ok(Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1);
    if (a.x !== b.x && a.y !== b.y) assert.ok(grid.free(b.x, a.y) && grid.free(a.x, b.y), '斜着走不能穿墙角');
  }
  assert.ok(!path.some((c) => c.x === 2 && c.y === 4) || grid.pillar(2, 4), '柱子那格只能从旁边过');
  assertClearOfPillars(route(grid, 0.5, 4.5, to), layout.obstacles);
});

/** 路线的每一段都不碰到柱子本体（柱子画在格子中间，四边缩进 PILLAR_INSET） */
function assertClearOfPillars(pts, obstacles) {
  const rects = obstacles.filter((o) => o.type === 'pillar').map((o) => [o.x + PILLAR_INSET, o.y + PILLAR_INSET, o.x + o.w - PILLAR_INSET, o.y + o.h - PILLAR_INSET]);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    for (let t = 0; t <= 1; t += 0.01) {
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      for (const [x0, y0, x1, y1] of rects) assert.ok(!(x > x0 - 0.05 && x < x1 + 0.05 && y > y0 - 0.05 && y < y1 + 0.05), `(${x.toFixed(2)},${y.toFixed(2)}) 撞到柱子`);
    }
  }
}

test('1×1 的柱子可以从旁边绕过去，不用绕远路；但不能站在柱子那格', () => {
  // 1F：中间那列缝里有两根柱子，通道被柱子隔成左右两半
  const real = {
    rowCount: 4,
    perRow: 8,
    levels: 4,
    rows: [{ facing: 'S', gapBefore: 1 }, { facing: 'N', gapBefore: 1 }, { facing: 'S', gapBefore: 0 }, { facing: 'N', gapBefore: 1 }],
    colGaps: [4],
    obstacles: [{ type: 'pillar', x: 4, y: 2, w: 1, h: 1 }, { type: 'pillar', x: 4, y: 5, w: 1, h: 1 }],
  };
  const grid = buildGrid(computeShelves(real), real.obstacles);
  assert.ok(grid.free(4, 2) && !grid.stand(4, 2));
  // 第 2 行通道从左半边走到右半边：直接从柱子旁边过，路线不出这条通道
  const pts = route(grid, 1.5, 2.5, { x: 7, y: 2 });
  assert.ok(pts.every((p) => p.y > 2 && p.y < 3), '应该一直在这条通道里走');
  assert.ok(pts.some((p) => Math.floor(p.x) === 4), '应该从柱子那格经过');
  assertClearOfPillars(pts, real.obstacles);
  // 往下拐进中间那列缝（也经过柱子那格拐弯）
  const down = route(grid, 1.5, 2.5, { x: 4, y: 4 });
  assertClearOfPillars(down, real.obstacles);
  // 从柱子旁边半路出发
  assertClearOfPillars(route(grid, 4.5, 2.88, { x: 0, y: 2 }), real.obstacles);
  // 货架前站的位置和入口不会落在柱子那格
  assert.notDeepEqual(nearestFree(grid, 4, 2), { x: 4, y: 2 });
});


test('站在货架取货面前；入口优先用“入口”，其次门，最后左下角', () => {
  const shelves = computeShelves(layout);
  const grid = buildGrid(shelves, layout.obstacles);
  const s = shelves.find((x) => x.row === 'C' && x.idx === 2); // 第三排，朝南
  const spot = standSpot(grid, s);
  assert.deepEqual(spot.cell, { x: s.gx, y: s.gy + 1 });
  // A 排朝南，但南边就是 B 排（背靠背），只能站别的面
  const a = shelves.find((x) => x.row === 'A' && x.idx === 1);
  const sa = standSpot(grid, a);
  assert.ok(grid.free(sa.cell.x, sa.cell.y));

  assert.deepEqual(entranceCell(grid, []), { x: grid.minX + 1, y: grid.maxY - 2 }); // 布局左下角（外圈通道里面一格）
  assert.deepEqual(entranceCell(grid, [{ type: 'door', x: 3, y: 2, w: 1, h: 1 }]), { x: 3, y: 2 });
  assert.deepEqual(entranceCell(grid, [{ type: 'door', x: 3, y: 2, w: 1, h: 1 }, { type: 'entrance', x: 0, y: 2, w: 1, h: 1 }]), { x: 0, y: 2 });
});

test('货架排顶满整层、中间的缝被柱子堵住时，靠外圈通道也能走到每个货架，不穿货架', () => {
  // 仿真实仓库：排与排背靠背、每排顶满，只在第 5 列留缝，缝里还有柱子
  const real = {
    rowCount: 4,
    perRow: 8,
    levels: 4,
    rows: [{ facing: 'S', gapBefore: 1 }, { facing: 'N', gapBefore: 1 }, { facing: 'S', gapBefore: 0 }, { facing: 'N', gapBefore: 1 }],
    colGaps: [4],
    obstacles: [{ type: 'door', x: 3, y: 7, w: 3, h: 1 }, { type: 'pillar', x: 4, y: 2, w: 1, h: 1 }, { type: 'pillar', x: 4, y: 5, w: 1, h: 1 }],
  };
  const shelves = computeShelves(real);
  const grid = buildGrid(shelves, real.obstacles);
  const door = entranceCell(grid, real.obstacles);
  for (const s of shelves) {
    const spot = standSpot(grid, s);
    const path = findPath(grid, door, spot.cell);
    assert.ok(path, `${s.code} 应该能走到`);
    for (const c of path) assert.ok(grid.free(c.x, c.y));
    const pts = route(grid, door.x + 0.5, door.y + 0.5, spot.cell);
    for (const p of pts) assert.ok(grid.free(Math.floor(p.x), Math.floor(p.y)), `${s.code} 路线经过 (${p.x},${p.y})`);
  }
});

test('被围死走不到时停在能到的最近处，不穿过障碍', () => {
  // 一圈货架把 (1,1) 围住
  const shelves = [];
  for (let x = 0; x <= 2; x++) for (let y = 0; y <= 2; y++) if (x !== 1 || y !== 1) shelves.push({ gx: x, gy: y });
  const grid = buildGrid(shelves);
  const pts = route(grid, 1.5, 1.5, { x: 3, y: 3 });
  for (const p of pts) assert.ok(grid.free(Math.floor(p.x), Math.floor(p.y)));
  assert.deepEqual(pts[pts.length - 1], { x: 1.5, y: 1.5 });
  assert.equal(reached(pts, { x: 3, y: 3 }), false);

  // 反过来：人在外面，目标被围在里面 → 停在围墙外离目标最近的格子（隔一个货架）
  const out = route(grid, 3.5, 3.5, { x: 1, y: 1 });
  for (const p of out) assert.ok(grid.free(Math.floor(p.x), Math.floor(p.y)));
  const end = out[out.length - 1];
  assert.equal(Math.abs(end.x - 1.5) + Math.abs(end.y - 1.5), 2);
  assert.equal(reached(out, { x: 1, y: 1 }), false);
  // 目标本身是货架（不能走）也一样，不报错
  assert.equal(reached(route(grid, 3.5, 3.5, { x: 1, y: 0 }), { x: 1, y: 0 }), false);
  // 走得到时 reached 为真
  assert.equal(reached(route(grid, 3.5, 3.5, { x: -1, y: -1 }), { x: -1, y: -1 }), true);
});

// ---------- 操作日志导出 ----------
test('操作日志按日期范围导出 Excel', async () => {
  const day = (s) => new Date(s + 'T10:00:00').getTime();
  const ins = db.prepare('INSERT INTO audit_logs (user_id, action, entity, entity_id, detail, at) VALUES (?,?,?,?,?,?)');
  ins.run(null, 'create', 'material', 1, '{"name":"早"}', day('2026-01-05'));
  ins.run(null, 'update', 'material', 2, '{"name":"中"}', day('2026-01-10'));
  ins.run(null, 'delete', 'material', 3, '{"name":"晚"}', day('2026-01-20'));
  const res = await app.inject({ method: 'GET', url: '/api/admin/audit/export?from=2026-01-06&to=2026-01-20', headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(res.statusCode, 200);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.rawPayload);
  const rows = [];
  wb.worksheets[0].eachRow((r, i) => i > 1 && rows.push(r.getCell(5).value));
  assert.deepEqual(rows.filter((v) => v !== '').map(Number), [2, 3]);

  const bad = await app.inject({ method: 'GET', url: '/api/admin/audit/export?from=2026-02-01&to=2026-01-01', headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(bad.statusCode, 400);
});
