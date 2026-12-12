<script setup>
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
defineProps({ list: Object })
defineEmits(['page'])
</script>
<template>
  <div class="row pager" v-if="list && list.total > list.pageSize">
    <button
      class="icon"
      aria-label="上一页"
      :disabled="list.page <= 1"
      @click="$emit('page', list.page - 1)"
    >
      <ChevronLeft />
    </button>
    {{ list.page }} / {{ Math.ceil(list.total / list.pageSize) }}
    <button
      class="icon"
      aria-label="下一页"
      :disabled="list.page * list.pageSize >= list.total"
      @click="$emit('page', list.page + 1)"
    >
      <ChevronRight />
    </button>
  </div>
</template>
