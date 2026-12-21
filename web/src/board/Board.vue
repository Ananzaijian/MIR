<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, session, withQuery, fmtAgo, fmtQty, fmtTime, STATUS_TEXT } from '@/api';
import { viewPhoto, toast } from '@/ui';
import Warehouse from './Warehouse.vue';
import AutoPager from './AutoPager.vue';
import { useLive } from './live.js';
import Figure from '@/components/Figure.vue';
import PlaceMaterial from '@/components/PlaceMaterial.vue';

const route = useRoute();
const router = useRouter();
const token = String(route.query.token || '');

// 退出看板：登录过的回各自首页，没登录的去登录页
function exit() {
  router.push(session.user ? (session.user.role === 'admin' ? '/admin' : '/m') : '/login');
}

// 管理员（已登录）可以在货架抽屉里把物料放到这个货架上（选已有物料，搜不到再新建）
const isAdmin = computed(() => session.user?.role === 'admin');
const adding = ref(false);
function startAdd() {
  adding.value = true;
}
async function placed(msg) {
  toast(msg);
  adding.value = false;
  await load();
}
const data = ref(null);
const error = ref('');
const refreshedAt = ref(0);
const clock = ref(Date.now());
const floorId = ref(null); // null = 总览
const tip = ref(null); // { shelf, x, y }
const drawer = ref(null); // { shelf, detail }
const view = ref(null); // 仓库视图，用来控制缩放
const live = useLive(token); // 巡检员小人：在线状态和位置（SSE 实时推送）

async function get(url) {
  const res = await fetch(withQuery(url, { token }));
  if (!res.ok) {
    let msg = `加载失败（${res.status}）`;
    try {
      msg = (await res.json()).error || msg;
    } catch {}
    const e = new Error(msg);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

async function load() {
  try {
    data.value = await get('/api/board/');
    briefs.clear();
    refreshedAt.value = Date.now();
    error.value = '';
    if (drawer.value) openShelf(drawer.value.shelf, true);
  } catch (e) {
    // 已经有数据时，偶尔一次刷新失败不清屏
    if (!data.value || e.status === 403) {
      data.value = null;
      error.value = e.message;
    }
  }
}

const REFRESH_MS = 5 * 60 * 1000;
let t1, t2;
onMounted(() => {
  load();
  t1 = setInterval(load, REFRESH_MS); // 物料多时一次数据有几 MB，刷得慢一点
  t2 = setInterval(() => (clock.value = Date.now()), 1000);
});
onUnmounted(() => {
  clearInterval(t1);
  clearInterval(t2);
});

const floor = computed(() => data.value?.floors.find((f) => f.id === floorId.value) || null);
const p2 = (n) => String(n).padStart(2, '0');
const dateText = computed(() => {
  const d = new Date(clock.value);
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 周${'日一二三四五六'[d.getDay()]}`;
});
const clockText = computed(() => {
  const d = new Date(clock.value);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
});
const refreshText = computed(() => {
  if (!refreshedAt.value) return '';
  const d = new Date(refreshedAt.value);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
});

// ---- 悬停浮层 ----
// 总览数据里只有每层的状态和种数，物料明细悬停时再取，按货架缓存到下次刷新
const briefs = new Map(); // shelfId → ref({ levels, failed })
function brief(shelf) {
  if (!briefs.has(shelf.id)) {
    const entry = ref({ levels: null, failed: false });
    briefs.set(shelf.id, entry);
    get(`/api/board/shelf/${shelf.id}/brief`)
      .then((r) => (entry.value = { levels: r.levels, failed: false }))
      .catch(() => {
        entry.value = { levels: null, failed: true };
        briefs.delete(shelf.id); // 下次悬停再取
      });
  }
  return briefs.get(shelf.id);
}
const tipMats = (level) => tip.value?.brief?.levels?.find((b) => b.level === level)?.materials || [];
function onHover(shelf, ev) {
  const w = 300;
  const x = ev.clientX + 18 + w > window.innerWidth ? ev.clientX - w - 18 : ev.clientX + 18;
  tip.value = { shelf, brief: brief(shelf), x, y: ev.clientY, floorName: floor.value?.name || data.value.floors.find((f) => f.shelves.includes(shelf))?.name };
  nextTick(() => {
    const el = document.querySelector('.tip');
    if (el && tip.value) {
      const h = el.offsetHeight;
      tip.value.top = Math.max(8, Math.min(ev.clientY - 20, window.innerHeight - h - 8));
    }
  });
}

// ---- 货架抽屉 ----
async function openShelf(shelf, silent = false) {
  tip.value = null;
  if (!silent) {
    drawer.value = { shelf, detail: null };
    adding.value = false;
  }
  try {
    const detail = await get(`/api/board/shelf/${shelf.id}`);
    if (drawer.value?.shelf.id === shelf.id) {
      const fresh = data.value.floors.flatMap((f) => f.shelves).find((s) => s.id === shelf.id) || shelf;
      drawer.value = { shelf: fresh, detail };
    }
  } catch (e) {
    if (!silent && drawer.value) drawer.value.error = e.message;
  }
}
function spark(history) {
  if (history.length < 2) return null;
  const v = history.map((h) => h.qty);
  const min = Math.min(...v), max = Math.max(...v);
  const W = 120, H = 30;
  const pts = v.map((q, i) => [(i / (v.length - 1)) * (W - 6) + 3, max === min ? H / 2 : H - 4 - ((q - min) / (max - min)) * (H - 8)]);
  return { line: pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' '), last: pts[pts.length - 1] };
}

// ---- 巡检员卡片、巡检日历 ----
// 有人提交 / 重交 / 撤回 / 被驳回时（SSE 推 records），停 1 秒再单独重取这一块；刚更新的卡片闪一下
const flash = ref(new Set());
let peopleTimer, flashTimer;
watch(live.records, () => {
  clearTimeout(peopleTimer);
  peopleTimer = setTimeout(async () => {
    try {
      const r = await get('/api/board/people');
      if (!data.value) return;
      const before = new Map(data.value.cards.map((c) => [c.id, c.last?.at || 0]));
      flash.value = new Set(r.cards.filter((c) => (c.last?.at || 0) > (before.get(c.id) ?? 0)).map((c) => c.id));
      data.value.cards = r.cards;
      data.value.calendar = r.calendar;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => (flash.value = new Set()), 2500);
    } catch {}
  }, 1000);
});
onUnmounted(() => {
  clearTimeout(peopleTimer);
  clearTimeout(flashTimer);
});
const onlineIds = computed(() => new Set(live.people.value.filter((p) => p.online).map((p) => p.id)));
// 最近一次：今天、昨天写几点；更早的写日期时间和几天前
function lastText(at) {
  const ago = fmtAgo(at);
  return ago.includes(':') ? ago : `${fmtTime(at)}（${ago}）`;
}
// 超期的类别：最多写 2 个，按天数从多到少
function overdueText(list) {
  const shown = list.slice(0, 2).map((b) => `${b.name} ${b.days == null ? '从未巡检' : `${b.days} 天`}`);
  return shown.join('、') + (list.length > 2 ? ` 等 ${list.length} 个` : '');
}
function scopeCountText(c) {
  const b = c.bigs || 0;
  const s = c.smalls || 0;
  if (b && s) return `负责 ${b} 大类 ${s} 小类`;
  if (b) return `负责 ${b} 个大类`;
  if (s) return `负责 ${s} 个小类`;
  return '未分配类别';
}
const cardPg = ref(null);
// 日历：格子颜色按巡的种数分 4 档（相对这 30 天里最多的一天）
const calMax = computed(() => Math.max(1, ...(data.value?.calendar.rows.flatMap((r) => r.days) || [])));
function cellClass(v) {
  if (v < 0) return 'c-rej';
  if (!v) return 'c-none';
  return 'c-g' + Math.min(4, Math.ceil((v / calMax.value) * 4));
}
function cellTitle(name, date, v) {
  return `${name} · ${date}：${v > 0 ? `巡了 ${v} 种` : v < 0 ? '交了记录，但全被驳回' : '没去'}`;
}
const calTicks = computed(() => {
  const d = data.value?.calendar.dates || [];
  // 每周标一个日期，最后一格写“今天”（离前一个标注太近就只写今天）
  return d.map((x, i) => (i === d.length - 1 ? '今天' : i % 7 === 0 && d.length - 1 - i >= 4 ? x.slice(5) : ''));
});
const LEGEND = ['idle', 'done', 'overdue', 'rejected'];
</script>

<template>
  <div v-if="error" class="fail">
    <Figure kind="clipboard" :size="130" />
    <h1>看板打不开</h1>
    <p class="muted">{{ error }}</p>
  </div>
  <div v-else-if="!data" class="fail"><p class="muted">加载中…</p></div>

  <div v-else class="board">
    <!-- 标题栏 -->
    <header class="top">
      <svg width="28" height="28" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#171717" /><path d="M9 22V11h14v11M9 16.5h14M16 11v11" stroke="#fff" stroke-width="2" fill="none" /></svg>
      <h1>{{ data.title }}</h1>
      <span class="grow"></span>
      <span class="date">{{ dateText }}</span>
      <span class="clock num">{{ clockText }}</span>
      <span class="refresh num"><i class="live"></i>{{ refreshText }} 刷新 · 每 5 分钟</span>
      <button class="btn sm" @click="exit">退出</button>
    </header>

    <div class="body">
      <!-- 仓库视图 -->
      <section class="card stage">
        <div class="stage-head">
          <div class="seg">
            <button :class="{ on: floorId === null }" @click="floorId = null">总览</button>
            <button v-for="f in data.floors" :key="f.id" :class="{ on: floorId === f.id }" @click="floorId = f.id">{{ f.name }}</button>
          </div>
          <button v-if="floor" class="btn sm" @click="floorId = null">‹ 返回总览</button>
          <span class="grow"></span>
          <div class="legend">
            <span v-for="k in LEGEND" :key="k"><i class="dot" :class="k"></i>{{ k === 'overdue' ? `超过 ${data.overdueDays} 天未巡检` : k === 'rejected' ? '有驳回待重交（不限哪天）' : STATUS_TEXT[k] }}</span>
          </div>
        </div>
        <div class="stage-body">
          <p v-if="!data.floors.length" class="empty">还没有配置仓库布局</p>
          <Warehouse
            v-else
            ref="view"
            :floors="data.floors"
            :floor-id="floorId"
            :active="drawer?.shelf.id ?? null"
            :people="live.people.value"
            :server-offset="live.offset.value"
            @enter="(f) => { tip = null; floorId = f.id; }"
            @hover="onHover"
            @leave="tip = null"
            @pick="openShelf"
          />
        </div>
        <div v-if="data.floors.length" class="zoom">
          <button class="btn sm" aria-label="缩小" :disabled="!view || view.k <= 1" @click="view.zoomBy(1 / 1.5)">−</button>
          <button class="btn sm num" title="恢复原始大小" :disabled="!view || view.k <= 1" @click="view.reset()">{{ Math.round((view?.k || 1) * 100) }}%</button>
          <button class="btn sm" aria-label="放大" @click="view.zoomBy(1.5)">＋</button>
        </div>
        <p class="stage-foot muted">
          {{ floor ? `${floor.name} 俯视图 · 悬停看各层物料，点击货架看照片和数量变化` : '点击某个区域进入俯视图 ·方块顶面是货架状态，侧面每一段是一个货架层 · 左下角是巡检员，上线后会走到正在巡检的货架' }} · 滚轮缩放，放大后可拖动
        </p>
      </section>

      <!-- 统计栏 -->
      <aside class="stats">
        <section class="card blk people">
          <h2>巡检员 <span class="h-sub">负责的类别超过 {{ data.overdueDays }} 天没人去会标红</span><span v-if="cardPg?.pages > 1" class="pg num">{{ cardPg.page }} / {{ cardPg.pages }}</span></h2>
          <AutoPager v-if="data.cards.length" class="cards" :items="data.cards" :interval="10000" @info="cardPg = $event">
            <template #default="{ item: c }">
              <li class="pc" :class="{ flash: flash.has(c.id), late: c.overdue.length }">
                <div class="pc-h">
                  <i class="on-dot" :class="{ on: onlineIds.has(c.id) }" :title="onlineIds.has(c.id) ? '在线' : '不在线'"></i>
                  <b>{{ c.name }}</b>
                  <span class="pc-sub">{{ scopeCountText(c) }}</span>
                  <span class="grow"></span>
                  <span v-if="c.rejected" class="tag red">有 {{ c.rejected }} 条被驳回</span>
                </div>
                <div class="pc-b">
                  <div class="grow" style="min-width: 0">
                    <p v-if="c.last" class="pc-last">
                      最近一次 <b>{{ lastText(c.last.at) }}</b><template v-if="c.last.floors.length"> · {{ c.last.floors.join('、') }} 区</template> · 巡了 <b class="num">{{ c.last.count }}</b> 种<span v-if="c.last.offline" class="pc-sub"> · 离线补传</span>
                    </p>
                    <p v-else class="pc-last muted">还没有巡检记录</p>
                    <p v-if="c.overdue.length" class="pc-late">超期：{{ overdueText(c.overdue) }}</p>
                  </div>
                  <div v-if="c.last?.photos.length" class="pc-ph">
                    <img v-for="(ph, i) in c.last.photos" :key="ph.thumb" :src="ph.thumb" alt="巡检照片" @click="viewPhoto(c.last.photos.map((x) => x.url), i)" />
                  </div>
                </div>
              </li>
            </template>
          </AutoPager>
          <ul v-else class="list"><li class="ok">还没有在用的巡检员</li></ul>
        </section>

        <section class="card blk fixed">
          <h2>巡检日历 <span class="h-sub">近 30 天 · 每格一天</span></h2>
          <div v-if="data.calendar.rows.length" class="cal">
            <div v-for="r in data.calendar.rows" :key="r.id" class="cal-r">
              <span class="cal-n ellipsis">{{ r.name }}</span>
              <div class="cal-g">
                <i v-for="(v, i) in r.days" :key="i" :class="cellClass(v)" :title="cellTitle(r.name, data.calendar.dates[i], v)"></i>
              </div>
            </div>
            <div class="cal-r cal-axis">
              <span class="cal-n"></span>
              <div class="cal-g"><span v-for="(t, i) in calTicks" :key="i">{{ t }}</span></div>
            </div>
          </div>
          <p v-else class="muted small">还没有在用的巡检员</p>
          <p class="cal-key"><i class="c-none"></i>没去 <i class="c-g2"></i>去了（越深巡得越多） <i class="c-rej"></i>记录全被驳回</p>
        </section>
      </aside>
    </div>

    <!-- 悬停浮层：按货架层列出物料 -->
    <div v-if="tip" class="tip" :style="{ left: tip.x + 'px', top: (tip.top ?? tip.y) + 'px' }">
      <p class="tip-h"><i class="dot" :class="tip.shelf.status"></i><b>{{ tip.shelf.code }}</b><span class="muted">{{ STATUS_TEXT[tip.shelf.status] }}</span></p>
      <div v-for="l in [...tip.shelf.levels].reverse()" :key="l.level" class="tip-lv">
        <p class="tip-lh">第 {{ l.level }} 层</p>
        <p v-if="!l.count" class="muted tip-none">空</p>
        <p v-else-if="tip.brief?.failed" class="muted tip-none">{{ l.count }} 种物料，加载失败，移开再悬停重试</p>
        <p v-else-if="!tip.brief?.levels" class="muted tip-none">{{ l.count }} 种物料，加载中…</p>
        <div v-for="m in tipMats(l.level)" :key="m.id" class="tip-m">
          <i class="dot" :class="m.status"></i>
          <span class="grow ellipsis">{{ m.name }}</span>
          <b class="num">{{ fmtQty(m.qty) }}</b><span class="muted">{{ m.unit }}</span>
          <span class="tip-who muted ellipsis">{{ m.lastAt ? `${m.lastUser} · ${fmtAgo(m.lastAt)}` : '从未巡检' }}</span>
        </div>
      </div>
    </div>

    <!-- 货架抽屉 -->
    <Transition name="fade"><div v-if="drawer" class="mask" @click="drawer = null"></div></Transition>
    <Transition name="slide">
      <aside v-if="drawer" class="drawer">
        <div class="drawer-head">
          <i class="dot" :class="drawer.shelf.status"></i>
          <h3>{{ drawer.shelf.code }} <span class="muted small" style="font-weight: 400">{{ STATUS_TEXT[drawer.shelf.status] }}</span></h3>
          <button v-if="isAdmin && !adding" class="btn sm" @click="startAdd">＋ 放物料</button>
          <button class="x" aria-label="关闭" @click="drawer = null">×</button>
        </div>
        <div class="drawer-body">
          <div v-if="adding" class="add">
            <p class="add-t">放物料到 {{ drawer.shelf.code }}</p>
            <PlaceMaterial :levels="drawer.shelf.levels.map((l) => ({ code: l.code, label: `第 ${l.level} 层（${l.code}）` }))" @done="placed" @cancel="adding = false" />
          </div>
          <p v-if="drawer.error" style="color: var(--red)">{{ drawer.error }}</p>
          <p v-else-if="!drawer.detail" class="empty">加载中…</p>
          <p v-else-if="!drawer.detail.materials.length" class="empty">这个货架上还没有物料</p>
          <article v-for="m in drawer.detail?.materials || []" :key="m.id" class="dm">
            <div class="row" style="align-items: flex-start">
              <i class="dot" :class="m.status" style="margin-top: 7px"></i>
              <div class="grow">
                <p class="dm-n">{{ m.name }}</p>
                <p class="muted small">第 {{ m.level }} 层 · {{ m.spec }}</p>
              </div>
              <p v-if="m.history.length" class="dm-q num">{{ fmtQty(m.history[m.history.length - 1].qty) }}<small> {{ m.unit }}</small></p>
            </div>
            <div v-if="m.photos.length" class="dm-photos">
              <img v-for="(p, i) in m.photos" :key="p.url" :src="p.thumb" alt="最新照片" loading="lazy" @click="viewPhoto(m.photos.map((p) => p.url), i)" />
            </div>
            <template v-if="m.history.length">
              <div class="row dm-h">
                <svg v-if="spark(m.history)" width="120" height="30" viewBox="0 0 120 30">
                  <polyline :points="spark(m.history).line" fill="none" stroke="#171717" stroke-width="1.5" stroke-linejoin="round" />
                  <circle :cx="spark(m.history).last[0]" :cy="spark(m.history).last[1]" r="2.6" fill="#2f7ff0" />
                </svg>
                <span class="muted small">近 {{ m.history.length }} 次</span>
              </div>
              <ul class="hist">
                <li v-for="(h, i) in [...m.history].reverse().slice(0, 5)" :key="i">
                  <span class="num muted">{{ fmtTime(h.at) }}</span>
                  <span class="grow">{{ h.userName }}</span>
                  <b class="num">{{ fmtQty(h.qty) }}</b>
                </li>
              </ul>
            </template>
            <p v-else class="muted small" style="margin-top: 6px">还没有巡检记录</p>
          </article>
        </div>
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
.fail {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
  padding: 24px;
}
.fail h1 {
  font-size: 20px;
}
.board {
  height: 100%;
  min-height: 620px;
  display: flex;
  flex-direction: column;
  padding: 14px 18px 18px;
  gap: 12px;
}
.top {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.top h1 {
  font-size: 21px;
}
.date {
  color: var(--ink2);
  font-size: 14px;
}
.clock {
  font-size: 22px;
  font-weight: 700;
}
.refresh {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--ink3);
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--fill2);
}
.live {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
}
.body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 7fr 3fr; /* 中间约 70%，右侧约 30% */
  gap: 12px;
}
.stage {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.stage-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  flex-wrap: wrap;
}
.legend {
  display: flex;
  gap: 14px;
  font-size: 12.5px;
  color: var(--ink2);
  flex-wrap: wrap;
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.legend .dot {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.stage-body {
  flex: 1;
  min-height: 0;
  padding: 4px 16px;
}
.zoom {
  position: absolute;
  right: 16px;
  bottom: 40px;
  display: flex;
  gap: 4px;
}
.zoom .btn {
  min-width: 30px;
  padding: 0 9px;
}
.stage-foot {
  font-size: 12px;
  padding: 8px 16px 12px;
  text-align: center;
}
.stats {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  min-width: 0;
}
.blk {
  padding: 12px 16px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
/* 今日进度内容固定，不分多余的高度 */
.blk.fixed {
  flex: none;
}
/* 翻页指示：标题右侧 */
.pg {
  float: right;
  font-size: 11.5px;
  color: var(--ink3);
  background: var(--fill2);
  border-radius: 999px;
  padding: 0 7px;
}
.blk h2 {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink2);
  margin-bottom: 4px;
}
.h-sub {
  color: var(--ink3);
  font-weight: 400;
  margin-left: 4px;
}
.big {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.2;
}
.big small {
  font-size: 12.5px;
  font-weight: 400;
  color: var(--ink3);
}
.big.red {
  color: var(--red);
}
.big.amber {
  color: #c98500;
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
}
.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--fill2);
  overflow: hidden;
  margin: 6px 0 4px;
}
.bar i {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--green);
  transition: width 0.4s;
}
.cap {
  font-size: 12px;
  color: var(--ink3);
}
.list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  font-size: 12.5px;
}
.list li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3.5px 0;
  border-top: 1px solid var(--line);
}
.list li.ok {
  color: var(--ink3);
  border-top: 0;
}
.loc {
  color: var(--ink3);
  font-size: 12px;
  flex: none;
}
.when {
  color: var(--ink3);
  font-size: 12px;
  flex: none;
  width: 68px;
  text-align: right;
}
.rej-n {
  flex: 0 1 auto;
  max-width: 40%;
}
.rej-why {
  color: #a62c22;
  font-size: 12px;
  text-align: right;
}
.delta {
  width: 52px;
  text-align: right;
  flex: none;
}
/* 巡检员卡片 */
.people {
  flex: 1 1 auto;
}
.cards {
  flex: 1;
  min-height: 0;
}
.cards :deep(ul) {
  list-style: none;
  margin: 0;
  padding: 0;
}
.pc {
  padding: 9px 8px;
  margin: 0 -8px;
  border-top: 1px solid var(--line);
  font-size: 12.5px;
  border-radius: 8px;
  transition: background 0.6s;
}
.pc.flash {
  background: #e6f4ea;
}
.pc-h {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
}
.pc-sub {
  color: var(--ink3);
  font-size: 12px;
}
.on-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #cfcfcb;
  flex: none;
}
.on-dot.on {
  background: var(--green);
}
.pc-b {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  margin-top: 4px;
}
.pc-last {
  color: var(--ink2);
  line-height: 1.6;
}
.pc-late {
  color: var(--red);
  line-height: 1.6;
}
.pc-ph {
  display: flex;
  gap: 4px;
  flex: none;
}
.pc-ph img {
  width: 44px;
  height: 44px;
  border-radius: 6px;
  object-fit: cover;
  cursor: zoom-in;
  background: var(--fill2);
}

/* 巡检日历 */
.cal {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
}
.cal-r {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cal-n {
  width: 52px;
  flex: none;
  font-size: 12px;
  color: var(--ink2);
}
.cal-g {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(30, 1fr);
  gap: 2px;
}
.cal-g i {
  aspect-ratio: 1;
  border-radius: 2px;
}
.cal-axis .cal-g span {
  font-size: 10px;
  color: var(--ink3);
  white-space: nowrap;
  overflow: visible;
}
.cal-key {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--ink3);
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.cal-key i {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  margin-left: 6px;
}
.c-none {
  background: var(--fill2);
}
.c-g1 {
  background: #bfe5cc;
}
.c-g2 {
  background: #8fd0a6;
}
.c-g3 {
  background: #5eb682;
}
.c-g4 {
  background: #3c9662;
}
.c-rej {
  background: var(--red);
}

.tip {
  position: fixed;
  z-index: 40;
  width: 300px;
  background: var(--panel);
  border-radius: 12px;
  box-shadow: var(--sh-pop), 0 0 0 1px var(--line);
  padding: 10px 12px;
  font-size: 12.5px;
  pointer-events: none;
}
.tip-h {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  margin-bottom: 4px;
}
.tip-h .muted {
  font-size: 12px;
  margin-left: auto;
}
.tip-lv {
  border-top: 1px solid var(--line);
  padding: 5px 0 3px;
}
.tip-lh {
  font-size: 11.5px;
  color: var(--ink3);
}
.tip-none {
  font-size: 12px;
}
.tip-m {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 1.5px 0;
  flex-wrap: wrap;
}
.tip-who {
  flex-basis: 100%;
  padding-left: 13px;
  font-size: 11.5px;
  margin-top: -2px;
}

.add {
  background: var(--fill);
  border-radius: 12px;
  padding: 14px 14px 12px;
  margin-bottom: 16px;
}
.add-t {
  font-weight: 600;
  margin-bottom: 10px;
}
.dm {
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
}
.dm:first-child {
  padding-top: 0;
}
.dm:last-child {
  border-bottom: 0;
}
.dm-n {
  font-weight: 600;
  font-size: 14.5px;
}
.dm-q {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
}
.dm-q small {
  font-size: 12px;
  font-weight: 400;
  color: var(--ink3);
}
.dm-photos {
  display: flex;
  gap: 8px;
  margin: 10px 0 0 16px;
}
.dm-photos img {
  width: 120px;
  height: 90px;
  object-fit: cover;
  border-radius: 10px;
  background: var(--fill2);
  cursor: zoom-in;
}
.dm-h {
  margin: 10px 0 0 16px;
}
.hist {
  list-style: none;
  margin: 4px 0 0 16px;
  padding: 0;
  font-size: 12.5px;
}
.hist li {
  display: flex;
  gap: 10px;
  padding: 2.5px 0;
}

@media (max-width: 1000px) {
  .board {
    height: auto;
  }
  .body {
    grid-template-columns: 1fr;
  }
  .stage-body {
    height: 60vh;
    flex: none;
  }
  .date {
    display: none;
  }
}
</style>
