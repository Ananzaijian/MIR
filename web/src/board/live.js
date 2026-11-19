// 订阅看板的 SSE：巡检员在线、下线、到达货架。EventSource 断线会自动重连，重连后服务端先发快照。
import { ref, onMounted, onUnmounted } from 'vue';
import { withQuery } from '@/api';

export function useLive(token) {
  const people = ref([]); // [{ id, name, online, at }]
  const offset = ref(0); // 服务端时间 - 本机时间
  const records = ref(0); // 有人的巡检记录变了（提交、重交、撤回、驳回）就加一，看板据此重取右侧
  let es = null;

  function apply(ev) {
    if (ev.now) offset.value = ev.now - Date.now();
    if (ev.type === 'records') {
      records.value++;
      return;
    }
    if (ev.type === 'snapshot') {
      people.value = ev.people;
      return;
    }
    const p = people.value.find((x) => x.id === ev.id);
    if (!p) return; // 新加的人等下一次快照
    if (ev.type === 'online') p.online = true;
    else if (ev.type === 'offline') {
      p.online = false;
      p.at = null;
    } else if (ev.type === 'at') {
      p.online = true;
      p.at = ev.at;
    }
  }

  onMounted(() => {
    es = new EventSource(withQuery('/api/board/live', { token }));
    es.onmessage = (m) => {
      try {
        apply(JSON.parse(m.data));
      } catch {}
    };
  });
  onUnmounted(() => es?.close());

  return { people, offset, records };
}
