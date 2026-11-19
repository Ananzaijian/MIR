import { onBeforeUnmount } from 'vue';

/**
 * 搜索框用：防抖，并且只认最后一次请求的结果（打字快时，旧请求晚回来不会盖掉新结果）。
 *   const s = useLatest(250);
 *   s.later(fn)  停止输入 delay 毫秒后再跑 fn()
 *   s.now(fn)    马上跑 fn(current)，之前进行中的请求作废；await 之后先看 current() 还是不是最新一次
 *   s.cancel()   取消等待中的，作废进行中的
 */
export function useLatest(delay = 250) {
  let timer;
  let seq = 0;
  const cancel = () => {
    clearTimeout(timer);
    seq++;
  };
  const now = (fn) => {
    clearTimeout(timer);
    const my = ++seq;
    return fn(() => my === seq);
  };
  const later = (fn) => {
    cancel();
    timer = setTimeout(fn, delay);
  };
  onBeforeUnmount(() => clearTimeout(timer));
  return { now, later, cancel };
}
