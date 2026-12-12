<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { X } from 'lucide-vue-next'
defineProps({ title: String, busy: Boolean })
defineEmits(['close'])
const dialog = ref()
onMounted(() => dialog.value.showModal())
onBeforeUnmount(() => dialog.value.close())
</script>
<template>
  <dialog ref="dialog" aria-labelledby="modal-title" @cancel.prevent="!busy && $emit('close')">
    <div class="row spread">
      <h2 id="modal-title">{{ title }}</h2>
      <button class="icon" aria-label="关闭" :disabled="busy" @click="$emit('close')"><X /></button>
    </div>
    <slot />
  </dialog>
</template>
