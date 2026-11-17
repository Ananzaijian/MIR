<script setup>
// 仓库布局配置：几排 × 每排几个货架 × 每个货架几层，每排可设偏移和朝向，可留通道、标注门和柱子。
import { ref, computed, onMounted } from 'vue';
import { api } from '@/api';
import { toast, toastErr, confirm } from '@/ui';
import { computeShelves, normalizeLayout, rowLetter, defaultLayout } from '@shared/layout.js';
import FloorPlan from '@/components/FloorPlan.vue';

const floors = ref(null);
const cur = ref(null); // 正在编辑的副本 { id, name, layout, materials }
const snap = ref('');
const state = () => JSON.stringify({ name: cur.value?.name, layout: normalized.value });
const dirty = computed(() => !!cur.value && (cur.value.id === 0 || state() !== snap.value));
const saving = ref(false);

async function load(selectId) {
  try {
    floors.value = await api.get('/api/admin/floors');
    const f = floors.value.find((x) => x.id === selectId) || floors.value[0];
    if (f) select(f, true);
    else cur.value = null;
  } catch (e) {
    toastErr(e);
  }
}
onMounted(() => load());

async function select(f, force = false) {
  if (!force && dirty.value && !(await confirm('放弃没保存的修改？'))) return;
  cur.value = JSON.parse(JSON.stringify(f));
  cur.value.colGapsText = f.layout.colGaps.join(', ');
  snap.value = state();
}

async function addFloor() {
  if (dirty.value && !(await confirm('放弃没保存的修改？'))) return;
  // 建议一个没用过的名称：已有区域用字母命名时接着排字母（A、B、C…），否则接着排楼层（1F、2F…）
  const names = (floors.value || []).map((f) => f.name);
  const used = new Set(names);
  let name = '';
  if (names.length && names.every((s) => /^[A-Z]$/.test(s))) {
    for (let i = 0; i < 26 && !name; i++) if (!used.has(rowLetter(i))) name = rowLetter(i);
  }
  if (!name) {
    let n = 1;
    while (used.has(`${n}F`)) n++;
    name = `${n}F`;
  }
  cur.value = { id: 0, name, layout: defaultLayout(4, 8, 4), materials: 0, colGapsText: '' };
}

// 改排数时补齐每排的配置
function syncRows() {
  const l = cur.value.layout;
  l.colGaps = cur.value.colGapsText.split(/[,，\s]+/).map(Number).filter((n) => n > 0);
  const n = normalizeLayout(l);
  l.rows = n.rows;
}
function applyPerRow() {
  for (const r of cur.value.layout.rows) r.count = cur.value.layout.perRow;
}

const normalized = computed(() => {
  if (!cur.value) return null;
  const l = { ...cur.value.layout, colGaps: cur.value.colGapsText.split(/[,，\s]+/).map(Number).filter((n) => n > 0) };
  return normalizeLayout(l);
});
const shelves = computed(() => (normalized.value ? computeShelves(normalized.value) : []));

function addObstacle(type) {
  cur.value.layout.obstacles.push({ type, x: 0, y: 0, w: type === 'aisle' ? 4 : 1, h: 1, label: { door: '门', pillar: '柱', aisle: '通道', entrance: '入口' }[type] });
}

async function save() {
  saving.value = true;
  try {
    const body = { name: cur.value.name, layout: normalized.value };
    const f = cur.value.id ? await api.put(`/api/admin/floors/${cur.value.id}`, body) : await api.post('/api/admin/floors', body);
    toast(`已保存，${f.name} 现有 ${shelves.value.length} 个货架`);
    await load(f.id);
  } catch (e) {
    toastErr(e);
  } finally {
    saving.value = false;
  }
}

async function removeFloor() {
  if (!cur.value.id) {
    cur.value = null;
    return load();
  }
  if (!(await confirm(`删除 ${cur.value.name}？`, '这个区域的货架和库位都会删除。已绑定物料的区域不能删除。', { okText: '删除', danger: true }))) return;
  try {
    await api.del(`/api/admin/floors/${cur.value.id}`);
    toast('已删除');
    cur.value = null;
    load();
  } catch (e) {
    toastErr(e);
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>仓库布局</h1>
        <p class="sub">区域 → 货架（按排编号）→ 货架层 · 区域可以叫 A、B 或 1F、2F，库位编码形如 A-B03-2、2F-A03-2</p>
      </div>
      <div class="actions">
        <div v-if="floors?.length" class="seg">
          <button v-for="f in floors" :key="f.id" :class="{ on: cur?.id === f.id }" @click="select(f)">{{ f.name }}</button>
        </div>
        <button class="btn" @click="addFloor">＋ 新增区域</button>
      </div>
    </div>

    <p v-if="!floors" class="empty">加载中…</p>
    <div v-else-if="!cur" class="card empty">还没有区域。点右上角“新增区域”开始配置。</div>
    <div v-else class="cols">
      <div class="left">
        <div class="card pad">
          <h2 class="sec">基本参数</h2>
          <div class="grid4">
            <div class="field"><label>区域名称</label><input v-model="cur.name" class="input" placeholder="A 或 1F" maxlength="4" /></div>
            <div class="field"><label>几排</label><input v-model.number="cur.layout.rowCount" class="input num" type="number" min="1" max="26" @change="syncRows" /></div>
            <div class="field">
              <label>每排几个货架</label>
              <input v-model.number="cur.layout.perRow" class="input num" type="number" min="1" max="60" @change="applyPerRow" />
            </div>
            <div class="field"><label>每个货架几层</label><input v-model.number="cur.layout.levels" class="input num" type="number" min="1" max="12" /></div>
          </div>
          <div class="field" style="margin-bottom: 0">
            <label>纵向通道</label>
            <input v-model="cur.colGapsText" class="input" placeholder="如 4 表示在每排第 4 个货架后留一格通道；多个用逗号分隔" />
          </div>
        </div>

        <div class="card pad">
          <h2 class="sec">每一排</h2>
          <table class="table tight">
            <thead><tr><th>排</th><th>货架数</th><th>偏移（格）</th><th>前面留通道（格）</th><th>取货面朝向</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in cur.layout.rows" :key="i">
                <td><b>{{ rowLetter(i) }}</b></td>
                <td><input v-model.number="r.count" class="input num" type="number" min="1" max="60" /></td>
                <td><input v-model.number="r.offset" class="input num" type="number" min="0" max="60" /></td>
                <td><input v-model.number="r.gapBefore" class="input num" type="number" min="0" max="10" /></td>
                <td>
                  <div class="seg">
                    <button type="button" :class="{ on: r.facing === 'N' }" @click="r.facing = 'N'">朝上</button>
                    <button type="button" :class="{ on: r.facing === 'S' }" @click="r.facing = 'S'">朝下</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="card pad">
          <div class="row" style="margin-bottom: 8px">
            <h2 class="sec grow" style="margin: 0">门、柱子和通道标注</h2>
            <button class="btn sm" @click="addObstacle('door')">＋ 门</button>
            <button class="btn sm" @click="addObstacle('pillar')">＋ 柱子</button>
            <button class="btn sm" @click="addObstacle('aisle')">＋ 通道</button>
            <button class="btn sm" title="看板上的巡检员小人从这里进出这个区域；不设置时用门，没有门就用左下角" @click="addObstacle('entrance')">＋ 入口</button>
          </div>
          <p v-if="!cur.layout.obstacles.length" class="muted small">没有标注。坐标按网格算，左上角是 (0, 0)。</p>
          <table v-else class="table tight">
            <thead><tr><th>类型</th><th>X</th><th>Y</th><th>宽</th><th>高</th><th>文字</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(o, i) in cur.layout.obstacles" :key="i">
                <td>
                  <select v-model="o.type" class="select"><option value="door">门</option><option value="pillar">柱子</option><option value="aisle">通道</option><option value="entrance">入口</option></select>
                </td>
                <td><input v-model.number="o.x" class="input num" type="number" min="-2" /></td>
                <td><input v-model.number="o.y" class="input num" type="number" min="-2" /></td>
                <td><input v-model.number="o.w" class="input num" type="number" min="1" /></td>
                <td><input v-model.number="o.h" class="input num" type="number" min="1" /></td>
                <td><input v-model="o.label" class="input" maxlength="12" style="width: 80px" /></td>
                <td><button class="x" aria-label="删除" @click="cur.layout.obstacles.splice(i, 1)">×</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="right">
        <div class="card pad preview">
          <div class="row" style="margin-bottom: 10px">
            <h2 class="sec grow" style="margin: 0">预览 <span class="muted" style="font-weight: 400">{{ cur.name }} · {{ shelves.length }} 个货架 · {{ shelves.length * normalized.levels }} 个库位</span></h2>
          </div>
          <div class="plan-box"><FloorPlan :shelves="shelves" :obstacles="normalized.obstacles" /></div>
          <p class="muted small" style="margin-top: 10px">货架上的深色边是取货面。{{ cur.materials ? `这个区域现有 ${cur.materials} 种物料；已绑定物料的库位不能删除。` : '' }}</p>
          <div class="row" style="margin-top: 14px">
            <button class="btn danger" @click="removeFloor">{{ cur.id ? '删除区域' : '取消新增' }}</button>
            <span class="grow"></span>
            <span v-if="dirty" class="tag amber">有未保存的修改</span>
            <button class="btn primary" :disabled="saving || !dirty" @click="save">保存并生成货架</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cols {
  display: grid;
  grid-template-columns: minmax(420px, 1fr) minmax(380px, 1fr);
  gap: 14px;
  align-items: start;
}
.left {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.right {
  position: sticky;
  top: 16px;
}
.sec {
  font-size: 14px;
  margin-bottom: 12px;
}
.grid4 {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.tight td {
  padding: 6px 8px 6px 0;
}
.tight th {
  padding: 6px 8px 6px 0;
}
.tight .input {
  width: 76px;
}
.plan-box {
  height: min(52vh, 460px);
  background: var(--bg);
  border-radius: 12px;
  padding: 8px;
}
@media (max-width: 1100px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .right {
    position: static;
  }
}
</style>
