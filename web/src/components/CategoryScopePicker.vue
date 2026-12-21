<script setup>
// 两层物料类别多选器（大类可整选，也可展开只选部分小类），管理后台和手机端共用。
import { ref, computed } from 'vue';

const props = defineProps({
  tree: { type: Array, default: () => [] },
  maxHeight: { type: String, default: '42vh' },
});
const picked = defineModel({ type: Array, default: () => [] });

const kw = ref('');
const openIds = ref(new Set());

const pickedSet = computed(() => new Set(picked.value));
const bigIdsAll = computed(() => new Set(props.tree.map((b) => b.id)));
const smallIdsAll = computed(() => new Set(props.tree.flatMap((b) => (b.children || []).map((s) => s.id))));
const counts = computed(() => {
  let big = 0;
  let small = 0;
  for (const id of picked.value) {
    if (bigIdsAll.value.has(id)) big++;
    else if (smallIdsAll.value.has(id)) small++;
  }
  return { big, small };
});

const visibleBigs = computed(() => {
  const k = kw.value.trim().toLowerCase();
  if (!k) return props.tree.map((b) => ({ ...b, shownChildren: b.children || [] }));
  const out = [];
  for (const b of props.tree) {
    const bigHit = b.name.toLowerCase().includes(k);
    const hitChildren = (b.children || []).filter((s) => s.name.toLowerCase().includes(k) || `${b.name}_${s.name}`.toLowerCase().includes(k));
    if (bigHit || hitChildren.length) {
      out.push({ ...b, shownChildren: bigHit ? b.children || [] : hitChildren });
    }
  }
  return out;
});

function isExpanded(b) {
  return !!kw.value.trim() || openIds.value.has(b.id);
}
function toggleExpand(id) {
  const next = new Set(openIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  openIds.value = next;
}
function selectedSmallsOf(b) {
  return (b.children || []).filter((s) => pickedSet.value.has(s.id)).length;
}

function toggleBig(b) {
  const childIds = new Set((b.children || []).map((s) => s.id));
  const rest = picked.value.filter((id) => id !== b.id && !childIds.has(id));
  picked.value = pickedSet.value.has(b.id) ? rest : [...rest, b.id];
}

function toggleSmall(b, s) {
  if (pickedSet.value.has(b.id)) {
    // 原来整选了大类：取消其中一个小类 → 拆成其余小类
    const others = (b.children || []).filter((x) => x.id !== s.id).map((x) => x.id);
    picked.value = [...picked.value.filter((id) => id !== b.id), ...others];
    return;
  }
  if (pickedSet.value.has(s.id)) {
    picked.value = picked.value.filter((id) => id !== s.id);
  } else {
    picked.value = [...picked.value, s.id];
  }
}

function clearAll() {
  picked.value = [];
}
</script>

<template>
  <div class="csp">
    <div class="csp-top">
      <input v-model="kw" type="search" class="csp-q" placeholder="搜索大类或小类" aria-label="搜索大类或小类" />
      <button v-if="picked.length" type="button" class="csp-clear" @click="clearAll">清空</button>
    </div>
    <p v-if="picked.length" class="csp-sum muted small">
      已选：<template v-if="counts.big">{{ counts.big }} 个大类</template><template v-if="counts.big && counts.small">、</template><template v-if="counts.small">{{ counts.small }} 个小类</template>
    </p>
    <div class="csp-list" :style="{ maxHeight }">
      <div v-for="b in visibleBigs" :key="b.id" class="csp-group">
        <div class="csp-row">
          <button
            type="button"
            role="checkbox"
            :aria-checked="pickedSet.has(b.id) ? 'true' : selectedSmallsOf(b) ? 'mixed' : 'false'"
            class="csp-big"
            :class="{ on: pickedSet.has(b.id), part: !pickedSet.has(b.id) && selectedSmallsOf(b) > 0 }"
            @click="toggleBig(b)"
          >
            <span class="csp-box" aria-hidden="true">{{ pickedSet.has(b.id) ? '✓' : selectedSmallsOf(b) ? '−' : '' }}</span>
            <span class="csp-name">{{ b.name }}</span>
            <span v-if="pickedSet.has(b.id)" class="csp-tag">整类</span>
            <span v-else-if="selectedSmallsOf(b)" class="csp-tag">{{ selectedSmallsOf(b) }}/{{ b.children.length }}</span>
          </button>
          <button
            v-if="b.shownChildren.length"
            type="button"
            class="csp-exp"
            :aria-expanded="isExpanded(b)"
            @click="toggleExpand(b.id)"
          >
            {{ isExpanded(b) ? '收起' : `${b.shownChildren.length} 小类` }} {{ isExpanded(b) ? '▴' : '▾' }}
          </button>
        </div>
        <div v-if="b.shownChildren.length && isExpanded(b)" class="csp-children">
          <button
            v-for="s in b.shownChildren"
            :key="s.id"
            type="button"
            role="checkbox"
            :aria-checked="pickedSet.has(b.id) || pickedSet.has(s.id) ? 'true' : 'false'"
            class="csp-chip"
            :class="{ on: pickedSet.has(b.id) || pickedSet.has(s.id) }"
            @click="toggleSmall(b, s)"
          >
            {{ s.name }}
          </button>
        </div>
      </div>
      <p v-if="!visibleBigs.length" class="csp-empty muted small">没有匹配的类别</p>
    </div>
  </div>
</template>

<style scoped>
.csp-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.csp-q {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--line2, #dcdad4);
  border-radius: 10px;
  padding: 7px 10px;
  font-size: 13.5px;
  background: var(--panel, #fff);
  color: var(--ink);
}
.csp-clear {
  border: 0;
  background: none;
  color: var(--ink2);
  font-size: 13px;
  cursor: pointer;
  padding: 4px 6px;
}
.csp-sum {
  margin: 6px 2px 0;
}
.csp-list {
  margin-top: 8px;
  overflow: auto;
  border: 1px solid var(--line, #e8e6e1);
  border-radius: 12px;
  background: var(--panel, #fff);
}
.csp-group + .csp-group {
  border-top: 1px solid var(--line, #e8e6e1);
}
.csp-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
}
.csp-big {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  padding: 5px 6px;
  border-radius: 8px;
  color: var(--ink);
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}
.csp-big:hover {
  background: var(--fill, #f5f4f0);
}
.csp-box {
  width: 17px;
  height: 17px;
  flex: none;
  border-radius: 5px;
  border: 1.5px solid var(--line2, #c9c6be);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}
.csp-big.on .csp-box,
.csp-big.part .csp-box {
  background: var(--ink);
  border-color: var(--ink);
  color: #fff;
}
.csp-name {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.csp-tag {
  font-size: 11.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--fill2, #eceae4);
  color: var(--ink2);
  flex: none;
}
.csp-big.on .csp-tag {
  background: var(--ink);
  color: #fff;
}
.csp-exp {
  border: 0;
  background: var(--fill, #f5f4f0);
  color: var(--ink2);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
}
.csp-children {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 10px 10px 34px;
}
.csp-chip {
  border: 0;
  border-radius: 999px;
  padding: 5px 11px;
  font-size: 13px;
  background: var(--fill2, #eceae4);
  color: var(--ink2);
  cursor: pointer;
}
.csp-chip.on {
  background: var(--ink);
  color: #fff;
}
.csp-empty {
  padding: 18px;
  text-align: center;
}
</style>
