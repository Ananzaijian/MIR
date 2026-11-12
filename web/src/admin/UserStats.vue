<script setup>
import { ref, reactive, onMounted, watch, computed } from 'vue';
import { api, fmtAgo, fmtDate } from '@/api';
import { toastErr } from '@/ui';

const f = reactive({ from: fmtDate(Date.now() - 29 * 86400000), to: fmtDate(Date.now()) });
const rows = ref(null);

async function load() {
  try {
    rows.value = await api.get('/api/admin/reports/users', f);
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);
watch(f, load);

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
        <p class="sub">巡检次数 · 登记条数 · 存疑次数</p>
      </div>
      <div class="actions"><button class="btn" @click="exportXlsx">导出 Excel</button></div>
    </div>

    <div class="kpi-row">
      <div class="card kpi-card"><p class="l">巡检次数</p><p class="v num">{{ sum('inspections') }}</p></div>
      <div class="card kpi-card"><p class="l">登记条数</p><p class="v num">{{ sum('items') }}</p></div>
      <div class="card kpi-card"><p class="l">疑似重复</p><p class="v num">{{ sum('dup') }} <small>次</small></p></div>
      <div class="card kpi-card"><p class="l">非现场照片</p><p class="v num">{{ sum('offsite') }} <small>次</small></p></div>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.from" class="input" type="date" aria-label="开始日期" />
        <span class="muted">至</span>
        <input v-model="f.to" class="input" type="date" aria-label="结束日期" />
        <button class="btn sm ghost" @click="quick(7)">近 7 天</button>
        <button class="btn sm ghost" @click="quick(30)">近 30 天</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>巡检员</th><th class="r">巡检次数</th><th style="width: 30%">登记条数</th><th class="r">疑似重复</th><th class="r">非现场</th><th class="r">数量照抄</th><th class="r">被驳回</th><th>最近巡检</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in rows || []" :key="r.id">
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
              <td class="r num" :class="{ hot: r.dup }">{{ r.dup || '—' }}</td>
              <td class="r num" :class="{ warm: r.offsite }">{{ r.offsite || '—' }}</td>
              <td class="r num" :class="{ warm: r.copy }">{{ r.copy || '—' }}</td>
              <td class="r num">{{ r.rejected || '—' }}</td>
              <td class="num" :class="{ muted: !r.lastAt }">{{ r.lastAt ? fmtAgo(r.lastAt) : '这段时间没有' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!rows" class="empty">加载中…</p>
        <p v-else-if="!rows.length" class="empty">还没有巡检员，先去“人员”里创建账号</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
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
