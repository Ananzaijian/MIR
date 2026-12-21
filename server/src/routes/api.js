// 登录，以及巡检员使用的接口。
import crypto from 'node:crypto';
import { db, verifyPassword, hashPassword, DEFAULT_INSPECTOR_PWD, bad, HttpError, audit } from '../db.js';
import { processPhoto, deletePhoto, photoView } from '../photos.js';
import { submitInspection, withdrawInspection, resubmitItem, inspectionDetail, myInspections, myRejections, locationStatus, clientClock, MATERIAL_COLS, MATERIAL_FROM } from '../service.js';
import { offlineBundle } from '../offline.js';
import { locationTree, rowDetail, suggestLocations } from '../warehouse.js';
import { publicCategoryTree, userCategoryIds, setUserCategoryIds } from '../categories.js';
import { beat, leave, arrive, shelfOfLevel, shelfOfMaterial, recordsChanged } from '../presence.js';

export function userFromRequest(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  const row = db
    .prepare(`SELECT u.id, u.username, u.name, u.role, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.enabled = 1`)
    .get(token);
  if (!row) return null;
  return { id: row.id, username: row.username, name: row.name, role: row.role, mustChangePassword: row.role === 'inspector' && Boolean(row.must_change_password) };
}

export async function needUser(req) {
  req.user = userFromRequest(req);
  if (!req.user) throw new HttpError(401, '请先登录');
}

const MOBILE_UA_RE = /Android|iPhone|iPod|Windows Phone|Mobile|HarmonyOS|BlackBerry|IEMobile|Opera Mini/i;

export function isMobileRequest(req) {
  if (String(req.headers['sec-ch-ua-mobile'] || '').trim() === '?1') return true;
  return MOBILE_UA_RE.test(String(req.headers['user-agent'] || ''));
}

function isPrivateIp(ip) {
  const s = String(ip || '').trim().replace(/^::ffff:/, '');
  if (!s || s === '::1' || s === 'localhost') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  return false;
}

function isPrivateHost(hostHeader) {
  if (!hostHeader) return true;
  let host = String(hostHeader).trim().toLowerCase();
  if (host.startsWith('[')) host = host.slice(1, host.indexOf(']'));
  else host = host.split(':')[0];
  if (!host || host === 'localhost' || host.endsWith('.local') || !host.includes('.')) return true;
  return isPrivateIp(host);
}

/** 公网穿透请求判定：经 Cloudflare 代理进入（带 cf-ray/cf-connecting-ip）或使用非局域网域名访问 */
export function isPublicRequest(req) {
  if (req.headers['cf-ray'] || req.headers['cf-connecting-ip']) return true;
  return !isPrivateHost(req.headers.host);
}

/** 客户端真实 IP：当来自本机或局域网反代（cloudflared）时信任 cf-connecting-ip */
export function clientIp(req) {
  const remote = req.ip || req.socket?.remoteAddress || '';
  const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cfIp && isPrivateIp(remote)) return cfIp;
  return remote || 'unknown';
}

export async function needAdmin(req) {
  await needUser(req);
  if (req.user.role !== 'admin') throw new HttpError(403, '需要管理员权限');
  if (isPublicRequest(req)) throw new HttpError(403, '管理后台仅限公司局域网访问');
  if (isMobileRequest(req)) throw new HttpError(403, '管理员账号不支持在手机端使用，请使用电脑浏览器访问');
}

const RATE_WINDOW = 300000;
const attempts = new Map(); // 登录限速：同一账号 5 分钟内最多错 8 次
const ipAttempts = new Map(); // 登录限速：同一真实 IP 5 分钟内最多错 20 次

function bumpLimit(map, key, now) {
  if (map.size > 2000) {
    for (const [k, v] of map) if (now - v.at >= RATE_WINDOW) map.delete(k);
  }
  const cur = map.get(key);
  map.set(key, { n: cur && now - cur.at < RATE_WINDOW ? cur.n + 1 : 1, at: now });
}

function isBlocked(map, key, max, now) {
  const cur = map.get(key);
  return Boolean(cur && cur.n >= max && now - cur.at < RATE_WINDOW);
}

const ALLOW_BEFORE_PWD_CHANGE = new Set(['/api/me', '/api/my/password', '/api/logout']);

/** 记下巡检员最近用的浏览器（人员页显示，用来判断手机环境）；没变就不写 */
function touchUa(userId, req) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  if (ua) db.prepare(`UPDATE users SET last_ua = ?, last_ua_at = ? WHERE id = ? AND IFNULL(last_ua, '') != ?`).run(ua, Date.now(), userId, ua);
}

export default async function api(app) {
  app.post('/login', async (req) => {
    const { username, password } = req.body || {};
    const key = String(username || '').trim().toLowerCase();
    const ip = clientIp(req);
    const now = Date.now();
    if (isBlocked(attempts, key, 8, now) || isBlocked(ipAttempts, ip, 20, now)) {
      throw new HttpError(429, '尝试次数过多，请 5 分钟后再试');
    }
    const u = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(key);
    // 先于密码校验拦截管理员在公网或手机端的登录尝试，避免借 400/403 差异探测管理员密码
    if (u && u.role === 'admin' && isPublicRequest(req)) {
      throw new HttpError(403, '管理员账号仅限公司局域网登录');
    }
    if (u && u.role === 'admin' && (isMobileRequest(req) || req.body?.mobile === true)) {
      throw new HttpError(403, '管理员账号不支持在手机端登录，请使用电脑浏览器访问');
    }
    if (!u || !verifyPassword(password ?? '', u.password_hash)) {
      bumpLimit(attempts, key, now);
      bumpLimit(ipAttempts, ip, now);
      throw bad('账号或密码不对');
    }
    if (!u.enabled) throw bad('账号已停用，请联系管理员');
    attempts.delete(key);
    const mustChangePassword = u.role === 'inspector' && (Boolean(u.must_change_password) || String(password ?? '') === DEFAULT_INSPECTOR_PWD);
    if (mustChangePassword && !u.must_change_password) {
      db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(u.id);
    }
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)').run(token, u.id, now);
    touchUa(u.id, req);
    return { token, user: { id: u.id, username: u.username, name: u.name, role: u.role, mustChangePassword } };
  });

  app.register(async (r) => {
    r.addHook('preHandler', async (req) => {
      await needUser(req);
      const pathname = req.url.split('?')[0];
      if (req.user.mustChangePassword && !ALLOW_BEFORE_PWD_CHANGE.has(pathname)) {
        throw new HttpError(403, '请先修改初始密码后再继续使用', { code: 'MUST_CHANGE_PASSWORD' });
      }
    });

    r.get('/me', async (req) => req.user);

    // 自己修改密码：校验原密码，更新密码并踢掉其他设备的登录会话
    r.put('/my/password', async (req) => {
      const oldPassword = String(req.body?.oldPassword ?? '');
      const newPassword = String(req.body?.newPassword ?? '');
      if (!oldPassword) throw bad('请输入原密码');
      if (newPassword.length < 6) throw bad('新密码至少 6 位');
      if (newPassword.length > 128) throw bad('新密码不能超过 128 位');
      const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
      if (!row || !verifyPassword(oldPassword, row.password_hash)) throw bad('原密码不对');
      if (newPassword === oldPassword) throw bad('新密码不能和原密码相同');
      if (newPassword === DEFAULT_INSPECTOR_PWD) throw bad('新密码不能使用初始密码 123456');
      const curToken = req.headers.authorization.slice(7);
      db.transaction(() => {
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(newPassword), req.user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, curToken);
      })();
      audit(req.user.id, 'update', 'user', req.user.id, { passwordChanged: true });
      return { ok: true };
    });

    // 物料类别（大类 → 小类），以及我负责的类别（大类/小类可混选，巡检员自己可以改）
    r.get('/categories', async () => publicCategoryTree());
    r.get('/my/categories', async (req) => userCategoryIds(req.user.id));
    r.put('/my/categories', async (req) => {
      const ids = setUserCategoryIds(req.user.id, req.body?.categoryIds ?? req.body?.bigIds);
      audit(req.user.id, 'update', 'user', req.user.id, { categoryIds: ids });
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
        const mineIds = userCategoryIds(req.user.id);
        if (mineIds.length) {
          const ph = mineIds.map(() => '?').join(',');
          where.push(`(c.id IN (${ph}) OR c.parent_id IN (${ph}))`);
          args.push(...mineIds, ...mineIds);
        }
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
