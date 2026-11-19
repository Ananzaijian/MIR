<script setup>
// 仓库布局：区域分货架区（库位 A033-04-05）和堆放区（库位 F32）。
// 货架区设排号范围、每排几个货架、每个货架几层，个别排可以不一样；排按“段”摆放，每段一列，可以折成 U 型。
import { ref, computed, onMounted } from 'vue';
import { api } from '@/api';
import { toast, toastErr, confirm } from '@/ui';
import { computeShelves, normalizeLayout, defaultLayout, defaultSegments, rowLabel, boardView, normalizeSpotName } from '@shared/layout.js';
import FloorPlan from '@/components/FloorPlan.vue';

const floors = ref(null);
const cur = ref(null); // 正在编辑的副本 { id, name, layout, materials }
const snap = ref('');
const state = () => JSON.stringify({ name: cur.value?.name, layout: normalized.value, names: isSpot.value ? cleanNames() : {} });
const dirty = computed(() => !!cur.value && (cur.value.id === 0 || state() !== snap.value));
const saving = ref(false);
const plan = ref(null);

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
  cur.value.names ||= {};
  snap.value = state();
}

async function addFloor() {
  if (dirty.value && !(await confirm('放弃没保存的修改？'))) return;
  const used = new Set((floors.value || []).map((f) => f.name));
  let name = '';
  for (let i = 0; i < 26 && !name; i++) if (!used.has(String.fromCharCode(65 + i))) name = String.fromCharCode(65 + i);
  cur.value = { id: 0, name, layout: defaultLayout('rack', 10, 4, 4), materials: 0, names: {} };
}

const L = computed(() => cur.value?.layout);
const isSpot = computed(() => L.value?.kind === 'spot');
const normalized = computed(() => (cur.value ? normalizeLayout(cur.value.layout) : null));
const shelves = computed(() =>
  normalized.value
    ? computeShelves(normalized.value, cur.value.name || 'A').map((s) => ({ ...s, label: isSpot.value || s.shelf === 1 ? rowLabel(normalized.value.kind, cur.value.name || 'A', s.row) : String(s.shelf).padStart(2, '0') }))
    : [],
);
const levelCount = computed(() => shelves.value.reduce((a, s) => a + s.levels, 0));
// 看板会把竖长的区域横过来画；预览默认也这样看（竖着太窄），可以切回编辑方向。标注坐标始终按编辑方向填
const asBoard = ref(true);
const board = computed(() => (normalized.value ? boardView(shelves.value, normalized.value.obstacles) : { rotated: false }));
const preview = computed(() => (asBoard.value && board.value.rotated ? board.value : { shelves: shelves.value, obstacles: normalized.value?.obstacles || [] }));

function setKind(kind) {
  L.value.kind = kind;
  L.value.overrides = [];
  L.value.segments = defaultSegments(kind, L.value.rowFrom, L.value.rowTo);
}
// 改了排号范围：按新范围重新分段（默认 U 型），已有的个别排设置保留
function resegment() {
  const n = normalizeLayout({ ...L.value, segments: [] });
  L.value.rowFrom = n.rowFrom;
  L.value.rowTo = n.rowTo;
  L.value.segments = defaultSegments(n.kind, n.rowFrom, n.rowTo);
}
function addSegment() {
  const segs = normalized.value.segments;
  const last = segs[segs.length - 1];
  L.value.segments = segs.map((s) => ({ ...s }));
  if (last && last.to > last.from) {
    // 把最后一段劈成两半
    const mid = Math.floor((last.from + last.to) / 2);
    L.value.segments[segs.length - 1].to = mid;
    L.value.segments.push({ from: mid + 1, to: last.to, dir: last.dir === 'down' ? 'up' : 'down', start: last.start === 'left' ? 'right' : 'left', rowGap: last.rowGap, gapBefore: isSpot.value ? 1 : 2, offset: 0, shelves: last.shelves, levels: last.levels });
  }
}
// 删一段：它的排并给前一段；删的是第一段就并给后一段（不然这些排会被自动补成最右边单独一列）
function removeSegment(i) {
  const segs = normalized.value.segments.map((s) => ({ ...s }));
  const [gone] = segs.splice(i, 1);
  if (!segs.length) return;
  if (i > 0) {
    segs[i - 1].from = Math.min(segs[i - 1].from, gone.from);
    segs[i - 1].to = Math.max(segs[i - 1].to, gone.to);
  } else {
    segs[0].from = Math.min(segs[0].from, gone.from);
    segs[0].to = Math.max(segs[0].to, gone.to);
  }
  L.value.segments = segs;
}
// 改分段：以规范化后的分段（含自动补出来的）为准，改一项写回整组
function setSeg(i, key, val) {
  const segs = normalized.value.segments.map((s) => ({ ...s }));
  const old = { ...segs[i] };
  if (key === 'shelves' || key === 'levels') segs[i][key] = val === '' || val == null ? null : Number(val); // 空着 = 用区域默认
  else segs[i][key] = typeof segs[i][key] === 'number' ? Number(val) : val;
  // 改了段的头尾：相邻的段跟着让出或接上，排号保持连续
  if (key === 'to' && segs[i + 1] && segs[i + 1].from === old.to + 1) segs[i + 1].from = segs[i].to + 1;
  if (key === 'from' && segs[i - 1] && segs[i - 1].to === old.from - 1) segs[i - 1].to = segs[i].from - 1;
  L.value.segments = segs.filter((s) => s.from <= s.to);
}
function addOverride() {
  L.value.overrides = [...(L.value.overrides || []), { row: L.value.rowFrom, shelves: L.value.shelves, levels: L.value.levels }];
}

function addObstacle(type) {
  asBoard.value = false; // 标注坐标按编辑方向填，预览切回编辑方向才对得上
  L.value.obstacles.push({ type, x: 0, y: 0, w: type === 'aisle' ? 4 : 1, h: 1, label: { door: '门', pillar: '柱', aisle: '通道', entrance: '入口' }[type] });
}

// 堆放位名称（只有堆放区有）：{ 编码: 名称 }，空的不传
function cleanNames() {
  const out = {};
  for (const [k, v] of Object.entries(cur.value?.names || {})) if (String(v || '').trim()) out[k] = String(v).trim();
  return out;
}
// 列出来的：已有名称的，加上刚点“加一个”还没填的；按编号排
const namedCodes = computed(() => Object.keys(cur.value?.names || {}).sort());
const unnamedCodes = computed(() => shelves.value.map((x) => x.code).filter((c) => !(c in (cur.value?.names || {}))));
const newSpot = ref('');
function addName() {
  if (!newSpot.value) return;
  cur.value.names[newSpot.value] = '';
  newSpot.value = '';
}
const badName = (v) => !!String(v || '').trim() && normalizeSpotName(v) === null;

async function save() {
  saving.value = true;
  try {
    const body = { name: cur.value.name, layout: normalized.value, ...(isSpot.value ? { names: cleanNames() } : {}) };
    const f = cur.value.id ? await api.put(`/api/admin/floors/${cur.value.id}`, body) : await api.post('/api/admin/floors', body);
    toast(`已保存，${f.name} 区现有 ${shelves.value.length} 个${isSpot.value ? '堆放位' : '货架'}`);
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
  if (!(await confirm(`删除 ${cur.value.name} 区？`, '这个区域的货架和库位都会删除。已绑定物料的区域不能删除。', { okText: '删除', danger: true }))) return;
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
        <p class="sub">库位 A033-04-05 = 排-层-架（层 01 在最下面）· 堆放位如 F32</p>
      </div>
      <div class="actions">
        <div v-if="floors?.length" class="seg">
          <button v-for="f in floors" :key="f.id" :class="{ on: cur?.id === f.id }" @click="select(f)">{{ f.name }}</button>
        </div>
        <button class="btn" @click="addFloor">＋ 新增区域</button>
      </div>
    </div>

    <p v-if="!floors" class="empty">加载中…</p>
    <div v-else-if="!cur" class="card empty">还没有区域。点“新增区域”，或者导入带库位的物料表自动建。</div>
    <div v-else class="cols">
      <div class="left">
        <section class="card pad">
          <h2 class="sec">基本参数</h2>
          <div class="basic" :class="{ spot: isSpot }">
            <div class="field"><label>名称</label><input v-model="cur.name" class="input" placeholder="字母" maxlength="1" /></div>
            <div class="field">
              <label>类型</label>
              <div class="seg">
                <button type="button" :class="{ on: !isSpot }" @click="setKind('rack')">货架区</button>
                <button type="button" :class="{ on: isSpot }" @click="setKind('spot')">堆放区</button>
              </div>
            </div>
            <div class="field">
              <label>{{ isSpot ? '编号' : '排号' }}</label>
              <div class="range" title="改范围会重新分段">
                <input v-model.number="L.rowFrom" class="input num" type="number" min="1" max="999" @change="resegment" />
                <span class="muted">–</span>
                <input v-model.number="L.rowTo" class="input num" type="number" min="1" max="999" @change="resegment" />
              </div>
            </div>
            <template v-if="!isSpot">
              <div class="field"><label>默认架数</label><input v-model.number="L.shelves" class="input num" type="number" min="1" max="20" /></div>
              <div class="field"><label>默认层数</label><input v-model.number="L.levels" class="input num" type="number" min="1" max="12" /></div>
            </template>
          </div>
        </section>

        <section class="card pad">
          <div class="head">
            <h2 class="sec">分段摆放 <span class="muted note">每段一列，从左往右</span></h2>
            <button class="btn sm" @click="addSegment">＋ 拆出一段</button>
          </div>
          <div class="scroll">
            <table class="grid-t">
              <thead>
                <tr>
                  <th>排号</th>
                  <th v-if="!isSpot" title="空着用默认架数">架数</th>
                  <th v-if="!isSpot" title="空着用默认层数">层数</th>
                  <th title="排号从上往下增大，还是从下往上">方向</th>
                  <th v-if="!isSpot" title="01 号架在左边还是右边">01 号架</th>
                  <th v-if="!isSpot" title="两排一组：两排背靠背，组之间留通道">排间通道</th>
                  <th title="和左边一列之间空几格">左空</th>
                  <th title="整列往下挪几格">下移</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(s, i) in normalized.segments" :key="i">
                  <td>
                    <div class="range">
                      <input :value="s.from" class="input num" type="number" @change="setSeg(i, 'from', $event.target.value)" />
                      <span class="muted">–</span>
                      <input :value="s.to" class="input num" type="number" @change="setSeg(i, 'to', $event.target.value)" />
                    </div>
                  </td>
                  <td v-if="!isSpot"><input :value="s.shelves ?? ''" :placeholder="String(L.shelves)" class="input num xs" type="number" min="1" max="20" @change="setSeg(i, 'shelves', $event.target.value)" /></td>
                  <td v-if="!isSpot"><input :value="s.levels ?? ''" :placeholder="String(L.levels)" class="input num xs" type="number" min="1" max="12" @change="setSeg(i, 'levels', $event.target.value)" /></td>
                  <td>
                    <div class="seg sm">
                      <button type="button" :class="{ on: s.dir === 'down' }" @click="setSeg(i, 'dir', 'down')">↓ 往下</button>
                      <button type="button" :class="{ on: s.dir === 'up' }" @click="setSeg(i, 'dir', 'up')">↑ 往上</button>
                    </div>
                  </td>
                  <td v-if="!isSpot">
                    <div class="seg sm">
                      <button type="button" :class="{ on: s.start === 'left' }" @click="setSeg(i, 'start', 'left')">靠左</button>
                      <button type="button" :class="{ on: s.start === 'right' }" @click="setSeg(i, 'start', 'right')">靠右</button>
                    </div>
                  </td>
                  <td v-if="!isSpot">
                    <select :value="s.rowGap" class="select" @change="setSeg(i, 'rowGap', $event.target.value)">
                      <option value="pair">两排一组</option>
                      <option value="each">每排都留</option>
                      <option value="none">不留</option>
                    </select>
                  </td>
                  <td><input :value="s.gapBefore" class="input num xs" type="number" min="0" max="20" @change="setSeg(i, 'gapBefore', $event.target.value)" /></td>
                  <td><input :value="s.offset" class="input num xs" type="number" min="0" max="200" @change="setSeg(i, 'offset', $event.target.value)" /></td>
                  <td><button v-if="normalized.segments.length > 1" class="x" aria-label="删除这段" @click="removeSegment(i)">×</button></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="isSpot" class="card pad">
          <div class="head">
            <h2 class="sec">堆放位名称 <span class="muted note">个别堆放位需要名字时加；中文，可以夹数字</span></h2>
            <div class="row" style="gap: 6px">
              <select v-model="newSpot" class="select fin">
                <option value="">选堆放位</option>
                <option v-for="c in unnamedCodes" :key="c" :value="c">{{ c }}</option>
              </select>
              <button class="btn sm" :disabled="!newSpot" @click="addName">＋ 加一个</button>
            </div>
          </div>
          <p v-if="!namedCodes.length" class="muted small">没有</p>
          <table v-else class="grid-t">
            <thead><tr><th>堆放位</th><th>名称</th><th></th></tr></thead>
            <tbody>
              <tr v-for="code in namedCodes" :key="code">
                <td class="num nm-code">{{ code }}</td>
                <td><input v-model="cur.names[code]" class="input nm-in" :class="{ bad: badName(cur.names[code]) || !String(cur.names[code] || '').trim() }" maxlength="20" placeholder="填名称，空着保存会去掉" /></td>
                <td><button class="x" aria-label="删除" @click="delete cur.names[code]">×</button></td>
              </tr>
            </tbody>
          </table>
        </section>

        <section v-if="!isSpot" class="card pad">
          <div class="head">
            <h2 class="sec">个别排不一样 <span class="muted note">零星几排和所在段不同时用</span></h2>
            <button class="btn sm" @click="addOverride">＋ 加一排</button>
          </div>
          <p v-if="!L.overrides?.length" class="muted small">没有</p>
          <table v-else class="grid-t">
            <thead><tr><th>排号</th><th>架数</th><th>层数</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(o, i) in L.overrides" :key="i">
                <td><input v-model.number="o.row" class="input num" type="number" :min="L.rowFrom" :max="L.rowTo" /></td>
                <td><input v-model.number="o.shelves" class="input num xs" type="number" min="1" max="20" /></td>
                <td><input v-model.number="o.levels" class="input num xs" type="number" min="1" max="12" /></td>
                <td><button class="x" aria-label="删除" @click="L.overrides.splice(i, 1)">×</button></td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="card pad">
          <div class="head">
            <h2 class="sec">门、柱子和通道</h2>
            <div class="row" style="gap: 6px">
              <button class="btn sm" @click="addObstacle('door')">＋ 门</button>
              <button class="btn sm" @click="addObstacle('pillar')">＋ 柱子</button>
              <button class="btn sm" @click="addObstacle('aisle')">＋ 通道</button>
              <button class="btn sm" title="看板上的巡检员小人从这里进出；不设就用门" @click="addObstacle('entrance')">＋ 入口</button>
            </div>
          </div>
          <p v-if="!L.obstacles.length" class="muted small">没有。坐标按网格算，左上角是 (0, 0)</p>
          <p v-else-if="board.rotated" class="muted small" style="margin-bottom: 6px">坐标按右边“编辑方向”的图填（看板上会横过来画）</p>
          <table v-else class="grid-t" @focusin="asBoard = false">
            <thead><tr><th>类型</th><th>X</th><th>Y</th><th>宽</th><th>高</th><th>文字</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(o, i) in L.obstacles" :key="i">
                <td>
                  <select v-model="o.type" class="select"><option value="door">门</option><option value="pillar">柱子</option><option value="aisle">通道</option><option value="entrance">入口</option></select>
                </td>
                <td><input v-model.number="o.x" class="input num xs" type="number" min="-2" /></td>
                <td><input v-model.number="o.y" class="input num xs" type="number" min="-2" /></td>
                <td><input v-model.number="o.w" class="input num xs" type="number" min="1" /></td>
                <td><input v-model.number="o.h" class="input num xs" type="number" min="1" /></td>
                <td><input v-model="o.label" class="input" maxlength="12" style="width: 80px" /></td>
                <td><button class="x" aria-label="删除" @click="L.obstacles.splice(i, 1)">×</button></td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <div class="right">
        <section class="card pad preview">
          <div class="head">
            <h2 class="sec">
              预览 <span class="muted note">{{ isSpot ? `${shelves.length} 个堆放位` : `${normalized.rowTo - normalized.rowFrom + 1} 排 · ${shelves.length} 个架 · ${levelCount} 个库位` }}</span>
            </h2>
            <div class="row" style="gap: 6px">
              <div v-if="board.rotated" class="seg sm" title="看板上竖长的区域会横过来画（入口那头在左）；标注坐标按编辑方向填">
                <button type="button" :class="{ on: !asBoard }" @click="asBoard = false">编辑方向</button>
                <button type="button" :class="{ on: asBoard }" @click="asBoard = true">看板上</button>
              </div>
              <button class="btn sm ghost" title="放大" @click="plan?.zoomBy(1.4)">＋</button>
              <button class="btn sm ghost" title="缩小" @click="plan?.zoomBy(1 / 1.4)">－</button>
            </div>
          </div>
          <div class="plan-box"><FloorPlan ref="plan" :shelves="preview.shelves" :obstacles="preview.obstacles" zoomable /></div>
          <p class="muted small foot">深色边是取货面 · 滚轮缩放，放大后拖动{{ cur.materials ? ` · 现有 ${cur.materials} 种物料，有物料的库位不能删` : '' }}</p>
          <div class="row" style="margin-top: 12px">
            <button class="btn danger" @click="removeFloor">{{ cur.id ? '删除区域' : '取消新增' }}</button>
            <span class="grow"></span>
            <span v-if="dirty" class="tag amber">未保存</span>
            <button class="btn primary" :disabled="saving || !dirty" @click="save">保存并生成货架</button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fin {
  height: 30px;
  width: 120px;
}
.nm-code {
  width: 64px;
  font-weight: 600;
}
.grid-t .input.nm-in {
  width: 220px;
}
.input.bad {
  box-shadow: 0 0 0 1.5px var(--red);
}
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(360px, 1fr);
  gap: 14px;
  align-items: start;
}
.left {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.right {
  position: sticky;
  top: 16px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.sec {
  font-size: 14px;
  margin: 0 0 12px;
}
.head .sec {
  margin: 0;
}
.note {
  font-weight: 400;
  font-size: 12.5px;
  margin-left: 6px;
}
.basic {
  display: grid;
  grid-template-columns: 72px max-content minmax(150px, 1.4fr) 1fr 1fr;
  gap: 10px;
  align-items: end;
}
.basic.spot {
  grid-template-columns: 72px max-content 220px;
  justify-content: start;
}
.basic .field {
  margin: 0;
}
.basic .seg {
  justify-self: start;
  width: max-content;
}
.range {
  display: flex;
  align-items: center;
  gap: 4px;
}
.range .input {
  width: 100%;
  min-width: 0;
}
td .range .input {
  width: 68px;
}
.scroll {
  overflow-x: auto;
}
.grid-t {
  border-collapse: collapse;
  white-space: nowrap;
}
.grid-t th {
  text-align: left;
  font-weight: 500;
  font-size: 12px;
  color: var(--ink3);
  padding: 0 8px 6px 0;
}
.grid-t td {
  padding: 4px 8px 4px 0;
  border-top: 1px solid var(--line);
}
.grid-t .input {
  height: 32px;
  width: 64px;
}
.grid-t .input.xs {
  width: 54px;
}
.grid-t .select {
  height: 32px;
}
.seg.sm button {
  height: 26px;
  padding: 0 10px;
  font-size: 12.5px;
}
.plan-box {
  height: calc(100vh - 250px);
  min-height: 360px;
  background: var(--bg);
  border-radius: 12px;
  padding: 8px;
}
.foot {
  margin-top: 8px;
}
@media (max-width: 1100px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .right {
    position: static;
  }
  .plan-box {
    height: 60vh;
  }
}
</style>
