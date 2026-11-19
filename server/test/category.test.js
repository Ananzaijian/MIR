// 物料类别：导入文字的清洗、建类别、合并、删除、巡检员负责的大类。用临时目录里的真实数据库跑。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCategory } from '../../shared/category.js';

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
  cat.setUserBigIds(uid, [bigA]);
  cat.mergeCategory(bigA, bigB);
  assert.equal(catOf(m1), '五金_螺钉');
  assert.equal(catOf(m2), '五金_扳手');
  assert.deepEqual(cat.userBigIds(uid), [bigB]);
  assert.throws(() => cat.mergeCategory(a2, bigB), /大类并大类/);
});

test('只能删空类别；巡检员只能负责大类', () => {
  const s = cat.categoryFromText('劳保类_手套');
  mat('M-4', s);
  assert.throws(() => cat.deleteCategory(s), /还有 1 种物料/);
  const big = db.prepare('SELECT parent_id AS id FROM categories WHERE id = ?').get(s).id;
  assert.throws(() => cat.deleteCategory(big), /还有小类/);
  assert.throws(() => cat.setUserBigIds(1, [s]), /只对应大类/);
  assert.throws(() => cat.renameCategory(s, 'a_b'), /下划线/);
});
