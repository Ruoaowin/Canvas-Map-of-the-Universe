<template>
  <div
    ref="rootRef"
    class="cselect"
    :class="{ open, disabled, compact }"
    @pointerdown.stop
  >
    <button
      ref="triggerRef"
      type="button"
      class="cselect-trigger"
      :disabled="disabled"
      :aria-label="ariaLabel || placeholder"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="listboxId"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <span class="cselect-trigger-copy">
        <slot name="prefix" />
        <strong :title="selectedOption?.label || placeholder">{{ selectedOption?.label || placeholder }}</strong>
        <small v-if="selectedOption?.description">{{ selectedOption.description }}</small>
      </span>
      <span class="cselect-chevron" aria-hidden="true"></span>
    </button>

    <Teleport :to="teleportTo">
      <div
        v-if="open"
        :id="listboxId"
        ref="panelRef"
        class="cselect-panel cselect-panel-portal open"
        :class="[panelClass, { above: opensAbove, light: panelIsLight }]"
        :style="panelStyle"
        role="listbox"
        :aria-label="ariaLabel || placeholder"
        @pointerdown.stop
        @click.stop
        @keydown="onPanelKeydown"
      >
        <button
          v-for="(option, index) in options"
          :key="option.value"
          type="button"
          class="cselect-option"
          :class="{ active: valuesEqual(option.value, modelValue) }"
          role="option"
          :aria-selected="valuesEqual(option.value, modelValue)"
          :tabindex="index === focusedIndex ? 0 : -1"
          @click="selectOption(option)"
          @focus="focusedIndex = index"
        >
          <span class="cselect-option-copy">
            <strong>{{ option.label }}</strong>
            <small v-if="option.description">{{ option.description }}</small>
          </span>
          <span v-if="valuesEqual(option.value, modelValue)" class="cselect-check" aria-hidden="true">✓</span>
        </button>
        <div v-if="!options.length" class="cselect-empty">暂无可选项</div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: '' },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '请选择' },
  ariaLabel: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
  panelClass: { type: String, default: '' },
  menuWidth: { type: Number, default: 0 },
  maxMenuHeight: { type: Number, default: 280 },
  // 列表挂载位置：默认 body；传选择器可挂进 <dialog> 等顶层元素，避免被顶层盖住
  teleportTarget: { type: [String, Object], default: '' },
  // 使用弹窗的内部坐标时，目标需要是菜单的定位容器。
  positionInTarget: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'change', 'open', 'close'])
const rootRef = ref(null)
const triggerRef = ref(null)
const panelRef = ref(null)
const open = ref(false)
const opensAbove = ref(false)
const panelIsLight = ref(false)
const focusedIndex = ref(0)
const panelStyle = ref({})
const listboxId = `cselect-${Math.random().toString(36).slice(2, 9)}`
const teleportTo = ref('body')

function resolveTarget() {
  const target = props.teleportTarget
  if (!target) return null
  return typeof target === 'string' ? document.querySelector(target) : target
}

function valuesEqual(left, right) {
  return String(left ?? '') === String(right ?? '')
}

const selectedOption = computed(() => (
  props.options.find((option) => valuesEqual(option.value, props.modelValue)) || null
))

function updatePlacement() {
  const trigger = triggerRef.value
  if (!trigger || !open.value) return
  const rect = trigger.getBoundingClientRect()
  const target = teleportTo.value
  const host = target instanceof HTMLElement && target !== document.body ? target.getBoundingClientRect() : null
  const viewportWidth = document.documentElement.clientWidth
  const viewportHeight = window.innerHeight
  const boundsLeft = Math.max(0, host?.left ?? 0)
  const boundsTop = Math.max(0, host?.top ?? 0)
  const boundsRight = Math.min(viewportWidth, host?.right ?? viewportWidth)
  const boundsBottom = Math.min(viewportHeight, host?.bottom ?? viewportHeight)
  if (!rect.width || !rect.height || rect.bottom <= boundsTop || rect.top >= boundsBottom) {
    closeDropdown()
    return
  }

  const pad = 8
  const gap = 6
  const width = Math.min(Math.max(rect.width, props.menuWidth), boundsRight - boundsLeft - pad * 2)
  const availableBelow = Math.max(0, boundsBottom - pad - rect.bottom - gap)
  const availableAbove = Math.max(0, rect.top - gap - boundsTop - pad)
  const estimatedHeight = Math.min(Math.max(props.options.length, 1) * 48 + 10, props.maxMenuHeight)
  opensAbove.value = availableBelow < estimatedHeight && availableAbove > availableBelow
  const maxHeight = Math.min(props.maxMenuHeight, opensAbove.value ? availableAbove : availableBelow)
  const left = Math.min(Math.max(boundsLeft + pad, rect.left), boundsRight - width - pad)

  // A filtered dialog establishes its own containing block. Use its padding
  // box for offsets when requested; native dialogs still use viewport offsets.
  const local = host && props.positionInTarget
  const offsetX = local ? host.left + target.clientLeft : 0
  const offsetY = local ? host.top + target.clientTop : 0
  const offsetBottom = local ? offsetY + target.clientHeight : viewportHeight
  panelStyle.value = {
    position: local ? 'absolute' : undefined,
    left: `${left - offsetX}px`,
    top: opensAbove.value ? 'auto' : `${rect.bottom + gap - offsetY}px`,
    bottom: opensAbove.value ? `${offsetBottom - rect.top + gap}px` : 'auto',
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
  }
}

function focusOption(index) {
  if (!props.options.length) return
  focusedIndex.value = (index + props.options.length) % props.options.length
  nextTick(() => {
    panelRef.value?.querySelectorAll?.('.cselect-option')?.[focusedIndex.value]?.focus?.()
  })
}

async function openDropdown({ focusSelected = false } = {}) {
  if (props.disabled || open.value) return
  const selectedIndex = props.options.findIndex((option) => valuesEqual(option.value, props.modelValue))
  focusedIndex.value = selectedIndex >= 0 ? selectedIndex : 0
  panelIsLight.value = !!rootRef.value?.closest?.('.light, [data-theme="light"]')
  const target = resolveTarget()
  teleportTo.value = target || 'body'
  open.value = true
  emit('open')
  await nextTick()
  updatePlacement()
  if (focusSelected) focusOption(focusedIndex.value)
}

function closeDropdown({ restoreFocus = false } = {}) {
  if (!open.value) return
  open.value = false
  emit('close')
  if (restoreFocus) nextTick(() => triggerRef.value?.focus?.())
}

function toggle(event) {
  if (open.value) closeDropdown()
  else openDropdown({ focusSelected: event.detail === 0 })
}

function selectOption(option) {
  emit('update:modelValue', option.value)
  emit('change', option.value)
  closeDropdown({ restoreFocus: true })
}

function onTriggerKeydown(event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (open.value) focusOption(focusedIndex.value)
    else openDropdown({ focusSelected: true })
  } else if (open.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeDropdown()
  } else if (event.key === 'Tab') {
    closeDropdown()
  }
}

function onPanelKeydown(event) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    focusOption(focusedIndex.value + 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    focusOption(focusedIndex.value - 1)
  } else if (event.key === 'Home') {
    event.preventDefault()
    focusOption(0)
  } else if (event.key === 'End') {
    event.preventDefault()
    focusOption(props.options.length - 1)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeDropdown({ restoreFocus: true })
  } else if (event.key === 'Tab') {
    closeDropdown()
    triggerRef.value?.focus({ preventScroll: true })
  }
}

function onDocumentPointerDown(event) {
  if (rootRef.value?.contains?.(event.target)) return
  if (event.target?.closest?.('.cselect-panel-portal')) return
  closeDropdown()
}

function onViewportChange() {
  if (open.value) updatePlacement()
}

// A canvas toolbar can change its own zoom or move while the menu is in body.
watch(open, (shown, _old, onCleanup) => {
  const trigger = triggerRef.value
  const viewport = trigger?.closest('.infinite-cv')
  if (!shown || !viewport) return
  let frame = 0
  const reposition = () => {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      updatePlacement()
    })
  }
  const observer = new MutationObserver(reposition)
  for (const element of [viewport, trigger.closest('.canvas-access'), trigger.closest('.canvas-frame-ui'), trigger.closest('.canvas-world'),
    trigger.closest('.canvas-tool-panel, .wc-toolbar-float, .canvas-multi-bar-anchor')]) {
    if (element) observer.observe(element, { attributes: true, attributeFilter: ['style'] })
  }
  onCleanup(() => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  })
})

watch(() => props.disabled, (disabled) => {
  if (disabled) closeDropdown()
})

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>
