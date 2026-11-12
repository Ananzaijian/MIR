// 状态计算的纯函数和文案，手机端、看板、服务端共用。配色见 web/src/styles/base.css 里的 --st-* 和 .dot。

export const STATUS = { EMPTY: 'empty', DONE: 'done', IDLE: 'idle', OVERDUE: 'overdue', REJECTED: 'rejected' };
const SEVERITY = { empty: -1, done: 0, idle: 1, overdue: 2, rejected: 3 };

/** 库位 / 物料状态的文案 */
export const STATUS_TEXT = { done: '今日已巡检', idle: '今日未巡检', overdue: '超期未巡检', rejected: '有驳回待重交', empty: '未放物料' };

/** 单条记录的状态 */
export const ITEM_STATUS = { NORMAL: 'normal', REJECTED: 'rejected', RESUBMITTED: 'resubmitted', COVERED: 'covered' };
export const ITEM_STATUS_TEXT = { normal: '正常', rejected: '被驳回 · 待重交', resubmitted: '被驳回 · 已重交', covered: '被驳回 · 已由他人覆盖' };

export function dayStart(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 单个物料的状态。
 * m: { lastAt: 最近一次有效巡检时间(ms)|null, rejected: 被驳回且还没重交、也没被覆盖的记录数 }
 * 被驳回的记录不算有效巡检，所以 lastAt 里不含它们。
 */
export function materialStatus(m, now, overdueDays = 7) {
  if (m.rejected > 0) return STATUS.REJECTED;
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

/**
 * 自动结案的判定：被驳回的记录之后，同一物料只要有一条更晚的有效记录，就算“已由他人覆盖”。
 * rejectedSubmittedAt: 被驳回那条记录的提交时间；laterValidTimes: 该物料所有有效记录的提交时间。
 */
export function isCovered(rejectedSubmittedAt, validTimes) {
  return validTimes.some((t) => t > rejectedSubmittedAt);
}
