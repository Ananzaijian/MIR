<script setup>
// 楼层俯视图：按网格坐标画货架、通道和障碍物。看板和布局预览共用。
import { computed, ref } from 'vue';
import { usePanZoom } from '@/board/panzoom.js';
import { layoutBounds, edgeRect } from '@shared/layout.js';

const props = defineProps({
  shelves: { type: Array, required: true }, // [{ code, gx, gy, facing, status? }]
  obstacles: { type: Array, default: () => [] },
  interactive: { type: Boolean, default: false },
  active: { type: [Number, String], default: null },
  zoomable: { type: Boolean, default: false }, // 滚轮缩放、拖动平移
});
const emit = defineEmits(['hover', 'leave', 'pick']);

const C = 52; // 一格的边长
const PAD = 26;
const b = computed(() => layoutBounds(props.shelves, props.obstacles));
const box = computed(() => ({ x: b.value.minX * C - PAD, y: b.value.minY * C - PAD, w: b.value.w * C + PAD * 2, h: b.value.h * C + PAD * 2 }));
const vb = computed(() => `${box.value.x} ${box.value.y} ${box.value.w} ${box.value.h}`);

const svg = ref(null);
const pz = usePanZoom(svg, () => box.value);
// 格子在屏幕上太小时不写编号，放大后再显示
const showCode = computed(() => (C / pz.unit.value) * pz.k.value >= 24);
const on = (fn) => (ev) => props.zoomable && fn(ev);
defineExpose({ zoomBy: pz.zoomBy, reset: pz.reset, k: pz.k });

const FILL = { idle: 'var(--st-idle)', done: 'var(--st-done)', overdue: 'var(--st-overdue)', rejected: 'var(--st-rejected)', empty: 'var(--st-empty)' };
const fill = (s) => FILL[s.status] || 'var(--st-idle)';
const dark = (s) => s.status === 'rejected' || s.status === 'done';
</script>

<template>
  <svg
    ref="svg"
    class="plan"
    :class="{ grab: zoomable && pz.k.value > 1, grabbing: pz.dragging.value }"
    :viewBox="vb"
    preserveAspectRatio="xMidYMid meet"
    role="img"
    aria-label="区域俯视图"
    @wheel="on(pz.onWheel)($event)"
    @pointerdown="on(pz.onPointerDown)($event)"
    @pointermove="on(pz.onPointerMove)($event)"
    @pointerup="pz.onPointerUp"
    @pointerleave="pz.onPointerUp"
    @click.capture="pz.onClickCapture"
  >
    <g :transform="pz.transform.value">
    <rect :x="b.minX * C - PAD + 2" :y="b.minY * C - PAD + 2" :width="b.w * C + PAD * 2 - 4" :height="b.h * C + PAD * 2 - 4" rx="16" fill="#fbfbfa" stroke="var(--line2)" stroke-width="1.5" />

    <g v-for="(o, i) in obstacles" :key="'o' + i">
      <template v-if="o.type === 'pillar'">
        <rect :x="o.x * C + 10" :y="o.y * C + 10" :width="o.w * C - 20" :height="o.h * C - 20" rx="4" fill="#cfcfcb" />
      </template>
      <template v-else-if="o.type === 'door' || o.type === 'entrance'">
        <rect :x="o.x * C + 3" :y="o.y * C + 3" :width="o.w * C - 6" :height="o.h * C - 6" rx="8" :fill="o.type === 'entrance' ? 'var(--fill)' : 'none'" stroke="var(--ink3)" stroke-width="1.5" stroke-dasharray="5 4" />
        <text :x="(o.x + o.w / 2) * C" :y="(o.y + o.h / 2) * C + 4" text-anchor="middle" class="lab">{{ o.label || (o.type === 'door' ? '门' : '入口') }}</text>
      </template>
      <template v-else>
        <rect :x="o.x * C + 3" :y="o.y * C + 14" :width="o.w * C - 6" :height="o.h * C - 28" rx="6" fill="var(--fill)" />
        <text :x="(o.x + o.w / 2) * C" :y="(o.y + o.h / 2) * C + 4" text-anchor="middle" class="lab">{{ o.label || '通道' }}</text>
      </template>
    </g>

    <g
      v-for="s in shelves"
      :key="s.code"
      class="shelf"
      :class="{ on: interactive, active: active != null && active === s.id }"
      :tabindex="interactive ? 0 : undefined"
      @mouseenter="interactive && emit('hover', s, $event)"
      @mousemove="interactive && emit('hover', s, $event)"
      @mouseleave="interactive && emit('leave')"
      @click="interactive && emit('pick', s)"
      @keydown.enter="interactive && emit('pick', s)"
    >
      <rect :x="s.gx * C + 3" :y="s.gy * C + 3" :width="C - 6" :height="C - 6" rx="7" :fill="fill(s)" />
      <!-- 朝向：取货面画一条深色边 -->
      <rect v-for="e in [edgeRect(s, C, 3, 9, 4)]" :key="'e'" :x="e.x" :y="e.y" :width="e.w" :height="e.h" rx="2" fill="#171717" opacity=".22" />
      <text v-if="showCode" :x="s.gx * C + C / 2" :y="s.gy * C + C / 2 + 4" text-anchor="middle" class="code" :fill="dark(s) ? '#fff' : '#3d3d3b'">{{ s.label ?? s.code }}</text>
    </g>
    </g>
  </svg>
</template>

<style scoped>
.plan {
  width: 100%;
  height: 100%;
  display: block;
  user-select: none;
}
.plan.grab {
  cursor: grab;
  touch-action: none;
}
.plan.grabbing,
.plan.grabbing .shelf.on {
  cursor: grabbing;
}
.lab {
  font-size: 11px;
  fill: var(--ink3);
}
.code {
  font-size: 12px;
  font-weight: 600;
  font-family: var(--num);
  pointer-events: none;
}
.shelf.on {
  cursor: pointer;
  outline: none;
}
.shelf rect {
  transition: opacity 0.15s;
}
.shelf.on:hover rect:first-child,
.shelf.on:focus-visible rect:first-child,
.shelf.active rect:first-child {
  stroke: var(--ink);
  stroke-width: 2;
}
</style>
