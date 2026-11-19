// 手机巡检页的在线心跳：页面在前台、处在 /m 下、登录的是巡检员时，每 30 秒报一次。
// 看板据此让角落里的小人站起来；超过 2 分钟没心跳，小人坐回去。
import { api, session } from '@/api';

const EVERY = 30000;
let timer = null;
let active = false;

function send() {
  if (!session.token || session.user?.role !== 'inspector') return;
  api.post('/api/presence/beat', {}, { timeout: 15000 }).catch(() => {});
}

function sync() {
  const want = active && document.visibilityState === 'visible';
  if (want && !timer) {
    send();
    timer = setInterval(send, EVERY);
  } else if (!want && timer) {
    clearInterval(timer);
    timer = null;
  }
}

document.addEventListener('visibilitychange', sync);

/** 路由切换时调用：在手机巡检端就开始心跳 */
export function setPresenceActive(on) {
  active = on;
  sync();
}

/** 点进某个货架层：看板上的小人往那个货架走 */
export function reportLevel(levelId) {
  if (session.user?.role !== 'inspector') return;
  api.post('/api/presence/at', { levelId }).catch(() => {});
}
