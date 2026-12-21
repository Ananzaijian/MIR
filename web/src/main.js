import { createApp } from 'vue';
import { setPresenceActive } from './m/presence.js';
import { startQueue } from './m/offline/queue.js';
import { createRouter, createWebHistory } from 'vue-router';
import './styles/base.css';
import App from './App.vue';
import { session, setSession, setUnauthorizedHandler, net, isMobileDevice } from './api';

const routes = [
  { path: '/', redirect: () => (session.user ? (session.user.role === 'admin' ? '/admin' : '/m') : '/login') },
  { path: '/login', component: () => import('./Login.vue'), meta: { public: true, title: '登录' } },

  // 手机巡检端
  { path: '/m', component: () => import('./m/MHome.vue'), meta: { title: '物料巡检' } },
  { path: '/m/inspect', component: () => import('./m/MInspect.vue'), meta: { title: '巡检中' } },
  { path: '/m/rejected', component: () => import('./m/MRejected.vue'), meta: { title: '被驳回的记录' } },
  { path: '/m/record/:id', component: () => import('./m/MRecord.vue'), meta: { title: '巡检记录' } },

  // 管理后台
  {
    path: '/admin',
    component: () => import('./admin/AdminLayout.vue'),
    meta: { admin: true },
    children: [
      { path: '', redirect: '/admin/details' },
      { path: 'details', component: () => import('./admin/Details.vue'), meta: { title: '巡检明细' } },
      { path: 'current', component: () => import('./admin/Current.vue'), meta: { title: '当前数量' } },
      { path: 'stats', component: () => import('./admin/UserStats.vue'), meta: { title: '人员统计' } },
      { path: 'rejections', component: () => import('./admin/Rejections.vue'), meta: { title: '驳回记录' } },
      { path: 'review', redirect: '/admin/rejections' },
      { path: 'materials', component: () => import('./admin/Materials.vue'), meta: { title: '物料' } },
      { path: 'categories', component: () => import('./admin/Categories.vue'), meta: { title: '物料类别' } },
      { path: 'layout', component: () => import('./admin/LayoutEdit.vue'), meta: { title: '仓库布局' } },
      { path: 'users', component: () => import('./admin/Users.vue'), meta: { title: '人员' } },
      { path: 'settings', component: () => import('./admin/Settings.vue'), meta: { title: '设置' } },
    ],
  },

  // 看板（只读 token）
  { path: '/board', component: () => import('./board/Board.vue'), meta: { public: true, title: '巡检看板' } },
  { path: '/:rest(.*)*', redirect: '/' },
];

const router = createRouter({ history: createWebHistory(), routes });

router.beforeEach((to) => {
  if (to.meta.public) return true;
  if (!session.token) return { path: '/login', query: { next: to.fullPath } };
  if (session.user?.role === 'admin' && isMobileDevice()) {
    setSession('', null);
    return { path: '/login', query: { reason: 'mobile_admin' } };
  }
  if (to.matched.some((r) => r.meta.admin) && session.user?.role !== 'admin') return '/m';
  if (session.user?.mustChangePassword && to.path !== '/m') return '/m';
  return true;
});
router.afterEach((to) => {
  const mobile = to.path === '/m' || to.path.startsWith('/m/');
  const ready = mobile && session.token && !session.user?.mustChangePassword;
  setPresenceActive(ready);
  if (ready) startQueue(); // 离线巡检：补传、防误关、离线资料、预先下载页面
  document.title = to.meta.title ? `${to.meta.title} · 物料巡检` : '物料巡检';
});
setUnauthorizedHandler(() => {
  const cur = router.currentRoute.value;
  if (!cur.meta.public) router.replace({ path: '/login', query: { next: cur.fullPath } });
});

// 前端重新打包（或升级部署）后，旧页面里记着的是旧文件名，切页面时按需加载的文件已经不存在了，
// 导航会悄悄失败，表现为点哪都没反应。遇到这种情况直接整页加载目标地址，拿到新版本。
// 用 sessionStorage 记一下，避免文件真的缺失时反复刷新。
const isChunkError = (e) => /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(e?.message || '');
function reloadTo(url) {
  try {
    if (sessionStorage.getItem('chunk-reload') === url) return false;
    sessionStorage.setItem('chunk-reload', url);
  } catch {}
  location.assign(url);
  return true;
}
router.onError((err, to) => {
  if (!isChunkError(err)) return;
  // 没网时整页重新加载就彻底打不开了：留在当前页
  if (!net.online || !navigator.onLine) {
    alert('现在没网，这个页面要联网才能打开。');
    return;
  }
  reloadTo(to?.fullPath || location.href);
});
router.isReady().then(() => {
  try {
    sessionStorage.removeItem('chunk-reload');
  } catch {}
});

createApp(App).use(router).mount('#app');

// PWA 离线壳：仅在 HTTPS / localhost 安全上下文注册，局域网 HTTP 静默跳过
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
