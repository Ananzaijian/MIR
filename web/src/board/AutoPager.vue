<script setup>
// 看板右侧的列表：能放几行就显示几行（按容器高度和行高算），放不下的自动翻页。
// 列表本身不撑高卡片：容器高度由卡片分到的空间决定，列表只是填进去。
import { ref, computed, watch, onMounted, onBeforeUnmount, onUnmounted, nextTick } from 'vue';

const props = defineProps({
  items: { type: Array, required: true },
  interval: { type: Number, default: 8000 }, // 翻页间隔
  rowKey: { type: String, default: 'id' },
});
const emit = defineEmits(['info']);

const wrap = ref(null);
const per = ref(3);
const page = ref(0);
const pages = computed(() => Math.max(1, Math.ceil(props.items.length / per.value)));
const visible = computed(() => props.items.slice(page.value * per.value, page.value * per.value + per.value));

let rowH = 0;
function measure() {
  const el = wrap.value;
  if (!el) return;
  const li = el.querySelector('li');
  if (li && li.offsetHeight) rowH = li.offsetHeight;
  const h = el.clientHeight;
  per.value = Math.max(1, Math.floor(h / (rowH || 26)));
}

watch(pages, (n) => {
  if (page.value >= n) page.value = 0;
});
watch([page, pages], () => emit('info', { page: page.value + 1, pages: pages.value }), { immediate: true });
// 数据刷新后行可能变化（比如第一次拿到数据），重新量一次
watch(() => props.items.length, () => nextTick(measure));

let ro, timer;
onMounted(() => {
  ro = new ResizeObserver(measure);
  ro.observe(wrap.value);
  nextTick(measure);
  timer = setInterval(() => {
    if (pages.value > 1 && document.visibilityState === 'visible') page.value = (page.value + 1) % pages.value;
  }, props.interval);
});
// 列表被移除（比如数据清空换成“没有xx”的提示）时，告诉外面清掉页码，免得标题上挂着旧页码
onBeforeUnmount(() => emit('info', null));
onUnmounted(() => {
  ro?.disconnect();
  clearInterval(timer);
});
</script>

<template>
  <div ref="wrap" class="autopager">
    <Transition name="page" mode="out-in">
      <ul :key="page">
        <template v-for="(it, i) in visible" :key="it[rowKey] ?? i">
          <slot :item="it" />
        </template>
      </ul>
    </Transition>
  </div>
</template>

<style scoped>
.autopager {
  flex: 1 1 0;
  min-height: 78px; /* 至少三行 */
  overflow: hidden;
  margin-top: 6px;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  font-size: 12.5px;
}
.page-enter-active,
.page-leave-active {
  transition: opacity 0.25s;
}
.page-enter-from,
.page-leave-to {
  opacity: 0;
}
</style>
