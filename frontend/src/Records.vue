<script setup>
import { ref, watch, computed } from 'vue'
import { CalendarDays, Inbox, Bell, Clock3 } from 'lucide-vue-next'
import { api, query, patch, dateAt, clock, period, reasons, toast } from './api'
import Pager from './Pager.vue'
const props = defineProps({ notifications: Boolean, state: Object })
const emit = defineEmits(['changed', 'schedule', 'open'])
const tab = ref(0),
  page = ref(1),
  list = ref(null),
  error = ref(''),
  busy = ref(false)
const tabs = props.notifications ? ['全部消息', '仅看未读'] : ['当前申请', '预约历史', '候补历史']
const status = {
  confirmed: '已预约',
  cancelled: '已取消',
  completed: '已完成',
  waiting: '候补中',
  promoted: '已递补',
  expired: '已过期',
  ineligible: '未递补',
}
const types = {
  WAITLIST_PROMOTED: '候补成功',
  WAITLIST_ENDED: '候补结束',
  RESERVATION_CANCELLED: '预约取消',
}
let version = 0
async function refresh() {
  const v = ++version
  error.value = ''
  if (!tab.value && !props.notifications) return
  try {
    const path = props.notifications
      ? '/notifications'
      : tab.value === 1
        ? '/me/reservations'
        : '/me/waitlists'
    const result = await api(
      query(path, {
        page: page.value,
        pageSize: 10,
        ...(props.notifications ? { unreadOnly: !!tab.value } : { scope: 'history' }),
      }),
    )
    if (v === version) {
      list.value = result
      if (!result.items.length && page.value > 1) page.value--
    }
  } catch (e) {
    if (v === version) error.value = e.message
  }
}
defineExpose({ refresh })
watch(tab, () => (page.value = 1), { flush: 'sync' })
watch(
  [tab, page],
  () => {
    list.value = null
    refresh()
  },
  { immediate: true },
)
watch(() => props.state, refresh)
const entries = computed(() =>
  props.notifications || tab.value
    ? list.value?.items
    : props.state && [...props.state.reservations, ...props.state.waitlists],
)
async function read(id) {
  busy.value = true
  try {
    await patch('/notifications/' + id, { read: true })
    emit('changed')
    await refresh()
  } catch (e) {
    toast(e.message, true)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="panel">
    <div class="row filters">
      <button v-for="(t, i) in tabs" :class="{ active: i === tab }" @click="tab = i">{{ t }}</button>
    </div>
    <div class="error" v-if="error">{{ error }} <button class="link" @click="refresh">重试</button></div>
    <div class="empty" v-else-if="!entries?.length">
      <Inbox />{{ entries ? '暂无记录' : '加载中…'
      }}<button v-if="!notifications && entries" class="link" @click="emit('schedule')">去预约</button>
    </div>
    <template v-if="notifications">
      <article v-for="n in entries" :key="n.id" class="item row">
        <span class="square" :class="{ muted: n.readAt }"><Bell /></span>
        <div class="grow">
          <h3>
            {{ types[n.type] }}
            <small>{{ dateAt(Date.parse(n.createdAt)) }} {{ clock(n.createdAt) }}</small>
          </h3>
          <p>{{ n.message }}</p>
        </div>
        <button v-if="!n.readAt" :disabled="busy" @click="read(n.id)">标记已读</button
        ><small v-else>已读</small>
      </article>
    </template>
    <template v-else>
      <article v-for="r in entries" :key="r.id" class="item row">
        <span class="square" :class="{ queue: r.position }"
          ><Clock3 v-if="r.position" /><CalendarDays v-else
        /></span>
        <div class="grow">
          <h3>
            {{ r.roomName }}
            <small>{{ status[r.status] }} {{ r.position ? '· 第 ' + r.position + ' 位' : '' }}</small>
          </h3>
          <div>{{ r.date }}　{{ period(r) }} · {{ r.attendees }} 人</div>
          <p>
            {{ r.purpose }}
            <span v-if="r.reason || r.cancellationReason">
              · {{ reasons[r.reason || r.cancellationReason] }}</span
            >
          </p>
        </div>
        <div class="row">
          <button v-if="r.canEdit" @click="emit('open', { ...r, action: 'edit' })">修改</button>
          <button v-if="r.canCancel" @click="emit('open', { ...r, action: 'cancel' })">取消预约</button>
          <button v-if="r.canLeave" @click="emit('open', { ...r, action: 'leave' })">退出候补</button>
        </div>
      </article>
    </template>
    <Pager :list="list" @page="page = $event" />
  </section>
</template>
