<script setup>
// 2.5D 等轴测总览：各层楼板上下错开，货架画成立体方块。
// 方块顶面是货架状态（取最严重的），侧面按货架层分段，各层显示自己的状态。
import { computed } from 'vue';
import { layoutBounds } from '@shared/layout.js';

const props = defineProps({ floors: { type: Array, required: true } });
const emit = defineEmits(['enter', 'hover', 'leave']);

const A = 30; // 一格在屏幕上的半宽
const B = 15; // 半高（2:1 等轴测）
const LV = 7; // 每个货架层的高度
const SLAB = 9; // 楼板厚度
const IN = 0.1; // 货架四周留缝

// [顶面, 左侧面, 右侧面]
const COLORS = {
  idle: ['#dde1e7', '#c9ced6', '#b9bfc8'],
  done: ['#86cda1', '#6fbd8d', '#5eab7c'],
  overdue: ['#f5c26b', '#ecae49', '#dc9c36'],
  pending: ['#ee8479', '#e5695d', '#d4574c'],
  empty: ['#f1f0ee', '#e6e5e2', '#dbdad6'],
};

const P = (x, y, z = 0) => [(x - y) * A, (x + y) * B - z];
const pts = (list) => list.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');

const scene = computed(() => {
  // 楼层从高到低画：高层在上方偏左，低层在下方偏右
  const list = [...props.floors].reverse();
  let oy = 0;
  let ox = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const out = list.map((f, i) => {
    const b = layoutBounds(f.shelves, f.obstacles);
    const x0 = b.minX - 0.6, y0 = b.minY - 0.6, x1 = b.maxX + 0.6, y1 = b.maxY + 0.6;
    const corners = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
    const top = Math.min(...corners.map((c) => c[1]));
    const left = Math.min(...corners.map((c) => c[0]));
    const w = Math.max(...corners.map((c) => c[0])) - left;
    const h = Math.max(...corners.map((c) => c[1])) - top;
    const maxLv = Math.max(1, ...f.shelves.map((s) => s.levels.length));
    if (i > 0) ox += w * 0.26;
    const dx = ox - left;
    const dy = oy - top + maxLv * LV;
    oy += h * 0.7 + maxLv * LV + 34;

    const shelves = [...f.shelves]
      .sort((a, c) => a.gx + a.gy - (c.gx + c.gy) || a.gx - c.gx)
      .map((s) => {
        const sx0 = s.gx + IN, sy0 = s.gy + IN, sx1 = s.gx + 1 - IN, sy1 = s.gy + 1 - IN;
        const n = Math.max(1, s.levels.length);
        const bands = [];
        for (let k = 0; k < n; k++) {
          const c = COLORS[s.levels[k]?.status || 'empty'];
          const z0 = k * LV, z1 = (k + 1) * LV;
          bands.push({ fill: c[1], d: pts([P(sx0, sy1, z0), P(sx1, sy1, z0), P(sx1, sy1, z1), P(sx0, sy1, z1)]) });
          bands.push({ fill: c[2], d: pts([P(sx1, sy1, z0), P(sx1, sy0, z0), P(sx1, sy0, z1), P(sx1, sy1, z1)]) });
        }
        const z = n * LV;
        return { key: 's' + s.id, order: s.gx + s.gy, s, bands, top: pts([P(sx0, sy0, z), P(sx1, sy0, z), P(sx1, sy1, z), P(sx0, sy1, z)]), topFill: COLORS[s.status][0] };
      });

    const obstacles = f.obstacles.map((o) => {
      if (o.type === 'pillar') {
        const px0 = o.x + 0.3, py0 = o.y + 0.3, px1 = o.x + o.w - 0.3, py1 = o.y + o.h - 0.3, z = 34;
        return {
          type: 'pillar',
          order: o.x + o.y,
          faces: [
            { fill: '#c4c4c0', d: pts([P(px0, py1), P(px1, py1), P(px1, py1, z), P(px0, py1, z)]) },
            { fill: '#b3b3ae', d: pts([P(px1, py1), P(px1, py0), P(px1, py0, z), P(px1, py1, z)]) },
            { fill: '#d6d6d2', d: pts([P(px0, py0, z), P(px1, py0, z), P(px1, py1, z), P(px0, py1, z)]) },
          ],
        };
      }
      return { type: o.type, d: pts([P(o.x + 0.08, o.y + 0.08), P(o.x + o.w - 0.08, o.y + 0.08), P(o.x + o.w - 0.08, o.y + o.h - 0.08), P(o.x + 0.08, o.y + o.h - 0.08)]) };
    });

    const counts = { pending: 0, overdue: 0, done: 0, idle: 0 };
    for (const s of f.shelves) if (counts[s.status] != null) counts[s.status]++;

    const lab = P(x0, y1);
    minX = Math.min(minX, left + dx - 120);
    maxX = Math.max(maxX, left + dx + w + 10);
    minY = Math.min(minY, top + dy - maxLv * LV - 44);
    maxY = Math.max(maxY, top + dy + h + SLAB + 12);
    return {
      f,
      t: `translate(${dx.toFixed(1)},${dy.toFixed(1)})`,
      slabTop: pts(corners),
      slabL: pts([corners[3], corners[2], [corners[2][0], corners[2][1] + SLAB], [corners[3][0], corners[3][1] + SLAB]]),
      slabR: pts([corners[2], corners[1], [corners[1][0], corners[1][1] + SLAB], [corners[2][0], corners[2][1] + SLAB]]),
      // 货架和柱子按远近一起排序，近处的盖住远处的
      solids: [...shelves, ...obstacles.filter((o) => o.type === 'pillar').map((o, k) => ({ ...o, key: 'p' + k }))].sort((a, c) => a.order - c.order),
      flats: obstacles.filter((o) => o.type !== 'pillar'),
      lab,
      counts,
    };
  });
  return { floors: out, vb: `${minX} ${minY} ${maxX - minX} ${maxY - minY}` };
});
</script>

<template>
  <svg class="iso" :viewBox="scene.vb" preserveAspectRatio="xMidYMid meet" role="img" aria-label="仓库等轴测总览">
    <g
      v-for="fl in scene.floors"
      :key="fl.f.id"
      class="floor"
      :transform="fl.t"
      tabindex="0"
      role="button"
      :aria-label="`进入 ${fl.f.name} 俯视图`"
      @click="emit('enter', fl.f)"
      @keydown.enter="emit('enter', fl.f)"
    >
      <polygon :points="fl.slabL" fill="#deddd9" />
      <polygon :points="fl.slabR" fill="#d2d1cc" />
      <polygon class="slab" :points="fl.slabTop" />
      <polygon v-for="(o, i) in fl.flats" :key="'f' + i" :points="o.d" :fill="o.type === 'door' ? 'none' : '#f0efed'" :stroke="o.type === 'door' ? '#9a9a97' : 'none'" stroke-dasharray="4 3" />

      <template v-for="sh in fl.solids" :key="sh.key">
        <g v-if="sh.faces">
          <polygon v-for="(fc, j) in sh.faces" :key="j" :points="fc.d" :fill="fc.fill" />
        </g>
        <g v-else class="box" @mouseenter="emit('hover', sh.s, $event)" @mousemove="emit('hover', sh.s, $event)" @mouseleave="emit('leave')">
          <polygon v-for="(b, i) in sh.bands" :key="i" :points="b.d" :fill="b.fill" stroke="#ffffff" stroke-opacity=".55" stroke-width=".6" />
          <polygon class="top" :points="sh.top" :fill="sh.topFill" />
        </g>
      </template>

      <g :transform="`translate(${fl.lab[0] - 104},${fl.lab[1] - 30})`">
        <text class="fname" x="0" y="0">{{ fl.f.name }}</text>
        <text class="fsub" x="0" y="18">{{ fl.f.shelves.length }} 个货架</text>
        <text class="fsub" x="0" y="34">
          <tspan v-if="fl.counts.pending" fill="#d4574c">● {{ fl.counts.pending }}&#160;&#160;</tspan>
          <tspan v-if="fl.counts.overdue" fill="#dc9c36">● {{ fl.counts.overdue }}&#160;&#160;</tspan>
          <tspan fill="#5eab7c">● {{ fl.counts.done }}</tspan>
        </text>
        <text class="fgo" x="0" y="54">点击进入 ›</text>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.iso {
  width: 100%;
  height: 100%;
  display: block;
}
.floor {
  cursor: pointer;
  outline: none;
}
.slab {
  fill: #fbfbfa;
  stroke: var(--line2);
  stroke-width: 1;
  transition: fill 0.15s;
}
.floor:hover .slab,
.floor:focus-visible .slab {
  fill: #ffffff;
  stroke: var(--ink3);
}
.box .top {
  stroke: #ffffff;
  stroke-opacity: 0.7;
  stroke-width: 0.6;
}
.box:hover .top {
  stroke: var(--ink);
  stroke-opacity: 1;
  stroke-width: 1.4;
}
.fname {
  font-size: 26px;
  font-weight: 700;
  font-family: var(--num);
  fill: var(--ink);
}
.fsub {
  font-size: 11.5px;
  fill: var(--ink3);
}
.fgo {
  font-size: 11.5px;
  fill: var(--ink2);
  opacity: 0;
  transition: opacity 0.15s;
}
.floor:hover .fgo,
.floor:focus-visible .fgo {
  opacity: 1;
}
</style>
