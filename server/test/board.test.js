// 看板右侧：巡检员卡片（最近一次、超期大类、被驳回）和巡检日历。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, svc, cards, calendar, cats;
let admin, zhang, wang, li;
let hw1, hw2, el1, kit1; // 物料：五金件×2、电料类、厨房工具
const DAY = 86400000;
const TODAY = new Date().setHours(0, 0, 0, 0);
const NOW = TODAY + 18 * 3600000; // 今天 18:00
const at = (daysAgo, h = 10) => TODAY - daysAgo * DAY + h * 3600000;

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  svc = await import('../src/service.js');
  cats = await import('../src/categories.js');
  ({ inspectorCards: cards, inspectionCalendar: calendar } = await import('../src/inspectors.js'));
  const { saveFloor } = await import('../src/warehouse.js');
  saveFloor(0, 'A', { kind: 'rack', rowFrom: 1, rowTo: 1, shelves: 2, levels: 2 });
  saveFloor(0, 'F', { kind: 'spot', rowFrom: 1, rowTo: 5 });
  const user = (username, name, enabled = 1) =>
    ({ id: Number(db.prepare('INSERT INTO users (username, password_hash, name, role, enabled, created_at) VALUES (?,?,?,?,?,?)').run(username, 'x', name, 'inspector', enabled, at(40)).lastInsertRowid), name, role: 'inspector' });
  admin = db.prepare(`SELECT id, name FROM users WHERE role = 'admin'`).get();
  zhang = user('zhang', '张三');
  wang = user('wang', '王五');
  li = user('li', '李四', 0); // 停用的不上看板
  const level = (code) => db.prepare('SELECT id FROM shelf_levels WHERE code = ?').get(code).id;
  const mat = (code, loc, cat) =>
    Number(db.prepare('INSERT INTO materials (code, name, shelf_level_id, category_id, created_at) VALUES (?,?,?,?,?)').run(code, `物料${code}`, level(loc), cats.categoryFromText(cat), at(40)).lastInsertRowid);
  hw1 = mat('H1', 'A001-01-01', '五金件_螺丝');
  hw2 = mat('H2', 'F01', '五金件_螺母');
  el1 = mat('E1', 'A001-02-01', '电料类_电线');
  kit1 = mat('K1', 'A001-01-02', '厨房工具_锅');
  cats.categoryFromText('空大类_没东西'); // 没物料的大类不算超期
  const big = (name) => db.prepare('SELECT id FROM categories WHERE parent_id IS NULL AND name = ?').get(name).id;
  cats.setUserCategoryIds(zhang.id, [big('五金件'), big('电料类'), big('厨房工具'), big('空大类')]);
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const photo = (user) => Number(db.prepare('INSERT INTO photos (user_id, file, thumb, uploaded_at) VALUES (?,?,?,?)').run(user.id, 'x.jpg', 'x.t.jpg', NOW).lastInsertRowid);
const submit = (user, when, ...mats) => svc.submitInspection(user, { startedAt: when, items: mats.map((materialId) => ({ materialId, qty: 1, photoIds: [photo(user), photo(user)] })) }, when);
const itemOf = (inspectionId, materialId) => db.prepare('SELECT id FROM inspection_items WHERE inspection_id = ? AND material_id = ?').get(inspectionId, materialId).id;
const card = (u, now = NOW) => cards(now).find((c) => c.id === u.id);

test('还没人巡过：负责的大类都算“从未巡检”，没物料的大类不算；停用的人不显示', () => {
  const c = card(zhang);
  assert.equal(c.bigs, 4);
  assert.equal(c.last, null);
  assert.deepEqual(c.overdue.map((b) => [b.name, b.days]).sort(), [['五金件', null], ['厨房工具', null], ['电料类', null]]);
  assert.equal(card(wang).bigs, 0);
  assert.equal(card(wang).overdue.length, 0);
  assert.equal(card(li), undefined);
});

test('大类有人（任何人）在超期天数内去过就不算超期；超过的写天数，从未巡检的排最前', () => {
  submit(wang, at(10), el1); // 电料类 10 天前王五去过
  submit(zhang, at(3), hw1); // 五金件 3 天前
  const c = card(zhang);
  assert.deepEqual(c.overdue.map((b) => [b.name, b.days]), [['厨房工具', null], ['电料类', 10]]);
});

test('最近一次巡检：时间、巡了几种、去了哪些区域、那次的照片（最多 3 张）', () => {
  const r = submit(zhang, at(0, 9), hw1, hw2);
  const c = card(zhang);
  assert.equal(c.last.at, at(0, 9));
  assert.equal(c.last.count, 2);
  assert.deepEqual(c.last.floors, ['A', 'F']);
  assert.equal(c.last.photos.length, 3);
  assert.match(c.last.photos[0].thumb, /^\/photos\//);
  assert.ok(r.id);
});

test('排序：有超期的在前；其余按最近一次从新到旧', () => {
  // 张三有超期（厨房工具从未巡检），排第一；王五没负责大类，排后面
  assert.deepEqual(cards(NOW).map((c) => c.name), ['张三', '王五']);
  db.prepare('DELETE FROM user_categories WHERE user_id = ?').run(zhang.id);
  submit(wang, at(0, 11), el1);
  assert.deepEqual(cards(NOW).map((c) => c.name), ['王五', '张三']);
  const big = (name) => db.prepare('SELECT id FROM categories WHERE parent_id IS NULL AND name = ?').get(name).id;
  cats.setUserCategoryIds(zhang.id, [big('五金件'), big('电料类'), big('厨房工具'), big('空大类')]);
});

test('被驳回还没重交的条数显示在卡片上', () => {
  const r = submit(zhang, at(2), kit1);
  svc.rejectItems(admin, [itemOf(r.id, kit1)], '照片看不清', at(2, 12));
  assert.equal(card(zhang).rejected, 1);
  // 被驳回的记录不算“去过”：厨房工具仍然从未巡检
  assert.deepEqual(card(zhang).overdue[0], { name: '厨房工具', days: null });
});

test('巡检日历：30 天，最后一天是今天；格子是没被驳回的种数，全被驳回是 -1，没去是 0；撤回的不算', () => {
  const cal = calendar(NOW);
  assert.equal(cal.dates.length, 30);
  const p2 = (n) => String(n).padStart(2, '0');
  const d = new Date(TODAY);
  assert.equal(cal.dates[29], `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`);
  const row = (u) => cal.rows.find((r) => r.id === u.id).days;
  assert.equal(row(zhang)[29], 2); // 今天巡了 H1、H2
  assert.equal(row(zhang)[29 - 2], -1); // 前天交的全被驳回
  assert.equal(row(zhang)[29 - 3], 1);
  assert.equal(row(zhang)[29 - 1], 0);
  assert.equal(row(wang)[29 - 10], 1);
  assert.equal(cal.rows.find((r) => r.id === li.id), undefined);

  const w = submit(wang, at(1), el1);
  assert.equal(row(wang)[29 - 1], 0);
  assert.equal(calendar(NOW).rows.find((r) => r.id === wang.id).days[29 - 1], 1);
  svc.withdrawInspection(wang, w.id, at(1, 11));
  assert.equal(calendar(NOW).rows.find((r) => r.id === wang.id).days[29 - 1], 0);
});

test('只负责小类时：按小类各自算超期，同大类下的其他小类巡过不算；小类本身巡过即消超期', () => {
  const smallNut = db.prepare(`SELECT c.id FROM categories c JOIN categories cb ON cb.id = c.parent_id WHERE cb.name = '五金件' AND c.name = '螺母'`).get().id;
  const smallEmpty = db.prepare(`SELECT c.id FROM categories c JOIN categories cb ON cb.id = c.parent_id WHERE cb.name = '空大类' AND c.name = '没东西'`).get().id;
  const bigEl = db.prepare(`SELECT id FROM categories WHERE parent_id IS NULL AND name = '电料类'`).get().id;
  // 王五负责 1 个大类（电料类，今天巡过） + 2 个小类（五金件_螺母：hw2 今天巡过；先测一个 10 天前的或从未巡过的小类）
  const smallPot = db.prepare(`SELECT c.id FROM categories c JOIN categories cb ON cb.id = c.parent_id WHERE cb.name = '厨房工具' AND c.name = '锅'`).get().id;
  cats.setUserCategoryIds(wang.id, [bigEl, smallNut, smallPot, smallEmpty]);
  const c1 = card(wang);
  assert.equal(c1.bigs, 1);
  assert.equal(c1.smalls, 3);
  // 厨房工具_锅 还没有效巡检记录 → 超期；即使同大类的另一小类（厨房工具_铲）今天巡过，也不消除 厨房工具_锅 的超期
  const lv = db.prepare(`SELECT id FROM shelf_levels WHERE code = 'A001-01-02'`).get().id;
  const kit2 = Number(db.prepare('INSERT INTO materials (code, name, shelf_level_id, category_id, created_at) VALUES (?,?,?,?,?)').run('K2', '物料K2', lv, cats.categoryFromText('厨房工具_铲'), at(40)).lastInsertRowid);
  submit(wang, at(0, 11), kit2);
  assert.deepEqual(card(wang).overdue, [{ name: '厨房工具_锅', days: null }]);
  // 巡一次 厨房工具_锅 后超期消除
  submit(wang, at(0, 12), kit1);
  assert.deepEqual(card(wang).overdue, []);
});
