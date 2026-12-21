// 管理员接口：账号、库位、物料、驳回、汇总、配置。
import ExcelJS from 'exceljs';
import crypto from 'node:crypto';
import { db, audit, bad, HttpError, hashPassword, DEFAULT_INSPECTOR_PWD, getSettings, setSetting, DEFAULT_SETTINGS, parseDay, fmtTime, dayStart } from '../db.js';
import { needAdmin } from './api.js';
import { listFloors, saveFloor, deleteFloor, resolveLocation, floorView, spotNames } from '../warehouse.js';
import { MATERIAL_COLS, MATERIAL_FROM, VALID, PENDING, currentRows, itemPhotos, rejectItems, unrejectItem } from '../service.js';
import { ITEM_STATUS_TEXT, REJECT_TEXT } from '../../../shared/rules.js';
import { normalizeAreaName } from '../../../shared/layout.js';
import { expiredPhotos, purgeExpired, cleanOrphans } from '../photos.js';
import { lanHosts } from '../net.js';
import { recordsChanged } from '../presence.js';
import { readSheet, previewImport, runImport, previewView } from '../importer.js';
import { categoryTree, checkCategoryId, createCategory, renameCategory, mergeCategory, deleteCategory, setUserCategoryIds } from '../categories.js';

const AUDIT_ACTION = { submit: '提交', resubmit: '重新提交', withdraw: '撤回', reject: '驳回', unreject: '撤销驳回', create: '新增', update: '修改', delete: '删除', import: '导入', merge: '合并', purge: '清理', reset: '重置' };
const AUDIT_ENTITY = { category: '类别', inspection: '巡检', item: '巡检记录', user: '账号', material: '物料', floor: '区域布局', settings: '配置', photos: '照片', board_token: '看板链接' };

// ---------- Excel ----------
async function sendXlsx(reply, filename, sheetName, columns, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width || 14 }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) ws.addRow(r);
  const buf = await wb.xlsx.writeBuffer();
  reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
    .send(Buffer.from(buf));
  return reply;
}

const MATERIAL_XLSX = [
  { header: '编码', key: 'code', width: 16 },
  { header: '名称', key: 'name', width: 24 },
  { header: '规格型号', key: 'spec', width: 22 },
  { header: '单位', key: 'unit', width: 8 },
  { header: '物料类别', key: 'category', width: 20 },
  { header: '库位', key: 'location', width: 14 },
  { header: '备注', key: 'remark', width: 24 },
];

function materialInput(b) {
  const code = String(b.code ?? '').trim();
  const name = String(b.name ?? '').trim();
  if (!code) throw bad('编码不能为空');
  if (!name) throw bad('名称不能为空');
  return {
    code,
    name,
    spec: String(b.spec ?? '').trim(),
    unit: String(b.unit ?? '').trim(),
    remark: String(b.remark ?? '').trim(),
    levelId: resolveLocation(b.location),
    categoryId: checkCategoryId(b.categoryId),
  };
}

// 物料编码唯一；已删除的同编码物料直接复用（恢复）
function upsertMaterial(m, id) {
  const same = db.prepare('SELECT id, deleted FROM materials WHERE code = ? COLLATE NOCASE').get(m.code);
  if (same && same.id !== id && !same.deleted) throw bad(`编码 ${m.code} 已存在`);
  if (id) {
    if (same && same.id !== id) db.prepare(`UPDATE materials SET code = code || '#' || id WHERE id = ?`).run(same.id);
    db.prepare('UPDATE materials SET code = ?, name = ?, spec = ?, unit = ?, remark = ?, shelf_level_id = ?, category_id = ? WHERE id = ?').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, m.categoryId, id);
    return id;
  }
  if (same) {
    db.prepare('UPDATE materials SET code = ?, name = ?, spec = ?, unit = ?, remark = ?, shelf_level_id = ?, category_id = ?, deleted = 0 WHERE id = ?').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, m.categoryId, same.id);
    return same.id;
  }
  return Number(
    db.prepare('INSERT INTO materials (code, name, spec, unit, remark, shelf_level_id, category_id, created_at) VALUES (?,?,?,?,?,?,?,?)').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, m.categoryId, Date.now()).lastInsertRowid,
  );
}

function range(q) {
  const from = parseDay(q.from);
  const to = parseDay(q.to);
  return { from: from ?? 0, to: to != null ? to + 86400000 : 8e15 };
}

export default async function admin(app) {
  app.addHook('preHandler', needAdmin);

  // ================= 账号 =================
  app.get('/users', async () => {
    const assigned = Map.groupBy(db.prepare('SELECT user_id, category_id FROM user_categories ORDER BY category_id').all(), (r) => r.user_id);
    return db
      .prepare(
        `SELECT u.id, u.username, u.name, u.role, u.enabled, u.created_at AS createdAt, u.last_ua AS lastUa, u.last_ua_at AS lastUaAt,
          (SELECT MAX(submitted_at) FROM inspections i WHERE i.user_id = u.id AND i.status = 'submitted') AS lastAt
         FROM users u ORDER BY u.role, u.username`,
      )
      .all()
      .map((u) => {
        const categoryIds = (assigned.get(u.id) || []).map((r) => r.category_id);
        return { ...u, categoryIds, bigIds: categoryIds };
      });
  });

  const adminCount = () => db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND enabled = 1`).get().n;
  const needPwdChange = (role, pw) => (role === 'inspector' && String(pw) === DEFAULT_INSPECTOR_PWD ? 1 : 0);

  app.post('/users', async (req) => {
    const b = req.body || {};
    const username = String(b.username || '').trim();
    const name = String(b.name || '').trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) throw bad('账号只能用 2～32 位字母、数字或 _ . -');
    if (!name) throw bad('姓名不能为空');
    if (String(b.password || '').length < 6) throw bad('密码至少 6 位');
    if (!['inspector', 'admin'].includes(b.role)) throw bad('角色不对');
    if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username)) throw bad('账号已存在');
    const catIds = b.categoryIds ?? b.bigIds;
    let savedCatIds;
    const mustChange = needPwdChange(b.role, b.password);
    const id = db.transaction(() => {
      const id = Number(
        db.prepare('INSERT INTO users (username, password_hash, name, role, must_change_password, created_at) VALUES (?,?,?,?,?,?)').run(username, hashPassword(b.password), name, b.role, mustChange, Date.now()).lastInsertRowid,
      );
      if (catIds != null) savedCatIds = setUserCategoryIds(id, catIds);
      return id;
    })();
    audit(req.user.id, 'create', 'user', id, { username, name, role: b.role, categoryIds: savedCatIds });
    return { id };
  });

  app.put('/users/:id', async (req) => {
    const id = Number(req.params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, '账号不存在');
    const b = req.body || {};
    const name = b.name != null ? String(b.name).trim() : u.name;
    const role = b.role ?? u.role;
    const enabled = b.enabled != null ? (b.enabled ? 1 : 0) : u.enabled;
    if (!name) throw bad('姓名不能为空');
    if (!['inspector', 'admin'].includes(role)) throw bad('角色不对');
    const losingAdmin = u.role === 'admin' && u.enabled && (role !== 'admin' || !enabled);
    if (losingAdmin && id === req.user.id) throw bad('不能停用或降级自己的账号');
    if (losingAdmin && adminCount() <= 1) throw bad('至少要保留一个可用的管理员');
    const catIds = b.categoryIds ?? b.bigIds;
    const hasPw = b.password != null && b.password !== '';
    if (hasPw && String(b.password).length < 6) throw bad('密码至少 6 位');
    let savedCatIds;
    db.transaction(() => {
      db.prepare('UPDATE users SET name = ?, role = ?, enabled = ? WHERE id = ?').run(name, role, enabled, id);
      if (catIds != null) savedCatIds = setUserCategoryIds(id, catIds);
      if (hasPw) {
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?').run(hashPassword(b.password), needPwdChange(role, b.password), id);
        if (id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      } else if (role === 'admin' && u.must_change_password) {
        db.prepare('UPDATE users SET must_change_password = 0 WHERE id = ?').run(id);
      }
      if (!enabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    })();
    audit(req.user.id, 'update', 'user', id, { name, role, enabled, categoryIds: savedCatIds, passwordReset: hasPw });
    return { ok: true };
  });

  app.delete('/users/:id', async (req) => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw bad('不能删除自己的账号');
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, '账号不存在');
    if (db.prepare('SELECT 1 FROM inspections WHERE user_id = ? LIMIT 1').get(id)) throw bad('该账号已有巡检记录，不能删除，可以改为停用');
    if (u.role === 'admin' && u.enabled && adminCount() <= 1) throw bad('至少要保留一个可用的管理员');
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    audit(req.user.id, 'delete', 'user', id, { username: u.username, name: u.name });
    return { ok: true };
  });

  // ================= 楼层与布局 =================
  app.get('/floors', async () => {
    const counts = new Map(
      db
        .prepare(
          `SELECT s.floor_id AS id, COUNT(m.id) AS n FROM shelves s JOIN shelf_levels sl ON sl.shelf_id = s.id
           JOIN materials m ON m.shelf_level_id = sl.id AND m.deleted = 0 GROUP BY s.floor_id`,
        )
        .all()
        .map((r) => [r.id, r.n]),
    );
    return listFloors().map((f) => ({ ...f, materials: counts.get(f.id) || 0, names: f.layout.kind === 'spot' ? spotNames(f.id) : {} }));
  });
  app.post('/floors', async (req) => {
    const id = saveFloor(0, req.body?.name, req.body?.layout, req.body?.names);
    audit(req.user.id, 'create', 'floor', id, { name: req.body?.name });
    return floorView(db.prepare('SELECT * FROM floors WHERE id = ?').get(id));
  });
  app.put('/floors/:id', async (req) => {
    const id = saveFloor(Number(req.params.id), req.body?.name, req.body?.layout, req.body?.names);
    audit(req.user.id, 'update', 'floor', id, { layout: req.body?.layout, names: req.body?.names });
    return floorView(db.prepare('SELECT * FROM floors WHERE id = ?').get(id));
  });
  app.delete('/floors/:id', async (req) => {
    deleteFloor(Number(req.params.id));
    audit(req.user.id, 'delete', 'floor', Number(req.params.id), null);
    return { ok: true };
  });

  // ================= 类别 =================
  app.get('/categories', async () => categoryTree());
  app.post('/categories', async (req) => {
    const id = createCategory(req.body?.parentId, req.body?.name);
    audit(req.user.id, 'create', 'category', id, req.body);
    return { id };
  });
  app.put('/categories/:id', async (req) => {
    const old = renameCategory(Number(req.params.id), req.body?.name);
    audit(req.user.id, 'update', 'category', old.id, { before: old.name, after: req.body?.name });
    return { ok: true };
  });
  app.post('/categories/:id/merge', async (req) => {
    const r = mergeCategory(Number(req.params.id), Number(req.body?.into));
    audit(req.user.id, 'merge', 'category', Number(req.body?.into), r);
    return { ok: true };
  });
  app.delete('/categories/:id', async (req) => {
    const old = deleteCategory(Number(req.params.id));
    audit(req.user.id, 'delete', 'category', old.id, { name: old.name });
    return { ok: true };
  });

  // ================= 物料 =================
  const materialWhere = (q) => {
    const where = ['m.deleted = 0'];
    const args = [];
    const kw = String(q.q || '').trim();
    if (kw) {
      const like = `%${kw.replace(/[%_]/g, '')}%`;
      where.push('(m.code LIKE ? OR m.name LIKE ? OR m.spec LIKE ? OR sl.code LIKE ? OR lsh.name LIKE ? OR c.name LIKE ? OR cb.name LIKE ? OR m.remark LIKE ?)');
      args.push(like, like, like, like, like, like, like, like);
    }
    if (q.unplaced === '1') where.push('m.shelf_level_id IS NULL');
    if (q.location) {
      where.push('sl.code = ?');
      args.push(String(q.location));
    }
    // 按库位逐级筛：area（区域字母）→ row（排号，堆放区是堆放位号）→ level（层）→ shelf（架）；库位编码是 排-层-架
    const area = normalizeAreaName(q.area);
    if (area) {
      const n = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
      const [row, level, shelf] = [n(q.row), n(q.level), n(q.shelf)];
      const p2 = (v) => (v ? String(v).padStart(2, '0') : '__');
      let pattern;
      if (!row) pattern = `${area}%`;
      else if (JSON.parse(db.prepare('SELECT layout FROM floors WHERE name = ?').get(area)?.layout || '{}').kind === 'spot') pattern = `${area}${String(row).padStart(2, '0')}`;
      else pattern = `${area}${String(row).padStart(3, '0')}-${p2(level)}-${p2(shelf)}`;
      where.push('sl.code LIKE ?');
      args.push(pattern);
    }
    if (q.categoryId === 'none') where.push('m.category_id IS NULL');
    else if (Number(q.categoryId)) {
      where.push('(c.id = ? OR c.parent_id = ?)');
      args.push(Number(q.categoryId), Number(q.categoryId));
    }
    return { sql: where.join(' AND '), args };
  };

  app.get('/materials', async (req) => {
    const { sql, args } = materialWhere(req.query);
    const size = Math.min(200, Number(req.query.size) || 50);
    const page = Math.max(1, Number(req.query.page) || 1);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM ${MATERIAL_FROM} WHERE ${sql}`).get(...args).n;
    const rows = db.prepare(`SELECT ${MATERIAL_COLS} FROM ${MATERIAL_FROM} WHERE ${sql} ORDER BY m.code LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size);
    return { total, rows };
  });

  // 批量设库位（或清空）：只改库位，不动别的资料
  app.post('/materials/locate', async (req) => {
    const ids = [...new Set((req.body?.ids || []).map(Number).filter(Number.isInteger))];
    if (!ids.length) throw bad('没有选物料');
    const levelId = resolveLocation(req.body?.location);
    const before = db.prepare(`SELECT m.id, m.code, sl.code AS location FROM materials m LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE m.deleted = 0 AND m.id IN (${ids.join(',')})`).all();
    if (before.length !== ids.length) throw bad('有物料不存在或已删除，请刷新后重试');
    db.prepare(`UPDATE materials SET shelf_level_id = ? WHERE id IN (${ids.join(',')})`).run(levelId);
    audit(req.user.id, 'update', 'material', ids.length === 1 ? ids[0] : null, { locate: req.body?.location || null, before });
    return { ok: true, count: ids.length };
  });

  app.get('/materials/export', async (req, reply) => {
    const { sql, args } = materialWhere(req.query);
    const rows = db.prepare(`SELECT ${MATERIAL_COLS} FROM ${MATERIAL_FROM} WHERE ${sql} ORDER BY m.code`).all(...args);
    return sendXlsx(reply, '物料清单.xlsx', '物料', MATERIAL_XLSX, rows);
  });

  app.get('/materials/template', async (req, reply) =>
    sendXlsx(reply, '物料导入模板.xlsx', '物料', MATERIAL_XLSX, [
      { code: 'M-0001', name: '六角螺栓', spec: 'M8×30 镀锌', unit: '盒', category: '紧固件_螺栓', location: 'A001-01-01', remark: '示例行，导入前请删除' },
      { code: 'M-0002', name: '编织袋', spec: '50cm×67cm', unit: '个', category: '辅材_包装', location: 'F32', remark: '堆放区的库位只写区域和编号' },
    ]),
  );

  app.post('/materials', async (req) => {
    const id = db.transaction(() => upsertMaterial(materialInput(req.body || {}), 0))();
    audit(req.user.id, 'create', 'material', id, req.body);
    return { id };
  });

  app.put('/materials/:id', async (req) => {
    const id = Number(req.params.id);
    const old = db.prepare('SELECT * FROM materials WHERE id = ? AND deleted = 0').get(id);
    if (!old) throw new HttpError(404, '物料不存在');
    db.transaction(() => upsertMaterial(materialInput(req.body || {}), id))();
    audit(req.user.id, 'update', 'material', id, { before: old, after: req.body });
    return { ok: true };
  });

  app.delete('/materials/:id', async (req) => {
    const id = Number(req.params.id);
    const old = db.prepare('SELECT * FROM materials WHERE id = ? AND deleted = 0').get(id);
    if (!old) throw new HttpError(404, '物料不存在');
    // 有巡检记录的物料只做标记删除，保住历史
    if (db.prepare('SELECT 1 FROM inspection_items WHERE material_id = ? LIMIT 1').get(id)) {
      db.prepare('UPDATE materials SET deleted = 1, shelf_level_id = NULL WHERE id = ?').run(id);
      // 物料没了，还没重交的驳回记录也就不用重交了
      db.prepare(`UPDATE inspection_items SET status = 'covered', closed_at = ?, updated_at = ? WHERE material_id = ? AND status = 'rejected'`).run(Date.now(), Date.now(), id);
    } else {
      db.prepare('UPDATE photos SET material_id = NULL WHERE material_id = ?').run(id);
      db.prepare('DELETE FROM materials WHERE id = ?').run(id);
    }
    audit(req.user.id, 'delete', 'material', id, old);
    return { ok: true };
  });

  // Excel 导入：先整表校验，有一行出错就整体不导入，并逐行报告。
  // 不带 confirm=1 只预览（将新建的类别、区域、排、货架）；带 confirm=1 才真正导入
  app.post('/materials/import', async (req) => {
    const file = await req.file();
    if (!file) throw bad('没有收到文件');
    const sheet = await readSheet(await file.toBuffer());
    // 重复编码的选择：{ 编码: 第几行 | -1 都不导入 }，表单字段 choices（JSON，要放在文件前面）
    let choices = {};
    try {
      choices = JSON.parse(String(file.fields.choices?.value || '{}')) || {};
    } catch {
      throw bad('重复编码的选择格式不对，请重新预览');
    }
    const preview = previewImport(sheet, choices);
    if (!preview.ok || req.query.confirm !== '1') {
      if (!preview.materials && !preview.skipped && preview.ok) throw bad('文件里没有数据行');
      return previewView(preview);
    }
    const r = runImport(preview);
    audit(req.user.id, 'import', 'material', null, { ...r, skipped: preview.skipped, newCategories: preview.newCategories.length, newShelves: preview.newShelves, spotNames: preview.spotNames.length });
    return { ...previewView(preview), done: true, ...r };
  });

  // ================= 驳回 =================
  // 驳回单条或批量驳回，必须填原因
  // 驳回、撤销驳回会改变看板上巡检员卡片和日历：通知看板重取（不细分是谁的）
  app.post('/items/reject', async (req) => {
    const out = rejectItems(req.user, req.body?.ids, req.body?.reason);
    recordsChanged(null);
    return out;
  });
  // 撤销驳回（只限还没重交的）
  app.post('/items/:id/unreject', async (req) => {
    const out = unrejectItem(req.user, Number(req.params.id));
    recordsChanged(null);
    return out;
  });

  // 驳回记录：待重交 / 已重交 / 已由他人覆盖
  app.get('/rejections', async (req, reply) => {
    const q = req.query;
    const { from, to } = range(q);
    const where = [`ins.status = 'submitted'`, `it.status != 'normal'`, 'it.rejected_at >= ?', 'it.rejected_at < ?'];
    const args = [from, to];
    const state = { pending: 'rejected', resubmitted: 'resubmitted', covered: 'covered' }[q.state];
    if (state) {
      where.push('it.status = ?');
      args.push(state);
    }
    if (q.userId) {
      where.push('ins.user_id = ?');
      args.push(Number(q.userId));
    }
    const kw = String(q.q || '').trim();
    if (kw) {
      const like = `%${kw.replace(/[%_]/g, '')}%`;
      where.push('(m.code LIKE ? OR m.name LIKE ? OR sl.code LIKE ? OR it.reject_reason LIKE ?)');
      args.push(like, like, like, like);
    }
    const base = `FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
      JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
      LEFT JOIN users r ON r.id = it.rejected_by WHERE ${where.join(' AND ')}`;
    const cols = `it.id, it.inspection_id AS inspectionId, it.material_id AS materialId, it.qty, it.status, it.reject_reason AS rejectReason,
      it.rejected_at AS rejectedAt, it.closed_at AS closedAt, it.resubmit_item_id AS resubmitItemId, ins.submitted_at AS submittedAt,
      u.name AS userName, r.name AS rejecterName, m.code, m.name, m.spec, m.unit, sl.code AS location`;
    const order = 'ORDER BY it.rejected_at DESC, it.id DESC';
    const recCols = `it.id, it.qty, it.status, ins.submitted_at AS at, u.name AS userName
      FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id`;
    const byId = db.prepare(`SELECT ${recCols} WHERE it.id = ?`);
    const cover = db.prepare(`SELECT ${recCols} WHERE it.material_id = ? AND ${VALID} AND ins.submitted_at > ? ORDER BY ins.submitted_at, it.id LIMIT 1`);
    // 重交后的新记录，或者覆盖它的那条记录
    const next = (r) => (r.status === 'resubmitted' ? byId.get(r.resubmitItemId) : r.status === 'covered' ? cover.get(r.materialId, r.submittedAt) : null) || null;

    if (q.export === '1') {
      const rows = db.prepare(`SELECT ${cols} ${base} ${order} LIMIT 100000`).all(...args);
      return sendXlsx(
        reply,
        '驳回记录.xlsx',
        '驳回记录',
        [
          { header: '驳回时间', key: 'rejTime', width: 18 },
          { header: '巡检人', key: 'userName', width: 10 },
          { header: '编码', key: 'code', width: 14 },
          { header: '名称', key: 'name', width: 22 },
          { header: '规格型号', key: 'spec', width: 20 },
          { header: '库位', key: 'location', width: 12 },
          { header: '原记录时间', key: 'time', width: 18 },
          { header: '原数量', key: 'qty', width: 10 },
          { header: '单位', key: 'unit', width: 8 },
          { header: '驳回原因', key: 'rejectReason', width: 30 },
          { header: '驳回人', key: 'rejecterName', width: 10 },
          { header: '状态', key: 'state', width: 16 },
          { header: '新记录时间', key: 'nextTime', width: 18 },
          { header: '新记录登记人', key: 'nextUser', width: 13 },
          { header: '新记录数量', key: 'nextQty', width: 11 },
        ],
        rows.map((r) => {
          const n = next(r);
          return {
            ...r,
            rejTime: fmtTime(r.rejectedAt),
            time: fmtTime(r.submittedAt),
            state: REJECT_TEXT[r.status],
            nextTime: n ? fmtTime(n.at) : '',
            nextUser: n?.userName || '',
            nextQty: n?.qty ?? null,
          };
        }),
      );
    }
    const size = Math.min(200, Number(q.size) || 30);
    const page = Math.max(1, Number(q.page) || 1);
    const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
    const counts = Object.fromEntries(
      db
        .prepare(`SELECT it.status AS s, COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.status = 'submitted' AND it.status != 'normal' GROUP BY it.status`)
        .all()
        .map((r) => [r.s, r.n]),
    );
    const rows = db
      .prepare(`SELECT ${cols} ${base} ${order} LIMIT ? OFFSET ?`)
      .all(...args, size, (page - 1) * size)
      .map((r) => {
        const n = next(r);
        return { ...r, photos: itemPhotos(r.id), next: n && { ...n, photos: itemPhotos(n.id) } };
      });
    return { total, rows, counts: { pending: counts.rejected || 0, resubmitted: counts.resubmitted || 0, covered: counts.covered || 0 } };
  });

  // ================= 汇总 =================
  // 巡检明细
  app.get('/reports/details', async (req, reply) => {
    const q = req.query;
    const { from, to } = range(q);
    const where = [`ins.status = 'submitted'`, 'ins.submitted_at >= ?', 'ins.submitted_at < ?'];
    const args = [from, to];
    if (q.userId) {
      where.push('ins.user_id = ?');
      args.push(Number(q.userId));
    }
    const kw = String(q.q || '').trim();
    if (kw) {
      const like = `%${kw.replace(/[%_]/g, '')}%`;
      where.push('(m.code LIKE ? OR m.name LIKE ? OR sl.code LIKE ?)');
      args.push(like, like, like);
    }
    if (q.status === 'normal') where.push(`it.status = 'normal'`);
    else if (q.status === 'rejected') where.push(`it.status != 'normal'`);
    const base = `FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
      JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE ${where.join(' AND ')}`;
    // 上次数量现算：取这条之前最近的一条有效记录，前一条事后被驳回也不会算进来（it.prev_qty 只是提交当时的快照）
    const cols = `it.id, it.inspection_id AS inspectionId, ins.submitted_at AS submittedAt, ins.received_at AS receivedAt, ins.offline, ins.clock_skew AS clockSkew,
      u.name AS userName, m.code, m.name, m.spec, m.unit,
      sl.code AS location, it.qty, it.status, it.reject_reason AS rejectReason, it.rejected_at AS rejectedAt,
      (SELECT p.qty FROM inspection_items p JOIN inspections pi ON pi.id = p.inspection_id
       WHERE p.material_id = it.material_id AND pi.status = 'submitted' AND p.status = 'normal'
         AND (pi.submitted_at < ins.submitted_at OR (pi.submitted_at = ins.submitted_at AND p.id < it.id))
       ORDER BY pi.submitted_at DESC, p.id DESC LIMIT 1) AS prevQty,
      (SELECT o.id FROM inspection_items o WHERE o.resubmit_item_id = it.id) AS resubmitOf`;
    const order = 'ORDER BY ins.submitted_at DESC, it.id DESC';
    // 上传时手机钟和服务器钟差太多：时间是按偏差校正过的，但手机钟本身不准，标出来让管理员留意
    const skewLimit = getSettings().clock_skew_minutes * 60000;
    const flags = (r) => ({ offline: !!r.offline, clockBad: Math.abs(r.clockSkew || 0) > skewLimit });
    if (q.export === '1') {
      const rows = db.prepare(`SELECT ${cols} ${base} ${order} LIMIT 100000`).all(...args);
      return sendXlsx(
        reply,
        '巡检明细.xlsx',
        '巡检明细',
        [
          { header: '提交时间', key: 'time', width: 18 },
          { header: '巡检人', key: 'userName', width: 10 },
          { header: '编码', key: 'code', width: 14 },
          { header: '名称', key: 'name', width: 22 },
          { header: '规格型号', key: 'spec', width: 20 },
          { header: '库位', key: 'location', width: 12 },
          { header: '数量', key: 'qty', width: 10 },
          { header: '单位', key: 'unit', width: 8 },
          { header: '上次数量', key: 'prevQty', width: 10 },
          { header: '变化', key: 'delta', width: 10 },
          { header: '状态', key: 'statusText', width: 22 },
          { header: '驳回原因', key: 'rejectReason', width: 30 },
          { header: '备注', key: 'note', width: 14 },
          { header: '上传时间', key: 'received', width: 18 },
        ],
        rows.map((r) => {
          const f = flags(r);
          return {
            ...r,
            time: fmtTime(r.submittedAt),
            received: f.offline ? fmtTime(r.receivedAt) : '',
            delta: r.prevQty != null ? r.qty - r.prevQty : null,
            statusText: ITEM_STATUS_TEXT[r.status],
            note: [r.resubmitOf ? '驳回后重交' : '', f.offline ? '离线补传' : '', f.clockBad ? '手机时间可疑' : ''].filter(Boolean).join('；'),
          };
        }),
      );
    }
    const size = Math.min(200, Number(q.size) || 30);
    const page = Math.max(1, Number(q.page) || 1);
    const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
    const rows = db
      .prepare(`SELECT ${cols} ${base} ${order} LIMIT ? OFFSET ?`)
      .all(...args, size, (page - 1) * size)
      .map((r) => ({ ...r, ...flags(r), photos: itemPhotos(r.id) }));
    return { total, rows };
  });

  // 物料当前数量
  app.get('/reports/current', async (req, reply) => {
    let rows = currentRows();
    const kw = String(req.query.q || '').trim().toLowerCase();
    if (kw) rows = rows.filter((r) => [r.code, r.name, r.spec, r.location].some((v) => String(v || '').toLowerCase().includes(kw)));
    if (req.query.changed === '1') rows = rows.filter((r) => r.delta);
    if (req.query.export === '1') {
      return sendXlsx(
        reply,
        '物料当前数量.xlsx',
        '当前数量',
        [
          ...MATERIAL_XLSX.slice(0, 5),
          { header: '最新数量', key: 'qty', width: 10 },
          { header: '上次数量', key: 'prevQty', width: 10 },
          { header: '变化量', key: 'delta', width: 10 },
          { header: '登记人', key: 'lastUser', width: 10 },
          { header: '登记时间', key: 'time', width: 18 },
        ],
        rows.map((r) => ({ ...r, time: r.lastAt ? fmtTime(r.lastAt) : '' })),
      );
    }
    return { total: rows.length, rows };
  });

  // 人员统计
  app.get('/reports/users', async (req, reply) => {
    const { from, to } = range(req.query);
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.name, u.enabled,
           COUNT(DISTINCT ins.id) AS inspections, COUNT(it.id) AS items,
           COALESCE(SUM(it.status != 'normal'), 0) AS rejected, COALESCE(SUM(it.status = 'rejected'), 0) AS pending,
           MAX(ins.submitted_at) AS lastAt
         FROM users u
         LEFT JOIN inspections ins ON ins.user_id = u.id AND ins.status = 'submitted' AND ins.submitted_at >= ? AND ins.submitted_at < ?
         LEFT JOIN inspection_items it ON it.inspection_id = ins.id
         WHERE u.role = 'inspector' GROUP BY u.id ORDER BY items DESC, u.username`,
      )
      .all(from, to);
    if (req.query.export === '1') {
      return sendXlsx(
        reply,
        '人员统计.xlsx',
        '人员统计',
        [
          { header: '账号', key: 'username' },
          { header: '姓名', key: 'name' },
          { header: '巡检次数', key: 'inspections' },
          { header: '登记条数', key: 'items' },
          { header: '被驳回次数', key: 'rejected' },
          { header: '其中待重交', key: 'pending' },
          { header: '最近巡检', key: 'time', width: 18 },
        ],
        rows.map((r) => ({ ...r, time: r.lastAt ? fmtTime(r.lastAt) : '' })),
      );
    }
    return rows;
  });

  // ================= 配置 =================
  app.get('/settings', async () => getSettings());

  // 本机局域网地址：看板链接要发给大屏和手机，不能写 localhost
  app.get('/lan-hosts', async () => ({ hosts: lanHosts() }));

  app.put('/settings', async (req) => {
    const b = req.body || {};
    const rules = {
      overdue_days: [1, 90, true],
      photo_retain_days: [30, 3650, true],
      change_pct: [1, 1000, true],
      clock_skew_minutes: [1, 1440, true],
    };
    const before = getSettings();
    for (const [k, [min, max, isInt]] of Object.entries(rules)) {
      if (b[k] == null || b[k] === '') continue;
      const n = Number(b[k]);
      if (!Number.isFinite(n) || n < min || n > max || (isInt && !Number.isInteger(n))) throw bad(`${k} 应在 ${min}～${max} 之间${isInt ? '（整数）' : ''}`);
      setSetting(k, n);
    }
    if (b.board_title != null) setSetting('board_title', String(b.board_title).trim().slice(0, 40) || DEFAULT_SETTINGS.board_title);
    audit(req.user.id, 'update', 'settings', null, { before, after: getSettings() });
    return getSettings();
  });

  app.post('/settings/board-token', async (req) => {
    setSetting('board_token', crypto.randomBytes(12).toString('hex'));
    audit(req.user.id, 'reset', 'board_token', null, null);
    return getSettings();
  });

  // ================= 照片清理 =================
  app.get('/photos/expired', async () => {
    const total = db.prepare('SELECT COUNT(*) AS n FROM photos WHERE purged = 0').get().n;
    return { expired: expiredPhotos().length, total, retainDays: getSettings().photo_retain_days };
  });

  app.post('/photos/purge', async (req) => {
    const n = purgeExpired();
    const orphans = cleanOrphans();
    audit(req.user.id, 'purge', 'photos', null, { purged: n, orphans });
    return { purged: n };
  });

  // ================= 操作日志：只提供导出 =================
  app.get('/audit/export', async (req, reply) => {
    const to = parseDay(req.query.to) ?? dayStart();
    const from = parseDay(req.query.from) ?? to - 29 * 86400000;
    if (from > to) throw bad('开始日期不能晚于结束日期');
    const rows = db
      .prepare(
        `SELECT a.action, a.entity, a.entity_id AS entityId, a.detail, a.at, u.name AS userName
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.at >= ? AND a.at < ? ORDER BY a.id`,
      )
      .all(from, to + 86400000);
    return sendXlsx(
      reply,
      '操作日志.xlsx',
      '操作日志',
      [
        { header: '时间', key: 'time', width: 18 },
        { header: '操作人', key: 'userName', width: 10 },
        { header: '操作', key: 'action', width: 10 },
        { header: '对象', key: 'entity', width: 10 },
        { header: '对象 ID', key: 'entityId', width: 9 },
        { header: '详情', key: 'detail', width: 80 },
      ],
      rows.map((r) => ({
        time: fmtTime(r.at),
        userName: r.userName || '',
        action: AUDIT_ACTION[r.action] || r.action,
        entity: AUDIT_ENTITY[r.entity] || r.entity,
        entityId: r.entityId ?? '',
        detail: r.detail || '',
      })),
    );
  });

  // 侧栏角标
  app.get('/summary', async () => ({
    // 待重交的驳回记录数
    pending: db.prepare(`SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ${PENDING}`).get().n,
    todayItems: db.prepare(`SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ${VALID} AND ins.submitted_at >= ?`).get(dayStart()).n,
  }));
}
