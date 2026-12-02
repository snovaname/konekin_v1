<template>
  <span
    class="loading-indicator"
    :style="{ width: `${size}px`, height: `${size}px` }"
    role="status"
    aria-label="Loading email"
  >
    <Icon
      class="loading-ring"
      icon="lucide:loader-circle"
      :width="size"
      :height="size"
      aria-hidden="true"
    />
    <Icon
      class="loading-mail"
      icon="lucide:mail"
      :width="Math.round(size * 0.46)"
      :height="Math.round(size * 0.46)"
      aria-hidden="true"
    />
  </span>
</template>

<script setup>
import {Icon} from '@iconify/vue'

defineProps({
  size: {
    type: Number,
    default: 30,
  },
})
</script>

<style scoped>
.loading-indicator {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-primary);
  line-height: 1;
}

.loading-ring,
.loading-mail {
  position: absolute;
  display: block;
}

.loading-ring {
  color: var(--el-text-color-secondary);
  animation: loading-spin 1.1s linear infinite;
}

.loading-mail {
  color: var(--el-text-color-primary);
}

@keyframes loading-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .loading-ring {
    animation: none;
  }
}
</style>
