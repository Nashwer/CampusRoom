<script setup>
defineProps({ busy: Boolean })
defineEmits(['fill'])
</script>
<template>
  <div class="demo">
    <small>本地演示 · 快速登录</small>
    <div class="row">
      <button
        type="button"
        :disabled="busy"
        v-for="(title, key) in {
          student_a: '同学 A',
          student_b: '同学 B',
          student_c: '同学 C',
          admin: '管理员',
        }"
        :key="key"
        @click="$emit('fill', key, 'DemoOnly-Password-2026')"
      >
        {{ title }}
      </button>
    </div>
  </div>
</template>
