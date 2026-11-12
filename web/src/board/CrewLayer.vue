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
  // 离线的先画、在线的后画：在线的人永远盖在坐着的人上面，不会被挡住
  list.value = [...crew.figs.values()]
    .map((f) => ({ id: f.id, name: f.name, color: f.color, pose: f.pose, online: f.online }))
    .sort((a, b) => a.online - b.online);
};

const els = new Map();
const setEl = (id, el) => (el ? els.set(id, el) : els.delete(id));
const masks = new Map(); // id → <path>，挡在前面的货架轮廓
const setMask = (id, el) => (el ? masks.set(id, el) : masks.delete(id));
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
  // 俯视时小人跟着格子大小缩放（格子越大画得越大），但不会大到离谱
  const scale = Math.min(1.7, Math.max(0.85, props.view.cellPx() / 40)).toFixed(2);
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
    const body = el.firstElementChild?.firstElementChild;
    const mask = masks.get(f.id);
    if (mask) {
      const d = crew.occluders(f);
      if (mask.getAttribute('d') !== d) mask.setAttribute('d', d);
    }
    if (body) body.setAttribute('transform', isTop ? `rotate(${(((f.angS ?? Math.PI / 2) * 180) / Math.PI).toFixed(1)}) scale(${scale})` : f.flip ? 'scale(-1,1)' : '');
    const name = el.lastElementChild;
    if (name && isTop) name.setAttribute('transform', `translate(0,${(13 * scale + 10).toFixed(1)})`);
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

    <defs>
      <!-- 每个小人一个遮罩：白色是能看见的，黑色是被前面的货架挡住的 -->
      <mask v-for="f in list" :id="`crew-occ-${f.id}`" :key="f.id" maskUnits="userSpaceOnUse" x="-300" y="-300" width="600" height="600">
        <rect x="-300" y="-300" width="600" height="600" fill="#fff" />
        <path :ref="(el) => setMask(f.id, el)" fill="#000" d="" />
      </mask>
    </defs>

    <g v-for="f in list" :key="f.id" :ref="(el) => setEl(f.id, el)" class="fig" :class="[f.pose, { off: !f.online, top }]" style="display: none">
      <g :mask="`url(#crew-occ-${f.id})`">
      <g>
        <template v-if="top">
          <!-- 俯视：戴安全帽、穿深色工作马甲的巡检员。帽子是每人的颜色。头朝 +x 画，整组按前进方向旋转。不描白边 -->
          <circle v-if="f.pose === 'work'" r="13" class="pulse" :stroke="f.color" />
          <ellipse cx="1.5" cy="2" rx="9" ry="10.5" class="tshadow" />
          <rect x="-1.5" y="-5.6" width="6" height="3.4" rx="1.7" class="foot l" />
          <rect x="-1.5" y="2.2" width="6" height="3.4" rx="1.7" class="foot r" />
          <template v-if="f.pose === 'work'">
            <!-- 双手伸向货架，端着平板 -->
            <rect x="-0.5" y="-8.2" width="10.5" height="3.2" rx="1.6" class="tarm reach" />
            <rect x="-0.5" y="5" width="10.5" height="3.2" rx="1.6" class="tarm reach" />
            <circle cx="9.6" cy="-6.6" r="1.6" class="hand" />
            <circle cx="9.6" cy="6.6" r="1.6" class="hand" />
            <rect x="8.4" y="-5.2" width="4.2" height="10.4" rx="1.2" class="tablet" />
            <rect x="9.2" y="-4.2" width="2.6" height="8.4" rx="0.6" class="screen" />
          </template>
          <template v-else>
            <rect x="-2.6" y="-9.6" width="5.6" height="3" rx="1.5" class="tarm l" />
            <rect x="-2.6" y="6.6" width="5.6" height="3" rx="1.5" class="tarm r" />
          </template>
          <!-- 肩背：胶囊形马甲，加一道反光条 -->
          <rect x="-5.2" y="-8.2" width="9.6" height="16.4" rx="4.8" class="torso" />
          <rect x="-3.4" y="-8" width="1.6" height="16" rx="0.8" class="reflect" />
          <!-- 安全帽：帽檐朝前，中间一道帽脊 -->
          <ellipse cx="1.1" rx="5.6" ry="5" :fill="f.color" class="brim" />
          <circle cx="-0.2" r="4.5" :fill="f.color" class="helmet" />
          <rect x="-4.2" y="-0.7" width="7.6" height="1.4" rx="0.7" class="ridge" />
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
      </g>
      <!-- 名字：侧视时在头顶（白色描边），俯视时在脚下的深色小标签里 -->
      <g :class="{ pill: top }" :transform="top ? 'translate(0,23)' : 'translate(0,-31)'">
        <rect v-if="top" :x="-(f.name.length * 5.4 + 5)" y="-9" :width="f.name.length * 10.8 + 10" height="13" rx="6.5" class="pillbg" />
        <text :y="top ? 1.4 : 0" text-anchor="middle" class="name">{{ f.name }}</text>
      </g>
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
.pill .name {
  fill: #fff;
  stroke: none;
  font-size: 10px;
  font-weight: 500;
}
.pillbg {
  fill: #171717;
  opacity: 0.82;
}
.off .name {
  fill: var(--ink3);
  font-weight: 400;
}
.off > g {
  opacity: 0.75;
}
/* 俯视小人 */
.tshadow {
  fill: #171717;
  opacity: 0.1;
}
.foot {
  fill: #2b2b2a;
  transform-box: fill-box;
  transform-origin: center;
}
.torso,
.tarm {
  fill: #3d3d3b;
}
.tarm {
  transform-box: fill-box;
  transform-origin: center;
}
.reflect {
  fill: #c9c9c5;
}
.hand {
  fill: #efcfae;
}
.brim {
  filter: brightness(0.82);
}
.helmet {
  stroke: rgba(0, 0, 0, 0.16);
  stroke-width: 0.6;
}
.ridge {
  fill: #000;
  opacity: 0.14;
}
.tablet {
  fill: #2b2b2a;
}
.screen {
  fill: #7fb3f7;
}
.top.walk .foot.l,
.top.walk .tarm.r {
  animation: stride 0.46s ease-in-out infinite alternate;
}
.top.walk .foot.r,
.top.walk .tarm.l {
  animation: stride 0.46s ease-in-out infinite alternate-reverse;
}
@keyframes stride {
  from {
    transform: translateX(-3px);
  }
  to {
    transform: translateX(3px);
  }
}
.top.work .reach {
  animation: fiddle 0.38s ease-in-out infinite alternate;
}
.top.work .reach + .reach {
  animation-delay: -0.19s;
}
@keyframes fiddle {
  from {
    transform: translateX(-1.2px);
  }
  to {
    transform: translateX(1.4px);
  }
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
  .top.walk .foot,
  .top.walk .tarm,
  .top.work .reach,
  .pulse {
    animation: none;
  }
}
</style>
