// 看板动画共用一个 requestAnimationFrame 循环：镜头先算，小人后算，保证同一帧里坐标一致。
// 回调返回 true 表示下一帧还要继续；都不需要时循环停下，有事再 wake()。
// 标签页隐藏时浏览器会自动暂停 rAF，大屏长期挂着也不会空转。

const subs = []; // [{ fn, prio }]
let raf = 0;
let last = 0;

function frame(now) {
  raf = 0;
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
  last = now;
  let more = false;
  for (const s of subs) {
    try {
      if (s.fn(now, dt)) more = true;
    } catch (e) {
      console.error(e);
    }
  }
  if (more) raf = requestAnimationFrame(frame);
  else last = 0;
}

export function wake() {
  if (!raf) raf = requestAnimationFrame(frame);
}

/** 注册一个每帧回调，prio 小的先执行；返回注销函数 */
export function onTick(fn, prio = 0) {
  const s = { fn, prio };
  subs.push(s);
  subs.sort((a, b) => a.prio - b.prio);
  wake();
  return () => {
    const i = subs.indexOf(s);
    if (i >= 0) subs.splice(i, 1);
    if (!subs.length && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    }
  };
}
