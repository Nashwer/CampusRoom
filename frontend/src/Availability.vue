<script setup>
import { ref, watch } from 'vue'
import { api, post, query, config, period, clock, toast } from './api'
import Modal from './Modal.vue'
import Pager from './Pager.vue'
const props = defineProps({ room: Object, today: String })
const emit = defineEmits(['close', 'changed'])
const base = '/admin/rooms/' + props.room.id
const days = ref([]),
  closures = ref(),
  page = ref(1),
  busy = ref(false),
  error = ref(''),
  weekly = ref(true)
const form = ref({ kind: 'closure_create', date: props.today, slotIndexes: [], reason: '' })
const preview = ref(),
  change = ref()
async function load() {
  busy.value = true
  error.value = ''
  try {
    if (!days.value.length) days.value = (await api(base + '/weekly-openings')).days
    closures.value = await api(query(base + '/closures', { page: page.value, pageSize: 5 }))
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
watch(page, load, { immediate: true })
async function review(input) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  change.value = JSON.parse(JSON.stringify(input))
  try {
    preview.value = await post(base + '/availability-changes/preview', change.value)
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function commit() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await post(base + '/availability-changes', {
      change: change.value,
      previewToken: preview.value.previewToken,
    })
    toast(
      '设置已更新，取消 ' +
        result.cancelledReservationCount +
        ' 份预约，结束 ' +
        result.endedWaitlistCount +
        ' 份候补',
    )
    emit('changed')
  } catch (e) {
    preview.value = null
    error.value =
      e.code === 'PREVIEW_STALE' ? '预览已过期或影响范围有变化，请重新核对并预览。' : e.message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    class="wide"
    :title="room.name + ' · ' + (preview ? '确认变更' : '开放设置')"
    :busy="busy"
    @close="emit('close')"
  >
    <div class="error" v-if="error" role="alert">{{ error }}</div>
    <template v-if="preview">
      <div class="note">
        {{
          change.kind === 'weekly'
            ? '替换整周开放时间'
            : change.kind === 'closure_create'
              ? '临时封闭 ' +
                change.date +
                ' 第 ' +
                change.slotIndexes.join('、') +
                ' 节 · ' +
                change.reason
              : '解除临时封闭'
        }}
        <p>预览有效至 {{ clock(preview.expiresAt) }}，提交后将通知受影响的用户。</p>
      </div>
      <template v-for="(records, index) in [preview.affectedReservations, preview.affectedWaitlists]">
        <h3>{{ index ? '将结束的候补' : '将取消的预约' }} · {{ records.length }}</h3>
        <p v-for="r in records" :key="r.id">
          {{ r.date }} {{ period(r) }}　{{ r.ownerDisplayName }} · {{ r.attendees }} 人 · {{ r.purpose }}
        </p>
      </template>
      <div class="actions">
        <button :disabled="busy" @click="preview = null">返回修改</button
        ><button class="primary" :disabled="busy" @click="commit">确认提交</button>
      </div>
    </template>
    <template v-else>
      <div class="row filters">
        <button :disabled="busy" :class="{ active: weekly }" @click="weekly = true">每周开放</button
        ><button :disabled="busy" :class="{ active: !weekly }" @click="weekly = false">临时封闭</button>
      </div>
      <button v-if="error && (!days.length || !closures)" :disabled="busy" @click="load">
        重新加载
      </button>
      <template v-if="weekly">
        <p>勾选开放的时段，未选时段将不可预约。</p>
        <div class="week">
          <span></span><small v-for="s in config.slots">{{ s.startTime }}</small>
          <template v-for="d in days" :key="d.weekday"
            ><span>周{{ '一二三四五六日'[d.weekday - 1] }}</span>
            <label v-for="s in config.slots"
              ><input
                type="checkbox"
                :aria-label="'周' + d.weekday + ' ' + s.startTime"
                v-model="d.slotIndexes"
                :value="s.slotIndex"
                :disabled="busy"
            /></label>
          </template>
        </div>
        <div class="actions">
          <button
            class="primary"
            :disabled="busy || days.length !== 7"
            @click="review({ kind: 'weekly', days })"
          >
            预览影响
          </button>
        </div>
      </template>
      <template v-else>
        <form class="stack" @submit.prevent="review(form)">
          <label>封闭日期<input type="date" :min="today" required v-model="form.date" /></label>
          <div class="slots">
            <label class="check" v-for="s in config.slots"
              ><input type="checkbox" v-model="form.slotIndexes" :value="s.slotIndex" />{{
                s.startTime
              }}
              – {{ s.endTime }}</label
            >
          </div>
          <label>封闭原因<input v-model.trim="form.reason" maxlength="200" required /></label>
          <button class="primary" :disabled="busy || !form.slotIndexes.length || !form.reason">
            预览影响
          </button>
        </form>
        <h3>封闭记录</h3>
        <div v-for="c in closures?.items" class="item row" :key="c.id">
          <div class="grow">
            {{ c.date }} · 第 {{ c.slotIndexes.join('、') }} 节
            <p>{{ c.reason }}</p>
          </div>
          <button
            v-if="c.status === 'active'"
            :disabled="busy"
            @click="review({ kind: 'closure_delete', closureId: c.id })"
          >
            解除封闭</button
          ><small v-else>已解除</small>
        </div>
        <Pager :list="closures" @page="!busy && (page = $event)" />
      </template>
    </template>
  </Modal>
</template>
