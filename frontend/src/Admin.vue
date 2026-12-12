<script setup>
import { ref, watch } from 'vue'
import { Plus, Building2 } from 'lucide-vue-next'
import { api, patch, post, remove, query, toast } from './api'
import Modal from './Modal.vue'
import Pager from './Pager.vue'
import Availability from './Availability.vue'
defineProps({ today: String })
const emit = defineEmits(['changed'])
const list = ref(),
  page = ref(1),
  current = ref(),
  mode = ref(''),
  error = ref(''),
  failure = ref(''),
  busy = ref(false)
let version = 0
async function refresh() {
  const v = ++version
  failure.value = ''
  try {
    const result = await api(query('/admin/rooms', { page: page.value, pageSize: 10 }))
    if (v !== version) return
    list.value = result
    if (page.value > 1 && !result.items.length) page.value--
  } catch (e) {
    if (v === version) failure.value = e.message
  }
}
defineExpose({ refresh })
watch(page, refresh, { immediate: true })
function open(action, room = { name: '', location: '', capacity: 6, description: '' }) {
  current.value = { ...room }
  mode.value = action
  error.value = ''
}
function changed() {
  mode.value = ''
  refresh()
  emit('changed')
}
async function save() {
  if (busy.value) return
  busy.value = true
  const { id, ...data } = current.value
  try {
    if (mode.value === '删除房间') await remove('/admin/rooms/' + id)
    else if (id) await patch('/admin/rooms/' + id, data)
    else await post('/admin/rooms', data)
    toast(id ? '房间信息已更新' : '房间已创建，请设置开放时间')
    changed()
  } catch (e) {
    error.value = e.message
    refresh()
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="panel">
    <div class="row spread filters">
      <h3>
        全部房间 <small>{{ list?.total }}</small>
      </h3>
      <button class="primary" @click="open('新建房间')"><Plus />新建房间</button>
    </div>
    <div class="error" v-if="failure">{{ failure }}</div>
    <div class="empty" v-if="list && !list.items.length">暂无房间</div>
    <article class="item row" v-for="r in list?.items" :key="r.id">
      <span class="square"><Building2 /></span>
      <div class="grow">
        <h3>{{ r.name }}</h3>
        {{ r.location }} · {{ r.capacity }} 人
        <p>{{ r.description }}</p>
      </div>
      <div class="row">
        <button @click="open('编辑房间', r)">编辑</button
        ><button @click="open('开放设置', r)">开放设置</button
        ><button class="link red" @click="open('删除房间', r)">删除</button>
      </div>
    </article>
    <Pager :list="list" @page="page = $event" />
  </section>
  <Availability
    v-if="mode === '开放设置'"
    :room="current"
    :today="today"
    @close="mode = ''"
    @changed="changed"
  />
  <Modal v-else-if="mode" :title="mode" :busy="busy" @close="mode = ''">
    <form @submit.prevent="save" class="stack">
      <p v-if="mode === '删除房间'">
        确定删除「{{ current.name }}」吗？仅允许删除没有申请和封闭历史的房间。
      </p>
      <template v-else>
        <label>房间名称<input required maxlength="80" v-model.trim="current.name" /></label>
        <label>所在位置<input required maxlength="120" v-model.trim="current.location" /></label>
        <label
          >容纳人数<input type="number" required min="1" max="100" v-model.number="current.capacity"
        /></label>
        <label
          >设施与说明<textarea rows="3" maxlength="1000" v-model.trim="current.description"></textarea>
        </label>
      </template>
      <div class="error" v-if="error" role="alert">{{ error }}</div>
      <div class="actions">
        <button type="button" :disabled="busy" @click="mode = ''">返回</button
        ><button
          :disabled="busy || !current.name || !current.location"
          :class="mode === '删除房间' ? 'danger' : 'primary'"
        >
          {{ mode === '删除房间' ? '确认删除' : '保存' }}
        </button>
      </div>
    </form>
  </Modal>
</template>
