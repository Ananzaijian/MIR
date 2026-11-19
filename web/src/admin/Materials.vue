<script setup>
import { ref, reactive, onMounted, watch, computed, nextTick } from 'vue';
import { api, locText } from '@/api';
import { rowShape, rowLabel } from '@shared/layout.js';
import { toast, toastErr, confirm } from '@/ui';
import Pager from '@/components/Pager.vue';
import CategorySelect from '@/components/CategorySelect.vue';
import LocationPicker from '@/components/LocationPicker.vue';
import PlaceMaterial from '@/components/PlaceMaterial.vue';

// 筛选：库位逐级（区域 → 排 → 层 → 架；区域选“未分配”看没库位的），类别两级（先大类，再带出它的小类）
const f = reactive({ q: '', area: '', row: '', level: '', shelf: '', big: '', small: '' });
const cats = ref([]);
const floors = ref([]);
const query = () => ({
  q: f.q.trim(),
  unplaced: f.area === 'none' ? 1 : '',
  area: f.area === 'none' ? '' : f.area,
  row: f.row,
  level: f.level,
  shelf: f.shelf,
  categoryId: f.small || f.big,
});
const filtered = computed(() => !!(f.q || f.area || f.big));
const areaObj = computed(() => floors.value.find((a) => a.name === f.area) || null);
const isSpotArea = computed(() => areaObj.value?.layout.kind === 'spot');
const rowOpts = computed(() => {
  const l = areaObj.value?.layout;
  if (!l) return [];
  return Array.from({ length: l.rowTo - l.rowFrom + 1 }, (_, i) => l.rowFrom + i).map((r) => ({ value: r, label: rowLabel(l.kind, f.area, r) }));
});
const shape = computed(() => (areaObj.value && f.row ? rowShape(areaObj.value.layout, Number(f.row)) : null));
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const bigObj = computed(() => cats.value.find((b) => b.id === Number(f.big)) || null);
// 上一级变了，下一级清空
watch(() => f.area, () => Object.assign(f, { row: '', level: '', shelf: '' }));
watch(() => f.row, () => Object.assign(f, { level: '', shelf: '' }));
watch(() => f.big, () => (f.small = ''));
function clearFilters() {
  Object.assign(f, { q: '', area: '', row: '', level: '', shelf: '', big: '', small: '' });
  catQ.value = '';
}
// 类别也可以直接打字：大类、小类都能搜，选中后填进后面的两个下拉框
const catQ = ref('');
const catOpen = ref(false);
const catActive = ref(0);
const catMatches = computed(() => {
  const k = catQ.value.trim().toLowerCase();
  if (!k) return [];
  const out = [];
  for (const b of cats.value) {
    if (b.name.toLowerCase().includes(k)) out.push({ key: `b${b.id}`, big: b.id, small: '', big_: b.name, small_: '', count: b.count });
    for (const c of b.children) {
      if (c.name.toLowerCase().includes(k)) out.push({ key: `s${c.id}`, big: b.id, small: c.id, big_: b.name, small_: c.name, count: c.count });
    }
  }
  // 大类排前面，再是小类
  return out.sort((x, y) => !!x.small_ - !!y.small_).slice(0, 30);
});
watch(catQ, () => {
  catActive.value = 0;
  catOpen.value = true;
});
async function pickCat(o) {
  if (!o) return;
  f.big = o.big;
  await nextTick(); // 等“大类变了清空小类”跑完再填小类
  f.small = o.small;
  catQ.value = '';
  catOpen.value = false;
}
function catKey(e) {
  const n = catMatches.value.length;
  if (e.key === 'ArrowDown' && n) catActive.value = (catActive.value + 1) % n;
  else if (e.key === 'ArrowUp' && n) catActive.value = (catActive.value - 1 + n) % n;
  else if (e.key === 'Enter') pickCat(catMatches.value[catActive.value]);
  else if (e.key === 'Escape') catOpen.value = false;
  else return;
  e.preventDefault();
}
const page = ref(1);
const size = 50;
const data = ref(null);
const form = ref(null);
const saving = ref(false);
const importResult = ref(null);
const fileInput = ref(null);

async function load() {
  try {
    data.value = await api.get('/api/admin/materials', { ...query(), page: page.value, size });
  } catch (e) {
    toastErr(e);
  }
}
onMounted(() => {
  load();
  api.get('/api/admin/categories').then((t) => (cats.value = t), toastErr);
  api.get('/api/admin/floors').then((t) => (floors.value = t), toastErr);
});
let timer;
watch(f, () => {
  sel.value = new Set(); // 换了搜索条件：清掉之前的勾选，免得批量操作带上看不见的物料
  clearTimeout(timer);
  timer = setTimeout(() => {
    page.value = 1;
    load();
  }, 250);
});
watch(page, load);

// ---- 批量设库位：勾选几种物料，一次放到同一个货架层（或清空） ----
const sel = ref(new Set());
const batchLoc = ref('');
const batchPick = ref(null);
const formPick = ref(null);
const allOnPage = computed(() => !!data.value?.rows.length && data.value.rows.every((m) => sel.value.has(m.id)));
function toggleSel(id) {
  const s = new Set(sel.value);
  s.has(id) ? s.delete(id) : s.add(id);
  sel.value = s;
}
function toggleAll() {
  const s = new Set(sel.value);
  for (const m of data.value.rows) allOnPage.value ? s.delete(m.id) : s.add(m.id);
  sel.value = s;
}
async function applyBatch(clear = false) {
  let loc = '';
  if (!clear) {
    try {
      loc = (await batchPick.value?.flush()) ?? batchLoc.value;
    } catch (e) {
      return toastErr(e);
    }
    if (!loc) return toastErr(new Error('先选一个库位'));
  }
  if (clear && !(await confirm(`清空这 ${sel.value.size} 种物料的库位？`))) return;
  try {
    await api.post('/api/admin/materials/locate', { ids: [...sel.value], location: loc });
    toast(clear ? `已清空 ${sel.value.size} 种物料的库位` : `已把 ${sel.value.size} 种物料放到 ${loc}`);
    sel.value = new Set();
    load();
  } catch (e) {
    toastErr(e);
  }
}

// ---- 按库位放物料：选一个货架层，看上面有什么，往上放 ----
const BYLOC_SIZE = 20;
const byLoc = ref(null); // { code, list, total, page, adding }
async function openByLoc(code = '') {
  byLoc.value = { code, list: null, total: 0, page: 1, adding: false };
  if (code) loadByLoc();
}
async function loadByLoc() {
  const b = byLoc.value;
  if (!b?.code) return;
  b.list = null;
  try {
    const r = await api.get('/api/admin/materials', { location: b.code, page: b.page, size: BYLOC_SIZE });
    // 拿下最后一页的最后一种后，这一页空了：退回最后一页
    if (!r.rows.length && b.page > 1) {
      b.page = Math.ceil(r.total / BYLOC_SIZE) || 1;
      return loadByLoc();
    }
    b.list = r.rows;
    b.total = r.total;
  } catch (e) {
    toastErr(e);
  }
}
function byLocPage(p) {
  byLoc.value.page = p;
  loadByLoc();
  document.querySelector('.byloc .drawer-body')?.scrollTo({ top: 0 });
}
async function takeOff(m) {
  try {
    await api.post('/api/admin/materials/locate', { ids: [m.id], location: '' });
    toast(`${m.name} 已从 ${byLoc.value.code} 拿下（未分配）`);
    loadByLoc();
    load();
  } catch (e) {
    toastErr(e);
  }
}
function placed(msg) {
  toast(msg);
  byLoc.value.adding = false;
  loadByLoc();
  load();
}

function edit(m) {
  form.value = m ? { ...m, location: m.location || '', categoryId: m.categoryId || '' } : { id: 0, code: '', name: '', spec: '', unit: '', categoryId: '', location: '', remark: '' };
}
async function save() {
  saving.value = true;
  try {
    await formPick.value?.flush(); // 刚打完库位就点保存时，先把输入框里的值校验写回
    const b = form.value;
    if (b.id) await api.put(`/api/admin/materials/${b.id}`, b);
    else await api.post('/api/admin/materials', b);
    toast('已保存');
    form.value = null;
    load();
  } catch (e) {
    toastErr(e);
  } finally {
    saving.value = false;
  }
}
async function remove(m) {
  if (!(await confirm('删除这种物料？', `${m.code} ${m.name}\n历史巡检记录会保留。`, { okText: '删除', danger: true }))) return;
  try {
    await api.del(`/api/admin/materials/${m.id}`);
    toast('已删除');
    load();
  } catch (e) {
    toastErr(e);
  }
}

// 导入两步：先上传预览（校验、列出将新建的类别和货架），确认后再上传一次真正导入
const importFile = ref(null);
const importing = ref(false);
// 重复编码：每组选保留哪一行，或者都不导入（-1）；默认是系统建议的行（标准库位优先）
const choices = ref({});
const dupesOpen = ref(false);
const recalculating = ref(false);
const skipCount = computed(() => Object.values(choices.value).filter((v) => v === -1).length);
const changedCount = computed(() => (importResult.value?.dupes || []).filter((d) => choices.value[d.code] !== d.suggested).length);
// 选择放在表单字段里传（不放网址，几千组也不会太长）
const sendImport = (confirm) =>
  api.upload(`/api/admin/materials/import${confirm ? '?confirm=1' : ''}`, importFile.value, undefined, { choices: JSON.stringify(choices.value) });

async function onImport(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  importing.value = true;
  try {
    importFile.value = file;
    choices.value = {};
    const r = await sendImport(false);
    choices.value = Object.fromEntries((r.dupes || []).map((d) => [d.code, d.choice]));
    importResult.value = r;
  } catch (err) {
    importFile.value = null;
    toastErr(err);
  } finally {
    importing.value = false;
  }
}
// 改了重复编码的选择：停一会儿后按新选择重新预览，上面的数字跟着变
let recalcTimer;
let recalcSeq = 0;
function onChoice() {
  clearTimeout(recalcTimer);
  recalcTimer = setTimeout(async () => {
    const my = ++recalcSeq;
    recalculating.value = true;
    try {
      const r = await sendImport(false);
      if (my === recalcSeq && importResult.value) importResult.value = r;
    } catch (err) {
      toastErr(err);
    } finally {
      if (my === recalcSeq) recalculating.value = false;
    }
  }, 500);
}
async function confirmImport() {
  clearTimeout(recalcTimer);
  recalcSeq++;
  importing.value = true;
  try {
    const r = await sendImport(true);
    importResult.value = r.done ? null : r;
    if (r.done) {
      toast(`导入完成：新增 ${r.created}，更新 ${r.updated}${r.skipped ? `，${r.skipped} 种重复编码没导入` : ''}`);
      importFile.value = null;
      load();
      api.get('/api/admin/categories').then((t) => (cats.value = t), () => {});
    }
  } catch (err) {
    toastErr(err);
  } finally {
    importing.value = false;
  }
}
const dl = (url, name) => api.download(url, query(), name).catch(toastErr);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>物料</h1>
        <p class="sub">一种物料只对应一个库位 · 一个货架层可以放多种物料</p>
      </div>
      <div class="actions">
        <button class="btn" @click="dl('/api/admin/materials/template', '物料导入模板.xlsx')">下载模板</button>
        <button class="btn" :disabled="importing" @click="fileInput.click()">Excel 导入</button>
        <button class="btn" @click="dl('/api/admin/materials/export', '物料清单.xlsx')">导出</button>
        <button class="btn" @click="openByLoc()">按库位放物料</button>
        <button class="btn primary" @click="edit(null)">＋ 新增物料</button>
        <input ref="fileInput" type="file" accept=".xlsx" hidden @change="onImport" />
      </div>
    </div>

    <div v-if="importing && !importResult" class="card pad" style="margin-bottom: 12px">正在读取表格，一两万行要几秒钟…</div>
    <div v-if="importResult && !importResult.ok" class="card pad errs">
      <div class="row">
        <b class="grow">导入没有执行：{{ importResult.errors.length }} 处有问题，改好后重新上传整个文件</b>
        <button class="x" aria-label="关闭" @click="importResult = null">×</button>
      </div>
      <ul>
        <li v-for="(e, i) in importResult.errors.slice(0, 50)" :key="i"><span v-if="e.row" class="num">第 {{ e.row }} 行</span>{{ e.code ? `（${e.code}）` : '' }}：{{ e.message }}</li>
      </ul>
      <p v-if="importResult.errors.length > 50" class="muted small">还有 {{ importResult.errors.length - 50 }} 处未显示</p>
    </div>
    <div v-else-if="importResult" class="card pad preview">
      <div class="row">
        <b class="grow">导入预览：{{ importFile?.name }}<span v-if="recalculating" class="muted small" style="font-weight: 400"> · 按新的选择重新计算中…</span></b>
        <button class="x" aria-label="关闭" @click="importResult = null">×</button>
      </div>
      <ul class="sum">
        <li>共 <b class="num">{{ importResult.total }}</b> 行，<b class="num">{{ importResult.materials }}</b> 种物料：新增 <b class="num">{{ importResult.created }}</b>，更新 <b class="num">{{ importResult.updated }}</b></li>
        <li>
          有标准库位的 <b class="num">{{ importResult.placed }}</b> 种，放到对应库位
          <template v-if="importResult.newShelves">；要新建 <b class="num">{{ importResult.newShelves }}</b> 个货架或堆放位，请核对每个区域的变化：</template>
          <div v-if="importResult.areaChanges?.length" class="cats">
            <span v-for="c in importResult.areaChanges" :key="c.area" class="tag" :class="{ amber: c.newShelves >= 20 }">
              {{ c.area }} 区{{ c.kind === 'spot' ? '（堆放区）' : '' }}：{{ c.before ? `${c.before} → ${c.after}` : `新建 ${c.after}` }}，新建 <span class="num">{{ c.newShelves }}</span> 个{{ c.kind === 'spot' ? '堆放位' : '货架' }}
            </span>
          </div>
        </li>
        <li v-if="importResult.freeText">货位认不出的 <b class="num">{{ importResult.freeText }}</b> 种（不是 A033-04-05、F32、F38卸货平台 这种写法）：原文写进备注，库位不变，以后人工维护</li>
        <li v-if="importResult.bareRejected?.length">
          不带括号、编号超出现有范围的 <b class="num">{{ importResult.bareRejected.reduce((a, b) => a + b.count, 0) }}</b> 种没认（分不清数字归谁，不拿它扩区域），原文进备注。要新建堆放位请在表里写成 <span class="num">C99（国内收料区）</span> 这样：
          <div class="cats">
            <span v-for="b in importResult.bareRejected" :key="b.text" class="tag amber">{{ b.text }} <span class="muted num">{{ b.count }}</span></span>
          </div>
        </li>
        <li v-if="importResult.deletedSkipped?.length">
          已在系统里删除的 <b class="num">{{ importResult.deletedSkipped.length }}</b> 种不导入（不恢复）<span class="muted">：{{ importResult.deletedSkipped.slice(0, 8).map((d) => d.code).join('、') }}{{ importResult.deletedSkipped.length > 8 ? ' 等' : '' }}</span>
        </li>
        <li v-if="importResult.spotNames.length">
          给 <b class="num">{{ importResult.spotNames.length }}</b> 个堆放位起名：
          <div class="cats">
            <span v-for="n in importResult.spotNames" :key="n.code" class="tag"><span class="num">{{ n.code }}</span> · {{ n.name }}</span>
          </div>
        </li>
        <li v-if="importResult.nameConflicts.length">
          <b class="num">{{ importResult.nameConflicts.length }}</b> 个堆放位的名称没用上（物料照样放进去），可以之后到“仓库布局”里改：
          <div class="cats">
            <span v-for="n in importResult.nameConflicts" :key="n.code" class="tag amber" :title="n.reason">
              <span class="num">{{ n.code }}</span> 表里：{{ n.names.join(' / ') }}<template v-if="n.existing">，现有：{{ n.existing }}</template>
            </span>
          </div>
        </li>
        <li v-if="importResult.dupes.length">
          同一编码出现多行的 <b class="num">{{ importResult.dupes.length }}</b> 种，要你选留哪一行
          <span class="muted">（默认选了标准库位那行<template v-if="changedCount">，你改了 {{ changedCount }} 种</template><template v-if="skipCount">，{{ skipCount }} 种都不导入</template>）</span>
          <button class="btn sm ghost" @click="dupesOpen = !dupesOpen">{{ dupesOpen ? '收起' : '逐个选择' }}</button>
          <div v-if="dupesOpen" class="dupes">
            <div v-for="d in importResult.dupes" :key="d.code" class="dupe">
              <p class="dupe-h num">{{ d.code }}</p>
              <label v-for="(r, i) in d.rows" :key="i" class="dupe-r" :class="{ on: choices[d.code] === i }">
                <input v-model="choices[d.code]" type="radio" :value="i" @change="onChoice" />
                <span class="muted num">第 {{ r.row }} 行</span>
                <span class="tag num" :class="r.location ? 'warm' : 'amber'">{{ r.location || '无货位' }}</span>
                <span class="grow ellipsis">{{ r.name }}<span class="muted"> · {{ [r.spec, r.unit, r.category].filter(Boolean).join(' · ') }}</span></span>
                <span v-if="i === d.suggested" class="muted small">建议</span>
              </label>
              <label class="dupe-r" :class="{ on: choices[d.code] === -1 }">
                <input v-model="choices[d.code]" type="radio" :value="-1" @change="onChoice" />
                <span>都不导入</span>
              </label>
            </div>
          </div>
        </li>
        <li v-if="importResult.newCategories.length">
          将新建 <b class="num">{{ importResult.newCategories.length }}</b> 个类别，请看一眼有没有写错的：
          <div class="cats">
            <span v-for="c in importResult.newCategories" :key="c.name" class="tag">{{ c.name }} <span class="muted num">{{ c.count }}</span></span>
          </div>
        </li>
        <li class="muted">表里没有的旧物料不会删除；货位、类别空着的，已有物料保持原样。</li>
      </ul>
      <div class="row" style="justify-content: flex-end; gap: 8px">
        <button class="btn" @click="importResult = null">取消</button>
        <button class="btn primary" :disabled="importing || recalculating" @click="confirmImport">{{ importing ? '导入中…' : '确认导入' }}</button>
      </div>
    </div>

    <div v-if="sel.size" class="card pad batch">
      <b>已选 {{ sel.size }} 种</b>
      <div class="grow"><LocationPicker ref="batchPick" v-model="batchLoc" placeholder="放到哪个库位，如 A033-04-05" /></div>
      <button class="btn primary" @click="applyBatch()">设库位</button>
      <button class="btn" @click="applyBatch(true)">清空库位</button>
      <button class="btn ghost" @click="sel = new Set()">取消选择</button>
    </div>
    <div class="card">
      <div class="filters">
        <input v-model="f.q" class="input grow" placeholder="搜索编码、名称、规格、类别、库位或备注" />
        <div class="fgroup" title="按库位筛选">
          <span class="flabel">库位</span>
          <select v-model="f.area" class="select fsel">
            <option value="">全部</option>
            <option value="none">未分配</option>
            <option v-for="a in floors" :key="a.id" :value="a.name">{{ a.name }} 区</option>
          </select>
          <select v-if="areaObj" v-model="f.row" class="select fsel">
            <option value="">{{ isSpotArea ? '全部堆放位' : '全部排' }}</option>
            <option v-for="r in rowOpts" :key="r.value" :value="r.value">{{ r.label }}</option>
          </select>
          <template v-if="shape && !isSpotArea">
            <select v-model="f.level" class="select fsel">
              <option value="">全部层</option>
              <option v-for="n in range(shape.levels)" :key="n" :value="n">第 {{ String(n).padStart(2, '0') }} 层</option>
            </select>
            <select v-model="f.shelf" class="select fsel">
              <option value="">全部架</option>
              <option v-for="n in range(shape.shelves)" :key="n" :value="n">第 {{ String(n).padStart(2, '0') }} 架</option>
            </select>
          </template>
        </div>
        <div class="fgroup" title="按类别筛选">
          <span class="flabel">类别</span>
          <div class="catq">
            <input
              v-model="catQ"
              class="input fsel"
              placeholder="输入类别名找"
              aria-label="输入类别名找"
              autocomplete="off"
              @focus="catOpen = true"
              @blur="catOpen = false"
              @keydown="catKey"
            />
            <ul v-if="catOpen && catQ.trim()" class="catq-list" role="listbox">
              <li v-for="(o, i) in catMatches" :key="o.key" role="option" :aria-selected="i === catActive" :class="{ on: i === catActive }" @mousedown.prevent="pickCat(o)" @mouseenter="catActive = i">
                <span class="grow ellipsis"><template v-if="o.small_"><span class="muted">{{ o.big_ }} › </span>{{ o.small_ }}</template><b v-else>{{ o.big_ }}</b><span v-if="!o.small_" class="muted small">（整个大类）</span></span>
                <span class="muted small num">{{ o.count }}</span>
              </li>
              <li v-if="!catMatches.length" class="muted none">没有叫“{{ catQ.trim() }}”的类别</li>
            </ul>
          </div>
          <select v-model="f.big" class="select fsel">
            <option value="">全部</option>
            <option value="none">未分类</option>
            <option v-for="b in cats" :key="b.id" :value="b.id">{{ b.name }}</option>
          </select>
          <select v-if="bigObj" v-model="f.small" class="select fsel">
            <option value="">全部小类</option>
            <option v-for="c in bigObj.children" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </div>
        <button v-if="filtered" class="btn sm ghost" @click="clearFilters">清除筛选</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th class="ck"><input type="checkbox" :checked="allOnPage" aria-label="全选本页" @change="toggleAll" /></th><th>编码</th><th>名称</th><th>规格型号</th><th>单位</th><th>类别</th><th>库位</th><th>备注</th><th class="r">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="m in data?.rows || []" :key="m.id" :class="{ picked: sel.has(m.id) }">
              <td class="ck"><input type="checkbox" :checked="sel.has(m.id)" :aria-label="`选择 ${m.name}`" @change="toggleSel(m.id)" /></td>
              <td class="num">{{ m.code }}</td>
              <td><b>{{ m.name }}</b></td>
              <td class="ink2">{{ m.spec }}</td>
              <td>{{ m.unit }}</td>
              <td class="small ink2" style="white-space: nowrap">{{ m.category || '—' }}</td>
              <td><button v-if="m.location" class="tag warm num linkish" title="看这个库位上的物料" @click="openByLoc(m.location)">{{ locText(m.location, m.locationName) }}</button><span v-else class="tag amber">未分配</span></td>
              <td class="muted small">{{ m.remark }}</td>
              <td class="r" style="white-space: nowrap">
                <button class="btn sm ghost" @click="edit(m)">编辑</button>
                <button class="btn sm ghost danger" @click="remove(m)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!data" class="empty">加载中…</p>
        <p v-else-if="!data.rows.length" class="empty">{{ filtered ? '没有符合条件的物料' : '还没有物料。可以先下载模板，填好后用 Excel 导入' }}</p>
      </div>
      <Pager v-if="data" v-model:page="page" :size="size" :total="data.total" unit="种" />
    </div>

    <Transition name="fade"><div v-if="form" class="mask" @click="form = null"></div></Transition>
    <Transition name="slide">
      <form v-if="form" class="drawer" @submit.prevent="save">
        <div class="drawer-head">
          <h3>{{ form.id ? '编辑物料' : '新增物料' }}</h3>
          <button type="button" class="x" aria-label="关闭" @click="form = null">×</button>
        </div>
        <div class="drawer-body">
          <div class="field"><label for="m-code">编码</label><input id="m-code" v-model="form.code" class="input" placeholder="如 M-0001" required /></div>
          <div class="field"><label for="m-name">名称</label><input id="m-name" v-model="form.name" class="input" required /></div>
          <div class="field"><label for="m-spec">规格型号</label><input id="m-spec" v-model="form.spec" class="input" /></div>
          <div class="field"><label for="m-unit">单位</label><input id="m-unit" v-model="form.unit" class="input" placeholder="个 / 盒 / 卷…" /></div>
          <div class="field">
            <label for="m-cat">类别</label>
            <CategorySelect id="m-cat" v-model="form.categoryId" :tree="cats" />
            <span v-if="!cats.length" class="hint">还没有类别，可以先到“物料类别”里建。</span>
          </div>
          <div class="field">
            <label for="m-loc">库位</label>
            <LocationPicker id="m-loc" ref="formPick" v-model="form.location" />
            <span class="hint">可以打字（如 A033-04-05、F32），也可以点“逐级选”。留空表示暂不分配。</span>
          </div>
          <div class="field"><label for="m-remark">备注</label><textarea id="m-remark" v-model="form.remark" class="textarea" rows="2"></textarea></div>
        </div>
        <div class="drawer-foot">
          <button type="button" class="btn" @click="form = null">取消</button>
          <button class="btn primary" :disabled="saving">保存</button>
        </div>
      </form>
    </Transition>

    <Transition name="fade"><div v-if="byLoc" class="mask" @click="byLoc = null"></div></Transition>
    <Transition name="slide">
      <div v-if="byLoc" class="drawer byloc">
        <div class="drawer-head">
          <h3>按库位放物料</h3>
          <button type="button" class="x" aria-label="关闭" @click="byLoc = null">×</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label for="bl-loc">库位</label>
            <LocationPicker id="bl-loc" v-model="byLoc.code" @update:model-value="(byLoc.adding = false), (byLoc.page = 1), loadByLoc()" />
          </div>
          <template v-if="byLoc.code">
            <p class="m-sec">{{ byLoc.code }} 上的物料<span v-if="byLoc.total"> · {{ byLoc.total }} 种</span></p>
            <p v-if="!byLoc.list" class="muted small">加载中…</p>
            <p v-else-if="!byLoc.list.length" class="muted small">这一层还没有物料。</p>
            <div v-for="m in byLoc.list || []" :key="m.id" class="onlv">
              <div class="grow">
                <b>{{ m.name }}</b> <span class="muted small num">{{ m.code }}</span>
                <p class="small ink2">{{ [m.spec, m.category].filter(Boolean).join(' · ') }}</p>
              </div>
              <button class="btn sm ghost" @click="takeOff(m)">拿下</button>
            </div>
          </template>
        </div>
        <Pager v-if="byLoc.code && byLoc.total > BYLOC_SIZE" class="byloc-pager" compact :page="byLoc.page" :size="BYLOC_SIZE" :total="byLoc.total" unit="种" @update:page="byLocPage" />
        <!-- 放物料的按钮和表单固定在抽屉最下面，上面的物料再多也不用往下翻 -->
        <div v-if="byLoc.code" class="byloc-foot">
          <PlaceMaterial v-if="byLoc.adding" :key="byLoc.code" :levels="[{ code: byLoc.code }]" @done="placed" @cancel="byLoc.adding = false" />
          <button v-else class="btn primary" style="width: 100%" @click="byLoc.adding = true">＋ 往这一层放物料</button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.dupes {
  margin-top: 8px;
  max-height: 420px;
  overflow: auto;
  border-radius: 10px;
  background: var(--fill);
  padding: 6px 10px;
}
.dupe {
  padding: 6px 0;
  border-bottom: 1px solid var(--line);
}
.dupe:last-child {
  border-bottom: 0;
}
.dupe-h {
  font-weight: 600;
  margin-bottom: 2px;
}
.dupe-r {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-radius: 7px;
  cursor: pointer;
  min-width: 0;
}
.dupe-r.on {
  background: var(--panel);
}
.fgroup {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 3px 3px 10px;
  border-radius: 10px;
  background: var(--fill);
}
.flabel {
  font-size: 12.5px;
  color: var(--ink3);
  margin-right: 2px;
}
.catq {
  position: relative;
}
.catq .input.fsel {
  width: 130px;
  padding: 0 10px;
}
.catq-list {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 30;
  width: 280px;
  max-height: 320px;
  overflow: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--panel);
  border-radius: 10px;
  box-shadow: var(--sh-pop);
}
.catq-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 13px;
  cursor: pointer;
  min-width: 0;
}
.catq-list li.on {
  background: var(--fill);
}
.catq-list li.none {
  cursor: default;
}
.fsel {
  height: 30px;
  width: auto;
  min-width: 84px;
  max-width: 180px;
  background: var(--panel);
}
.batch {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 12px;
}
.batch > b {
  line-height: 36px;
  white-space: nowrap;
}
.ck {
  width: 28px;
}
tr.picked td {
  background: var(--blue-soft);
}
.linkish {
  border: 0;
  cursor: pointer;
}
.m-sec {
  font-weight: 600;
  margin: 14px 0 8px;
}
.byloc-pager {
  border-radius: 0;
  padding: 8px 22px;
}
.byloc-foot {
  max-height: 60vh;
  overflow: auto;
  padding: 14px 22px;
  border-top: 1px solid var(--line);
  background: var(--panel);
}
.onlv {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}
.preview {
  margin-bottom: 12px;
}
.sum {
  margin: 10px 0 14px;
  padding-left: 18px;
  line-height: 1.9;
  font-size: 14px;
}
.cats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
  max-height: 180px;
  overflow: auto;
}
.errs {
  margin-bottom: 12px;
  background: var(--red-soft);
  box-shadow: none;
  color: #a62c22;
}
.errs ul {
  margin: 8px 0 0;
  padding-left: 18px;
  max-height: 240px;
  overflow: auto;
  font-size: 13px;
}
</style>
