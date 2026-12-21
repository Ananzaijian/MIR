<script setup>
// 物料类别：两层（大类 → 小类）。可以新建、改名、合并、删除空类别。
import { ref, computed, onMounted } from 'vue';
import { api } from '@/api';
import { toast, toastErr, confirm } from '@/ui';

const tree = ref(null);
const bigId = ref(null);
const big = computed(() => tree.value?.find((b) => b.id === bigId.value) || null);
const op = ref(null); // { kind: 'new' | 'rename' | 'merge', level: 'big' | 'small', item, name, into }
const busy = ref(false);
const kw = ref('');

const shownBigs = computed(() => {
  const k = kw.value.trim();
  if (!tree.value) return [];
  if (!k) return tree.value;
  return tree.value.filter((b) => b.name.includes(k) || b.children.some((s) => s.name.includes(k)));
});

async function load() {
  try {
    tree.value = await api.get('/api/admin/categories');
    if (!big.value) bigId.value = tree.value[0]?.id ?? null;
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);

function open(kind, level, item = null) {
  op.value = { kind, level, item, name: kind === 'rename' ? item.name : '', into: '' };
}
const mergeTargets = computed(() => {
  if (op.value?.kind !== 'merge') return [];
  const list = op.value.level === 'big' ? tree.value : big.value?.children || [];
  return list.filter((c) => c.id !== op.value.item.id);
});

async function submit() {
  const o = op.value;
  busy.value = true;
  try {
    if (o.kind === 'new') {
      const r = await api.post('/api/admin/categories', { name: o.name, parentId: o.level === 'small' ? bigId.value : null });
      if (o.level === 'big') bigId.value = r.id;
      toast('已新建');
    } else if (o.kind === 'rename') {
      await api.put(`/api/admin/categories/${o.item.id}`, { name: o.name });
      toast('已改名');
    } else {
      const into = mergeTargets.value.find((c) => c.id === Number(o.into));
      if (!into) return;
      const what = o.level === 'big' ? `大类“${o.item.name}”下的 ${o.item.children.length} 个小类、${o.item.count} 种物料` : `小类“${o.item.name}”的 ${o.item.count} 种物料`;
      if (!(await confirm(`合并到“${into.name}”？`, `${what}都会归到“${into.name}”，“${o.item.name}”随后删除。合并后不能自动拆回。`, { okText: '合并' }))) return;
      await api.post(`/api/admin/categories/${o.item.id}/merge`, { into: into.id });
      if (o.level === 'big') bigId.value = into.id;
      toast('已合并');
    }
    op.value = null;
    load();
  } catch (e) {
    toastErr(e);
  } finally {
    busy.value = false;
  }
}

async function remove(level, item) {
  const kindText = level === 'big' ? '大类' : '小类';
  if (!(await confirm(`删除${kindText}“${item.name}”？`, item.users ? `有 ${item.users} 个巡检员负责这个${kindText}，删除后会从他们的负责范围里去掉。` : '', { okText: '删除', danger: true }))) return;
  try {
    await api.del(`/api/admin/categories/${item.id}`);
    if (level === 'big') bigId.value = null;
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
        <h1>物料类别</h1>
        <p class="sub">两层：大类 → 小类，导入导出写成“大类_小类”，如 电料类_断路器 · 物料挂小类，巡检员可负责大类或小类</p>
      </div>
      <div class="actions"><button class="btn primary" @click="open('new', 'big')">＋ 新建大类</button></div>
    </div>

    <p v-if="!tree" class="empty">加载中…</p>
    <div v-else-if="!tree.length" class="card pad empty">还没有类别。可以在这里新建，也可以导入带“物料类别”列的物料表，导入时会自动建。</div>
    <div v-else class="cols">
      <div class="card list">
        <div class="filters"><input v-model="kw" class="input grow" placeholder="找类别" /></div>
        <button v-for="b in shownBigs" :key="b.id" class="it" :class="{ on: b.id === bigId }" @click="bigId = b.id">
          <b class="grow">{{ b.name }}</b>
          <span class="muted small num">{{ b.children.length }} 小类 · {{ b.count }} 种</span>
        </button>
      </div>

      <div v-if="big" class="card pad">
        <div class="row head">
          <h2 class="grow">{{ big.name }}</h2>
          <button class="btn sm ghost" @click="open('rename', 'big', big)">改名</button>
          <button class="btn sm ghost" @click="open('merge', 'big', big)">合并到…</button>
          <button class="btn sm ghost danger" @click="remove('big', big)">删除</button>
        </div>
        <p class="muted small" style="margin-bottom: 12px">{{ big.count }} 种物料 · {{ big.users ? `${big.users} 个巡检员整类负责` : '没有巡检员整类负责' }}</p>
        <table class="table">
          <thead>
            <tr><th>小类</th><th class="r">直属负责人</th><th class="r">物料</th><th class="r">操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="s in big.children" :key="s.id">
              <td><b>{{ s.name }}</b> <span class="muted small">{{ big.name }}_{{ s.name }}</span></td>
              <td class="r num muted">{{ s.users ? `${s.users} 人` : '—' }}</td>
              <td class="r num">{{ s.count }}</td>
              <td class="r" style="white-space: nowrap">
                <button class="btn sm ghost" @click="open('rename', 'small', s)">改名</button>
                <button class="btn sm ghost" @click="open('merge', 'small', s)">合并到…</button>
                <button class="btn sm ghost danger" :disabled="s.count > 0" :title="s.count ? '还有物料，不能删除' : ''" @click="remove('small', s)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!big.children.length" class="empty">这个大类下还没有小类</p>
        <button class="btn sm" style="margin-top: 12px" @click="open('new', 'small')">＋ 新建小类</button>
      </div>
    </div>

    <Transition name="fade"><div v-if="op" class="mask" @click="op = null"></div></Transition>
    <Transition name="slide">
      <form v-if="op" class="drawer" @submit.prevent="submit">
        <div class="drawer-head">
          <h3>
            {{ op.kind === 'new' ? (op.level === 'big' ? '新建大类' : `在“${big?.name}”下新建小类`) : op.kind === 'rename' ? `改名：${op.item.name}` : `把“${op.item.name}”合并到` }}
          </h3>
          <button type="button" class="x" aria-label="关闭" @click="op = null">×</button>
        </div>
        <div class="drawer-body">
          <div v-if="op.kind !== 'merge'" class="field">
            <label for="c-name">名称</label>
            <input id="c-name" v-model="op.name" class="input" required maxlength="40" />
            <span class="hint">不能有下划线“_”。</span>
          </div>
          <div v-else class="field">
            <label for="c-into">合并到</label>
            <select id="c-into" v-model="op.into" class="select" required>
              <option value="" disabled>选择{{ op.level === 'big' ? '大类' : '小类' }}</option>
              <option v-for="c in mergeTargets" :key="c.id" :value="c.id">{{ c.name }}（{{ c.count }} 种）</option>
            </select>
            <span class="hint">{{ op.level === 'big' ? '小类一起移过去，同名的小类会合并；负责原大类/小类的巡检员一并迁过去。' : '只能合并到同一个大类下的小类；负责原小类的巡检员也会一并迁过去。' }}</span>
          </div>
        </div>
        <div class="drawer-foot">
          <button type="button" class="btn" @click="op = null">取消</button>
          <button class="btn primary" :disabled="busy">{{ op.kind === 'merge' ? '合并' : '保存' }}</button>
        </div>
      </form>
    </Transition>
  </div>
</template>

<style scoped>
.cols {
  display: grid;
  grid-template-columns: minmax(240px, 320px) 1fr;
  gap: 16px;
  align-items: start;
}
.list {
  max-height: calc(100vh - 170px);
  overflow: auto;
  padding-bottom: 8px;
}
.it {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  text-align: left;
  padding: 10px 16px;
  cursor: pointer;
}
.it:hover {
  background: var(--fill);
}
.it.on {
  background: var(--fill2);
}
.head {
  gap: 4px;
  margin-bottom: 4px;
}
h2 {
  font-size: 18px;
}
@media (max-width: 760px) {
  .cols {
    grid-template-columns: 1fr;
  }
  .list {
    max-height: 260px;
  }
}
</style>
