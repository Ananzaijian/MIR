<script setup>
import { ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { NavBar, showConfirmDialog, showDialog, showToast, showLoadingToast, closeToast } from 'vant';
import { api, fmtQty } from '@/api';
import { draft, startDraft, clearDraft, reloadDraft } from './draft';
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
const flagged = computed(() => items.value.filter((i) => i.photos.some((p) => p.similar || p.offsite)).length);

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
  const row = { material: { id: m.id, code: m.code, name: m.name, spec: m.spec, unit: m.unit, location: m.location }, qty, photos };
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
  for (const p of it.photos) api.del(`/api/photos/${p.id}`).catch(() => {});
  draft.data.items.splice(i, 1);
}

async function discard() {
  try {
    await showConfirmDialog({ title: '放弃这次巡检？', message: `草稿里的 ${items.value.length} 条记录和照片都会删除。`, confirmButtonText: '放弃' });
  } catch {
    return;
  }
  for (const it of items.value) for (const p of it.photos) api.del(`/api/photos/${p.id}`).catch(() => {});
  clearDraft();
  router.replace('/m');
}

async function submit() {
  if (!items.value.length) return;
  try {
    await showConfirmDialog({
      title: `提交 ${items.value.length} 条记录？`,
      message: flagged.value ? `其中 ${flagged.value} 条的照片存疑，提交后会进入审核。` : '当天内可以撤回后重新提交。',
      confirmButtonText: '提交',
    });
  } catch {
    return;
  }
  showLoadingToast({ message: '提交中…', forbidClick: true, duration: 0 });
  let r;
  try {
    r = await api.post('/api/inspections', {
      startedAt: draft.data.startedAt,
      replaceId: draft.data.replaceId || undefined,
      items: items.value.map((i) => ({ materialId: i.material.id, qty: i.qty, photoIds: i.photos.map((p) => p.id) })),
    });
  } catch (e) {
    closeToast();
    showDialog({ title: '提交失败', message: e.message });
    return;
  }
  closeToast();
  const n = items.value.length;
  clearDraft();
  const notes = [];
  if (r.suspects) notes.push(`${r.suspects} 条照片存疑，已进入审核。`);
  if (r.copy.flagged) notes.push(`${r.copy.same}/${r.copy.total} 条数量与上次完全相同，已标记为“数量疑似照抄”。这只是提示，如果确实没变化不用担心。`);
  await showDialog({ title: `已提交 ${n} 条`, message: notes.join('\n') || '辛苦了！' }).catch(() => {});
  router.replace(`/m/record/${r.id}`);
}
</script>

<template>
  <MaterialPicker v-if="mode === 'pick'" :taken="taken" @pick="onPick" @cancel="mode = 'list'" />
  <ItemForm v-else-if="mode === 'form'" :material="editing.material" :qty="editing.qty" :photos="editing.photos" @save="onSave" @cancel="onCancelForm" />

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
          <img class="m-thumb" :src="it.photos[0]?.thumb" alt="" />
          <div class="grow">
            <p class="name ellipsis">{{ it.material.name }}</p>
            <p class="muted small ellipsis">{{ it.material.location }} · {{ it.material.spec }}</p>
            <p class="tags">
              <span class="tag">{{ it.photos.length }} 张照片</span>
              <span v-if="it.photos.some((p) => p.similar)" class="tag amber">疑似重复</span>
              <span v-if="it.photos.some((p) => p.offsite)" class="tag amber">非现场</span>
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
