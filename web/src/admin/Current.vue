<script setup>
import { ref, reactive, onMounted, computed, watch } from 'vue';
import { api, fmtAgo, fmtQty, fmtDelta, locText } from '@/api';
import { toastErr } from '@/ui';
import Pager from '@/components/Pager.vue';

const f = reactive({ q: '', changed: false });
const rows = ref(null);
const page = ref(1);
const size = ref(Number(localStorage.getItem('mir_current_size')) || 50);

onMounted(async () => {
  try {
    rows.value = (await api.get('/api/admin/reports/current')).rows;
  } catch (e) {
    toastErr(e);
  }
});

const filtered = computed(() => {
  const kw = f.q.trim().toLowerCase();
  return (rows.value || []).filter(
    (r) => (!kw || [r.code, r.name, r.spec, r.location].some((v) => String(v || '').toLowerCase().includes(kw))) && (!f.changed || r.delta),
  );
});
// 数据一次取回，在本地筛选和翻页
const paged = computed(() => filtered.value.slice((page.value - 1) * size.value, page.value * size.value));
watch([() => f.q, () => f.changed], () => (page.value = 1));
watch(size, (v) => {
  localStorage.setItem('mir_current_size', v);
  page.value = 1;
});
const never = computed(() => (rows.value || []).filter((r) => r.qty == null).length);
const changed = computed(() => (rows.value || []).filter((r) => r.delta).length);

async function exportXlsx() {
  try {
    await api.download('/api/admin/reports/current', { q: f.q.trim(), changed: f.changed ? 1 : '', export: 1 }, '物料当前数量.xlsx');
  } catch (e) {
    toastErr(e);
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>当前数量</h1>
        <p class="sub">每种物料最近一次有效登记的数量 · 被驳回和已撤回的不算</p>
      </div>
      <div class="actions"><button class="btn" @click="exportXlsx">导出 Excel</button></div>
    </div>

    <div class="kpi-row">
      <div class="card kpi-card"><p class="l">物料总数</p><p class="v num">{{ rows?.length ?? '—' }} <small>种</small></p></div>
      <div class="card kpi-card"><p class="l">较上次有变化</p><p class="v num">{{ changed }} <small>种</small></p></div>
      <div class="card kpi-card"><p class="l">从未巡检</p><p class="v num">{{ never }} <small>种</small></p></div>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.q" class="input grow" placeholder="物料名称、编码、规格或库位" />
        <label class="row small ink2" style="cursor: pointer"><input v-model="f.changed" type="checkbox" /> 只看有变化的</label>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>库位</th><th>编码</th><th>名称</th><th>规格型号</th><th class="r">最新数量</th><th class="r">较上次</th><th>登记人</th><th>登记时间</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in paged" :key="r.id">
              <td class="num">{{ locText(r.location, r.locationName) || '—' }}</td>
              <td class="num muted">{{ r.code }}</td>
              <td>{{ r.name }}</td>
              <td class="ink2">{{ r.spec }}</td>
              <td class="r num"><b>{{ fmtQty(r.qty) }}</b> <span class="muted small">{{ r.unit }}</span></td>
              <td class="r num">
                <span v-if="r.delta" class="delta" :class="r.delta > 0 ? 'up' : 'down'">{{ r.delta > 0 ? '↑' : '↓' }} {{ fmtQty(Math.abs(r.delta)) }}</span>
                <span v-else class="muted">{{ r.delta === 0 ? '不变' : '—' }}</span>
              </td>
              <td>{{ r.lastUser || '—' }}</td>
              <td class="num" :class="{ muted: !r.lastAt }">{{ fmtAgo(r.lastAt) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="rows && !filtered.length" class="empty">没有符合条件的物料</p>
        <p v-if="!rows" class="empty">加载中…</p>
      </div>
      <Pager v-if="rows" v-model:page="page" v-model:size="size" :total="filtered.length" :sizes="[50, 100, 200]" unit="种" />
    </div>
  </div>
</template>

<style scoped>
.delta {
  font-weight: 600;
}
</style>
