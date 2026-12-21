import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { ROOT, PHOTO_DIR, migrate, getSettings } from './db.js';
import { cleanOrphans } from './photos.js';
import { lanHosts } from './net.js';
import api, { isPublicRequest } from './routes/api.js';
import admin from './routes/admin.js';
import board from './routes/board.js';

const PORT = Number(process.env.PORT) || 3000;
const WEB_DIST = path.join(ROOT, 'web', 'dist');

export async function buildApp() {
  migrate();
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 2 * 1024 * 1024 });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } });

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode || 500;
    if (status >= 500) req.log.error(err);
    const message = err.code === 'FST_REQ_FILE_TOO_LARGE' ? '照片太大了（上限 25MB）' : status >= 500 ? '服务器出错了，请稍后再试' : err.message;
    reply.status(status).send({ error: message, ...(status < 500 && err.extra ? err.extra : {}) });
  });

  await app.register(api, { prefix: '/api' });
  await app.register(admin, { prefix: '/api/admin' });
  await app.register(board, { prefix: '/api/board' });

  // 照片：文件名带随机串，局域网内直接访问
  await app.register(fastifyStatic, { root: PHOTO_DIR, prefix: '/photos/', maxAge: '30d', immutable: true, decorateReply: false });

  // 前端产物 + SPA 回退
  if (fs.existsSync(WEB_DIST)) {
    // 用通配路由按需读文件：重新构建前端后不用重启服务
    // index.html 每次都向服务器确认，重新打包后浏览器马上拿到新版本；带哈希的资源文件照常缓存
    await app.register(fastifyStatic, {
      root: WEB_DIST,
      prefix: '/',
      setHeaders(reply, file) {
        if (file.endsWith('.html') || file.endsWith('sw.js') || file.endsWith('sw-assets.json') || file.endsWith('manifest.webmanifest')) {
          reply.header('Cache-Control', 'no-cache');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const pathname = req.url.split('?')[0].replace(/\/+/g, '/').toLowerCase();
      if (req.method !== 'GET' || pathname.startsWith('/api/') || pathname.startsWith('/photos/') || pathname.startsWith('/assets/')) {
        return reply.status(404).send({ error: '不存在' });
      }
      if (isPublicRequest(req) && (pathname === '/admin' || pathname.startsWith('/admin/') || pathname === '/board' || pathname.startsWith('/board/'))) {
        return reply
          .status(403)
          .type('text/html; charset=utf-8')
          .header('Cache-Control', 'no-cache')
          .send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>仅限局域网访问</title><body style="font-family:system-ui,sans-serif;padding:48px 20px;text-align:center;color:#222"><h2>该页面仅限公司局域网访问</h2><p style="color:#666">公网域名仅开放手机巡检端，请访问 <a href="/m">/m</a>。</p></body>');
      }
      return reply.type('text/html').header('Cache-Control', 'no-cache').send(fs.readFileSync(path.join(WEB_DIST, 'index.html')));
    });
  }
  return app;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('index.js')) {
  if (!fs.existsSync(WEB_DIST) && !process.env.MIR_NO_BUILD) {
    console.log('首次启动，正在构建前端……');
    execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
  }
  const app = await buildApp();
  cleanOrphans();
  await app.listen({ port: PORT, host: '0.0.0.0' });
  const token = getSettings().board_token;
  const hosts = lanHosts().map((h) => h.ip);
  console.log('\n物料巡检系统已启动\n');
  console.log(`  本机        http://localhost:${PORT}`);
  for (const h of hosts) console.log(`  局域网      http://${h}:${PORT}      ← 手机连同一个 Wi-Fi 后访问`);
  console.log(`\n  手机巡检端  /m      管理后台  /admin`);
  console.log(`  看板        http://${hosts[0] || 'localhost'}:${PORT}/board?token=${token}\n`);
}
