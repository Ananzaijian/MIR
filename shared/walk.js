// 看板小人的寻路：楼层网格上绕开货架和柱子走到货架前。纯函数，前后端和测试共用。
import { layoutBounds } from './layout.js';

/** 布局外框外面一圈的通道宽度（格）。货架排常常顶满整层，没有这圈的话很多通道是死胡同 */
export const RING = 1;

/**
 * 楼层网格。货架和柱子不能走；门、通道、入口可以走。
 * 网格范围是布局外框（含障碍物）再往外扩一圈通道，坐标与货架 gx / gy 一致。
 */
export function buildGrid(shelves, obstacles = []) {
  const box = layoutBounds(shelves, obstacles);
  const b = { minX: box.minX - RING, minY: box.minY - RING, maxX: box.maxX + RING, maxY: box.maxY + RING };
  b.w = b.maxX - b.minX;
  b.h = b.maxY - b.minY;
  const w = b.w, h = b.h;
  const blocked = new Uint8Array(w * h);
  const mark = (x, y) => {
    const i = (y - b.minY) * w + (x - b.minX);
    if (x >= b.minX && x < b.maxX && y >= b.minY && y < b.maxY) blocked[i] = 1;
  };
  for (const s of shelves) mark(s.gx, s.gy);
  for (const o of obstacles) if (o.type === 'pillar') for (let x = o.x; x < o.x + o.w; x++) for (let y = o.y; y < o.y + o.h; y++) mark(x, y);
  const free = (x, y) => x >= b.minX && x < b.maxX && y >= b.minY && y < b.maxY && !blocked[(y - b.minY) * w + (x - b.minX)];
  return { ...b, blocked, free };
}

/** 离 (x, y) 最近的可走格子（广度优先），找不到返回 null */
export function nearestFree(grid, x, y) {
  x = Math.round(x);
  y = Math.round(y);
  if (grid.free(x, y)) return { x, y };
  const seen = new Set([`${x},${y}`]);
  const q = [[x, y]];
  while (q.length) {
    const [cx, cy] = q.shift();
    for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
      const nx = cx + dx, ny = cy + dy, k = `${nx},${ny}`;
      if (seen.has(k) || nx < grid.minX - 1 || ny < grid.minY - 1 || nx > grid.maxX || ny > grid.maxY) continue;
      seen.add(k);
      if (grid.free(nx, ny)) return { x: nx, y: ny };
      q.push([nx, ny]);
    }
  }
  return null;
}

/** 楼层入口：优先“入口”，其次“门”，都没有就用左下角（屏幕上最靠近左下的那格） */
export function entranceCell(grid, obstacles = []) {
  const o = obstacles.find((x) => x.type === 'entrance') || obstacles.find((x) => x.type === 'door');
  if (o) return nearestFree(grid, o.x + Math.floor((o.w - 1) / 2), o.y + Math.floor((o.h - 1) / 2));
  return nearestFree(grid, grid.minX + RING, grid.maxY - 1 - RING);
}

/**
 * 巡检员站在货架的取货面前面。返回站立点（格子中心往货架靠一点）和朝向的格子。
 * 取货面那格走不了就换其他三面，再不行找最近的空格。
 */
export function standSpot(grid, shelf) {
  const order = shelf.facing === 'N' ? [[0, -1], [0, 1], [-1, 0], [1, 0]] : [[0, 1], [0, -1], [-1, 0], [1, 0]];
  for (const [dx, dy] of order) {
    const x = shelf.gx + dx, y = shelf.gy + dy;
    if (grid.free(x, y)) return { cell: { x, y }, x: x + 0.5 - dx * 0.22, y: y + 0.5 - dy * 0.22 };
  }
  const c = nearestFree(grid, shelf.gx, shelf.gy);
  return c ? { cell: c, x: c.x + 0.5, y: c.y + 0.5 } : null;
}

/**
 * A* 八方向寻路，不允许斜穿墙角。返回格子列表（含起点终点），走不到返回 null。
 * nearest 为 true 时，走不到就返回到“能走到的、离目标最近的格子”的路（至少含起点）。
 */
export function findPath(grid, from, to, nearest = false) {
  const W = grid.w;
  const key = (x, y) => (y - grid.minY) * W + (x - grid.minX);
  if (!grid.free(from.x, from.y) || (!nearest && !grid.free(to.x, to.y))) return null;
  const h = (x, y) => {
    const dx = Math.abs(x - to.x), dy = Math.abs(y - to.y);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const g = new Map([[key(from.x, from.y), 0]]);
  const prev = new Map();
  // 小顶堆
  const heap = [[h(from.x, from.y), from.x, from.y]];
  const push = (n) => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const trace = (k) => {
    const out = [];
    for (let c = k; c !== undefined; c = prev.get(c)) out.push({ x: (c % W) + grid.minX, y: Math.floor(c / W) + grid.minY });
    return out.reverse();
  };
  const closed = new Set();
  let best = key(from.x, from.y), bestH = h(from.x, from.y); // 走过的格子里离目标最近的
  while (heap.length) {
    const [, x, y] = pop();
    const k = key(x, y);
    if (closed.has(k)) continue;
    closed.add(k);
    if (x === to.x && y === to.y) return trace(k);
    if (h(x, y) < bestH) {
      bestH = h(x, y);
      best = k;
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (!grid.free(nx, ny)) continue;
        if (dx && dy && (!grid.free(x + dx, y) || !grid.free(x, y + dy))) continue;
        const nk = key(nx, ny);
        const ng = g.get(k) + (dx && dy ? Math.SQRT2 : 1);
        if (ng < (g.get(nk) ?? Infinity)) {
          g.set(nk, ng);
          prev.set(nk, k);
          push([ng + h(nx, ny), nx, ny]);
        }
      }
    }
  }
  return nearest ? trace(best) : null;
}

/** 去掉同一直线上的中间点，走起来更顺 */
export function simplifyPath(cells) {
  if (cells.length <= 2) return cells;
  const out = [cells[0]];
  for (let i = 1; i < cells.length - 1; i++) {
    const a = out[out.length - 1], b = cells[i], c = cells[i + 1];
    if (Math.sign(b.x - a.x) === Math.sign(c.x - b.x) && Math.sign(b.y - a.y) === Math.sign(c.y - b.y)) continue;
    out.push(b);
  }
  out.push(cells[cells.length - 1]);
  return out;
}

/**
 * 从 (fx, fy)（可以是小数坐标）走到格子 to 的路线，返回小数坐标点列（格子中心），第一个点就是起点。
 * 走不到时（被障碍围死）走到能到的离目标最近的格子，不穿过货架。
 */
export function route(grid, fx, fy, to) {
  const pts = [{ x: fx, y: fy }];
  const start = nearestFree(grid, Math.floor(fx), Math.floor(fy));
  if (!start) return pts;
  for (const c of simplifyPath(findPath(grid, start, to, true))) pts.push({ x: c.x + 0.5, y: c.y + 0.5 });
  return pts;
}

/** route 的终点是不是真的到了格子 to（没到说明被围死了） */
export function reached(pts, to) {
  const p = pts[pts.length - 1];
  return Math.floor(p.x) === to.x && Math.floor(p.y) === to.y;
}
