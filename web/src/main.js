import { createApp } from 'vue';
import { setPresenceActive } from './m/presence.js';
import { createRouter, createWebHistory } from 'vue-router';
import './styles/base.css';
import App from './App.vue';
import { session, setUnauthorizedHandler } from './api';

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
  if (to.matched.some((r) => r.meta.admin) && session.user?.role !== 'admin') return '/m';
  return true;
});
router.afterEach((to) => {
  setPresenceActive(to.path === '/m' || to.path.startsWith('/m/'));
  document.title = to.meta.title ? `${to.meta.title} · 物料巡检` : '物料巡检';
});
setUnauthorizedHandler(() => {
  const cur = router.currentRoute.value;
  if (!cur.meta.public) router.replace({ path: '/login', query: { next: cur.fullPath } });
});

createApp(App).use(router).mount('#app');
