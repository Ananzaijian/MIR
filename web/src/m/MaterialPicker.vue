<script setup>
// 选物料：搜索，或按 楼层 → 货架 → 层 逐级进入。货架、货架层带状态色块，物料行带色点和最近巡检人。
import { ref, watch, onMounted, computed } from 'vue';
import { NavBar, Search, Tabs, Tab } from 'vant';
import { api, fmtClock, fmtAgo, STATUS_TEXT } from '@/api';
import { reportLevel } from './presence.js';

const props = defineProps({ taken: { type: Array, default: () => [] } }); // 草稿里已登记的物料 id
const emit = defineEmits(['pick', 'cancel']);

const tab = ref(Number(sessionStorage.getItem('mir_pick_tab') || 0));
watch(tab, (v) => sessionStorage.setItem('mir_pick_tab', v));

// ---- 搜索 ----
const q = ref('');
const results = ref([]);
const searching = ref(false);
let timer;
watch(q, (v) => {
  clearTimeout(timer);
  if (!v.trim()) {
    results.value = [];
    return;
  }
  timer = setTimeout(async () => {
    searching.value = true;
    try {
      const kw = v;
      const r = await api.get('/api/materials', { q: kw });
      if (kw === q.value) results.value = r;
    } catch {
      results.value = [];
    } finally {
      searching.value = false;
    }
  }, 250);
});

// ---- 逐级 ----
const tree = ref([]);
const floor = ref(null);
const shelf = ref(null);
const level = ref(null);
const levelItems = ref(null);
const error = ref('');

// 记住上次选到的货架层，登记完一条回来接着选
const saved = JSON.parse(sessionStorage.getItem('mir_pick_pos') || 'null');

onMounted(async () => {
  try {
    tree.value = await api.get('/api/tree');
    floor.value = tree.value.find((f) => f.id === saved?.floor) || tree.value[0] || null;
    const sh = floor.value?.shelves.find((s) => s.id === saved?.shelf);
    if (sh) {
      shelf.value = sh;
      const lv = sh.levels.find((l) => l.id === saved?.level);
      if (lv) openLevel(lv, true);
    }
  } catch (e) {
    error.value = e.message;
  }
});

function remember() {
  sessionStorage.setItem('mir_pick_pos', JSON.stringify({ floor: floor.value?.id, shelf: shelf.value?.id, level: level.value?.id }));
}
function pickFloor(f) {
  floor.value = f;
  shelf.value = null;
  level.value = null;
  remember();
}
function pickShelf(s) {
  shelf.value = s;
  level.value = null;
  remember();
}
async function openLevel(l, restoring = false) {
  level.value = l;
  levelItems.value = null;
  remember();
  if (!restoring) reportLevel(l.id);
  try {
    levelItems.value = await api.get('/api/materials', { levelId: l.id });
  } catch (e) {
    error.value = e.message;
  }
}
function up() {
  if (level.value) level.value = null;
  else shelf.value = null;
  remember();
}

const rows = computed(() => {
  const by = new Map();
  for (const s of floor.value?.shelves || []) {
    const k = s.code[0];
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(s);
  }
  return [...by.entries()];
});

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

      <template v-if="floor && !shelf">
        <p v-if="!floor.shelves.length" class="empty">这一层还没有货架</p>
        <div v-for="[letter, list] in rows" :key="letter" class="shelf-row">
          <p class="m-section">{{ letter }} 排</p>
          <div class="shelves">
            <button v-for="s in list" :key="s.id" class="shelf" :class="{ none: !s.count }" :aria-label="`${s.code}，${STATUS_TEXT[s.status]}`" @click="pickShelf(s)">
              <i class="st-block" :class="s.status"></i>
              <b>{{ s.code }}</b>
              <span class="num">{{ s.count }} 种</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="shelf && !level">
        <button class="crumb" @click="up">‹ {{ floor.name }} · {{ shelf.code }}</button>
        <button v-for="l in [...shelf.levels].reverse()" :key="l.id" class="m-card tap lv" @click="openLevel(l)">
          <span class="lv-n num st-block" :class="l.status">{{ l.level }}</span>
          <div class="grow">
            <p class="lv-t">第 {{ l.level }} 层</p>
            <p class="muted small">{{ l.code }} · {{ l.count ? STATUS_TEXT[l.status] : '未放物料' }}</p>
          </div>
          <span class="muted small">{{ l.count ? `${l.count} 种物料` : '空' }} ›</span>
        </button>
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
      <Search v-model="q" placeholder="物料名称、编码、规格或库位" shape="round" autofocus />
      <div class="m-pad">
        <p v-if="!q.trim()" class="empty">输入几个字试试，比如“螺栓”或“A03”</p>
        <p v-else-if="!results.length && !searching" class="empty">没找到“{{ q }}”</p>
        <button v-for="m in results" :key="m.id" class="m-card tap mat" :disabled="isTaken(m)" @click="emit('pick', m)">
          <i class="dot big" :class="isTaken(m) ? 'draft' : m.status"></i>
          <div class="grow">
            <p class="mat-n">{{ m.name }}</p>
            <p class="ink2 small ellipsis">{{ [m.spec, m.code].filter(Boolean).join(' · ') }}</p>
            <p class="last small" :class="m.status">{{ lastText(m) }}</p>
          </div>
          <span v-if="isTaken(m)" class="tag blue">✓ 本次已登记</span>
          <span v-else class="tag warm">{{ m.location || '未分配' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.floors button {
  min-width: 64px;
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
.shelves {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.shelf {
  position: relative;
  overflow: hidden;
  border: 0;
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 0 0 1px var(--line);
  padding: 15px 4px 9px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
}
/* 货架的状态色块：顶上一条 */
.shelf .st-block {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 7px;
}
.shelf b {
  font-size: 16px;
}
.shelf span {
  font-size: 11.5px;
  color: var(--ink3);
}
.shelf.none {
  background: transparent;
  color: var(--ink3);
}
.shelf:active {
  background: var(--fill2);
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
