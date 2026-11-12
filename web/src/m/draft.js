// 巡检草稿：存在本机，防止误关页面丢数据
import { reactive, watch } from 'vue';
import { session } from '@/api';
import 'vant/lib/index.css';
import './mobile.css';

const key = () => `mir_draft_${session.user?.id || 0}`;

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(key()) || 'null');
    if (d && Array.isArray(d.items)) return d;
  } catch {}
  return null;
}

export const draft = reactive({ data: load() });

watch(
  () => draft.data,
  (d) => {
    if (d) localStorage.setItem(key(), JSON.stringify(d));
    else localStorage.removeItem(key());
  },
  { deep: true },
);

export function reloadDraft() {
  draft.data = load();
}

export function startDraft(replace) {
  draft.data = { startedAt: Date.now(), replaceId: replace?.id || null, items: replace?.items || [] };
}

export function clearDraft() {
  draft.data = null;
}
