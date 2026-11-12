// 看板镜头：总览（2:1 等轴测）和楼层俯视图是同一个三维场景的两个机位。
// e = 0 是等轴测（绕竖轴转 45°、俯角 30°），e = 1 是正俯视（不转、俯角 90°）。
// 中间的 e 就是镜头一边转一边抬起来，货架高度随之压扁。

export const A = 30; // 等轴测下一格的半宽（SVG 单位），沿用原来的总览比例
export const B = 15;
export const S = A * Math.SQRT2; // 一格的边长（SVG 单位）
const COS30 = Math.cos(Math.PI / 6);

export function camera(e) {
  const th = (Math.PI / 4) * (1 - e);
  const ph = (Math.PI / 6) * (1 + 2 * e); // 30° → 90°
  return { e, c: Math.cos(th), s: Math.sin(th), sp: Math.sin(ph), zf: e >= 1 ? 0 : Math.cos(ph) / COS30 };
}

export const ISO = camera(0);
export const TOP = camera(1);

/** 世界坐标（格子）→ SVG 坐标 */
export function project(x, y, z, cam) {
  return [(x * cam.c - y * cam.s) * S, (x * cam.s + y * cam.c) * S * cam.sp - z * cam.zf];
}

/** SVG 坐标 → 地面（z = 0）上的世界坐标 */
export function unproject(px, py, cam) {
  const a = px / S;
  const b = py / (S * cam.sp);
  return [a * cam.c + b * cam.s, -a * cam.s + b * cam.c];
}

export const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const lerp = (a, b, t) => a + (b - a) * t;

/** 两个视野之间插值：中心点在世界里走直线，大小按比例（对数）缩放，镜头角度跟着 e 变 */
export function tweenBox(from, to, p, cam) {
  const w = from.w * Math.pow(to.w / from.w, p);
  const h = from.h * Math.pow(to.h / from.h, p);
  const wx = lerp(from.cx, to.cx, p);
  const wy = lerp(from.cy, to.cy, p);
  const [x, y] = project(wx, wy, 0, cam);
  return { x: x - w / 2, y: y - h / 2, w, h };
}

/** 把一个视野描述成 世界中心 + 大小，方便插值 */
export function boxToWorld(vb, cam) {
  const [cx, cy] = unproject(vb.x + vb.w / 2, vb.y + vb.h / 2, cam);
  return { cx, cy, w: vb.w, h: vb.h };
}

/** 颜色插值，#rrggbb */
export function mixColor(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (sh) => Math.round(lerp((pa >> sh) & 255, (pb >> sh) & 255, t));
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

// ---------- 几何小工具：判断休息区和楼层有没有重叠 ----------
export function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  for (const q of [...p].reverse()) {
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** 凸多边形和轴对齐矩形是否相交（分离轴） */
export function polyHitsRect(poly, r) {
  const rect = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  const axes = [[1, 0], [0, 1]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    axes.push([b[1] - a[1], a[0] - b[0]]);
  }
  for (const [ax, ay] of axes) {
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, y] of poly) {
      const d = x * ax + y * ay;
      a0 = Math.min(a0, d);
      a1 = Math.max(a1, d);
    }
    for (const [x, y] of rect) {
      const d = x * ax + y * ay;
      b0 = Math.min(b0, d);
      b1 = Math.max(b1, d);
    }
    if (a1 <= b0 || b1 <= a0) return false;
  }
  return true;
}
