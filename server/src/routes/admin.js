// 管理员接口：账号、库位、物料、审核、汇总、配置。
import ExcelJS from 'exceljs';
import crypto from 'node:crypto';
import { db, audit, bad, HttpError, hashPassword, getSettings, setSetting, DEFAULT_SETTINGS, parseDay, fmtTime, dayStart } from '../db.js';
import { needAdmin } from './api.js';
import { listFloors, saveFloor, deleteFloor, resolveLocation, floorView } from '../warehouse.js';
import { MATERIAL_COLS, MATERIAL_FROM, currentRows, itemPhotos } from '../service.js';
import { expiredPhotos, purgeExpired, cleanOrphans } from '../photos.js';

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
  { header: '库位', key: 'location', width: 14 },
  { header: '备注', key: 'remark', width: 24 },
];

const STATUS_TEXT = { normal: '正常', suspect: '待审核', rejected: '已驳回', approved: '已通过' };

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
  };
}

// 物料编码唯一；已删除的同编码物料直接复用（恢复）
function upsertMaterial(m, id) {
  const same = db.prepare('SELECT id, deleted FROM materials WHERE code = ? COLLATE NOCASE').get(m.code);
  if (same && same.id !== id && !same.deleted) throw bad(`编码 ${m.code} 已存在`);
  if (id) {
    if (same && same.id !== id) db.prepare(`UPDATE materials SET code = code || '#' || id WHERE id = ?`).run(same.id);
    db.prepare('UPDATE materials SET code = ?, name = ?, spec = ?, unit = ?, remark = ?, shelf_level_id = ? WHERE id = ?').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, id);
    return id;
  }
  if (same) {
    db.prepare('UPDATE materials SET code = ?, name = ?, spec = ?, unit = ?, remark = ?, shelf_level_id = ?, deleted = 0 WHERE id = ?').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, same.id);
    return same.id;
  }
  return Number(
    db.prepare('INSERT INTO materials (code, name, spec, unit, remark, shelf_level_id, created_at) VALUES (?,?,?,?,?,?,?)').run(m.code, m.name, m.spec, m.unit, m.remark, m.levelId, Date.now()).lastInsertRowid,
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
  app.get('/users', async () =>
    db
      .prepare(
        `SELECT u.id, u.username, u.name, u.role, u.enabled, u.created_at AS createdAt,
          (SELECT MAX(submitted_at) FROM inspections i WHERE i.user_id = u.id AND i.status = 'submitted') AS lastAt
         FROM users u ORDER BY u.role, u.username`,
      )
      .all(),
  );

  const adminCount = () => db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND enabled = 1`).get().n;

  app.post('/users', async (req) => {
    const b = req.body || {};
    const username = String(b.username || '').trim();
    const name = String(b.name || '').trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) throw bad('账号只能用 2～32 位字母、数字或 _ . -');
    if (!name) throw bad('姓名不能为空');
    if (String(b.password || '').length < 6) throw bad('密码至少 6 位');
    if (!['inspector', 'admin'].includes(b.role)) throw bad('角色不对');
    if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username)) throw bad('账号已存在');
    const id = Number(db.prepare('INSERT INTO users (username, password_hash, name, role, created_at) VALUES (?,?,?,?,?)').run(username, hashPassword(b.password), name, b.role, Date.now()).lastInsertRowid);
    audit(req.user.id, 'create', 'user', id, { username, name, role: b.role });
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
    db.prepare('UPDATE users SET name = ?, role = ?, enabled = ? WHERE id = ?').run(name, role, enabled, id);
    if (b.password != null && b.password !== '') {
      if (String(b.password).length < 6) throw bad('密码至少 6 位');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(b.password), id);
      if (id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (!enabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(req.user.id, 'update', 'user', id, { name, role, enabled, passwordReset: !!b.password });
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
    return listFloors().map((f) => ({ ...f, materials: counts.get(f.id) || 0 }));
  });
  app.post('/floors', async (req) => {
    const id = saveFloor(0, req.body?.name, req.body?.layout);
    audit(req.user.id, 'create', 'floor', id, { name: req.body?.name });
    return floorView(db.prepare('SELECT * FROM floors WHERE id = ?').get(id));
  });
  app.put('/floors/:id', async (req) => {
    const id = saveFloor(Number(req.params.id), req.body?.name, req.body?.layout);
    audit(req.user.id, 'update', 'floor', id, { layout: req.body?.layout });
    return floorView(db.prepare('SELECT * FROM floors WHERE id = ?').get(id));
  });
  app.delete('/floors/:id', async (req) => {
    deleteFloor(Number(req.params.id));
    audit(req.user.id, 'delete', 'floor', Number(req.params.id), null);
    return { ok: true };
  });

  // ================= 物料 =================
  const materialWhere = (q) => {
    const where = ['m.deleted = 0'];
    const args = [];
    const kw = String(q.q || '').trim();
    if (kw) {
      const like = `%${kw.replace(/[%_]/g, '')}%`;
      where.push('(m.code LIKE ? OR m.name LIKE ? OR m.spec LIKE ? OR sl.code LIKE ?)');
      args.push(like, like, like, like);
    }
    if (q.unplaced === '1') where.push('m.shelf_level_id IS NULL');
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

  app.get('/materials/export', async (req, reply) => {
    const { sql, args } = materialWhere(req.query);
    const rows = db.prepare(`SELECT ${MATERIAL_COLS} FROM ${MATERIAL_FROM} WHERE ${sql} ORDER BY m.code`).all(...args);
    return sendXlsx(reply, '物料清单.xlsx', '物料', MATERIAL_XLSX, rows);
  });

  app.get('/materials/template', async (req, reply) =>
    sendXlsx(reply, '物料导入模板.xlsx', '物料', MATERIAL_XLSX, [
      { code: 'M-0001', name: '六角螺栓', spec: 'M8×30 镀锌', unit: '盒', location: '1F-A01-1', remark: '示例行，导入前请删除' },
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
    } else {
      db.prepare('UPDATE photos SET material_id = NULL WHERE material_id = ?').run(id);
      db.prepare('DELETE FROM materials WHERE id = ?').run(id);
    }
    audit(req.user.id, 'delete', 'material', id, old);
    return { ok: true };
  });

  // Excel 导入：先整表校验，有一行出错就整体不导入，并逐行报告
  app.post('/materials/import', async (req) => {
    const file = await req.file();
    if (!file) throw bad('没有收到文件');
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(await file.toBuffer());
    } catch {
      throw bad('无法读取这个文件，请使用 .xlsx 格式（可以先下载导入模板）');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw bad('文件里没有工作表');
    const text = (cell) => String(cell.text ?? '').trim();
    const head = {};
    ws.getRow(1).eachCell((cell, col) => {
      const h = text(cell).replace(/\s/g, '');
      const key = { 编码: 'code', 物料编码: 'code', 名称: 'name', 物料名称: 'name', 规格型号: 'spec', 规格: 'spec', 型号: 'spec', 单位: 'unit', 库位: 'location', 备注: 'remark' }[h];
      if (key) head[key] = col;
    });
    const missing = ['code', 'name'].filter((k) => !head[k]);
    if (missing.length) throw bad('表头缺少必需的列：编码、名称。请参考导入模板。');

    const errors = [];
    const parsed = [];
    const seen = new Map();
    for (let i = 2; i <= ws.rowCount; i++) {
      const row = ws.getRow(i);
      const b = {};
      for (const [k, col] of Object.entries(head)) b[k] = text(row.getCell(col));
      if (!Object.values(b).some(Boolean)) continue; // 空行
      try {
        const m = materialInput(b);
        const key = m.code.toLowerCase();
        if (seen.has(key)) throw bad(`编码 ${m.code} 与第 ${seen.get(key)} 行重复`);
        seen.set(key, i);
        parsed.push(m);
      } catch (e) {
        errors.push({ row: i, code: b.code || '', message: e.message });
      }
    }
    if (errors.length) return { ok: false, errors, total: parsed.length + errors.length };
    if (!parsed.length) throw bad('文件里没有数据行');
    let created = 0;
    let updated = 0;
    db.transaction(() => {
      for (const m of parsed) {
        const ex = db.prepare('SELECT id, deleted FROM materials WHERE code = ? COLLATE NOCASE').get(m.code);
        upsertMaterial(m, ex && !ex.deleted ? ex.id : 0);
        if (ex && !ex.deleted) updated++;
        else created++;
      }
    })();
    audit(req.user.id, 'import', 'material', null, { created, updated });
    return { ok: true, created, updated };
  });

  // ================= 审核 =================
  app.get('/review', async (req) => {
    const done = req.query.tab === 'done';
    const items = db
      .prepare(
        `SELECT it.id, it.inspection_id AS inspectionId, it.qty, it.prev_qty AS prevQty, it.review_status AS reviewStatus,
                it.flag_dup AS flagDup, it.flag_offsite AS flagOffsite, it.reject_reason AS rejectReason, it.reviewed_at AS reviewedAt,
                ins.submitted_at AS submittedAt, u.name AS userName, r.name AS reviewerName,
                m.code, m.name, m.spec, m.unit, sl.code AS location
         FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
         JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id
         LEFT JOIN users r ON r.id = it.reviewed_by
         WHERE ins.status = 'submitted' AND ${done ? `it.reviewed_at IS NOT NULL` : `it.review_status = 'suspect'`}
         ORDER BY ${done ? 'it.reviewed_at' : 'ins.submitted_at'} DESC LIMIT 200`,
      )
      .all()
      .map((it) => ({ ...it, flagDup: !!it.flagDup, flagOffsite: !!it.flagOffsite, photos: itemPhotos(it.id) }));
    const inspections = db
      .prepare(
        `SELECT ins.id, ins.submitted_at AS submittedAt, ins.copy_same AS copySame, ins.copy_review AS copyReview, ins.copy_reason AS copyReason,
                u.name AS userName, (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = ins.id) AS count
         FROM inspections ins JOIN users u ON u.id = ins.user_id
         WHERE ins.status = 'submitted' AND ins.copy_flag = 1 AND ins.copy_review ${done ? `!= 'pending'` : `= 'pending'`}
         ORDER BY ins.submitted_at DESC LIMIT 100`,
      )
      .all();
    return { items, inspections };
  });

  app.post('/review/item/:id', async (req) => {
    const id = Number(req.params.id);
    const { action, reason } = req.body || {};
    const it = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(id);
    if (!it) throw new HttpError(404, '记录不存在');
    if (it.review_status !== 'suspect') throw bad('这条记录已经处理过了');
    if (action === 'approve') {
      db.prepare(`UPDATE inspection_items SET review_status = 'approved', reject_reason = NULL, reviewed_by = ?, reviewed_at = ? WHERE id = ?`).run(req.user.id, Date.now(), id);
    } else if (action === 'reject') {
      const why = String(reason || '').trim();
      if (!why) throw bad('请填写驳回原因');
      db.prepare(`UPDATE inspection_items SET review_status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`).run(why, req.user.id, Date.now(), id);
    } else throw bad('未知操作');
    audit(req.user.id, action, 'item', id, { reason: reason || null });
    return { ok: true };
  });

  app.post('/review/inspection/:id', async (req) => {
    const id = Number(req.params.id);
    const { action, reason } = req.body || {};
    const ins = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
    if (!ins || !ins.copy_flag) throw new HttpError(404, '巡检不存在');
    if (ins.copy_review !== 'pending') throw bad('这次巡检已经处理过了');
    if (action === 'approve') {
      db.prepare(`UPDATE inspections SET copy_review = 'approved' WHERE id = ?`).run(id);
    } else if (action === 'reject') {
      const why = String(reason || '').trim();
      if (!why) throw bad('请填写驳回原因');
      db.transaction(() => {
        db.prepare(`UPDATE inspections SET copy_review = 'rejected', copy_reason = ? WHERE id = ?`).run(why, id);
        db.prepare(`UPDATE inspection_items SET review_status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE inspection_id = ?`).run(`数量疑似照抄：${why}`, req.user.id, Date.now(), id);
      })();
    } else throw bad('未知操作');
    audit(req.user.id, action, 'inspection', id, { reason: reason || null, kind: 'copy' });
    return { ok: true };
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
    if (q.flag === '1') where.push(`(it.flag_dup = 1 OR it.flag_offsite = 1 OR it.review_status != 'normal')`);
    const base = `FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id JOIN users u ON u.id = ins.user_id
      JOIN materials m ON m.id = it.material_id LEFT JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE ${where.join(' AND ')}`;
    const cols = `it.id, it.inspection_id AS inspectionId, ins.submitted_at AS submittedAt, u.name AS userName, m.code, m.name, m.spec, m.unit,
      sl.code AS location, it.qty, it.prev_qty AS prevQty, it.review_status AS reviewStatus, it.flag_dup AS flagDup, it.flag_offsite AS flagOffsite,
      it.reject_reason AS rejectReason, ins.copy_flag AS copyFlag`;
    const order = 'ORDER BY ins.submitted_at DESC, it.id DESC';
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
          { header: '审核状态', key: 'status', width: 10 },
          { header: '疑似重复', key: 'dup', width: 10 },
          { header: '非现场照片', key: 'offsite', width: 11 },
          { header: '数量疑似照抄', key: 'copy', width: 13 },
          { header: '驳回原因', key: 'rejectReason', width: 24 },
        ],
        rows.map((r) => ({
          ...r,
          time: fmtTime(r.submittedAt),
          delta: r.prevQty != null ? r.qty - r.prevQty : null,
          status: STATUS_TEXT[r.reviewStatus],
          dup: r.flagDup ? '是' : '',
          offsite: r.flagOffsite ? '是' : '',
          copy: r.copyFlag ? '是' : '',
        })),
      );
    }
    const size = Math.min(200, Number(q.size) || 30);
    const page = Math.max(1, Number(q.page) || 1);
    const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
    const rows = db
      .prepare(`SELECT ${cols} ${base} ${order} LIMIT ? OFFSET ?`)
      .all(...args, size, (page - 1) * size)
      .map((r) => ({ ...r, flagDup: !!r.flagDup, flagOffsite: !!r.flagOffsite, copyFlag: !!r.copyFlag, photos: itemPhotos(r.id) }));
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
           COALESCE(SUM(it.flag_dup), 0) AS dup, COALESCE(SUM(it.flag_offsite), 0) AS offsite,
           COALESCE(SUM(it.review_status = 'rejected'), 0) AS rejected,
           (SELECT COUNT(*) FROM inspections c WHERE c.user_id = u.id AND c.status = 'submitted' AND c.copy_flag = 1 AND c.submitted_at >= ? AND c.submitted_at < ?) AS copy,
           MAX(ins.submitted_at) AS lastAt
         FROM users u
         LEFT JOIN inspections ins ON ins.user_id = u.id AND ins.status = 'submitted' AND ins.submitted_at >= ? AND ins.submitted_at < ?
         LEFT JOIN inspection_items it ON it.inspection_id = ins.id
         WHERE u.role = 'inspector' GROUP BY u.id ORDER BY items DESC, u.username`,
      )
      .all(from, to, from, to);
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
          { header: '疑似重复次数', key: 'dup' },
          { header: '非现场照片次数', key: 'offsite', width: 16 },
          { header: '数量疑似照抄次数', key: 'copy', width: 18 },
          { header: '被驳回条数', key: 'rejected' },
          { header: '最近巡检', key: 'time', width: 18 },
        ],
        rows.map((r) => ({ ...r, time: r.lastAt ? fmtTime(r.lastAt) : '' })),
      );
    }
    return rows;
  });

  // ================= 配置 =================
  app.get('/settings', async () => getSettings());

  app.put('/settings', async (req) => {
    const b = req.body || {};
    const rules = {
      phash_threshold: [0, 32, true],
      offsite_minutes: [1, 1440, true],
      copy_ratio: [0.5, 1, false],
      copy_min_items: [2, 100, true],
      overdue_days: [1, 90, true],
      photo_retain_days: [30, 3650, true],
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

  // ================= 留痕 =================
  app.get('/audit', async (req) => {
    const size = 50;
    const page = Math.max(1, Number(req.query.page) || 1);
    const total = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n;
    const rows = db
      .prepare(`SELECT a.id, a.action, a.entity, a.entity_id AS entityId, a.detail, a.at, u.name AS userName FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`)
      .all(size, (page - 1) * size);
    return { total, rows };
  });

  // 侧栏角标
  app.get('/summary', async () => ({
    pending:
      db.prepare(`SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.status = 'submitted' AND it.review_status = 'suspect'`).get().n +
      db.prepare(`SELECT COUNT(*) AS n FROM inspections WHERE status = 'submitted' AND copy_flag = 1 AND copy_review = 'pending'`).get().n,
    todayItems: db.prepare(`SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE ins.status = 'submitted' AND ins.submitted_at >= ?`).get(dayStart()).n,
  }));
}
