<script setup>
// 驳回记录：待重交 / 已重交 / 已由他人覆盖，显示原因和重交后的新记录
import { ref, reactive, onMounted, watch, inject } from 'vue';
import { api, fmtTime, fmtQty, fmtDate, REJECT_TEXT, REJECT_TAG } from '@/api';
import { toast, toastErr, confirm, viewPhoto } from '@/ui';
import Pager from '@/components/Pager.vue';
import Figure from '@/components/Figure.vue';

const refreshSummary = inject('refreshSummary');
const f = reactive({ state: 'pending', from: '', to: '', userId: '', q: '' });
const page = ref(1);
const size = ref(30);
const data = ref(null);
const users = ref([]);
const busy = ref(false);

const params = () => ({ state: f.state, from: f.from, to: f.to, userId: f.userId, q: f.q.trim() });

async function load() {
  try {
    data.value = await api.get('/api/admin/rejections', { ...params(), page: page.value, size: size.value });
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
  }, 200);
});
watch(page, load);
watch(size, () => (page.value === 1 ? load() : (page.value = 1)));

async function exportXlsx() {
  busy.value = true;
  try {
    await api.download('/api/admin/rejections', { ...params(), export: 1 }, '驳回记录.xlsx');
  } catch (e) {
    toastErr(e);
  } finally {
    busy.value = false;
  }
}

async function unreject(r) {
  if (!(await confirm('撤销这次驳回？', `${r.userName} · ${r.name}\n撤销后这条记录恢复为正常，巡检员不用重交。`, { okText: '撤销驳回' }))) return;
  try {
    await api.post(`/api/admin/items/${r.id}/unreject`);
    toast('已撤销驳回');
    await load();
    refreshSummary?.();
  } catch (e) {
    toastErr(e);
  }
}

const TABS = [
  ['pending', '待重交'],
  ['resubmitted', '已重交'],
  ['covered', '已由他人覆盖'],
  ['', '全部'],
];
const count = (k) => (data.value ? (k ? data.value.counts[k] : data.value.counts.pending + data.value.counts.resubmitted + data.value.counts.covered) : '');
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>驳回记录</h1>
        <p class="sub">驳回在“巡检明细”里操作 · 被驳回的记录作废，巡检员重交，或者被别人更晚的巡检覆盖后结案</p>
      </div>
      <div class="actions">
        <button class="btn" :disabled="busy" @click="exportXlsx">导出 Excel</button>
      </div>
    </div>

    <div class="card">
      <div class="filters">
        <div class="seg">
          <button v-for="[k, t] in TABS" :key="k" :class="{ on: f.state === k }" @click="f.state = k">
            {{ t }} <span class="num n">{{ count(k) }}</span>
          </button>
        </div>
        <input v-model="f.from" class="input" type="date" aria-label="驳回日期从" title="驳回日期从" />
        <span class="muted">至</span>
        <input v-model="f.to" class="input" type="date" aria-label="驳回日期到" title="驳回日期到" />
        <select v-model="f.userId" class="select" aria-label="巡检人">
          <option value="">全部人员</option>
          <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}</option>
        </select>
        <input v-model="f.q" class="input grow" style="min-width: 160px" placeholder="物料、库位或驳回原因" />
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>驳回时间</th><th>巡检人</th><th>物料</th><th>被驳回的记录</th><th>驳回原因</th><th>状态</th><th>重交 / 覆盖它的记录</th><th class="r">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in data?.rows || []" :key="r.id">
              <td style="white-space: nowrap">
                <span class="num">{{ fmtTime(r.rejectedAt) }}</span><br /><span class="muted small">{{ r.rejecterName || '—' }}</span>
              </td>
              <td style="white-space: nowrap"><b>{{ r.userName }}</b></td>
              <td>
                {{ r.name }}<br /><span class="muted small num">{{ r.location || '未分配' }} · {{ r.code }}</span>
              </td>
              <td>
                <div class="rec">
                  <div class="thumbs">
                    <img v-for="(p, i) in r.photos.filter((p) => p.thumb)" :key="p.id" class="thumb" :src="p.thumb" alt="被驳回的照片" loading="lazy" @click="viewPhoto(r.photos.filter((p) => p.thumb).map((p) => p.url), i)" />
                    <span v-if="r.photos.some((p) => p.purged)" class="thumb gone">已清理</span>
                  </div>
                  <div>
                    <p class="num void"><b>{{ fmtQty(r.qty) }}</b> {{ r.unit }}</p>
                    <p class="muted small num">{{ fmtTime(r.submittedAt) }}</p>
                  </div>
                </div>
              </td>
              <td class="reason">{{ r.rejectReason }}</td>
              <td style="white-space: nowrap">
                <span class="tag" :class="REJECT_TAG[r.status]">{{ REJECT_TEXT[r.status] }}</span>
              </td>
              <td>
                <div v-if="r.next" class="rec">
                  <div class="thumbs">
                    <img v-for="(p, i) in r.next.photos.filter((p) => p.thumb)" :key="p.id" class="thumb" :src="p.thumb" alt="新记录的照片" loading="lazy" @click="viewPhoto(r.next.photos.filter((p) => p.thumb).map((p) => p.url), i)" />
                  </div>
                  <div>
                    <p class="num"><b>{{ fmtQty(r.next.qty) }}</b> {{ r.unit }} <span v-if="r.next.status !== 'normal'" class="tag red" style="margin-left: 4px">又被驳回</span></p>
                    <p class="muted small"><span class="num">{{ fmtTime(r.next.at) }}</span> · {{ r.next.userName }}</p>
                  </div>
                </div>
                <span v-else-if="r.status === 'rejected'" class="muted small">等 {{ r.userName }} 重新清点、拍照</span>
                <span v-else class="muted small">—</span>
              </td>
              <td class="r"><button v-if="r.status === 'rejected'" class="btn sm" @click="unreject(r)">撤销驳回</button></td>
            </tr>
          </tbody>
        </table>
        <div v-if="data && !data.rows.length" class="empty">
          <Figure v-if="f.state === 'pending'" kind="done" :size="100" />
          <p>{{ f.state === 'pending' ? '没有等着重交的记录' : '这个条件下没有驳回记录' }}</p>
        </div>
        <p v-if="!data" class="empty">加载中…</p>
      </div>
      <Pager v-if="data" v-model:page="page" v-model:size="size" :total="data.total" :sizes="[30, 50, 100]" />
    </div>
  </div>
</template>

<style scoped>
.seg .n {
  opacity: 0.55;
  font-size: 12px;
  margin-left: 2px;
}
.rec {
  display: flex;
  align-items: center;
  gap: 10px;
  white-space: nowrap;
}
.void b {
  text-decoration: line-through;
  color: var(--ink3);
  font-weight: 500;
}
.reason {
  color: #a62c22;
  min-width: 140px;
  max-width: 260px;
}
</style>
