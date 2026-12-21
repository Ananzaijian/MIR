<script setup>
import { onMounted, ref, computed, watch, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { showConfirmDialog, showDialog, showToast, Pagination } from 'vant';
import { api, session, setSession, fmtAgo, fmtTime, net } from '@/api';
import { queue, kick, retry, discard, clearNotices, pendingPhotos, startQueue } from './offline/queue.js';
import { setPresenceActive } from './presence.js';
import { bundle } from './offline/bundle.js';
import { draft, startDraft, reloadDraft } from './draft';
import Figure from '@/components/Figure.vue';
import MyCategories from './MyCategories.vue';
import ChangePassword from './ChangePassword.vue';
import { cats, loadCats, mineLabels } from './categories.js';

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

// ---- 离线：上传状态、离线资料 ----
const waiting = computed(() => queue.items.filter((e) => !e.failed));
const failed = computed(() => queue.items.filter((e) => e.failed));
const waitingText = computed(() => {
  const n = waiting.value.reduce((a, e) => a + e.items.length, 0);
  const ph = pendingPhotos();
  return `${waiting.value.length} 次巡检（${n} 条${ph ? `、${ph} 张照片` : ''}）待上传`;
});
const justDone = ref(false);
let doneTimer;
watch(
  () => queue.lastDone,
  () => {
    load();
    if (queue.items.length) return;
    justDone.value = true;
    clearTimeout(doneTimer);
    doneTimer = setTimeout(() => (justDone.value = false), 4000);
  },
);
const DAY = 86400000;
const bundleStale = computed(() => bundle.ready && Date.now() - bundle.at > DAY);
async function discardOne(e) {
  try {
    await showConfirmDialog({ title: '放弃这次巡检？', message: `${e.items.length} 条记录和手机上的照片都会删除，不会上传。`, confirmButtonText: '放弃' });
  } catch {
    return;
  }
  discard(e);
}

const needFix = computed(() => stats.value.rejected);

async function load() {
  try {
    const r = await api.get('/api/inspections/mine', { page: page.value, size });
    list.value = r.rows;
    total.value = r.total;
    stats.value = { todayItems: r.todayItems, rejected: r.rejected };
    error.value = '';
  } catch (e) {
    if (e.code === 'MUST_CHANGE_PASSWORD' && session.user) {
      setPresenceActive(false);
      setSession(session.token, { ...session.user, mustChangePassword: true });
      showPwd.value = true;
      return;
    }
    error.value = e.message;
  }
}
const showCats = ref(false);
const showPwd = ref(false);
const mustChangePwd = computed(() => Boolean(session.user?.mustChangePassword));
const mineText = computed(() => (cats.mine.length ? mineLabels(cats.mine).join('、') : '未设置（不限）'));
function bootstrap() {
  setPresenceActive(true);
  startQueue();
  load();
  loadCats(true).catch(() => {});
  kick();
}
onMounted(() => {
  if (mustChangePwd.value) {
    showPwd.value = true;
    return;
  }
  bootstrap();
});
function onPasswordChanged() {
  bootstrap();
}
async function doLogout(tip = false) {
  try {
    await api.post('/api/logout');
  } catch {}
  setPresenceActive(false);
  setSession('', null);
  router.replace('/login');
  if (tip) showToast('已退出');
}
async function forceLogout() {
  await doLogout(false);
}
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
  if (queue.items.length) {
    showDialog({ title: '还有记录没上传', message: `还有 ${queue.items.length} 次巡检没上传。退出前请先到有网的地方上传完，免得记录丢了或记到别人头上。` });
    return;
  }
  try {
    await showConfirmDialog({ title: '退出登录？', message: draftCount.value ? '没提交的草稿会留在这台手机上。' : '' });
  } catch {
    return;
  }
  await doLogout(true);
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
      <button class="m-btn slim" @click="showPwd = true">改密码</button>
      <button class="m-btn slim" @click="logout">退出</button>
    </header>

    <div class="m-pad">
      <!-- 离线：没网提示、上传状态、离线资料 -->
      <p v-if="!net.online" class="offline" role="status">现在没网 · 不要关闭或刷新本页，回到有网的地方会自动上传</p>
      <div v-if="waiting.length" class="upbar">
        <span class="grow">{{ waitingText }}<br /><span class="small">{{ queue.busy ? '正在上传…' : net.online ? '马上自动上传' : '没网，回到有网的地方会自动上传' }}</span></span>
        <button v-if="net.online && !queue.busy" class="m-btn slim" @click="kick()">立即上传</button>
      </div>
      <p v-else-if="justDone" class="upbar ok">✓ 已全部上传</p>
      <div v-for="e in failed" :key="e.clientId" class="upbar bad">
        <span class="grow">{{ fmtTime(e.submittedAt) }} 的巡检（{{ e.items.length }} 条）传不上去<br /><span class="small">{{ e.error }}</span></span>
        <button class="m-btn slim" @click="retry(e)">重试</button>
        <button class="m-btn slim" @click="discardOne(e)">放弃</button>
      </div>
      <div v-if="queue.notices.length" class="upbar bad">
        <span class="grow"><template v-for="(n, i) in queue.notices" :key="i">{{ n.text }}<br /></template></span>
        <button class="m-btn slim" @click="clearNotices">知道了</button>
      </div>
      <p class="data-at small" :class="{ stale: bundleStale || !bundle.ready }">
        <template v-if="!bundle.ready">{{ bundle.loading ? '正在下载离线资料…' : '这台手机上还没有离线资料，进库前请在有网的地方打开一次' }}</template>
        <template v-else>离线资料：{{ fmtTime(bundle.at) }} 更新{{ bundle.loading ? ' · 正在更新…' : bundleStale ? ' · 超过 1 天没更新，到有网的地方打开一下' : '' }}</template>
      </p>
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
        <span class="muted small">我负责的类别</span>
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
      <p v-if="error" class="m-card" style="color: var(--red)">{{ net.online ? error : '没网，巡检记录要联网才能看' }}</p>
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
      <ChangePassword v-model:show="showPwd" :required="mustChangePwd" @changed="onPasswordChanged" @logout="forceLogout" />
      <Pagination v-if="total > size" v-model="page" class="pg" :total-items="total" :items-per-page="size" mode="simple" prev-text="上一页" next-text="下一页" />
    </div>
  </div>
</template>

<style scoped>
.offline {
  padding: 10px 14px;
  margin-bottom: 10px;
  border-radius: 12px;
  background: #3b3b39;
  color: #fff;
  font-size: 13.5px;
}
.upbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  margin-bottom: 10px;
  border-radius: 12px;
  background: #fff4dc;
  color: #7a5200;
  font-size: 14px;
  line-height: 1.5;
}
.upbar .small {
  font-size: 12px;
  opacity: 0.85;
}
.upbar.ok {
  background: #e6f4ea;
  color: #17804a;
}
.upbar.bad {
  background: var(--red-soft);
  color: #a62c22;
}
.data-at {
  color: var(--ink3);
  margin: -2px 2px 10px;
  font-size: 12px;
}
.data-at.stale {
  color: #a86c00;
}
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
