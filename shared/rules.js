// 防作弊与状态聚合的纯函数，前后端共用。

/** 两个 64 位感知哈希（16 位十六进制字符串）的汉明距离 */
export function hamming(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) {
    x &= x - 1n;
    n++;
  }
  return n;
}

export function popcount32(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** 距离不超过阈值即判为相似 */
export function isSimilar(a, b, threshold = 8) {
  return hamming(a, b) <= threshold;
}

/**
 * 数量照抄判定。
 * items: [{ qty, prevQty }]，prevQty 为该物料上次登记的数量（没有则为 null）。
 * 条目数 ≥ minItems 且与上次完全相同的比例 ≥ ratio 时判为疑似。
 */
export function detectCopy(items, ratio = 0.9, minItems = 5) {
  const total = items.length;
  const same = items.filter((i) => i.prevQty != null && Number(i.qty) === Number(i.prevQty)).length;
  const rate = total ? same / total : 0;
  return { total, same, rate, flagged: total >= minItems && rate >= ratio - 1e-9 };
}

/**
 * 非现场照片判定：读不到拍摄时间，或拍摄时间早于上传时间超过 N 分钟。
 */
export function isOffsite(exifTime, uploadedAt, minutes = 10) {
  if (!exifTime) return true;
  return uploadedAt - exifTime > minutes * 60000;
}

export const STATUS = { EMPTY: 'empty', DONE: 'done', IDLE: 'idle', OVERDUE: 'overdue', PENDING: 'pending' };
const SEVERITY = { empty: -1, done: 0, idle: 1, overdue: 2, pending: 3 };

export function dayStart(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 单个物料的状态。
 * m: { lastAt: 最近一次有效巡检时间(ms)|null, pending: 待审核疑似记录数 }
 */
export function materialStatus(m, now, overdueDays = 7) {
  if (m.pending > 0) return STATUS.PENDING;
  if (!m.lastAt) return STATUS.OVERDUE;
  const today = dayStart(now);
  if (m.lastAt >= today) return STATUS.DONE;
  const days = Math.round((today - dayStart(m.lastAt)) / 86400000);
  return days > overdueDays ? STATUS.OVERDUE : STATUS.IDLE;
}

/** 取一组状态里最严重的；没有物料时为 empty */
export function worstStatus(list) {
  let worst = STATUS.EMPTY;
  for (const s of list) if (SEVERITY[s] > SEVERITY[worst]) worst = s;
  return worst;
}

/** 货架状态：各层所有物料中最严重的状态 */
export function shelfStatus(materials, now, overdueDays = 7) {
  return worstStatus(materials.map((m) => materialStatus(m, now, overdueDays)));
}
