// 看板小人：在线超时判定、寻路，以及操作日志导出的日期过滤。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildGrid, findPath, standSpot, entranceCell, route } from '../../shared/walk.js';
import { computeShelves } from '../../shared/layout.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-crew-'));
process.env.MIR_DATA = dir;

let db, presence, app, adminToken, zhang, shelfId, levelId;

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  presence = await import('../src/presence.js');
  const { saveFloor } = await import('../src/warehouse.js');
  saveFloor(0, '1F', { rowCount: 2, perRow: 3, levels: 2 });
  zhang = { id: Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('zhang','x','张三','inspector',0)`).run().lastInsertRowid), role: 'inspector', name: '张三' };
  const lv = db.prepare(`SELECT id, shelf_id FROM shelf_levels WHERE code = '1F-A02-1'`).get();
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
  assert.ok(!path.some((c) => c.x === 2 && c.y === 4), '不能穿过柱子');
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

  assert.deepEqual(entranceCell(grid, []), { x: grid.minX, y: grid.maxY - 1 });
  assert.deepEqual(entranceCell(grid, [{ type: 'door', x: 3, y: 2, w: 1, h: 1 }]), { x: 3, y: 2 });
  assert.deepEqual(entranceCell(grid, [{ type: 'door', x: 3, y: 2, w: 1, h: 1 }, { type: 'entrance', x: 0, y: 2, w: 1, h: 1 }]), { x: 0, y: 2 });
});

test('走不到时退化为直线，不会报错', () => {
  const shelves = [{ gx: 1, gy: 0 }, { gx: 0, gy: 1 }, { gx: 1, gy: 1 }];
  const grid = buildGrid(shelves);
  const pts = route(grid, 0.5, 0.5, { x: 5, y: 5 }); // 目标在网格外
  assert.equal(pts.length, 2);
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
