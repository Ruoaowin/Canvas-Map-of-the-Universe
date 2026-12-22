<!--
Adapted from DEEIX-Chat, Copyright 2026 DEEIX-AI, under Apache-2.0.
Source: https://github.com/DEEIX-AI/DEEIX-Chat/blob/d4724833447e36f073b833d36acf783f44c60fb3/frontend/features/chat/components/message/message-bot.tsx
Disclosure: https://github.com/DEEIX-AI/DEEIX-Chat/blob/d4724833447e36f073b833d36acf783f44c60fb3/frontend/shared/hooks/use-auto-expand-disclosure.ts
License: https://www.apache.org/licenses/LICENSE-2.0
Changes: Vue SFC adaptation with host-rendered content/cards, semantic colors,
manual disclosure persistence, and parent-owned copy/retry actions.
-->
<script setup>
import { computed, ref, useId, watch } from 'vue'
import ExecutionSteps from './ExecutionSteps.vue'
import { hasThinkingStep } from '../../utils/chat-workflow.js'

defineOptions({ name: 'AssistantMessage', inheritAttrs: false })

const props = defineProps({
  message: { type: Object, required: true },
  streaming: { type: Boolean, default: false },
  branchable: Boolean,
  canRetry: { type: Boolean, default: false },
  copied: { type: Boolean, default: false },
  copyBusy: { type: Boolean, default: false },
  canLocateWorkflow: Boolean,
})
const emit = defineEmits(['branch','copy', 'retry', 'locate-workflow'])

const disclosureId = `deeix-thinking-${useId()}`
const thinkingOpen = ref(false)
let manuallyChanged = false
let autoCollapsed = false

const textValue = value => typeof value === 'string' ? value : ''
const content = computed(() => textValue(props.message.c))
const thinking = computed(() => textValue(props.message.thinking))
const hasContent = computed(() => Boolean(content.value.trim()))
const hasThinking = computed(() => Boolean(thinking.value.trim()))
const generationOnly = computed(() => Boolean(props.message.generation?.chatOnly))
const showContent = computed(() => hasContent.value && !generationOnly.value)
const cancelled = computed(() => props.message.status === 'cancelled')
const errorText = computed(() => (
  textValue(props.message.error) || textValue(props.message.error?.message)
).trim())
const errorCode = computed(() => String(props.message.errorCode || props.message.error?.code || '').trim())
const errorDetail = computed(() => String(props.message.errorDetail || props.message.error?.detail || '').trim())
const errorCopyText = computed(() => [errorCode.value, errorText.value, errorDetail.value].filter(Boolean).join('\n'))
const errorCopied = ref(false)
async function copyError() {
  try {
    const bridge = window.walangxDesktop
    const done = bridge?.copyText ? await bridge.copyText(errorCopyText.value) : null
    if (!done?.ok) await navigator.clipboard.writeText(errorCopyText.value)
    errorCopied.value = true
    setTimeout(() => { errorCopied.value = false }, 1600)
  } catch { errorCopied.value = false }
}
const failed = computed(() => !cancelled.value && (
  props.message.status === 'failed'
  || props.message.status === 'error'
  || Boolean(errorText.value)
))
const activeStreaming = computed(() => props.streaming && !failed.value && !cancelled.value)
const showSkeleton = computed(() => activeStreaming.value && !generationOnly.value && !hasContent.value && !hasThinking.value)
const activityLabel = computed(() => textValue(props.message.activity).trim() || '正在准备回复')
const thinkingLabel = computed(() => activeStreaming.value && !hasContent.value ? '正在思考' : '思考轨迹')
const showActions = computed(() => !props.streaming && !generationOnly.value && (hasContent.value || props.canRetry))
const copyLabel = computed(() => props.copyBusy ? '正在复制' : props.copied ? '已复制' : '复制回复')

watch(
  [() => props.message.id, activeStreaming, hasContent, hasThinking],
  ([id, active, bodyReady, traceReady], previous = []) => {
    const newCycle = id !== previous[0] || (active && !previous[1])
    if (newCycle) {
      manuallyChanged = false
      autoCollapsed = bodyReady
      thinkingOpen.value = active && traceReady && !bodyReady
    }
    if (manuallyChanged) return
    // Collapse only once when body content arrives; later tokens keep manual choices.
    if (bodyReady && !autoCollapsed) {
      thinkingOpen.value = false
      autoCollapsed = true
    } else if (active && traceReady && !bodyReady && !autoCollapsed) {
      thinkingOpen.value = true
    }
  },
  { immediate: true },
)

function toggleThinking() {
  manuallyChanged = true
  thinkingOpen.value = !thinkingOpen.value
}

function copyMessage() {
  if (!props.streaming && hasContent.value && !props.copyBusy) emit('copy', props.message)
}

function retryMessage() {
  if (!props.streaming && props.canRetry) emit('retry', props.message)
}
</script>

<template>
  <article class="deeix-assistant-message" aria-label="助手回复" :aria-busy="activeStreaming" v-bind="$attrs">
    <section v-if="hasThinking && !generationOnly && !hasThinkingStep(message)" class="deeix-assistant-message__thinking">
      <button
        :id="`${disclosureId}-trigger`"
        class="deeix-assistant-message__disclosure"
        type="button"
        :aria-expanded="thinkingOpen"
        :aria-controls="disclosureId"
        @click="toggleThinking"
      >
        <svg
          class="deeix-assistant-message__chevron"
          :class="{ 'deeix-assistant-message__chevron--open': thinkingOpen }"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          focusable="false"
        ><path d="m9 6 6 6-6 6" /></svg>
        <span>{{ thinkingLabel }}</span>
        <span v-if="activeStreaming && !hasContent" class="deeix-assistant-message__thinking-dot" aria-hidden="true" />
      </button>
      <div
        v-show="thinkingOpen"
        :id="disclosureId"
        class="deeix-assistant-message__trace"
        role="region"
        :aria-labelledby="`${disclosureId}-trigger`"
      >{{ thinking }}</div>
    </section>

    <ExecutionSteps :message="message" :streaming="activeStreaming" :can-locate="canLocateWorkflow" @locate="emit('locate-workflow', message)" />

    <div v-if="showSkeleton" class="deeix-assistant-message__pending" role="status" aria-live="polite">
      <span class="deeix-assistant-message__sr-only">{{ activityLabel }}</span>
      <div class="deeix-assistant-message__skeleton" aria-hidden="true">
        <span /><span /><span /><span />
      </div>
    </div>

    <div v-if="showContent" class="deeix-assistant-message__content">
      <slot :message="message" :streaming="activeStreaming" />
    </div>

    <div v-if="failed" class="deeix-assistant-message__alert" role="alert">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9" /><path d="M12 8v4m0 4h.01" />
      </svg>
      <div>
        <p class="deeix-assistant-message__alert-title">{{ showContent ? '回复中断，已保留收到的内容' : '回复未完成' }}</p>
        <p v-if="errorText" class="deeix-assistant-message__alert-detail">{{ errorText }}</p>
        <div v-if="errorCode || errorDetail" class="deeix-assistant-message__alert-meta">
          <div class="deeix-assistant-message__alert-meta-head">
            <code v-if="errorCode" class="deeix-assistant-message__alert-code" data-error-code>{{ errorCode }}</code>
            <button v-if="errorCopyText" type="button" class="deeix-assistant-message__alert-copy" data-error-copy @click="copyError">{{ errorCopied ? '已复制' : '复制报错' }}</button>
          </div>
          <span v-if="errorDetail" class="deeix-assistant-message__alert-upstream" data-error-detail>{{ errorDetail }}</span>
        </div>
      </div>
    </div>
    <p v-else-if="cancelled" class="deeix-assistant-message__stopped" role="status">已停止</p>

    <div v-if="$slots.cards" class="deeix-assistant-message__cards">
      <slot name="cards" :message="message" :streaming="activeStreaming" />
    </div>

    <div v-if="showActions" class="deeix-assistant-message__actions" role="group" aria-label="回复操作">
      <button
        v-if="hasContent"
        class="deeix-assistant-message__action"
        type="button"
        :title="copyLabel"
        :aria-label="copyLabel"
        :aria-busy="copyBusy"
        :disabled="copyBusy"
        @click="copyMessage"
      >
        <svg v-if="copyBusy" class="deeix-assistant-message__spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M20 12a8 8 0 1 1-8-8" />
        </svg>
        <svg v-else-if="copied" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m5 12 4 4L19 6" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4" />
        </svg>
      </button>
      <button v-if="branchable && hasContent" class="deeix-assistant-message__action" type="button" title="从这里新建分支" aria-label="从这里新建分支" @click="emit('branch', message)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 8v8m0-4c8 0 12 0 12-4"/><circle cx="6" cy="5" r="3"/><circle cx="18" cy="5" r="3"/><circle cx="6" cy="19" r="3"/></svg>
      </button>
      <button v-if="canRetry" class="deeix-assistant-message__action" type="button" title="重试回复" aria-label="重试回复" @click="retryMessage">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7" />
        </svg>
      </button>
      <span class="deeix-assistant-message__sr-only" role="status" aria-live="polite">{{ copyBusy ? '正在复制' : copied ? '已复制' : '' }}</span>
    </div>
  </article>
</template>

<style scoped>
:where(.deeix-assistant-message) {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: 100%;
  min-width: 0;
  color: var(--ui-text);
  font: inherit;
  overflow-wrap: anywhere;
}
.deeix-assistant-message__thinking { min-width: 0; margin-bottom: 12px; }
.deeix-assistant-message__disclosure {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 2px 4px 2px 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ui-muted);
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
  cursor: pointer;
}
.deeix-assistant-message__disclosure:hover { color: var(--ui-text); }
.deeix-assistant-message__chevron { width: 14px; height: 14px; flex-shrink: 0; transition: transform 160ms ease; }
.deeix-assistant-message__chevron--open { transform: rotate(90deg); }
.deeix-assistant-message__thinking-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--ui-muted); animation: deeix-message-pulse 1.6s ease-in-out infinite; }
.deeix-assistant-message__trace {
  margin: 6px 0 2px 7px;
  padding: 0 0 0 14px;
  border-left: 1px solid color-mix(in srgb, var(--ui-muted) 28%, transparent);
  color: var(--ui-muted);
  font-size: 13px;
  line-height: 1.85;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.deeix-assistant-message__pending { width: 100%; }
.deeix-assistant-message__skeleton { display: flex; flex-direction: column; gap: 10px; width: 100%; max-width: 680px; padding-top: 4px; }
.deeix-assistant-message__skeleton span { display: block; height: 16px; border-radius: 999px; background: color-mix(in srgb, var(--ui-muted) 18%, var(--ui-surface)); animation: deeix-message-pulse 1.6s ease-in-out infinite; }
.deeix-assistant-message__skeleton span:nth-child(1) { width: 72%; }
.deeix-assistant-message__skeleton span:nth-child(2) { width: 96%; }
.deeix-assistant-message__skeleton span:nth-child(3) { width: 88%; }
.deeix-assistant-message__skeleton span:nth-child(4) { width: 64%; }
.deeix-assistant-message__content { width: 100%; min-width: 0; font-size: 15px; line-height: 2; overflow-wrap: anywhere; }
.deeix-assistant-message__alert { display: flex; align-items: flex-start; gap: 8px; min-width: 0; margin-top: 12px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--ui-muted) 24%, transparent); border-radius: 8px; background: var(--ui-surface); color: var(--ui-text); font-size: 13px; line-height: 1.65; }
.deeix-assistant-message__alert > svg { flex-shrink: 0; width: 16px; height: 16px; margin-top: 3px; color: var(--ui-muted); }
.deeix-assistant-message__alert > div { min-width: 0; }
.deeix-assistant-message__alert-title { margin: 0; font-weight: 500; }
.deeix-assistant-message__alert-detail { margin: 3px 0 0; color: var(--ui-muted); white-space: pre-wrap; }
.deeix-assistant-message__alert-meta { display: grid; gap: 6px; margin-top: 8px; min-width: 0; }
.deeix-assistant-message__alert-meta-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.deeix-assistant-message__alert-code { flex: 0 1 auto; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 7px; border-radius: 5px; background: color-mix(in srgb, currentColor 13%, transparent); color: inherit; font: 600 10.5px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: .02em; }
.deeix-assistant-message__alert-upstream { display: block; min-width: 0; max-height: 120px; overflow: auto; padding: 5px 8px; border-radius: 6px; background: color-mix(in srgb, currentColor 7%, transparent); color: inherit; opacity: .8; font: 400 10.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.deeix-assistant-message__alert-copy { flex: none; padding: 2px 8px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 6px; background: transparent; color: inherit; opacity: .7; font: inherit; font-size: 10.5px; cursor: pointer; }
.deeix-assistant-message__alert-copy:hover { opacity: 1; }
.deeix-assistant-message__stopped { margin: 10px 0 0; color: var(--ui-muted); font-size: 13px; line-height: 1.65; }
.deeix-assistant-message__cards { min-width: 0; }
.deeix-assistant-message__actions { display: flex; align-items: center; gap: 3px; min-height: 28px; margin-top: 8px; }
.deeix-assistant-message__action { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 5px; border: 0; border-radius: 6px; background: transparent; color: var(--ui-muted); cursor: pointer; transition: color 120ms ease, background-color 120ms ease; }
.deeix-assistant-message__action > svg { width: 16px; height: 16px; }
.deeix-assistant-message__action:hover:not(:disabled) { color: var(--ui-text); background: color-mix(in srgb, var(--ui-muted) 12%, transparent); }
.deeix-assistant-message__action:disabled { opacity: .6; cursor: progress; }
.deeix-assistant-message__disclosure:focus-visible,
.deeix-assistant-message__action:focus-visible { outline: 2px solid var(--ui-action); outline-offset: 3px; }
.deeix-assistant-message__spinner { animation: deeix-message-spin 900ms linear infinite; }
.deeix-assistant-message__sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
@keyframes deeix-message-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
@keyframes deeix-message-spin { to { transform: rotate(360deg); } }
@media (pointer: coarse) {
  .deeix-assistant-message__action { width: 36px; height: 36px; }
  .deeix-assistant-message__disclosure { min-height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .deeix-assistant-message__chevron,
  .deeix-assistant-message__action { transition: none; }
  .deeix-assistant-message__thinking-dot,
  .deeix-assistant-message__skeleton span,
  .deeix-assistant-message__spinner { animation: none; }
}
</style>
