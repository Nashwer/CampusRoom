<script setup>
import { ref, computed, onUnmounted, watch } from 'vue'
import {
  CalendarDays,
  Bookmark,
  Bell,
  Settings2,
  LogOut,
  RefreshCw,
  BookOpen,
  Check,
} from 'lucide-vue-next'
import { post, changeAccount, session, toast, demo, dateAt, config } from './api'
import { usePoll } from './usePoll'
import Schedule from './Schedule.vue'
import Records from './Records.vue'
import Admin from './Admin.vue'
import Booking from './Booking.vue'
import Modal from './Modal.vue'

const user = session.value.user
const tabs = [
  ['预约日程', CalendarDays],
  ['我的预约', Bookmark],
  ['站内通知', Bell],
]
if (user.role === 'admin') tabs.push(['房间管理', Settings2])
const page = ref(0),
  modal = ref(null),
  busy = ref(false)
const serverDay = () =>
  dateAt(Date.parse(config.value.serverTime) + performance.now() - config.value.receivedAt)
const today = ref(serverDay())
const date = ref(today.value)
function checkDay() {
  const next = serverDay()
  if (today.value !== next) {
    today.value = next
    date.value = next
  }
}
const timer = setInterval(checkDay, 10000)
document.addEventListener('visibilitychange', checkDay)
onUnmounted(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', checkDay)
})
const { data: state, error, refresh, loading } = usePoll(() => '/me/state')
const child = ref()
function sync() {
  refresh()
  child.value?.refresh?.()
}
watch(state, (next, prev) => {
  if (!next || !prev) return
  const promotion = next.notifications.find(
    (n) =>
      !n.readAt && n.type === 'WAITLIST_PROMOTED' && !prev.notifications.some((old) => old.id === n.id),
  )
  if (promotion) toast(promotion.message)
})
async function logout() {
  busy.value = true
  try {
    await post('/auth/logout')
    changeAccount()
  } catch (e) {
    toast(e.message, true)
  } finally {
    busy.value = false
  }
}
const name = computed(() => tabs[page.value][0])
</script>
<template>
  <header>
    <div class="wrap bar">
      <div class="brand"><img alt="" src="/logo.svg" />研间</div>
      <nav>
        <button
          v-for="([label, icon], index) in tabs"
          :key="label"
          :class="{ active: index === page }"
          @click="page = index"
        >
          <component :is="icon" />{{ label
          }}<b v-if="index === 2 && state?.unreadNotificationCount">{{
            state.unreadNotificationCount
          }}</b>
        </button>
      </nav>
      <div class="row account">
        <small v-if="demo">演示</small><span class="avatar">{{ user.displayName.slice(0, 1) }}</span
        ><strong>{{ user.displayName }}</strong
        ><button class="icon" aria-label="退出登录" title="退出登录" @click="modal = 'logout'">
          <LogOut />
        </button>
      </div>
    </div>
  </header>
  <main class="wrap workspace">
    <div class="row spread heading">
      <div>
        <h1>{{ name }}</h1>
        <p>
          {{
            [
              '选择日期与时段，预约整间研讨室',
              '管理预约、查看候补进度与历史记录',
              '查看自动递补与开放时间变更消息',
              '维护研讨室资料与开放时间',
            ][page]
          }}
        </p>
      </div>
      <div class="row tools">
        <button class="link" @click="modal = 'rules'"><BookOpen />预约规则</button>
        <button class="icon" aria-label="刷新" title="刷新" @click="sync">
          <RefreshCw :class="{ spin: loading }" />
        </button>
      </div>
    </div>
    <div class="error" v-if="error" role="alert">个人状态同步失败，{{ error }}</div>
    <Schedule
      v-if="page === 0"
      ref="child"
      :today="today"
      v-model:date="date"
      :state="state"
      @open="modal = $event"
      @records="page = 1"
    />
    <Records
      v-else-if="page < 3"
      ref="child"
      :key="page"
      :notifications="page === 2"
      :state="state"
      @open="modal = $event"
      @changed="refresh"
      @schedule="page = 0"
    />
    <Admin v-else ref="child" :today="today" @changed="refresh" />
  </main>
  <Modal v-if="modal === 'logout'" title="退出登录" :busy="busy" @close="modal = null"
    ><p>确定要退出当前账号吗？</p>
    <div class="actions">
      <button :disabled="busy" @click="modal = null">返回</button
      ><button class="primary" :disabled="busy" @click="logout">确认退出</button>
    </div></Modal
  >
  <Modal v-else-if="modal === 'rules'" title="预约规则" @close="modal = null"
    ><ol>
      <li>
        按北京时间开放今天起
        {{ config.bookingWindowDays }} 天的日程，每个节次仅供一组使用，人数不能超过房间容量。
      </li>
      <li>
        同时段仅可预约一间。每人可保留 {{ config.maxFutureReservations }} 个未来预约和
        {{ config.maxActiveWaitlists }} 个有效候补。
      </li>
      <li>
        开始前可修改或取消预约。开始前 {{ config.waitlistCutoffMinutes }} 分钟停止加入候补和自动递补。
      </li>
      <li>有空位时按顺序为符合条件的同学自动预约。取得预约后，同一时段的其他候补将自动撤销。</li>
    </ol>
    <button class="primary" @click="modal = null"><Check />知道了</button></Modal
  >
  <Booking v-else-if="modal" :item="modal" @close="modal = null" @changed="sync" />
</template>
