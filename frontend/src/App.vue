<script setup>
import { ref, watch } from 'vue'
import { session, config, api, reset, message } from './api'
import Login from './Login.vue'
import Workspace from './Workspace.vue'
const failure = ref('')
async function init() {
  failure.value = ''
  try {
    const [settings, identity] = await Promise.all([api('/config'), api('/auth/session')])
    config.value = { ...settings, receivedAt: performance.now() }
    reset(identity)
  } catch (e) {
    failure.value = e.message
  }
}
watch(
  session,
  (value) => {
    if (!value) init()
  },
  { immediate: true },
)
</script>
<template>
  <div v-if="failure" class="center">
    <p role="alert">{{ failure }}</p>
    <button class="primary" @click="init">重新连接</button>
  </div>
  <div v-else-if="!session" class="center">正在连接预约服务…</div>
  <Login v-else-if="!session.user" />
  <Workspace v-else :key="session.user.id" />
  <div v-if="message" role="status" class="toast" :class="{ bad: message.error }">
    {{ message.text }}
  </div>
</template>
