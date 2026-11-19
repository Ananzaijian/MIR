<script setup>
// 放物料到某个货架层：输入编码或名称选已有物料（资料自动带出、不能改，只改库位）；搜不到再新建。
// 看板货架抽屉和后台“按库位放物料”共用。需要管理员登录。
import { ref, watch, computed } from 'vue';
import { api, locText } from '@/api';
import { useLatest } from '@/latest';
import CategorySelect from './CategorySelect.vue';

const props = defineProps({
  levels: { type: Array, required: true }, // 可选的货架层 [{ code, label }]
  initial: { type: String, default: '' }, // 默认选中的货架层
});
const emit = defineEmits(['done', 'cancel']);

const target = ref(props.initial || props.levels[0]?.code || '');
const q = ref('');
const results = ref(null);
const picked = ref(null);
const creating = ref(null); // 新建物料的表单
const cats = ref([]);
const busy = ref(false);
const error = ref('');

const latest = useLatest(250);
watch(q, (v) => {
  picked.value = null;
  if (!v.trim()) {
    latest.cancel();
    results.value = null;
    return;
  }
  latest.later(() =>
    latest.now(async (current) => {
      try {
        const r = await api.get('/api/admin/materials', { q: v.trim(), size: 8 });
        if (current()) results.value = r;
      } catch (e) {
        if (current()) error.value = e.message;
      }
    }),
  );
});

const moving = computed(() => picked.value?.location && picked.value.location !== target.value);
const already = computed(() => picked.value?.location === target.value);

async function startCreate() {
  error.value = '';
  creating.value = { code: /^[\w.-]+$/.test(q.value.trim()) ? q.value.trim() : '', name: /^[\w.-]+$/.test(q.value.trim()) ? '' : q.value.trim(), spec: '', unit: '', categoryId: '', remark: '' };
  if (!cats.value.length) cats.value = await api.get('/api/admin/categories').catch(() => []);
}

async function save() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (creating.value) {
      await api.post('/api/admin/materials', { ...creating.value, location: target.value });
      emit('done', `已新建 ${creating.value.name}，放在 ${target.value}`);
    } else {
      await api.post('/api/admin/materials/locate', { ids: [picked.value.id], location: target.value });
      emit('done', `${picked.value.name} 已放到 ${target.value}`);
    }
  } catch (e) {
    error.value = e.status === 401 || e.status === 403 ? '登录已失效，请重新登录管理员账号' : e.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="place" @submit.prevent="save">
    <div class="field">
      <label for="pm-lv">放到</label>
      <select v-if="levels.length > 1" id="pm-lv" v-model="target" class="select">
        <option v-for="l in levels" :key="l.code" :value="l.code">{{ l.label || l.code }}</option>
      </select>
      <b v-else class="num">{{ target }}</b>
    </div>

    <template v-if="!creating">
      <div class="field">
        <label for="pm-q">物料</label>
        <input id="pm-q" v-model="q" class="input" placeholder="输入编码或名称找已有物料" autocomplete="off" />
      </div>
      <div v-if="results && !picked" class="list">
        <button v-for="m in results.rows" :key="m.id" type="button" class="it" @click="picked = m">
          <div class="grow">
            <b>{{ m.name }}</b> <span class="muted small num">{{ m.code }}</span>
            <p class="small ink2 ellipsis">{{ [m.spec, m.category].filter(Boolean).join(' · ') }}</p>
          </div>
          <span class="tag num" :class="m.location ? 'warm' : 'amber'">{{ locText(m.location, m.locationName) || '未分配' }}</span>
        </button>
        <p v-if="!results.rows.length" class="muted small">没找到“{{ q }}”。</p>
        <p v-else-if="results.total > results.rows.length" class="muted small">还有 {{ results.total - results.rows.length }} 种，再多输几个字缩小范围。</p>
        <button type="button" class="btn sm" @click="startCreate">＋ 系统里没有，新建物料</button>
      </div>
      <div v-if="picked" class="card-ish">
        <div class="row">
          <b class="grow">{{ picked.name }}</b>
          <button type="button" class="btn sm ghost" @click="picked = null">换一个</button>
        </div>
        <dl>
          <dt>编码</dt><dd class="num">{{ picked.code }}</dd>
          <dt>规格</dt><dd>{{ picked.spec || '—' }}</dd>
          <dt>单位</dt><dd>{{ picked.unit || '—' }}</dd>
          <dt>类别</dt><dd>{{ picked.category || '—' }}</dd>
          <dt>现在库位</dt><dd class="num">{{ locText(picked.location, picked.locationName) || '未分配' }}</dd>
        </dl>
        <p v-if="moving" class="warn small">当前在 {{ picked.location }}，保存后移到 {{ target }}。</p>
        <p v-else-if="already" class="muted small">已经在这一层了。</p>
        <p class="muted small">资料在这里不能改，要改请到后台“物料”页。</p>
      </div>
    </template>

    <template v-else>
      <p class="muted small" style="margin-bottom: 8px">新建物料，放在 {{ target }}</p>
      <div class="grid2">
        <div class="field"><label for="pm-code">编码</label><input id="pm-code" v-model="creating.code" class="input" required /></div>
        <div class="field"><label for="pm-name">名称</label><input id="pm-name" v-model="creating.name" class="input" required /></div>
        <div class="field"><label for="pm-spec">规格型号</label><input id="pm-spec" v-model="creating.spec" class="input" /></div>
        <div class="field"><label for="pm-unit">单位</label><input id="pm-unit" v-model="creating.unit" class="input" placeholder="个 / 盒 / 卷…" /></div>
        <div class="field" style="grid-column: 1 / -1"><label for="pm-cat">类别</label><CategorySelect id="pm-cat" v-model="creating.categoryId" :tree="cats" /></div>
      </div>
      <button type="button" class="btn sm ghost" @click="creating = null">‹ 回去找已有物料</button>
    </template>

    <p v-if="error" class="small" style="color: var(--red); margin: 8px 0" role="alert">{{ error }}</p>
    <div class="row foot">
      <button type="button" class="btn sm" @click="emit('cancel')">取消</button>
      <button class="btn sm primary" :disabled="busy || (!creating && (!picked || already))">{{ busy ? '保存中…' : moving ? '移到这里' : '保存' }}</button>
    </div>
  </form>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.it {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 0;
  background: var(--fill);
  border-radius: 10px;
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.it:hover {
  background: var(--fill2);
}
.it .grow {
  min-width: 0;
}
.card-ish {
  background: var(--fill);
  border-radius: 12px;
  padding: 12px;
  margin-bottom: 8px;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  margin: 8px 0;
  font-size: 13.5px;
}
dt {
  color: var(--ink3);
}
dd {
  margin: 0;
}
.warn {
  color: #a86c00;
  font-weight: 600;
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 10px;
}
.foot {
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
</style>
