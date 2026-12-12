import { ref, shallowRef } from 'vue'

export const session = shallowRef(null)
export const config = shallowRef(null)
export const demo = import.meta.env.DEV && import.meta.env.MODE === 'demo'
export const message = ref(null)
let toastTimer
export function toast(text, error = false) {
  clearTimeout(toastTimer)
  message.value = { text, error }
  toastTimer = setTimeout(() => (message.value = null), 4200)
}
const cache = new Map()
// 同源标签页共享登录 Cookie，身份变化时通知其他页面重新读取会话。
const channel = new BroadcastChannel('yanjian-session')
channel.onmessage = () => {
  if (session.value) reset()
}
let announceAfterLogout = false
export function changeAccount(next = null) {
  // 退出后先由当前页建立匿名会话，再让其余标签页读取同一会话。
  announceAfterLogout = !next
  reset(next)
  if (next) channel.postMessage('changed')
}
let epoch = 0
export function reset(next = null) {
  epoch++
  cache.clear()
  message.value = null
  session.value = next
  if (next && announceAfterLogout) {
    announceAfterLogout = false
    channel.postMessage('changed')
  }
}
export function query(path, params) {
  return path + '?' + new URLSearchParams(params)
}
export async function api(path, { method = 'GET', body, signal, snapshot = false } = {}) {
  const key = session.value?.user?.id + '|' + path
  const prev = snapshot ? cache.get(key) : null
  const start = epoch
  const headers = { Accept: 'application/json' }
  if (body) headers['Content-Type'] = 'application/json'
  if (method !== 'GET') headers['X-CSRF-Token'] = session.value?.csrfToken || ''
  if (prev) headers['If-None-Match'] = prev.tag
  let response, data
  try {
    const timeout = AbortSignal.timeout(15000)
    response = await fetch('/api' + path, {
      method,
      headers,
      body: JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status !== 304 && response.status !== 204) data = await response.json()
  } catch (e) {
    if (signal?.aborted || start !== epoch) throw new DOMException('请求已取消', 'AbortError')
    throw new Error(
      method === 'GET' ? '无法获取数据，请检查服务连接后重试' : '未收到有效响应，请先核对操作结果',
    )
  }
  if (start !== epoch || signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (response.status === 304 && prev) return prev.data
  if (!response.ok) {
    if (
      data?.code === 'AUTH_REQUIRED' ||
      data?.code === 'CSRF_INVALID' ||
      (response.status === 401 && path !== '/auth/login')
    ) {
      reset()
      toast('会话已变化，请重新确认登录状态', true)
    }
    throw Object.assign(new Error(data?.message || '操作失败，请稍后重试'), {
      code: data?.code,
      status: response.status,
    })
  }
  if (snapshot) {
    const tag = response.headers.get('etag')
    if (tag) cache.set(key, { tag, data })
    else cache.delete(key)
    if (cache.size > 64) cache.delete(cache.keys().next().value)
  }
  return data
}
export const post = (path, body) => api(path, { method: 'POST', body })
export const patch = (path, body) => api(path, { method: 'PATCH', body })
export const remove = (path) => api(path, { method: 'DELETE' })
export const dateAt = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
export const weekday = (date) => '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]
export const clock = (value) =>
  new Date(value).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
export const period = (item) => clock(item.startsAt) + ' – ' + clock(item.endsAt)
export const reasons = {
  USER_CANCELLED: '主动取消',
  OTHER_ROOM_RESERVED: '已预约同时段其他房间',
  WAITLIST_CLOSED: '候补已截止',
  USER_QUOTA_REACHED: '预约数已达上限',
  USER_TIME_CONFLICT: '同时段已有预约',
  CAPACITY_CHANGED: '容量已变更',
  ROOM_CLOSED: '房间未开放',
  WEEKLY_RULE_CHANGED: '开放时间变更',
  SLOT_STARTED: '时段已开始',
  WAITLIST_QUOTA_REACHED: '候补数已达上限',
  ALREADY_WAITLISTED: '正在候补',
  ALREADY_RESERVED: '已预约',
  SLOT_TAKEN: '已占用',
  SLOT_AVAILABLE: '可以直接预约',
}
