<!--
Adapted from DEEIX-Chat, Copyright 2026 DEEIX-AI, under Apache-2.0.
Source: https://github.com/DEEIX-AI/DEEIX-Chat/blob/d4724833447e36f073b833d36acf783f44c60fb3/frontend/features/chat/components/sections/chat-input.tsx
License: https://www.apache.org/licenses/LICENSE-2.0
Changes: Vue SFC adaptation of the compact icon row and send/queue/stop switch;
a separate stop control stays visible with a draft, and the parent owns cancellation.
-->
<script setup>
import { computed } from 'vue'

defineOptions({ name: 'ComposerActions', inheritAttrs: false })

const props = defineProps({
  busy: { type: Boolean, default: false },
  canSend: { type: Boolean, default: false },
  canStop: { type: Boolean, default: false },
  stopping: { type: Boolean, default: false },
  showAttach: { type: Boolean, default: true },
})
const emit = defineEmits(['send', 'stop', 'attach'])

const showStop = computed(() => props.busy || props.canStop || props.stopping)
const showSend = computed(() => props.canSend || !showStop.value)
const sendLabel = computed(() => props.busy ? '加入待发送' : '发送消息')

function send() {
  if (props.canSend) emit('send')
}

function stop() {
  // A click requests cancellation; only parent state can confirm its outcome.
  if (props.canStop && !props.stopping) emit('stop')
}
</script>

<template>
  <div class="deeix-composer-actions" role="group" aria-label="消息输入操作" v-bind="$attrs">
    <div class="deeix-composer-actions__tools">
      <button v-if="showAttach" class="deeix-composer-actions__button" type="button" aria-label="添加附件" title="添加附件" data-theme-control="composer" data-theme-part="附件" @click="emit('attach')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <slot name="tools" />
    </div>

    <slot name="middle" />

    <div class="deeix-composer-actions__submit" data-theme-control="composer" :data-theme-part="showStop ? '停止' : '发送'">
      <span v-if="stopping" class="deeix-composer-actions__status" role="status" aria-live="polite">正在请求停止</span>
      <button
        v-if="showStop"
        class="deeix-composer-actions__button deeix-composer-actions__stop"
        type="button"
        aria-label="停止回复"
        data-theme-control="composer"
        data-theme-part="停止"
        :title="stopping ? '正在请求停止' : '停止回复'"
        :aria-busy="stopping"
        :disabled="!canStop || stopping"
        @click="stop"
      >
        <svg v-if="stopping" class="deeix-composer-actions__spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M20 12a8 8 0 1 1-8-8" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" />
        </svg>
      </button>
      <button
        v-if="showSend"
        class="deeix-composer-actions__button deeix-composer-actions__send"
        type="button"
        :aria-label="sendLabel"
        data-theme-control="composer"
        data-theme-part="发送"
        :title="sendLabel"
        :disabled="!canSend"
        @click="send"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="m21 3-6.5 18-4-7.5L3 9.5 21 3Zm0 0L10.5 13.5" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
:where(.deeix-composer-actions) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
  padding-top: 8px;
  color: var(--ui-muted);
  font: inherit;
}
.deeix-composer-actions__tools,
.deeix-composer-actions__submit { display: flex; align-items: center; gap: var(--composer-control-gap, 4px); min-width: 0; }
.deeix-composer-actions__submit { justify-content: flex-end; margin-left: auto; }
.deeix-composer-actions__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  margin: 0;
  padding: 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ui-muted);
  font: inherit;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease;
}
.deeix-composer-actions__button > svg { display: block; width: 20px; height: 20px; }
.deeix-composer-actions__button:hover:not(:disabled) { color: var(--ui-text); background: color-mix(in srgb, var(--ui-muted) 12%, transparent); }
.deeix-composer-actions__button:focus-visible { outline: 2px solid var(--ui-action); outline-offset: 3px; }
.deeix-composer-actions__button:disabled { opacity: .4; cursor: default; }
.deeix-composer-actions__send:not(:disabled),
.deeix-composer-actions__stop:not(:disabled) { color: var(--ui-text); }
.deeix-composer-actions__button[aria-busy="true"] { cursor: progress; opacity: .7; }
.deeix-composer-actions__status { min-width: 0; color: var(--ui-muted); font-size: var(--ui-font-small, 12px); line-height: var(--ui-line-compact, 1.4); overflow-wrap: anywhere; }
.deeix-composer-actions__spinner { animation: deeix-composer-spin 900ms linear infinite; }
@keyframes deeix-composer-spin { to { transform: rotate(360deg); } }
@media (max-width: 639px) and (pointer: fine) {
  .deeix-composer-actions__button { width: 28px; height: 28px; padding: 4px; }
}
@media (pointer: coarse) {
  .deeix-composer-actions__button { width: 36px; height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .deeix-composer-actions__button { transition: none; }
  .deeix-composer-actions__spinner { animation: none; }
}
</style>
