// 登录，以及巡检员使用的接口。
import crypto from 'node:crypto';
import { db, verifyPassword, bad, HttpError, audit } from '../db.js';
import { processPhoto, deletePhoto, photoView } from '../photos.js';
import { submitInspection, withdrawInspection, resubmitItem, inspectionDetail, myInspections, myRejections, locationStatus, clientClock, MATERIAL_COLS, MATERIAL_FROM } from '../service.js';
import { offlineBundle } from '../offline.js';
import { locationTree, rowDetail, suggestLocations } from '../warehouse.js';
import { categoryTree, userBigIds, setUserBigIds } from '../categories.js';
import { beat, leave, arrive, shelfOfLevel, shelfOfMaterial, recordsChanged } from '../presence.js';

export function userFromRequest(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  return (
    db
      .prepare(`SELECT u.id, u.username, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.enabled = 1`)
      .get(token) || null
  );
}

export async function needUser(req) {
  req.user = userFromRequest(req);
  if (!req.user) throw new HttpError(401, '请先登录');
}

export async function needAdmin(req) {
  await needUser(req);
  if (req.user.role !== 'admin') throw new HttpError(403, '需要管理员权限');
}

const attempts = new Map(); // 简单的登录限速：同一账号 5 分钟内最多错 8 次

/** 记下巡检员最近用的浏览器（人员页显示，用来判断手机环境）；没变就不写 */
function touchUa(userId, req) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  if (ua) db.prepare(`UPDATE users SET last_ua = ?, last_ua_at = ? WHERE id = ? AND IFNULL(last_ua, '') != ?`).run(ua, Date.now(), userId, ua);
}

export default async function api(app) {
  app.post('/login', async (req) => {
    const { username, password } = req.body || {};
    const key = String(username || '').trim().toLowerCase();
    const a = attempts.get(key);
    if (a && a.n >= 8 && Date.now() - a.at < 300000) throw new HttpError(429, '尝试次数过多，请 5 分钟后再试');
    const u = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(key);
    if (!u || !verifyPassword(password ?? '', u.password_hash)) {
      attempts.set(key, { n: a && Date.now() - a.at < 300000 ? a.n + 1 : 1, at: Date.now() });
      throw bad('账号或密码不对');
    }
    if (!u.enabled) throw bad('账号已停用，请联系管理员');
    attempts.delete(key);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run(token, u.id, Date.now());
    touchUa(u.id, req);
    return { token, user: { id: u.id, username: u.username, name: u.name, role: u.role } };
  });

  app.register(async (r) => {
    r.addHook('preHandler', needUser);

    r.get('/me', async (req) => req.user);

    // 物料类别（大类 → 小类），以及我负责的大类（巡检员自己可以改）
    r.get('/categories', async () => categoryTree().map(({ users, ...b }) => b));
    r.get('/my/categories', async (req) => userBigIds(req.user.id));
    r.put('/my/categories', async (req) => {
      const ids = setUserBigIds(req.user.id, req.body?.bigIds);
      audit(req.user.id, 'update', 'user', req.user.id, { bigIds: ids });
      return ids;
    });

    // 在线状态：手机巡检页在前台时每 30 秒一次心跳，超过 2 分钟没有就算下线（锁屏一会儿不算）
    r.post('/presence/beat', async (req) => {
      beat(req.user);
      touchUa(req.user.id, req);
      return { ok: true };
    });
    // 巡检员点进了某个货架层：看板上的小人往那个货架走
    r.post('/presence/at', async (req) => {
      arrive(req.user, shelfOfLevel(Number(req.body?.levelId)), 'browse');
      return { ok: true };
    });

    r.post('/logout', async (req) => {
      leave(req.user);
      db.prepare('DELETE FROM sessions WHERE token = ?').run(req.headers.authorization.slice(7));
      return { ok: true };
    });

    // 按库位找：区域 → 排（带状态），再取某一排的 货架 × 层（红色只算本人的待重交）
    r.get('/tree', async (req) => locationTree(locationStatus(req.user.id).byLevel));
    // 离线资料包：手机有网时在后台下载，没网时找物料、按库位找、看状态都用它
    r.get('/offline/bundle', async (req) => offlineBundle(req.user.id));
    r.get('/locations', async (req) => suggestLocations(req.query.q));
    r.get('/tree/row', async (req) => rowDetail(Number(req.query.floorId), Number(req.query.row), (ids) => locationStatus(req.user.id, Date.now(), ids).byLevel));

    // 物料搜索 / 按货架层列出；附带状态、最近巡检人和时间（不给上次数量）
    // 搜索时可以按类别筛：categoryId = 大类或小类；mine=1 只看我负责的大类（没设负责大类时不限）
    r.get('/materials', async (req) => {
      const { q = '', levelId, categoryId, mine } = req.query;
      const where = ['m.deleted = 0'];
      const args = [];
      if (levelId) {
        where.push('m.shelf_level_id = ?');
        args.push(Number(levelId));
      }
      const kw = String(q).trim();
      if (kw) {
        where.push(`(m.code LIKE ? OR m.name LIKE ? OR m.spec LIKE ? OR sl.code LIKE ? OR lsh.name LIKE ? OR c.name LIKE ? OR cb.name LIKE ? OR m.remark LIKE ?)`);
        const like = `%${kw.replace(/[%_]/g, '')}%`;
        args.push(like, like, like, like, like, like, like, like);
      }
      if (Number(categoryId)) {
        where.push('(c.id = ? OR c.parent_id = ?)');
        args.push(Number(categoryId), Number(categoryId));
      }
      if (!levelId && mine === '1') {
        const bigs = userBigIds(req.user.id);
        if (bigs.length) where.push(`c.parent_id IN (${bigs.join(',')})`);
      }
      if (!levelId && !kw && !Number(categoryId)) return [];
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const rows = db.prepare(`SELECT ${MATERIAL_COLS} FROM ${MATERIAL_FROM} WHERE ${where.join(' AND ')} ORDER BY sl.code IS NULL, sl.code, m.code LIMIT 60 OFFSET ?`).all(...args, offset);
      const st = locationStatus(req.user.id, Date.now(), rows.map((m) => m.id)).byMaterial;
      return rows.map((m) => {
        const s = st.get(m.id) || {};
        return { ...m, status: s.status || 'overdue', lastAt: s.lastAt ?? null, lastUser: s.lastUser ?? null, lastByMe: s.lastUserId === req.user.id, myRejected: s.myRejected || 0 };
      });
    });

    // 上传一张照片：压缩、加水印。手机离线拍的照片有网后补传：takenAt 是拍照时间、clientNow 是手机现在的时钟，
    // clientId 防止断网重试时重复入库
    r.post('/photos', async (req) => {
      const clientId = req.query.clientId ? String(req.query.clientId).slice(0, 64) : null;
      if (clientId) {
        const dup = db.prepare('SELECT id FROM photos WHERE user_id = ? AND client_id = ?').get(req.user.id, clientId);
        if (dup) return photoView(dup.id);
      }
      const m = db.prepare('SELECT id, name FROM materials WHERE id = ? AND deleted = 0').get(Number(req.query.materialId));
      if (!m) throw bad('物料不存在或已在系统里删除');
      const file = await req.file();
      if (!file) throw bad('没有收到照片');
      const buf = await file.toBuffer();
      const now = Date.now();
      const takenAt = clientClock(req.query.clientNow, now).fix(req.query.takenAt);
      if (now - takenAt < 120000) arrive(req.user, shelfOfMaterial(m.id), 'photo'); // 当场拍的：小人开始摆弄货架
      return processPhoto(buf, { user: req.user, material: m, now, takenAt, clientId });
    });

    // 重拍：删除还没提交的草稿照片
    r.delete('/photos/:id', async (req) => {
      const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(Number(req.params.id));
      if (!p || p.user_id !== req.user.id) throw new HttpError(404, '照片不存在');
      if (p.item_id) {
        const ins = db.prepare(`SELECT ins.status FROM inspection_items it JOIN inspections ins ON ins.id = it.inspection_id WHERE it.id = ?`).get(p.item_id);
        if (!ins || ins.status !== 'withdrawn') throw bad('已提交的照片不能删除');
        return { ok: true }; // 撤回的巡检重新提交时会统一清理
      }
      deletePhoto(p.id);
      return { ok: true };
    });

    r.post('/inspections', async (req) => {
      const out = submitInspection(req.user, req.body);
      recordsChanged(req.user.id);
      return out;
    });
    r.get('/inspections/mine', async (req) => myInspections(req.user.id, { page: req.query.page, size: req.query.size }));
    r.get('/inspections/:id', async (req) => {
      const d = inspectionDetail(Number(req.params.id));
      if (!d || (d.userId !== req.user.id && req.user.role !== 'admin')) throw new HttpError(404, '巡检不存在');
      return d;
    });
    r.post('/inspections/:id/withdraw', async (req) => {
      withdrawInspection(req.user, Number(req.params.id));
      recordsChanged(req.user.id);
      return inspectionDetail(Number(req.params.id));
    });
    // 被驳回的记录：列表和单条重交（不限当天）
    r.get('/rejections/mine', async (req) => myRejections(req.user.id));
    r.post('/items/:id/resubmit', async (req) => {
      const out = resubmitItem(req.user, Number(req.params.id), req.body);
      recordsChanged(req.user.id);
      return out;
    });
  });
}
