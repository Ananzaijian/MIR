<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { api, session, fmtAgo } from '@/api';
import { toast, toastErr, confirm } from '@/ui';
import Pager from '@/components/Pager.vue';
import CategoryScopePicker from '@/components/CategoryScopePicker.vue';
import { categoryLabels } from '@shared/category.js';

const users = ref(null);
const form = ref(null);
const saving = ref(false);
const tree = ref([]); // 大类 → 小类
const userCatIds = (u) => u.categoryIds ?? u.bigIds ?? [];
const userCatText = (u) => categoryLabels(tree.value, userCatIds(u)).join('、');

// 搜索与分页
const f = reactive({ q: '', role: '', enabled: '' });
const page = ref(1);
const size = ref(15);
const hasFilter = computed(() => !!(f.q.trim() || f.role || f.enabled !== ''));
function clearFilters() {
  Object.assign(f, { q: '', role: '', enabled: '' });
}
const filteredUsers = computed(() => {
  const list = users.value || [];
  const kw = f.q.trim().toLowerCase();
  return list.filter((u) => {
    if (f.role && u.role !== f.role) return false;
    if (f.enabled !== '' && String(u.enabled ? 1 : 0) !== f.enabled) return false;
    if (kw) {
      const cats = userCatText(u).toLowerCase();
      if (!u.name.toLowerCase().includes(kw) && !u.username.toLowerCase().includes(kw) && !cats.includes(kw)) return false;
    }
    return true;
  });
});
const pagedUsers = computed(() => {
  const start = (page.value - 1) * size.value;
  return filteredUsers.value.slice(start, start + size.value);
});
watch([() => f.q, () => f.role, () => f.enabled, size], () => {
  page.value = 1;
});
watch(filteredUsers, (list) => {
  const maxPage = Math.max(1, Math.ceil(list.length / size.value));
  if (page.value > maxPage) page.value = maxPage;
});
// 浏览器信息只取关键的：系统、浏览器（微信、钉钉等内置浏览器要特别标出来：离线能力不一定靠得住）
function uaText(ua) {
  if (!ua) return '';
  const os = /Android ([\d.]+)/.exec(ua)?.[0].replace('Android', '安卓') || (/iPhone|iPad/.test(ua) ? '苹果' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : '');
  const app = /MicroMessenger/.test(ua) ? '微信内置浏览器' : /DingTalk/.test(ua) ? '钉钉内置浏览器' : /HuaweiBrowser/.test(ua) ? '华为浏览器' : /MiuiBrowser|XiaoMi/.test(ua) ? '小米浏览器' : /HeyTapBrowser|OppoBrowser/.test(ua) ? 'OPPO 浏览器' : /VivoBrowser/.test(ua) ? 'vivo 浏览器' : /UCBrowser/.test(ua) ? 'UC 浏览器' : /QQBrowser/.test(ua) ? 'QQ 浏览器' : /Edg\//.test(ua) ? 'Edge' : /Chrome\/(\d+)/.test(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)[1]}` : /Safari/.test(ua) ? 'Safari' : '其他浏览器';
  return [os, app].filter(Boolean).join(' · ');
}

async function load() {
  try {
    [users.value, tree.value] = await Promise.all([api.get('/api/admin/users'), api.get('/api/admin/categories')]);
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);

function edit(u) {
  form.value = u
    ? { ...u, enabled: !!u.enabled, password: '', categoryIds: [...userCatIds(u)] }
    : { id: 0, username: '', name: '', role: 'inspector', enabled: true, password: '', categoryIds: [] };
}
async function save() {
  saving.value = true;
  try {
    const b = form.value;
    if (b.id) await api.put(`/api/admin/users/${b.id}`, { name: b.name, role: b.role, enabled: b.enabled, password: b.password || undefined, categoryIds: b.categoryIds });
    else await api.post('/api/admin/users', b);
    toast(b.id && b.password ? '已保存，密码已重置' : '已保存');
    form.value = null;
    load();
  } catch (e) {
    toastErr(e);
  } finally {
    saving.value = false;
  }
}
async function toggle(u) {
  if (u.enabled && !(await confirm(`停用 ${u.name}？`, '停用后不能登录，历史记录保留。'))) return;
  try {
    await api.put(`/api/admin/users/${u.id}`, { enabled: !u.enabled });
    load();
  } catch (e) {
    toastErr(e);
  }
}
async function remove(u) {
  if (!(await confirm(`删除账号 ${u.username}？`, '只有没有巡检记录的账号才能删除。', { okText: '删除', danger: true }))) return;
  try {
    await api.del(`/api/admin/users/${u.id}`);
    toast('已删除');
    load();
  } catch (e) {
    toastErr(e);
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>人员</h1>
        <p class="sub">账号由管理员创建 · 巡检员用账号密码登录手机端</p>
      </div>
      <div class="actions"><button class="btn primary" @click="edit(null)">＋ 新增账号</button></div>
    </div>

    <div class="card">
      <div class="filters">
        <input v-model="f.q" class="input grow" placeholder="搜索姓名、账号或负责的类别" aria-label="搜索姓名、账号或负责的类别" />
        <select v-model="f.role" class="select" aria-label="按角色筛选">
          <option value="">全部角色</option>
          <option value="inspector">巡检员</option>
          <option value="admin">管理员</option>
        </select>
        <select v-model="f.enabled" class="select" aria-label="按状态筛选">
          <option value="">全部状态</option>
          <option value="1">启用</option>
          <option value="0">已停用</option>
        </select>
        <button v-if="hasFilter" class="btn ghost" @click="clearFilters">清空</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>姓名</th><th>账号</th><th>角色</th><th>负责的类别</th><th>状态</th><th>最近巡检</th><th>手机 / 浏览器</th><th class="r">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="u in pagedUsers" :key="u.id">
              <td><b>{{ u.name }}</b> <span v-if="u.id === session.user?.id" class="muted small">（我）</span></td>
              <td class="num">{{ u.username }}</td>
              <td><span class="tag" :class="u.role === 'admin' ? 'red' : 'blue'">{{ u.role === 'admin' ? '管理员' : '巡检员' }}</span></td>
              <td class="small ink2">{{ u.role === 'admin' ? '—' : userCatText(u) || '未设置（不限）' }}</td>
              <td><span class="tag" :class="u.enabled ? 'green' : ''">{{ u.enabled ? '启用' : '已停用' }}</span></td>
              <td class="num muted">{{ u.lastAt ? fmtAgo(u.lastAt) : '—' }}</td>
              <td class="small ink2" :title="u.lastUa || ''">{{ uaText(u.lastUa) || '—' }}</td>
              <td class="r" style="white-space: nowrap">
                <button class="btn sm ghost" @click="edit(u)">编辑 / 重置密码</button>
                <button class="btn sm ghost" :disabled="u.id === session.user?.id" @click="toggle(u)">{{ u.enabled ? '停用' : '启用' }}</button>
                <button class="btn sm ghost danger" :disabled="u.id === session.user?.id" @click="remove(u)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!users" class="empty">加载中…</p>
        <p v-else-if="!filteredUsers.length" class="empty">{{ hasFilter ? '没有符合条件的人员' : '暂无人员' }}</p>
      </div>
      <Pager v-if="users" v-model:page="page" v-model:size="size" :total="filteredUsers.length" :sizes="[15, 30, 50, 100]" unit="人" />
    </div>

    <Transition name="fade"><div v-if="form" class="mask" @click="form = null"></div></Transition>
    <Transition name="slide">
      <form v-if="form" class="drawer" autocomplete="off" @submit.prevent="save">
        <div class="drawer-head">
          <h3>{{ form.id ? '编辑账号' : '新增账号' }}</h3>
          <button type="button" class="x" aria-label="关闭" @click="form = null">×</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label for="u-username">账号</label>
            <input id="u-username" v-model="form.username" class="input" :disabled="!!form.id" placeholder="字母、数字，如 insp11" required />
          </div>
          <div class="field"><label for="u-name">姓名</label><input id="u-name" v-model="form.name" class="input" required /></div>
          <div class="field">
            <label>角色</label>
            <div class="seg" style="align-self: flex-start">
              <button type="button" :class="{ on: form.role === 'inspector' }" @click="form.role = 'inspector'">巡检员</button>
              <button type="button" :class="{ on: form.role === 'admin' }" @click="form.role = 'admin'">管理员</button>
            </div>
          </div>
          <div v-if="form.role === 'inspector'" class="field">
            <label>负责的类别</label>
            <CategoryScopePicker v-if="tree.length" v-model="form.categoryIds" :tree="tree" max-height="38vh" />
            <span class="hint">可点大类整类负责（后续新增小类自动归入），也可展开只勾部分小类。不选表示不限；巡检员也可以在手机上自己改。</span>
            <span v-if="!tree.length" class="hint">还没有类别，先在“物料类别”里建，或者导入带类别的物料表。</span>
          </div>
          <div class="field">
            <label for="u-pw">{{ form.id ? '重置密码' : '初始密码' }}</label>
            <input id="u-pw" v-model="form.password" class="input" type="text" autocomplete="new-password" :placeholder="form.id ? '留空表示不修改' : '至少 6 位'" :required="!form.id" minlength="6" />
            <span v-if="form.id" class="hint">重置后该账号需要重新登录。</span>
          </div>
        </div>
        <div class="drawer-foot">
          <button type="button" class="btn" @click="form = null">取消</button>
          <button class="btn primary" :disabled="saving">保存</button>
        </div>
      </form>
    </Transition>
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.filters .input {
  min-width: 220px;
}
</style>
