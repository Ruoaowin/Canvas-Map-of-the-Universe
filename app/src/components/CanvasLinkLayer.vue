<template>
  <svg class="canvas-links-layer" :class="{ 'is-dense': edges.length > 32 }" aria-hidden="true">
    <g v-for="edge in edges" :key="edge.id" v-memo="[edge, selectedId === edge.id]" :data-link-id="edge.id">
      <path
        class="canvas-link-hit"
        :d="edge.d"
        @pointerdown.stop="emit('link-pointer-down', $event, edge.id)"
      />
      <path
        class="canvas-link-shadow"
        :class="{ selected: selectedId === edge.id }"
        :d="edge.d"
      />
      <path
        class="canvas-link-path" :data-role="edge.role"
        :class="{ selected: selectedId === edge.id }"
        :d="edge.d"
      />
      <g
        class="canvas-link-flow"
        :class="{ selected: selectedId === edge.id }"
      >
        <path class="canvas-link-comet" :d="edge.d" />
      </g>
      <g
        class="canvas-link-role"
        :class="{ selected: selectedId === edge.id }"
        :transform="'translate(' + edge.mx + ' ' + edge.my + ')'"
        @pointerdown.stop="emit('cycle-role', edge.id)"
      >
        <title>点击切换输入语义</title>
        <rect :x="-edge.labelWidth / 2" y="-9" :width="edge.labelWidth" height="18" rx="6"></rect>
        <text text-anchor="middle" dominant-baseline="central">{{ edge.label }}</text>
      </g>
      <g
        v-if="selectedId === edge.id"
        class="canvas-link-mid"
        :transform="'translate(' + (edge.mx + edge.labelWidth / 2 + 15) + ' ' + edge.my + ')'"
        @pointerdown.stop="emit('delete-selected')"
      >
        <circle r="10" class="canvas-link-mid-bg"></circle>
        <path d="M -4 -4 L 4 4 M 4 -4 L -4 4" class="canvas-link-mid-x"></path>
      </g>
    </g>
    <path v-if="draftD" class="canvas-link-path draft" :d="draftD" />
  </svg>
</template>

<script setup>
defineProps({
  edges: { type: Array, default: () => [] },
  selectedId: { type: [String, Number], default: null },
  draftD: { type: String, default: '' },
})
const emit = defineEmits(['link-pointer-down', 'cycle-role', 'delete-selected'])
</script>
