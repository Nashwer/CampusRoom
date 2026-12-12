<script setup>
import { ref, defineAsyncComponent } from 'vue'
import { ArrowRight, Eye, EyeOff, UserRound, KeyRound } from 'lucide-vue-next'
import { post, changeAccount, toast } from './api'
const DemoLogin =
  import.meta.env.DEV && import.meta.env.MODE === 'demo'
    ? defineAsyncComponent(() => import('./DemoLogin.vue'))
    : null
const register = ref(false),
  show = ref(false),
  name = ref(''),
  password = ref(''),
  displayName = ref(''),
  busy = ref(false),
  error = ref('')
function toggle() {
  register.value = !register.value
  error.value = password.value = ''
  show.value = false
}
async function submit() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const input = { username: name.value, password: password.value }
    if (register.value) {
      await post('/auth/register', { ...input, displayName: displayName.value })
      toggle()
      toast('注册成功，请登录')
    } else changeAccount(await post('/auth/login', input))
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
function fill(user, pw) {
  name.value = user
  password.value = pw
  submit()
}
</script>
<template>
  <main class="auth">
    <section class="art">
      <div class="brand"><img src="/logo.svg" alt="" />研间 <small>校园研讨室预约</small></div>
      <div class="slogan">
        <span>CAMPUS STUDY ROOMS</span>
        <h1>留一间，<br />给下一场讨论。</h1>
      </div>
    </section>
    <section class="entry">
      <form @submit.prevent="submit" class="stack">
        <h1>{{ register ? '创建账号' : '欢迎回来' }}</h1>
        <p>{{ register ? '注册后即可预约校园研讨室' : '登录后查看研讨室日程与候补进度' }}</p>
        <label
          >用户名
          <div class="field">
            <UserRound /><input
              v-model.trim="name"
              autocomplete="username"
              required
              maxlength="32"
              :pattern="register ? '[a-z][a-z0-9_]{2,31}' : undefined"
              placeholder="请输入用户名"
            />
          </div>
          <small v-if="register">3–32 位，小写字母开头，可含数字和下划线</small></label
        >
        <label v-if="register"
          >显示名称<input required v-model.trim="displayName" maxlength="40" placeholder="怎么称呼你？"
        /></label>
        <label
          >密码
          <div class="field">
            <KeyRound /><input
              v-model="password"
              :type="show ? 'text' : 'password'"
              :autocomplete="register ? 'new-password' : 'current-password'"
              required
              :minlength="register ? 12 : 1"
              maxlength="128"
              :placeholder="register ? '至少 12 位' : '请输入密码'"
            /><button
              type="button"
              class="icon"
              :aria-label="show ? '隐藏密码' : '显示密码'"
              @click="show = !show"
            >
              <component :is="show ? EyeOff : Eye" />
            </button></div
        ></label>
        <div v-if="error" class="error" role="alert">{{ error }}</div>
        <button class="primary login" :disabled="busy || !name || (register && !displayName)">
          {{ register ? '注册' : '登录' }}<ArrowRight />
        </button>
        <div class="row switch">
          {{ register ? '已有账号？' : '还没有账号？'
          }}<button type="button" :disabled="busy" class="link" @click="toggle">
            {{ register ? '返回登录' : '立即注册' }}
          </button>
        </div>
        <DemoLogin v-if="DemoLogin && !register" :busy="busy" @fill="fill" />
      </form>
    </section>
  </main>
</template>
