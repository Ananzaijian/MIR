<script setup>
// 登记一条记录：数量 + 1～3 张照片。上传后当场显示查重结果。
import { ref, computed } from 'vue';
import { NavBar, Loading, showToast, showDialog, showImagePreview } from 'vant';
import { api, fmtCnDate } from '@/api';

const props = defineProps({
  material: { type: Object, required: true },
  qty: { type: [String, Number], default: '' },
  photos: { type: Array, default: () => [] },
  saveText: { type: String, default: '保存这条' },
  note: { type: String, default: '' },
});
const emit = defineEmits(['save', 'cancel']);

const qty = ref(props.qty === null ? '' : String(props.qty));
const photos = ref(props.photos.map((p) => ({ ...p })));
const added = []; // 本次新传的，取消时要删掉
const removed = []; // 本次移除的，保存时才真正删除
const uploading = ref(false);
const fileInput = ref(null);

const canAdd = computed(() => photos.value.length < 3 && !uploading.value);

function pickPhoto() {
  if (canAdd.value) fileInput.value.click();
}

async function onFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  uploading.value = true;
  let p;
  try {
    p = await api.upload(`/api/photos?materialId=${props.material.id}`, file);
  } catch (err) {
    showToast({ message: err.message, duration: 3000 });
    return;
  } finally {
    uploading.value = false;
  }
  added.push(p.id);
  photos.value.push(p);

  if (p.similar || p.offsite) {
    const lines = [];
    if (p.similar) {
      const who = p.similar.at ? `${fmtCnDate(p.similar.at)} ${p.similar.userName}` : p.similar.userName;
      lines.push(`这张照片与 ${who} 的照片相似${p.similar.materialName ? `（${p.similar.materialName}）` : ''}。`);
    }
    if (p.offsite) lines.push(p.exifTime ? '这张照片不是刚拍的。' : '读不到这张照片的拍摄时间，可能不是现场拍的。');
    lines.push('建议重拍。坚持使用的话，这条记录会进入审核。');
    try {
      await showDialog({
        title: p.similar ? '照片疑似重复' : '可能不是现场照片',
        message: lines.join('\n'),
        showCancelButton: true,
        confirmButtonText: '重拍',
        cancelButtonText: '坚持使用',
      });
      await remove(p, true);
      pickPhoto();
    } catch {
      /* 坚持使用 */
    }
  }
}

async function remove(p, now = false) {
  photos.value = photos.value.filter((x) => x.id !== p.id);
  const i = added.indexOf(p.id);
  if (i >= 0) {
    added.splice(i, 1);
    api.del(`/api/photos/${p.id}`).catch(() => {});
  } else if (!now) removed.push(p.id);
}

function preview(i) {
  showImagePreview({ images: photos.value.map((p) => p.url), startPosition: i });
}

function cancel() {
  for (const id of added) api.del(`/api/photos/${id}`).catch(() => {});
  emit('cancel');
}

function save() {
  const n = Number(qty.value);
  if (qty.value === '' || !Number.isFinite(n) || n < 0) return showToast('请填写数量');
  if (!photos.value.length) return showToast('至少拍一张照片');
  if (uploading.value) return showToast('照片还在上传');
  for (const id of removed) api.del(`/api/photos/${id}`).catch(() => {});
  emit('save', { qty: n, photos: photos.value });
}
</script>

<template>
  <div class="m-page">
    <NavBar title="登记数量" left-text="取消" @click-left="cancel" />
    <div class="m-pad">
      <div class="m-card">
        <p class="name">{{ material.name }}</p>
        <p class="ink2 small">{{ [material.spec, material.code].filter(Boolean).join(' · ') }}</p>
        <p style="margin-top: 8px"><span class="tag warm">{{ material.location || '未分配库位' }}</span></p>
      </div>
      <p v-if="note" class="m-card note">{{ note }}</p>

      <p class="m-section">现场清点的数量</p>
      <div class="m-card qty">
        <input v-model="qty" class="num" type="number" inputmode="decimal" min="0" step="any" placeholder="0" aria-label="数量" />
        <span class="muted">{{ material.unit }}</span>
      </div>

      <p class="m-section">现场照片（1～3 张）</p>
      <div class="grid">
        <div v-for="(p, i) in photos" :key="p.id" class="tile">
          <img :src="p.thumb" alt="现场照片" @click="preview(i)" />
          <button class="del" aria-label="删除照片" @click="remove(p)">×</button>
          <span v-if="p.similar" class="flag">疑似重复</span>
          <span v-else-if="p.offsite" class="flag">非现场</span>
        </div>
        <button v-if="photos.length < 3" class="tile add" :disabled="uploading" @click="pickPhoto">
          <Loading v-if="uploading" size="22" />
          <template v-else>
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
              <circle cx="12" cy="13" r="3.2" />
            </svg>
            <span>拍照</span>
          </template>
        </button>
      </div>
      <p v-if="uploading" class="muted small" style="margin-top: 8px">正在上传并比对历史照片…</p>
      <!-- capture 优先调起相机 -->
      <input ref="fileInput" type="file" accept="image/*" capture="environment" hidden @change="onFile" />
    </div>

    <div class="m-bar">
      <div class="inner">
        <button class="m-btn primary" :disabled="uploading" @click="save">{{ saveText }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.name {
  font-size: 18px;
  font-weight: 700;
}
.note {
  background: var(--red-soft);
  box-shadow: none;
  color: #a62c22;
  font-size: 13.5px;
}
.qty {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.qty input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font-size: 34px;
  font-weight: 700;
  padding: 0;
}
.qty input::placeholder {
  color: var(--line2);
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.tile {
  position: relative;
  aspect-ratio: 1;
  border-radius: 14px;
  overflow: hidden;
  background: var(--fill2);
}
.tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.tile.add {
  border: 1.5px dashed var(--line2);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: var(--ink2);
  font-size: 13px;
}
.del {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 50%;
  background: rgba(23, 23, 23, 0.6);
  color: #fff;
  font-size: 17px;
  line-height: 1;
}
.flag {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--amber);
  color: #fff;
  font-size: 11.5px;
  text-align: center;
  padding: 2px 0;
}
</style>
