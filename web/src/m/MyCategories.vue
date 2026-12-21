<script setup>
// 底部弹层：选我负责的类别（大类可整选，也可展开选小类）。选物料时默认只看这些类别。
import { ref, watch } from 'vue';
import { Popup, showToast } from 'vant';
import { cats, saveMine } from './categories.js';
import CategoryScopePicker from '@/components/CategoryScopePicker.vue';

const show = defineModel('show', { type: Boolean, default: false });
const picked = ref([]);
const busy = ref(false);
watch(show, (v) => {
  if (v) picked.value = [...cats.mine];
});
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
  <Popup v-model:show="show" position="bottom" round closeable :style="{ maxHeight: '85vh' }">
    <div class="m-pad sheet">
      <h3>我负责的类别</h3>
      <p class="muted small">可点大类整类负责，也可展开只勾部分小类。搜索物料时默认只看这些类别，随时可切到“全部”；一个都不选表示不限。</p>
      <p v-if="!cats.tree.length" class="muted" style="padding: 24px 0">还没有类别，请让管理员先建好类别。</p>
      <div v-else-if="show" class="picker-wrap">
        <CategoryScopePicker v-model="picked" :tree="cats.tree" max-height="46vh" />
      </div>
      <button class="m-btn primary block" :disabled="busy" @click="save">保存{{ picked.length ? `（${picked.length} 项）` : '' }}</button>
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
.picker-wrap {
  margin: 14px 0 18px;
}
.block {
  width: 100%;
}
</style>
