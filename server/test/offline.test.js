// 离线巡检：手机上记的时间（校正手机钟偏差）、断网重试不重复入库、物料已删除的跳过、晚到的记录不盖掉更新的数量、离线资料包。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, svc, bundleOf;
let admin, zhang, wang;
let m1, m2, m3;
const MIN = 60000;
const H = 60 * MIN;
const NOW = new Date().setHours(17, 0, 0, 0); // 今天 17:00 回到有网的地方

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  svc = await import('../src/service.js');
  ({ offlineBundle: bundleOf } = await import('../src/offline.js'));
  const { saveFloor } = await import('../src/warehouse.js');
  saveFloor(0, 'A', { kind: 'rack', rowFrom: 1, rowTo: 1, shelves: 2, levels: 2 });
  saveFloor(0, 'F', { kind: 'spot', rowFrom: 1, rowTo: 3 }, { F02: '卸货平台' });
  const user = (username, name) => ({ id: Number(db.prepare('INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?,?,?,?,?)').run(username, 'x', name, 'inspector', NOW - 40 * 24 * H).lastInsertRowid), name, role: 'inspector' });
  admin = db.prepare(`SELECT id, name FROM users WHERE role = 'admin'`).get();
  zhang = user('zhang', '张三');
  wang = user('wang', '王五');
  const level = (code) => db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(code).id;
  const mat = (code, loc) => Number(db.prepare('INSERT INTO materials (code, name, shelf_level_id, created_at) VALUES (?,?,?,?)').run(code, `物料${code}`, level(loc), NOW - 40 * 24 * H).lastInsertRowid);
  m1 = mat('T1', 'A001-01-01');
  m2 = mat('T2', 'A001-02-01');
  m3 = mat('T3', 'F02');
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const photo = (u) => Number(db.prepare('INSERT INTO photos (user_id, file, thumb, uploaded_at) VALUES (?,?,?,?)').run(u.id, 'x.jpg', 'x.t.jpg', NOW).lastInsertRowid);
const ins = (id) => db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
const itemOf = (inspectionId, materialId) => db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? AND material_id = ?').get(inspectionId, materialId);
const current = (id) => svc.currentRows({ ids: [id] })[0];

test('手机钟快了 30 分钟、3 小时后才上传：时间按偏差校正，记下收到时间，标离线', () => {
  const skew = 30 * MIN; // 手机钟比服务器快 30 分钟
  const phone = (t) => t + skew;
  const r = svc.submitInspection(
    zhang,
    {
      clientId: 'c-1',
      clientNow: phone(NOW),
      startedAt: phone(NOW - 4 * H),
      submittedAt: phone(NOW - 3 * H),
      items: [{ materialId: m1, qty: 10, at: phone(NOW - 3.5 * H), photoIds: [photo(zhang)] }],
    },
    NOW,
  );
  const row = ins(r.id);
  assert.equal(row.submitted_at, NOW - 3 * H);
  assert.equal(row.started_at, NOW - 4 * H);
  assert.equal(row.received_at, NOW);
  assert.equal(row.clock_skew, skew);
  assert.equal(row.offline, 1);
  assert.equal(itemOf(r.id, m1).at, NOW - 3.5 * H);
  assert.equal(current(m1).lastAt, NOW - 3 * H); // “最近一次”是巡检时间，不是上传时间
});

test('有网当场提交的不算离线；没传手机时间的（老手机页面）照旧用服务器时间', () => {
  const a = svc.submitInspection(wang, { clientId: 'w-1', clientNow: NOW + 2000, submittedAt: NOW - 1000, items: [{ materialId: m2, qty: 3, photoIds: [photo(wang)] }] }, NOW);
  assert.equal(ins(a.id).offline, 0);
  assert.equal(ins(a.id).submitted_at, NOW - 3000);
  const b = svc.submitInspection(wang, { items: [{ materialId: m3, qty: 1, photoIds: [photo(wang)] }] }, NOW + 5000);
  assert.equal(ins(b.id).submitted_at, NOW + 5000);
  assert.equal(ins(b.id).offline, 0);
});

test('手机上的时间不会晚于服务器现在', () => {
  const r = svc.submitInspection(wang, { clientNow: NOW, submittedAt: NOW + 10 * MIN, items: [{ materialId: m3, qty: 2, photoIds: [photo(wang)] }] }, NOW + 6000);
  assert.ok(ins(r.id).submitted_at <= NOW + 6000);
});

test('断网重试：同一个 clientId 只入库一次', () => {
  const payload = { clientId: 'c-retry', clientNow: NOW, submittedAt: NOW - H, items: [{ materialId: m2, qty: 7, photoIds: [photo(zhang)] }] };
  const a = svc.submitInspection(zhang, payload, NOW);
  const b = svc.submitInspection(zhang, { ...payload, items: [{ materialId: m2, qty: 7, photoIds: [photo(zhang)] }] }, NOW + 1000);
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM inspections WHERE client_id = 'c-retry'`).get().n, 1);
  // 别人用同样的 clientId 不冲突
  const c = svc.submitInspection(wang, { ...payload, items: [{ materialId: m2, qty: 8, photoIds: [photo(wang)] }] }, NOW + 2000);
  assert.notEqual(c.id, a.id);
});

test('离线期间物料被删除：那条跳过、在 skipped 里返回，其余照常；全被删了就不建巡检', () => {
  const gone = Number(db.prepare(`INSERT INTO materials (code, name, deleted, created_at) VALUES ('GONE', '已删物料', 1, ?)`).run(NOW).lastInsertRowid);
  const r = svc.submitInspection(
    zhang,
    { clientId: 'c-del', clientNow: NOW, submittedAt: NOW - H, items: [{ materialId: gone, qty: 1, photoIds: [photo(zhang)] }, { materialId: m3, qty: 4, photoIds: [photo(zhang)] }] },
    NOW,
  );
  assert.equal(r.count, 1);
  assert.deepEqual(r.skipped, [{ materialId: gone, reason: '物料已在系统里删除' }]);
  const none = svc.submitInspection(zhang, { clientId: 'c-del2', clientNow: NOW, submittedAt: NOW - H, items: [{ materialId: gone, qty: 1, photoIds: [photo(zhang)] }] }, NOW);
  assert.equal(none.id, null);
  assert.equal(none.skipped.length, 1);
});

test('晚到的离线记录插在中间：当前数量取巡检时间最新的，前后两条的“上次数量”接上', () => {
  const T = NOW - 10 * H;
  const fresh = Number(db.prepare(`INSERT INTO materials (code, name, created_at) VALUES ('ORD', '排序物料', ?)`).run(T - H).lastInsertRowid);
  const first = svc.submitInspection(wang, { clientNow: T, submittedAt: T, items: [{ materialId: fresh, qty: 100, photoIds: [photo(wang)] }] }, T);
  const later = svc.submitInspection(wang, { clientNow: T + 4 * H, submittedAt: T + 4 * H, items: [{ materialId: fresh, qty: 80, photoIds: [photo(wang)] }] }, T + 4 * H);
  // 张三 T+2h 在库里离线清点了 90，T+8h 才传上来
  const mid = svc.submitInspection(zhang, { clientId: 'c-mid', clientNow: T + 8 * H, submittedAt: T + 2 * H, items: [{ materialId: fresh, qty: 90, photoIds: [photo(zhang)] }] }, T + 8 * H);
  assert.equal(current(fresh).qty, 80); // 王五 T+4h 的更新，不被盖掉
  assert.equal(itemOf(mid.id, fresh).prev_qty, 100);
  assert.equal(itemOf(later.id, fresh).prev_qty, 90);
  assert.ok(first.id);
});

test('离线资料包：物料按列给，带库位层级、堆放位名称；红色只算本人的', () => {
  const r = svc.submitInspection(wang, { clientNow: NOW, submittedAt: NOW, items: [{ materialId: m1, qty: 11, photoIds: [photo(wang)] }] }, NOW + 7000);
  svc.rejectItems(admin, [itemOf(r.id, m1).id], '看不清', NOW + 8000);
  const b = bundleOf(zhang.id, NOW + 9000);
  const rows = b.materials.map((x) => Object.fromEntries(b.columns.map((c, i) => [c, x[i]])));
  const t1 = rows.find((x) => x.code === 'T1');
  assert.equal(t1.myRejected, 0); // 是王五被驳回，张三看不到红
  assert.equal(bundleOf(wang.id, NOW + 9000).materials.find((x) => x[1] === 'T1')[b.columns.indexOf('myRejected')], 1);
  const f = b.floors.find((x) => x.name === 'F');
  assert.equal(f.kind, 'spot');
  const f2 = f.rows.find((x) => x.row === 2);
  assert.equal(f2.name, '卸货平台');
  assert.equal(f2.shelves[0].levels[0].code, 'F02');
  const a = b.floors.find((x) => x.name === 'A');
  assert.deepEqual(a.rows[0].shelves.map((s) => s.levels.length), [2, 2]);
  assert.equal(b.overdueDays, 7);
});

test('撤回后修改重新提交：超时重试（同一个 clientId）认得出来，不报“只有已撤回的才能重新提交”', () => {
  const T = NOW + 20000;
  const a = svc.submitInspection(zhang, { clientId: 'c-orig', clientNow: T, submittedAt: T, items: [{ materialId: m2, qty: 5, photoIds: [photo(zhang)] }] }, T);
  svc.withdrawInspection(zhang, a.id, T + 1000);
  const payload = { clientId: 'c-replace', clientNow: T + 2000, submittedAt: T + 2000, replaceId: a.id, items: [{ materialId: m2, qty: 6, photoIds: [photo(zhang)] }] };
  const r1 = svc.submitInspection(zhang, payload, T + 2000);
  assert.equal(r1.id, a.id);
  const r2 = svc.submitInspection(zhang, { ...payload, items: [{ materialId: m2, qty: 6, photoIds: [photo(zhang)] }] }, T + 3000);
  assert.equal(r2.id, a.id);
  assert.equal(r2.duplicate, true);
  assert.equal(itemOf(a.id, m2).qty, 6);
});
