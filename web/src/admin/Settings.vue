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
    photos.value = await api.get('/api/admin/photos/expired');
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);

// 看板链接要发到大屏、手机上用：本机用 localhost 打开后台时，换成本机的局域网 IP
const lanHosts = ref([]);
const lanIp = ref('');
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
async function loadHosts() {
  if (!isLocal) return;
  try {
    lanHosts.value = (await api.get('/api/admin/lan-hosts')).hosts;
    lanIp.value = lanHosts.value[0]?.ip || '';
  } catch {}
}
onMounted(loadHosts);
const boardOrigin = computed(() => (isLocal && lanIp.value ? `${location.protocol}//${lanIp.value}${location.port ? ':' + location.port : ''}` : location.origin));
const boardUrl = computed(() => (s.value ? `${boardOrigin.value}/board?token=${s.value.board_token}` : ''));

async function save() {
  saving.value = true;
  try {
    await api.put('/api/admin/settings', s.value);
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

// 操作日志导出：默认近 30 天
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const logTo = ref(iso(new Date()));
const logFrom = ref(iso(new Date(Date.now() - 29 * 86400000)));
const exporting = ref(false);
async function exportLog() {
  exporting.value = true;
  try {
    await api.download('/api/admin/audit/export', { from: logFrom.value, to: logTo.value }, `操作日志_${logFrom.value}_${logTo.value}.xlsx`);
  } catch (e) {
    toastErr(e);
  } finally {
    exporting.value = false;
  }
}

async function purge() {
  if (!(await confirm(`清理 ${photos.value.expired} 张过期照片？`, `会删除 ${photos.value.retainDays} 天前的照片文件，不能恢复。\n巡检记录和数量不受影响。`, { okText: '清理', danger: true }))) return;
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
        <p class="sub">超期天数 · 变化门槛 · 看板链接 · 照片清理 · 操作日志</p>
      </div>
    </div>
    <p v-if="!s" class="empty">加载中…</p>
    <template v-else>
      <form class="card pad" @submit.prevent="save">
        <h2 class="sec">基本参数</h2>
        <div class="set">
          <div>
            <b>超期未巡检</b>
            <p class="muted small">物料超过这么多天没人巡检，看板和手机端的库位都标橙色；巡检员负责的大类超过这么多天没人去，看板上他的卡片标红。</p>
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
          <div>
            <b>手机时间可疑</b>
            <p class="muted small">手机离线巡检，回到有网的地方才上传。上传时手机钟和服务器钟差超过这么多分钟，巡检明细里标“手机时间可疑”。多久才上传都不算可疑。</p>
          </div>
          <div class="ctl"><input v-model.number="s.clock_skew_minutes" class="input num" type="number" min="1" max="1440" required /> <span class="muted">分钟</span></div>
        </div>
        <div class="set">
          <div><b>看板标题</b></div>
          <div class="ctl"><input v-model="s.board_title" class="input" style="width: 240px" maxlength="40" /></div>
        </div>
        <div class="row" style="justify-content: flex-end; margin-top: 16px"><button class="btn primary" :disabled="saving">保存</button></div>
      </form>

      <div class="card pad">
        <h2 class="sec">看板链接</h2>
        <p class="muted small" style="margin-bottom: 10px">
          拿到链接的人不用登录就能看看板，但只能看，不能驳回。<template v-if="isLocal && lanIp">链接里用的是本机的局域网地址，同一个 Wi-Fi 下的电脑和手机都能打开。</template>
        </p>
        <div class="row wrap">
          <select v-if="lanHosts.length > 1" v-model="lanIp" class="select" style="width: auto" aria-label="选择本机网卡地址">
            <option v-for="h in lanHosts" :key="h.ip" :value="h.ip">{{ h.ip }}（{{ h.name }}）</option>
          </select>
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
            <span class="muted small"><br />清理只删照片文件，巡检记录保留。</span>
          </p>
          <button class="btn danger" :disabled="!photos.expired" @click="purge">清理过期照片</button>
        </div>
      </div>

      <div class="card pad">
        <h2 class="sec">操作日志</h2>
        <p class="muted small" style="margin-bottom: 10px">提交、撤回、驳回、重交和资料修改都会记录下来，需要时导出成 Excel 查看。</p>
        <div class="row wrap">
          <input v-model="logFrom" class="input num" type="date" aria-label="开始日期" :max="logTo" />
          <span class="muted">至</span>
          <input v-model="logTo" class="input num" type="date" aria-label="结束日期" :min="logFrom" />
          <span class="grow"></span>
          <button class="btn" :disabled="exporting || !logFrom || !logTo" @click="exportLog">{{ exporting ? '导出中…' : '导出操作日志' }}</button>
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
