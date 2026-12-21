<script setup>
// 底部弹层：巡检员修改自己的登录密码
import { ref, watch } from 'vue';
import { Popup, showToast } from 'vant';
import { api, net, session, setSession } from '@/api';

const props = defineProps({ required: { type: Boolean, default: false } });
const emit = defineEmits(['changed', 'logout']);
const show = defineModel('show', { type: Boolean, default: false });
const oldPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const error = ref('');
const busy = ref(false);

function reset() {
  oldPassword.value = '';
  newPassword.value = '';
  confirmPassword.value = '';
  error.value = '';
}

watch(show, () => reset());

async function submit() {
  if (busy.value) return;
  error.value = '';
  if (!net.online) {
    error.value = '现在没网，修改密码需要联网';
    return;
  }
  if (!oldPassword.value) {
    error.value = '请输入原密码';
    return;
  }
  if (newPassword.value.length < 6) {
    error.value = '新密码至少 6 位';
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    error.value = '两次输入的新密码不一致';
    return;
  }
  if (newPassword.value === oldPassword.value) {
    error.value = '新密码不能和原密码相同';
    return;
  }
  if (newPassword.value === '123456') {
    error.value = '新密码不能使用初始密码 123456';
    return;
  }
  busy.value = true;
  try {
    await api.put('/api/my/password', {
      oldPassword: oldPassword.value,
      newPassword: newPassword.value,
    });
    if (session.user?.mustChangePassword) {
      setSession(session.token, { ...session.user, mustChangePassword: false });
    }
    show.value = false;
    reset();
    showToast('密码已修改');
    emit('changed');
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Popup v-model:show="show" position="bottom" round :closeable="!props.required" :close-on-click-overlay="!props.required" :style="{ maxHeight: '85vh' }">
    <form class="m-pad sheet" @submit.prevent="submit">
      <h3>{{ props.required ? '首次登录请修改密码' : '修改密码' }}</h3>
      <p class="muted small">
        {{
          props.required
            ? '当前密码为初始密码 123456，请先设置一个自己的新密码，改完即可开始巡检。'
            : '修改后当前手机保持登录，其他已登录设备需用新密码重新登录。'
        }}
      </p>
      <div class="fields">
        <div class="field">
          <label for="pwd-old">原密码</label>
          <input id="pwd-old" v-model="oldPassword" class="input big" type="password" autocomplete="current-password" :placeholder="props.required ? '请输入初始密码 123456' : '请输入当前密码'" />
        </div>
        <div class="field">
          <label for="pwd-new">新密码</label>
          <input id="pwd-new" v-model="newPassword" class="input big" type="password" autocomplete="new-password" placeholder="至少 6 位，不能是 123456" />
        </div>
        <div class="field">
          <label for="pwd-confirm">确认新密码</label>
          <input id="pwd-confirm" v-model="confirmPassword" class="input big" type="password" autocomplete="new-password" placeholder="再输入一次新密码" />
        </div>
      </div>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <button class="m-btn primary block" type="submit" :disabled="busy">{{ busy ? '保存中…' : '确认修改' }}</button>
      <button v-if="props.required" class="m-btn block switch-btn" type="button" :disabled="busy" @click="emit('logout')">退出登录（切换账号）</button>
    </form>
  </Popup>
</template>

<style scoped>
.sheet {
  padding-top: 20px;
  padding-bottom: calc(16px + env(safe-area-inset-bottom));
}
h3 {
  font-size: 17px;
  margin-bottom: 4px;
}
.fields {
  margin: 14px 0 8px;
}
.input.big {
  height: 44px;
  font-size: 15px;
  border-radius: 12px;
  background: var(--fill2);
}
.err {
  color: var(--red);
  font-size: 13px;
  margin: 0 0 12px;
}
.block {
  width: 100%;
  margin-top: 6px;
}
.switch-btn {
  margin-top: 10px;
}
</style>
