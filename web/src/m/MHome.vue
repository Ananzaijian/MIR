<script setup>
import { onMounted, ref, computed, watch, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { showConfirmDialog, showToast, Pagination } from 'vant';
import { api, session, setSession, fmtAgo } from '@/api';
import { draft, startDraft, reloadDraft } from './draft';
import Figure from '@/components/Figure.vue';
import MyCategories from './MyCategories.vue';
import { cats, loadCats, bigNames } from './categories.js';

const router = useRouter();
const list = ref(null);
const page = ref(1);
const size = 10;
const total = ref(0);
const stats = ref({ todayItems: 0, rejected: 0 });
const listTop = ref(null);
const error = ref('');
reloadDraft();

const draftCount = computed(() => draft.data?.items.length || 0);
const todayCount = computed(() => stats.value.todayItems);
const needFix = computed(() => stats.value.rejected);

async function load() {
  try {
    const r = await api.get('/api/inspections/mine', { page: page.value, size });
    list.value = r.rows;
    total.value = r.total;
    stats.value = { todayItems: r.todayItems, rejected: r.rejected };
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
const showCats = ref(false);
const mineText = computed(() => (cats.mine.length ? bigNames(cats.mine).join('、') : '未设置（不限）'));
onMounted(() => {
  load();
  loadCats(true).catch(() => {});
});
// 翻页后回到列表顶部
watch(page, async () => {
  await load();
  await nextTick();
  listTop.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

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
      <!-- 驳回提醒条 -->
      <RouterLink v-if="needFix" to="/m/rejected" class="alert" role="alert">
        <span class="grow">你有 <b class="num">{{ needFix }}</b> 条记录被驳回，待重新提交</span>
        <span>去处理 ›</span>
      </RouterLink>
      <button class="hero" @click="start">
        <div class="grow">
          <p class="hero-title">{{ draftCount ? '继续巡检' : '开始巡检' }}</p>
          <p class="hero-sub">{{ draftCount ? `草稿里有 ${draftCount} 条还没提交` : '选物料、填数量、拍张照' }}</p>
        </div>
        <Figure kind="box" :size="92" />
      </button>

      <button class="m-card tap mine" @click="showCats = true">
        <span class="muted small">我负责的大类</span>
        <span class="grow ellipsis">{{ mineText }}</span>
        <span class="muted">修改 ›</span>
      </button>

      <div class="kpis">
        <div class="m-card">
          <p class="muted small">今天已登记</p>
          <p class="kpi num">{{ todayCount }}<span> 条</span></p>
        </div>
        <RouterLink to="/m/rejected" class="m-card tap kpi-link">
          <p class="muted small">被驳回待重交 ›</p>
          <p class="kpi num" :class="{ warn: needFix }">{{ needFix }}<span> 条</span></p>
        </RouterLink>
      </div>

      <p ref="listTop" class="m-section">我的巡检记录<span v-if="total"> · 共 {{ total }} 次</span></p>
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
            <span v-if="r.isResubmit" class="tag">驳回后重交</span>
            <span v-if="r.rejected && r.status !== 'withdrawn'" class="tag red">{{ r.rejected }} 条被驳回，待重交</span>
          </p>
        </div>
        <span class="muted">›</span>
      </RouterLink>
      <MyCategories v-model:show="showCats" />
      <Pagination v-if="total > size" v-model="page" class="pg" :total-items="total" :items-per-page="size" mode="simple" prev-text="上一页" next-text="下一页" />
    </div>
  </div>
</template>

<style scoped>
.mine {
  width: 100%;
  border: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  font-size: 14.5px;
  margin-bottom: 10px;
}
.head {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding-top: calc(22px + env(safe-area-inset-top));
  padding-bottom: 16px;
}
.alert {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  margin-bottom: 10px;
  border-radius: 14px;
  background: var(--red-soft);
  color: #a62c22;
  font-size: 14.5px;
  text-decoration: none;
}
.alert:active {
  opacity: 0.8;
}
.kpi-link {
  display: block;
  text-decoration: none;
  color: inherit;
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
.pg {
  margin-top: 14px;
  --van-pagination-background: transparent;
  --van-pagination-item-default-color: var(--ink);
  --van-pagination-font-size: 15px;
  --van-pagination-height: 44px;
}
.pg :deep(.van-pagination__item) {
  flex: none;
}
.pg :deep(.van-pagination__item button) {
  min-width: 88px;
  border-radius: 999px;
  background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--line2);
  font-weight: 500;
}
.pg :deep(.van-pagination__item--disabled button) {
  opacity: 0.4;
}
.pg :deep(.van-pagination__page-desc) {
  color: var(--ink2);
  font-family: var(--num);
}
.pg :deep(.van-hairline--surround::after) {
  border: 0;
}
.none {
  text-align: center;
  padding: 26px 0;
}
</style>
