<template>
  <!-- Same live controls in both layouts; don't remount fields or duplicate actions. -->
  <Teleport defer :to="priority ? '#canvas-access-priority' : '#canvas-access-node'" :disabled="!move">
    <slot />
  </Teleport>
</template>

<script setup>
defineProps({ move: Boolean, priority: Boolean })
</script>
