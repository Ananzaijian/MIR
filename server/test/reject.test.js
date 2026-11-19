// 驳回、重交、自动结案，以及“排除被驳回记录”的口径。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, svc, saveFloor;
let admin, zhang, wang; // 用户
let m1, m2, m3; // 物料 id
const H = 3600000;
const DAY = 86400000;
const T0 = new Date().setHours(9, 0, 0, 0) - 10 * DAY; // 10 天前的 09:00

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  svc = await import('../src/service.js');
  ({ saveFloor } = await import('../src/warehouse.js'));
  saveFloor(0, 'A', { kind: 'rack', rowFrom: 1, rowTo: 1, shelves: 2, levels: 2 });
  const user = (username, name, role) =>
    ({ id: Number(db.prepare('INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?,?,?,?,?)').run(username, 'x', name, role, T0).lastInsertRowid), name });
  admin = db.prepare(`SELECT id, name FROM users WHERE role = 'admin'`).get();
  zhang = user('zhang', '张三', 'inspector');
  wang = user('wang', '王五', 'inspector');
  const level = (code) => db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(code).id;
  const mat = (code, loc) =>
    Number(db.prepare('INSERT INTO materials (code, name, shelf_level_id, created_at) VALUES (?,?,?,?)').run(code, `物料${code}`, level(loc), T0).lastInsertRowid);
  m1 = mat('T1', 'A001-01-01');
  m2 = mat('T2', 'A001-01-02');
  m3 = mat('T3', 'A001-02-01');
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 不走图片处理，直接插一条照片记录
const photo = (user) => Number(db.prepare('INSERT INTO photos (user_id, file, thumb, uploaded_at) VALUES (?,?,?,?)').run(user.id, 'x.jpg', 'x.t.jpg', T0).lastInsertRowid);
const submit = (user, at, ...pairs) =>
  svc.submitInspection(user, { startedAt: at, items: pairs.map(([materialId, qty]) => ({ materialId, qty, photoIds: [photo(user)] })) }, at);
const itemOf = (inspectionId, materialId) => db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? AND material_id = ?').get(inspectionId, materialId);
const item = (id) => db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(id);
const current = (materialId, opts) => svc.currentRows(opts).find((r) => r.id === materialId);

test('驳回必须填原因；被驳回的记录作废，状态和当前数量退回到没有这条记录时的样子', () => {
  const a = submit(zhang, T0, [m1, 10]);
  const b = submit(zhang, T0 + DAY, [m1, 7]);
  assert.equal(current(m1).qty, 7);
  assert.equal(current(m1).delta, -3);

  const it = itemOf(b.id, m1);
  assert.throws(() => svc.rejectItems(admin, [it.id], '  '), /请填写驳回原因/);
  const r = svc.rejectItems(admin, [it.id], '照片看不清', T0 + DAY + H);
  assert.deepEqual(r, { rejected: 1, skipped: 0, covered: 0 });

  const row = item(it.id);
  assert.equal(row.status, 'rejected');
  assert.equal(row.reject_reason, '照片看不清');
  assert.equal(row.rejected_by, admin.id);
  assert.equal(row.rejected_at, T0 + DAY + H);

  // 当前数量取前一条有效记录，最近巡检时间也退回去
  const cur = current(m1);
  assert.equal(cur.qty, 10);
  assert.equal(cur.lastAt, T0);
  assert.equal(cur.delta, null);
  assert.equal(cur.rejected, 1);
  assert.equal(itemOf(a.id, m1).status, 'normal');

  // 同一条不能驳回两次
  assert.throws(() => svc.rejectItems(admin, [it.id], '再驳一次'), /已经驳回过/);
});

test('红色只有本人看得到：待重交数可以只数某个人的', () => {
  assert.equal(current(m1, { rejectedOf: zhang.id }).rejected, 1);
  assert.equal(current(m1, { rejectedOf: wang.id }).rejected, 0);
  const now = T0 + DAY + 2 * H;
  assert.equal(svc.locationStatus(zhang.id, now).byMaterial.get(m1).status, 'rejected');
  assert.equal(svc.locationStatus(wang.id, now).byMaterial.get(m1).status, 'idle'); // 别人看到的是“今天没人巡检”
});

test('重交：只重交这一条，不限当天，按重交时间算一次新的巡检', () => {
  const old = db.prepare(`SELECT * FROM inspection_items WHERE material_id = ? AND status = 'rejected'`).get(m1);
  const at = T0 + 5 * DAY; // 过了好几天也能重交
  assert.throws(() => svc.resubmitItem(wang, old.id, { qty: 8, photoIds: [photo(wang)] }, at), /记录不存在/); // 只有本人能重交
  assert.throws(() => svc.resubmitItem(zhang, old.id, { qty: 8, photoIds: [] }, at), /1～3 张照片/);
  const r = svc.resubmitItem(zhang, old.id, { qty: 8, photoIds: [photo(zhang)] }, at);

  const was = item(old.id);
  assert.equal(was.status, 'resubmitted');
  assert.equal(was.resubmit_item_id, r.id);
  assert.equal(was.closed_at, at);

  const fresh = item(r.id);
  assert.equal(fresh.status, 'normal');
  assert.equal(fresh.prev_qty, 10); // 变化量和上一条有效记录比，不和被驳回的那条比
  assert.equal(db.prepare('SELECT submitted_at FROM inspections WHERE id = ?').get(r.inspectionId).submitted_at, at);

  const cur = current(m1);
  assert.equal(cur.qty, 8);
  assert.equal(cur.lastAt, at);
  assert.equal(cur.rejected, 0);
  assert.throws(() => svc.resubmitItem(zhang, old.id, { qty: 9, photoIds: [photo(zhang)] }, at + H), /不需要重交/);
});

test('自动结案：驳回时已经有更晚的有效记录，当场标为已由他人覆盖', () => {
  const a = submit(zhang, T0, [m2, 20]);
  submit(wang, T0 + 2 * H, [m2, 21]); // 驳回之前别人已经巡检过
  const r = svc.rejectItems(admin, [itemOf(a.id, m2).id], '数量对不上', T0 + 3 * H);
  assert.deepEqual(r, { rejected: 1, skipped: 0, covered: 1 });
  const row = itemOf(a.id, m2);
  assert.equal(row.status, 'covered');
  assert.ok(row.rejected_at); // 被驳回次数照样算
  assert.equal(current(m2).rejected, 0);
  assert.equal(current(m2).qty, 21);
});

test('自动结案：驳回之后别人再巡检，也会结案；更早的记录不算', () => {
  submit(wang, T0 - DAY, [m3, 5]); // 更早的记录，不能用来覆盖
  const a = submit(zhang, T0, [m3, 6]);
  const id = itemOf(a.id, m3).id;
  assert.equal(svc.rejectItems(admin, [id], '照片太暗', T0 + H).covered, 0);
  assert.equal(item(id).status, 'rejected');
  assert.equal(current(m3).qty, 5);

  const b = submit(wang, T0 + 4 * H, [m3, 9]);
  assert.equal(b.covered, 1);
  assert.equal(item(id).status, 'covered');
  assert.equal(item(id).closed_at, T0 + 4 * H);
  assert.equal(current(m3).rejected, 0);
  assert.throws(() => svc.resubmitItem(zhang, id, { qty: 6, photoIds: [photo(zhang)] }), /不需要重交/);
});

test('批量驳回：跳过已经驳回的；有被驳回记录的巡检不能整次撤回', () => {
  const at = Date.now();
  const a = submit(zhang, at, [m1, 3], [m2, 4], [m3, 5]);
  const ids = [m1, m2, m3].map((m) => itemOf(a.id, m).id);
  assert.deepEqual(svc.rejectItems(admin, ids.slice(0, 1), '第一条', at + 1), { rejected: 1, skipped: 0, covered: 0 });
  assert.deepEqual(svc.rejectItems(admin, ids, '批量', at + 2), { rejected: 2, skipped: 1, covered: 0 });
  assert.equal(svc.myRejections(zhang.id).pending.length, 3);
  assert.throws(() => svc.withdrawInspection(zhang, a.id, at + 3), /不能整次撤回/);
  assert.equal(svc.inspectionDetail(a.id, at + 3).canWithdraw, false);

  // 撤销驳回：恢复为有效记录
  svc.unrejectItem(admin, ids[2], at + 4);
  assert.equal(item(ids[2]).status, 'normal');
  assert.equal(item(ids[2]).reject_reason, null);
  assert.equal(current(m3).qty, 5);
  assert.throws(() => svc.unrejectItem(admin, ids[2]), /只有待重交/);

  // 重交产生的新记录也不能撤回
  const r = svc.resubmitItem(zhang, ids[0], { qty: 3, photoIds: [photo(zhang)] }, at + 5);
  assert.throws(() => svc.withdrawInspection(zhang, r.inspectionId, at + 6), /不能撤回/);
  const mine = svc.myRejections(zhang.id);
  assert.deepEqual(mine.pending.map((x) => x.id), [ids[1]]);
  assert.ok(mine.closed.some((x) => x.id === ids[0] && x.status === 'resubmitted'));
});

test('库位状态聚合：货架层取最严重的，被驳回的记录不算已巡检', () => {
  const now = Date.now();
  const { byLevel, byMaterial } = svc.locationStatus(zhang.id, now);
  const level = (code) => db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(code).id;
  assert.equal(byMaterial.get(m1).status, 'done'); // 今天重交过
  assert.equal(byMaterial.get(m2).status, 'rejected'); // 张三自己还有一条待重交
  assert.equal(byLevel.get(level('A001-01-01')), 'done');
  assert.equal(byLevel.get(level('A001-01-02')), 'rejected');
  assert.equal(byLevel.get(level('A001-02-02')), undefined); // 空层
  // 王五看不到张三的红色；m2 今天那条被驳回了不算，最近有效的是好多天前的 → 超期
  assert.equal(svc.locationStatus(wang.id, now).byMaterial.get(m2).status, 'overdue');
});

// 新建一个物料，放在空着的 A001-02-02
const newMat = (code) =>
  Number(
    db
      .prepare('INSERT INTO materials (code, name, shelf_level_id, created_at) VALUES (?,?,?,?)')
      .run(code, `物料${code}`, db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get('A001-02-02').id, T0).lastInsertRowid,
  );

test('撤回覆盖记录：被它覆盖的驳回记录恢复为待重交；重新提交后再次结案', () => {
  const m = newMat('T4');
  const at = Date.now();
  const a = submit(zhang, at, [m, 10]);
  const id = itemOf(a.id, m).id;
  svc.rejectItems(admin, [id], '照片不清楚', at + 1);
  const b = submit(wang, at + 2, [m, 11]); // 王五巡检，张三那条自动结案
  assert.equal(item(id).status, 'covered');

  svc.withdrawInspection(wang, b.id, at + 3); // 王五又撤回了
  assert.equal(item(id).status, 'rejected');
  assert.equal(item(id).closed_at, null);
  assert.equal(current(m).rejected, 1);
  assert.equal(current(m).qty, null); // 两条都无效

  const c = svc.submitInspection(wang, { replaceId: b.id, items: [{ materialId: m, qty: 12, photoIds: [photo(wang)] }] }, at + 4);
  assert.equal(c.covered, 1);
  assert.equal(item(id).status, 'covered');
});

test('驳回已删除物料的记录：当场结案，不会卡在待重交', () => {
  const m = newMat('T5');
  const a = submit(zhang, Date.now(), [m, 3]);
  db.prepare('UPDATE materials SET deleted = 1, shelf_level_id = NULL WHERE id = ?').run(m);
  const r = svc.rejectItems(admin, [itemOf(a.id, m).id], '数量不对');
  assert.deepEqual(r, { rejected: 1, skipped: 0, covered: 1 });
  assert.equal(itemOf(a.id, m).status, 'covered');
  assert.ok(!svc.myRejections(zhang.id).pending.some((x) => x.materialId === m));
});

test('只算指定物料的状态，结果和全量一致', () => {
  const all = svc.locationStatus(zhang.id).byMaterial;
  const some = svc.locationStatus(zhang.id, Date.now(), [m1, m2]).byMaterial;
  assert.deepEqual([...some.keys()].sort(), [m1, m2].sort());
  for (const id of [m1, m2]) assert.deepEqual(some.get(id), all.get(id));
  assert.equal(svc.locationStatus(zhang.id, Date.now(), []).byMaterial.size, 0);
});
