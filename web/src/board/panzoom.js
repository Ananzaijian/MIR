// 给 SVG 视图加滚轮缩放和拖动平移。大仓库在总览里会被缩得很小，需要能放大看局部。
import { ref, computed, onMounted, onUnmounted } from 'vue';

const MAX_K = 10;

/**
 * svgRef: <svg> 的 ref；vb: 返回 { x, y, w, h }（viewBox）的函数。
 * 用法：把内容包在 <g :transform="pz.transform.value"> 里，svg 上绑 pz.on 的事件。
 */
export function usePanZoom(svgRef, vb) {
  const size = ref({ w: 0, h: 0 }); // 容器的像素尺寸
  const k = ref(1);
  const tx = ref(0);
  const ty = ref(0);
  let ro;

  onMounted(() => {
    const el = svgRef.value;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) size.value = { w: r.width, h: r.height };
    };
    measure();
    ro = new ResizeObserver(measure);
    ro.observe(el);
  });
  onUnmounted(() => ro?.disconnect());

  /** 未缩放时，一个屏幕像素等于多少个 SVG 单位 */
  const unit = computed(() => {
    const v = vb();
    const s = size.value;
    if (!s.w || !s.h) return 1;
    return Math.max(v.w / s.w, v.h / s.h);
  });

  const transform = computed(() => `translate(${tx.value.toFixed(2)},${ty.value.toFixed(2)}) scale(${k.value.toFixed(4)})`);

  function clamp() {
    const v = vb();
    if (k.value <= 1.001) {
      k.value = 1;
      tx.value = 0;
      ty.value = 0;
      return;
    }
    // 内容不能被拖出视野
    tx.value = Math.min(v.x * (1 - k.value), Math.max((v.x + v.w) * (1 - k.value), tx.value));
    ty.value = Math.min(v.y * (1 - k.value), Math.max((v.y + v.h) * (1 - k.value), ty.value));
  }

  function zoomAt(px, py, factor) {
    const nk = Math.min(MAX_K, Math.max(1, k.value * factor));
    const r = nk / k.value;
    tx.value = px - (px - tx.value) * r;
    ty.value = py - (py - ty.value) * r;
    k.value = nk;
    clamp();
  }

  function toSvg(ev) {
    const el = svgRef.value;
    const m = el.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  function onWheel(ev) {
    ev.preventDefault();
    const p = toSvg(ev);
    zoomAt(p.x, p.y, Math.exp(-ev.deltaY * 0.0016));
  }

  // 拖动：移动超过几个像素才算拖，免得吃掉点击
  let start = null;
  let dragged = false;
  const dragging = ref(false);
  function onPointerDown(ev) {
    if (ev.button !== 0 || k.value <= 1) return;
    start = { x: ev.clientX, y: ev.clientY, tx: tx.value, ty: ty.value };
    dragged = false;
  }
  function onPointerMove(ev) {
    if (!start) return;
    const dx = ev.clientX - start.x;
    const dy = ev.clientY - start.y;
    if (!dragged && Math.hypot(dx, dy) < 5) return;
    dragged = true;
    dragging.value = true;
    tx.value = start.tx + dx * unit.value;
    ty.value = start.ty + dy * unit.value;
    clamp();
  }
  function onPointerUp() {
    start = null;
    dragging.value = false;
  }
  /** 拖动结束后的那次 click 不算点击 */
  function onClickCapture(ev) {
    if (dragged) {
      ev.stopPropagation();
      ev.preventDefault();
      dragged = false;
    }
  }

  function zoomBy(factor) {
    const v = vb();
    // 以当前视野中心为准
    zoomAt(v.x + v.w / 2, v.y + v.h / 2, factor);
  }
  function reset() {
    k.value = 1;
    clamp();
  }

  /** 当前平移量（SVG 单位），给需要自己换算坐标的人用 */
  const offset = () => ({ x: tx.value, y: ty.value });

  return { size, k, unit, transform, offset, dragging, zoomBy, reset, onWheel, onPointerDown, onPointerMove, onPointerUp, onClickCapture };
}
