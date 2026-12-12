import { onUnmounted, watch, shallowRef, ref } from 'vue'
import { api, config } from './api'

// 每个快照只保留一个请求，切页、切日期或写入后废弃先前的响应。
export function usePoll(source) {
  const data = shallowRef(null),
    error = ref(''),
    loading = ref(false)
  let timer,
    controller,
    stopped = false
  function cancel() {
    clearTimeout(timer)
    controller?.abort()
  }
  async function refresh() {
    cancel()
    if (stopped || !source() || document.hidden) return
    const { signal } = (controller = new AbortController())
    loading.value = true
    try {
      const value = await api(source(), { signal, snapshot: true })
      if (!signal.aborted) {
        data.value = value
        error.value = ''
      }
    } catch (e) {
      if (!signal.aborted && e.name !== 'AbortError') error.value = e.message
    } finally {
      if (!signal.aborted) {
        loading.value = false
        const seconds = Number(import.meta.env.VITE_POLL_SECONDS)
        timer = setTimeout(
          refresh,
          1000 * ([1, 3, 5].includes(seconds) ? seconds : config.value.pollIntervalSeconds),
        )
      }
    }
  }
  watch(
    source,
    () => {
      data.value = null
      error.value = ''
      refresh()
    },
    { immediate: true },
  )
  document.addEventListener('visibilitychange', refresh)
  onUnmounted(() => {
    stopped = true
    cancel()
    document.removeEventListener('visibilitychange', refresh)
  })
  return { data, error, refresh, loading }
}
