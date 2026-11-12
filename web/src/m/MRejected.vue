<script setup>
// 被驳回的记录：看原因和原记录，重新填数量、重新拍照，只重交这一条（不限当天）
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { NavBar, showToast, showImagePreview, showDialog } from 'vant';
import { api, fmtAgo, fmtQty, REJECT_TEXT, REJECT_TAG } from '@/api';
import ItemForm from './ItemForm.vue';
import Figure from '@/components/Figure.vue';
import './draft'; // 引入手机端样式

const router = useRouter();
const data = ref(null);
const error = ref('');
const fixing = ref(null);

async function load() {
  try {
    data.value = await api.get('/api/rejections/mine');
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
onMounted(load);

async function onFix({ qty, photos }) {
  try {
    await api.post(`/api/items/${fixing.value.id}/resubmit`, { qty, photoIds: photos.map((p) => p.id) });
  } catch (e) {
    await showDialog({ title: '重交失败', message: e.message }).catch(() => {});
    if (e.status === 400) {
      // 多半是别人刚巡检过，这条已经自动结案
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
    <NavBar title="被驳回的记录" left-text="首页" @click-left="router.replace('/m')" />
    <div class="m-pad">
      <p v-if="error" class="m-card" style="color: var(--red)">{{ error }}</p>
      <p v-else-if="!data" class="empty">加载中…</p>
      <template v-else>
        <div v-if="!data.pending.length" class="none">
          <Figure kind="done" :size="100" />
          <p class="ink2">没有需要重交的记录</p>
        </div>
        <template v-else>
          <p class="m-section">待重新提交 · {{ data.pending.length }} 条</p>
          <div v-for="it in data.pending" :key="it.id" class="m-card">
            <div class="row" style="align-items: flex-start">
              <div class="grow">
                <p class="name">{{ it.name }}</p>
                <p class="muted small">{{ it.location || '未分配库位' }} · {{ it.spec }}</p>
              </div>
              <p class="qty num void">{{ fmtQty(it.qty) }}<span> {{ it.unit }}</span></p>
            </div>
            <p class="reason">驳回原因：{{ it.rejectReason || '未填写' }}</p>
            <div class="row wrap" style="margin-top: 10px">
              <img v-for="(p, i) in it.photos.filter((p) => p.thumb)" :key="p.id" class="m-thumb" :src="p.thumb" alt="被驳回的照片" @click="preview(it, i)" />
              <span class="grow muted small" style="align-self: flex-end">原记录 {{ fmtAgo(it.submittedAt) }}<br />{{ fmtAgo(it.rejectedAt) }} 被驳回</span>
            </div>
            <button class="m-btn primary go" @click="fixing = it">重新清点并提交</button>
          </div>
        </template>

        <template v-if="data.closed.length">
          <p class="m-section">已处理 · 最近 {{ data.closed.length }} 条</p>
          <RouterLink
            v-for="it in data.closed"
            :key="it.id"
            class="m-card tap done"
            :to="it.resubmitInspectionId ? `/m/record/${it.resubmitInspectionId}` : `/m/record/${it.inspectionId}`"
          >
            <div class="grow">
              <p class="name">{{ it.name }}</p>
              <p class="muted small ellipsis">{{ it.location }} · {{ it.rejectReason }}</p>
            </div>
            <span class="tag" :class="REJECT_TAG[it.status]">{{ REJECT_TEXT[it.status] }}</span>
          </RouterLink>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.none {
  text-align: center;
  padding: 40px 0 10px;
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
.reason {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--red-soft);
  color: #a62c22;
  font-size: 13.5px;
}
.go {
  width: 100%;
  margin-top: 12px;
  height: 44px;
  font-size: 15px;
}
.done {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: inherit;
}
</style>
