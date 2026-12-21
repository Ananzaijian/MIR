// 极简离线壳缓存：让手机巡检端在 HTTPS/PWA 下首次安装后断网也能直接点图标进入巡检页。
// API、照片、后台与看板永远不缓存；构建发版时通过 /sw-assets.json 自动切换版本并清理旧缓存。
const CACHE_PREFIX = 'mir-shell-';
const FALLBACK_CACHE = 'mir-shell-v1';
const FALLBACK_ASSETS = ['/index.html', '/manifest.webmanifest', '/icon-192.png'];

async function loadManifest() {
  try {
    const res = await fetch('/sw-assets.json', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.version && Array.isArray(data.assets)) {
        return { cacheName: `${CACHE_PREFIX}${data.version}`, assets: data.assets };
      }
    }
  } catch {}
  return { cacheName: FALLBACK_CACHE, assets: FALLBACK_ASSETS };
}

async function currentCacheName() {
  const keys = (await caches.keys()).filter((k) => k.startsWith(CACHE_PREFIX));
  return keys[keys.length - 1] || FALLBACK_CACHE;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    loadManifest()
      .then(async ({ cacheName, assets }) => {
        const cache = await caches.open(cacheName);
        await cache.addAll(assets);
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    loadManifest()
      .then(async ({ cacheName }) => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== cacheName).map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname.replace(/\/+/g, '/').toLowerCase();
  if (p.startsWith('/api/') || p.startsWith('/photos/') || p === '/sw-assets.json' || p === '/admin' || p.startsWith('/admin/') || p === '/board' || p.startsWith('/board/')) {
    return;
  }

  // 页面导航：联网优先，校验为 HTML 后更新缓存，断网回退离线壳
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('text/html')) {
            const copy = res.clone();
            const cache = await caches.open(await currentCacheName());
            cache.put('/index.html', copy);
          }
          return res;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // manifest / 图标：联网优先，断网回退缓存（与服务端 no-cache 保持一致）
  if (p === '/manifest.webmanifest' || p.startsWith('/icon-')) {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.ok) {
            const copy = res.clone();
            const cache = await caches.open(await currentCacheName());
            cache.put(req, copy);
          }
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }

  // 带内容哈希的静态资源：缓存优先，未命中时拉取并缓存
  if (p.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then(async (res) => {
            if (res.ok) {
              const copy = res.clone();
              const cache = await caches.open(await currentCacheName());
              cache.put(req, copy);
            }
            return res;
          }),
      ),
    );
  }
});
