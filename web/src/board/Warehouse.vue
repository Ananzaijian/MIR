<script setup>
// 看板中间的仓库视图：总览（2.5D 等轴测，各层错开）和楼层俯视图共用这一个渲染器。
// 两者是同一个三维场景的两个机位（见 camera.js）。切换时镜头约 0.8 秒推近、转正、抬到正上方，
// 货架高度压扁，其他楼层淡出；返回时倒放。
//
// 性能：转场期间不走 Vue 的响应式，用 rAF 直接改 SVG 属性；货架只画三个面（不画分层色带），
// 约 121 个货架 → 不到 400 个多边形。落地后再换回带细节的静态画面。
import { computed, ref, shallowRef, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { layoutBounds, edgeRect } from '@shared/layout.js';
import { RING } from '@shared/walk.js';
import { usePanZoom } from './panzoom.js';
import { onTick, wake } from './ticker.js';
import { A, B, S, ISO, TOP, camera, project, ease, lerp, tweenBox, boxToWorld, mixColor, hull, polyHitsRect } from './camera.js';
import CrewLayer from './CrewLayer.vue';

const props = defineProps({
  floors: { type: Array, required: true },
  floorId: { type: Number, default: null }, // null = 总览
  active: { type: Number, default: null }, // 抽屉里打开的货架
  people: { type: Array, default: () => [] }, // 巡检员小人（来自 SSE）
  serverOffset: { type: Number, default: 0 },
});
const emit = defineEmits(['enter', 'hover', 'leave', 'pick']);

const LV = 7; // 每个货架层的高度
const SLAB = 9; // 楼板厚度
const GAP = 22;
const IN = 0.1; // 货架四周留缝（格）
const EDGE = RING + 0.1; // 楼板比货架外框多出的一圈：外圈是小人走的通道
const PAD = 14;
const DURATION = 800;

// [顶面, 左侧面, 右侧面]
const COLORS = {
  idle: ['#dde1e7', '#c9ced6', '#b9bfc8'],
  done: ['#86cda1', '#6fbd8d', '#5eab7c'],
  overdue: ['#f5c26b', '#ecae49', '#dc9c36'],
  rejected: ['#ee8479', '#e5695d', '#d4574c'],
  empty: ['#f1f0ee', '#e6e5e2', '#dbdad6'],
};
// 俯视图的颜色（和图例、手机端一致）
const FLAT = { idle: '#d5dae1', done: '#6fc08f', overdue: '#f0b04a', rejected: '#e8695d', empty: '#ecebe8' };

const P = (x, y, z = 0) => project(x, y, z, ISO);
const pts = (list) => list.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');

const svg = ref(null);
const pz = usePanZoom(svg, () => staticVb.value);

// ---------- 休息区（左下角，按像素）：总览排布时要给它让位置 ----------
const REST_COLS = 5;
const restSize = computed(() => {
  const n = Math.max(1, props.people.length);
  const rows = Math.ceil(n / REST_COLS);
  return { w: Math.min(n, REST_COLS) * 38 + 20, h: rows * 50 + 28 };
});
const REST_MARGIN = 8;
function restRect() {
  const s = pz.size.value;
  const r = restSize.value;
  return { x: REST_MARGIN, y: Math.max(REST_MARGIN, s.h - r.h - REST_MARGIN), w: r.w, h: r.h };
}

// ---------- 总览排布（沿用原来的算法：下一层贴着上一层的斜边错开） ----------
function place(rects, t, pattern) {
  const out = [];
  rects.forEach((r, i) => {
    let ox = 0, oy = 0;
    const side = pattern[i % pattern.length];
    if (i > 0) {
      const u = out[i - 1];
      const m = (r.z + SLAB + GAP) / (2 * B);
      if (side === 'R') {
        ox = u.X1 + m - r.x0;
        oy = u.Y1 - t * u.h - r.y0;
      } else {
        oy = u.Y1 + m - r.y0;
        ox = u.X1 - t * u.w - r.x0;
      }
      const hit = () => out.some((e) => !(r.x0 + ox >= e.X1 + m || r.y0 + oy >= e.Y1 + m || e.X0 >= r.x1 + ox + m || e.Y0 >= r.y1 + oy + m));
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
  for (const f of out) f.hull = floorHull(f);
  return out;
}

/** 一层楼在总览里占的轮廓（楼板加货架高度） */
function floorHull(f) {
  const ps = [];
  for (const [x, y] of [[f.X0, f.Y0], [f.X1, f.Y0], [f.X1, f.Y1], [f.X0, f.Y1]]) {
    const p = P(x, y);
    ps.push(p, [p[0], p[1] + SLAB]);
  }
  // 货架只在楼板外圈通道以内，高度从那里往上算
  const e = EDGE - IN;
  for (const [x, y] of [[f.X0 + e, f.Y0 + e], [f.X1 - e, f.Y0 + e], [f.X1 - e, f.Y1 - e], [f.X0 + e, f.Y1 - e]]) {
    const p = P(x, y);
    ps.push([p[0], p[1] - f.z]);
  }
  return hull(ps);
}

// 区域名的宽度（屏幕像素，26px 粗体）：汉字按整字宽，字母数字按 17
const nameW = (name) => [...String(name)].reduce((a, ch) => a + (/[\u4e00-\u9fff]/.test(ch) ? 26 : 17), 0);
const STATS_W = 136; // “491 个货架  ● 400  ● 0”一行的宽度
const rectsHit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 区域名放在楼板最靠后的那个角（顶角）左边；货架数和状态数写在名字左边同一行，
 * 压到别的楼层或别的名字时就不写（鼠标悬停区域仍能看到）。u 是 1 屏幕像素对应的世界长度。
 */
function placeLabels(placed, u) {
  for (const f of placed) {
    const [tx, ty] = P(f.X0, f.Y0);
    const x = tx - 10 * u, y = ty - 4 * u;
    const nw = nameW(f.f.name);
    f.label = { x, y, anchor: 'end', nw, name: { x: x - nw * u, y: y - 19 * u, w: nw * u, h: 20 * u }, stats: null };
  }
  // 货架数那一行：先都试写在名字左边同一行；有一个放不下，就都改成写在名字上面（区域挨得紧时名字排成一列，左边会压到下一个名字）
  const statsAt = (l, mode) =>
    mode === 'inline'
      ? { sx: -(l.nw + 10), sy: -5, r: { x: l.x - (l.nw + 10 + STATS_W) * u, y: l.y - 14 * u, w: STATS_W * u, h: 12 * u } }
      : { sx: 0, sy: -24, r: { x: l.x - STATS_W * u, y: l.y - 33 * u, w: STATS_W * u, h: 12 * u } };
  const tryMode = (mode) => {
    const taken = placed.map((f) => f.label.name);
    let all = true;
    for (const f of placed) {
      const st = statsAt(f.label, mode);
      const ok = placed.every((o) => !polyHitsRect(o.hull, st.r)) && taken.every((q) => !rectsHit(q, st.r));
      f.label.stats = ok ? st : null;
      if (ok) taken.push(st.r);
      else all = false;
    }
    return all;
  };
  if (!tryMode('inline')) tryMode('above');
  for (const f of placed) f.label.rects = [f.label.name, f.label.stats?.r].filter(Boolean);
}

function measure(placed, cw, ch, padB = 0) {
  let u = 1;
  let box;
  for (let pass = 0; pass < 3; pass++) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of placed) {
      minX = Math.min(minX, f.left);
      maxX = Math.max(maxX, f.right);
      minY = Math.min(minY, f.top);
      maxY = Math.max(maxY, f.bottom);
      if (pass > 0) {
        for (const r of f.label.rects) {
          minX = Math.min(minX, r.x);
          maxX = Math.max(maxX, r.x + r.w);
          minY = Math.min(minY, r.y);
          maxY = Math.max(maxY, r.y + r.h);
        }
      }
    }
    box = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    u = Math.max(box.w / Math.max(1, cw - PAD * 2), box.h / Math.max(1, ch - PAD * 2 - padB));
    placeLabels(placed, u);
  }
  return { u, vb: { x: box.x - PAD * u, y: box.y - PAD * u, w: box.w + PAD * 2 * u, h: box.h + (PAD * 2 + padB) * u } };
}

/** 这种排布下，左下角的休息区会不会压住某层楼（楼板、货架或标签） */
function restOverlaps(placed, m, cw, ch) {
  const vb = m.vb;
  const k = Math.min(cw / vb.w, ch / vb.h);
  const offX = (cw - vb.w * k) / 2, offY = (ch - vb.h * k) / 2;
  const r = restSize.value;
  const R = { x: vb.x + (REST_MARGIN - offX) / k, y: vb.y + (ch - r.h - REST_MARGIN - offY) / k, w: r.w / k, h: r.h / k };
  for (const f of placed) {
    if (polyHitsRect(f.hull, R)) return true;
    if (f.label.rects.some((r) => rectsHit(r, R))) return true;
  }
  return false;
}

const layout = computed(() => {
  const cw = pz.size.value.w || 960;
  const ch = pz.size.value.h || 600;
  const rects = [...props.floors].reverse().map((f) => {
    const b = layoutBounds(f.shelves, f.obstacles);
    const x0 = b.minX - EDGE, y0 = b.minY - EDGE, x1 = b.maxX + EDGE, y1 = b.maxY + EDGE;
    const maxLv = Math.max(1, ...f.shelves.map((s) => s.levels.length));
    return { f, x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, z: maxLv * LV };
  });
  const tryAll = (padB) => {
    let best = null;
    for (const pattern of [['R'], ['L'], ['R', 'L'], ['L', 'R']]) {
      for (const t of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
        const placed = place(rects, t, pattern);
        const m = measure(placed, cw, ch, padB);
        if (props.people.length && !padB && restOverlaps(placed, m, cw, ch)) continue;
        if (!best || m.u < best.u - 1e-6) best = { ...m, placed };
      }
    }
    return best;
  };
  // 先找不压休息区的排布；实在没有，就在底部给休息区留出一条
  return tryAll(0) || tryAll(restSize.value.h + REST_MARGIN) || { u: 1, vb: { x: 0, y: 0, w: 100, h: 100 }, placed: [] };
});

const placedById = computed(() => new Map(layout.value.placed.map((p) => [p.f.id, p])));

/** 某层在俯视机位下的视野 */
function topVb(fid) {
  const pl = placedById.value.get(fid);
  if (!pl) return { x: 0, y: 0, w: 100, h: 100 };
  const pad = S * 0.5;
  return { x: pl.X0 * S - pad, y: pl.Y0 * S - pad, w: (pl.X1 - pl.X0) * S + pad * 2, h: (pl.Y1 - pl.Y0) * S + pad * 2 };
}

// ---------- 当前机位（静态时由 floorId 决定；转场时逐帧改写） ----------
const shown = ref(props.floorId); // 静态画面显示的是哪层（null = 总览）
const staticVb = computed(() => (shown.value == null ? layout.value.vb : topVb(shown.value)));
const vbText = computed(() => {
  const v = staticVb.value;
  return `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`;
});

// 非响应式的镜头状态：小人每帧按它换算坐标
const cur = { e: shown.value == null ? 0 : 1, vb: null, ops: new Map(), anim: false };
function opsFor(fid) {
  const m = new Map();
  for (const f of props.floors) m.set(f.id, fid == null || f.id === fid ? 1 : 0);
  return m;
}
function syncStatic() {
  if (cur.anim) return;
  cur.e = shown.value == null ? 0 : 1;
  cur.vb = staticVb.value;
  cur.ops = opsFor(shown.value);
  cur.k = pz.k.value;
  cur.t = pz.offset();
  wake();
}
watch([staticVb, () => pz.transform.value, () => pz.size.value, () => props.floors], syncStatic, { immediate: true });

// ---------- 静态画面：总览 ----------
const lod = computed(() => {
  const cellPx = ((2 * A) / layout.value.u) * pz.k.value;
  return cellPx >= 30 ? 2 : cellPx >= 15 ? 1 : 0;
});

const scene = computed(() => {
  if (shown.value != null) return [];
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
    const tx = (pl.ox - pl.oy) * A, ty = (pl.ox + pl.oy) * B;
    return {
      f,
      t: `translate(${tx.toFixed(1)},${ty.toFixed(1)})`,
      slabTop: pts(corners),
      slabL: pts([corners[3], corners[2], [corners[2][0], corners[2][1] + SLAB], [corners[3][0], corners[3][1] + SLAB]]),
      slabR: pts([corners[2], corners[1], [corners[1][0], corners[1][1] + SLAB], [corners[2][0], corners[2][1] + SLAB]]),
      solids: [...shelves, ...obstacles.filter((o) => o.faces)].sort((a, c) => a.order - c.order),
      flats: obstacles.filter((o) => !o.faces),
      counts,
      label: { x: pl.label.x - tx, y: pl.label.y - ty, anchor: pl.label.anchor, stats: pl.label.stats, u },
    };
  });
});

// ---------- 静态画面：楼层俯视 ----------
const plan = computed(() => {
  if (shown.value == null) return null;
  const pl = placedById.value.get(shown.value);
  if (!pl) return null;
  const f = pl.f;
  return { f, ox: pl.ox * S, oy: pl.oy * S, x0: pl.x0 * S, y0: pl.y0 * S, w: pl.w * S, h: pl.h * S };
});
const showCode = computed(() => (S / pz.unit.value) * pz.k.value >= 24);
const dark = (s) => s.status === 'rejected' || s.status === 'done';

// ---------- 转场 ----------
const anim = shallowRef(null); // { floors: [{ id, items }] }，只在转场期间存在
const animEl = ref(null);
let tween = null; // { start, from: {e, world}, to: {e, world}, fromOps, toOps, toFloor }
let els = null;

/** 转场用的简化几何：每个货架三个面，楼板三个面，柱子三个面，全部是三维点 */
function buildAnimScene() {
  return layout.value.placed.map((pl) => {
    const f = pl.f;
    const items = [];
    const quad = (fill, list, flat) => items.push({ fill, p: list.map(([x, y, z]) => [x + pl.ox, y + pl.oy, z]), flat });
    const { x0, y0, x1, y1 } = pl;
    quad('#deddd9', [[x0, y1, 0], [x1, y1, 0], [x1, y1, -SLAB], [x0, y1, -SLAB]]);
    quad('#d2d1cc', [[x1, y1, 0], [x1, y0, 0], [x1, y0, -SLAB], [x1, y1, -SLAB]]);
    quad('#fbfbfa', [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]]);
    const solids = [];
    for (const s of f.shelves) solids.push({ order: s.gx + s.gy, s });
    for (const o of f.obstacles) if (o.type === 'pillar') solids.push({ order: o.x + o.y, o });
    solids.sort((a, b) => a.order - b.order);
    for (const it of solids) {
      if (it.s) {
        const s = it.s;
        const c = COLORS[s.status];
        const a0 = s.gx + IN, b0 = s.gy + IN, a1 = s.gx + 1 - IN, b1 = s.gy + 1 - IN, z = Math.max(1, s.levels.length) * LV;
        quad(c[1], [[a0, b1, 0], [a1, b1, 0], [a1, b1, z], [a0, b1, z]]);
        quad(c[2], [[a1, b1, 0], [a1, b0, 0], [a1, b0, z], [a1, b1, z]]);
        quad(c[0], [[a0, b0, z], [a1, b0, z], [a1, b1, z], [a0, b1, z]], FLAT[s.status]);
      } else {
        const o = it.o;
        const a0 = o.x + 0.3, b0 = o.y + 0.3, a1 = o.x + o.w - 0.3, b1 = o.y + o.h - 0.3, z = 34;
        quad('#c4c4c0', [[a0, b1, 0], [a1, b1, 0], [a1, b1, z], [a0, b1, z]]);
        quad('#b3b3ae', [[a1, b1, 0], [a1, b0, 0], [a1, b0, z], [a1, b1, z]]);
        quad('#d6d6d2', [[a0, b0, z], [a1, b0, z], [a1, b1, z], [a0, b1, z]], '#cfcfcb');
      }
    }
    return { id: f.id, items };
  });
}

/** 当前看到的视野（含缩放平移），作为转场起点 */
function visibleVb() {
  const vb = cur.vb || staticVb.value;
  const k = cur.anim ? 1 : pz.k.value;
  const t = cur.anim ? { x: 0, y: 0 } : pz.offset();
  return { x: (vb.x - t.x) / k, y: (vb.y - t.y) / k, w: vb.w / k, h: vb.h / k };
}

function startTween(toFloor) {
  const fromE = cur.e;
  const fromCam = camera(fromE);
  const fromBox = boxToWorld(visibleVb(), fromCam);
  const fromOps = new Map(cur.ops);
  const toE = toFloor == null ? 0 : 1;
  const toBox = boxToWorld(toFloor == null ? layout.value.vb : topVb(toFloor), toE ? TOP : ISO);
  emit('leave');
  pz.reset();
  tween = { start: performance.now(), fromE, toE, fromBox, toBox, fromOps, toOps: opsFor(toFloor), toFloor };
  cur.anim = true;
  if (!anim.value) {
    anim.value = { floors: buildAnimScene() };
    nextTick(() => {
      els = animEl.value ? [...animEl.value.querySelectorAll('[data-f]')].map((g) => ({ g, id: Number(g.dataset.f), polys: [...g.querySelectorAll('polygon')] })) : null;
      // 立刻画第一帧，免得出现一帧空白
      if (tween) frame(performance.now());
      wake();
    });
  }
  wake();
}

function frame(now) {
  if (!tween || !els) return !!tween;
  const p = Math.min(1, (now - tween.start) / DURATION);
  const q = ease(p);
  const e = lerp(tween.fromE, tween.toE, q);
  const cam = camera(e);
  const vb = tweenBox(tween.fromBox, tween.toBox, q, cam);
  svg.value?.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  cur.e = e;
  cur.vb = vb;
  cur.k = 1;
  cur.t = { x: 0, y: 0 };
  // 淡出比镜头快一些，淡入慢一些，免得画面乱
  for (const [id, a] of tween.fromOps) {
    const b = tween.toOps.get(id) ?? 0;
    cur.ops.set(id, b < a ? lerp(a, b, Math.min(1, q * 1.7)) : lerp(a, b, Math.max(0, q * 1.6 - 0.6)));
  }
  const floorsData = anim.value.floors;
  els.forEach((fl, i) => {
    const op = cur.ops.get(fl.id) ?? 0;
    fl.g.setAttribute('opacity', op.toFixed(3));
    fl.g.style.display = op < 0.01 ? 'none' : '';
    if (op < 0.01) return;
    const items = floorsData[i].items;
    for (let j = 0; j < items.length; j++) {
      const it = items[j];
      let d = '';
      for (const [x, y, z] of it.p) {
        const [sx, sy] = project(x, y, z, cam);
        d += sx.toFixed(1) + ',' + sy.toFixed(1) + ' ';
      }
      const el = fl.polys[j];
      el.setAttribute('points', d);
      if (it.flat) el.setAttribute('fill', mixColor(it.fill, it.flat, e));
    }
  });
  if (p >= 1) finish();
  return true;
}

function finish() {
  const to = tween.toFloor;
  tween = null;
  cur.anim = false;
  shown.value = to;
  anim.value = null;
  els = null;
  nextTick(syncStatic);
}

let offTick;
onMounted(() => (offTick = onTick(frame, 0)));
onUnmounted(() => offTick?.());

watch(
  () => props.floorId,
  (id) => {
    if (id === (tween ? tween.toFloor : shown.value)) return;
    if (!svg.value || !pz.size.value.w) {
      shown.value = id;
      return;
    }
    if (tween) {
      // 转场途中又切换：从当前画面接着转
      tween = null;
      cur.anim = false;
      startTween(id);
      cur.anim = true;
      return;
    }
    startTween(id);
  },
);

// ---------- 给小人用的坐标换算 ----------
const viewApi = {
  /** 楼层 fid 的世界坐标 (x, y, 高度 z) → 相对容器左上角的像素 */
  toPixel(fid, x, y, z = 0) {
    const pl = placedById.value.get(fid);
    const vb = cur.vb;
    const size = pz.size.value;
    if (!pl || !vb || !size.w) return null;
    const [sx, sy] = project(x + pl.ox, y + pl.oy, z, camera(cur.e));
    const k = cur.k ?? 1, t = cur.t || { x: 0, y: 0 };
    const vx = sx * k + t.x, vy = sy * k + t.y;
    const m = Math.min(size.w / vb.w, size.h / vb.h);
    return [(size.w - vb.w * m) / 2 + (vx - vb.x) * m, (size.h - vb.h * m) / 2 + (vy - vb.y) * m];
  },
  /** 一格在屏幕上多少像素（俯视时用来决定小人画多大） */
  cellPx() {
    const vb = cur.vb;
    const size = pz.size.value;
    if (!vb || !size.w) return 20;
    return S * (cur.k ?? 1) * Math.min(size.w / vb.w, size.h / vb.h);
  },
  floorAlpha: (fid) => cur.ops.get(fid) ?? 0,
  restAlpha: () => 1 - Math.min(1, cur.e * 1.7),
  topStyle: () => cur.e > 0.5,
  levelHeight: LV, // 每个货架层的高度（SVG 单位），算遮挡用
  restRect,
};

defineExpose({ zoomBy: pz.zoomBy, reset: pz.reset, k: pz.k });
</script>

<template>
  <div class="wh">
    <svg
      ref="svg"
      class="iso"
      :class="{ grab: pz.k.value > 1, grabbing: pz.dragging.value }"
      :viewBox="anim ? undefined : vbText"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="shown == null ? '仓库等轴测总览' : '区域俯视图'"
      @wheel="!anim && pz.onWheel($event)"
      @pointerdown="!anim && pz.onPointerDown($event)"
      @pointermove="pz.onPointerMove"
      @pointerup="pz.onPointerUp"
      @pointerleave="pz.onPointerUp"
      @click.capture="pz.onClickCapture"
    >
      <!-- 转场：简化几何，坐标每帧直接写 -->
      <g v-if="anim" ref="animEl" class="anim">
        <g v-for="fl in anim.floors" :key="fl.id" :data-f="fl.id">
          <polygon v-for="(it, j) in fl.items" :key="j" :fill="it.fill" />
        </g>
      </g>

      <!-- 总览 -->
      <g v-else-if="shown == null" :transform="pz.transform.value">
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
            <polygon v-for="(o, i) in fl.flats" :key="'f' + i" class="fade-in" :points="o.d" :fill="o.type === 'door' ? 'none' : '#f0efed'" :stroke="o.type === 'door' || o.type === 'entrance' ? '#9a9a97' : 'none'" stroke-dasharray="4 3" />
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
          <title>{{ fl.f.name }} 区 · {{ fl.f.shelves.length }} 个货架 · 超过 7 天未巡检 {{ fl.counts.overdue }} · 今日已巡检 {{ fl.counts.done }}{{ fl.counts.rejected ? ` · 有驳回 ${fl.counts.rejected}` : '' }}</title>
          <g class="label" :transform="`translate(${fl.label.x.toFixed(1)},${fl.label.y.toFixed(1)}) scale(${(fl.label.u / pz.k.value).toFixed(4)})`" :text-anchor="fl.label.anchor">
            <text class="fname" x="0" y="0">{{ fl.f.name }}</text>
            <text v-if="fl.label.stats" class="fsub" :x="fl.label.stats.sx" :y="fl.label.stats.sy">
              {{ fl.f.shelves.length }} 个货架&#160;&#160;
              <tspan v-if="fl.counts.rejected" fill="#d4574c">● {{ fl.counts.rejected }}&#160;&#160;</tspan>
              <tspan v-if="fl.counts.overdue" fill="#dc9c36">● {{ fl.counts.overdue }}&#160;&#160;</tspan>
              <tspan fill="#5eab7c">● {{ fl.counts.done }}</tspan>
            </text>
          </g>
        </g>
      </g>

      <!-- 楼层俯视 -->
      <g v-else-if="plan" :transform="pz.transform.value" class="plan">
        <rect :x="plan.ox + plan.x0" :y="plan.oy + plan.y0" :width="plan.w" :height="plan.h" rx="12" fill="#fbfbfa" stroke="var(--line2)" stroke-width="1.5" vector-effect="non-scaling-stroke" />
        <g :transform="`translate(${plan.ox},${plan.oy})`">
          <g v-for="(o, i) in plan.f.obstacles" :key="'o' + i" class="fade-in">
            <rect v-if="o.type === 'pillar'" :x="(o.x + 0.3) * S" :y="(o.y + 0.3) * S" :width="(o.w - 0.6) * S" :height="(o.h - 0.6) * S" rx="3" fill="#cfcfcb" />
            <template v-else-if="o.type === 'door' || o.type === 'entrance'">
              <rect :x="o.x * S + 2" :y="o.y * S + 2" :width="o.w * S - 4" :height="o.h * S - 4" rx="6" :fill="o.type === 'entrance' ? 'var(--fill)' : 'none'" stroke="var(--ink3)" stroke-width="1.2" stroke-dasharray="4 3" />
              <text :x="(o.x + o.w / 2) * S" :y="(o.y + o.h / 2) * S + 3.5" text-anchor="middle" class="lab">{{ o.label || (o.type === 'door' ? '门' : '入口') }}</text>
            </template>
            <template v-else>
              <rect :x="o.x * S + 2" :y="o.y * S + 11" :width="o.w * S - 4" :height="o.h * S - 22" rx="5" fill="var(--fill)" />
              <text :x="(o.x + o.w / 2) * S" :y="(o.y + o.h / 2) * S + 3.5" text-anchor="middle" class="lab">{{ o.label || '通道' }}</text>
            </template>
          </g>
          <g
            v-for="s in plan.f.shelves"
            :key="s.id"
            class="shelf"
            :class="{ active: active === s.id }"
            tabindex="0"
            @mouseenter="emit('hover', s, $event)"
            @mousemove="emit('hover', s, $event)"
            @mouseleave="emit('leave')"
            @click="emit('pick', s)"
            @keydown.enter="emit('pick', s)"
          >
            <rect :x="(s.gx + IN) * S" :y="(s.gy + IN) * S" :width="(1 - 2 * IN) * S" :height="(1 - 2 * IN) * S" rx="5" :fill="FLAT[s.status] || FLAT.idle" />
            <rect v-for="e in [edgeRect(s, S, IN * S, 0.22 * S, 3.2)]" :key="'e'" class="fade-in" :x="e.x" :y="e.y" :width="e.w" :height="e.h" rx="1.6" fill="#171717" opacity=".22" />
            <text v-if="showCode" class="code fade-in" :x="(s.gx + 0.5) * S" :y="(s.gy + 0.5) * S + 3.5" text-anchor="middle" :fill="dark(s) ? '#fff' : '#3d3d3b'">{{ s.short ?? s.code }}</text>
          </g>
        </g>
      </g>
    </svg>

    <CrewLayer :view="viewApi" :floors="floors" :people="people" :server-offset="serverOffset" />
  </div>
</template>

<style scoped>
.wh {
  position: relative;
  width: 100%;
  height: 100%;
}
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
.iso.grabbing .floor,
.iso.grabbing .shelf {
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
/* 落地后才出现的细节（标签、门和通道、编号）淡入，和转场画面衔接。
   货架和楼板本身不能淡入：转场最后一帧已经画着它们，再从透明淡入就会闪一下 */
.fade-in,
.label {
  animation: fadein 0.25s ease-out;
}
@keyframes fadein {
  from {
    opacity: 0;
  }
}
.lab {
  font-size: 9px;
  fill: var(--ink3);
}
.code {
  font-size: 9.6px;
  font-weight: 600;
  font-family: var(--num);
  pointer-events: none;
}
.shelf {
  cursor: pointer;
  outline: none;
}
.shelf:hover rect:first-child,
.shelf:focus-visible rect:first-child,
.shelf.active rect:first-child {
  stroke: var(--ink);
  stroke-width: 1.6px;
  vector-effect: non-scaling-stroke;
}
</style>
