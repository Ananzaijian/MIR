// 管理后台用的轻量提示和确认框（手机端用 Vant 自带的）
import { reactive } from 'vue';

export const ui = reactive({ toasts: [], dialog: null, photo: null }); // photo: { urls, i }

let seq = 0;
export function toast(text, type = '') {
  const t = { id: ++seq, text, type };
  ui.toasts.push(t);
  setTimeout(() => {
    const i = ui.toasts.indexOf(t);
    if (i >= 0) ui.toasts.splice(i, 1);
  }, type === 'err' ? 4200 : 2400);
}
export const toastErr = (e) => toast(e?.message || String(e), 'err');

/** 确认框；opts.input 为真时带一个输入框，resolve 输入的文字 */
export function confirm(title, message = '', opts = {}) {
  return new Promise((resolve) => {
    ui.dialog = {
      title,
      message,
      okText: opts.okText || '确定',
      danger: !!opts.danger,
      input: opts.input ? { placeholder: opts.placeholder || '', value: '', required: opts.required !== false } : null,
      done(ok) {
        const d = ui.dialog;
        ui.dialog = null;
        resolve(ok ? (d.input ? d.input.value.trim() : true) : false);
      },
    };
  });
}

/** 大图预览：传一组照片和点开的那张，可以左右翻（同一条记录里的照片） */
export function viewPhoto(urls, i = 0) {
  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  if (!list.length) return;
  ui.photo = { urls: list, i: Math.min(Math.max(0, i), list.length - 1) };
}
