import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 仅跳过后台与看板专用 chunk，手机端和公共入口全部预缓存，保证首次安装 PWA 后断网不白屏
const SKIP_PRECACHE = /^(AdminLayout|Board|Categories|Current|Details|LayoutEdit|Materials|Pager|PlaceMaterial|Rejections|Settings|Users|UserStats|panzoom)-/;

function mirPwaAssets() {
  return {
    name: 'mir-pwa-assets',
    closeBundle() {
      const dist = path.join(here, 'dist');
      const assetsDir = path.join(dist, 'assets');
      if (!fs.existsSync(assetsDir)) return;
      const files = fs
        .readdirSync(assetsDir)
        .filter((f) => /\.(js|css)$/.test(f) && !SKIP_PRECACHE.test(f))
        .sort()
        .map((f) => `/assets/${f}`);
      const version = crypto.createHash('sha1').update(files.join('\n')).digest('hex').slice(0, 10);
      fs.writeFileSync(path.join(dist, 'sw-assets.json'), JSON.stringify({ version, assets: ['/index.html', '/manifest.webmanifest', '/icon-192.png', ...files] }));
    },
  };
}

export default defineConfig({
  plugins: [vue(), mirPwaAssets()],
  resolve: { alias: { '@': path.join(here, 'src'), '@shared': path.join(here, '../shared') } },
  server: {
    host: '0.0.0.0',
    port: 5173,
    fs: { allow: [path.join(here, '..')] },
    proxy: { '/api': 'http://localhost:3000', '/photos': 'http://localhost:3000' },
  },
  build: { chunkSizeWarningLimit: 900 },
});
