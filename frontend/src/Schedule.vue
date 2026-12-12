<script setup>
import { ref, computed, watch } from 'vue'
import { Users, MapPin, CalendarDays, ChevronRight, CircleCheck, Clock3, Info } from 'lucide-vue-next'
import { dateAt, weekday, config, query, reasons } from './api'
import { usePoll } from './usePoll'
import Pager from './Pager.vue'
import Modal from './Modal.vue'
const props = defineProps({ today: String, state: Object })
const date = defineModel('date')
const emit = defineEmits(['open', 'records'])
const capacity = ref(''),
  page = ref(1),
  info = ref(null)
const dates = computed(() =>
  Array.from({ length: config.value.bookingWindowDays }, (_, i) =>
    dateAt(Date.parse(props.today + 'T00:00:00+08:00') + i * 86400000),
  ),
)
watch([date, capacity], () => (page.value = 1), { flush: 'sync' })
const {
  data: list,
  error,
  refresh,
} = usePoll(() =>
  query('/schedule', {
    date: date.value,
    page: page.value,
    pageSize: 10,
    ...(capacity.value ? { minCapacity: capacity.value } : {}),
  }),
)
watch(list, (l) => {
  if (l && page.value > 1 && !l.items.length) page.value = 1
})
defineExpose({ refresh })
function kind(c) {
  if (c.myReservationId) return 'mine'
  if (c.myWaitlistId) return 'waiting'
  if (c.canReserve) return 'free'
  if (c.canJoinWaitlist) return 'queue'
  return 'blocked'
}
function label(c) {
  return {
    mine: '我的预约',
    waiting: '候补中',
    free: '可预约',
    queue: '可候补',
    blocked:
      c.state === 'elapsed'
        ? '已开始'
        : c.state === 'closed'
          ? '未开放'
          : c.state === 'occupied'
            ? '已占用'
            : '不可约',
  }[kind(c)]
}
function why(c) {
  return (
    c.closedReason || reasons[c.state === 'occupied' ? c.waitlistBlockCode : c.reserveBlockCode] || ''
  )
}
function select(room, c) {
  if (c.myReservationId || c.myWaitlistId) emit('records')
  else if (c.canReserve || c.canJoinWaitlist)
    emit('open', {
      ...c,
      roomId: room.id,
      roomName: room.name,
      room,
      date: date.value,
      action: c.canReserve ? 'reserve' : 'join',
    })
  else info.value = { ...room, description: why(c) || label(c) }
}
</script>
<template>
  <section class="panel calendar">
    <div class="row spread">
      <h3><CalendarDays />{{ date.slice(0, 4) }} 年 {{ Number(date.slice(5, 7)) }} 月</h3>
      <div class="row">
        <Users /><select aria-label="房间容量" v-model="capacity">
          <option value="">全部容量</option>
          <option v-for="n in [2, 4, 6, 8, 10, 12, 16, 20, 30, 50]" :value="n">至少 {{ n }} 人</option>
        </select>
      </div>
    </div>
    <div class="dates">
      <button v-for="(d, i) in dates" :key="d" :aria-pressed="d === date" @click="date = d">
        <span>{{ i === 0 ? '今天' : i === 1 ? '明天' : '周' + weekday(d) }}</span
        ><strong>{{ d.slice(5).replace('-', '/') }}</strong>
      </button>
    </div>
  </section>
  <section class="panel timetable">
    <div class="row spread tabletitle">
      <h3>
        研讨室 <small v-if="list">共 {{ list.total }} 间</small>
      </h3>
      <div class="row legend">
        <span
          v-for="(text, type) in {
            free: '可预约',
            queue: '可候补',
            mine: '我的预约',
            blocked: '不可用',
          }"
          ><i :class="type" />{{ text }}</span
        >
      </div>
    </div>
    <div class="error" v-if="error">{{ error }} <button class="link" @click="refresh">重试</button></div>
    <div class="scroll" v-if="list?.items.length">
      <table>
        <thead>
          <tr>
            <th>房间 / 容量</th>
            <th v-for="s in config.slots" :key="s.slotIndex">{{ s.startTime }} – {{ s.endTime }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ room, cells } in list.items" :key="room.id">
            <th scope="row">
              <button class="room" @click="info = room">
                <strong>{{ room.name }} <Info /></strong
                ><small><MapPin />{{ room.location }} · {{ room.capacity }} 人</small>
              </button>
            </th>
            <td v-for="c in cells" :key="c.slotIndex">
              <button
                class="slot"
                :class="kind(c)"
                :title="kind(c) === 'blocked' ? why(c) : label(c)"
                :aria-label="room.name + ' ' + config.slots[c.slotIndex - 1].startTime + ' ' + label(c)"
                @click="select(room, c)"
              >
                <CircleCheck v-if="kind(c) === 'mine'" /><Clock3 v-if="kind(c) === 'waiting'" />{{
                  label(c)
                }}<small v-if="c.canJoinWaitlist && c.waitlistCount">{{ c.waitlistCount }} 人排队</small>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else-if="!error" class="empty">{{ list ? '没有符合条件的研讨室' : '正在加载日程…' }}</div>
    <Pager :list="list" @page="page = $event" />
  </section>
  <div v-if="state" class="row spread summary">
    <span
      >未来预约 <b>{{ state.futureReservationCount }} / {{ config.maxFutureReservations }}</b
      >　有效候补 <b>{{ state.activeWaitlistCount }} / {{ config.maxActiveWaitlists }}</b></span
    ><button class="link" @click="emit('records')">查看我的预约<ChevronRight /></button>
  </div>
  <Modal v-if="info" :title="info.name" @close="info = null"
    ><p>{{ info.location }} · {{ info.capacity }} 人</p>
    <div class="note">{{ info.description || '暂无更多信息' }}</div></Modal
  >
</template>
