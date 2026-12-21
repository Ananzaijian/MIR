// 待上传队列：点“提交”后巡检先存进手机，有网就马上传，没网就一直排着，回到有网的地方自动补传。
// 有网没网走同一条路。每次巡检、每张照片都带一个手机上生成的 clientId，断网重试时服务器不会重复入库。
import { reactive, watch } from 'vue';
import { api, session, net, withQuery } from '@/api';
import { kv } from './idb.js';
import { dropPhoto, photoBlob } from './photos.js';
import { loadBundle, noteLocal, noteUploaded, refreshBundle } from './bundle.js';

/**
 * items：待上传的巡检 [{ clientId, startedAt, submittedAt, replaceId, items: [{ materialId, name, location, unit, qty, at, photos }],
 *          photoIds: { localId → 服务器照片 id }, failed, error }]
 * notices：上传后要告诉巡检员的事（比如有几条因为物料已删除没收）
 */
export const queue = reactive({ items: [], notices: [], busy: false, loaded: false, lastDone: null });

const uid = () => session.user?.id || 0;
let loadedFor = null;

async function persist() {
  await kv.set(`queue_${uid()}`, JSON.parse(JSON.stringify({ items: queue.items, notices: queue.notices })));
}

export async function loadQueue() {
  if (loadedFor === uid() && queue.loaded) return;
  loadedFor = uid();
  try {
    const saved = await kv.get(`queue_${uid()}`);
    queue.items = saved?.items || [];
    queue.notices = saved?.notices || [];
  } catch {
    queue.items = [];
  }
  queue.loaded = true;
}

const newId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** 提交一次巡检：存进队列，马上试着上传 */
export async function enqueue({ startedAt, replaceId, items }) {
  await loadQueue();
  const entry = { clientId: newId(), startedAt, submittedAt: Date.now(), replaceId: replaceId || null, items, photoIds: {}, failed: false, error: '' };
  queue.items.push(entry);
  await persist();
  await noteLocal(items.map((i) => ({ materialId: i.materialId, at: entry.submittedAt })));
  kick();
  return entry;
}

const isPhotoGone = (e) => e.status === 400 && /照片/.test(e.message);
const isMaterialGone = (e) => e.status === 400 && /删除/.test(e.message);

/** 上传一张本地照片，返回服务器照片 id */
async function uploadPhoto(p, materialId) {
  const blob = await photoBlob(p);
  if (!blob) throw Object.assign(new Error('照片在手机上找不到了'), { status: 400, lost: true });
  const r = await api.upload(withQuery('/api/photos', { materialId, takenAt: p.takenAt, clientNow: Date.now(), clientId: p.localId }), blob, 'photo.jpg', {}, { timeout: 90000 });
  return r.id;
}

async function sendOne(e) {
  // 1. 照片：一张一张传，传上去的记下服务器 id（中途断网，下次从没传的接着传）
  for (const it of [...e.items]) {
    for (const p of it.photos) {
      if (!p.localId || e.photoIds[p.localId]) continue;
      try {
        e.photoIds[p.localId] = await uploadPhoto(p, it.materialId);
      } catch (err) {
        if (!isMaterialGone(err)) throw err;
        // 物料在这期间被删除了：这条不传，其余照常
        e.items = e.items.filter((x) => x !== it);
        for (const ph of it.photos) dropPhoto(ph);
        queue.notices.push({ at: Date.now(), text: `“${it.name}”没传上：物料已在系统里删除` });
        break;
      }
      await persist();
    }
  }
  if (!e.items.length) return finish(e, null);
  // 2. 巡检
  let r;
  try {
    r = await api.post(
      '/api/inspections',
      {
      clientId: e.clientId,
      clientNow: Date.now(),
      startedAt: e.startedAt,
      submittedAt: e.submittedAt,
      replaceId: e.replaceId || undefined,
      items: e.items.map((it) => ({ materialId: it.materialId, qty: it.qty, at: it.at, photoIds: it.photos.map((p) => (p.localId ? e.photoIds[p.localId] : p.id)) })),
      },
      { timeout: 30000 },
    );
  } catch (err) {
    // 服务器上的照片没了（比如传上去后隔了很久才提交、被当成没用的照片清理了）：重传照片再试一次
    if (isPhotoGone(err) && !e.retried) {
      e.retried = true;
      e.photoIds = {};
      await persist();
      return sendOne(e);
    }
    throw err;
  }
  for (const s of r.skipped || []) {
    const it = e.items.find((x) => x.materialId === s.materialId);
    queue.notices.push({ at: Date.now(), text: `“${it?.name || '一种物料'}”没传上：${s.reason}` });
  }
  return finish(e, r);
}

async function finish(e, r) {
  queue.items = queue.items.filter((x) => x !== e);
  await persist();
  for (const it of e.items) for (const p of it.photos) dropPhoto(p);
  await noteUploaded(e.items.map((i) => i.materialId));
  if (r) queue.lastDone = { at: Date.now(), id: r.id, count: r.count };
}

/** 有网就把队列里的依次传上去；没网（或正在传）就什么都不做 */
export async function kick() {
  if (queue.busy || !session.token) return;
  await loadQueue();
  if (!queue.items.some((e) => !e.failed)) return;
  queue.busy = true;
  let sent = 0;
  try {
    for (const e of [...queue.items]) {
      if (e.failed) continue;
      try {
        await sendOne(e);
        sent++;
      } catch (err) {
        if (err.network || err.status === 401 || err.code === 'MUST_CHANGE_PASSWORD' || err.status >= 500) break; // 没网、掉登录、待改初始密码、服务器出错：等下次
        e.failed = true;
        e.error = err.message;
        await persist();
      }
    }
  } finally {
    queue.busy = false;
  }
  if (sent) refreshBundle(); // 自己的记录已经叠加在本地；别人这期间巡的，按 10 分钟一次的节奏更新
}

/** 传不上的那次巡检：再试一次 */
export function retry(e) {
  e.failed = false;
  e.error = '';
  e.retried = false;
  persist().then(kick);
}
/** 传不上的那次巡检：放弃，删掉手机上的照片 */
export async function discard(e) {
  queue.items = queue.items.filter((x) => x !== e);
  await persist();
  for (const it of e.items) for (const p of it.photos) dropPhoto(p);
}
export async function clearNotices() {
  queue.notices = [];
  await persist();
}

/** 驳回重交要马上传（需要联网）：把本地照片传上去，返回服务器照片 id */
export async function uploadNow(photos, materialId) {
  const ids = [];
  for (const p of photos) ids.push(p.localId ? await uploadPhoto(p, materialId) : p.id);
  return ids;
}

export const pendingCount = () => queue.items.length;
export const pendingPhotos = () => queue.items.reduce((a, e) => a + e.items.reduce((b, it) => b + it.photos.filter((p) => p.localId && !e.photoIds[p.localId]).length, 0), 0);

// ---------- 自动补传、探网、防误关 ----------
let started = false;
/**
 * 手机巡检端启动时调用一次（main.js 里进 /m 时调，不管从哪个页面打开）：
 * 补传队列、防误关、离线资料；没网时要切换的页面代码先下载好（http 打开的页面没法离线缓存，没下载过的页面断网后打不开）
 */
export function startQueue() {
  if (started) return;
  started = true;
  loadQueue().then(kick);
  loadBundle().then(() => refreshBundle());
  Promise.all([import('../MHome.vue'), import('../MInspect.vue'), import('../MRecord.vue'), import('../MRejected.vue')]).catch(() => {});
  // 每 20 秒：有待传的就试一次；没网时顺便探一下网通了没有
  setInterval(() => {
    if (!session.token || session.user?.role !== 'inspector') return;
    if (queue.items.some((e) => !e.failed)) kick();
    else if (!net.online) api.get('/api/me', undefined, { timeout: 15000 }).catch(() => {});
  }, 20000);
  watch(
    () => net.online,
    (on) => {
      if (on) {
        kick();
        refreshBundle();
      }
    },
  );
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') kick();
  });
  // 有没传完的、或者现在没网：关页面、刷新前问一下（没网时关了页面就打不开了）
  window.addEventListener('beforeunload', (ev) => {
    if (!location.pathname.startsWith('/m')) return;
    if (queue.items.length || !net.online) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
}
