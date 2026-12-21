import { reactive } from 'vue';
// 状态文案和计算放在 shared/rules.js，手机端、看板、服务端共用
export { STATUS_TEXT, ITEM_STATUS_TEXT, REJECT_TEXT } from '@shared/rules.js';

export const session = reactive({
  token: localStorage.getItem('mir_token') || '',
  user: JSON.parse(localStorage.getItem('mir_user') || 'null'),
});

const MOBILE_UA_RE = /Android|iPhone|iPod|Windows Phone|Mobile|HarmonyOS|BlackBerry|IEMobile|Opera Mini/i;
export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  if (navigator.userAgentData?.mobile) return true;
  if (MOBILE_UA_RE.test(navigator.userAgent || '')) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px) and (pointer: coarse)').matches) return true;
  return false;
}

export function setSession(token, user) {
  session.token = token || '';
  session.user = user || null;
  if (token) {
    localStorage.setItem('mir_token', token);
    localStorage.setItem('mir_user', JSON.stringify(user));
  } else {
    localStorage.removeItem('mir_token');
    localStorage.removeItem('mir_user');
  }
}

// 网络状态：最近一次请求连没连上服务器（手机端离线巡检用：没网时提示、有网时自动补传）
export const net = reactive({ online: true, changedAt: 0 });
function setOnline(v) {
  if (net.online !== v) {
    net.online = v;
    net.changedAt = Date.now();
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

async function request(method, url, body, opts = {}) {
  const headers = {};
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  // timeout：手机后台的请求（探网、补传）要限时；信号差时连接可能半天不失败，超时就当没网，下次再试
  const ctrl = opts.timeout ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeout) : null;
  try {
    res = await fetch(url, { method, headers, body: payload, signal: ctrl?.signal });
  } catch {
    clearTimeout(timer);
    setOnline(false);
    const err = new Error('连不上服务器，请检查网络');
    err.network = true;
    throw err;
  }
  clearTimeout(timer);
  setOnline(true);
  if (res.status === 401 && !opts.noRedirect) {
    setSession('', null);
    onUnauthorized();
  }
  if (!res.ok) {
    let msg = `请求失败（${res.status}）`;
    let code;
    try {
      const data = await res.json();
      msg = data.error || msg;
      code = data.code;
    } catch {}
    const err = new Error(msg);
    err.status = res.status;
    if (code) err.code = code;
    throw err;
  }
  if (opts.blob) return res.blob();
  return res.json();
}

export const api = {
  get: (url, params, opts) => request('GET', withQuery(url, params), undefined, opts),
  post: (url, body, opts) => request('POST', url, body ?? {}, opts),
  put: (url, body) => request('PUT', url, body ?? {}),
  del: (url) => request('DELETE', url),
  /** fields：随文件一起传的表单字段（放在文件前面，服务端读文件时就能拿到） */
  upload: (url, file, name = 'photo.jpg', fields = {}, opts) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.append('file', file, file.name || name);
    return request('POST', url, fd, opts);
  },
  /** 带登录态下载文件（Excel 导出） */
  async download(url, params, filename) {
    const blob = await request('GET', withQuery(url, params), undefined, { blob: true });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },
};

export function withQuery(url, params) {
  if (!params) return url;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
  const s = q.toString();
  return s ? `${url}?${s}` : url;
}

// ---------- 格式化 ----------
const p2 = (n) => String(n).padStart(2, '0');
export function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}
export function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
export function fmtClock(ts) {
  const d = new Date(ts);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
/** “今天 10:21” “昨天 16:05” “3 天前” “11 月 2 日” */
export function fmtAgo(ts) {
  if (!ts) return '从未巡检';
  const day = (t) => new Date(new Date(t).setHours(0, 0, 0, 0)).getTime();
  const days = Math.round((day(Date.now()) - day(ts)) / 86400000);
  if (days <= 0) return `今天 ${fmtClock(ts)}`;
  if (days === 1) return `昨天 ${fmtClock(ts)}`;
  if (days < 30) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
/** “11 月 2 日” */
export function fmtCnDate(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
/** 库位的显示写法：堆放位有名称时是“F38 · 卸货平台”（和服务端共用 shared/layout.js） */
export { locationText as locText } from '@shared/layout.js';

export function fmtQty(n) {
  if (n == null) return '—';
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}
export function fmtDelta(n) {
  if (n == null) return '—';
  if (n === 0) return '0';
  return (n > 0 ? '+' : '−') + fmtQty(Math.abs(n));
}

export const REJECT_TAG = { rejected: 'red', resubmitted: 'green', covered: '' };
