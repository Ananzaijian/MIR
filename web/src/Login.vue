<script setup>
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, setSession, isMobileDevice } from './api';
import Figure from './components/Figure.vue';

const router = useRouter();
const route = useRoute();
const username = ref('');
const password = ref('');
const error = ref(route.query.reason === 'mobile_admin' ? '管理员账号不支持在手机端登录，请使用电脑浏览器访问' : '');
const busy = ref(false);

async function submit() {
  if (busy.value) return;
  error.value = '';
  if (!username.value.trim() || !password.value) {
    error.value = '请输入账号和密码';
    return;
  }
  busy.value = true;
  try {
    const r = await api.post('/api/login', { username: username.value.trim(), password: password.value, mobile: isMobileDevice() }, { noRedirect: true });
    setSession(r.token, r.user);
    const home = r.user.role === 'admin' ? '/admin' : '/m';
    const next = String(route.query.next || '');
    const fits = next.startsWith('/') && !next.startsWith('//') && (r.user.role === 'admin' || next.startsWith('/m'));
    router.replace(fits ? next : home);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="login">
    <form class="box" @submit.prevent="submit">
      <Figure kind="clipboard" :size="132" />
      <h1>物料巡检</h1>
      <p class="muted sub">数一数，拍一张，仓库里有什么心里有数</p>
      <div class="field">
        <label for="u">账号</label>
        <input id="u" v-model="username" class="input big" autocomplete="username" autocapitalize="off" placeholder="管理员分配的账号" />
      </div>
      <div class="field">
        <label for="p">密码</label>
        <input id="p" v-model="password" class="input big" type="password" autocomplete="current-password" placeholder="密码" />
      </div>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <button class="btn primary big" type="submit" :disabled="busy">{{ busy ? '登录中…' : '登录' }}</button>
      <p class="muted small foot">忘记密码请联系管理员重置</p>
    </form>
  </main>
</template>

<style scoped>
.login {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 20px;
}
.box {
  width: 100%;
  max-width: 340px;
  display: flex;
  flex-direction: column;
}
.box svg {
  align-self: center;
}
h1 {
  font-size: 24px;
  text-align: center;
  margin-top: 6px;
}
.sub {
  text-align: center;
  font-size: 13px;
  margin: 4px 0 26px;
}
.big {
  height: 46px;
  font-size: 16px;
  border-radius: 12px;
}
.btn.big {
  border-radius: 999px;
  margin-top: 6px;
}
.input.big {
  background: var(--fill2);
}
.err {
  color: var(--red);
  font-size: 13px;
  margin: -4px 0 10px;
}
.foot {
  text-align: center;
  margin-top: 18px;
}
</style>
