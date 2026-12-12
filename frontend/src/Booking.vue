<script setup>
import { ref, onMounted } from 'vue'
import { api, config, post, patch, remove, period, toast } from './api'
import Modal from './Modal.vue'
const props = defineProps({ item: Object })
const emit = defineEmits(['close', 'changed'])
const { action, id, roomId, date, slotIndex } = props.item
const title = {
  reserve: '预约研讨室',
  join: '加入候补',
  edit: '修改预约',
  cancel: '取消预约',
  leave: '退出候补',
}[action]
const room = ref(props.item.room),
  purpose = ref(props.item.purpose || ''),
  attendees = ref(props.item.attendees || 1),
  agree = ref(false),
  busy = ref(false),
  error = ref('')
const deleting = ['cancel', 'leave'].includes(action)
onMounted(async () => {
  if (!deleting && !room.value) {
    try {
      room.value = await api('/rooms/' + roomId)
    } catch (e) {
      error.value = e.message
    }
  }
})
async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const fields = { purpose: purpose.value, attendees: attendees.value }
  try {
    let result
    if (deleting) result = await remove((action === 'cancel' ? '/reservations/' : '/waitlists/') + id)
    else if (action === 'edit') await patch('/reservations/' + id, fields)
    else
      result = await post(action === 'join' ? '/waitlists' : '/reservations', {
        roomId,
        date,
        slotIndex,
        ...fields,
      })
    let text = {
      reserve: '预约成功',
      join: '已加入候补，当前排在第 ' + result?.position + ' 位',
      edit: '预约已更新',
      cancel: '预约已取消',
      leave: '已退出候补',
    }[action]
    if (result?.cancelledWaitlistIds?.length) text += '，已撤销同时段其他候补'
    if (result?.status === 'promoted') text = '已递补成功，请在我的预约中查看'
    if (result?.status === 'expired') text = '该候补已过期'
    if (result?.status === 'ineligible') text = '该候补已结束'
    toast(text)
    emit('close')
  } catch (e) {
    if (e.status === 404 || e.status === 409 || e.status === 503 || !e.status) {
      emit('close')
      toast(e.message + '，请核对最新状态', true)
    } else error.value = e.message
  } finally {
    busy.value = false
    emit('changed')
  }
}
</script>
<template>
  <Modal :title="title" :busy="busy" @close="emit('close')">
    <form class="stack" @submit.prevent="submit">
      <div class="note">
        <h3>{{ item.roomName }}</h3>
        {{ date }}　{{ period(item) }}
        <p v-if="room">{{ room.location }} · 最多 {{ room.capacity }} 人</p>
        <p v-if="room?.description">{{ room.description }}</p>
      </div>
      <p v-if="deleting">
        {{
          action === 'cancel'
            ? '取消后将释放时段，符合条件的候补用户会按顺序自动递补。'
            : '退出后将失去当前排位。'
        }}确定继续吗？
      </p>
      <template v-else>
        <label
          >使用人数<input
            required
            v-model.number="attendees"
            min="1"
            :max="room?.capacity"
            type="number"
        /></label>
        <label
          >使用用途<textarea
            required
            v-model.trim="purpose"
            rows="3"
            maxlength="200"
            placeholder="例如，项目小组讨论"
          ></textarea>
        </label>
        <label v-if="action === 'join'" class="check"
          ><input type="checkbox" v-model="agree" required />我同意按排队顺序自动预约。递补在开始前
          {{ config.waitlistCutoffMinutes }} 分钟截止。取得预约后，同时段其他候补将撤销。</label
        >
        <p v-else>开始前可修改用途、人数或取消预约。取得预约后将撤销同时段其他候补。</p>
      </template>
      <div v-if="error" class="error" role="alert">{{ error }}</div>
      <div class="actions">
        <button type="button" :disabled="busy" @click="emit('close')">返回</button
        ><button
          :class="deleting ? 'danger' : 'primary'"
          :disabled="busy || (!deleting && (!room || !purpose || (action === 'join' && !agree)))"
        >
          {{
            deleting
              ? '确认' + title
              : action === 'edit'
                ? '保存修改'
                : action === 'join'
                  ? title
                  : '确认预约'
          }}
        </button>
      </div>
    </form>
  </Modal>
</template>
