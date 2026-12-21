// 物料类别：导入文字的清洗、建类别、合并、删除、巡检员负责的大类。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCategory, categoryLabels } from '../../shared/category.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-test-'));
process.env.MIR_DATA = dir;

let db, cat;
before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  cat = await import('../src/categories.js');
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const mat = (code, categoryId) => Number(db.prepare('INSERT INTO materials (code, name, category_id, created_at) VALUES (?,?,?,?)').run(code, code, categoryId, 0).lastInsertRowid);
const catOf = (id) => db.prepare(`SELECT cb.name || '_' || c.name AS t FROM materials m JOIN categories c ON c.id = m.category_id JOIN categories cb ON cb.id = c.parent_id WHERE m.id = ?`).get(id)?.t;

test('类别文字清洗', () => {
  assert.deepEqual(parseCategory('电料类_断路器'), { big: '电料类', small: '断路器' });
  assert.deepEqual(parseCategory(' 专机件-锂业项目 '), { big: '专机件', small: '锂业项目' });
  assert.deepEqual(parseCategory('汽配件-农用车'), { big: '汽配件', small: '农用车' });
  assert.deepEqual(parseCategory('笔'), { big: '笔', small: '其他' });
  assert.deepEqual(parseCategory('汽配件_拖拉机/拖车'), { big: '汽配件', small: '拖拉机/拖车' });
  assert.equal(parseCategory('#N/A'), null);
  assert.equal(parseCategory(''), null);
  assert.equal(parseCategory(null), null);
});

test('导入时建类别：同名复用', () => {
  const a = cat.categoryFromText('电料类_断路器');
  const b = cat.categoryFromText('电料类_断路器');
  const c = cat.categoryFromText('电料类_电缆');
  assert.equal(a, b);
  assert.notEqual(a, c);
  const tree = cat.categoryTree();
  const big = tree.find((t) => t.name === '电料类');
  assert.deepEqual(big.children.map((s) => s.name).sort(), ['断路器', '电缆'].sort());
  assert.equal(cat.findCategoryByText('电料类_开关'), undefined);
  assert.equal(cat.findCategoryByText('电料类_电缆'), c);
});

test('表单只能选小类', () => {
  const big = cat.categoryTree().find((t) => t.name === '电料类');
  assert.throws(() => cat.checkCategoryId(big.id), /小类/);
  assert.equal(cat.checkCategoryId(''), null);
});

test('合并小类：物料跟着走', () => {
  const s1 = cat.categoryFromText('五金_螺丝');
  const s2 = cat.categoryFromText('五金_螺钉');
  const m = mat('M-1', s1);
  cat.mergeCategory(s1, s2);
  assert.equal(catOf(m), '五金_螺钉');
  assert.equal(db.prepare('SELECT 1 FROM categories WHERE id = ?').get(s1), undefined);
});

test('合并大类：同名小类合并，其余移过去，负责人跟着走', () => {
  const a1 = cat.categoryFromText('五金件_螺钉');
  const a2 = cat.categoryFromText('五金件_扳手');
  const m1 = mat('M-2', a1);
  const m2 = mat('M-3', a2);
  const bigA = db.prepare('SELECT parent_id AS id FROM categories WHERE id = ?').get(a1).id;
  const bigB = db.prepare(`SELECT id FROM categories WHERE parent_id IS NULL AND name = '五金'`).get().id;
  const uid = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u1','x','张三','inspector',0)`).run().lastInsertRowid);
  const uSmallCollide = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u1b','x','张三乙','inspector',0)`).run().lastInsertRowid);
  const uBigTarget = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u1c','x','张三丙','inspector',0)`).run().lastInsertRowid);
  cat.setUserCategoryIds(uid, [bigA]);
  cat.setUserCategoryIds(uSmallCollide, [a1, a2]);
  cat.setUserCategoryIds(uBigTarget, [bigB, a2]); // 负责目标大类 B，同时也挂了 A 下的非同名小类 a2
  const targetSame = db.prepare(`SELECT id FROM categories WHERE parent_id = ? AND name = '螺钉'`).get(bigB).id;
  cat.mergeCategory(bigA, bigB);
  assert.equal(catOf(m1), '五金_螺钉');
  assert.equal(catOf(m2), '五金_扳手');
  assert.deepEqual(cat.userCategoryIds(uid), [bigB]);
  assert.deepEqual(cat.userCategoryIds(uSmallCollide), [targetSame, a2].sort((x, y) => x - y));
  assert.deepEqual(cat.userCategoryIds(uBigTarget), [bigB]); // 迁入 B 后冗余小类 a2 自动清理
  assert.throws(() => cat.mergeCategory(a2, bigB), /大类并大类/);
});

test('只能删空类别；巡检员可混合负责大类与小类，选大类自动去重子小类', () => {
  const s = cat.categoryFromText('劳保类_手套');
  const s2 = cat.categoryFromText('劳保类_安全帽');
  mat('M-4', s);
  assert.throws(() => cat.deleteCategory(s), /还有 1 种物料/);
  const big = db.prepare('SELECT parent_id AS id FROM categories WHERE id = ?').get(s).id;
  assert.throws(() => cat.deleteCategory(big), /还有小类/);
  assert.throws(() => cat.renameCategory(s, 'a_b'), /下划线/);

  const uid = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u2','x','李四','inspector',0)`).run().lastInsertRowid);
  // 只选小类
  assert.deepEqual(cat.setUserCategoryIds(uid, [s]), [s]);
  assert.deepEqual(cat.userCategoryIds(uid), [s]);
  // 大类和其下小类同时传，只保留大类；外加另一个大类的小类
  const otherSmall = cat.categoryFromText('电料类_断路器');
  assert.deepEqual(cat.setUserCategoryIds(uid, [big, s, s2, otherSmall]), [big, otherSmall].sort((a, b) => a - b));
  assert.deepEqual(categoryLabels(cat.categoryTree(), [big, otherSmall]), ['劳保类', '电料类_断路器']);
  // 非法输入直接报错，不能静默清空原负责范围
  for (const badInput of [['abc'], [0], [-1], [true], [''], [null]]) {
    assert.throws(() => cat.setUserCategoryIds(uid, badInput), /类别不对/);
  }
  assert.deepEqual(cat.userCategoryIds(uid), [big, otherSmall].sort((a, b) => a - b));
});

test('合并小类：负责原小类的巡检员迁过去，已负责目标整个大类的不重复挂小类', () => {
  const s1 = cat.categoryFromText('管件_弯头');
  const s2 = cat.categoryFromText('管件_三通');
  const big = db.prepare('SELECT parent_id AS id FROM categories WHERE id = ?').get(s1).id;
  const uSmall = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u3','x','王五','inspector',0)`).run().lastInsertRowid);
  const uBig = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('u4','x','赵六','inspector',0)`).run().lastInsertRowid);
  cat.setUserCategoryIds(uSmall, [s1]);
  cat.setUserCategoryIds(uBig, [big]);
  cat.mergeCategory(s1, s2);
  assert.deepEqual(cat.userCategoryIds(uSmall), [s2]);
  assert.deepEqual(cat.userCategoryIds(uBig), [big]);
});

test('在线 API：mine=1 精确筛选大类+指定小类，且后台改用户保证事务原子性', async () => {
  const { buildApp } = await import('../src/index.js');
  const app = await buildApp();
  try {
    const sKeep = cat.categoryFromText('轴承类_深沟球');
    const sSkip = cat.categoryFromText('轴承类_圆锥');
    const sBigChild = cat.categoryFromText('密封件_油封');
    const bigSeal = db.prepare('SELECT parent_id AS id FROM categories WHERE id = ?').get(sBigChild).id;
    mat('MINE-KEEP', sKeep);
    mat('MINE-SKIP', sSkip);
    mat('MINE-BIG', sBigChild);

    const adminId = db.prepare(`SELECT id FROM users WHERE role = 'admin'`).get().id;
    const inspId = Number(db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('mine1','x','筛选员','inspector',0)`).run().lastInsertRowid);
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run('tok-admin', adminId, Date.now());
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run('tok-insp', inspId, Date.now());

    // 巡检员自选：整个密封件大类 + 轴承类_深沟球（不含轴承类_圆锥）
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/my/categories',
      headers: { authorization: 'Bearer tok-insp' },
      payload: { categoryIds: [bigSeal, sBigChild, sKeep] },
    });
    assert.equal(putRes.statusCode, 200);
    assert.deepEqual(putRes.json(), [bigSeal, sKeep].sort((a, b) => a - b));

    // mine=1 搜索：应命中 MINE-KEEP 与 MINE-BIG，不命中 MINE-SKIP
    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/materials?q=MINE-&mine=1',
      headers: { authorization: 'Bearer tok-insp' },
    });
    assert.equal(searchRes.statusCode, 200);
    assert.deepEqual(searchRes.json().map((m) => m.code).sort(), ['MINE-BIG', 'MINE-KEEP']);

    // 后台 PUT /users/:id 传入非法类别时，姓名修改必须一起回滚
    const badRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/users/${inspId}`,
      headers: { authorization: 'Bearer tok-admin' },
      payload: { name: '不应该写入', categoryIds: [999999] },
    });
    assert.equal(badRes.statusCode, 400);
    assert.equal(db.prepare('SELECT name FROM users WHERE id = ?').get(inspId).name, '筛选员');
  } finally {
    await app.close();
  }
});
