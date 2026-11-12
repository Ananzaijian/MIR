<script setup>
import { ref, onMounted, watch } from 'vue';
import { api, fmtTime } from '@/api';
import { toastErr } from '@/ui';

const page = ref(1);
const data = ref(null);
const open = ref(null);

const ACTION = { submit: '提交', resubmit: '重新提交', withdraw: '撤回', approve: '审核通过', reject: '驳回', create: '新增', update: '修改', delete: '删除', import: '导入', purge: '清理', reset: '重置' };
const ENTITY = { inspection: '巡检', item: '巡检记录', user: '账号', material: '物料', floor: '楼层布局', settings: '配置', photos: '照片', board_token: '看板链接' };

async function load() {
  try {
    data.value = await api.get('/api/admin/audit', { page: page.value });
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);
watch(page, load);

const pretty = (s) => {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
};
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>操作留痕</h1>
        <p class="sub">提交、撤回、重新提交、审核和资料修改都会记在这里</p>
      </div>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th><th>详情</th></tr></thead>
          <tbody>
            <template v-for="r in data?.rows || []" :key="r.id">
              <tr>
                <td class="num" style="white-space: nowrap">{{ fmtTime(r.at) }}</td>
                <td>{{ r.userName || '—' }}</td>
                <td><span class="tag">{{ ACTION[r.action] || r.action }}</span></td>
                <td>{{ ENTITY[r.entity] || r.entity }}<span v-if="r.entityId" class="muted num"> #{{ r.entityId }}</span></td>
                <td>
                  <button v-if="r.detail" class="btn sm ghost" @click="open = open === r.id ? null : r.id">{{ open === r.id ? '收起' : '查看' }}</button>
                </td>
              </tr>
              <tr v-if="open === r.id">
                <td colspan="5"><pre>{{ pretty(r.detail) }}</pre></td>
              </tr>
            </template>
          </tbody>
        </table>
        <p v-if="!data" class="empty">加载中…</p>
        <p v-else-if="!data.rows.length" class="empty">还没有操作记录</p>
      </div>
      <div v-if="data" class="pager">
        <span>共 {{ data.total }} 条</span>
        <button class="btn sm" :disabled="page <= 1" @click="page--">上一页</button>
        <span class="num">{{ page }} / {{ Math.max(1, Math.ceil(data.total / 50)) }}</span>
        <button class="btn sm" :disabled="page * 50 >= data.total" @click="page++">下一页</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--fill);
  font-size: 12px;
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
