<script setup>
// 类别下拉：按大类分组列出小类。
// mode = 'leaf'：只能选小类（物料表单），可以留空；mode = 'filter'：还能选整个大类、“全部”和“未分类”（列表筛选）。
defineProps({
  tree: { type: Array, default: () => [] },
  mode: { type: String, default: 'leaf' },
  id: { type: String, default: undefined },
});
const model = defineModel({ type: [String, Number], default: '' });
</script>

<template>
  <select :id="id" v-model="model" class="select">
    <template v-if="mode === 'filter'">
      <option value="">全部类别</option>
      <option value="none">未分类</option>
    </template>
    <option v-else value="">（不分类）</option>
    <optgroup v-for="b in tree" :key="b.id" :label="b.name">
      <option v-if="mode === 'filter'" :value="b.id">{{ b.name }}（整个大类）</option>
      <option v-for="s in b.children" :key="s.id" :value="s.id">{{ mode === 'filter' ? '　' : '' }}{{ s.name }}</option>
    </optgroup>
  </select>
</template>
