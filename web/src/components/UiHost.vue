<script setup>
import { ui } from '@/ui';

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
    <div v-if="ui.photo" class="lightbox" @click="ui.photo = null">
      <img :src="ui.photo" alt="照片大图" />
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
  align-items: center;
  justify-content: center;
  padding: 24px;
  cursor: zoom-out;
}
.lightbox img {
  max-width: 100%;
  max-height: 100%;
  border-radius: 10px;
}
</style>
