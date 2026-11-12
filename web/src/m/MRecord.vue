<script setup>
import { ref, onMounted, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NavBar, showConfirmDialog, showToast, showImagePreview, showDialog } from 'vant';
import { api, fmtAgo, fmtQty, REJECT_TEXT, REJECT_TAG } from '@/api';
import { draft, startDraft, reloadDraft } from './draft';
import ItemForm from './ItemForm.vue';

const route = useRoute();
const router = useRouter();
const rec = ref(null);
const error = ref('');
const fixing = ref(null);
reloadDraft();

async function load() {
  try {
    rec.value = await api.get(`/api/inspections/${route.params.id}`);
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
onMounted(load);
// 从“已重交”跳到新记录时，路由只换了 id
watch(
  () => route.params.id,
  (id) => {
    if (!id) return;
    rec.value = null;
    load();
  },
);

const rejected = computed(() => rec.value?.items.filter((i) => i.status === 'rejected').length || 0);

async function withdraw() {
  try {
    await showConfirmDialog({ title: '撤回这次巡检？', message: '撤回后这次的记录不再生效，你可以修改后重新提交（仅限今天）。', confirmButtonText: '撤回' });
  } catch {
    return;
  }
  try {
    rec.value = await api.post(`/api/inspections/${rec.value.id}/withdraw`);
    showToast('已撤回');
  } catch (e) {
    showDialog({ title: '撤回失败', message: e.message });
  }
}

async function reedit() {
  if (draft.data?.items.length) {
    try {
      await showConfirmDialog({ title: '覆盖现有草稿？', message: `草稿里还有 ${draft.data.items.length} 条没提交的记录，继续会把它们丢掉。`, confirmButtonText: '覆盖' });
    } catch {
      return;
    }
  }
  startDraft({
    id: rec.value.id,
    items: rec.value.items.map((i) => ({
      material: { id: i.materialId, code: i.code, name: i.name, spec: i.spec, unit: i.unit, location: i.location },
      qty: i.qty,
      photos: i.photos.filter((p) => p.url),
    })),
  });
  router.push('/m/inspect');
}

async function onFix({ qty, photos }) {
  try {
    await api.post(`/api/items/${fixing.value.id}/resubmit`, { qty, photoIds: photos.map((p) => p.id) });
  } catch (e) {
    await showDialog({ title: '重交失败', message: e.message }).catch(() => {});
    if (e.status === 400) {
      fixing.value = null;
      load();
    }
    return;
  }
  fixing.value = null;
  showToast('已重新提交');
  load();
}

function preview(it, i) {
  showImagePreview({ images: it.photos.filter((p) => p.url).map((p) => p.url), startPosition: i });
}
</script>

<template>
  <ItemForm
    v-if="fixing"
    title="重新清点"
    :material="{ id: fixing.materialId, code: fixing.code, name: fixing.name, spec: fixing.spec, unit: fixing.unit, location: fixing.location }"
    :note="`驳回原因：${fixing.rejectReason || '未填写'}\n请到现场重新清点、重新拍照。`"
    save-text="重新提交"
    @save="onFix"
    @cancel="fixing = null"
  />
  <div v-else class="m-page">
    <NavBar title="巡检记录" left-text="返回" @click-left="router.replace('/m')" />
    <div class="m-pad">
      <p v-if="error" class="m-card" style="color: var(--red)">{{ error }}</p>
      <p v-else-if="!rec" class="empty">加载中…</p>
      <template v-else>
        <div class="m-card">
          <div class="row">
            <p class="grow title">{{ fmtAgo(rec.submittedAt) }}</p>
            <span v-if="rec.status === 'withdrawn'" class="tag">已撤回</span>
            <span v-else-if="rec.status === 'locked'" class="tag">已锁定</span>
            <span v-else class="tag green">已提交</span>
          </div>
          <p class="muted small">共 {{ rec.items.length }} 条{{ rejected ? ` · ${rejected} 条被驳回，需要重新提交` : '' }}</p>
          <p v-if="rec.status === 'withdrawn'" class="hint">这次巡检已撤回，记录不生效。{{ rec.canResubmit ? '今天之内可以修改后重新提交。' : '' }}</p>
          <p v-else-if="rec.withdrawBlock" class="hint">{{ rec.withdrawBlock }}。</p>
        </div>

        <p class="m-section">明细</p>
        <div v-for="it in rec.items" :key="it.id" class="m-card">
          <div class="row" style="align-items: flex-start">
            <div class="grow">
              <p class="name">{{ it.name }}</p>
              <p class="muted small">{{ it.location }} · {{ it.spec }}</p>
            </div>
            <p class="qty num" :class="{ void: it.status !== 'normal' }">{{ fmtQty(it.qty) }}<span> {{ it.unit }}</span></p>
          </div>
          <div class="row wrap" style="margin-top: 8px">
            <img v-for="(p, i) in it.photos.filter((p) => p.thumb)" :key="p.id" class="m-thumb" :src="p.thumb" alt="现场照片" @click="preview(it, i)" />
            <span v-if="it.photos.some((p) => p.purged)" class="muted small">照片已过期清理</span>
          </div>
          <div v-if="it.status !== 'normal' || it.resubmitOf" class="row wrap" style="margin-top: 8px; gap: 6px">
            <span v-if="it.status !== 'normal'" class="tag" :class="REJECT_TAG[it.status]">被驳回 · {{ REJECT_TEXT[it.status] }}</span>
            <span v-if="it.resubmitOf" class="tag">驳回后重交的记录</span>
          </div>
          <template v-if="it.status !== 'normal'">
            <p class="hint red">驳回原因：{{ it.rejectReason || '未填写' }}</p>
            <button v-if="it.status === 'rejected' && rec.status !== 'withdrawn'" class="m-btn primary slim" style="margin-top: 10px" @click="fixing = it">重新清点并提交</button>
            <RouterLink v-else-if="it.status === 'resubmitted' && it.resubmitInspectionId" class="link" :to="`/m/record/${it.resubmitInspectionId}`">看重交后的记录 ›</RouterLink>
            <p v-else-if="it.status === 'covered'" class="muted small" style="margin-top: 8px">之后已经有人巡检过这种物料，这条不用重交了。</p>
          </template>
        </div>
      </template>
    </div>

    <div v-if="rec && (rec.canWithdraw || rec.canResubmit)" class="m-bar">
      <div class="inner">
        <button v-if="rec.canWithdraw" class="m-btn" @click="withdraw">撤回这次巡检</button>
        <button v-if="rec.canResubmit" class="m-btn primary" @click="reedit">修改并重新提交</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.title {
  font-size: 18px;
  font-weight: 700;
}
.name {
  font-weight: 600;
  font-size: 15px;
}
.qty {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  flex: none;
}
.qty span {
  font-size: 12px;
  font-weight: 400;
  color: var(--ink3);
}
.qty.void {
  text-decoration: line-through;
  color: var(--ink3);
}
.hint {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--fill);
  font-size: 13px;
  color: var(--ink2);
}
.hint.red {
  background: var(--red-soft);
  color: #a62c22;
}
.link {
  display: inline-block;
  margin-top: 10px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
}
</style>
