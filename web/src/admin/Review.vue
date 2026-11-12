<script setup>
import { ref, onMounted, inject, watch } from 'vue';
import { api, fmtTime, fmtQty, fmtDelta, fmtCnDate, REVIEW_TEXT, REVIEW_TAG } from '@/api';
import { toast, toastErr, confirm, viewPhoto } from '@/ui';
import Figure from '@/components/Figure.vue';

const refreshSummary = inject('refreshSummary');
const tab = ref('pending');
const data = ref(null);
const detail = ref(null); // 照片对比抽屉
const insp = ref(null); // 照抄明细抽屉

async function load() {
  try {
    data.value = await api.get('/api/admin/review', { tab: tab.value });
  } catch (e) {
    toastErr(e);
  }
}
onMounted(load);
watch(tab, () => {
  data.value = null;
  load();
});

async function act(kind, row, action) {
  let reason;
  if (action === 'reject') {
    reason = await confirm('驳回这条记录？', kind === 'item' ? `${row.userName} · ${row.name}\n巡检员会在自己的记录里看到原因，并重新提交。` : `${row.userName} 的这次巡检（${row.count} 条）会全部驳回，需要重新清点提交。`, {
      input: true,
      placeholder: '驳回原因，比如：照片与历史照片重复，请到现场重拍',
      okText: '驳回',
      danger: true,
    });
    if (!reason) return;
  }
  try {
    await api.post(`/api/admin/review/${kind}/${row.id}`, { action, reason });
    toast(action === 'approve' ? '已通过' : '已驳回');
    detail.value = null;
    insp.value = null;
    await load();
    refreshSummary();
  } catch (e) {
    toastErr(e);
  }
}

async function openInspection(row) {
  try {
    insp.value = { row, detail: await api.get(`/api/inspections/${row.id}`) };
  } catch (e) {
    toastErr(e);
  }
}

function reasonOf(p) {
  const out = [];
  if (p.similar) out.push(`与 ${p.similar.at ? fmtCnDate(p.similar.at) : ''} ${p.similar.userName} 的照片相似（差异 ${p.similar.dist}/64）`);
  if (p.offsite) out.push(p.exifTime ? `拍摄于 ${fmtTime(p.exifTime)}，早于上传时间` : '读不到拍摄时间');
  return out;
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>审核</h1>
        <p class="sub">疑似重复照片 · 非现场照片 · 数量疑似照抄</p>
      </div>
      <div class="actions">
        <div class="seg">
          <button :class="{ on: tab === 'pending' }" @click="tab = 'pending'">待处理</button>
          <button :class="{ on: tab === 'done' }" @click="tab = 'done'">已处理</button>
        </div>
      </div>
    </div>

    <p v-if="!data" class="empty">加载中…</p>
    <div v-else-if="!data.items.length && !data.inspections.length" class="card empty">
      <Figure kind="done" :size="110" />
      <p>{{ tab === 'pending' ? '都处理完了，没有待审核的记录' : '还没有处理过的记录' }}</p>
    </div>
    <template v-else>
      <!-- 数量疑似照抄 -->
      <template v-if="data.inspections.length">
        <h2 class="sec">数量疑似照抄 <span class="muted num">{{ data.inspections.length }}</span></h2>
        <div class="card">
          <table class="table">
            <thead>
              <tr><th>巡检人</th><th>提交时间</th><th>与上次相同</th><th>状态</th><th class="r">操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in data.inspections" :key="r.id">
                <td><b>{{ r.userName }}</b></td>
                <td class="num">{{ fmtTime(r.submittedAt) }}</td>
                <td class="num">{{ r.copySame }} / {{ r.count }} 条</td>
                <td>
                  <span v-if="r.copyReview === 'pending'" class="tag amber">待确认</span>
                  <span v-else-if="r.copyReview === 'approved'" class="tag green">已通过</span>
                  <span v-else class="tag red" :title="r.copyReason">已驳回</span>
                </td>
                <td class="r">
                  <div class="row" style="justify-content: flex-end">
                    <button class="btn sm" @click="openInspection(r)">看明细</button>
                    <template v-if="r.copyReview === 'pending'">
                      <button class="btn sm" @click="act('inspection', r, 'reject')">驳回</button>
                      <button class="btn sm primary" @click="act('inspection', r, 'approve')">通过</button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 照片存疑 -->
      <template v-if="data.items.length">
        <h2 class="sec">照片存疑 <span class="muted num">{{ data.items.length }}</span></h2>
        <div class="cards">
          <article v-for="it in data.items" :key="it.id" class="card item">
            <div class="row" style="align-items: flex-start">
              <div class="grow">
                <p class="name">{{ it.name }}</p>
                <p class="muted small">{{ it.location }} · {{ it.spec }}</p>
              </div>
              <span v-if="it.reviewStatus !== 'suspect'" class="tag" :class="REVIEW_TAG[it.reviewStatus]">{{ REVIEW_TEXT[it.reviewStatus] }}</span>
            </div>
            <p class="small ink2" style="margin: 6px 0 10px">
              {{ it.userName }} · {{ fmtTime(it.submittedAt) }} · 数量 <b class="num">{{ fmtQty(it.qty) }}</b> {{ it.unit }}
              <span v-if="it.prevQty != null" class="muted">（上次 {{ fmtQty(it.prevQty) }}）</span>
            </p>
            <div class="pairs">
              <button v-for="p in it.photos" :key="p.id" class="pair" @click="detail = it">
                <img v-if="p.thumb" :src="p.thumb" alt="本次照片" />
                <span v-else class="gone">已清理</span>
                <template v-if="p.similar">
                  <span class="vs">≈</span>
                  <img v-if="p.similar.thumb" :src="p.similar.thumb" alt="相似的历史照片" />
                  <span v-else class="gone">已清理</span>
                </template>
              </button>
            </div>
            <div class="row wrap" style="gap: 6px; margin-top: 10px">
              <span v-if="it.flagDup" class="tag red">疑似重复</span>
              <span v-if="it.flagOffsite" class="tag amber">非现场照片</span>
            </div>
            <p v-if="it.rejectReason" class="small" style="color: #a62c22; margin-top: 8px">驳回原因：{{ it.rejectReason }}</p>
            <p v-if="it.reviewedAt" class="muted small" style="margin-top: 6px">{{ it.reviewerName }} 于 {{ fmtTime(it.reviewedAt) }} 处理</p>
            <div class="row foot">
              <button class="btn sm ghost" @click="detail = it">对比查看</button>
              <span class="grow"></span>
              <template v-if="it.reviewStatus === 'suspect'">
                <button class="btn sm" @click="act('item', it, 'reject')">驳回</button>
                <button class="btn sm primary" @click="act('item', it, 'approve')">通过</button>
              </template>
            </div>
          </article>
        </div>
      </template>
    </template>

    <!-- 照片并排对比 -->
    <Transition name="fade"><div v-if="detail" class="mask" @click="detail = null"></div></Transition>
    <Transition name="slide">
      <aside v-if="detail" class="drawer wide">
        <div class="drawer-head">
          <h3>{{ detail.name }} <span class="muted small" style="font-weight: 400">{{ detail.location }}</span></h3>
          <button class="x" aria-label="关闭" @click="detail = null">×</button>
        </div>
        <div class="drawer-body">
          <p class="ink2" style="margin-bottom: 14px">
            {{ detail.userName }} 于 {{ fmtTime(detail.submittedAt) }} 提交 · 数量 <b class="num">{{ fmtQty(detail.qty) }}</b> {{ detail.unit }}
            <span v-if="detail.prevQty != null" class="muted">（上次 {{ fmtQty(detail.prevQty) }}，{{ fmtDelta(detail.qty - detail.prevQty) }}）</span>
          </p>
          <div v-for="p in detail.photos" :key="p.id" class="cmp">
            <figure>
              <img v-if="p.url" :src="p.url" alt="本次照片" @click="viewPhoto(p.url)" />
              <div v-else class="gone big">照片已过期清理</div>
              <figcaption><b>本次提交</b> · 上传于 {{ fmtTime(p.uploadedAt) }}</figcaption>
            </figure>
            <figure v-if="p.similar">
              <img v-if="p.similar.url" :src="p.similar.url" alt="相似的历史照片" @click="viewPhoto(p.similar.url)" />
              <div v-else class="gone big">历史照片已过期清理（哈希仍保留）</div>
              <figcaption><b>历史照片</b> · {{ p.similar.userName }} · {{ fmtTime(p.similar.at) }} · {{ p.similar.materialName }}</figcaption>
            </figure>
            <div class="why">
              <span v-for="w in reasonOf(p)" :key="w" class="tag amber">{{ w }}</span>
              <span v-if="!reasonOf(p).length" class="tag green">这张没有问题</span>
            </div>
          </div>
        </div>
        <div v-if="detail.reviewStatus === 'suspect'" class="drawer-foot">
          <button class="btn" @click="act('item', detail, 'reject')">驳回</button>
          <button class="btn primary" @click="act('item', detail, 'approve')">通过</button>
        </div>
      </aside>
    </Transition>

    <!-- 照抄明细 -->
    <Transition name="fade"><div v-if="insp" class="mask" @click="insp = null"></div></Transition>
    <Transition name="slide">
      <aside v-if="insp" class="drawer wide">
        <div class="drawer-head">
          <h3>{{ insp.row.userName }} · {{ fmtTime(insp.row.submittedAt) }}</h3>
          <button class="x" aria-label="关闭" @click="insp = null">×</button>
        </div>
        <div class="drawer-body">
          <p class="ink2" style="margin-bottom: 10px">{{ insp.row.copySame }} / {{ insp.row.count }} 条数量与该物料上次登记的值完全相同。</p>
          <table class="table">
            <thead><tr><th>物料</th><th>库位</th><th class="r">本次</th><th class="r">上次</th><th>上次时间</th><th>照片</th></tr></thead>
            <tbody>
              <tr v-for="it in insp.detail.items" :key="it.id">
                <td>{{ it.name }}<br /><span class="muted small">{{ it.spec }}</span></td>
                <td class="num">{{ it.location }}</td>
                <td class="r num"><b>{{ fmtQty(it.qty) }}</b></td>
                <td class="r num" :style="it.prevQty === it.qty ? 'background: var(--amber-soft)' : ''">{{ fmtQty(it.prevQty) }}</td>
                <td style="white-space: nowrap">
                  <template v-if="it.prevAt"><span class="num">{{ fmtTime(it.prevAt) }}</span><br /><span class="muted small">{{ it.prevUser }}</span></template>
                  <span v-else class="muted">首次登记</span>
                </td>
                <td>
                  <div class="thumbs"><img v-for="p in it.photos.filter((p) => p.thumb)" :key="p.id" class="thumb" :src="p.thumb" alt="" @click="viewPhoto(p.url)" /></div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="insp.row.copyReview === 'pending'" class="drawer-foot">
          <button class="btn" @click="act('inspection', insp.row, 'reject')">驳回整次巡检</button>
          <button class="btn primary" @click="act('inspection', insp.row, 'approve')">通过（数量确实没变）</button>
        </div>
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
.sec {
  font-size: 14px;
  margin: 22px 2px 10px;
}
.sec:first-of-type {
  margin-top: 4px;
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
  gap: 12px;
}
.item {
  padding: 16px 18px 12px;
  display: flex;
  flex-direction: column;
}
.name {
  font-weight: 600;
  font-size: 15px;
}
.pairs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pair {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: zoom-in;
}
.pair img,
.gone {
  width: 132px;
  height: 99px;
  object-fit: cover;
  border-radius: 10px;
  background: var(--fill2);
}
.gone {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink3);
  font-size: 12px;
}
.gone.big {
  width: 100%;
  height: 220px;
}
.vs {
  color: var(--red);
  font-size: 18px;
  font-weight: 700;
}
.foot {
  margin-top: auto;
  padding-top: 12px;
}
.cmp {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  padding-bottom: 18px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--line);
}
.cmp:last-child {
  border-bottom: 0;
}
.cmp figure {
  margin: 0;
}
.cmp img {
  width: 100%;
  border-radius: 12px;
  display: block;
  cursor: zoom-in;
  background: var(--fill2);
}
.cmp figcaption {
  font-size: 12.5px;
  color: var(--ink2);
  margin-top: 6px;
}
.why {
  grid-column: 1 / -1;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
</style>
