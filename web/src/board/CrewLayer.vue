<script setup>
// 巡检员小人：盖在仓库视图上的一层像素坐标 SVG（不接收鼠标）。
// 行为在 crew.js；这里负责画小人、每帧更新位置。姿态（坐 / 站 / 走 / 摆弄）的动作用 CSS 动画，不占 JS。
import { ref, shallowRef, computed, watch, onMounted, onUnmounted } from 'vue';
import { Crew, SEAT_W, SEAT_H } from './crew.js';
import { onTick, wake } from './ticker.js';

const props = defineProps({
  view: { type: Object, required: true },
  floors: { type: Array, required: true },
  people: { type: Array, required: true },
  serverOffset: { type: Number, default: 0 },
});

const crew = new Crew(props.view);
const list = shallowRef([]); // 渲染用：[{ id, name, color, pose, online }]
const top = ref(false); // 俯视风格
crew.onChange = () => {
  list.value = [...crew.figs.values()].map((f) => ({ id: f.id, name: f.name, color: f.color, pose: f.pose, online: f.online }));
};

const els = new Map();
const setEl = (id, el) => (el ? els.set(id, el) : els.delete(id));
const restEl = ref(null);

const serverNow = () => Date.now() + props.serverOffset;
const sync = () => {
  crew.sync(props.people, serverNow());
  wake();
};
watch(
  () => props.floors,
  (f) => {
    crew.setFloors(f);
    sync();
  },
  { immediate: true },
);
watch(() => props.people, sync, { deep: true });

let waitTimer = 0;
function tick(now, dt) {
  const moving = crew.step(dt, now);
  const isTop = props.view.topStyle();
  if (isTop !== top.value) top.value = isTop;
  for (const f of crew.figs.values()) {
    const el = els.get(f.id);
    if (!el) continue;
    if (!f.px || f.alpha < 0.01) {
      el.style.display = 'none';
      continue;
    }
    el.style.display = '';
    el.setAttribute('transform', `translate(${f.px[0].toFixed(1)},${f.px[1].toFixed(1)})`);
    el.setAttribute('opacity', f.alpha.toFixed(2));
    const body = el.firstElementChild;
    if (body) body.setAttribute('transform', f.flip ? 'scale(-1,1)' : '');
  }
  if (restEl.value) restEl.value.setAttribute('opacity', props.view.restAlpha().toFixed(2));
  // 站着不动的人过一会儿再溜达：用定时器叫醒，不占帧
  clearTimeout(waitTimer);
  if (!moving) {
    const w = crew.nextWait();
    if (w) waitTimer = setTimeout(wake, Math.max(16, w - performance.now()));
  }
  return moving;
}

let off, idleTimer;
onMounted(() => {
  off = onTick(tick, 1);
  idleTimer = setInterval(sync, 5000); // 检查 3 分钟没动作的人
});
onUnmounted(() => {
  off?.();
  clearInterval(idleTimer);
  clearTimeout(waitTimer);
});

const rest = computed(() => props.view.restRect());
const onlineCount = computed(() => props.people.filter((p) => p.online).length);
const seats = computed(() =>
  props.people.map((_, i) => ({ x: 10 + (i % 5) * SEAT_W + SEAT_W / 2, y: 24 + Math.floor(i / 5) * SEAT_H + SEAT_H - 8 })),
);
</script>

<template>
  <svg class="crew" aria-hidden="true">
    <g v-if="people.length" ref="restEl" :transform="`translate(${rest.x},${rest.y})`">
      <rect :width="rest.w" :height="rest.h" rx="12" class="rest" />
      <text x="12" y="17" class="rest-t">休息区</text>
      <text :x="rest.w - 12" y="17" text-anchor="end" class="rest-n">在线 {{ onlineCount }} / {{ people.length }}</text>
      <rect v-for="(s, i) in seats" :key="i" :x="s.x - 8" :y="s.y - 8" width="16" height="8" rx="2.5" class="stool" />
    </g>

    <g v-for="f in list" :key="f.id" :ref="(el) => setEl(f.id, el)" class="fig" :class="[f.pose, { off: !f.online, top }]" style="display: none">
      <g>
        <template v-if="top">
          <!-- 俯视：肩膀 + 头 -->
          <circle v-if="f.pose === 'work'" r="11" class="pulse" :stroke="f.color" />
          <ellipse rx="8" ry="5.6" :fill="f.online ? f.color : '#c9c9c5'" class="shoulder" />
          <circle r="4.2" class="head" />
        </template>
        <template v-else>
          <ellipse rx="8" ry="2.4" class="shadow" />
          <template v-if="f.pose === 'sit'">
            <rect x="-7" y="-9" width="14" height="9" rx="2.5" class="stool" />
            <rect x="-2" y="-12" width="9" height="3.4" rx="1.7" class="limb" />
            <rect x="4.2" y="-12" width="3.2" height="10" rx="1.6" class="limb" />
            <path d="M-5.5 -11v-7a5.5 5 0 0 1 11 0v7z" :fill="f.online ? f.color : '#c9c9c5'" class="shirt" />
            <rect x="1.5" y="-17.5" width="3" height="7" rx="1.5" class="limb" />
            <circle cx="0.4" cy="-22.6" r="4.3" class="head" />
          </template>
          <template v-else>
            <rect x="-4.2" y="-11" width="3.4" height="11" rx="1.7" class="limb leg l" />
            <rect x="0.8" y="-11" width="3.4" height="11" rx="1.7" class="limb leg r" />
            <g class="upper">
              <path d="M-5.5 -10v-8a5.5 5 0 0 1 11 0v8z" :fill="f.color" class="shirt" />
              <rect x="2.4" y="-19" width="3" height="9" rx="1.5" class="limb arm" />
              <circle cx="0.4" cy="-24" r="4.3" class="head" />
            </g>
          </template>
        </template>
      </g>
      <text :y="top ? 17 : -31" text-anchor="middle" class="name">{{ f.name }}</text>
    </g>
  </svg>
</template>

<style scoped>
.crew {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.rest {
  fill: rgba(255, 255, 255, 0.82);
  stroke: var(--line2);
  stroke-width: 1;
}
.rest-t {
  font-size: 11.5px;
  font-weight: 600;
  fill: var(--ink2);
}
.rest-n {
  font-size: 11px;
  fill: var(--ink3);
  font-family: var(--num);
}
.stool {
  fill: #e4e3e0;
}
.shadow {
  fill: #171717;
  opacity: 0.12;
}
.limb,
.head {
  fill: #171717;
}
.off .limb,
.off .head {
  fill: #a7a7a3;
}
.name {
  font-size: 10.5px;
  font-weight: 600;
  fill: var(--ink);
  paint-order: stroke;
  stroke: #fff;
  stroke-width: 3px;
  stroke-linejoin: round;
}
.off .name {
  fill: var(--ink3);
  font-weight: 400;
}
.shoulder {
  stroke: #fff;
  stroke-width: 1.5;
}

/* 走路：两条腿交替摆，上身轻轻起伏 */
.leg,
.arm {
  transform-box: fill-box;
  transform-origin: 50% 0;
}
.walk .leg.l {
  animation: swing 0.46s ease-in-out infinite alternate;
}
.walk .leg.r {
  animation: swing 0.46s ease-in-out infinite alternate-reverse;
}
.walk .arm {
  animation: swing 0.46s ease-in-out infinite alternate-reverse;
}
.walk .upper {
  animation: bob 0.23s ease-in-out infinite alternate;
}
@keyframes swing {
  from {
    transform: rotate(-26deg);
  }
  to {
    transform: rotate(26deg);
  }
}
@keyframes bob {
  to {
    transform: translateY(-1px);
  }
}
/* 摆弄货架：手臂抬起来来回动，身子微微前倾 */
.work .arm {
  animation: tinker 0.42s ease-in-out infinite alternate;
}
.work .upper {
  transform: rotate(6deg);
  transform-box: fill-box;
  transform-origin: 50% 100%;
}
@keyframes tinker {
  from {
    transform: rotate(-150deg);
  }
  to {
    transform: rotate(-105deg);
  }
}
/* 俯视时摆弄：一圈波纹 */
.pulse {
  fill: none;
  stroke-width: 1.5;
  transform-box: fill-box;
  transform-origin: center;
  animation: pulse 1.1s ease-out infinite;
}
@keyframes pulse {
  from {
    transform: scale(0.6);
    opacity: 0.9;
  }
  to {
    transform: scale(1.5);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .walk .leg,
  .walk .arm,
  .walk .upper,
  .work .arm,
  .pulse {
    animation: none;
  }
}
</style>
