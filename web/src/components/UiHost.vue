<script setup>
import { onMounted, onUnmounted } from 'vue';
import { ui } from '@/ui';

// 大图：左右按钮或方向键翻上一张 / 下一张，Esc 或点空白处关闭
function go(d) {
  const p = ui.photo;
  if (!p) return;
  const i = p.i + d;
  if (i >= 0 && i < p.urls.length) p.i = i;
}
function onKey(e) {
  if (!ui.photo) return;
  if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'Escape') ui.photo = null;
  else return;
  e.preventDefault();
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));

function ok() {
  const d = ui.dialog;
  if (d.input && d.input.required && !d.input.value.trim()) return;
  d.done(true);
}
</script>

<template>
  <div class="toasts">
    <div v-for="t in ui.toasts" :key="t.id" class="toast" :class="t.type">{{ t.text }}</div>
  </div>

  <Transition name="fade">
    <div v-if="ui.dialog" class="mask" style="z-index: 60" @click="ui.dialog.done(false)"></div>
  </Transition>
  <Transition name="fade">
    <div v-if="ui.dialog" class="modal" role="dialog" aria-modal="true" @keydown.esc="ui.dialog.done(false)">
      <h3>{{ ui.dialog.title }}</h3>
      <p v-if="ui.dialog.message" class="ink2" style="white-space: pre-line">{{ ui.dialog.message }}</p>
      <textarea
        v-if="ui.dialog.input"
        v-model="ui.dialog.input.value"
        class="textarea"
        rows="3"
        style="margin-top: 12px"
        :placeholder="ui.dialog.input.placeholder"
        autofocus
      ></textarea>
      <div class="foot">
        <button class="btn" @click="ui.dialog.done(false)">取消</button>
        <button class="btn primary" :style="ui.dialog.danger ? 'background: var(--red)' : ''" @click="ok">{{ ui.dialog.okText }}</button>
      </div>
    </div>
  </Transition>

  <Transition name="fade">
    <div v-if="ui.photo" class="lightbox" @click.self="ui.photo = null">
      <div class="lb-row" @click.self="ui.photo = null">
        <button v-if="ui.photo.urls.length > 1" class="lb-nav" :disabled="ui.photo.i === 0" aria-label="上一张" @click="go(-1)">
          <svg viewBox="0 0 24 24" width="22" height="22"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <img :src="ui.photo.urls[ui.photo.i]" alt="照片大图" @click="ui.photo = null" />
        <button v-if="ui.photo.urls.length > 1" class="lb-nav" :disabled="ui.photo.i === ui.photo.urls.length - 1" aria-label="下一张" @click="go(1)">
          <svg viewBox="0 0 24 24" width="22" height="22"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
      <p v-if="ui.photo.urls.length > 1" class="lb-count num">{{ ui.photo.i + 1 }} / {{ ui.photo.urls.length }}</p>
    </div>
  </Transition>
</template>

<style scoped>
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(23, 23, 23, 0.82);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px 16px;
  cursor: zoom-out;
}
.lb-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  max-width: 100%;
  min-height: 0;
}
.lb-row img {
  max-width: calc(100vw - 32px - 2 * (44px + 14px));
  max-height: calc(100vh - 48px - 40px);
  border-radius: 10px;
  object-fit: contain;
}
.lb-nav {
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 0;
  background: rgba(255, 255, 255, 0.92);
  color: var(--ink);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background 0.15s, opacity 0.15s;
}
.lb-nav:hover:not(:disabled) {
  background: #fff;
}
.lb-nav:disabled {
  opacity: 0.3;
  cursor: default;
}
.lb-count {
  margin: 0;
  color: rgba(255, 255, 255, 0.8);
  font-size: 13px;
  cursor: default;
}
</style>
