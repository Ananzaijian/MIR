<script setup>
// 翻页条：总数、每页条数、页码、跳页。固定在卡片底部，表格再长也看得到。
import { computed, ref } from 'vue';

const props = defineProps({
  page: { type: Number, required: true },
  size: { type: Number, required: true },
  total: { type: Number, required: true },
  sizes: { type: Array, default: () => [] }, // 传了就显示“每页 N 条”
  unit: { type: String, default: '条' },
  compact: { type: Boolean, default: false }, // 窄的地方（抽屉）用：一行放下，只留总数、箭头和页码，当前页前后各一页
});
const emit = defineEmits(['update:page', 'update:size']);

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.size)));
const from = computed(() => (props.total ? (props.page - 1) * props.size + 1 : 0));
const to = computed(() => Math.min(props.total, props.page * props.size));

// 页码：首尾各一页，当前页前后各两页，中间用省略号
const items = computed(() => {
  const n = pages.value;
  const cur = props.page;
  const set = new Set([1, n]);
  const near = props.compact ? 1 : 2;
  for (let i = cur - near; i <= cur + near; i++) if (i >= 1 && i <= n) set.add(i);
  const list = [...set].sort((a, b) => a - b);
  const out = [];
  list.forEach((p, i) => {
    if (i && p - list[i - 1] > 1) out.push({ gap: true, key: 'g' + p });
    out.push({ p, key: p });
  });
  return out;
});

function go(p) {
  const n = Math.min(pages.value, Math.max(1, Math.round(Number(p)) || 1));
  if (n !== props.page) emit('update:page', n);
}

const jump = ref('');
function doJump() {
  if (jump.value !== '') go(jump.value);
  jump.value = '';
}
</script>

<template>
  <nav class="pager" :class="{ compact }" aria-label="翻页">
    <span class="info">
      共 <b class="num">{{ total }}</b> {{ unit }}<template v-if="total && !compact"> · 第 <span class="num">{{ from }}–{{ to }}</span> {{ unit }}</template>
    </span>
    <label v-if="sizes.length" class="row">
      每页
      <select class="select sm" :value="size" aria-label="每页条数" @change="emit('update:size', Number($event.target.value))">
        <option v-for="s in sizes" :key="s" :value="s">{{ s }}</option>
      </select>
      {{ unit }}
    </label>
    <span class="grow"></span>
    <button class="btn sm" :disabled="page <= 1" :aria-label="compact ? '上一页' : undefined" @click="go(page - 1)">{{ compact ? '‹' : '‹ 上一页' }}</button>
    <template v-for="it in items" :key="it.key">
      <span v-if="it.gap" class="gap">…</span>
      <button v-else class="pg num" :class="{ on: it.p === page }" :aria-current="it.p === page ? 'page' : undefined" @click="go(it.p)">{{ it.p }}</button>
    </template>
    <button class="btn sm" :disabled="page >= pages" :aria-label="compact ? '下一页' : undefined" @click="go(page + 1)">{{ compact ? '›' : '下一页 ›' }}</button>
    <label v-if="pages > 7 && !compact" class="row">
      跳到
      <input v-model="jump" class="input sm num" type="number" min="1" :max="pages" aria-label="跳到第几页" @keydown.enter="doJump" @blur="doJump" />
      页
    </label>
  </nav>
</template>

<style scoped>
.pager {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 10px 14px;
  font-size: 12.5px;
  color: var(--ink2);
  background: var(--panel);
  border-top: 1px solid var(--line);
  border-radius: 0 0 14px 14px;
}
.info {
  margin-right: 10px;
}
.compact {
  flex-wrap: nowrap;
  gap: 4px;
}
.compact .btn.sm {
  min-width: 28px;
  justify-content: center;
}
.info b {
  color: var(--ink);
}
.row {
  gap: 5px;
  margin-right: 6px;
}
.sm {
  height: 28px;
  padding: 0 6px;
  font-size: 12.5px;
}
.input.sm {
  width: 52px;
  text-align: center;
}
.pg {
  min-width: 28px;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink2);
  font-size: 12.5px;
  cursor: pointer;
}
.pg:hover {
  background: var(--fill2);
}
.pg.on {
  background: var(--ink);
  color: #fff;
  font-weight: 600;
}
.gap {
  color: var(--ink3);
  padding: 0 2px;
}
</style>
