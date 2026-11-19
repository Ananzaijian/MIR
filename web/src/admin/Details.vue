<script setup>
import { ref, reactive, onMounted, watch, computed, inject } from 'vue';
import { api, fmtTime, fmtQty, fmtDelta, fmtDate, REJECT_TEXT, REJECT_TAG } from '@/api';
import { toast, toastErr, confirm, viewPhoto } from '@/ui';
import Pager from '@/components/Pager.vue';

const refreshSummary = inject('refreshSummary');
const f = reactive({ from: fmtDate(Date.now() - 6 * 86400000), to: fmtDate(Date.now()), userId: '', q: '', status: '' });
const page = ref(1);
const size = ref(Number(localStorage.getItem('mir_details_size')) || 30);
const data = ref(null);
const users = ref([]);
const busy = ref(false);
const picked = ref(new Set()); // 勾选的记录 id

const params = () => ({ from: f.from, to: f.to, userId: f.userId, q: f.q.trim(), status: f.status });

async function load() {
  try {
    data.value = await api.get('/api/admin/reports/details', { ...params(), page: page.value, size: size.value });
    picked.value = new Set();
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
watch(size, (v) => {
  localStorage.setItem('mir_details_size', v);
  if (page.value === 1) load();
  else page.value = 1;
});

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

// ---- 驳回 ----
const canReject = (r) => r.status === 'normal';
const selectable = computed(() => (data.value?.rows || []).filter(canReject));
const allPicked = computed(() => selectable.value.length > 0 && selectable.value.every((r) => picked.value.has(r.id)));
function toggle(r) {
  const s = new Set(picked.value);
  if (s.has(r.id)) s.delete(r.id);
  else s.add(r.id);
  picked.value = s;
}
function toggleAll() {
  picked.value = allPicked.value ? new Set() : new Set(selectable.value.map((r) => r.id));
}

async function reject(rows) {
  if (!rows.length) return;
  const one = rows.length === 1 ? rows[0] : null;
  const reason = await confirm(
    one ? '驳回这条记录？' : `驳回选中的 ${rows.length} 条记录？`,
    `${one ? `${one.userName} · ${one.name} · ${fmtQty(one.qty)} ${one.unit}\n` : ''}被驳回的记录作废，不算已巡检，当前数量也不取它。巡检员会在手机上看到原因，重新清点、重新拍照。`,
    { input: true, placeholder: '驳回原因，比如：照片看不清货架标签，请重拍', okText: '驳回', danger: true },
  );
  if (!reason) return;
  try {
    const r = await api.post('/api/admin/items/reject', { ids: rows.map((x) => x.id), reason });
    const notes = [`已驳回 ${r.rejected} 条`];
    if (r.covered) notes.push(`其中 ${r.covered} 条已有更晚的巡检，不用重交`);
    if (r.skipped) notes.push(`${r.skipped} 条之前已驳回，跳过`);
    toast(notes.join('，'));
    await load();
    refreshSummary?.();
  } catch (e) {
    toastErr(e);
  }
}
const rejectPicked = () => reject(selectable.value.filter((r) => picked.value.has(r.id)));
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>巡检明细</h1>
        <p class="sub">每一条登记记录 · 已撤回的巡检不在此列 · 有问题的记录可以在这里驳回</p>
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
        <select v-model="f.status" class="select" aria-label="状态">
          <option value="">全部状态</option>
          <option value="normal">正常</option>
          <option value="rejected">被驳回过</option>
        </select>
        <input v-model="f.q" class="input grow" style="min-width: 160px" placeholder="物料名称、编码或库位" />
      </div>
      <div v-if="picked.size" class="batch" role="status">
        <span>已选 <b class="num">{{ picked.size }}</b> 条</span>
        <button class="btn sm danger" @click="rejectPicked">批量驳回</button>
        <button class="btn sm ghost" @click="picked = new Set()">取消选择</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th class="ck"><input type="checkbox" :checked="allPicked" :disabled="!selectable.length" aria-label="全选本页可驳回的记录" @change="toggleAll" /></th>
              <th>时间</th><th>巡检人</th><th>物料</th><th>库位</th><th class="r">数量</th><th class="r">变化</th><th>照片</th><th>状态</th><th class="r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in data?.rows || []" :key="r.id" :class="{ void: r.status !== 'normal', on: picked.has(r.id) }">
              <td class="ck"><input v-if="canReject(r)" type="checkbox" :checked="picked.has(r.id)" :aria-label="`选择 ${r.name}`" @change="toggle(r)" /></td>
              <td class="num" style="white-space: nowrap">
                {{ fmtTime(r.submittedAt) }}
                <br v-if="r.offline || r.clockBad" />
                <span v-if="r.offline" class="tag" :title="`手机上离线巡检，${fmtTime(r.receivedAt)} 才传上来`">离线</span>
                <span v-if="r.clockBad" class="tag amber" :title="`上传时手机钟和服务器钟差了 ${Math.round(Math.abs(r.clockSkew) / 60000)} 分钟（时间已按偏差校正）`">手机时间可疑</span>
              </td>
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
                  <img v-for="(p, i) in r.photos.filter((p) => p.thumb)" :key="p.id" class="thumb" :src="p.thumb" alt="现场照片" loading="lazy" @click="viewPhoto(r.photos.filter((p) => p.thumb).map((p) => p.url), i)" />
                  <span v-if="r.photos.some((p) => p.purged)" class="thumb gone">已清理</span>
                </div>
              </td>
              <td>
                <template v-if="r.status !== 'normal'">
                  <span class="tag" :class="REJECT_TAG[r.status]">被驳回 · {{ REJECT_TEXT[r.status] }}</span>
                  <p class="reason small">{{ r.rejectReason }}</p>
                </template>
                <template v-else>
                  <span class="muted small">正常</span>
                  <span v-if="r.resubmitOf" class="tag" style="margin-left: 6px">驳回后重交</span>
                </template>
              </td>
              <td class="r"><button v-if="canReject(r)" class="btn sm" @click="reject([r])">驳回</button></td>
            </tr>
          </tbody>
        </table>
        <p v-if="data && !data.rows.length" class="empty">这个条件下没有记录，换个日期试试</p>
        <p v-if="!data" class="empty">加载中…</p>
      </div>
      <Pager v-if="data" v-model:page="page" v-model:size="size" :total="data.total" :sizes="[30, 50, 100]" />
    </div>
  </div>
</template>

<style scoped>
.ck {
  width: 34px;
  padding-right: 0;
}
.ck input {
  width: 15px;
  height: 15px;
  cursor: pointer;
  vertical-align: middle;
}
.batch {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  background: var(--fill);
  border-bottom: 1px solid var(--line);
  font-size: 13px;
}
tr.on td {
  background: #fafaf9;
}
/* 被驳回的记录已经作废，数量划掉 */
tr.void td:nth-child(6) b {
  text-decoration: line-through;
  color: var(--ink3);
  font-weight: 500;
}
.reason {
  color: #a62c22;
  margin-top: 3px;
  max-width: 220px;
}
</style>
