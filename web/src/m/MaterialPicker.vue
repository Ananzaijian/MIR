<script setup>
// 选物料：搜索，或按 楼层 → 货架 → 层 逐级进入。货架、货架层带状态色块，物料行带色点和最近巡检人。
// 全部用手机上的离线资料包（见 offline/bundle.js），有网没网一个样；有网时资料包在后台更新。
import { ref, watch, onMounted, computed } from 'vue';
import { NavBar, Search, Tabs, Tab } from 'vant';
import { fmtClock, fmtAgo, fmtTime, STATUS_TEXT, locText } from '@/api';
import { bundle, loadBundle, refreshBundle, searchMaterials, levelMaterials, locationTree, rowDetail } from './offline/bundle.js';
import { useLatest } from '@/latest';
import { reportLevel } from './presence.js';
import { cats, loadCats, mineLabels } from './categories.js';
import MyCategories from './MyCategories.vue';

const props = defineProps({ taken: { type: Array, default: () => [] } }); // 草稿里已登记的物料 id
const emit = defineEmits(['pick', 'cancel']);

const tab = ref(Number(sessionStorage.getItem('mir_pick_tab') || 0));
watch(tab, (v) => sessionStorage.setItem('mir_pick_tab', v));

// ---- 搜索 ----
// 范围：我负责的大类（默认）/ 全部；还可以按大类、小类筛选。只选类别不输关键字也能列出来。
const q = ref('');
const results = ref([]);
const more = ref(false); // 还有下一页
const scope = ref(sessionStorage.getItem('mir_pick_scope') || 'mine');
watch(scope, (v) => sessionStorage.setItem('mir_pick_scope', v));
const bigId = ref('');
const smallId = ref('');
watch(bigId, () => (smallId.value = ''));
const showCats = ref(false);
onMounted(() => loadCats().catch(() => {}));
const mineSet = computed(() => new Set(cats.mine));
const bigOptions = computed(() =>
  scope.value === 'mine' && cats.mine.length
    ? cats.tree.filter((b) => mineSet.value.has(b.id) || (b.children || []).some((s) => mineSet.value.has(s.id)))
    : cats.tree,
);
const smallOptions = computed(() => {
  const big = cats.tree.find((b) => b.id === Number(bigId.value));
  if (!big) return [];
  const children = big.children || [];
  if (scope.value === 'mine' && cats.mine.length && !mineSet.value.has(big.id)) {
    return children.filter((s) => mineSet.value.has(s.id));
  }
  return children;
});
watch(bigOptions, (list) => {
  if (bigId.value && !list.some((b) => b.id === Number(bigId.value))) bigId.value = '';
});
watch(smallOptions, (list) => {
  if (smallId.value && !list.some((s) => s.id === Number(smallId.value))) smallId.value = '';
});
const hasQuery = computed(() => !!q.value.trim() || !!bigId.value);
const params = () => ({ q: q.value.trim(), categoryId: smallId.value || bigId.value, mine: scope.value === 'mine' });

const latest = useLatest(250);
function search(append = false) {
  latest.cancel();
  const r = searchMaterials({ ...params(), offset: append ? results.value.length : 0 });
  results.value = append ? [...results.value, ...r] : r;
  more.value = r.length === 60;
}
watch([q, scope, bigId, smallId, () => cats.mine], () => {
  if (!hasQuery.value) {
    latest.cancel();
    results.value = [];
    more.value = false;
    return;
  }
  latest.later(() => search());
});

// ---- 逐级：区域 → 排 → 货架 × 层 → 物料 ----
const tree = ref([]);
const floor = ref(null);
const row = ref(null); // 排的明细 { floorId, label, kind, shelves: [{ shelf, code, levels: [...] }] }
const level = ref(null);
const levelItems = ref(null);
const error = ref('');
const jump = ref('');

// 记住上次选到的位置，登记完一条回来接着选
const saved = JSON.parse(sessionStorage.getItem('mir_pick_pos') || 'null');

onMounted(async () => {
  await loadBundle();
  if (!bundle.ready) await refreshBundle(true);
  else refreshBundle();
  if (!bundle.ready) {
    error.value = bundle.error || '这台手机上还没有离线资料。请在有网的地方打开一次，等首页显示“离线资料已更新”后再进库。';
    return;
  }
  tree.value = locationTree();
  floor.value = tree.value.find((f) => f.id === saved?.floor) || tree.value[0] || null;
  if (floor.value && saved?.row != null) {
    const r = floor.value.rows.find((x) => x.row === saved.row);
    if (r) openRow(r, saved.level);
  }
});
// 资料包在后台更新了：当前看到的列表跟着刷新（位置不变）
watch(
  () => bundle.version,
  () => {
    error.value = '';
    tree.value = locationTree();
    if (floor.value) floor.value = tree.value.find((f) => f.id === floor.value.id) || tree.value[0] || null;
    if (row.value?.shelves && floor.value) row.value = rowDetail(floor.value.id, row.value.row) || row.value;
    if (level.value) levelItems.value = levelMaterials(level.value.id);
    if (hasQuery.value) search();
  },
);

function remember() {
  sessionStorage.setItem('mir_pick_pos', JSON.stringify({ floor: floor.value?.id, row: row.value?.row, level: level.value?.id }));
}
function pickFloor(f) {
  floor.value = f;
  row.value = null;
  level.value = null;
  jump.value = '';
  remember();
}
const single = computed(() => row.value?.shelves?.length === 1 && row.value.shelves[0].levels.length === 1);
function openRow(r, restoreLevel) {
  level.value = null;
  row.value = rowDetail(floor.value.id, r.row) || { row: r.row, label: r.label, kind: floor.value.kind, shelves: [] };
  remember();
  // 堆放区一个堆放位只有一层：直接进去
  const lv = restoreLevel ? row.value.shelves.flatMap((s) => s.levels).find((l) => l.id === restoreLevel) : single.value ? row.value.shelves[0].levels[0] : null;
  if (lv) openLevel(lv, !!restoreLevel);
}
function openLevel(l, restoring = false) {
  level.value = l;
  remember();
  if (!restoring) reportLevel(l.id); // 有网时看板上的小人往这走；没网就算了
  levelItems.value = levelMaterials(l.id);
}
function up() {
  if (level.value && !single.value) level.value = null;
  else {
    level.value = null;
    row.value = null;
  }
  remember();
}
// 排号筛选：输入 109 或 A109 都行
const jumpKey = () => jump.value.trim().toUpperCase().replace(/^[A-Z]/, '');
const shownRows = computed(() => {
  const k = jumpKey();
  return (floor.value?.rows || []).filter((r) => !k || r.label.slice(1).includes(k) || String(r.row) === k || (r.name || '').includes(k));
});
function onJump() {
  const k = jumpKey();
  const hit = shownRows.value.find((r) => r.row === Number(k)) || (shownRows.value.length === 1 ? shownRows.value[0] : null);
  if (hit) openRow(hit);
}
const maxLv = computed(() => Math.max(0, ...(row.value?.shelves || []).map((s) => s.levels.length)));
const cellAt = (s, i) => s.levels[maxLv.value - i];

const isTaken = (m) => props.taken.includes(m.id);
const LEGEND = [
  ['done', '今日已巡检'],
  ['idle', '今日未巡检'],
  ['overdue', '超期未巡检'],
  ['rejected', '我被驳回待重交'],
];
/** 物料行第三行：最近谁在什么时候巡检过 */
function lastText(m) {
  if (m.status === 'rejected') return `你有 ${m.myRejected} 条被驳回，待重交`;
  if (!m.lastAt) return '从未巡检';
  if (m.status === 'done') return `✓ ${m.lastUser} ${fmtClock(m.lastAt)}`;
  return `${m.lastUser} · ${fmtAgo(m.lastAt)}`;
}
</script>

<template>
  <div class="m-page">
    <NavBar title="选择物料" left-text="返回" @click-left="emit('cancel')" />
    <p v-if="bundle.ready" class="m-pad data-at muted small">离线资料：{{ fmtTime(bundle.at) }} 更新{{ bundle.loading ? ' · 正在更新…' : '' }}</p>
    <Tabs v-model:active="tab" shrink>
      <Tab title="按库位找" />
      <Tab title="搜索" />
    </Tabs>

    <!-- 按库位 -->
    <div v-if="tab === 0" class="m-pad" style="padding-top: 14px">
      <p v-if="error" class="m-card" style="color: var(--red)">{{ error }}</p>
      <div class="seg floors">
        <button v-for="f in tree" :key="f.id" :class="{ on: floor?.id === f.id }" @click="pickFloor(f)">{{ f.name }}</button>
      </div>
      <p class="legend">
        <span v-for="[k, t] in LEGEND" :key="k"><i class="dot" :class="k"></i>{{ t }}</span>
      </p>

      <template v-if="floor && !row">
        <form class="jump" @submit.prevent="onJump">
          <input v-model="jump" class="jump-in num" inputmode="numeric" :placeholder="floor.kind === 'spot' ? '输入编号，如 32' : '输入排号，如 109'" />
        </form>
        <p v-if="!floor.rows.length" class="empty">这个区域还没有{{ floor.kind === 'spot' ? '堆放位' : '货架' }}</p>
        <div class="rows">
          <button v-for="r in shownRows" :key="r.row" class="rowb" :class="{ none: !r.count }" :aria-label="r.label + '，' + STATUS_TEXT[r.status]" @click="openRow(r)">
            <i class="st-block" :class="r.status"></i>
            <b class="num">{{ r.label }}</b>
            <span v-if="r.name" class="rname">{{ r.name }}</span>
            <span class="num">{{ r.count }} 种</span>
          </button>
        </div>
      </template>

      <template v-else-if="row && !level">
        <button class="crumb" @click="up">‹ {{ row.label }}{{ row.kind === 'spot' ? '' : ' 排' }}</button>
        <p v-if="!row.shelves" class="empty">加载中…</p>
        <template v-else>
          <div class="grid" :style="{ gridTemplateColumns: '34px repeat(' + row.shelves.length + ', 1fr)' }">
            <span></span>
            <span v-for="s in row.shelves" :key="s.id" class="gh num">{{ String(s.shelf).padStart(2, '0') }}</span>
            <template v-for="i in maxLv" :key="i">
              <span class="gh num">{{ maxLv - i + 1 }}层</span>
              <template v-for="s in row.shelves" :key="s.id + '-' + i">
                <button v-if="cellAt(s, i)" class="cell num st-block" :class="[cellAt(s, i).status, { none: !cellAt(s, i).count }]" :aria-label="cellAt(s, i).code + '，' + cellAt(s, i).count + ' 种物料'" @click="openLevel(cellAt(s, i))">
                  {{ cellAt(s, i).count || '' }}
                </button>
                <span v-else></span>
              </template>
            </template>
          </div>
          <p class="muted small" style="margin-top: 10px">一列是一个货架，一行是一层（上面是高层）；格子里的数字是物料种数。</p>
        </template>
      </template>

      <template v-else-if="level">
        <button class="crumb" @click="up">‹ {{ level.code }}</button>
        <p v-if="!levelItems" class="empty">加载中…</p>
        <p v-else-if="!levelItems.length" class="empty">这一层没有物料</p>
        <button v-for="m in levelItems || []" :key="m.id" class="m-card tap mat" :disabled="isTaken(m)" @click="emit('pick', m)">
          <i class="dot big" :class="isTaken(m) ? 'draft' : m.status"></i>
          <div class="grow">
            <p class="mat-n">{{ m.name }}</p>
            <p class="ink2 small ellipsis">{{ [m.spec, m.code].filter(Boolean).join(' · ') }}</p>
            <p class="last small" :class="m.status">{{ lastText(m) }}</p>
          </div>
          <span v-if="isTaken(m)" class="tag blue">✓ 本次已登记</span>
        </button>
      </template>
    </div>

    <!-- 搜索 -->
    <div v-else>
      <Search v-model="q" placeholder="名称、编码、规格、类别、库位或备注" shape="round" autofocus />
      <div class="m-pad filt">
        <div class="seg">
          <button :class="{ on: scope === 'mine' }" @click="scope = 'mine'">我负责的</button>
          <button :class="{ on: scope === 'all' }" @click="scope = 'all'">全部</button>
        </div>
        <select v-model="bigId" class="sel" aria-label="大类">
          <option value="">所有大类</option>
          <option v-for="b in bigOptions" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
        <select v-if="bigId" v-model="smallId" class="sel" aria-label="小类">
          <option value="">所有小类</option>
          <option v-for="c in smallOptions" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
      </div>
      <p v-if="scope === 'mine'" class="m-pad scope-tip muted small">
        <template v-if="cats.mine.length">只看：{{ mineLabels(cats.mine).join('、') }}</template>
        <template v-else>还没设负责的类别，现在显示全部</template>
        <button class="link" @click="showCats = true">修改</button>
      </p>
      <MyCategories v-model:show="showCats" />
      <div class="m-pad">
        <p v-if="!hasQuery" class="empty">输入几个字试试，比如“螺栓”“断路器”或“A03”；也可以只选一个类别</p>
        <p v-else-if="!results.length" class="empty">没找到{{ q.trim() ? `“${q.trim()}”` : '' }}{{ scope === 'mine' && cats.mine.length ? '，可以切到“全部”再找找' : '' }}</p>
        <button v-for="m in results" :key="m.id" class="m-card tap mat" :disabled="isTaken(m)" @click="emit('pick', m)">
          <i class="dot big" :class="isTaken(m) ? 'draft' : m.status"></i>
          <div class="grow">
            <p class="mat-n">{{ m.name }}</p>
            <p class="ink2 small ellipsis">{{ [m.spec, m.code].filter(Boolean).join(' · ') }}</p>
            <p v-if="m.category" class="muted small ellipsis">{{ m.category }}</p>
            <p class="last small" :class="m.status">{{ lastText(m) }}</p>
          </div>
          <span v-if="isTaken(m)" class="tag blue">✓ 本次已登记</span>
          <span v-else class="tag warm">{{ locText(m.location, m.locationName) || '未分配' }}</span>
        </button>
        <button v-if="more" class="m-btn block-more" @click="search(true)">加载更多</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.data-at {
  padding-top: 6px;
  font-size: 11.5px;
}
.filt {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.sel {
  height: 34px;
  border: 0;
  border-radius: 10px;
  background: var(--panel);
  box-shadow: 0 0 0 1px var(--line);
  padding: 0 8px;
  font-size: 14px;
  max-width: 40%;
}
.scope-tip {
  margin-top: 8px;
}
.link {
  border: 0;
  background: none;
  color: var(--blue);
  font-size: inherit;
  padding: 0 4px;
}
.block-more {
  width: 100%;
  margin-top: 4px;
}
.floors {
  flex-wrap: wrap;
}
.floors button {
  min-width: 48px;
  height: 34px;
  font-size: 15px;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 12px 2px 0;
  font-size: 11.5px;
  color: var(--ink3);
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.jump {
  margin: 12px 0 10px;
}
.jump-in {
  width: 100%;
  height: 40px;
  border: 0;
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 0 0 1px var(--line);
  padding: 0 14px;
  font-size: 16px;
}
.rows {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.rowb {
  position: relative;
  overflow: hidden;
  border: 0;
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 0 0 1px var(--line);
  padding: 14px 2px 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
}
.rowb .rname {
  max-width: 100%;
  padding: 0 4px;
  font-size: 11px;
  color: var(--ink2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rowb .st-block {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 7px;
}
.rowb b {
  font-size: 15px;
}
.rowb span {
  font-size: 11.5px;
  color: var(--ink3);
}
.rowb.none {
  background: transparent;
  color: var(--ink3);
}
.rowb:active {
  background: var(--fill2);
}
.grid {
  display: grid;
  gap: 6px;
  align-items: center;
}
.gh {
  font-size: 12px;
  color: var(--ink3);
  text-align: center;
}
.cell {
  height: 46px;
  border: 0;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 700;
  color: #3d3d3b;
}
.cell.none {
  opacity: 0.45;
}
.cell.done,
.cell.rejected {
  color: #fff;
}
.crumb {
  display: block;
  border: 0;
  background: transparent;
  font-size: 15px;
  font-weight: 600;
  padding: 14px 4px 10px;
}
.lv,
.mat {
  width: 100%;
  border: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
}
.mat:disabled {
  opacity: 0.6;
}
.lv-n {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 16px;
  flex: none;
}
.lv-t,
.mat-n {
  font-weight: 600;
  font-size: 15px;
}
.dot.big {
  width: 11px;
  height: 11px;
  align-self: flex-start;
  margin-top: 6px;
}
.last {
  margin-top: 2px;
  color: var(--ink3);
}
.last.done {
  color: #17804a;
}
.last.overdue {
  color: #a86c00;
}
.last.rejected {
  color: #c2362b;
}
</style>
