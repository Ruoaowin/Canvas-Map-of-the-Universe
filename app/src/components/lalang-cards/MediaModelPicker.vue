<template>
  <div v-if="snapshot || busy || error" ref="root" class="media-model-picker" :aria-busy="busy">
    <span v-if="busy && !snapshot" role="status">正在读取模型…</span>
    <div v-for="group in groups" :key="group.key" class="media-model-group">
      <span class="media-model-label">{{ group.label }}</span>
      <CustomSelect v-if="group.options.length > 1" compact class="media-model-select"
        :model-value="group.selected?.value" :options="group.options" placeholder="选择模型"
        :aria-label="[`${group.label}模型`, group.selected?.label, group.selected?.description].filter(Boolean).join(' · ')"
        :disabled="busy || readOnly" panel-class="task-choice-panel media-model-panel" :menu-width="280"
        @change="change(group, $event)" />
      <strong v-else-if="group.selected" class="media-model-only">{{ group.selected.label }}</strong>
      <span v-else class="media-model-error">暂无兼容模型</span>
      <span v-if="group.selected" class="media-model-price" role="status">{{ [group.selected.description, group.price].filter(Boolean).join(' · ') }}</span>
      <details v-if="group.specs.length" class="media-model-specs">
        <summary>支持规格</summary>
        <div v-for="spec in group.specs" :key="spec">{{ spec }}</div>
      </details>
    </div>
    <p v-if="error" class="media-model-error" role="alert">{{ error }}</p>
  </div>
</template>
<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import CustomSelect from '../CustomSelect.vue'
import { presentModelGroups } from './generationPlanPresentation.js'

const props = defineProps({ planId: { type: String, required: true }, api: { type: Function, required: true }, revision: Number, readOnly: Boolean })
const emit = defineEmits(['updated', 'switching'])
const root = ref(null), snapshot = shallowRef(null), busy = ref(false), error = ref('')
const groups = computed(() => presentModelGroups(snapshot.value?.groups))
const path = computed(() => `/api/desktop/generation-plans/${encodeURIComponent(props.planId)}`)
let epoch = 0, restoreTrigger = null
defineExpose({ revision: computed(() => snapshot.value?.revision) })

// CustomSelect normally restores focus on close. A write temporarily disables
// the trigger, so wait for both the write and the parent's receipt refresh.
watch([busy, () => props.readOnly], ([pending, locked]) => {
  if (pending || locked || !restoreTrigger) return
  if (document.activeElement === document.body && restoreTrigger.isConnected) restoreTrigger.focus({ preventScroll: true })
  restoreTrigger = null
}, { flush: 'post' })

watch(() => props.planId, async id => {
  const current = ++epoch
  restoreTrigger = null
  snapshot.value = null
  busy.value = Boolean(id)
  error.value = ''
  emit('switching', false)
  if (!id) return
  try {
    const result = await props.api('GET', `${path.value}/models`)
    if (current === epoch) snapshot.value = result
  } catch (reason) {
    if (current === epoch) error.value = reason.message || '模型候选加载失败'
  } finally {
    if (current === epoch) busy.value = false
  }
}, { immediate: true })
onBeforeUnmount(() => { epoch++; emit('switching', false) })

async function change(group, candidateRef) {
  if (busy.value || props.readOnly || candidateRef === group.selected?.value || !group.options.some(option => option.value === candidateRef)) return
  const current = epoch
  restoreTrigger = root.value?.querySelector('.cselect-trigger[aria-expanded="true"]')
  busy.value = true
  emit('switching', true)
  error.value = ''
  try {
    const result = await props.api('PUT', `${path.value}/model-selection`, {
      revision: props.revision ?? snapshot.value.revision ?? 0,
      snapshotId: snapshot.value.snapshotId, candidateRef, groupKey: group.key,
    })
    if (current !== epoch) return
    // A PUT applies to just one capability group. Siblings in its response
    // still reflect the original snapshot, not earlier switches in this card.
    const updated = result.groups.find(row => row.key === group.key)
    if (!updated) throw Error('任务分组已变化，请重新读取计划。')
    snapshot.value = { ...snapshot.value, revision: result.revision,
      groups: snapshot.value.groups.map(row => row.key === group.key ? updated : row) }
    emit('updated', result)
  } catch (reason) {
    if (current !== epoch) return
    error.value = reason.message || '模型切换失败'
    if (reason.status === 409) {
      try {
        const latest = await props.api('GET', `${path.value}/models`)
        if (current === epoch) {
          snapshot.value = latest
          emit('updated', latest)
        }
      } catch { /* Keep the original conflict visible. */ }
    }
  } finally {
    if (current === epoch) {
      busy.value = false
      emit('switching', false)
    }
  }
}
</script>
<style scoped>
.media-model-picker { display: grid; gap: 8px; color: var(--plan-muted); font-size: 12px; line-height: 1.5; min-width: 0; }
.media-model-group { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; min-width: 0; }
.media-model-select,.media-model-only { color: var(--plan-ink); font-size: 13px; max-width: 100%; min-width: 0; }
.media-model-select { width: fit-content; max-width: min(100%, 300px); }
.media-model-group :deep(.cselect.compact .cselect-trigger) {
  min-height: 32px; padding: 4px 10px; border: 1px solid var(--plan-line); border-radius: 9px;
  background: color-mix(in srgb, var(--plan-ink) 5%, transparent); color: inherit; font: inherit;
}
.media-model-group :deep(.cselect.compact .cselect-trigger-copy strong) { font: inherit; font-weight: 600; }
.media-model-group :deep(.cselect.compact .cselect-trigger:is(:hover:enabled, [aria-expanded=true])) { background: var(--plan-hover); box-shadow: none; }
.media-model-group :deep(.cselect.compact .cselect-trigger:focus-visible) { outline: 2px solid var(--desk-link, var(--ui-focus, currentColor)); outline-offset: 2px; box-shadow: none; }
.media-model-specs summary { display: flex; align-items: center; gap: 7px; width: fit-content; min-height: 24px; list-style: none; cursor: pointer; }
.media-model-specs summary::after { content: ''; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: translateY(-1px) rotate(45deg); }
.media-model-specs[open] summary::after { transform: translateY(2px) rotate(225deg); }
.media-model-specs summary:hover,.media-model-specs[open] summary { color: var(--plan-ink); }
.media-model-specs[open] { width: 100%; }
.media-model-error { margin: 0; color: var(--plan-danger); }
</style>
