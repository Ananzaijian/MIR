<script setup>
// 2.5D 等轴测总览：各层楼板上下错开，货架画成立体方块。
// 方块顶面是货架状态（取最严重的），侧面按货架层分段，各层显示自己的状态。
//
// 楼层排布是自动算的：下一层的楼板贴着上一层的斜边错开摆放（不会互相遮挡），
// 在几种错开方式里挑一个能把画面撑得最满的。楼层很大时自动简化方块的细节，并支持缩放。
import { computed, ref } from 'vue';
import { layoutBounds } from '@shared/layout.js';
import { usePanZoom } from './panzoom.js';

const props = defineProps({ floors: { type: Array, required: true } });
const emit = defineEmits(['enter', 'hover', 'leave']);

const A = 30; // 一格在屏幕上的半宽（SVG 单位）
const B = 15; // 半高（2:1 等轴测）
const LV = 7; // 每个货架层的高度
const SLAB = 9; // 楼板厚度
const GAP = 22; // 相邻楼层之间留的空
const IN = 0.1; // 货架四周留缝
const EDGE = 0.6; // 楼板比货架外框多出的一圈
const LABEL_W = 118; // 楼层标签占的宽度（像素）
const LABEL_H = 78;
const PAD = 14; // 画面四周留白（像素）

// [顶面, 左侧面, 右侧面]
const COLORS = {
  idle: ['#dde1e7', '#c9ced6', '#b9bfc8'],
  done: ['#86cda1', '#6fbd8d', '#5eab7c'],
  overdue: ['#f5c26b', '#ecae49', '#dc9c36'],
  rejected: ['#ee8479', '#e5695d', '#d4574c'],
  empty: ['#f1f0ee', '#e6e5e2', '#dbdad6'],
};

const P = (x, y, z = 0) => [(x - y) * A, (x + y) * B - z];
const pts = (list) => list.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');

const svg = ref(null);
const pz = usePanZoom(svg, () => layout.value.vb);

// ---------- 第一步：排布 ----------
// 在网格坐标里，每层楼板是一个矩形；屏幕上的“右下方”对应 x 变大，“左下方”对应 y 变大。
// 所以把下层贴着上层的右下边或左下边摆，就是让两个矩形在 x 或 y 方向上错开，不会遮挡。
function place(rects, t, pattern) {
  const out = [];
  rects.forEach((r, i) => {
    let ox = 0, oy = 0, side = pattern[i % pattern.length];
    if (i > 0) {
      const u = out[i - 1];
      const m = (r.z + SLAB + GAP) / (2 * B); // 要让出上层楼板的厚度和本层货架的高度
      if (side === 'R') {
        ox = u.X1 + m - r.x0;
        oy = u.Y1 - t * u.h - r.y0;
      } else {
        oy = u.Y1 + m - r.y0;
        ox = u.X1 - t * u.w - r.x0;
      }
      // 和更上面的楼层撞了就整体往下挪
      const hit = () =>
        out.some((e) => !(r.x0 + ox >= e.X1 + m || r.y0 + oy >= e.Y1 + m || e.X0 >= r.x1 + ox + m || e.Y0 >= r.y1 + oy + m));
      let guard = 0;
      while (hit() && guard++ < 400) {
        ox += 0.5;
        oy += 0.5;
      }
    }
    const X0 = r.x0 + ox, Y0 = r.y0 + oy, X1 = r.x1 + ox, Y1 = r.y1 + oy;
    out.push({
      ...r, ox, oy, X0, Y0, X1, Y1, side,
      left: (X0 - Y1) * A,
      right: (X1 - Y0) * A,
      top: Math.min((X0 + Y0) * B, (X0 + Y0 + 2 * EDGE) * B - r.z),
      bottom: (X1 + Y1) * B + SLAB,
      cornerY: { L: (X0 + Y1) * B, R: (X1 + Y0) * B },
    });
  });
  // 标签放在不会被下一层占住的那一侧
  out.forEach((f, i) => {
    const next = out[i + 1];
    f.labelSide = next ? (next.side === 'R' ? 'L' : 'R') : f.side === 'R' ? 'L' : 'R';
    if (out.length === 1) f.labelSide = 'L';
  });
  return out;
}

function measure(placed, cw, ch) {
  let u = 1;
  let box;
  // 标签按像素算大小，所以要迭代两次：先估比例，再把标签占的地方算进去
  for (let pass = 0; pass < 3; pass++) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of placed) {
      minX = Math.min(minX, f.left);
      maxX = Math.max(maxX, f.right);
      minY = Math.min(minY, f.top);
      maxY = Math.max(maxY, f.bottom);
      if (pass > 0) {
        const cy = f.cornerY[f.labelSide];
        if (f.labelSide === 'L') minX = Math.min(minX, f.left - LABEL_W * u);
        else maxX = Math.max(maxX, f.right + LABEL_W * u);
        minY = Math.min(minY, cy - (LABEL_H / 2) * u);
        maxY = Math.max(maxY, cy + (LABEL_H / 2) * u);
      }
    }
    box = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    u = Math.max(box.w / Math.max(1, cw - PAD * 2), box.h / Math.max(1, ch - PAD * 2));
  }
  return { u, vb: { x: box.x - PAD * u, y: box.y - PAD * u, w: box.w + PAD * 2 * u, h: box.h + PAD * 2 * u } };
}

const layout = computed(() => {
  const cw = pz.size.value.w || 960;
  const ch = pz.size.value.h || 600;
  // 从高层到低层
  const rects = [...props.floors].reverse().map((f) => {
    const b = layoutBounds(f.shelves, f.obstacles);
    const x0 = b.minX - EDGE, y0 = b.minY - EDGE, x1 = b.maxX + EDGE, y1 = b.maxY + EDGE;
    const maxLv = Math.max(1, ...f.shelves.map((s) => s.levels.length));
    return { f, x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, z: maxLv * LV };
  });
  let best = null;
  for (const pattern of [['R'], ['L'], ['R', 'L'], ['L', 'R']]) {
    for (const t of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const placed = place(rects, t, pattern);
      const m = measure(placed, cw, ch);
      if (!best || m.u < best.u - 1e-6) best = { ...m, placed };
    }
  }
  return best || { u: 1, vb: { x: 0, y: 0, w: 100, h: 100 }, placed: [] };
});

// ---------- 第二步：按屏幕上一格有多大决定画多细 ----------
// 2 = 侧面分层带描边；1 = 侧面分层不描边；0 = 只画三个面
const lod = computed(() => {
  const cellPx = ((2 * A) / layout.value.u) * pz.k.value;
  return cellPx >= 30 ? 2 : cellPx >= 15 ? 1 : 0;
});

const scene = computed(() => {
  const u = layout.value.u;
  const detail = lod.value;
  return layout.value.placed.map((pl) => {
    const f = pl.f;
    const corners = [P(pl.x0, pl.y0), P(pl.x1, pl.y0), P(pl.x1, pl.y1), P(pl.x0, pl.y1)];

    const shelves = f.shelves.map((s) => {
      const sx0 = s.gx + IN, sy0 = s.gy + IN, sx1 = s.gx + 1 - IN, sy1 = s.gy + 1 - IN;
      const n = Math.max(1, s.levels.length);
      const z = n * LV;
      const bands = [];
      if (detail === 0) {
        const c = COLORS[s.status];
        bands.push({ fill: c[1], d: pts([P(sx0, sy1), P(sx1, sy1), P(sx1, sy1, z), P(sx0, sy1, z)]) });
        bands.push({ fill: c[2], d: pts([P(sx1, sy1), P(sx1, sy0), P(sx1, sy0, z), P(sx1, sy1, z)]) });
      } else {
        for (let k = 0; k < n; k++) {
          const c = COLORS[s.levels[k]?.status || 'empty'];
          const z0 = k * LV, z1 = (k + 1) * LV;
          bands.push({ fill: c[1], d: pts([P(sx0, sy1, z0), P(sx1, sy1, z0), P(sx1, sy1, z1), P(sx0, sy1, z1)]) });
          bands.push({ fill: c[2], d: pts([P(sx1, sy1, z0), P(sx1, sy0, z0), P(sx1, sy0, z1), P(sx1, sy1, z1)]) });
        }
      }
      return { key: 's' + s.id, order: s.gx + s.gy, s, bands, top: pts([P(sx0, sy0, z), P(sx1, sy0, z), P(sx1, sy1, z), P(sx0, sy1, z)]), topFill: COLORS[s.status][0] };
    });

    const obstacles = f.obstacles.map((o, k) => {
      if (o.type === 'pillar') {
        const px0 = o.x + 0.3, py0 = o.y + 0.3, px1 = o.x + o.w - 0.3, py1 = o.y + o.h - 0.3, z = 34;
        return {
          key: 'p' + k,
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

    const counts = { rejected: 0, overdue: 0, done: 0, idle: 0 };
    for (const s of f.shelves) if (counts[s.status] != null) counts[s.status]++;

    const left = pl.labelSide === 'L';
    const corner = left ? P(pl.x0, pl.y1) : P(pl.x1, pl.y0);
    return {
      f,
      t: `translate(${((pl.ox - pl.oy) * A).toFixed(1)},${((pl.ox + pl.oy) * B).toFixed(1)})`,
      slabTop: pts(corners),
      slabL: pts([corners[3], corners[2], [corners[2][0], corners[2][1] + SLAB], [corners[3][0], corners[3][1] + SLAB]]),
      slabR: pts([corners[2], corners[1], [corners[1][0], corners[1][1] + SLAB], [corners[2][0], corners[2][1] + SLAB]]),
      // 货架和柱子按远近一起排序，近处的盖住远处的
      solids: [...shelves, ...obstacles.filter((o) => o.faces)].sort((a, c) => a.order - c.order),
      flats: obstacles.filter((o) => !o.faces),
      counts,
      // 标签的字号按像素定，不随仓库大小或缩放变化
      label: { x: corner[0] + (left ? -14 : 14) * u, y: corner[1], anchor: left ? 'end' : 'start', u },
    };
  });
});

const vbText = computed(() => {
  const v = layout.value.vb;
  return `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`;
});

defineExpose({ zoomBy: pz.zoomBy, reset: pz.reset, k: pz.k });
</script>

<template>
  <svg
    ref="svg"
    class="iso"
    :class="{ grab: pz.k.value > 1, grabbing: pz.dragging.value }"
    :viewBox="vbText"
    preserveAspectRatio="xMidYMid meet"
    role="img"
    aria-label="仓库等轴测总览"
    @wheel="pz.onWheel"
    @pointerdown="pz.onPointerDown"
    @pointermove="pz.onPointerMove"
    @pointerup="pz.onPointerUp"
    @pointerleave="pz.onPointerUp"
    @click.capture="pz.onClickCapture"
  >
    <g :transform="pz.transform.value">
      <g
        v-for="fl in scene"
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
        <polygon class="slab" :points="fl.slabTop" vector-effect="non-scaling-stroke" />
        <template v-if="lod > 0">
          <polygon v-for="(o, i) in fl.flats" :key="'f' + i" :points="o.d" :fill="o.type === 'door' ? 'none' : '#f0efed'" :stroke="o.type === 'door' ? '#9a9a97' : 'none'" stroke-dasharray="4 3" />
        </template>

        <g :class="'lod' + lod">
          <template v-for="sh in fl.solids" :key="sh.key">
            <g v-if="sh.faces">
              <polygon v-for="(fc, j) in sh.faces" :key="j" :points="fc.d" :fill="fc.fill" />
            </g>
            <g v-else class="box" @mouseenter="emit('hover', sh.s, $event)" @mousemove="emit('hover', sh.s, $event)" @mouseleave="emit('leave')">
              <polygon v-for="(b, i) in sh.bands" :key="i" class="side" :points="b.d" :fill="b.fill" />
              <polygon class="top" :points="sh.top" :fill="sh.topFill" vector-effect="non-scaling-stroke" />
            </g>
          </template>
        </g>

        <g :transform="`translate(${fl.label.x.toFixed(1)},${fl.label.y.toFixed(1)}) scale(${(fl.label.u / pz.k.value).toFixed(4)})`" :text-anchor="fl.label.anchor">
          <text class="fname" x="0" y="-8">{{ fl.f.name }}</text>
          <text class="fsub" x="0" y="11">{{ fl.f.shelves.length }} 个货架</text>
          <text class="fsub" x="0" y="28">
            <tspan v-if="fl.counts.rejected" fill="#d4574c">● {{ fl.counts.rejected }}&#160;&#160;</tspan>
            <tspan v-if="fl.counts.overdue" fill="#dc9c36">● {{ fl.counts.overdue }}&#160;&#160;</tspan>
            <tspan fill="#5eab7c">● {{ fl.counts.done }}</tspan>
          </text>
        </g>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.iso {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  user-select: none;
}
.iso.grab {
  cursor: grab;
}
.iso.grabbing {
  cursor: grabbing;
}
.floor {
  cursor: pointer;
  outline: none;
}
.iso.grabbing .floor {
  cursor: grabbing;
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
/* 细节层次：格子够大才描边，否则密密麻麻的线会糊成一片 */
.lod2 .side {
  stroke: #ffffff;
  stroke-opacity: 0.55;
  stroke-width: 0.6;
}
.lod2 .top,
.lod1 .top {
  stroke: #ffffff;
  stroke-opacity: 0.75;
  stroke-width: 0.6px;
}
.box:hover .top {
  stroke: var(--ink);
  stroke-opacity: 1;
  stroke-width: 1.4px;
}
.fname {
  font-size: 26px;
  font-weight: 700;
  font-family: var(--num);
  fill: var(--ink);
}
.fsub {
  font-size: 12px;
  fill: var(--ink3);
}
</style>
