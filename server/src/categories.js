// 物料类别：两层（大类 → 小类）。物料挂小类，巡检员可负责大类或小类。
import { db, bad, HttpError } from './db.js';
import { cleanCategoryName, parseCategory } from '../../shared/category.js';

/** 物料查询里拼类别用的 JOIN 和列（别名 c = 小类，cb = 大类） */
export const CATEGORY_JOIN = `LEFT JOIN categories c ON c.id = m.category_id LEFT JOIN categories cb ON cb.id = c.parent_id`;
export const CATEGORY_COLS = `m.category_id AS categoryId, c.parent_id AS bigId, cb.name AS bigName, c.name AS smallName,
  CASE WHEN c.id IS NULL THEN '' ELSE cb.name || '_' || c.name END AS category`;

/** 大类 → 小类，带物料数及直属负责的巡检员人数 */
export function categoryTree() {
  const all = db.prepare('SELECT id, parent_id AS parentId, name FROM categories ORDER BY name').all();
  const counts = new Map(db.prepare('SELECT category_id AS id, COUNT(*) AS n FROM materials WHERE deleted = 0 AND category_id IS NOT NULL GROUP BY category_id').all().map((r) => [r.id, r.n]));
  const users = new Map(db.prepare('SELECT category_id AS id, COUNT(*) AS n FROM user_categories GROUP BY category_id').all().map((r) => [r.id, r.n]));
  const byParent = Map.groupBy(all.filter((c) => c.parentId), (c) => c.parentId);
  return all
    .filter((c) => !c.parentId)
    .map((b) => {
      const children = (byParent.get(b.id) || []).map((s) => ({ id: s.id, name: s.name, users: users.get(s.id) || 0, count: counts.get(s.id) || 0 }));
      return { id: b.id, name: b.name, users: users.get(b.id) || 0, count: children.reduce((a, s) => a + s.count, 0), children };
    });
}

/** 大类 → 小类（不含负责人数，供手机端和离线包用） */
export function publicCategoryTree() {
  return categoryTree().map(({ users: _, children, ...b }) => ({ ...b, children: children.map(({ users: __, ...s }) => s) }));
}

function checkName(name) {
  const n = cleanCategoryName(name);
  if (!n) throw bad('类别名称不能为空');
  if (n.includes('_')) throw bad('类别名称里不能有下划线“_”（它用来分隔大类和小类）');
  if (n.length > 40) throw bad('类别名称太长');
  return n;
}

const findCat = (parentId, name) => db.prepare('SELECT id FROM categories WHERE IFNULL(parent_id, 0) = ? AND name = ?').get(parentId || 0, name)?.id;

/** 找到或新建 大类/小类，返回小类 id */
export function ensureCategory(big, small) {
  big = checkName(big);
  small = checkName(small);
  let bid = findCat(0, big);
  if (!bid) bid = Number(db.prepare('INSERT INTO categories (parent_id, name) VALUES (NULL, ?)').run(big).lastInsertRowid);
  let sid = findCat(bid, small);
  if (!sid) sid = Number(db.prepare('INSERT INTO categories (parent_id, name) VALUES (?, ?)').run(bid, small).lastInsertRowid);
  return sid;
}

/** 导入表里的类别文字 → 小类 id（不存在就建）；没有类别返回 null */
export function categoryFromText(text) {
  const c = parseCategory(text);
  return c ? ensureCategory(c.big, c.small) : null;
}

/** 只查不建：类别文字对应的小类 id；不存在返回 undefined */
export function findCategoryByText(text) {
  const c = parseCategory(text);
  if (!c) return null;
  const bid = findCat(0, c.big);
  return bid ? findCat(bid, c.small) : undefined;
}

/** 表单里传来的类别 id：必须是已有的小类；空 = 没有类别 */
export function checkCategoryId(v) {
  if (v == null || v === '' || v === 0) return null;
  const c = db.prepare('SELECT id, parent_id FROM categories WHERE id = ?').get(Number(v));
  if (!c) throw bad('类别不存在，请刷新后重选');
  if (!c.parent_id) throw bad('请选到小类');
  return c.id;
}

export function createCategory(parentId, name) {
  name = checkName(name);
  parentId = parentId ? Number(parentId) : null;
  if (parentId) {
    const p = db.prepare('SELECT parent_id FROM categories WHERE id = ?').get(parentId);
    if (!p) throw new HttpError(404, '大类不存在');
    if (p.parent_id) throw bad('小类下面不能再分');
  }
  if (findCat(parentId, name)) throw bad(`类别“${name}”已存在`);
  return Number(db.prepare('INSERT INTO categories (parent_id, name) VALUES (?, ?)').run(parentId, name).lastInsertRowid);
}

export function renameCategory(id, name) {
  name = checkName(name);
  const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!c) throw new HttpError(404, '类别不存在');
  const dup = findCat(c.parent_id, name);
  if (dup && dup !== id) throw bad(`同一层已经有“${name}”了，要合并请用“合并”`);
  db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, id);
  return c;
}

/**
 * 把 id 合并进 intoId（同一层才能合并）：
 * - 小类：物料和负责该小类的巡检员移过去（已负责目标整个大类的不重复挂小类），删掉原小类
 * - 大类：小类逐个移过去（目标里有同名小类的再合并），负责原大类/小类的巡检员一并移过去并去重，删掉原大类
 */
export function mergeCategory(id, intoId) {
  const a = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  const b = db.prepare('SELECT * FROM categories WHERE id = ?').get(intoId);
  if (!a || !b) throw new HttpError(404, '类别不存在');
  if (a.id === b.id) throw bad('不能合并到自己');
  if (!!a.parent_id !== !!b.parent_id) throw bad('只能大类并大类、小类并小类');
  const moveSmallAssignees = (fromSmall, toSmall, targetBig) => {
    db.prepare(
      `INSERT OR IGNORE INTO user_categories (user_id, category_id)
       SELECT uc.user_id, ? FROM user_categories uc
       WHERE uc.category_id = ?
         AND NOT EXISTS (SELECT 1 FROM user_categories p WHERE p.user_id = uc.user_id AND p.category_id = ?)`,
    ).run(toSmall, fromSmall, targetBig);
  };
  db.transaction(() => {
    if (a.parent_id) {
      db.prepare('UPDATE materials SET category_id = ? WHERE category_id = ?').run(b.id, a.id);
      moveSmallAssignees(a.id, b.id, b.parent_id);
    } else {
      for (const s of db.prepare('SELECT * FROM categories WHERE parent_id = ?').all(a.id)) {
        const same = findCat(b.id, s.name);
        if (same) {
          db.prepare('UPDATE materials SET category_id = ? WHERE category_id = ?').run(same, s.id);
          moveSmallAssignees(s.id, same, b.id);
          db.prepare('DELETE FROM categories WHERE id = ?').run(s.id);
        } else {
          db.prepare('UPDATE categories SET parent_id = ? WHERE id = ?').run(b.id, s.id);
        }
      }
      db.prepare('INSERT OR IGNORE INTO user_categories (user_id, category_id) SELECT user_id, ? FROM user_categories WHERE category_id = ?').run(b.id, a.id);
      // 已负责目标整个大类的巡检员，不再保留其下的冗余小类
      db.prepare(
        `DELETE FROM user_categories
         WHERE category_id IN (SELECT id FROM categories WHERE parent_id = ?)
           AND user_id IN (SELECT user_id FROM user_categories WHERE category_id = ?)`,
      ).run(b.id, b.id);
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(a.id);
  })();
  return { from: a.name, into: b.name };
}

/** 只能删空的：小类下没有物料；大类下没有小类（负责它的巡检员会自动去掉） */
export function deleteCategory(id) {
  const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!c) throw new HttpError(404, '类别不存在');
  if (c.parent_id) {
    const n = db.prepare('SELECT COUNT(*) AS n FROM materials WHERE category_id = ? AND deleted = 0').get(id).n;
    if (n) throw bad(`还有 ${n} 种物料属于这个小类，不能删除。可以先合并到别的小类`);
    db.prepare('UPDATE materials SET category_id = NULL WHERE category_id = ?').run(id); // 已删除的物料
  } else if (db.prepare('SELECT 1 FROM categories WHERE parent_id = ?').get(id)) {
    throw bad('大类下还有小类，不能删除');
  }
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  return c;
}

/** 巡检员负责的类别 id（可混含大类和小类） */
export function userCategoryIds(userId) {
  return db.prepare('SELECT category_id AS id FROM user_categories WHERE user_id = ? ORDER BY category_id').all(userId).map((r) => r.id);
}

/** 设置巡检员负责的类别（允许大类和小类混选；选了大类时自动去掉该大类下的冗余小类） */
export function setUserCategoryIds(userId, ids) {
  if (!Array.isArray(ids)) throw bad('类别不对');
  const parsed = [];
  for (const raw of ids) {
    if (typeof raw === 'boolean' || raw === null || (typeof raw === 'string' && !raw.trim())) throw bad('类别不对');
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw bad('类别不对');
    parsed.push(n);
  }
  const unique = [...new Set(parsed)];
  const rows = [];
  for (const id of unique) {
    const c = db.prepare('SELECT id, parent_id FROM categories WHERE id = ?').get(id);
    if (!c) throw bad('类别不存在，请刷新后重选');
    rows.push(c);
  }
  const bigSet = new Set(rows.filter((c) => !c.parent_id).map((c) => c.id));
  const clean = rows.filter((c) => !c.parent_id || !bigSet.has(c.parent_id)).map((c) => c.id).sort((a, b) => a - b);
  db.transaction(() => {
    db.prepare('DELETE FROM user_categories WHERE user_id = ?').run(userId);
    for (const id of clean) db.prepare('INSERT INTO user_categories (user_id, category_id) VALUES (?, ?)').run(userId, id);
  })();
  return clean;
}
