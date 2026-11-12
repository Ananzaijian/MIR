<script setup>
import { ref, reactive, onMounted, watch } from 'vue';
import { api } from '@/api';
import { toast, toastErr, confirm } from '@/ui';

const f = reactive({ q: '', unplaced: false });
const page = ref(1);
const size = 50;
const data = ref(null);
const form = ref(null);
const saving = ref(false);
const importResult = ref(null);
const fileInput = ref(null);

async function load() {
  try {
    data.value = await api.get('/api/admin/materials', { q: f.q.trim(), unplaced: f.unplaced ? 1 : '', page: page.value, size });
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);
let timer;
watch(f, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    page.value = 1;
    load();
  }, 250);
});
watch(page, load);

function edit(m) {
  form.value = m ? { ...m, location: m.location || '' } : { id: 0, code: '', name: '', spec: '', unit: '', location: '', remark: '' };
}
async function save() {
  saving.value = true;
  try {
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

async function onImport(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await api.upload('/api/admin/materials/import', file);
    importResult.value = r;
    if (r.ok) {
      toast(`导入完成：新增 ${r.created}，更新 ${r.updated}`);
      load();
    }
  } catch (err) {
    toastErr(err);
  }
}
const dl = (url, name) => api.download(url, { q: f.q.trim(), unplaced: f.unplaced ? 1 : '' }, name).catch(toastErr);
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
        <button class="btn" @click="fileInput.click()">Excel 导入</button>
        <button class="btn" @click="dl('/api/admin/materials/export', '物料清单.xlsx')">导出</button>
        <button class="btn primary" @click="edit(null)">＋ 新增物料</button>
        <input ref="fileInput" type="file" accept=".xlsx" hidden @change="onImport" />
      </div>
    </div>

    <div v-if="importResult && !importResult.ok" class="card pad errs">
      <div class="row">
        <b class="grow">导入没有执行：{{ importResult.errors.length }} 行有问题，改好后重新上传整个文件</b>
        <button class="x" aria-label="关闭" @click="importResult = null">×</button>
      </div>
      <ul>
        <li v-for="e in importResult.errors.slice(0, 50)" :key="e.row"><span class="num">第 {{ e.row }} 行</span>{{ e.code ? `（${e.code}）` : '' }}：{{ e.message }}</li>
      </ul>
      <p v-if="importResult.errors.length > 50" class="muted small">还有 {{ importResult.errors.length - 50 }} 行未显示</p>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.q" class="input grow" placeholder="搜索编码、名称、规格或库位" />
        <label class="row small ink2" style="cursor: pointer"><input v-model="f.unplaced" type="checkbox" /> 只看未分配库位的</label>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>编码</th><th>名称</th><th>规格型号</th><th>单位</th><th>库位</th><th>备注</th><th class="r">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="m in data?.rows || []" :key="m.id">
              <td class="num">{{ m.code }}</td>
              <td><b>{{ m.name }}</b></td>
              <td class="ink2">{{ m.spec }}</td>
              <td>{{ m.unit }}</td>
              <td><span v-if="m.location" class="tag warm num">{{ m.location }}</span><span v-else class="tag amber">未分配</span></td>
              <td class="muted small">{{ m.remark }}</td>
              <td class="r" style="white-space: nowrap">
                <button class="btn sm ghost" @click="edit(m)">编辑</button>
                <button class="btn sm ghost danger" @click="remove(m)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!data" class="empty">加载中…</p>
        <p v-else-if="!data.rows.length" class="empty">{{ f.q || f.unplaced ? '没有符合条件的物料' : '还没有物料。可以先下载模板，填好后用 Excel 导入' }}</p>
      </div>
      <div v-if="data" class="pager">
        <span>共 {{ data.total }} 种</span>
        <button class="btn sm" :disabled="page <= 1" @click="page--">上一页</button>
        <span class="num">{{ page }} / {{ Math.max(1, Math.ceil(data.total / size)) }}</span>
        <button class="btn sm" :disabled="page * size >= data.total" @click="page++">下一页</button>
      </div>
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
            <label for="m-loc">库位</label>
            <input id="m-loc" v-model="form.location" class="input" placeholder="如 2F-A03-2" />
            <span class="hint">格式：楼层-货架-层。留空表示暂不分配。</span>
          </div>
          <div class="field"><label for="m-remark">备注</label><textarea id="m-remark" v-model="form.remark" class="textarea" rows="2"></textarea></div>
        </div>
        <div class="drawer-foot">
          <button type="button" class="btn" @click="form = null">取消</button>
          <button class="btn primary" :disabled="saving">保存</button>
        </div>
      </form>
    </Transition>
  </div>
</template>

<style scoped>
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
