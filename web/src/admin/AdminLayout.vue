<script setup>
import { ref, onMounted, onUnmounted, provide } from 'vue';
import { useRouter } from 'vue-router';
import { api, session, setSession } from '@/api';
import { confirm } from '@/ui';

const router = useRouter();
const summary = ref({ pending: 0 });
async function refreshSummary() {
  try {
    summary.value = await api.get('/api/admin/summary');
  } catch {}
}
provide('refreshSummary', refreshSummary);
let timer;
onMounted(() => {
  refreshSummary();
  timer = setInterval(refreshSummary, 60000);
});
onUnmounted(() => clearInterval(timer));

const NAV = [
  { group: '日常' },
  { to: '/admin/details', text: '巡检明细', icon: 'M5 6h14M5 12h14M5 18h9' },
  { to: '/admin/current', text: '当前数量', icon: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8' },
  { to: '/admin/stats', text: '人员统计', icon: 'M5 20V10M12 20V4M19 20v-7' },
  { to: '/admin/rejections', text: '驳回记录', icon: 'M4 12a8 8 0 1 0 2.300-5.600M4 5v4h4', badge: true },
  { group: '基础资料' },
  { to: '/admin/materials', text: '物料', icon: 'M4 5h16v5H4zM4 14h16v5H4z' },
  { to: '/admin/categories', text: '物料类别', icon: 'M4 6h6v6H4zM14 7h6M14 11h4M4 16h6M4 20h6M14 17h6' },
  { to: '/admin/layout', text: '仓库布局', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
  { to: '/admin/users', text: '人员', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c1-4 4.5-5.5 8-5.5s7 1.500 8 5.5' },
  { group: '系统' },
  { to: '/admin/settings', text: '设置', icon: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4' },
];

async function openBoard() {
  try {
    const s = await api.get('/api/admin/settings');
    window.open(`/board?token=${s.board_token}`, '_blank', 'noopener');
  } catch {}
}

async function logout() {
  if (!(await confirm('退出登录？'))) return;
  try {
    await api.post('/api/logout');
  } catch {}
  setSession('', null);
  router.replace('/login');
}
</script>

<template>
  <div class="shell">
    <aside class="side">
      <div class="logo">
        <svg width="26" height="26" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#171717" /><path d="M9 22V11h14v11M9 16.500h14M16 11v11" stroke="#fff" stroke-width="2" fill="none" /></svg>
        <b>物料巡检</b>
      </div>
      <nav>
        <template v-for="n in NAV" :key="n.to || n.group">
          <p v-if="n.group" class="group">{{ n.group }}</p>
          <RouterLink v-else :to="n.to" class="nav" active-class="on" :title="n.text">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="n.icon" /></svg>
            <span>{{ n.text }}</span>
            <i v-if="n.badge && summary.pending" class="badge num" :title="`${summary.pending} 条待重交`">{{ summary.pending }}</i>
          </RouterLink>
        </template>
      </nav>
      <div class="side-foot">
        <button class="nav" title="打开看板" @click="openBoard">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18v12H3zM8 21h8M12 17v4" /></svg>
          <span>打开看板 ↗</span>
        </button>
        <div class="me">
          <span class="avatar">{{ session.user?.name?.slice(0, 1) }}</span>
          <span class="grow ellipsis who">{{ session.user?.name }}</span>
          <button class="btn sm ghost" @click="logout">退出</button>
        </div>
      </div>
    </aside>
    <main class="main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100%;
}
.side {
  width: 216px;
  flex: none;
  background: var(--side);
  border-right: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  padding: 16px 10px 12px;
}
.logo {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 8px 14px;
  font-size: 15px;
}
nav {
  flex: 1;
  overflow: auto;
}
.group {
  font-size: 11.5px;
  color: var(--ink3);
  padding: 14px 10px 5px;
}
.nav {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--ink2);
  font-size: 13.5px;
  text-decoration: none;
  cursor: pointer;
  text-align: left;
}
.nav:hover {
  background: var(--fill);
}
.nav.on {
  background: var(--fill2);
  color: var(--ink);
  font-weight: 600;
}
.nav span {
  flex: 1;
}
.badge {
  font-style: normal;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--red);
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.side-foot {
  border-top: 1px solid var(--line);
  padding-top: 8px;
}
.me {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 6px 0 8px;
}
.avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--ink);
  color: #fff;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.who {
  font-size: 13px;
}
.main {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
@media (max-width: 900px) {
  .side {
    width: 56px;
    padding: 14px 8px;
  }
  .logo b,
  .nav span,
  .group,
  .who,
  .me .btn {
    display: none;
  }
  .nav {
    justify-content: center;
    padding: 0;
    position: relative;
  }
  .badge {
    position: absolute;
    top: 1px;
    right: 0;
    min-width: 16px;
    height: 15px;
    padding: 0 4px;
    font-size: 10px;
  }
  .me {
    padding: 8px 0 0;
    justify-content: center;
  }
}
</style>

<style>
/* 后台各页共用 */
.page {
  padding: 26px 30px 40px;
  /* 普通宽屏铺满；超宽屏才限宽并居中，避免一侧留大片空白 */
  max-width: 1760px;
  margin: 0 auto;
}
.page-head {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  margin-bottom: 18px;
  flex-wrap: wrap;
}
.page-head h1 {
  font-size: 21px;
  line-height: 1.3;
}
.page-head .sub {
  font-size: 12.5px;
  color: var(--ink3);
  margin-top: 2px;
}
.page-head .actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.filters {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.kpi-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.kpi-card {
  padding: 14px 18px;
}
.kpi-card .l {
  font-size: 12px;
  color: var(--ink3);
}
.kpi-card .v {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.3;
}
.kpi-card .v small {
  font-size: 13px;
  font-weight: 400;
  color: var(--ink3);
}
@media (max-width: 700px) {
  .page {
    padding: 18px 14px 30px;
  }
}
</style>
