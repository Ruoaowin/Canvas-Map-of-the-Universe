<template>
  <div
    v-if="task"
    ref="root"
    class="agent-ctx"
    :class="{ 'is-collapsed': collapsed }"
    data-agent-context-root
    :data-agent-task="task.id || ''"
  >
    <div v-if="collapsed" class="agent-ctx-pill" role="group" :aria-label="`${blockerTitle}（已收起）`">
      <button
        type="button"
        class="agent-ctx-pill-main"
        :aria-expanded="false"
        :aria-controls="panelId"
        @click="collapsed = false"
      >
        <span class="agent-ctx-pill-icon" aria-hidden="true">
          <svg viewBox="0 0 20 20"><path d="M10 3.8 4.4 7.4v5.2L10 16.2l5.6-3.6V7.4L10 3.8Z" /></svg>
        </span>
        <span class="agent-ctx-pill-label">{{ blockerTitle }}</span>
        <span class="agent-ctx-pill-count">{{ includedCount }}/{{ totalCount }} 张原图</span>
        <svg class="agent-ctx-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg>
      </button>
      <button
        v-if="supplementAction"
        type="button"
        class="agent-ctx-pill-add"
        :data-agent-action="supplementAction.id"
        :aria-label="`${supplementAction.label}：添加参考图`"
        @click="runAction(supplementAction)"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" /></svg>
        <span>{{ supplementAction.label }}</span>
      </button>
    </div>

    <section
      v-else
      :id="panelId"
      class="agent-ctx-panel"
      role="region"
      :aria-label="`${blockerTitle}：原图与选择`"
    >
      <header class="agent-ctx-head">
        <span class="agent-ctx-title">{{ blockerTitle }}</span>
        <span class="agent-ctx-count">原图 {{ includedCount }}/{{ totalCount }}</span>
        <button
          type="button"
          class="agent-ctx-collapse"
          :aria-expanded="true"
          :aria-controls="panelId"
          aria-label="收起澄清面板"
          title="收起"
          @click="collapsed = true"
        >
          <span>收起</span>
          <svg class="agent-ctx-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
        </button>
      </header>

      <div class="agent-ctx-rail-wrap" :class="{ 'can-left': canScrollLeft, 'can-right': canScrollRight }">
        <div
          ref="rail"
          class="agent-ctx-rail"
          role="group"
          aria-label="上个待澄清任务的原图，点击缩略图预览，用移除或恢复按钮调整引用"
          @scroll.passive="updateRailFade"
        >
          <div
            v-for="(entry, index) in entries"
            :key="entry.key"
            class="agent-ctx-item"
            :class="{ 'is-omitted': isOmitted(entry), 'is-missing': isMissing(entry), 'is-disabled': mode === 'new' }"
            :data-original-unavailable="isMissing(entry) || undefined"
            :data-entry-key="entry.key"
            @mouseenter="hoverKey = entry.key"
            @mouseleave="hoverKey === entry.key && (hoverKey = '')"
            @focusin="focusKey = entry.key"
            @focusout="onItemFocusOut(entry.key, $event)"
          >
            <button
              type="button"
              class="agent-ctx-thumb"
              :disabled="mode === 'new' || isMissing(entry)"
              :aria-label="previewLabel(entry, index)"
              :data-original-unavailable="isMissing(entry) || undefined"
              @click="openPreview(entry, index, $event)"
            >
              <img
                v-if="thumbVisible(entry)"
                :src="thumbUrl(entry)"
                alt=""
                draggable="false"
                loading="lazy"
                decoding="async"
                @error="markThumbFailed(entry.key)"
              />
              <svg v-else class="agent-ctx-thumb-fallback" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5zM4.6 16l3.8-3.9 2.9 2.9 2.4-2.4 5.7 5.1M15.5 8.5h.01" />
              </svg>
              <span v-if="isMissing(entry)" class="agent-ctx-missing" aria-hidden="true">失效</span>
            </button>
            <button
              type="button"
              class="agent-ctx-toggle"
              :aria-pressed="!isOmitted(entry)"
              :aria-label="toggleLabel(entry, index)"
              :title="isOmitted(entry) ? '恢复引用' : '移除引用'"
              :disabled="mode === 'new'"
              :data-agent-toggle="entry.key"
              @click="emit('omit', entry.key)"
            >
              <svg v-if="isOmitted(entry)" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.2v7.6M2.2 6h7.6" /></svg>
              <svg v-else viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6M9 3l-6 6" /></svg>
            </button>
          </div>
        </div>
      </div>
      <p class="agent-ctx-rail-hint" :class="{ 'is-name': !!activeEntry }" role="status" aria-live="polite">
        <template v-if="activeEntry">图 {{ activeEntry.entry.ordinal || activeEntry.index + 1 }} · {{ entryName(activeEntry.entry) }}</template>
        <template v-else>点缩略图预览原图；悬停显示文件名{{ railScrolls ? ' · 左右滑动查看全部' : '' }}</template>
      </p>

      <div v-if="briefText || unansweredText.length" class="agent-ctx-brief" :aria-label="briefLabel">
        <p v-if="briefText" class="agent-ctx-proposal"><span>当前提议</span>{{ briefText }}</p>
        <ul v-if="unansweredText.length" class="agent-ctx-unanswered" aria-label="未答项">
          <li v-for="(item, index) in unansweredText" :key="index"><span>待确认</span>{{ item }}</li>
        </ul>
      </div>

      <div v-if="actionItems.length || countEditing" class="agent-ctx-quick" role="group" aria-label="快捷澄清">
        <span class="agent-ctx-quick-label">快捷澄清</span>
        <button
          v-for="item in actionItems"
          :key="item.id"
          type="button"
          class="agent-ctx-quick-chip"
          :class="item.kindClass"
          :disabled="item.disabled"
          :title="item.hint || undefined"
          :aria-pressed="item.id === 'change-count' && countEditing ? 'true' : undefined"
          :data-agent-action="item.id"
          @click="runAction(item)"
        >{{ item.label }}</button>
      </div>
      <div v-if="countEditing" class="agent-ctx-count-edit" role="group" aria-label="改数量">
        <label :for="countInputId">目标改为</label>
        <input
          :id="countInputId"
          ref="countInput"
          v-model="countDraft"
          type="number"
          inputmode="numeric"
          min="1"
          max="9999"
          step="1"
          :aria-invalid="countValid ? undefined : 'true'"
          aria-label="新的目标商品件数"
          @keydown.enter.prevent="confirmCount"
          @keydown.esc.stop.prevent="cancelCount"
        />
        <span class="agent-ctx-count-unit">件</span>
        <button type="button" class="agent-ctx-count-confirm" :disabled="!countValid" @click="confirmCount">确定</button>
        <button type="button" class="agent-ctx-count-cancel" @click="cancelCount">取消</button>
        <small v-if="!countValid" class="agent-ctx-count-error" role="alert">请输入 1 以上的整数件数</small>
      </div>

      <footer class="agent-ctx-foot">
        <div class="agent-ctx-modes" role="group" aria-label="澄清后如何继续">
          <button
            type="button"
            class="agent-ctx-mode is-continue"
            :aria-pressed="mode === 'continue'"
            data-agent-mode="continue"
            @click="toggleMode('continue')"
          >
            <svg v-if="mode === 'continue'" class="agent-ctx-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.4 8.2 3 3L12.6 5" /></svg>
            <span>继续任务</span>
          </button>
          <button
            type="button"
            class="agent-ctx-mode is-new"
            :aria-pressed="mode === 'new'"
            data-agent-mode="new"
            @click="toggleMode('new')"
          >
            <svg v-if="mode === 'new'" class="agent-ctx-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.4 8.2 3 3L12.6 5" /></svg>
            <span>开始新任务</span>
          </button>
        </div>
        <p class="agent-ctx-hint" role="status" aria-live="polite">{{ hintText }}</p>
      </footer>
    </section>

    <Teleport to="body">
      <dialog
        v-if="preview"
        ref="previewDialog"
        class="agent-ctx-preview"
        data-agent-preview
        :aria-label="`原图预览：${preview.name}`"
        @cancel.prevent="closePreview"
        @click.self="closePreview"
      >
        <section class="agent-ctx-preview-panel">
          <header class="agent-ctx-preview-head">
            <strong :title="preview.name">{{ preview.name }}</strong>
            <button
              ref="previewClose"
              type="button"
              class="agent-ctx-preview-close"
              aria-label="关闭预览"
              title="关闭"
              @click="closePreview"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </header>
          <div class="agent-ctx-preview-body">
            <img :src="preview.url" :alt="preview.name" @error="previewFailed = true" />
            <p v-if="previewFailed" class="agent-ctx-preview-error" role="alert">原图加载失败，可移除引用或稍后重试。</p>
          </div>
        </section>
      </dialog>
    </Teleport>
  </div>
</template>
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { agentOriginalUrl, agentThumbnailUrl } from '../../shared/agent-image-context.js'

const props = defineProps({
  task: { type: Object, default: null },
  mode: { type: String, default: '' },
  omit: { type: Array, default: () => [] },
  hasExplicit: { type: Boolean, default: false },
  originalUnavailable: { type: Function, default: null },
  // 四的澄清状态快照（可选）：{ taskId, proposalId, requestedCount, recognizedCount, unanswered:[{key,label}], actions:[{id,label}] }。
  // 仅渲染四提供的数据；动作以 { taskId, proposalId, action, value? } 交回四的动作入口。
  clarification: { type: Object, default: null },
})
const emit = defineEmits(['mode', 'omit', 'clarification-action'])

const panelId = useId()
const countInputId = useId()
const root = ref(null)
const rail = ref(null)
const countInput = ref(null)
const previewClose = ref(null)
const previewDialog = ref(null)
const collapsed = ref(false)
const countEditing = ref(false)
const countDraft = ref('')
const preview = ref(null)
const previewFailed = ref(false)
const previewTrigger = ref(null)
const hoverKey = ref('')
const focusKey = ref('')
const failedThumbs = ref(new Set())
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
const railScrolls = ref(false)

const entries = computed(() => (Array.isArray(props.task?.entries) ? props.task.entries : []))
const totalCount = computed(() => entries.value.length)
const includedCount = computed(() => entries.value.filter(entry => !isOmitted(entry)).length)

function isOmitted(entry) { return props.omit.includes(entry.key) }
function isMissing(entry) { return !entry.assetId || props.originalUnavailable?.(entry.key) === true }
function thumbVisible(entry) { return !isMissing(entry) && !failedThumbs.value.has(entry.key) }
function thumbUrl(entry) { return agentThumbnailUrl(entry.assetId) }
function originalUrl(entry) { return agentOriginalUrl(entry.assetId) }
function entryName(entry) { return String(entry?.name || '原图') }
function markThumbFailed(key) {
  if (failedThumbs.value.has(key)) return
  const next = new Set(failedThumbs.value)
  next.add(key)
  failedThumbs.value = next
}
function previewLabel(entry, index) {
  const n = entry.ordinal || index + 1
  if (isMissing(entry)) return `图 ${n} 原件失效，无法预览`
  return `预览 图 ${n}：${entryName(entry)}`
}
function onItemFocusOut(key, event) {
  if (event?.currentTarget?.contains?.(event.relatedTarget)) return
  if (focusKey.value === key) focusKey.value = ''
}
function toggleLabel(entry, index) {
  const n = entry.ordinal || index + 1
  return isOmitted(entry) ? `恢复 图 ${n} 的引用` : `移除 图 ${n} 的引用`
}

// 点击缩略图只打开大图预览，不改变引用；只有独立的移除/恢复按钮才发 omit。
function openPreview(entry, index, event) {
  if (props.mode === 'new' || isMissing(entry)) return
  previewTrigger.value = event?.currentTarget || null
  previewFailed.value = false
  preview.value = {
    key: entry.key,
    name: `${entry.ordinal || index + 1} · ${entryName(entry)}`,
    url: originalUrl(entry),
  }
  nextTick(() => {
    const dialog = previewDialog.value
    if (dialog && !dialog.open) {
      try { dialog.showModal?.() } catch {}
    }
    previewClose.value?.focus?.({ preventScroll: true })
  })
}
function closePreview() {
  if (!preview.value) return
  const trigger = previewTrigger.value
  previewTrigger.value = null
  const dialog = previewDialog.value
  if (dialog?.open) {
    try { dialog.close?.() } catch {}
  }
  preview.value = null
  previewFailed.value = false
  nextTick(() => {
    if (trigger?.isConnected) trigger.focus?.({ preventScroll: true })
  })
}

function toggleMode(next) { emit('mode', props.mode === next ? '' : next) }

const activeEntry = computed(() => {
  const key = hoverKey.value || focusKey.value
  if (!key) return null
  const index = entries.value.findIndex(entry => entry.key === key)
  return index === -1 ? null : { entry: entries.value[index], index }
})

// ---- 四的澄清快照（未提供时整块不渲染） ----
const snapshot = computed(() => {
  const value = props.clarification
  if (!value || typeof value !== 'object') return null
  if (props.task?.id && value.taskId && value.taskId !== props.task.id) return null
  return value
})
const briefLabel = computed(() => snapshot.value ? '当前提议与未答项' : '')
const briefText = computed(() => {
  const value = snapshot.value
  if (!value) return ''
  const recognized = Number(value.recognizedCount)
  const requested = Number(value.requestedCount)
  const hasRecognized = Number.isSafeInteger(recognized) && recognized >= 0
  const hasRequested = Number.isSafeInteger(requested) && requested > 0
  if (hasRecognized && hasRequested) {
    const gap = requested > recognized ? `，还差 ${requested - recognized} 件` : ''
    return `已辨认 ${recognized} 件商品，目标 ${requested} 件${gap}`
  }
  if (hasRecognized) return `已辨认 ${recognized} 件商品`
  if (hasRequested) return `目标 ${requested} 件`
  return ''
})
const unansweredText = computed(() => {
  const list = snapshot.value?.unanswered
  if (!Array.isArray(list)) return []
  return list.map((item) => {
    if (typeof item === 'string') return item.trim()
    if (!item || typeof item !== 'object') return ''
    return String(item.label || '').trim()
  }).filter(Boolean)
})
const actionItems = computed(() => {
  const list = snapshot.value?.actions
  if (!Array.isArray(list)) return []
  return list.map((item) => {
    if (!item || typeof item !== 'object') return null
    const id = String(item.id || '').trim()
    const label = String(item.label || '').trim()
    if (!id || !label) return null
    const kind = id === 'accept-recognized' ? 'primary' : id === 'add-images' ? 'supplement' : ''
    return { id, label, kind, kindClass: kind ? `is-${kind}` : '', disabled: item.disabled === true, hint: String(item.hint || '') }
  }).filter(Boolean)
})
const supplementAction = computed(() => actionItems.value.find(item => item.id === 'add-images') || null)

function runAction(item) {
  const value = snapshot.value
  if (!value || !item || item.disabled) return
  if (item.id === 'change-count') {
    openCountEdit()
    return
  }
  cancelCount()
  emit('clarification-action', { taskId: value.taskId, proposalId: value.proposalId, action: item.id })
}
const countValid = computed(() => {
  const raw = String(countDraft.value).trim()
  if (!/^\d{1,4}$/.test(raw)) return false
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= 1 && n <= 9999
})
function openCountEdit() {
  const value = snapshot.value
  const seed = Number.isSafeInteger(Number(value?.requestedCount)) && Number(value?.requestedCount) > 0
    ? Number(value.requestedCount) : 1
  countDraft.value = String(seed)
  countEditing.value = true
  nextTick(() => {
    const input = countInput.value
    if (!input) return
    input.focus({ preventScroll: true })
    input.select?.()
  })
}
function cancelCount() {
  if (!countEditing.value) return
  countEditing.value = false
  const trigger = root.value?.querySelector('[data-agent-action="change-count"]')
  nextTick(() => trigger?.focus?.({ preventScroll: true }))
}
function confirmCount() {
  const value = snapshot.value
  if (!value || !countValid.value) return
  const count = Number(String(countDraft.value).trim())
  countEditing.value = false
  emit('clarification-action', { taskId: value.taskId, proposalId: value.proposalId, action: 'change-count', value: count })
}

const hintText = computed(() => {
  if (props.task?.needsActionReason === 'clarification' || props.clarification) return '模型遇到阻碍，正在等待你协助。请先回答上一条问题或完成所需操作；也可以调整下面的素材引用再继续。'
  if (props.hasExplicit) return '本轮新增和以上历史素材会一起提供给模型，由模型结合当前语义决定采用、替换或忽略；需要完全隔离时请选择「新任务」。'
  if (props.mode === 'new') return '开始新任务：不沿用以上原图；已添加的待发送附件保留。'
  if (props.mode === 'continue') return '继续任务：以上历史素材与本轮新增素材按顺序提供给模型判断。'
  return '历史素材会随对话供模型理解上下文；本轮新增素材单独标明，明确移除或选择新任务始终优先。'
})
const blockerTitle = computed(() => {
  if (props.task?.needsActionReason === 'clarification' || props.clarification) return '遇到阻碍 · 需要你操作'
  return '需要你确认'
})

function updateRailFade() {
  const el = rail.value
  if (!el) {
    canScrollLeft.value = false
    canScrollRight.value = false
    railScrolls.value = false
    return
  }
  const max = el.scrollWidth - el.clientWidth
  railScrolls.value = max > 2
  canScrollLeft.value = el.scrollLeft > 2
  canScrollRight.value = max - el.scrollLeft > 2
}

// 面板悬浮在输入区上方，不占输入框排版；同步高度给宿主作为对话末尾可视余量。
let panelObserver = null
let clearanceHost = null
function syncClearance() {
  const el = root.value
  const host = el?.closest?.('.ch-home, .global-assistant') || null
  if (clearanceHost && clearanceHost !== host) {
    clearanceHost.style.removeProperty('--agent-ctx-clearance')
    clearanceHost = null
  }
  if (!host || !el) return
  clearanceHost = host
  host.style.setProperty('--agent-ctx-clearance', `${Math.ceil(el.getBoundingClientRect().height)}px`)
}
function clearClearance() {
  if (clearanceHost) {
    clearanceHost.style.removeProperty('--agent-ctx-clearance')
    clearanceHost = null
  }
}

let railObserver = null
let resizeObserver = null
onMounted(() => {
  railObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(updateRailFade) : null
  if (railObserver && rail.value) railObserver.observe(rail.value)
  resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(syncClearance) : null
  if (resizeObserver && root.value) resizeObserver.observe(root.value)
  nextTick(() => { updateRailFade(); syncClearance() })
})
onBeforeUnmount(() => {
  railObserver?.disconnect(); railObserver = null
  resizeObserver?.disconnect(); resizeObserver = null
  clearClearance()
  preview.value = null
})

watch(() => props.task?.id, () => {
  collapsed.value = false
  countEditing.value = false
  preview.value = null
  previewTrigger.value = null
  hoverKey.value = ''
  focusKey.value = ''
  failedThumbs.value = new Set()
  nextTick(() => {
    if (railObserver && rail.value) railObserver.observe(rail.value)
    if (rail.value) rail.value.scrollLeft = 0
    updateRailFade()
    syncClearance()
  })
})
watch(() => props.task, (next) => { if (!next) { clearClearance(); preview.value = null } }, { flush: 'post' })
watch([() => entries.value.length, collapsed, () => actionItems.value.length, () => briefText.value, () => unansweredText.value.length], () => nextTick(() => {
  updateRailFade()
  syncClearance()
}), { flush: 'post' })
</script>
<style scoped>
.agent-ctx {
  --ac-bg: var(--ch-card, var(--ui-surface-raised, #242527));
  --ac-border: var(--ch-card-border, color-mix(in srgb, currentColor 16%, transparent));
  --ac-text: var(--ch-text, var(--ui-text, #f3f5f8));
  --ac-muted: var(--ch-muted, var(--ui-muted, #a4adbb));
  --ac-accent: var(--ch-accent, var(--ui-action, #6f9dff));
  --ac-chip: var(--ch-chip, color-mix(in srgb, var(--ac-text) 7%, transparent));
  --ac-chip-hover: var(--ch-chip-hover, color-mix(in srgb, var(--ac-text) 13%, transparent));
  --ac-selected: var(--ch-selected, color-mix(in srgb, var(--ac-accent) 16%, transparent));
  --ac-shadow: var(--ch-shadow, 0 16px 40px rgb(0 0 0 / .34));
  position: absolute;
  z-index: 30;
  left: 0;
  bottom: calc(100% + 10px);
  width: min(640px, 100%);
  max-width: calc(100vw - 20px);
  color: var(--ac-text);
  font: inherit;
  text-align: start;
}
.agent-ctx *,
.agent-ctx *::before,
.agent-ctx *::after { box-sizing: border-box; }

.agent-ctx-panel {
  display: grid;
  gap: 10px;
  padding: 13px 16px 12px;
  border: 1px solid var(--ac-border);
  border-radius: 20px;
  background: var(--ac-bg);
  box-shadow: var(--ac-shadow);
  color: var(--ac-text);
  max-height: min(380px, 62vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}

.agent-ctx-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.agent-ctx-title { font-size: 13px; font-weight: 600; line-height: 1.4; letter-spacing: .01em; }
.agent-ctx-count { color: var(--ac-muted); font-size: 12px; line-height: 1.4; font-variant-numeric: tabular-nums; }
.agent-ctx-collapse {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-inline-start: auto;
  min-height: 26px;
  padding: 2px 8px 2px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ac-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.agent-ctx-collapse:hover { background: var(--ac-chip-hover); color: var(--ac-text); }
.agent-ctx-chevron { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }

.agent-ctx-rail-wrap { position: relative; min-width: 0; }
.agent-ctx-rail-wrap::before,
.agent-ctx-rail-wrap::after {
  content: '';
  position: absolute;
  z-index: 4;
  top: 0;
  bottom: 6px;
  width: 26px;
  opacity: 0;
  pointer-events: none;
  transition: opacity .14s ease;
}
.agent-ctx-rail-wrap::before { left: 0; background: linear-gradient(to right, var(--ac-bg), transparent); }
.agent-ctx-rail-wrap::after { right: 0; background: linear-gradient(to left, var(--ac-bg), transparent); }
.agent-ctx-rail-wrap.can-left::before { opacity: 1; }
.agent-ctx-rail-wrap.can-right::after { opacity: 1; }
.agent-ctx-rail {
  display: flex;
  gap: 8px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 2px 1px 4px;
  scroll-snap-type: x proximity;
  scrollbar-width: thin;
  scrollbar-color: var(--ac-chip-hover) transparent;
}
.agent-ctx-rail::-webkit-scrollbar { height: 6px; }
.agent-ctx-rail::-webkit-scrollbar-thumb { border-radius: 99px; background: var(--ac-chip-hover); }

.agent-ctx-item {
  position: relative;
  flex: none;
  width: 56px;
  height: 56px;
  scroll-snap-align: start;
}
.agent-ctx-thumb {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 1px solid var(--ac-border);
  border-radius: 13px;
  background: var(--ac-chip);
  color: var(--ac-muted);
  overflow: hidden;
  cursor: zoom-in;
  transition: border-color .14s ease, opacity .14s ease;
}
.agent-ctx-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.agent-ctx-thumb-fallback { position: absolute; inset: 18px; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.agent-ctx-thumb:hover:not(:disabled),
.agent-ctx-item:hover .agent-ctx-thumb:not(:disabled),
.agent-ctx-item:focus-within .agent-ctx-thumb:not(:disabled) { border-color: color-mix(in srgb, var(--ac-accent) 55%, var(--ac-border)); }
.agent-ctx-thumb:disabled { opacity: .42; cursor: default; }
.agent-ctx-thumb:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 2px; z-index: 2; }

.agent-ctx-missing {
  position: absolute;
  left: 4px;
  bottom: 4px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--ac-bg);
  color: var(--ac-danger, #ff9a92);
  font-size: 10px;
  line-height: 1.35;
  box-shadow: inset 0 0 0 1px currentColor;
}

/* 独立的移除/恢复按钮：唯一触发 omit 的控件，可 Tab 聚焦、Enter/Space 激活。 */
.agent-ctx-toggle {
  position: absolute;
  z-index: 3;
  top: -5px;
  right: -5px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--ac-border);
  border-radius: 50%;
  background: var(--ac-bg);
  color: var(--ac-muted);
  cursor: pointer;
  box-shadow: 0 1px 4px rgb(0 0 0 / .28);
  opacity: .86;
  transition: background-color .14s ease, color .14s ease, border-color .14s ease, opacity .14s ease;
}
.agent-ctx-item:hover .agent-ctx-toggle,
.agent-ctx-item.is-omitted .agent-ctx-toggle,
.agent-ctx-toggle:focus-visible { opacity: 1; }
.agent-ctx-toggle svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.agent-ctx-toggle:hover:not(:disabled) { background: var(--ac-chip-hover); color: var(--ac-text); border-color: color-mix(in srgb, var(--ac-text) 40%, transparent); }
.agent-ctx-toggle[aria-pressed="false"] {
  background: var(--ac-bg);
  border-color: color-mix(in srgb, var(--ac-accent) 62%, transparent);
  color: var(--ac-accent);
}
.agent-ctx-toggle:disabled { opacity: .4; cursor: default; }
.agent-ctx-toggle:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 2px; }

.agent-ctx-item.is-omitted .agent-ctx-thumb { border-style: dashed; }
.agent-ctx-item.is-omitted .agent-ctx-thumb img,
.agent-ctx-item.is-omitted .agent-ctx-thumb-fallback { opacity: .34; filter: grayscale(1); }
.agent-ctx-item.is-missing .agent-ctx-thumb { background: var(--ac-chip); }

.agent-ctx-rail-hint {
  margin: -4px 0 0;
  min-height: 16px;
  color: var(--ac-muted);
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color .14s ease;
}
.agent-ctx-rail-hint.is-name { color: var(--ac-text); font-weight: 500; }

.agent-ctx-brief {
  display: grid;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 11px;
  background: var(--ac-chip);
  font-size: 12px;
  line-height: 1.5;
}
.agent-ctx-proposal,
.agent-ctx-unanswered { margin: 0; padding: 0; list-style: none; }
.agent-ctx-proposal,
.agent-ctx-unanswered li { display: flex; align-items: baseline; gap: 8px; }
.agent-ctx-proposal span,
.agent-ctx-unanswered span { flex: none; color: var(--ac-muted); font-size: 11px; }
.agent-ctx-unanswered li + li { margin-top: 3px; }

.agent-ctx-quick { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.agent-ctx-quick-label { flex: none; color: var(--ac-muted); font-size: 11px; line-height: 1.4; margin-inline-end: 2px; }
.agent-ctx-quick-chip {
  min-height: 28px;
  padding: 3px 11px;
  border: 1px solid var(--ac-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ac-text);
  font: inherit;
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color .14s ease, border-color .14s ease;
}
.agent-ctx-quick-chip:hover:not(:disabled) { background: var(--ac-chip-hover); }
.agent-ctx-quick-chip.is-primary { border-color: color-mix(in srgb, var(--ac-accent) 60%, transparent); background: color-mix(in srgb, var(--ac-accent) 14%, transparent); font-weight: 600; }
.agent-ctx-quick-chip.is-supplement { border-style: dashed; }
.agent-ctx-quick-chip[aria-pressed="true"] { border-color: var(--ac-accent); background: var(--ac-selected); }
.agent-ctx-quick-chip:disabled { opacity: .45; cursor: default; }
.agent-ctx-quick-chip:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 2px; }

.agent-ctx-count-edit {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--ac-text);
  font-size: 12px;
}
.agent-ctx-count-edit label { color: var(--ac-muted); font-size: 11px; }
.agent-ctx-count-edit input {
  width: 68px;
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid var(--ac-border);
  border-radius: 8px;
  background: var(--ac-chip);
  color: var(--ac-text);
  font: inherit;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.agent-ctx-count-edit input:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 1px; }
.agent-ctx-count-edit input[aria-invalid="true"] { border-color: var(--ac-danger, #ff9a92); }
.agent-ctx-count-unit { color: var(--ac-muted); font-size: 11px; }
.agent-ctx-count-confirm,
.agent-ctx-count-cancel {
  min-height: 28px;
  padding: 3px 11px;
  border-radius: 999px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.agent-ctx-count-confirm { border: 1px solid var(--ac-accent); background: var(--ac-selected); color: var(--ac-text); font-weight: 600; }
.agent-ctx-count-confirm:disabled { opacity: .45; cursor: default; }
.agent-ctx-count-cancel { border: 1px solid var(--ac-border); background: transparent; color: var(--ac-muted); }
.agent-ctx-count-cancel:hover { background: var(--ac-chip-hover); color: var(--ac-text); }
.agent-ctx-count-error { flex-basis: 100%; color: var(--ac-danger, #ff9a92); font-size: 11px; }

.agent-ctx-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-width: 0; }
.agent-ctx-modes { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.agent-ctx-mode {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 12px;
  border: 1px solid var(--ac-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ac-text);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .14s ease, border-color .14s ease, color .14s ease;
}
.agent-ctx-mode.is-continue {
  border-color: color-mix(in srgb, var(--ac-accent) 52%, transparent);
  background: color-mix(in srgb, var(--ac-accent) 11%, transparent);
  color: color-mix(in srgb, var(--ac-accent) 88%, var(--ac-text));
  font-weight: 600;
}
.agent-ctx-mode.is-continue:hover { background: color-mix(in srgb, var(--ac-accent) 18%, transparent); }
.agent-ctx-mode.is-new:hover { background: var(--ac-chip-hover); }
.agent-ctx-mode[aria-pressed="true"] {
  border-color: var(--ac-accent);
  background: var(--ac-selected);
  color: var(--ac-text);
  font-weight: 600;
}
.agent-ctx-mode.is-continue[aria-pressed="true"] { background: color-mix(in srgb, var(--ac-accent) 22%, transparent); color: var(--ac-text); }
.agent-ctx-mode:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 2px; }
.agent-ctx-check { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }

.agent-ctx-hint { flex: 1 1 220px; min-width: 0; margin: 0; color: var(--ac-muted); font-size: 11.5px; line-height: 1.5; }

.agent-ctx-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  padding: 3px;
  border: 1px solid var(--ac-border);
  border-radius: 999px;
  background: var(--ac-bg);
  box-shadow: var(--ac-shadow);
}
.agent-ctx-pill-main {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  min-height: 30px;
  padding: 3px 9px 3px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ac-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.agent-ctx-pill-main:hover { background: var(--ac-chip-hover); }
.agent-ctx-pill-main:focus-visible,
.agent-ctx-pill-add:focus-visible { outline: 2px solid var(--ac-accent); outline-offset: 1px; }
.agent-ctx-pill-icon { display: grid; place-items: center; width: 20px; height: 20px; flex: none; border-radius: 7px; background: var(--ac-selected); color: var(--ac-accent); }
.agent-ctx-pill-icon svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; }
.agent-ctx-pill-label { font-weight: 600; white-space: nowrap; }
.agent-ctx-pill-count { color: var(--ac-muted); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.agent-ctx-pill-main .agent-ctx-chevron { color: var(--ac-muted); }
.agent-ctx-pill-add {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 2px 10px 2px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ac-muted);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.agent-ctx-pill-add:hover { background: var(--ac-chip-hover); color: var(--ac-text); }
.agent-ctx-pill-add svg { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }

/* 原图预览（原生模态 dialog 置顶层，Teleport 到 body，避免被宿主裁切/遮挡；固定深色灯箱适配浅深主题） */
body .agent-ctx-preview {
  margin: auto;
  padding: 0;
  border: 0;
  max-width: none;
  max-height: none;
  width: fit-content;
  height: fit-content;
  background: transparent;
  color: #f3f5f8;
  overflow: visible;
}
body .agent-ctx-preview::backdrop { background: rgb(6 8 12 / .78); }
.agent-ctx-preview {
  color: #f3f5f8;
  font: 400 13px/1.5 "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", system-ui, sans-serif;
}
.agent-ctx-preview *,
.agent-ctx-preview *::before,
.agent-ctx-preview *::after { box-sizing: border-box; }
.agent-ctx-preview-panel {
  display: flex;
  flex-direction: column;
  max-width: min(1180px, calc(100vw - 40px));
  max-height: calc(100dvh - 40px);
  border: 1px solid rgb(255 255 255 / .14);
  border-radius: 18px;
  background: #17191d;
  box-shadow: 0 24px 80px rgb(0 0 0 / .55);
  overflow: hidden;
}
.agent-ctx-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  padding: 10px 10px 10px 16px;
  border-bottom: 1px solid rgb(255 255 255 / .09);
}
.agent-ctx-preview-head strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: .01em;
}
.agent-ctx-preview-close {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #b7c0cf;
  cursor: pointer;
}
.agent-ctx-preview-close:hover { background: rgb(255 255 255 / .1); color: #fff; }
.agent-ctx-preview-close:focus-visible { outline: 2px solid #8ab0ff; outline-offset: 1px; }
.agent-ctx-preview-body { display: grid; place-items: center; min-height: 0; padding: 12px; background: #0b0d12; overflow: auto; }
.agent-ctx-preview-body img {
  display: block;
  max-width: min(1120px, calc(100vw - 66px));
  max-height: calc(100dvh - 132px);
  object-fit: contain;
  border-radius: 10px;
}
.agent-ctx-preview-error { margin: 8px 0 0; color: #ff9a92; font-size: 12px; }

@media (max-width: 760px) {
  .agent-ctx { width: 100%; bottom: calc(100% + 8px); }
  .agent-ctx-panel { padding: 11px 12px 10px; border-radius: 18px; gap: 8px; }
  .agent-ctx-item { width: 48px; height: 48px; }
  .agent-ctx-thumb { border-radius: 11px; }
  .agent-ctx-thumb-fallback { inset: 14px; width: 20px; height: 20px; }
  .agent-ctx-toggle { top: -4px; right: -4px; }
  .agent-ctx-mode { min-height: 30px; padding-inline: 10px; }
  .agent-ctx-hint { flex-basis: 100%; }
  .agent-ctx-pill-count { display: none; }
  .agent-ctx-preview-panel { max-width: calc(100vw - 20px); max-height: calc(100dvh - 20px); }
  .agent-ctx-preview-body img { max-width: calc(100vw - 40px); max-height: calc(100dvh - 110px); }
}
@media (max-height: 560px) {
  .agent-ctx-panel { max-height: min(300px, 68vh); gap: 7px; padding-block: 9px; }
  .agent-ctx-item { width: 44px; height: 44px; }
  .agent-ctx-thumb-fallback { inset: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .agent-ctx *, .agent-ctx *::before, .agent-ctx *::after { transition: none !important; animation: none !important; }
}
</style>
