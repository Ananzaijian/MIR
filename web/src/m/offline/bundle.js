// 离线资料包：全部物料、仓库布局、类别、我负责的大类、每种物料最近一次巡检。
// 有网时后台下载并存到手机上；找物料、按库位找、看“今天巡过没”都只用它，有网没网一个样。
// 自己这趟登记的（还没上传、或刚传上去资料包还没更新的）记在 local 里，叠加到状态上。
import { reactive } from 'vue';
import { api, session } from '@/api';
import { materialStatus, worstStatus, levelStatus, visitedStatus } from '@shared/rules.js';
import { kv } from './idb.js';

export const bundle = reactive({ at: 0, ready: false, loading: false, error: '', version: 0 });

const REFRESH_EVERY = 10 * 60 * 1000;
const uid = () => session.user?.id || 0;

let data = null; // 解开后的资料（不放进响应式，1.7 万条太大）
let loadedFor = null; // 是哪个用户的
// 自己登记过的：materialId → { at: 巡检时间, uploadedAt?: 上传成功的时间 }
let local = {};

function unpack(raw) {
  const cols = raw.columns;
  const mats = raw.materials.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  const levels = new Map(); // levelId → { code, shelfName, kind, floorId, row }
  for (const f of raw.floors)
    for (const r of f.rows)
      for (const s of r.shelves) for (const l of s.levels) levels.set(l.id, { code: l.code, shelfName: s.name, kind: f.kind, floorId: f.id, row: r.row });
  const catOf = new Map(); // 小类 id → { bigId, big, small }
  for (const b of raw.categories) for (const c of b.children) catOf.set(c.id, { bigId: b.id, big: b.name, small: c.name });
  // 不用 Map.groupBy：老一点的手机浏览器没有
  const byLevel = new Map();
  for (const m of mats) {
    if (!m.levelId) continue;
    if (!byLevel.has(m.levelId)) byLevel.set(m.levelId, []);
    byLevel.get(m.levelId).push(m);
  }
  // 搜索用：每种物料一条小写的“编码 名称 规格 库位 堆放位名称 大类 小类 备注”，解包时算一次，打字时只做 includes
  for (const m of mats) {
    const loc = levels.get(m.levelId);
    const cat = catOf.get(m.categoryId);
    m.hay = [m.code, m.name, m.spec, loc?.code, loc?.shelfName, cat?.big, cat?.small, m.remark].filter(Boolean).join('\n').toLowerCase();
  }
  // 搜索结果的顺序：有库位的在前，按库位、编码
  mats.sort((a, b) => {
    const la = levels.get(a.levelId)?.code, lb = levels.get(b.levelId)?.code;
    if (!la !== !lb) return la ? -1 : 1;
    return (la || '').localeCompare(lb || '') || a.code.localeCompare(b.code);
  });
  // offset：手机钟比服务器快多少（下载资料包那一刻测的）；手机上记的时间减掉它就是服务器时间
  return { at: raw.at, offset: raw.phoneAt ? raw.phoneAt - raw.at : 0, overdueDays: raw.overdueDays, categories: raw.categories, mine: raw.mine, floors: raw.floors, mats, byId: new Map(mats.map((m) => [m.id, m])), levels, catOf, byLevel };
}

function bump() {
  bundle.version++;
}

/** 从手机里读出上次下载的资料包（换了人登录会重读） */
export async function loadBundle() {
  if (loadedFor === uid() && data) return;
  if (loadedFor !== uid()) {
    // 换人登录了：上一个人的资料（负责的大类、红色驳回）不能拿来用
    data = null;
    local = {};
    bundle.ready = false;
    bundle.at = 0;
    bump();
  }
  loadedFor = uid();
  try {
    const [raw, loc] = await Promise.all([kv.get(`bundle_${uid()}`), kv.get(`local_${uid()}`)]);
    local = loc || {};
    if (raw) {
      data = unpack(raw);
      bundle.at = raw.at;
      bundle.ready = true;
      bump();
    }
  } catch (e) {
    bundle.error = '手机存储打不开：' + (e?.message || e);
  }
}

let refreshing = null;
/** 有网时下载最新的资料包；force=false 时 10 分钟内下载过就不再下 */
export function refreshBundle(force = false) {
  if (!session.token) return Promise.resolve();
  if (!force && bundle.ready && Date.now() - bundle.at < REFRESH_EVERY) return Promise.resolve();
  if (!refreshing) {
    bundle.loading = true;
    refreshing = (async () => {
      try {
        await loadBundle();
        const raw = await api.get('/api/offline/bundle', undefined, { timeout: 60000 });
        raw.phoneAt = Date.now();
        await kv.set(`bundle_${uid()}`, raw);
        data = unpack(raw);
        // 资料包生成前已经传上去的，资料包里已经有了，不用再叠加（uploadedAt 是手机时间，换成服务器时间再比）
        for (const [id, v] of Object.entries(local)) if (v.uploadedAt && v.uploadedAt - data.offset < raw.at) delete local[id];
        await kv.set(`local_${uid()}`, { ...local });
        bundle.at = raw.at;
        bundle.ready = true;
        bundle.error = '';
        bump();
      } catch (e) {
        if (!e.network) bundle.error = e.message;
      } finally {
        bundle.loading = false;
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

/** 自己登记了这些物料（提交到队列时调用）：状态马上变成“今天已巡检” */
export async function noteLocal(items) {
  for (const { materialId, at } of items) local[materialId] = { at };
  bump();
  await kv.set(`local_${uid()}`, { ...local }).catch(() => {});
}
/** 这些物料的记录已经传上去了：等下次资料包更新后就不用再叠加 */
export async function noteUploaded(ids, now = Date.now()) {
  for (const id of ids) if (local[id]) local[id].uploadedAt = now;
  await kv.set(`local_${uid()}`, { ...local }).catch(() => {});
}

// ---------- 查询（手机端选物料用） ----------

/** 一种物料在手机上的样子：带库位、类别、状态、最近谁巡的 */
function view(m, now) {
  const loc = data.levels.get(m.levelId);
  const cat = data.catOf.get(m.categoryId);
  let lastAt = m.lastAt;
  let lastUser = m.lastUser;
  let lastByMe = m.lastUserId === uid();
  let rejected = m.myRejected;
  const mine = local[m.id];
  const mineAt = mine ? mine.at - data.offset : 0; // 手机时间 → 服务器时间
  if (mine && (!lastAt || mineAt >= lastAt)) {
    lastAt = mineAt;
    lastUser = session.user?.name || '';
    lastByMe = true;
    rejected = 0; // 重新登记后，之前被驳回的会随之结案
  }
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    spec: m.spec,
    unit: m.unit,
    levelId: m.levelId,
    location: loc?.code || null,
    locationName: loc?.kind === 'spot' ? loc.shelfName : '',
    categoryId: m.categoryId,
    category: cat ? `${cat.big}_${cat.small}` : '',
    status: materialStatus({ lastAt, rejected }, now, data.overdueDays),
    lastAt,
    lastUser,
    lastByMe,
    myRejected: rejected,
  };
}

export const categoriesOf = () => data?.categories || [];
export const mineOf = () => data?.mine || [];
export function setMine(ids) {
  if (!data) return;
  data.mine = ids;
  kv.get(`bundle_${uid()}`)
    .then((raw) => raw && kv.set(`bundle_${uid()}`, { ...raw, mine: ids }))
    .catch(() => {});
}

/**
 * 搜索：关键字（编码、名称、规格、库位、堆放位名称、类别、备注），可按大类或小类筛；
 * mine：只看我负责的大类/小类（没设负责类别时不限）。只选类别不输关键字也能列出来。
 */
export function searchMaterials({ q = '', categoryId = '', mine = false, offset = 0, limit = 60 }) {
  if (!data) return [];
  const kw = String(q).trim().toLowerCase();
  const cid = Number(categoryId) || 0;
  if (!kw && !cid) return [];
  const myIds = mine && data.mine.length ? new Set(data.mine) : null;
  const out = [];
  let skip = offset;
  for (const m of data.mats) {
    const cat = data.catOf.get(m.categoryId);
    if (cid && m.categoryId !== cid && cat?.bigId !== cid) continue;
    if (myIds && !myIds.has(m.categoryId) && !myIds.has(cat?.bigId)) continue;
    if (kw && !m.hay.includes(kw)) continue;
    if (skip > 0) {
      skip--;
      continue;
    }
    out.push(m);
    if (out.length >= limit) break;
  }
  const now = Date.now();
  return out.map((m) => view(m, now));
}

/** 某个货架层上的物料 */
export function levelMaterials(levelId) {
  if (!data) return [];
  const now = Date.now();
  return (data.byLevel.get(levelId) || [])
    .map((m) => view(m, now))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/** 库位状态：有人来过就算（红色只算本人的待重交） */
function levelOf(list, now) {
  return levelStatus(
    list.map((m) => {
      const v = view(m, now);
      return { lastAt: v.lastAt, rejected: v.myRejected };
    }),
    now,
    data.overdueDays,
  );
}

function levelStatusMap(now) {
  const out = new Map();
  for (const [levelId, list] of data.byLevel) out.set(levelId, levelOf(list, now));
  return out;
}

/** 按库位找第一步：区域 → 排（带物料数和状态） */
export function locationTree() {
  if (!data) return [];
  const st = levelStatusMap(Date.now());
  const count = (l) => data.byLevel.get(l.id)?.length || 0;
  return data.floors.map((f) => ({
    id: f.id,
    name: f.name,
    kind: f.kind,
    rows: f.rows.map((r) => {
      const lv = r.shelves.flatMap((s) => s.levels);
      return { row: r.row, label: r.label, name: r.name, count: lv.reduce((a, l) => a + count(l), 0), status: worstStatus(lv.map((l) => st.get(l.id) || 'empty')) };
    }),
  }));
}

/** 第二步：某一排的 货架 × 层 */
export function rowDetail(floorId, row) {
  if (!data) return null;
  const f = data.floors.find((x) => x.id === floorId);
  const r = f?.rows.find((x) => x.row === row);
  if (!r) return null;
  const now = Date.now();
  const shelves = r.shelves.map((s) => {
    const levels = s.levels.map((l) => {
      const list = data.byLevel.get(l.id) || [];
      return { id: l.id, level: l.level, code: l.code, count: list.length, status: levelOf(list, now) };
    });
    return { id: s.id, shelf: s.shelf, code: s.code, name: s.name, count: levels.reduce((a, l) => a + l.count, 0), status: visitedStatus(levels.map((l) => l.status)), levels };
  });
  return { floorId, area: f.name, kind: f.kind, row, label: r.label, shelves };
}
