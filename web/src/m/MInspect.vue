<script setup>
import { ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { NavBar, showConfirmDialog, showDialog, showToast, showLoadingToast, closeToast } from 'vant';
import { fmtQty, fmtClock, net } from '@/api';
import { draft, startDraft, clearDraft, reloadDraft } from './draft';
import { enqueue } from './offline/queue.js';
import { photoSrc, dropPhoto } from './offline/photos.js';
import MaterialPicker from './MaterialPicker.vue';
import ItemForm from './ItemForm.vue';
import Figure from '@/components/Figure.vue';

const router = useRouter();
reloadDraft();
if (!draft.data) startDraft();

const mode = ref('list'); // list | pick | form
const editing = ref(null); // { material, qty, photos, index }
const items = computed(() => draft.data?.items || []);
const taken = computed(() => items.value.map((i) => i.material.id));

// 今天已经有人巡检过的物料还能再登记，只轻提示一下
function hintOf(m) {
  const out = [];
  const today = new Date().setHours(0, 0, 0, 0);
  if (m.lastAt >= today) out.push(`今天已由${m.lastByMe ? '你' : m.lastUser}于 ${fmtClock(m.lastAt)} 巡检。可以再登记一次，当前数量取最新的一次。`);
  if (m.myRejected) out.push('这种物料你有记录被驳回了，这次登记提交后就不用再单独重交。');
  return out.join('\n');
}

function onPick(m) {
  editing.value = { material: m, qty: '', photos: [], index: -1 };
  mode.value = 'form';
}
function edit(i) {
  const it = items.value[i];
  editing.value = { material: it.material, qty: it.qty, photos: it.photos, index: i };
  mode.value = 'form';
}
function onSave({ qty, photos }) {
  const e = editing.value;
  const m = e.material;
  const row = {
    material: { id: m.id, code: m.code, name: m.name, spec: m.spec, unit: m.unit, location: m.location, locationName: m.locationName, lastAt: m.lastAt, lastUser: m.lastUser, lastByMe: m.lastByMe, myRejected: m.myRejected },
    qty,
    photos,
    at: Date.now(), // 在手机上登记的时间
  };
  if (e.index >= 0) draft.data.items[e.index] = row;
  else draft.data.items.push(row);
  // 新登记的回到选物料页，方便接着登记同一层的下一种
  mode.value = e.index >= 0 ? 'list' : 'pick';
  editing.value = null;
  showToast('已保存到草稿');
}
function onCancelForm() {
  mode.value = editing.value.index >= 0 ? 'list' : 'pick';
  editing.value = null;
}

async function removeItem(i) {
  const it = items.value[i];
  try {
    await showConfirmDialog({ title: '删除这条？', message: it.material.name });
  } catch {
    return;
  }
  for (const p of it.photos) dropPhoto(p);
  draft.data.items.splice(i, 1);
}

async function discard() {
  try {
    await showConfirmDialog({ title: '放弃这次巡检？', message: `草稿里的 ${items.value.length} 条记录和照片都会删除。`, confirmButtonText: '放弃' });
  } catch {
    return;
  }
  for (const it of items.value) for (const p of it.photos) dropPhoto(p);
  clearDraft();
  router.replace('/m');
}

async function submit() {
  if (!items.value.length) return;
  try {
    await showConfirmDialog({
      title: `提交 ${items.value.length} 条记录？`,
      message: net.online ? '当天内可以撤回后重新提交。' : '现在没网，先存在这台手机上，回到有网的地方会自动上传。',
      confirmButtonText: '提交',
    });
  } catch {
    return;
  }
  showLoadingToast({ message: '保存中…', forbidClick: true, duration: 0 });
  const n = items.value.length;
  try {
    await enqueue({
      startedAt: draft.data.startedAt,
      replaceId: draft.data.replaceId,
      items: items.value.map((i) => ({
        materialId: i.material.id,
        name: i.material.name,
        location: i.material.location,
        unit: i.material.unit,
        qty: i.qty,
        at: i.at || Date.now(),
        photos: i.photos.map((p) => (p.localId ? { localId: p.localId, takenAt: p.takenAt } : { id: p.id, thumb: p.thumb, url: p.url })),
      })),
    });
  } catch (e) {
    closeToast();
    showDialog({ title: '保存失败', message: '手机存储出错：' + (e?.message || e) });
    return;
  }
  closeToast();
  clearDraft();
  await showDialog({
    title: `已提交 ${n} 条`,
    message: net.online ? '辛苦了！正在上传，首页能看到上传进度。' : '辛苦了！现在没网，记录存在这台手机上，回到有网的地方会自动上传。\n上传完之前不要关闭或刷新本页。',
  }).catch(() => {});
  router.replace('/m');
}
</script>

<template>
  <MaterialPicker v-if="mode === 'pick'" :taken="taken" @pick="onPick" @cancel="mode = 'list'" />
  <ItemForm v-else-if="mode === 'form'" :material="editing.material" :qty="editing.qty" :photos="editing.photos" :hint="hintOf(editing.material)" @save="onSave" @cancel="onCancelForm" />

  <div v-else class="m-page">
    <NavBar :title="draft.data?.replaceId ? '修改后重新提交' : '本次巡检'" left-text="首页" :right-text="items.length ? '放弃' : ''" @click-left="router.replace('/m')" @click-right="discard" />
    <div class="m-pad">
      <div v-if="!items.length" class="none">
        <Figure kind="clipboard" :size="120" />
        <p class="ink2">还没登记物料</p>
        <p class="muted small">走到货架前，点下面的“添加物料”开始</p>
      </div>
      <template v-else>
        <p class="m-section">已登记 {{ items.length }} 条 · 草稿自动保存在这台手机上</p>
        <div v-for="(it, i) in items" :key="it.material.id" class="m-card item" @click="edit(i)">
          <img class="m-thumb" :src="photoSrc(it.photos[0])" alt="" />
          <div class="grow">
            <p class="name ellipsis">{{ it.material.name }}</p>
            <p class="muted small ellipsis">{{ it.material.location }} · {{ it.material.spec }}</p>
            <p class="tags">
              <span class="tag">{{ it.photos.length }} 张照片</span>
            </p>
          </div>
          <div class="right">
            <p class="qty num">{{ fmtQty(it.qty) }}<span> {{ it.material.unit }}</span></p>
            <button class="rm" @click.stop="removeItem(i)">删除</button>
          </div>
        </div>
      </template>
    </div>

    <div class="m-bar">
      <div class="inner">
        <button class="m-btn" :class="{ primary: !items.length }" @click="mode = 'pick'">＋ 添加物料</button>
        <button v-if="items.length" class="m-btn primary" @click="submit">提交（{{ items.length }}）</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.none {
  text-align: center;
  padding: 56px 0 20px;
}
.item {
  display: flex;
  align-items: center;
  gap: 12px;
}
.name {
  font-weight: 600;
  font-size: 15px;
}
.tags {
  display: flex;
  gap: 5px;
  margin-top: 5px;
  flex-wrap: wrap;
}
.right {
  text-align: right;
  flex: none;
}
.qty {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
}
.qty span {
  font-size: 12px;
  font-weight: 400;
  color: var(--ink3);
}
.rm {
  border: 0;
  background: transparent;
  color: var(--ink3);
  font-size: 12.5px;
  padding: 6px 0 0 10px;
}
</style>
