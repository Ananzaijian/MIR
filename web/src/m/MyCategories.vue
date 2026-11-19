<script setup>
// 底部弹层：选我负责的大类（多选）。选物料时默认只看这些大类。
import { ref, watch } from 'vue';
import { Popup, showToast } from 'vant';
import { cats, saveMine } from './categories.js';

const show = defineModel('show', { type: Boolean, default: false });
const picked = ref([]);
const busy = ref(false);
watch(show, (v) => {
  if (v) picked.value = [...cats.mine];
});
function toggle(id) {
  const i = picked.value.indexOf(id);
  if (i >= 0) picked.value.splice(i, 1);
  else picked.value.push(id);
}
async function save() {
  busy.value = true;
  try {
    await saveMine(picked.value);
    show.value = false;
    showToast('已保存');
  } catch (e) {
    showToast(e.message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Popup v-model:show="show" position="bottom" round closeable :style="{ maxHeight: '80vh' }">
    <div class="m-pad sheet">
      <h3>我负责的大类</h3>
      <p class="muted small">搜索物料时默认只显示这些大类，随时可以切到“全部”。一个都不选表示不限。</p>
      <p v-if="!cats.tree.length" class="muted" style="padding: 24px 0">还没有类别，请让管理员先建好类别。</p>
      <div class="chips">
        <button v-for="b in cats.tree" :key="b.id" class="chip" :class="{ on: picked.includes(b.id) }" @click="toggle(b.id)">{{ b.name }}</button>
      </div>
      <button class="m-btn primary block" :disabled="busy" @click="save">保存{{ picked.length ? `（${picked.length} 个）` : '' }}</button>
    </div>
  </Popup>
</template>

<style scoped>
.sheet {
  padding-top: 20px;
  padding-bottom: calc(16px + env(safe-area-inset-bottom));
}
h3 {
  font-size: 17px;
  margin-bottom: 4px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 16px 0 20px;
  max-height: 50vh;
  overflow: auto;
}
.chip {
  border: 0;
  border-radius: 999px;
  padding: 8px 14px;
  font-size: 14.5px;
  background: var(--fill2);
  color: var(--ink2);
}
.chip.on {
  background: var(--ink);
  color: #fff;
}
.block {
  width: 100%;
}
</style>
