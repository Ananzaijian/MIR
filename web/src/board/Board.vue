<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { api, session, withQuery, fmtAgo, fmtQty, fmtDelta, fmtTime, STATUS_TEXT } from '@/api';
import { viewPhoto, toast } from '@/ui';
import Warehouse from './Warehouse.vue';
import AutoPager from './AutoPager.vue';
import { useLive } from './live.js';
import Figure from '@/components/Figure.vue';

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

const route = useRoute();
const router = useRouter();
const token = String(route.query.token || '');

// 退出看板：登录过的回各自首页，没登录的去登录页
function exit() {
  router.push(session.user ? (session.user.role === 'admin' ? '/admin' : '/m') : '/login');
}

// 管理员（已登录）可以在货架抽屉里直接加物料
const isAdmin = computed(() => session.user?.role === 'admin');
const adding = ref(null); // { code, name, spec, unit, location, remark }
const addError = ref('');
const addBusy = ref(false);
function startAdd() {
  const levels = drawer.value.shelf.levels;
  adding.value = { code: '', name: '', spec: '', unit: '', location: levels[0]?.code || '', remark: '' };
  addError.value = '';
}
async function saveAdd() {
  if (addBusy.value) return;
  addBusy.value = true;
  addError.value = '';
  try {
    await api.post('/api/admin/materials', adding.value);
    toast(`已添加 ${adding.value.name}`);
    adding.value = null;
    await load();
  } catch (e) {
    addError.value = e.status === 401 || e.status === 403 ? '登录已失效，请重新登录管理员账号' : e.message;
  } finally {
    addBusy.value = false;
  }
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

let t1, t2;
onMounted(() => {
  load();
  t1 = setInterval(load, 60000); // 每 60 秒自动刷新
  t2 = setInterval(() => (clock.value = Date.now()), 1000);
});
onUnmounted(() => {
  clearInterval(t1);
  clearInterval(t2);
  chart.value?.dispose();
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
function onHover(shelf, ev) {
  const w = 300;
  const x = ev.clientX + 18 + w > window.innerWidth ? ev.clientX - w - 18 : ev.clientX + 18;
  tip.value = { shelf, x, y: ev.clientY, floorName: floor.value?.name || data.value.floors.find((f) => f.shelves.includes(shelf))?.name };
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
    adding.value = null;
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
const statusOf = (id) => {
  for (const l of drawer.value?.shelf.levels || []) for (const m of l.materials) if (m.id === id) return m.status;
  return 'idle';
};
function spark(history) {
  if (history.length < 2) return null;
  const v = history.map((h) => h.qty);
  const min = Math.min(...v), max = Math.max(...v);
  const W = 120, H = 30;
  const pts = v.map((q, i) => [(i / (v.length - 1)) * (W - 6) + 3, max === min ? H / 2 : H - 4 - ((q - min) / (max - min)) * (H - 8)]);
  return { line: pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' '), last: pts[pts.length - 1] };
}

// ---- 30 天趋势 ----
const chartEl = ref(null);
const chart = shallowRef(null);
function drawChart() {
  if (!chartEl.value || !data.value) return;
  if (!chart.value) chart.value = echarts.init(chartEl.value);
  const tr = data.value.stats.trend;
  chart.value.setOption({
    animation: false,
    grid: { left: 4, right: 8, top: 10, bottom: 2, containLabel: true },
    tooltip: {
      trigger: 'axis',
      backgroundColor: '#fff',
      borderColor: '#e2e2df',
      textStyle: { color: '#171717', fontSize: 12 },
      formatter: (p) => `${p[0].axisValue}<br/><b>${p[0].value}</b> 条 · ${tr[p[0].dataIndex].users} 人`,
    },
    xAxis: {
      type: 'category',
      data: tr.map((d) => d.date.slice(5)),
      boundaryGap: false,
      axisLine: { lineStyle: { color: '#e2e2df' } },
      axisTick: { show: false },
      axisLabel: { color: '#9a9a97', fontSize: 10.5, interval: 6 },
    },
    yAxis: { type: 'value', minInterval: 1, splitNumber: 3, axisLabel: { color: '#9a9a97', fontSize: 10.5 }, splitLine: { lineStyle: { color: '#f3f3f2' } } },
    series: [
      {
        type: 'line',
        data: tr.map((d) => d.items),
        symbol: 'circle',
        symbolSize: 4,
        lineStyle: { width: 1.6, color: '#171717' },
        itemStyle: { color: '#171717' },
        areaStyle: { color: 'rgba(23,23,23,0.04)' },
      },
    ],
  });
  chart.value.resize();
}
watch(data, () => nextTick(drawChart));
const onResize = () => chart.value?.resize();
onMounted(() => window.addEventListener('resize', onResize));
onUnmounted(() => window.removeEventListener('resize', onResize));

// 右侧列表的翻页信息（显示在标题旁）
const pg = ref({ uncovered: null, rejected: null, top: null });
const pgText = (k) => (pg.value[k]?.pages > 1 ? `${pg.value[k].page} / ${pg.value[k].pages}` : '');
// 变化比例：100% 以内保留一位小数里有意义的部分，大的取整
const fmtPct = (p) => (p >= 100 ? Math.round(p) : Math.round(p * 10) / 10) + '%';
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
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
      <span class="refresh num"><i class="live"></i>{{ refreshText }} 刷新 · 每 60 秒</span>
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
        <section class="card blk fixed">
          <h2>今日进度</h2>
          <div class="two">
            <div>
              <p class="big num">{{ data.stats.today.activeInspectors }}<small> / {{ data.stats.today.inspectors }} 人</small></p>
              <div class="bar"><i :style="{ width: pct(data.stats.today.activeInspectors, data.stats.today.inspectors) + '%' }"></i></div>
              <p class="cap">已巡检人数</p>
            </div>
            <div>
              <p class="big num">{{ data.stats.today.doneMaterials }}<small> / {{ data.stats.today.materials }} 种</small></p>
              <div class="bar"><i :style="{ width: pct(data.stats.today.doneMaterials, data.stats.today.materials) + '%' }"></i></div>
              <p class="cap">已登记物料</p>
            </div>
          </div>
        </section>

        <section class="card blk">
          <h2>物料覆盖 <span class="h-sub">近 {{ data.overdueDays }} 天无人巡检</span><span v-if="pgText('uncovered')" class="pg num">{{ pgText('uncovered') }}</span></h2>
          <p class="big num" :class="{ amber: data.stats.uncovered.count }">{{ data.stats.uncovered.count }}<small> / {{ data.stats.uncovered.total }} 种</small></p>
          <AutoPager v-if="data.stats.uncovered.count" class="list" :items="data.stats.uncovered.list" @info="pg.uncovered = $event">
            <template #default="{ item: m }">
              <li>
                <span class="grow ellipsis">{{ m.name }}</span>
                <span class="loc num">{{ m.location || '未分配' }}</span>
                <span class="when">{{ fmtAgo(m.lastAt) }}</span>
              </li>
            </template>
          </AutoPager>
          <ul v-else class="list"><li class="ok">全部物料都巡检到了</li></ul>
        </section>

        <section class="card blk chart-blk">
          <h2>近 30 天每日巡检量 <span class="h-sub">条</span></h2>
          <div ref="chartEl" class="chart"></div>
        </section>

        <section class="card blk">
          <h2>今日驳回 <span class="h-sub">被驳回的记录作废，等巡检员重交</span><span v-if="pgText('rejected')" class="pg num">{{ pgText('rejected') }}</span></h2>
          <div class="row" style="align-items: baseline; gap: 12px">
            <p class="big num" :class="{ red: data.stats.rejected.today }">{{ data.stats.rejected.today }}<small> 条</small></p>
            <span v-if="data.stats.rejected.todayPending" class="tag red">其中 {{ data.stats.rejected.todayPending }} 条待重交</span>
            <span v-if="data.stats.rejected.open" class="tag">全部待重交 {{ data.stats.rejected.open }}</span>
          </div>
          <AutoPager v-if="data.stats.rejected.latest.length" class="list" :items="data.stats.rejected.latest" @info="pg.rejected = $event">
            <template #default="{ item: p }">
              <li :title="p.reason">
                <i class="dot" :class="p.status === 'rejected' ? 'rejected' : 'done'"></i>
                <span class="rej-n ellipsis">{{ p.name }}</span>
                <span class="loc">{{ p.userName }}</span>
                <span class="grow ellipsis rej-why">{{ p.reason }}</span>
              </li>
            </template>
          </AutoPager>
          <ul v-else class="list"><li class="ok">今天没有驳回</li></ul>
        </section>

        <section class="card blk">
          <h2>数量变化最大 <span class="h-sub">近 7 天 · 变化 ≥ {{ data.changePct }}%</span><span v-if="pgText('top')" class="pg num">{{ pgText('top') }}</span></h2>
          <AutoPager v-if="data.stats.top.length" class="list" :items="data.stats.top" @info="pg.top = $event">
            <template #default="{ item: m }">
              <li>
                <span class="grow ellipsis">{{ m.name }} <span class="loc num">{{ m.location }}</span></span>
                <span class="num muted">{{ fmtQty(m.prevQty) }} → {{ fmtQty(m.qty) }}</span>
                <b class="num delta" :class="m.delta > 0 ? 'up' : 'down'" :title="`${fmtDelta(m.delta)} ${m.unit || ''}`">{{ m.pct == null ? '新增' : (m.delta > 0 ? '+' : '−') + fmtPct(m.pct) }}</b>
              </li>
            </template>
          </AutoPager>
          <ul v-else class="list"><li class="ok">近 7 天没有变化达到 {{ data.changePct }}% 的物料</li></ul>
        </section>
      </aside>
    </div>

    <!-- 悬停浮层：按货架层列出物料 -->
    <div v-if="tip" class="tip" :style="{ left: tip.x + 'px', top: (tip.top ?? tip.y) + 'px' }">
      <p class="tip-h"><i class="dot" :class="tip.shelf.status"></i><b>{{ tip.floorName }}-{{ tip.shelf.code }}</b><span class="muted">{{ STATUS_TEXT[tip.shelf.status] }}</span></p>
      <div v-for="l in [...tip.shelf.levels].reverse()" :key="l.level" class="tip-lv">
        <p class="tip-lh">第 {{ l.level }} 层</p>
        <p v-if="!l.materials.length" class="muted tip-none">空</p>
        <div v-for="m in l.materials" :key="m.id" class="tip-m">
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
          <h3>{{ floor?.name }}-{{ drawer.shelf.code }} <span class="muted small" style="font-weight: 400">{{ STATUS_TEXT[drawer.shelf.status] }}</span></h3>
          <button v-if="isAdmin && !adding" class="btn sm" @click="startAdd">＋ 加物料</button>
          <button class="x" aria-label="关闭" @click="drawer = null">×</button>
        </div>
        <div class="drawer-body">
          <form v-if="adding" class="add" @submit.prevent="saveAdd">
            <p class="add-t">在 {{ floor?.name }}-{{ drawer.shelf.code }} 上添加物料</p>
            <div class="add-grid">
              <div class="field"><label for="a-code">编码</label><input id="a-code" v-model="adding.code" class="input" placeholder="如 M-0321" required /></div>
              <div class="field"><label for="a-name">名称</label><input id="a-name" v-model="adding.name" class="input" required /></div>
              <div class="field"><label for="a-spec">规格型号</label><input id="a-spec" v-model="adding.spec" class="input" /></div>
              <div class="field"><label for="a-unit">单位</label><input id="a-unit" v-model="adding.unit" class="input" placeholder="个 / 盒 / 卷…" /></div>
              <div class="field">
                <label for="a-loc">货架层</label>
                <select id="a-loc" v-model="adding.location" class="select" required>
                  <option v-for="l in drawer.shelf.levels" :key="l.code" :value="l.code">第 {{ l.level }} 层（{{ l.code }}）</option>
                </select>
              </div>
              <div class="field"><label for="a-remark">备注</label><input id="a-remark" v-model="adding.remark" class="input" /></div>
            </div>
            <p v-if="addError" class="small" style="color: var(--red); margin-bottom: 8px" role="alert">{{ addError }}</p>
            <div class="row" style="justify-content: flex-end">
              <button type="button" class="btn sm" @click="adding = null">取消</button>
              <button class="btn sm primary" :disabled="addBusy">{{ addBusy ? '保存中…' : '保存' }}</button>
            </div>
          </form>
          <p v-if="drawer.error" style="color: var(--red)">{{ drawer.error }}</p>
          <p v-else-if="!drawer.detail" class="empty">加载中…</p>
          <p v-else-if="!drawer.detail.materials.length" class="empty">这个货架上还没有物料</p>
          <article v-for="m in drawer.detail?.materials || []" :key="m.id" class="dm">
            <div class="row" style="align-items: flex-start">
              <i class="dot" :class="statusOf(m.id)" style="margin-top: 7px"></i>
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
.chart-blk {
  display: flex;
  flex-direction: column;
  flex: 1.3 1 auto;
}
.chart {
  flex: 1;
  min-height: 90px;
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
.add-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 10px;
}
.add .input,
.add .select {
  background: #fff;
}
.add .field {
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
