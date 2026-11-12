<script setup>
import { onMounted, ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { showConfirmDialog, showToast } from 'vant';
import { api, session, setSession, fmtAgo } from '@/api';
import { draft, startDraft, reloadDraft } from './draft';
import Figure from '@/components/Figure.vue';

const router = useRouter();
const list = ref(null);
const error = ref('');
reloadDraft();

const draftCount = computed(() => draft.data?.items.length || 0);
const todayCount = computed(() => {
  const t = new Date().setHours(0, 0, 0, 0);
  return (list.value || []).filter((r) => r.status !== 'withdrawn' && r.submittedAt >= t).reduce((a, r) => a + r.count, 0);
});
const needFix = computed(() => (list.value || []).reduce((a, r) => a + (r.status !== 'withdrawn' ? r.rejected : 0), 0));

async function load() {
  try {
    list.value = await api.get('/api/inspections/mine');
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
onMounted(load);

function start() {
  if (!draft.data) startDraft();
  router.push('/m/inspect');
}

async function logout() {
  try {
    await showConfirmDialog({ title: '退出登录？', message: draftCount.value ? '没提交的草稿会留在这台手机上。' : '' });
  } catch {
    return;
  }
  try {
    await api.post('/api/logout');
  } catch {}
  setSession('', null);
  router.replace('/login');
  showToast('已退出');
}
</script>

<template>
  <div class="m-page">
    <header class="m-pad head">
      <div class="grow">
        <p class="muted small">{{ new Date().getMonth() + 1 }} 月 {{ new Date().getDate() }} 日</p>
        <h1 class="m-title">你好，{{ session.user?.name }}</h1>
      </div>
      <RouterLink v-if="session.user?.role === 'admin'" to="/admin" class="m-btn slim">后台</RouterLink>
      <button class="m-btn slim" @click="logout">退出</button>
    </header>

    <div class="m-pad">
      <button class="hero" @click="start">
        <div class="grow">
          <p class="hero-title">{{ draftCount ? '继续巡检' : '开始巡检' }}</p>
          <p class="hero-sub">{{ draftCount ? `草稿里有 ${draftCount} 条还没提交` : '选物料、填数量、拍张照' }}</p>
        </div>
        <Figure kind="box" :size="92" />
      </button>

      <div class="kpis">
        <div class="m-card">
          <p class="muted small">今天已登记</p>
          <p class="kpi num">{{ todayCount }}<span> 条</span></p>
        </div>
        <div class="m-card">
          <p class="muted small">待重新提交</p>
          <p class="kpi num" :class="{ warn: needFix }">{{ needFix }}<span> 条</span></p>
        </div>
      </div>

      <p class="m-section">我的巡检记录</p>
      <p v-if="error" class="m-card" style="color: var(--red)">{{ error }}</p>
      <p v-else-if="!list" class="muted small" style="padding: 20px; text-align: center">加载中…</p>
      <div v-else-if="!list.length" class="none">
        <Figure kind="done" :size="96" />
        <p class="muted">还没有记录，从第一次巡检开始吧</p>
      </div>
      <RouterLink v-for="r in list" v-else :key="r.id" :to="`/m/record/${r.id}`" class="m-card tap rec">
        <div class="grow">
          <p class="rec-t">{{ fmtAgo(r.submittedAt) }} <span class="muted">· {{ r.count }} 条</span></p>
          <p class="tags">
            <span v-if="r.status === 'withdrawn'" class="tag">已撤回</span>
            <span v-else-if="r.status === 'locked'" class="tag">已锁定</span>
            <span v-else class="tag green">已提交</span>
            <span v-if="r.rejected && r.status !== 'withdrawn'" class="tag red">{{ r.rejected }} 条被驳回</span>
            <span v-if="r.suspect && r.status !== 'withdrawn'" class="tag amber">{{ r.suspect }} 条待审核</span>
            <span v-if="r.copyFlag && r.copyReview === 'pending'" class="tag amber">数量疑似照抄</span>
          </p>
        </div>
        <span class="muted">›</span>
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding-top: calc(22px + env(safe-area-inset-top));
  padding-bottom: 16px;
}
.hero {
  width: 100%;
  display: flex;
  align-items: center;
  text-align: left;
  border: 0;
  border-radius: 20px;
  background: var(--ink);
  color: #fff;
  padding: 10px 14px 10px 22px;
  min-height: 112px;
}
.hero:active {
  opacity: 0.9;
}
.hero-title {
  font-size: 22px;
  font-weight: 700;
}
.hero-sub {
  font-size: 13px;
  opacity: 0.7;
  margin-top: 2px;
}
.hero :deep(svg) {
  background: #fff;
  border-radius: 50%;
  flex: none;
}
.kpis {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 10px;
}
.kpis .m-card + .m-card {
  margin-top: 0;
}
.kpi {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.25;
}
.kpi span {
  font-size: 12.5px;
  font-weight: 400;
  color: var(--ink3);
}
.kpi.warn {
  color: var(--red);
}
.rec {
  display: flex;
  align-items: center;
  text-decoration: none;
}
.rec-t {
  font-weight: 600;
  font-size: 15px;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.none {
  text-align: center;
  padding: 26px 0;
}
</style>
