<script setup>
import { ref, reactive, onMounted, watch, computed } from 'vue';
import { api, fmtAgo, fmtDate } from '@/api';
import { toastErr } from '@/ui';
import Pager from '@/components/Pager.vue';

const f = reactive({ from: fmtDate(Date.now() - 29 * 86400000), to: fmtDate(Date.now()) });
const rows = ref(null);
const q = ref('');
const page = ref(1);
const size = ref(15);

async function load() {
  try {
    rows.value = await api.get('/api/admin/reports/users', f);
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);
watch(f, () => {
  page.value = 1;
  load();
});

const filteredRows = computed(() => {
  const list = rows.value || [];
  const kw = q.value.trim().toLowerCase();
  if (!kw) return list;
  return list.filter((r) => r.name.toLowerCase().includes(kw) || r.username.toLowerCase().includes(kw));
});
const pagedRows = computed(() => {
  const start = (page.value - 1) * size.value;
  return filteredRows.value.slice(start, start + size.value);
});
watch([q, size], () => {
  page.value = 1;
});
watch(filteredRows, (list) => {
  const maxPage = Math.max(1, Math.ceil(list.length / size.value));
  if (page.value > maxPage) page.value = maxPage;
});

const max = computed(() => Math.max(1, ...(rows.value || []).map((r) => r.items)));
const sum = (k) => (rows.value || []).reduce((a, r) => a + r[k], 0);

function quick(days) {
  f.from = fmtDate(Date.now() - (days - 1) * 86400000);
  f.to = fmtDate(Date.now());
}
async function exportXlsx() {
  try {
    await api.download('/api/admin/reports/users', { ...f, export: 1 }, `人员统计_${f.from}_${f.to}.xlsx`);
  } catch (e) {
    toastErr(e);
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>人员统计</h1>
        <p class="sub">巡检次数 · 登记条数 · 被驳回次数（按记录的提交日期统计）</p>
      </div>
      <div class="actions"><button class="btn" @click="exportXlsx">导出 Excel</button></div>
    </div>

    <div class="kpi-row">
      <div class="card kpi-card"><p class="l">巡检次数</p><p class="v num">{{ sum('inspections') }}</p></div>
      <div class="card kpi-card"><p class="l">登记条数</p><p class="v num">{{ sum('items') }}</p></div>
      <div class="card kpi-card"><p class="l">被驳回</p><p class="v num">{{ sum('rejected') }} <small>次</small></p></div>
      <div class="card kpi-card"><p class="l">其中待重交</p><p class="v num">{{ sum('pending') }} <small>条</small></p></div>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.from" class="input" type="date" aria-label="开始日期" />
        <span class="muted">至</span>
        <input v-model="f.to" class="input" type="date" aria-label="结束日期" />
        <button class="btn sm ghost" @click="quick(7)">近 7 天</button>
        <button class="btn sm ghost" @click="quick(30)">近 30 天</button>
        <span class="grow"></span>
        <input v-model="q" class="input search" placeholder="搜索姓名或账号" aria-label="搜索姓名或账号" />
        <button v-if="q.trim()" class="btn sm ghost" @click="q = ''">清空</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>巡检员</th><th class="r">巡检次数</th><th style="width: 30%">登记条数</th><th class="r">被驳回次数</th><th class="r">其中待重交</th><th>最近巡检</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in pagedRows" :key="r.id">
              <td>
                <b>{{ r.name }}</b> <span class="muted small">{{ r.username }}</span>
                <span v-if="!r.enabled" class="tag" style="margin-left: 6px">已停用</span>
              </td>
              <td class="r num">{{ r.inspections }}</td>
              <td>
                <div class="row">
                  <div class="bar"><i :style="{ width: (r.items / max) * 100 + '%' }"></i></div>
                  <span class="num" style="width: 34px; text-align: right">{{ r.items }}</span>
                </div>
              </td>
              <td class="r num" :class="{ warm: r.rejected }">{{ r.rejected || '—' }}</td>
              <td class="r num" :class="{ hot: r.pending }">{{ r.pending || '—' }}</td>
              <td class="num" :class="{ muted: !r.lastAt }">{{ r.lastAt ? fmtAgo(r.lastAt) : '这段时间没有' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!rows" class="empty">加载中…</p>
        <p v-else-if="!rows.length" class="empty">还没有巡检员，先去“人员”里创建账号</p>
        <p v-else-if="!filteredRows.length" class="empty">没有符合条件的巡检员</p>
      </div>
      <Pager v-if="rows" v-model:page="page" v-model:size="size" :total="filteredRows.length" :sizes="[15, 30, 50, 100]" unit="人" />
    </div>
  </div>
</template>

<style scoped>
.search {
  width: 200px;
}
.bar {
  flex: 1;
  height: 8px;
  border-radius: 4px;
  background: var(--fill);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--ink);
}
td.hot {
  background: var(--red-soft);
  color: #c2362b;
  font-weight: 600;
}
td.warm {
  background: var(--amber-soft);
  color: #a86c00;
  font-weight: 600;
}
</style>
