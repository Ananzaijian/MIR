<script setup>
// 选物料：搜索，或按 楼层 → 货架 → 层 逐级进入
import { ref, watch, onMounted, computed } from 'vue';
import { NavBar, Search, Tabs, Tab } from 'vant';
import { api, fmtClock } from '@/api';

const props = defineProps({ taken: { type: Array, default: () => [] } }); // 草稿里已有的物料 id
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
      if (lv) openLevel(lv);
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
async function openLevel(l) {
  level.value = l;
  levelItems.value = null;
  remember();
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

      <template v-if="floor && !shelf">
        <p v-if="!floor.shelves.length" class="empty">这一层还没有货架</p>
        <div v-for="[letter, list] in rows" :key="letter" class="shelf-row">
          <p class="m-section">{{ letter }} 排</p>
          <div class="shelves">
            <button v-for="s in list" :key="s.id" class="shelf" :class="{ none: !s.count }" @click="pickShelf(s)">
              <b>{{ s.code }}</b>
              <span class="num">{{ s.count }} 种</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="shelf && !level">
        <button class="crumb" @click="up">‹ {{ floor.name }} · {{ shelf.code }}</button>
        <button v-for="l in [...shelf.levels].reverse()" :key="l.id" class="m-card tap lv" @click="openLevel(l)">
          <span class="lv-n num">{{ l.level }}</span>
          <div class="grow">
            <p class="lv-t">第 {{ l.level }} 层</p>
            <p class="muted small">{{ l.code }}</p>
          </div>
          <span class="muted small">{{ l.count ? `${l.count} 种物料` : '空' }} ›</span>
        </button>
      </template>

      <template v-else-if="level">
        <button class="crumb" @click="up">‹ {{ level.code }}</button>
        <p v-if="!levelItems" class="empty">加载中…</p>
        <p v-else-if="!levelItems.length" class="empty">这一层没有物料</p>
        <button v-for="m in levelItems || []" :key="m.id" class="m-card tap mat" :disabled="isTaken(m)" @click="emit('pick', m)">
          <div class="grow">
            <p class="mat-n">{{ m.name }}</p>
            <p class="ink2 small ellipsis">{{ [m.spec, m.code].filter(Boolean).join(' · ') }}</p>
          </div>
          <span v-if="isTaken(m)" class="tag">本次已登记</span>
          <span v-else-if="m.todayAt" class="tag green">今天 {{ fmtClock(m.todayAt) }} 已巡检</span>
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
          <div class="grow">
            <p class="mat-n">{{ m.name }}</p>
            <p class="ink2 small ellipsis">{{ [m.spec, m.code].filter(Boolean).join(' · ') }}</p>
          </div>
          <span v-if="isTaken(m)" class="tag">本次已登记</span>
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
.shelves {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.shelf {
  border: 0;
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 0 0 1px var(--line);
  padding: 10px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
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
  opacity: 0.55;
}
.lv-n {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--fill);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 16px;
}
.lv-t,
.mat-n {
  font-weight: 600;
  font-size: 15px;
}
</style>
