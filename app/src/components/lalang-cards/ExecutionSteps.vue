<script setup>
import { computed, ref, useId, watch } from 'vue'
import { taskExecutionRows } from '../../utils/chat-workflow.js'
import { isEnglishOnlySummary, normalizeExecutionSummary } from '../../utils/execution-summary.js'
import { replyToolsDefaultCollapsed, setReplyToolsDefaultCollapsed, shouldShowReplyTools } from '../../utils/reply-tool-disclosure.js'
const props = defineProps({ message: { type: Object, required: true }, streaming: Boolean, canLocate: Boolean })
defineEmits(['locate'])
const steps = computed(() => taskExecutionRows(props.message, props.streaming).map(step => {
  if (step.id !== 'thinking') return step.status==='failed' && step.detail===props.message.c ? {...step,detail:''} : step
  const detail = normalizeExecutionSummary(step.detail), folded = isEnglishOnlySummary(detail)
  return { ...step, detail, folded, ...(folded ? { title: '模型英文摘要（原文）', sourceLabel: '' } : {}) }
}))
const toolCount = computed(() => steps.value.filter(step => step.id !== 'thinking').length)
const progress = computed(()=>{
  if(!props.streaming || !steps.value.some(s=>s.folded))return ''
  const running=steps.value.findLast(s=>s.id!=='thinking' && s.status==='running')
  return running ? `正在${running.title}…` : '正在等待模型响应…'
})
const active = computed(() => props.streaming || steps.value.some(step => ['running', 'queued', 'confirmation_required'].includes(step.status)))
const manualOpen = ref(null)
const manualSummaryOpen = ref(null)
const groupId = `reply-tools-${useId()}`
const trigger = ref(null)
const panel = ref(null)
const open = computed(() => !toolCount.value || shouldShowReplyTools(active.value, manualOpen.value, replyToolsDefaultCollapsed.value))
const issues = computed(() => steps.value.filter(step => step.id !== 'thinking' && ['failed', 'partial', 'cancelled', 'interrupted'].includes(step.status)))
watch(() => props.message.id, () => { manualOpen.value = manualSummaryOpen.value = null })
watch(open, shown => {
  if (!shown && panel.value?.contains(document.activeElement)) trigger.value?.focus({ preventScroll: true })
}, { flush: 'pre' })
function summaryOpen(step) {
  return step.id === 'thinking' ? (manualSummaryOpen.value ?? (step.folded ? false : step.status === 'running')) : undefined
}
function toggleStep(event, step) {
  if (step.id === 'thinking') {
    event.preventDefault()
    manualSummaryOpen.value = !summaryOpen(step)
    return
  }
  if (event.type !== 'keydown') return // Native summary click.
  const detail = event.currentTarget.parentElement
  detail.open = !detail.open
}
const labels = { queued: '排队中', running: '进行中', confirmation_required: '待确认', completed: '完成', partial: '部分完成', failed: '失败', cancelled: '已取消', interrupted: '中断' }
function statusText(step) {
  if (step.id === 'analyze' && step.status === 'running' && props.streaming && !props.message.c && !steps.value.some(s => s.id === 'thinking')) return '思考中…'
  return labels[step.status] || step.status
}
</script>

<template>
  <section v-if="steps.length" class="execution-steps" aria-label="任务编排">
    <div v-if="progress" role="status" class="step-detail">{{ progress }}</div>
    <div v-show="!active && toolCount" class="tools-header">
      <button :id="`${groupId}-trigger`" ref="trigger" class="tools-trigger" type="button" :aria-expanded="open" :aria-controls="groupId" @click="manualOpen = !open">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L4 17a2.1 2.1 0 0 0 3 3l4.9-4.9a4.5 4.5 0 0 0 5.8-5.8L15 12l-3-3 2.7-2.7Z"/></svg>
        <span>工具调用</span><span class="tools-count">{{ toolCount }} 项</span>
        <svg class="tools-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <label class="tools-preference" title="默认折叠已完成回复的工具调用，不更改手动展开或收起的回复">
        <input type="checkbox" :checked="replyToolsDefaultCollapsed" aria-label="默认折叠工具调用" @change="setReplyToolsDefaultCollapsed($event.target.checked)" />
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8 2.5 2.5L12 5"/></svg>
      </label>
    </div>
    <ul v-if="!open && issues.length" class="tools-issues" aria-label="工具调用异常">
      <li v-for="step in issues" :key="step.id"><strong>{{ step.title }} · {{ labels[step.status] }}</strong><span v-if="step.detail">：{{ step.detail }}</span></li>
    </ul>
    <div v-show="open" :id="groupId" ref="panel" class="tools-panel" role="group" :aria-labelledby="active || !toolCount ? undefined : `${groupId}-trigger`" :aria-label="active ? '进行中的工具调用' : !toolCount ? '模型摘要' : undefined">
    <details v-for="step in steps" :key="step.id" class="execution-step" :open="summaryOpen(step)" :class="{ 'is-thinking': step.id === 'thinking' }">
      <summary :aria-expanded="summaryOpen(step)" @click="toggleStep($event, step)" @keydown.enter.stop.prevent="toggleStep($event, step)" @keydown.space.stop.prevent="toggleStep($event, step)">
        <svg v-if="step.id === 'thinking'" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17c0-3-4-3.4-4-8a7 7 0 0 1 14 0c0 4.6-4 5-4 8H9ZM9.5 20h5M11 22h2M9.5 9.5l2.5 2.4 2.5-2.4M12 12v5"/></svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L4 17a2.1 2.1 0 0 0 3 3l4.9-4.9a4.5 4.5 0 0 0 5.8-5.8L15 12l-3-3 2.7-2.7Z"/></svg>
        <span class="step-title">{{ step.title }}</span>
        <span class="step-status" :data-step-status="step.status" role="status">
          <svg v-if="step.status === 'completed'" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>{{ statusText(step) }}
        </span>
        <span v-if="step.sourceLabel" class="step-source">{{ step.sourceLabel }}</span>
        <svg class="step-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </summary>
      <div class="step-detail">
        <div v-if="step.id === 'thinking'" class="thinking-summary" role="region" :aria-label="step.sourceLabel || step.title" tabindex="0">{{ step.detail }}</div>
        <span v-else>{{ step.detail || labels[step.status] }}</span>
        <button v-if="(step.id === 'plan' || step.id.endsWith(':draft')) && canLocate" type="button" @click="$emit('locate')">查看画布节点</button>
      </div>
    </details>
    </div>
  </section>
</template>

<style scoped>
.execution-steps{display:grid;gap:8px;margin-block:12px;min-width:0;width:100%;max-width:520px;color:var(--ui-text,currentColor)}
.execution-step{min-width:0;border:1px solid color-mix(in srgb,currentColor 13%,transparent);border-radius:var(--ui-radius-sm,8px);background:color-mix(in srgb,currentColor 3%,transparent)}
summary{display:flex;align-items:center;gap:8px;min-height:44px;box-sizing:border-box;padding:8px 12px;list-style:none;cursor:pointer;font-size:13px;line-height:1.45;touch-action:manipulation;border-radius:inherit}
summary::-webkit-details-marker{display:none}
summary:hover{background:color-mix(in srgb,currentColor 5%,transparent)}
summary:focus-visible,button:focus-visible{outline:2px solid var(--ui-action,#568df4);outline-offset:2px}
svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}
.step-title{min-width:0;overflow-wrap:anywhere;font-weight:600}
.step-source{font-size:12px;color:var(--ui-muted,currentColor);overflow-wrap:anywhere}
.is-thinking .step-detail{grid-template-columns:minmax(0,1fr)}
.thinking-summary{box-sizing:border-box;width:100%;min-width:0;max-height:min(280px,40vh);overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.7;padding:2px 8px 2px 12px;border-inline-start:2px solid color-mix(in srgb,var(--ui-action,currentColor) 55%,transparent);user-select:text;cursor:text}
.thinking-summary:focus-visible{outline:2px solid var(--ui-action,#568df4);outline-offset:2px}
.step-status{display:inline-flex;align-items:center;gap:3px;flex:none;padding:2px 6px;border-radius:20px;background:color-mix(in srgb,currentColor 7%,transparent);font-size:11px;white-space:nowrap}
.step-status svg{width:12px;height:12px;color:var(--ui-success,currentColor)}
.step-chevron{width:13px;height:13px;margin-inline-start:auto}
[open] .step-chevron{transform:rotate(180deg)}
.step-detail{display:grid;justify-items:start;gap:8px;padding:0 12px 12px;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
button{font:inherit;min-height:28px;padding:0 8px;color:inherit;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:6px;background:transparent;cursor:pointer}
button:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
.tools-header,.tools-panel{min-width:0}
.tools-header{display:flex;align-items:center;gap:5px}
.tools-panel{display:grid;gap:8px}
.tools-trigger{display:inline-flex;align-items:center;gap:6px;min-height:36px;min-width:0;padding:5px 9px;font-size:13px;font-weight:650}
.tools-count{font-size:11px;font-weight:400;color:var(--ui-muted,currentColor);white-space:nowrap}
.tools-chevron{width:13px;height:13px}
.tools-trigger[aria-expanded='true'] .tools-chevron{transform:rotate(180deg)}
.tools-preference{display:grid;place-items:center;position:relative;flex:none;width:36px;height:36px;cursor:pointer}
.tools-preference input{appearance:none;position:absolute;inset:0;width:100%;height:100%;margin:0;border-radius:6px;cursor:pointer}
.tools-preference input:focus-visible{outline:2px solid var(--ui-action,#568df4);outline-offset:1px}
.tools-preference svg{width:19px;height:19px;border:1px solid var(--ui-muted,currentColor);border-radius:50%;pointer-events:none}
.tools-preference svg path{visibility:hidden}
.tools-preference input:checked + svg{border-color:var(--ui-action,currentColor);color:var(--ui-action,currentColor);background:color-mix(in srgb,currentColor 9%,transparent)}
.tools-preference input:checked + svg path{visibility:visible}
.tools-preference:hover svg{border-color:var(--ui-action,currentColor)}
.tools-issues{margin:0;padding-inline-start:23px;color:var(--ui-danger,currentColor);font-size:12px;overflow-wrap:anywhere}
</style>
