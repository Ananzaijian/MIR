<script setup>
import { ref, onMounted, computed } from 'vue';
import { api } from '@/api';
import { toast, toastErr, confirm } from '@/ui';

const s = ref(null);
const photos = ref(null);
const saving = ref(false);

async function load() {
  try {
    s.value = await api.get('/api/admin/settings');
    s.value.copy_percent = Math.round(s.value.copy_ratio * 100);
    photos.value = await api.get('/api/admin/photos/expired');
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);

const boardUrl = computed(() => (s.value ? `${location.origin}/board?token=${s.value.board_token}` : ''));

async function save() {
  saving.value = true;
  try {
    await api.put('/api/admin/settings', { ...s.value, copy_ratio: s.value.copy_percent / 100 });
    toast('已保存');
    load();
  } catch (e) {
    toastErr(e);
  } finally {
    saving.value = false;
  }
}

async function copyUrl() {
  try {
    await navigator.clipboard.writeText(boardUrl.value);
    toast('链接已复制');
  } catch {
    toast('复制失败，请手动选中链接复制', 'err');
  }
}

async function resetToken() {
  if (!(await confirm('重新生成看板链接？', '旧链接会立刻失效，正在显示的大屏需要换成新链接。', { okText: '重新生成', danger: true }))) return;
  try {
    const r = await api.post('/api/admin/settings/board-token');
    s.value.board_token = r.board_token;
    toast('已生成新链接');
  } catch (e) {
    toastErr(e);
  }
}

async function purge() {
  if (!(await confirm(`清理 ${photos.value.expired} 张过期照片？`, `会删除 ${photos.value.retainDays} 天前的照片文件，不能恢复。\n照片的感知哈希会永久保留，查重不受影响。`, { okText: '清理', danger: true }))) return;
  try {
    const r = await api.post('/api/admin/photos/purge');
    toast(`已清理 ${r.purged} 张照片`);
    load();
  } catch (e) {
    toastErr(e);
  }
}
</script>

<template>
  <div class="page" style="max-width: 860px">
    <div class="page-head">
      <div>
        <h1>设置</h1>
        <p class="sub">防作弊判定参数 · 看板链接 · 照片清理</p>
      </div>
    </div>
    <p v-if="!s" class="empty">加载中…</p>
    <template v-else>
      <form class="card pad" @submit.prevent="save">
        <h2 class="sec">判定参数</h2>
        <div class="set">
          <div>
            <b>照片查重阈值</b>
            <p class="muted small">新照片与全部历史照片比对感知哈希（64 位）。差异不超过这个值就算相似。越大越严，误报也越多。</p>
          </div>
          <div class="ctl"><input v-model.number="s.phash_threshold" class="input num" type="number" min="0" max="32" required /> <span class="muted">/ 64</span></div>
        </div>
        <div class="set">
          <div>
            <b>非现场照片</b>
            <p class="muted small">照片拍摄时间早于上传时间超过这么多分钟，或读不到拍摄时间，标为“非现场照片”。</p>
          </div>
          <div class="ctl"><input v-model.number="s.offsite_minutes" class="input num" type="number" min="1" max="1440" required /> <span class="muted">分钟</span></div>
        </div>
        <div class="set">
          <div>
            <b>数量照抄</b>
            <p class="muted small">一次巡检里，数量与上次完全相同的比例达到这个值，且条目数够多时，整次标为“数量疑似照抄”。只提示，不拦截。</p>
          </div>
          <div class="ctl">
            <input v-model.number="s.copy_percent" class="input num" type="number" min="50" max="100" required /> <span class="muted">% 且 ≥</span>
            <input v-model.number="s.copy_min_items" class="input num" type="number" min="2" max="100" required /> <span class="muted">条</span>
          </div>
        </div>
        <div class="set">
          <div>
            <b>超期未巡检</b>
            <p class="muted small">物料超过这么多天没人巡检，看板上货架标橙色。</p>
          </div>
          <div class="ctl"><input v-model.number="s.overdue_days" class="input num" type="number" min="1" max="90" required /> <span class="muted">天</span></div>
        </div>
        <div class="set">
          <div>
            <b>照片保留</b>
            <p class="muted small">超过这么多天的照片可以在下面手动清理。</p>
          </div>
          <div class="ctl"><input v-model.number="s.photo_retain_days" class="input num" type="number" min="30" max="3650" required /> <span class="muted">天</span></div>
        </div>
        <div class="set">
          <div><b>看板标题</b></div>
          <div class="ctl"><input v-model="s.board_title" class="input" style="width: 240px" maxlength="40" /></div>
        </div>
        <div class="row" style="justify-content: flex-end; margin-top: 16px"><button class="btn primary" :disabled="saving">保存</button></div>
      </form>

      <div class="card pad">
        <h2 class="sec">看板链接</h2>
        <p class="muted small" style="margin-bottom: 10px">拿到链接的人不用登录就能看看板，但只能看，没有任何审核操作。</p>
        <div class="row wrap">
          <input class="input grow num" :value="boardUrl" readonly @focus="$event.target.select()" />
          <button class="btn" @click="copyUrl">复制</button>
          <a class="btn" :href="boardUrl" target="_blank" rel="noopener">打开 ↗</a>
          <button class="btn danger" @click="resetToken">重新生成</button>
        </div>
      </div>

      <div v-if="photos" class="card pad">
        <h2 class="sec">照片清理</h2>
        <div class="row wrap">
          <p class="grow">
            现有 <b class="num">{{ photos.total }}</b> 张照片，其中 <b class="num">{{ photos.expired }}</b> 张已超过 {{ photos.retainDays }} 天。
            <span class="muted small"><br />清理只删照片文件，感知哈希永久保留。</span>
          </p>
          <button class="btn danger" :disabled="!photos.expired" @click="purge">清理过期照片</button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.card + .card {
  margin-top: 14px;
}
.sec {
  font-size: 14px;
  margin-bottom: 8px;
}
.set {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 13px 0;
  border-bottom: 1px solid var(--line);
}
.set > div:first-child {
  flex: 1;
}
.ctl {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.ctl .input.num {
  width: 72px;
  text-align: right;
}
</style>
