<script setup>
import { ref, onMounted } from 'vue';
import { api, session, fmtAgo } from '@/api';
import { toast, toastErr, confirm } from '@/ui';

const users = ref(null);
const form = ref(null);
const saving = ref(false);
const bigs = ref([]); // 大类，巡检员负责哪些
const bigName = (id) => bigs.value.find((b) => b.id === id)?.name || '';

async function load() {
  try {
    [users.value, bigs.value] = await Promise.all([api.get('/api/admin/users'), api.get('/api/admin/categories')]);
  } catch (e) {
    toastErr(e);
  }
}
function toggleBig(id) {
  const list = form.value.bigIds;
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else list.push(id);
}
onMounted(load);

function edit(u) {
  form.value = u ? { ...u, enabled: !!u.enabled, password: '', bigIds: [...u.bigIds] } : { id: 0, username: '', name: '', role: 'inspector', enabled: true, password: '', bigIds: [] };
}
async function save() {
  saving.value = true;
  try {
    const b = form.value;
    if (b.id) await api.put(`/api/admin/users/${b.id}`, { name: b.name, role: b.role, enabled: b.enabled, password: b.password || undefined, bigIds: b.bigIds });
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

    <div class="card table-wrap">
      <table class="table">
        <thead>
          <tr><th>姓名</th><th>账号</th><th>角色</th><th>负责的大类</th><th>状态</th><th>最近巡检</th><th class="r">操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="u in users || []" :key="u.id">
            <td><b>{{ u.name }}</b> <span v-if="u.id === session.user?.id" class="muted small">（我）</span></td>
            <td class="num">{{ u.username }}</td>
            <td><span class="tag" :class="u.role === 'admin' ? 'red' : 'blue'">{{ u.role === 'admin' ? '管理员' : '巡检员' }}</span></td>
            <td class="small ink2">{{ u.role === 'admin' ? '—' : u.bigIds.map(bigName).filter(Boolean).join('、') || '未设置（不限）' }}</td>
            <td><span class="tag" :class="u.enabled ? 'green' : ''">{{ u.enabled ? '启用' : '已停用' }}</span></td>
            <td class="num muted">{{ u.lastAt ? fmtAgo(u.lastAt) : '—' }}</td>
            <td class="r" style="white-space: nowrap">
              <button class="btn sm ghost" @click="edit(u)">编辑 / 重置密码</button>
              <button class="btn sm ghost" :disabled="u.id === session.user?.id" @click="toggle(u)">{{ u.enabled ? '停用' : '启用' }}</button>
              <button class="btn sm ghost danger" :disabled="u.id === session.user?.id" @click="remove(u)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!users" class="empty">加载中…</p>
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
            <label>负责的大类</label>
            <div class="chips">
              <button v-for="b in bigs" :key="b.id" type="button" class="chip" :class="{ on: form.bigIds.includes(b.id) }" @click="toggleBig(b.id)">{{ b.name }}</button>
            </div>
            <span class="hint">巡检员选物料时默认只显示这些大类，可以切换到“全部”。不选表示不限。巡检员也可以在手机上自己改。</span>
            <span v-if="!bigs.length" class="hint">还没有类别，先在“物料类别”里建，或者导入带类别的物料表。</span>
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
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  border: 0;
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 13px;
  background: var(--fill2);
  color: var(--ink2);
  cursor: pointer;
}
.chip.on {
  background: var(--ink);
  color: #fff;
}
</style>
