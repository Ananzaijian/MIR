// 看板小人的行为：离线坐着；上线在休息区溜达；点进货架层就沿通道走到货架前；
// 拍照时摆弄货架；3 分钟没有新动作走回休息区；下线后走回座位坐下。
//
// 位置有两种：休息区里（相对休息区左上角的像素）和楼层上（楼层网格的世界坐标）。
// 同一楼层内的路段按世界坐标插值（镜头转动时人还贴在地上）；进出楼层的路段按像素插值。
import { buildGrid, entranceCell, standSpot, route, reached } from '@shared/walk.js';

export const IDLE_BACK = 180000; // 3 分钟没有新动作，回休息区
const FLOOR_SPEED = 1.8; // 格 / 秒
const CROSS_SPEED = 120; // 像素 / 秒（进出楼层）
const REST_SPEED = 26; // 像素 / 秒（休息区里溜达）

// 每人固定一个衣服颜色（按人员 id 排序后依次取）
export const PALETTE = ['#2f7ff0', '#e5483b', '#1d9a57', '#c98500', '#8b5cf6', '#0e9aa7', '#d94f8a', '#6b7a2f', '#a0522d', '#4b5563', '#3aa3e3', '#ef7d32'];

export const SEAT_W = 38;
export const SEAT_H = 50;
const REST_COLS = 5;

function seat(i) {
  return { u: 10 + (i % REST_COLS) * SEAT_W + SEAT_W / 2, v: 24 + Math.floor(i / REST_COLS) * SEAT_H + SEAT_H - 8 };
}

/** 同一个货架前可能站好几个人：按人错开一点，免得叠在一起、名字压名字 */
function spread(spot, shelf, i) {
  if (!spot) return spot;
  const d = ((i % 3) - 1) * 0.3;
  const alongX = spot.cell.y !== shelf.gy; // 站在货架南北两面时沿 x 方向错开
  return { ...spot, x: spot.x + (alongX ? d : 0), y: spot.y + (alongX ? 0 : d) };
}

export class Crew {
  constructor(view) {
    this.view = view; // Warehouse 提供的坐标换算
    this.figs = new Map();
    this.grids = new Map(); // floorId → { grid, entrance, shelves: Map }
    this.onChange = () => {}; // 姿态 / 显示风格变化时通知 Vue
  }

  setFloors(floors) {
    this.grids.clear();
    for (const f of floors) {
      const grid = buildGrid(f.shelves, f.obstacles);
      // 能挡住小人的东西：货架（按层数算高度）和柱子
      const lv = this.view.levelHeight || 7;
      const blockers = [
        ...f.shelves.map((s) => ({ x0: s.gx + 0.1, y0: s.gy + 0.1, x1: s.gx + 0.9, y1: s.gy + 0.9, z: Math.max(1, s.levels?.length || 1) * lv })),
        ...f.obstacles.filter((o) => o.type === 'pillar').map((o) => ({ x0: o.x + 0.3, y0: o.y + 0.3, x1: o.x + o.w - 0.3, y1: o.y + o.h - 0.3, z: 34 })),
      ];
      this.grids.set(f.id, { grid, entrance: entranceCell(grid, f.obstacles), shelves: new Map(f.shelves.map((s) => [s.id, s])), blockers });
    }
  }

  restRandom() {
    const r = this.view.restRect();
    return { u: 14 + Math.random() * Math.max(10, r.w - 28), v: 34 + Math.random() * Math.max(10, r.h - 44) };
  }

  /** 按服务端状态更新每个人要去哪；serverNow 用服务端时间判断 3 分钟 */
  sync(people, serverNow) {
    const ids = new Set();
    people.forEach((p, i) => {
      ids.add(p.id);
      let f = this.figs.get(p.id);
      const goal = this.goalOf(p, serverNow);
      if (!f) {
        f = { id: p.id, idx: i, name: p.name, color: PALETTE[i % PALETTE.length], seat: seat(i), legs: [], pose: 'sit', online: p.online, flip: false, wait: 0, goalKey: null };
        this.figs.set(p.id, f);
        this.place(f, goal);
      }
      f.name = p.name;
      f.color = PALETTE[i % PALETTE.length];
      f.seat = seat(i);
      f.idx = i;
      f.online = p.online;
      if (goal.key !== f.goalKey) this.plan(f, goal);
      else if (goal.kind === 'photo' && f.kind !== 'photo') {
        // 同一个货架：从“看看”变成“拍照”，到了就开始摆弄
        f.kind = 'photo';
        if (!f.legs.length) this.setPose(f, 'work');
      }
    });
    for (const id of [...this.figs.keys()]) if (!ids.has(id)) this.figs.delete(id);
    this.onChange();
  }

  goalOf(p, now) {
    if (!p.online) return { key: 'seat' };
    const at = p.at;
    if (at && now - at.ts < IDLE_BACK && this.grids.get(at.floorId)?.shelves.has(at.shelfId)) {
      return { key: `shelf:${at.shelfId}`, floorId: at.floorId, shelfId: at.shelfId, kind: at.kind };
    }
    return { key: 'wander' };
  }

  /** 第一次出现：直接放到该在的位置，不走过去 */
  place(f, goal) {
    f.goalKey = goal.key;
    f.kind = goal.kind;
    f.legs = [];
    if (goal.key === 'seat') {
      f.pos = { k: 'rest', ...f.seat };
      f.pose = 'sit';
    } else if (goal.key === 'wander') {
      f.pos = { k: 'rest', ...this.restRandom() };
      f.pose = 'stand';
      f.wait = performance.now() + 1000 + Math.random() * 4000;
    } else {
      const g = this.grids.get(goal.floorId);
      const spot = spread(standSpot(g.grid, g.shelves.get(goal.shelfId)), g.shelves.get(goal.shelfId), f.idx);
      let at = spot;
      if (spot && g.entrance) {
        // 货架前那格从入口走不到（被围死）：放在能走到的最近处，和走过去时停的地方一致
        const r = route(g.grid, g.entrance.x + 0.5, g.entrance.y + 0.5, spot.cell);
        if (!reached(r, spot.cell)) at = r[r.length - 1];
      }
      f.pos = at ? { k: 'floor', f: goal.floorId, x: at.x, y: at.y } : { k: 'rest', ...this.restRandom() };
      f.face = g.shelves.get(goal.shelfId);
      f.pose = goal.kind === 'photo' ? 'work' : 'stand';
    }
  }

  /** 当前所在位置（走到一半就取半路上的点） */
  here(f) {
    const leg = f.legs[0];
    if (!leg) return f.pos;
    const t = Math.min(1, leg.t / leg.dur);
    if (leg.a.k === 'floor' && leg.b.k === 'floor' && leg.a.f === leg.b.f) return { k: 'floor', f: leg.a.f, x: leg.a.x + (leg.b.x - leg.a.x) * t, y: leg.a.y + (leg.b.y - leg.a.y) * t };
    if (leg.a.k === 'rest' && leg.b.k === 'rest') return { k: 'rest', u: leg.a.u + (leg.b.u - leg.a.u) * t, v: leg.a.v + (leg.b.v - leg.a.v) * t };
    return t < 0.5 ? leg.a : leg.b;
  }

  /** 从楼层上的某点走到这层入口的路线 */
  toEntrance(pos) {
    const g = this.grids.get(pos.f);
    if (!g?.entrance) return [pos];
    return route(g.grid, pos.x, pos.y, g.entrance).map((p) => ({ k: 'floor', f: pos.f, x: p.x, y: p.y }));
  }

  plan(f, goal) {
    const from = this.here(f);
    f.goalKey = goal.key;
    f.kind = goal.kind;
    f.face = null;
    const pts = [from];
    const add = (list) => {
      for (const p of list) pts.push(p);
    };
    const leaveFloor = () => {
      const pos = pts[pts.length - 1];
      if (pos.k === 'floor') add(this.toEntrance(pos).slice(1));
    };

    if (goal.key === 'seat' || goal.key === 'wander') {
      leaveFloor();
      pts.push({ k: 'rest', ...(goal.key === 'seat' ? f.seat : this.restRandom()) });
    } else {
      const g = this.grids.get(goal.floorId);
      const shelf = g.shelves.get(goal.shelfId);
      const spot = spread(standSpot(g.grid, shelf), shelf, f.idx);
      f.face = shelf;
      let pos = pts[pts.length - 1];
      if (!(pos.k === 'floor' && pos.f === goal.floorId)) {
        leaveFloor();
        if (g.entrance) pts.push({ k: 'floor', f: goal.floorId, x: g.entrance.x + 0.5, y: g.entrance.y + 0.5 });
        pos = pts[pts.length - 1];
      }
      if (spot) {
        // 走不到（被围死）时停在能到的最近处，不再硬走最后一步穿过货架
        let ok = true;
        if (pos.k === 'floor') {
          const r = route(g.grid, pos.x, pos.y, spot.cell);
          add(r.slice(1).map((p) => ({ k: 'floor', f: goal.floorId, x: p.x, y: p.y })));
          ok = reached(r, spot.cell);
        }
        if (ok) pts.push({ k: 'floor', f: goal.floorId, x: spot.x, y: spot.y });
      }
    }

    f.legs = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dur = this.legDuration(a, b);
      if (dur > 0.02) f.legs.push({ a, b, dur, t: 0 });
    }
    if (!f.legs.length) this.arrive(f);
    else this.setPose(f, 'walk');
  }

  legDuration(a, b) {
    if (a.k === 'floor' && b.k === 'floor' && a.f === b.f) return Math.hypot(b.x - a.x, b.y - a.y) / FLOOR_SPEED;
    if (a.k === 'rest' && b.k === 'rest') return Math.hypot(b.u - a.u, b.v - a.v) / REST_SPEED;
    const pa = this.pixel(a), pb = this.pixel(b);
    if (!pa || !pb) return 1.5;
    return Math.min(4, Math.max(1.2, Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) / CROSS_SPEED));
  }

  arrive(f) {
    f.pos = f.legs.length ? f.legs[f.legs.length - 1].b : f.pos;
    f.legs = [];
    if (f.goalKey === 'seat') this.setPose(f, 'sit');
    else if (f.goalKey === 'wander') {
      this.setPose(f, 'stand');
      f.wait = performance.now() + 2000 + Math.random() * 5000;
    } else this.setPose(f, f.kind === 'photo' ? 'work' : 'stand');
  }

  setPose(f, pose) {
    if (f.pose !== pose) {
      f.pose = pose;
      this.onChange();
    }
  }

  pixel(pos) {
    if (pos.k === 'rest') {
      const r = this.view.restRect();
      return [r.x + pos.u, r.y + pos.v];
    }
    return this.view.toPixel(pos.f, pos.x, pos.y);
  }

  alpha(pos) {
    return pos.k === 'rest' ? this.view.restAlpha() : this.view.floorAlpha(pos.f);
  }

  /** 每帧：推进路段、算像素位置。返回是否还有人在动 */
  step(dt, now) {
    let moving = false;
    const top = this.view.topStyle();
    for (const f of this.figs.values()) {
      if (f.legs.length) {
        moving = true;
        const leg = f.legs[0];
        leg.t += dt;
        if (leg.t >= leg.dur) {
          f.pos = leg.b;
          f.legs.shift();
          if (f.legs.length) f.legs[0].t = Math.min(f.legs[0].dur, leg.t - leg.dur);
          else this.arrive(f);
        }
      } else if (f.goalKey === 'wander' && f.wait && now >= f.wait) {
        f.wait = 0;
        this.plan(f, { key: 'wander' });
        moving = true;
      }
      // 位置和透明度
      const leg = f.legs[0];
      let px, alpha;
      if (leg) {
        const t = Math.min(1, leg.t / leg.dur);
        const sameFloor = leg.a.k === 'floor' && leg.b.k === 'floor' && leg.a.f === leg.b.f;
        const a = this.pixel(sameFloor ? this.here(f) : leg.a);
        const b = this.pixel(leg.b);
        if (sameFloor) px = a;
        else if (a && b) px = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        else px = b || a;
        alpha = sameFloor ? this.alpha(leg.a) : this.alpha(leg.a) * (1 - t) + this.alpha(leg.b) * t;
        if (b && px) {
          const dx = b[0] - px[0], dy = b[1] - px[1];
          if (Math.abs(dx) > 0.5) f.flip = dx < 0;
          if (top && Math.hypot(dx, dy) > 0.5) f.ang = Math.atan2(dy, dx);
        }
      } else {
        px = this.pixel(f.pos);
        alpha = this.alpha(f.pos);
        // 站在货架前：面朝货架
        if (f.face && f.pos.k === 'floor') {
          const c = this.view.toPixel(f.pos.f, f.face.gx + 0.5, f.face.gy + 0.5);
          if (c && px && Math.abs(c[0] - px[0]) > 0.5) f.flip = c[0] < px[0];
          if (top && c && px && Math.hypot(c[0] - px[0], c[1] - px[1]) > 0.5) f.ang = Math.atan2(c[1] - px[1], c[0] - px[0]);
        }
      }
      // 俯视时身体朝向：平滑转过去，不要一下子跳。总览是侧面小人，只用左右翻转，不算角度；
      // 回到总览时清掉，下次进俯视图直接按当时的方向摆好，不会从旧角度转一大圈
      if (!top) {
        f.ang = null;
        f.angS = null;
      } else if (f.ang != null) {
        if (f.angS == null) f.angS = f.ang;
        let d = f.ang - f.angS;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        f.angS += d * Math.min(1, dt * 12);
        if (Math.abs(d) > 0.01) moving = true;
      }
      f.px = px;
      f.alpha = px ? alpha : 0;
    }
    return moving;
  }

  /**
   * 总览里挡在小人前面的货架和柱子：返回它们在屏幕上的轮廓（相对小人脚下的像素坐标，SVG path），
   * 用作小人身体的遮罩。站在货架背面（屏幕上在货架右上方）时，身子会被货架挡住，只露出头。
   * 俯视图里货架几乎没有高度，不用遮。
   */
  occluders(f) {
    if (!f.px || this.view.topStyle()) return '';
    const pos = this.here(f);
    if (pos.k !== 'floor') return '';
    const g = this.grids.get(pos.f);
    if (!g) return '';
    const depth = pos.x + pos.y;
    const [px, py] = f.px;
    // 小人在屏幕上大约占的范围（脚下为原点，往上 36 像素）
    const fx0 = px - 12, fx1 = px + 12, fy0 = py - 36, fy1 = py + 4;
    let d = '';
    for (const b of g.blockers) {
      if (b.x0 - pos.x > 4 || pos.x - b.x1 > 4 || b.y0 - pos.y > 4 || pos.y - b.y1 > 4) continue;
      if ((b.x0 + b.x1) / 2 + (b.y0 + b.y1) / 2 <= depth) continue; // 在小人后面
      // 等轴测下方块的外轮廓是六边形
      const pts = [
        [b.x0, b.y0, b.z], [b.x1, b.y0, b.z], [b.x1, b.y0, 0], [b.x1, b.y1, 0], [b.x0, b.y1, 0], [b.x0, b.y1, b.z],
      ].map(([x, y, z]) => this.view.toPixel(pos.f, x, y, z));
      if (pts.some((p) => !p)) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of pts) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      if (maxX < fx0 || minX > fx1 || maxY < fy0 || minY > fy1) continue;
      d += 'M' + pts.map(([x, y]) => `${(x - px).toFixed(1)},${(y - py).toFixed(1)}`).join('L') + 'Z';
    }
    return d;
  }

  /** 最早一个在休息区停下来的人什么时候再动（没有返回 0），用定时器叫醒，停着时不占帧 */
  nextWait() {
    let t = 0;
    for (const f of this.figs.values()) if (f.goalKey === 'wander' && f.wait && !f.legs.length && (!t || f.wait < t)) t = f.wait;
    return t;
  }
}
