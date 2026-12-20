<template>
  <dialog
    v-if="open"
    ref="dialogEl"
    class="cap"
    aria-label="从资产库选择"
    @cancel.prevent="cancel"
    @click="onBackdrop"
  >
    <section class="cap-panel" :class="{ light: isLight }" @click.stop>
      <header class="cap-head">
        <div class="cap-title">
          <strong>从资产库选择</strong>
          <span>选择后追加到当前输入框 · 还可添加 {{ remainingSlots }} 项</span>
        </div>
        <button type="button" class="cap-close" aria-label="关闭资产库" title="关闭" @click="cancel">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div class="cap-body">
        <DesktopStorageSettings
          ref="gallery"
          title="资产库"
          :suspended="false"
          :selection="selected"
          @toggle-item="toggleItem"
          @reset-selection="clearSelection"
        >
          <template #selection="{ ready, total, selectAll }">
            <footer class="cap-actions" aria-label="已选素材操作">
              <div class="cap-actions-row">
                <strong role="status">{{ collecting ? '正在全选…' : `已选 ${selected.size} 项` }}</strong>
                <button type="button" :disabled="collecting || confirming || !ready || selected.size >= total" :title="`选择当前筛选的 ${total} 项素材`" @click="selectMatches(selectAll)">全选</button>
                <button type="button" :disabled="collecting || confirming || !selected.size" @click="clearSelection">清空选择</button>
                <span class="cap-actions-spacer"></span>
                <button type="button" :disabled="confirming || collecting" @click="cancel">取消</button>
                <button type="button" class="primary" :disabled="!canConfirm" @click="confirmSelection">{{ confirming ? '正在检查素材…' : '添加到输入框' }}</button>
              </div>
              <p v-if="selectionHint || error" :role="selectionHint || error ? 'alert' : 'status'" :class="{ alert: Boolean(selectionHint || error) }">{{ error || selectionHint }}</p>
            </footer>
          </template>
        </DesktopStorageSettings>
      </div>
    </section>
  </dialog>
</template>

<script setup>
import { computed, nextTick, reactive, ref, shallowReactive, watch } from 'vue'
import DesktopStorageSettings from './DesktopStorageSettings.vue'
import { assetUrl } from '../utils/galleryBudget.js'
import {
  CREATION_ATTACHMENT_LIMIT,
  assetSelectionHint,
} from '../utils/creationAttachments.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  mode: { type: String, default: 'agent' },
  videoReferencesAllowed: { type: Boolean, default: false },
  publicVideoRequired: { type: Boolean, default: false },
  existingIds: { type: Array, default: () => [] },
  existingCount: { type: Number, default: 0 },
  limit: { type: Number, default: CREATION_ATTACHMENT_LIMIT },
})
const emit = defineEmits(['close', 'confirm'])

const dialogEl = ref(null)
const gallery = ref(null)
const selected = shallowReactive(new Map())
const unavailable = reactive(new Map())
const collecting = ref(false)
const confirming = ref(false)
const error = ref('')
const isLight = ref(false)
let controller

const selectedItems = computed(() => [...selected.values()])
const usedIds = computed(() => new Set((props.existingIds || []).map(String)))
const newItems = computed(() => selectedItems.value.filter(item => !usedIds.value.has(String(item.id))))
const remainingSlots = computed(() => Math.max(0, Number(props.limit) - Number(props.existingCount || 0)))
const missingItem = computed(() => selectedItems.value.find(item => unavailable.has(String(item.id))))
const selectionHint = computed(() => {
  if (!selectedItems.value.length) return ''
  if (missingItem.value) return `「${missingItem.value.name || '素材'}」原文件不可用，请取消选择后再添加。`
  return assetSelectionHint({
    items: selectedItems.value,
    mode: props.mode,
    videoReferencesAllowed: props.videoReferencesAllowed,
    publicVideoRequired: props.publicVideoRequired,
    existingIds: props.existingIds,
    existingCount: props.existingCount,
    limit: props.limit,
  })
})
const canConfirm = computed(() => (
  !confirming.value && !collecting.value && newItems.value.length > 0 && !selectionHint.value
))

function clearSelection() {
  controller?.abort()
  controller = null
  collecting.value = false
  selected.clear()
  unavailable.clear()
  error.value = ''
}
function cancel() {
  if (confirming.value || collecting.value) return
  emit('close')
}
function onBackdrop(event) {
  if (event.target === dialogEl.value) cancel()
}
function toggleItem(item) {
  if (collecting.value || confirming.value) return
  const id = String(item.id)
  error.value = ''
  unavailable.delete(id)
  if (selected.has(id)) selected.delete(id)
  else selected.set(id, item)
}
async function selectMatches(selectAll) {
  if (collecting.value || confirming.value || typeof selectAll !== 'function') return
  const request = new AbortController()
  controller = request
  collecting.value = true
  error.value = ''
  try {
    const matches = await selectAll(request.signal)
    if (request.signal.aborted) return
    for (const row of matches.values()) {
      const id = String(row.id)
      if (!selected.has(id)) selected.set(id, row)
    }
  } catch (reason) {
    if (!request.signal.aborted) error.value = reason?.message || '全选失败，请重试。'
  } finally {
    if (controller === request) controller = null
    collecting.value = false
  }
}
async function confirmSelection() {
  if (!canConfirm.value) return
  const additions = newItems.value.slice()
  if (!additions.length) return
  confirming.value = true
  error.value = ''
  try {
    const checks = await Promise.all(additions.map(async item => {
      try {
        const response = await fetch(assetUrl(item), { method: 'HEAD', cache: 'no-store' })
        return { item, ok: response.ok }
      } catch {
        return { item, ok: false }
      }
    }))
    const missing = checks.filter(row => !row.ok)
    if (missing.length) {
      for (const row of missing) unavailable.set(String(row.item.id), '原文件不可用')
      return
    }
    emit('confirm', additions)
  } finally {
    confirming.value = false
  }
}

watch(() => props.open, async open => {
  if (open) {
    clearSelection()
    isLight.value = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light'
    await nextTick()
    if (dialogEl.value && !dialogEl.value.open) dialogEl.value.showModal()
  } else if (dialogEl.value?.open) {
    dialogEl.value.close()
  }
}, { flush: 'post' })
</script>

<style scoped>
.cap {
  width: min(1120px, calc(100vw - 28px));
  max-width: none;
  height: min(760px, calc(100dvh - 28px));
  max-height: none;
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  overflow: visible;
}
.cap::backdrop { background: rgba(4, 8, 18, .52); }
.cap-panel {
  --bg: var(--ui-surface-sunken, #191e27);
  --panel: var(--ui-surface-raised, #242d3b);
  --rail: color-mix(in srgb, var(--panel) 62%, var(--bg));
  --ink: var(--ui-text, #eef2f8);
  --muted: var(--ui-muted, #b6c2d6);
  --line: var(--ui-border, #414c60);
  --line-soft: var(--wb-divider, rgba(255, 255, 255, .10));
  --field: var(--ui-surface, #202732);
  --field-hover: color-mix(in srgb, var(--ink) 7%, var(--field));
  --pill: var(--bg);
  --active: color-mix(in srgb, var(--ui-action, #1d4ed8) 26%, var(--field));
  --active-ink: var(--ink);
  --accent: var(--ui-focus, #8ab4ff);
  --placeholder: var(--ui-subtle, #a6b2c3);
  --primary: var(--ui-action, #1d4ed8);
  --on-primary: var(--ui-on-action, #fff);
  --danger: var(--ui-danger, #fda29b);
  --success: var(--ui-success, #6ce9a6);
  --storage-error: var(--danger);
  --r-sm: 9px;
  --r-md: 12px;
  color-scheme: dark;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 18px 20px 14px;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--bg);
  color: var(--ink);
  box-shadow: var(--wb-float-shadow, 0 28px 90px rgba(0, 0, 0, .45));
  font: 14px/1.45 'Segoe UI', 'Microsoft YaHei', sans-serif;
}
.cap-panel.light {
  --bg: var(--ui-surface, #fafbfd);
  --panel: var(--ui-surface-raised, #fff);
  --ink: var(--ui-text, #142039);
  --muted: var(--ui-muted, #536173);
  --line: var(--ui-border, #d7dce4);
  --line-soft: var(--wb-divider, rgba(15, 23, 42, .1));
  --field: var(--ui-surface-raised, #fff);
  --field-hover: color-mix(in srgb, var(--ink) 4%, var(--field));
  --pill: var(--ui-surface-sunken, #e8edf3);
  --active: color-mix(in srgb, var(--primary) 10%, var(--field));
  --active-ink: var(--ink);
  --accent: var(--ui-focus, #1d4ed8);
  --placeholder: var(--ui-subtle, #5c687a);
  --danger: var(--ui-danger, #b42318);
  --success: var(--ui-success, #067647);
  color-scheme: light;
}
.cap-panel *, .cap-panel *::before, .cap-panel *::after { box-sizing: border-box; }
.cap-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex: none; padding-bottom: 12px; }
.cap-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.cap-title strong { font-size: 18px; font-weight: 650; }
.cap-title span { font-size: 12px; color: var(--muted); }
.cap-close { display: grid; place-items: center; width: 34px; height: 34px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); cursor: pointer; }
.cap-close:hover { background: var(--field-hover); color: var(--ink); }
.cap-body { flex: 1; min-height: 0; display: flex; }
.cap-body :deep(.desktop-storage) { flex: 1; height: 100%; min-height: 0; }
.cap-actions { display: flex; flex-direction: column; gap: 6px; flex: none; border-top: 1px solid var(--line-soft); padding-top: 12px; }
.cap-actions-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cap-actions-row strong { font-weight: 600; font-variant-numeric: tabular-nums; margin-inline-end: 4px; }
.cap-actions-row button { min-height: 34px; padding: 0 12px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--field); color: var(--ink); font: inherit; cursor: pointer; white-space: nowrap; }
.cap-actions-row button:hover:enabled { background: var(--field-hover); }
.cap-actions-row button:disabled { opacity: .45; cursor: default; }
.cap-actions-row button.primary { background: var(--primary); border-color: transparent; color: var(--on-primary); padding-inline: 14px; font-weight: 600; }
.cap-actions-row button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.cap-actions-spacer { flex: 1; }
.cap-actions p { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
.cap-actions p.alert { color: var(--danger); }
@media (max-width: 760px) {
  .cap { width: calc(100vw - 12px); height: calc(100dvh - 12px); }
  .cap-panel { padding: 14px 12px 10px; border-radius: 16px; }
  .cap-title strong { font-size: 16px; }
  .cap-actions-row button { padding-inline: 10px; }
}
</style>
