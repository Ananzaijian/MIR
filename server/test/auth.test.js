// 登录与权限：手机端禁止登录管理员账号，电脑端照常，巡检员手机端照常。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-auth-'));
process.env.MIR_DATA = dir;

let db, app;

before(async () => {
  const dbm = await import('../src/db.js');
  db = dbm.db;
  dbm.migrate();
  db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('insp01', ?, '张工', 'inspector', 0)`).run(dbm.hashPassword('123456'));
  const { buildApp } = await import('../src/index.js');
  app = await buildApp();
});

after(async () => {
  await app?.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

test('手机端禁止登录管理员账号（User-Agent / Client Hints / 前端标记）', async () => {
  for (const [label, headers, body] of [
    ['iPhone UA', { 'user-agent': IPHONE_UA }, { username: 'admin', password: 'admin123' }],
    ['Android UA', { 'user-agent': ANDROID_UA }, { username: 'admin', password: 'admin123' }],
    ['sec-ch-ua-mobile', { 'user-agent': PC_UA, 'sec-ch-ua-mobile': '?1' }, { username: 'admin', password: 'admin123' }],
    ['前端 mobile 标记', { 'user-agent': PC_UA }, { username: 'admin', password: 'admin123', mobile: true }],
  ]) {
    const res = await app.inject({ method: 'POST', url: '/api/login', headers, payload: body });
    assert.equal(res.statusCode, 403, `${label} 应返回 403`);
    assert.match(res.json().error, /手机端/);
  }
});

test('手机端巡检员正常登录', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': ANDROID_UA },
    payload: { username: 'insp01', password: '123456', mobile: true },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().user.role, 'inspector');
  assert.ok(res.json().token);
});

test('电脑端管理员正常登录，但携该 token 在手机端无法调用后台接口', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': PC_UA },
    payload: { username: 'admin', password: 'admin123', mobile: false },
  });
  assert.equal(res.statusCode, 200);
  const { token } = res.json();
  assert.ok(token);

  // 电脑端访问后台正常
  const ok = await app.inject({
    method: 'GET',
    url: '/api/admin/summary',
    headers: { authorization: `Bearer ${token}`, 'user-agent': PC_UA },
  });
  assert.equal(ok.statusCode, 200);

  // 手机端持同一管理员 token 访问后台被拒
  const blocked = await app.inject({
    method: 'GET',
    url: '/api/admin/summary',
    headers: { authorization: `Bearer ${token}`, 'user-agent': IPHONE_UA },
  });
  assert.equal(blocked.statusCode, 403);
  assert.match(blocked.json().error, /手机端/);
});

test('巡检员修改密码：校验原密码与长度，成功后保留当前会话并踢掉其他会话', async () => {
  const loginA = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': ANDROID_UA },
    payload: { username: 'insp01', password: '123456', mobile: true },
  });
  const loginB = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': IPHONE_UA },
    payload: { username: 'insp01', password: '123456', mobile: true },
  });
  const tokenA = loginA.json().token;
  const tokenB = loginB.json().token;

  // 原密码错误
  const badOld = await app.inject({
    method: 'PUT',
    url: '/api/my/password',
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { oldPassword: 'wrong', newPassword: 'newpass123' },
  });
  assert.equal(badOld.statusCode, 400);
  assert.match(badOld.json().error, /原密码不对/);

  // 新密码过短
  const tooShort = await app.inject({
    method: 'PUT',
    url: '/api/my/password',
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { oldPassword: '123456', newPassword: '12345' },
  });
  assert.equal(tooShort.statusCode, 400);
  assert.match(tooShort.json().error, /至少 6 位/);

  // 新旧密码相同
  const same = await app.inject({
    method: 'PUT',
    url: '/api/my/password',
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { oldPassword: '123456', newPassword: '123456' },
  });
  assert.equal(same.statusCode, 400);
  assert.match(same.json().error, /相同/);

  // 正常修改密码
  const ok = await app.inject({
    method: 'PUT',
    url: '/api/my/password',
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { oldPassword: '123456', newPassword: 'abc123456' },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().ok, true);

  // 当前会话依然有效，另一台设备的会话失效
  const meA = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${tokenA}` } });
  const meB = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${tokenB}` } });
  assert.equal(meA.statusCode, 200);
  assert.equal(meB.statusCode, 401);

  // 旧密码无法登录，新密码可以登录
  const oldLogin = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'insp01', password: '123456' } });
  const newLogin = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'insp01', password: 'abc123456' } });
  assert.equal(oldLogin.statusCode, 400);
  assert.equal(newLogin.statusCode, 200);
  assert.equal(newLogin.json().user.mustChangePassword, false);
});

test('公网穿透隔离：拦截管理员、后台、看板，仅放行巡检员手机端', async () => {
  const cfHeaders = { 'user-agent': PC_UA, host: 'mir.example.com', 'cf-ray': 'abc123-HKG', 'cf-connecting-ip': '203.0.113.10' };

  // 公网禁止管理员登录（无论密码对错一律 403，避免借状态码差异探测管理员密码）
  for (const pwd of ['admin123', 'wrong-pwd']) {
    const pubAdminLogin = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: cfHeaders,
      payload: { username: 'admin', password: pwd, mobile: false },
    });
    assert.equal(pubAdminLogin.statusCode, 403);
    assert.match(pubAdminLogin.json().error, /局域网/);
  }

  // 伪装私网前缀的公网域名（如 192.168.1.evil.com）同样视为公网并拦截
  const spoofHost = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': PC_UA, host: '192.168.1.evil.com' },
    payload: { username: 'admin', password: 'admin123', mobile: false },
  });
  assert.equal(spoofHost.statusCode, 403);

  // 局域网拿到的管理员 token，从公网调后台接口被拒
  const lanAdminLogin = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': PC_UA },
    payload: { username: 'admin', password: 'admin123', mobile: false },
  });
  assert.equal(lanAdminLogin.statusCode, 200);
  const adminToken = lanAdminLogin.json().token;
  const pubAdminApi = await app.inject({
    method: 'GET',
    url: '/api/admin/summary',
    headers: { ...cfHeaders, authorization: `Bearer ${adminToken}` },
  });
  assert.equal(pubAdminApi.statusCode, 403);

  // 公网访问看板接口被拒
  const boardToken = db.prepare(`SELECT value FROM settings WHERE key = 'board_token'`).get().value;
  const pubBoard = await app.inject({ method: 'GET', url: `/api/board?token=${boardToken}`, headers: cfHeaders });
  assert.equal(pubBoard.statusCode, 403);
  assert.match(pubBoard.json().error, /局域网/);

  // 局域网访问看板正常
  const lanBoard = await app.inject({ method: 'GET', url: `/api/board?token=${boardToken}` });
  assert.equal(lanBoard.statusCode, 200);

  // 公网巡检员（已改密码）正常登录并访问巡检接口
  const pubInsp = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { ...cfHeaders, 'user-agent': ANDROID_UA },
    payload: { username: 'insp01', password: 'abc123456', mobile: true },
  });
  assert.equal(pubInsp.statusCode, 200);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/inspections/mine',
    headers: { ...cfHeaders, authorization: `Bearer ${pubInsp.json().token}` },
  });
  assert.equal(mine.statusCode, 200);
});

test('初始密码 123456 登录后强制修改：改密前拦截业务接口，改密后恢复正常', async () => {
  const dbm = await import('../src/db.js');
  db.prepare(`INSERT INTO users (username, password_hash, name, role, created_at) VALUES ('insp02', ?, '李工', 'inspector', 0)`).run(dbm.hashPassword('123456'));

  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { 'user-agent': ANDROID_UA },
    payload: { username: 'insp02', password: '123456', mobile: true },
  });
  assert.equal(login.statusCode, 200);
  assert.equal(login.json().user.mustChangePassword, true);
  const token = login.json().token;

  // /api/me 放行并带标记
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().mustChangePassword, true);

  // 业务接口被 403 拦截并返回结构化错误码
  const blocked = await app.inject({ method: 'GET', url: '/api/inspections/mine', headers: { authorization: `Bearer ${token}` } });
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.json().code, 'MUST_CHANGE_PASSWORD');
  assert.match(blocked.json().error, /初始密码/);

  // 修改密码后恢复正常
  const chg = await app.inject({
    method: 'PUT',
    url: '/api/my/password',
    headers: { authorization: `Bearer ${token}` },
    payload: { oldPassword: '123456', newPassword: 'mynewpwd99' },
  });
  assert.equal(chg.statusCode, 200);

  const ok = await app.inject({ method: 'GET', url: '/api/inspections/mine', headers: { authorization: `Bearer ${token}` } });
  assert.equal(ok.statusCode, 200);
});

test('公网登录按真实 IP（cf-connecting-ip）防爆破限速', async () => {
  const attackerHeaders = { host: 'mir.example.com', 'cf-ray': 'rate-test', 'cf-connecting-ip': '198.51.100.77' };
  for (let i = 0; i < 20; i++) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: attackerHeaders,
      payload: { username: `ghost_${i}`, password: 'wrong' },
    });
    assert.equal(res.statusCode, 400);
  }
  const limited = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: attackerHeaders,
    payload: { username: 'insp01', password: 'abc123456' },
  });
  assert.equal(limited.statusCode, 429);

  // 不同公网 IP 不受影响
  const otherIp = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { host: 'mir.example.com', 'cf-ray': 'rate-other', 'cf-connecting-ip': '198.51.100.88' },
    payload: { username: 'insp01', password: 'abc123456' },
  });
  assert.equal(otherIp.statusCode, 200);
});
