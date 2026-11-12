// 演示看板小人：不拿手机也能看到效果。
// 让几个巡检员“上线”，随机点进货架层、拍照（上传一张纯色图后立刻删掉），隔一会儿换个货架或停下来。
// 用法：先启动服务（npm start），再运行  npm run sim  （可选：PORT=3000 SIM_N=4）
// 按 Ctrl+C 结束：模拟的人会退出登录，看板上的小人走回休息区坐下。
import crypto from 'node:crypto';
import sharp from 'sharp';
import { db } from '../server/src/db.js';

const PORT = Number(process.env.PORT) || 3000;
const BASE = `http://localhost:${PORT}`;
const N = Number(process.env.SIM_N) || 4;

const people = db
  .prepare(`SELECT id, name FROM users WHERE role = 'inspector' AND enabled = 1 ORDER BY RANDOM() LIMIT ?`)
  .all(N)
  .map((u) => ({ ...u, token: crypto.randomBytes(24).toString('hex') }));
if (!people.length) {
  console.log('没有启用的巡检员账号，先在后台加几个人。');
  process.exit(1);
}
const levels = db
  .prepare(`SELECT sl.id, sl.code, (SELECT m.id FROM materials m WHERE m.shelf_level_id = sl.id AND m.deleted = 0 LIMIT 1) AS materialId FROM shelf_levels sl`)
  .all()
  .filter((l) => l.materialId);
if (!levels.length) {
  console.log('没有放了物料的货架层。');
  process.exit(1);
}

const ins = db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)');
for (const p of people) ins.run(p.token, p.id, Date.now());

const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#9aa4b1' } }).jpeg().toBuffer();

async function call(p, method, url, body) {
  const headers = { Authorization: `Bearer ${p.token}` };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers, body: payload });
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
let stopping = false;

async function life(p) {
  const beat = setInterval(() => call(p, 'POST', '/api/presence/beat').catch(() => {}), 30000);
  try {
    await sleep(rand(0, 4000));
    await call(p, 'POST', '/api/presence/beat');
    console.log(`${p.name} 上线`);
    while (!stopping) {
      if (Math.random() < 0.25) {
        console.log(`${p.name} 在休息区歇一会儿`);
        await sleep(rand(15000, 30000));
        continue;
      }
      const lv = levels[Math.floor(Math.random() * levels.length)];
      await call(p, 'POST', '/api/presence/at', { levelId: lv.id });
      console.log(`${p.name} 走向 ${lv.code}`);
      await sleep(rand(8000, 16000));
      if (stopping) break;
      const fd = new FormData();
      fd.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'sim.jpg');
      const photo = await call(p, 'POST', `/api/photos?materialId=${lv.materialId}`, fd);
      await call(p, 'DELETE', `/api/photos/${photo.id}`).catch(() => {});
      console.log(`${p.name} 在 ${lv.code} 拍照`);
      await sleep(rand(8000, 18000));
    }
  } catch (e) {
    console.log(`${p.name}：${e.message}（服务启动了吗？端口 ${PORT}）`);
  } finally {
    clearInterval(beat);
  }
}

async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\n结束模拟，退出登录……');
  await Promise.all(people.map((p) => call(p, 'POST', '/api/logout').catch(() => {})));
  db.prepare(`DELETE FROM sessions WHERE token IN (${people.map(() => '?').join(',')})`).run(...people.map((p) => p.token));
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

console.log(`模拟 ${people.map((p) => p.name).join('、')} 巡检，Ctrl+C 结束\n`);
await Promise.all(people.map(life));
