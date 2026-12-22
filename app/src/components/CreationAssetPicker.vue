<template>
  <dialog
    v-if="open"
    ref="dialogEl"
    class="cap"
    :aria-labelledby="titleId"
    @cancel.prevent="cancel"
    @click="onBackdrop"
  >
    <section class="cap-panel" :class="{ light: isLight }" @click.stop>
      <header class="cap-head">
        <div class="cap-title">
          <h2 :id="titleId">从资产库选择</h2>
          <span>已有 {{ plan.existing }} 项 · 还可添加 {{ plan.remaining }} 项<span v-if="usage"> · 图库 {{ usage }}</span></span>
        </div>
        <button type="button" class="cap-close" aria-label="关闭资产库" title="关闭" @click="cancel">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div class="cap-body">
        <DesktopStorageSettings
          title="资产库素材"
          embedded
          drag-select
          :selection="selected"
          :original-checks="checks"
          :existing-ids="usedIds"
          @usage="usage = $event"
          @toggle-item="toggleItem"
          @reset-selection="clearSelection"
        >
          <template #selection="{ ready, total, selectAll }">
            <footer class="cap-actions" aria-label="已选素材操作">
              <div class="cap-actions-row">
                <strong role="status">{{ collecting ? '正在全选…' : `已选 ${selected.size} 项 · ${canConfirm ? `将新增 ${plan.additions.length} 项` : '将新增 0 项'}` }}</strong>
                <button type="button" :disabled="collecting || confirming || !ready || selected.size >= total" :title="`选择当前筛选的 ${total} 项素材`" @click="selectMatches(selectAll)">全选</button>
                <button type="button" :disabled="collecting || confirming || !selected.size" @click="clearSelection">清空选择</button>
                <span class="cap-actions-spacer"></span>
                <button type="button" @click="cancel">取消</button>
                <button type="button" class="primary" :disabled="!canConfirm" @click="confirmSelection">{{ confirming ? '正在检查素材…' : '添加到输入框' }}</button>
              </div>
              <p v-if="notice" :role="noticeAlert ? 'alert' : 'status'" :class="{ alert: noticeAlert }">{{ notice }}</p>
            </footer>
          </template>
        </DesktopStorageSettings>
      </div>
    </section>
  </dialog>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowReactive, useId, watch } from 'vue'
import DesktopStorageSettings from './DesktopStorageSettings.vue'
import { assetUrl } from '../utils/galleryBudget.js'
import {
  CREATION_ATTACHMENT_LIMIT,
  assetSelectionHint,
  planAssetSelection,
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

const dialogEl = ref(null), titleId = useId(), usage = ref('')
const selected = shallowReactive(new Map()), checks = shallowReactive(new Map())
const requests = new Map()
const collecting = ref(false), confirming = ref(false), error = ref(''), isLight = ref(false)
let collection, submission
const key = item => String(item.id)
const usedIds = computed(() => new Set(props.existingIds.map(String)))
const plan = computed(() => planAssetSelection({ items: [...selected.values()], existingIds: props.existingIds, existingCount: props.existingCount, limit: props.limit }))
const issue = computed(() => assetSelectionHint({
  items: [...selected.values()], mode: props.mode, videoReferencesAllowed: props.videoReferencesAllowed,
  publicVideoRequired: props.publicVideoRequired, existingIds: props.existingIds, existingCount: props.existingCount, limit: props.limit,
}))
const failed = computed(() => plan.value.additions.find(item => ['missing', 'error'].includes(checks.get(key(item)))))
const checking = computed(() => plan.value.additions.some(item => !checks.has(key(item)) || checks.get(key(item)) === 'pending'))
const noticeAlert = computed(() => Boolean(error.value || issue.value || failed.value))
const notice = computed(() => {
  if (error.value) return error.value
  if (failed.value) {
    const problem = checks.get(key(failed.value)) === 'missing' ? '原文件不可用，请取消选择后再添加。' : '原文件检查失败，请取消后重选。'
    return '「' + (failed.value.name || '素材') + '」' + problem
  }
  if (issue.value) return issue.value
  if (checking.value || confirming.value) return '正在检查原文件…'
  if (plan.value.duplicates) return '已在输入框中的 ' + plan.value.duplicates + ' 项不会重复添加。'
  return ''
})
const canConfirm = computed(() => props.open && !collecting.value && !confirming.value && !noticeAlert.value &&
  plan.value.additions.length > 0 && !checking.value)

async function originalStatus(item, signal) {
  try {
    const response = await fetch(assetUrl(item), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
    return response.ok ? 'ready' : response.status === 404 || response.status === 410 ? 'missing' : 'error'
  } catch { return 'error' }
}
function abortItem(id) {
  requests.get(id)?.abort()
  requests.delete(id)
  checks.delete(id)
}
function checkItem(item) {
  const id = key(item), request = new AbortController()
  requests.set(id, request)
  checks.set(id, 'pending')
  void originalStatus(item, request.signal).then(status => {
    if (requests.get(id) !== request || !props.open) return
    requests.delete(id)
    checks.set(id, status)
  })
}
function clearSelection() {
  collection?.abort(); collection = null
  submission?.abort(); submission = null
  for (const request of requests.values()) request.abort()
  requests.clear(); checks.clear(); selected.clear()
  collecting.value = false; confirming.value = false; error.value = ''
}
function cancel() {
  clearSelection()
  emit('close')
}
function onBackdrop(event) {
  if (event.target === dialogEl.value) cancel()
}
function addItem(item) {
  selected.set(key(item), item)
  if (!usedIds.value.has(key(item))) checkItem(item)
}
function toggleItem(item) {
  if (collecting.value || confirming.value) return
  const id = key(item)
  error.value = ''
  if (selected.delete(id)) abortItem(id)
  else addItem(item)
}
async function selectMatches(selectAll) {
  if (collecting.value || confirming.value || typeof selectAll !== 'function') return
  const request = new AbortController()
  collection = request; collecting.value = true; error.value = ''
  try {
    const matches = await selectAll(request.signal)
    if (collection !== request || !props.open) return
    // Keep bulk selection semantics without firing one HEAD for an entire over-capacity gallery.
    for (const row of matches.values()) {
      if (!selected.has(key(row))) selected.set(key(row), row)
    }
  } catch (reason) {
    if (collection === request) error.value = reason?.message || '全选失败，请重试。'
  } finally {
    if (collection === request) { collection = null; collecting.value = false }
  }
}
watch(() => [plan.value.additions, plan.value.available], ([items, available]) => {
  if (!props.open || items.length > available || confirming.value) return
  for (const item of items) if (!checks.has(key(item))) checkItem(item)
})
async function confirmSelection() {
  if (!canConfirm.value) return
  const additions = plan.value.additions.slice(), request = new AbortController()
  submission = request; confirming.value = true
  try {
    const checked = await Promise.all(additions.map(async item => [key(item), await originalStatus(item, request.signal)]))
    if (submission !== request || !props.open) return
    const now = plan.value.additions
    if (issue.value || now.length !== additions.length || now.some((item, i) => key(item) !== key(additions[i]))) return
    for (const [id, status] of checked) checks.set(id, status)
    if (checked.every(([, status]) => status === 'ready')) emit('confirm', additions)
  } finally {
    if (submission === request) { submission = null; confirming.value = false }
  }
}
watch(() => props.open, async open => {
  clearSelection(); usage.value = ''
  if (!open) return
  isLight.value = document.documentElement.dataset.theme === 'light'
  await nextTick()
  if (props.open && dialogEl.value && !dialogEl.value.open) dialogEl.value.showModal()
}, { flush: 'post' })
onBeforeUnmount(clearSelection)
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
.cap::backdrop { background: var(--wb-scrim, rgba(4, 8, 18, .52)); }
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
  border: 1px solid var(--line-soft);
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
.cap-title h2 { margin: 0; font-size: 18px; font-weight: 650; }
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
.cap-actions-row button:disabled { opacity: .55; cursor: default; }
.cap-actions-row button.primary { background: var(--primary); border-color: transparent; color: var(--on-primary); padding-inline: 14px; font-weight: 600; }
.cap-actions-row button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.cap-actions-spacer { flex: 1; }
.cap-actions p { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
.cap-actions p.alert { color: var(--danger); }
@media (max-width: 760px) {
  .cap { width: calc(100vw - 12px); height: calc(100dvh - 12px); }
  .cap-panel { padding: 14px 12px 10px; border-radius: 16px; }
  .cap-title h2 { font-size: 16px; }
  .cap-actions-row button { padding-inline: 10px; }
}
</style>
