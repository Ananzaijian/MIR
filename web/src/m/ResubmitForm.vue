<script setup>
// 重交一条被驳回的记录：重新填数量、重新拍照。驳回列表和巡检记录页共用。
import { showToast, showDialog } from 'vant';
import { api } from '@/api';
import ItemForm from './ItemForm.vue';
import { uploadNow } from './offline/queue.js';
import { dropPhoto } from './offline/photos.js';

const props = defineProps({ item: { type: Object, required: true } }); // 被驳回的记录
const emit = defineEmits(['done', 'cancel']); // done：已重交，或这条已经不需要重交了

async function onSave({ qty, photos }) {
  let photoIds = [];
  try {
    photoIds = await uploadNow(photos, props.item.materialId);
    await api.post(`/api/items/${props.item.id}/resubmit`, { qty, photoIds });
    for (const p of photos) dropPhoto(p);
  } catch (e) {
    if (e.status === 400) {
      // 不用重交了：刚传上去的照片没用了，手机上的也删掉
      for (const id of photoIds) api.del(`/api/photos/${id}`).catch(() => {});
      for (const p of photos) dropPhoto(p);
    }
    if (e.network) {
      await showDialog({ title: '没网，传不上去', message: '重交要联网。照片已经存在手机上，到有网的地方再点“重新提交”。' }).catch(() => {});
      return;
    }
    await showDialog({ title: '重交失败', message: e.message }).catch(() => {});
    // 400 多半是别人刚巡检过、这条已经自动结案，回列表刷新；网络错误留在表单里重试
    if (e.status === 400) emit('done');
    return;
  }
  showToast('已重新提交');
  emit('done');
}
</script>

<template>
  <ItemForm
    title="重新清点"
    :material="{ id: item.materialId, code: item.code, name: item.name, spec: item.spec, unit: item.unit, location: item.location }"
    :note="`驳回原因：${item.rejectReason || '未填写'}\n请到现场重新清点、重新拍照。`"
    save-text="重新提交"
    @save="onSave"
    @cancel="emit('cancel')"
  />
</template>
