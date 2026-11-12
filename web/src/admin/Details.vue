<script setup>
import { ref, reactive, onMounted, watch } from 'vue';
import { api, fmtTime, fmtQty, fmtDelta, fmtDate, REVIEW_TEXT, REVIEW_TAG } from '@/api';
import { toastErr, viewPhoto } from '@/ui';

const f = reactive({ from: fmtDate(Date.now() - 6 * 86400000), to: fmtDate(Date.now()), userId: '', q: '', flag: false });
const page = ref(1);
const size = 30;
const data = ref(null);
const users = ref([]);
const busy = ref(false);

const params = () => ({ from: f.from, to: f.to, userId: f.userId, q: f.q.trim(), flag: f.flag ? 1 : '' });

async function load() {
  try {
    data.value = await api.get('/api/admin/reports/details', { ...params(), page: page.value, size });
  } catch (e) {
    toastErr(e);
  }
}
onMounted(async () => {
  load();
  try {
    users.value = (await api.get('/api/admin/users')).filter((u) => u.role === 'inspector');
  } catch {}
});
let timer;
watch(f, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    page.value = 1;
    load();
  }, 250);
});
watch(page, load);

async function exportXlsx() {
  busy.value = true;
  try {
    await api.download('/api/admin/reports/details', { ...params(), export: 1 }, `巡检明细_${f.from || ''}_${f.to || ''}.xlsx`);
  } catch (e) {
    toastErr(e);
  } finally {
    busy.value = false;
  }
}

function quick(days) {
  f.from = fmtDate(Date.now() - (days - 1) * 86400000);
  f.to = fmtDate(Date.now());
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>巡检明细</h1>
        <p class="sub">每一条登记记录 · 已撤回的巡检不在此列</p>
      </div>
      <div class="actions">
        <button class="btn" :disabled="busy" @click="exportXlsx">导出 Excel</button>
      </div>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.from" class="input" type="date" aria-label="开始日期" />
        <span class="muted">至</span>
        <input v-model="f.to" class="input" type="date" aria-label="结束日期" />
        <button class="btn sm ghost" @click="quick(1)">今天</button>
        <button class="btn sm ghost" @click="quick(7)">近 7 天</button>
        <button class="btn sm ghost" @click="quick(30)">近 30 天</button>
        <select v-model="f.userId" class="select" aria-label="巡检人">
          <option value="">全部人员</option>
          <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}</option>
        </select>
        <input v-model="f.q" class="input grow" style="min-width: 160px" placeholder="物料名称、编码或库位" />
        <label class="row small ink2" style="cursor: pointer"><input v-model="f.flag" type="checkbox" /> 只看存疑</label>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>时间</th><th>巡检人</th><th>物料</th><th>库位</th><th class="r">数量</th><th class="r">变化</th><th>照片</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in data?.rows || []" :key="r.id">
              <td class="num" style="white-space: nowrap">{{ fmtTime(r.submittedAt) }}</td>
              <td style="white-space: nowrap">{{ r.userName }}</td>
              <td>
                {{ r.name }}<br /><span class="muted small">{{ r.code }} · {{ r.spec }}</span>
              </td>
              <td class="num">{{ r.location }}</td>
              <td class="r num"><b>{{ fmtQty(r.qty) }}</b> <span class="muted small">{{ r.unit }}</span></td>
              <td class="r num" :class="r.prevQty != null && r.qty > r.prevQty ? 'up' : r.prevQty != null && r.qty < r.prevQty ? 'down' : 'muted'">
                {{ r.prevQty == null ? '首次' : fmtDelta(r.qty - r.prevQty) }}
              </td>
              <td>
                <div class="thumbs">
                  <img v-for="p in r.photos.filter((p) => p.thumb)" :key="p.id" class="thumb" :src="p.thumb" alt="现场照片" loading="lazy" @click="viewPhoto(p.url)" />
                  <span v-if="r.photos.some((p) => p.purged)" class="thumb gone">已清理</span>
                </div>
              </td>
              <td>
                <div class="row wrap" style="gap: 4px">
                  <span v-if="r.reviewStatus !== 'normal'" class="tag" :class="REVIEW_TAG[r.reviewStatus]" :title="r.rejectReason || ''">{{ REVIEW_TEXT[r.reviewStatus] }}</span>
                  <span v-if="r.flagDup" class="tag">疑似重复</span>
                  <span v-if="r.flagOffsite" class="tag">非现场</span>
                  <span v-if="r.copyFlag" class="tag">数量照抄</span>
                  <span v-if="r.reviewStatus === 'normal' && !r.copyFlag" class="muted small">正常</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="data && !data.rows.length" class="empty">这个条件下没有记录，换个日期试试</p>
        <p v-if="!data" class="empty">加载中…</p>
      </div>
      <div v-if="data" class="pager">
        <span>共 {{ data.total }} 条</span>
        <button class="btn sm" :disabled="page <= 1" @click="page--">上一页</button>
        <span class="num">{{ page }} / {{ Math.max(1, Math.ceil(data.total / size)) }}</span>
        <button class="btn sm" :disabled="page * size >= data.total" @click="page++">下一页</button>
      </div>
    </div>
  </div>
</template>
