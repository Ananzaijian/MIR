<script setup>
// 选库位：可以打字联想（输入 A10 列出 A010、A100…；输入 A109-0 列出这一排的货架层），
// 也可以逐级选：区域 → 排 → 货架 × 层的格子图。v-model 是库位编码（如 A033-04-05、F32），空串表示不分配。
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { api } from '@/api';
import { useLatest } from '@/latest';

const model = defineModel({ type: String, default: '' });
const props = defineProps({ id: { type: String, default: undefined }, placeholder: { type: String, default: '如 A033-04-05、F32，留空表示不分配' } });

const text = ref(model.value || '');
watch(model, (v) => {
  if (v !== text.value) text.value = v || '';
});
const sugg = ref([]);
const open = ref(false);
const state = ref(''); // '' | 'ok' | 'bad'
const latest = useLatest(150);

function fetchSugg(q) {
  return latest.now(async (current) => {
    try {
      const r = await api.get('/api/locations', { q });
      if (current()) sugg.value = r;
      return r;
    } catch {
      if (current()) sugg.value = [];
      return [];
    }
  });
}
function onInput() {
  open.value = true;
  state.value = '';
  latest.later(() => fetchSugg(text.value));
}
function choose(s) {
  if (s.kind === 'level') {
    text.value = s.code;
    commit(true);
    open.value = false;
    return;
  }
  text.value = s.kind === 'row' ? `${s.code}-` : s.code;
  onInput();
}
// 离开输入框：空 = 不分配；完整编码且存在才写回
async function commit(known = false) {
  const t = text.value.trim();
  if (!t) {
    model.value = '';
    state.value = '';
    return;
  }
  if (known) {
    model.value = t;
    state.value = 'ok';
    return;
  }
  const r = await fetchSugg(t);
  const hit = r.find((s) => s.kind === 'level' && (s.code === t.toUpperCase() || r.length === 1));
  if (hit) {
    text.value = hit.code;
    model.value = hit.code;
    state.value = 'ok';
  } else {
    state.value = 'bad';
  }
}
let blurTimer;
function onBlur() {
  blurTimer = setTimeout(() => {
    open.value = false;
    if (text.value.trim() !== (model.value || '')) commit();
  }, 150);
}
// 保存前由父组件调用：把输入框里最新的文字校验并写回；库位不存在时抛错，不让带着旧库位保存
async function flush() {
  clearTimeout(blurTimer);
  latest.cancel();
  open.value = false;
  const t = text.value.trim();
  if (t !== (model.value || '') || state.value === 'bad') await commit();
  if (state.value === 'bad') throw new Error(`没有这个库位：${t}。货架区写 A033-04-05，堆放区写 F32`);
  return model.value || '';
}
defineExpose({ flush });
function onKey(e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    const lv = sugg.value.filter((s) => s.kind === 'level');
    if (lv.length === 1) choose(lv[0]);
    else commit();
  } else if (e.key === 'Escape') open.value = false;
}
onBeforeUnmount(() => clearTimeout(blurTimer));

// ---- 逐级选 ----
const browsing = ref(false);
const tree = ref(null);
const area = ref(null);
const rowKw = ref('');
const rowData = ref(null);
async function browse() {
  browsing.value = !browsing.value;
  if (browsing.value && !tree.value) {
    try {
      tree.value = await api.get('/api/tree');
      const cur = text.value.trim().toUpperCase();
      area.value = tree.value.find((f) => f.name === cur[0]) || tree.value[0] || null;
    } catch {
      tree.value = [];
    }
  }
}
const rows = computed(() => {
  const k = rowKw.value.trim().toUpperCase();
  return (area.value?.rows || []).filter((r) => !k || r.label.includes(k) || String(r.row) === k || (r.name || '').includes(k));
});
async function openRow(r) {
  if (area.value.kind === 'spot') {
    text.value = r.label;
    commit(true);
    browsing.value = false;
    return;
  }
  rowData.value = { label: r.label, shelves: null };
  try {
    rowData.value = await api.get('/api/tree/row', { floorId: area.value.id, row: r.row });
  } catch {
    rowData.value = null;
  }
}
const maxLv = computed(() => Math.max(0, ...(rowData.value?.shelves || []).map((s) => s.levels.length)));
function pickLevel(l) {
  text.value = l.code;
  commit(true);
  browsing.value = false;
  rowData.value = null;
}
</script>

<template>
  <div class="lp">
    <div class="row" style="gap: 6px">
      <div class="wrap grow">
        <input
          :id="id"
          v-model="text"
          class="input num"
          :class="{ bad: state === 'bad' }"
          :placeholder="props.placeholder"
          autocomplete="off"
          @input="onInput"
          @focus="onInput"
          @blur="onBlur"
          @keydown="onKey"
        />
        <ul v-if="open && sugg.length" class="dd">
          <li v-for="s in sugg" :key="s.code" @mousedown.prevent="choose(s)">
            <b class="num">{{ s.code }}<span v-if="s.name" class="nm"> · {{ s.name }}</span></b>
            <span class="muted small">{{ s.kind === 'area' ? '区' : s.kind === 'row' ? `排 · ${s.count} 种物料 ›` : s.count ? `${s.count} 种物料` : '空' }}</span>
          </li>
        </ul>
      </div>
      <button type="button" class="btn" :class="{ primary: browsing }" @click="browse">逐级选</button>
    </div>
    <span v-if="state === 'bad'" class="hint" style="color: var(--red)">没有这个库位。货架区写 A033-04-05，堆放区写 F32；没有的库位要先在“仓库布局”里建好</span>

    <div v-if="browsing" class="panel">
      <p v-if="!tree" class="muted small">加载中…</p>
      <template v-else>
        <div class="seg areas">
          <button v-for="f in tree" :key="f.id" type="button" :class="{ on: area?.id === f.id }" @click="(area = f), (rowData = null)">{{ f.name }}</button>
        </div>
        <template v-if="area && !rowData">
          <input v-model="rowKw" class="input sm-in" :placeholder="area.kind === 'spot' ? '找堆放位，如 32' : '找排号，如 109'" />
          <div class="chips">
            <button v-for="r in rows" :key="r.row" type="button" class="chip num" :class="{ none: !r.count }" @click="openRow(r)">{{ r.label }}<template v-if="r.name"> · {{ r.name }}</template></button>
          </div>
          <p v-if="!rows.length" class="muted small">没有{{ area.kind === 'spot' ? '堆放位' : '排' }}</p>
        </template>
        <template v-else-if="rowData">
          <button type="button" class="back" @click="rowData = null">‹ {{ rowData.label }} 排</button>
          <p v-if="!rowData.shelves" class="muted small">加载中…</p>
          <div v-else class="grid" :style="{ gridTemplateColumns: `auto repeat(${rowData.shelves.length}, 1fr)` }">
            <span></span>
            <span v-for="s in rowData.shelves" :key="s.id" class="gh num">{{ String(s.shelf).padStart(2, '0') }}</span>
            <template v-for="lv in maxLv" :key="lv">
              <span class="gh num">{{ maxLv - lv + 1 }} 层</span>
              <template v-for="s in rowData.shelves" :key="s.id + '-' + lv">
                <button
                  v-if="s.levels[maxLv - lv]"
                  type="button"
                  class="cell num"
                  :class="{ on: s.levels[maxLv - lv].code === model }"
                  :title="s.levels[maxLv - lv].code"
                  @click="pickLevel(s.levels[maxLv - lv])"
                >
                  {{ s.levels[maxLv - lv].count || '' }}
                </button>
                <span v-else></span>
              </template>
            </template>
          </div>
          <p class="muted small" style="margin-top: 6px">列是货架号，行是层（上面是高层）；格子里的数字是这一层现有的物料种数。</p>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.nm {
  font-weight: 400;
  color: var(--ink2);
}
.wrap {
  position: relative;
  min-width: 0;
}
.wrap .input {
  width: 100%;
}
.input.bad {
  box-shadow: 0 0 0 1.5px var(--red);
}
.dd {
  position: absolute;
  z-index: 20;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--panel);
  border-radius: 10px;
  box-shadow: var(--sh-pop);
  max-height: 280px;
  overflow: auto;
}
.dd li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 7px;
  cursor: pointer;
}
.dd li:hover {
  background: var(--fill);
}
.panel {
  margin-top: 8px;
  padding: 10px;
  border-radius: 10px;
  background: var(--fill);
}
.areas {
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.sm-in {
  height: 30px;
  margin-bottom: 8px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 200px;
  overflow: auto;
}
.chip {
  border: 0;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 12.5px;
  background: var(--panel);
  cursor: pointer;
}
.chip.none {
  color: var(--ink3);
}
.chip:hover {
  background: var(--fill2);
}
.back {
  border: 0;
  background: none;
  font-weight: 600;
  padding: 2px 0 8px;
  cursor: pointer;
}
.grid {
  display: grid;
  gap: 4px;
  align-items: center;
}
.gh {
  font-size: 11.5px;
  color: var(--ink3);
  text-align: center;
}
.cell {
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: var(--panel);
  font-size: 12px;
  cursor: pointer;
}
.cell:hover {
  background: var(--fill2);
}
.cell.on {
  background: var(--ink);
  color: #fff;
}
</style>
