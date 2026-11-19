// 巡检员在线状态和位置：只放在内存里，服务重启后 30 秒内会被心跳重新填满。
// 看板通过 SSE 订阅变化，用来驱动角落里的小人。
import { db } from './db.js';

export const BEAT_TIMEOUT = 120000; // 超过 2 分钟没心跳算下线
const SWEEP_EVERY = 15000;
const SNAPSHOT_EVERY = 60000; // 定期全量推一次，人员增减、漏掉的事件都能自愈

/** userId → { lastBeat, online, at: { floorId, shelfId, kind: 'browse'|'photo', ts } | null } */
const state = new Map();
const listeners = new Set();

function get(id) {
  let s = state.get(id);
  if (!s) state.set(id, (s = { lastBeat: 0, online: false, at: null }));
  return s;
}

function emit(ev) {
  for (const fn of listeners) {
    try {
      fn(ev);
    } catch {}
  }
}

function inspectors() {
  return db.prepare(`SELECT id, name FROM users WHERE role = 'inspector' AND enabled = 1 ORDER BY id`).all();
}

export function snapshot(now = Date.now()) {
  return {
    now,
    people: inspectors().map((u) => {
      const s = state.get(u.id);
      const online = !!s && s.online && now - s.lastBeat <= BEAT_TIMEOUT;
      return { id: u.id, name: u.name, online, at: online ? s.at : null };
    }),
  };
}

function markOnline(user, now) {
  const s = get(user.id);
  s.lastBeat = now;
  if (!s.online) {
    s.online = true;
    emit({ type: 'online', id: user.id, now });
  }
  return s;
}

/** 手机巡检页在前台时每 30 秒调一次 */
export function beat(user, now = Date.now()) {
  if (user.role !== 'inspector') return;
  markOnline(user, now);
}

/** 页面关掉 / 退出登录 */
export function leave(user, now = Date.now()) {
  const s = state.get(user.id);
  if (!s || !s.online) return;
  s.online = false;
  s.at = null;
  emit({ type: 'offline', id: user.id, now });
}

/** 巡检员到了某个货架：点进货架层（browse）或为货架上的物料拍照（photo） */
export function arrive(user, shelfId, kind, now = Date.now()) {
  if (user.role !== 'inspector' || !shelfId) return;
  const sh = db.prepare('SELECT id, floor_id FROM shelves WHERE id = ?').get(shelfId);
  if (!sh) return;
  const s = markOnline(user, now);
  s.at = { floorId: sh.floor_id, shelfId: sh.id, kind, ts: now };
  emit({ type: 'at', id: user.id, at: s.at, now });
}

/** 某人的巡检记录变了（提交、重交、撤回、被驳回）：看板重取巡检员卡片和日历 */
export function recordsChanged(userId, now = Date.now()) {
  emit({ type: 'records', id: userId, now });
}

export function shelfOfLevel(levelId) {
  return db.prepare('SELECT shelf_id FROM shelf_levels WHERE id = ?').get(levelId)?.shelf_id || null;
}

export function shelfOfMaterial(materialId) {
  return db.prepare('SELECT sl.shelf_id FROM materials m JOIN shelf_levels sl ON sl.id = m.shelf_level_id WHERE m.id = ?').get(materialId)?.shelf_id || null;
}

/** 扫描心跳超时的人 */
export function sweep(now = Date.now()) {
  for (const [id, s] of state) {
    if (s.online && now - s.lastBeat > BEAT_TIMEOUT) {
      s.online = false;
      s.at = null;
      emit({ type: 'offline', id, now });
    }
  }
}

let timers = null;
export function subscribe(fn) {
  listeners.add(fn);
  if (!timers) {
    timers = [setInterval(() => sweep(), SWEEP_EVERY), setInterval(() => listeners.size && emit({ type: 'snapshot', ...snapshot() }), SNAPSHOT_EVERY)];
    for (const t of timers) t.unref?.();
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && timers) {
      for (const t of timers) clearInterval(t);
      timers = null;
    }
  };
}

/** 测试用 */
export function _reset() {
  state.clear();
}
