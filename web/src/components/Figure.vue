<script setup>
// 扁平小人插画：黑色剪影 + 一抹红 / 蓝点缀
defineProps({ kind: { type: String, default: 'clipboard' }, size: { type: Number, default: 120 } });
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 120 120" fill="none" aria-hidden="true">
    <ellipse cx="60" cy="108" rx="34" ry="4" fill="#ebebea" />
    <template v-if="kind === 'clipboard'">
      <!-- 拿着记录板的巡检员 -->
      <rect x="14" y="58" width="26" height="46" rx="3" fill="#e2e2df" />
      <rect x="14" y="72" width="26" height="3" fill="#cfcfcb" />
      <rect x="14" y="88" width="26" height="3" fill="#cfcfcb" />
      <rect x="18" y="62" width="8" height="8" rx="1.5" fill="#2f7ff0" />
      <rect x="28" y="78" width="8" height="8" rx="1.5" fill="#c9a26b" />
      <circle cx="68" cy="30" r="10" fill="#171717" />
      <path d="M57 27c2-8 20-8 22 0" stroke="#e5483b" stroke-width="5" stroke-linecap="round" />
      <path d="M54 48c0-5 6-8 14-8s14 3 14 8v28H54V48z" fill="#171717" />
      <rect x="58" y="76" width="8" height="30" rx="4" fill="#171717" />
      <rect x="70" y="76" width="8" height="30" rx="4" fill="#171717" />
      <path d="M80 50l14 12-8 6" stroke="#171717" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
      <rect x="78" y="56" width="20" height="26" rx="3" fill="#fff" stroke="#171717" stroke-width="2.5" />
      <path d="M83 64h10M83 70h10M83 76h6" stroke="#9a9a97" stroke-width="2" stroke-linecap="round" />
      <rect x="84" y="53" width="8" height="5" rx="2" fill="#e5483b" />
    </template>
    <template v-else-if="kind === 'box'">
      <!-- 抱着箱子的人 -->
      <circle cx="60" cy="28" r="10" fill="#171717" />
      <path d="M46 46c0-5 6-8 14-8s14 3 14 8v30H46V46z" fill="#171717" />
      <rect x="50" y="76" width="8" height="30" rx="4" fill="#171717" />
      <rect x="62" y="76" width="8" height="30" rx="4" fill="#171717" />
      <rect x="40" y="50" width="40" height="28" rx="3" fill="#d8b98a" />
      <rect x="57" y="50" width="6" height="28" fill="#fff" opacity=".5" />
      <path d="M40 58l-4 6M80 58l4 6" stroke="#171717" stroke-width="6" stroke-linecap="round" />
      <circle cx="88" cy="26" r="5" fill="#2f7ff0" />
    </template>
    <template v-else>
      <!-- 举手的人：完成 / 空状态 -->
      <circle cx="60" cy="32" r="10" fill="#171717" />
      <path d="M46 50c0-5 6-8 14-8s14 3 14 8v28H46V50z" fill="#171717" />
      <rect x="50" y="78" width="8" height="28" rx="4" fill="#171717" />
      <rect x="62" y="78" width="8" height="28" rx="4" fill="#171717" />
      <path d="M72 50l14-20" stroke="#171717" stroke-width="6" stroke-linecap="round" />
      <path d="M48 52l-10 14" stroke="#171717" stroke-width="6" stroke-linecap="round" />
      <circle cx="90" cy="24" r="6" fill="#1d9a57" />
      <path d="M87 24l2.2 2.2L93 22" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </template>
  </svg>
</template>
