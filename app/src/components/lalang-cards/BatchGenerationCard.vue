<template>
  <section v-if="isCurrentContext" class="generation-plan batch-card" aria-label="任务计划" :aria-busy="busy || switching || refreshing">
    <template v-if="batch">
    <header>
      <div class="batch-heading">
        <h3>任务计划</h3>
        <span>{{ batch.confirmedTargetCount }} 项<template v-if="waiting && batch.expectedOutputs > batch.confirmedTargetCount"> · 预计 {{ batch.expectedOutputs }} 个结果</template></span>
        <button v-if="batch.goal" type="button" class="batch-goal-toggle" :aria-expanded="goalOpen" :aria-controls="goalId" @click="goalOpen = !goalOpen">
          计划说明 <span class="batch-chevron" aria-hidden="true"></span>
        </button>
      </div>
      <button v-if="waiting" type="button" class="batch-confirm task-confirm" :disabled="busy || disabled || switching || refreshing" @click="mutate('confirm')">{{ busy ? '提交中…' : '确认生成' }}</button>
      <strong v-else>{{ stateLabel[batch.status] }}</strong>
    </header>
    <p v-if="batch.goal" v-show="goalOpen" :id="goalId" class="batch-goal">{{ batch.goal }}</p>
    <div v-if="!waiting && batch.status !== 'expired'" class="batch-progress" role="status"><progress :value="batch.progress" max="100" aria-label="总进度" /> {{ batch.fulfilled ?? batch.completed }}/{{ batch.confirmedTargetCount }} 项足额交付<template v-if="batch.expectedOutputs"> · 已取得 {{ batch.returnedOutputs }}/{{ batch.expectedOutputs }} 个结果</template><span v-if="batch.failed"> · {{ batch.failed }} 项失败</span></div>
    <p v-if="batch.acceptance?.status === 'ready'" class="batch-acceptance" role="status" aria-label="程序回执验收结果">{{ batch.acceptance.summary }}</p>
    <MediaModelPicker v-if="waiting" :plan-id="batch.batchProposalId" :api="api" :revision="batch.revision" :read-only="busy || disabled || refreshing" @switching="switching = $event" @updated="poll" />
    <p v-if="error" class="batch-error" role="alert">{{ error }}</p>
    <ol class="batch-grid">
      <li v-for="item in batch.items" :key="item.targetId" class="batch-item" :class="`is-${item.status}`">
        <details class="batch-prompt">
          <summary>
            <span class="batch-row">
              <strong>{{ item.title }}</strong>
              <span v-if="item.status !== 'confirmation_required' && item.status !== 'expired'" class="batch-state">{{ item.status === 'completed' && item.returnedOutputs < item.expectedOutputs ? `结果不足 ${item.returnedOutputs}/${item.expectedOutputs}` : stateLabel[item.status] }}<template v-if="item.progress && item.status !== 'completed'"> {{ item.progress }}%</template></span>
            </span>
            <span class="batch-meta">{{ taskFacts(item, !sharedModel) }}<span class="batch-prompt-label">提示词 <span class="batch-chevron" aria-hidden="true"></span></span></span>
          </summary>
          <p v-if="sharedModel" class="batch-bound">模型：{{ sharedModel }}</p>
          <p>{{ item.prompt }}</p>
        </details>
        <!-- Results are evidence attached to the receipt: render them immediately, not behind a toggle. -->
        <div v-if="item.outputs.length" class="batch-results" :class="{ 'is-multi': item.outputs.length > 1 }" :aria-label="`${item.title}的生成结果`">
          <button v-for="(output, index) in item.outputs" :key="output.id" type="button" class="batch-result" :aria-label="item.outputs.length > 1 ? `打开候选 ${index + 1}` : '打开结果'" :title="item.outputs.length > 1 ? `候选 ${index + 1}` : '打开结果'" @click="emit('open', output, $event.currentTarget)">
            <video v-if="isVideoOutput(item, output)" :src="output.url" muted playsinline preload="metadata" aria-hidden="true"></video>
            <svg v-else-if="output.mime === 'image/svg+xml'" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="16" rx="2.5" /><path d="m5 17 4-4 3 2.5 3.5-4L20 16M8 9h.01" /></svg>
            <img v-else :src="resultThumbnail(output)" alt="" loading="lazy" decoding="async" @error="fallbackResultImage($event, output)" />
            <span v-if="item.outputs.length > 1" aria-hidden="true">{{ index + 1 }}</span>
          </button>
        </div>
        <div v-else-if="item.status === 'processing' || item.status === 'queued'" class="batch-result-placeholder" aria-hidden="true"><span></span></div>
        <p v-if="item.error" class="batch-error batch-item-alert">{{ item.error.message }}</p>
        <button v-if="item.status === 'failed'" type="button" class="batch-retry" :disabled="busy || disabled" @click="mutate('retry', item)">仅重试此项</button>
      </li>
    </ol>
    </template>
    <template v-else><p v-if="error" role="alert">{{ error }}</p><button v-if="error" type="button" @click="poll">重新读取批次</button><p v-else role="status">正在核验批次…</p></template>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import MediaModelPicker from './MediaModelPicker.vue'
import { taskFacts } from './generationPlanPresentation.js'
import './generation-plan.css'

const props = defineProps({ locator: { type: Object, required: true }, api: { type: Function, required: true }, isCurrent: { type: Function, required: true }, disabled: Boolean, accountVersion: Number })
const emit = defineEmits(['open'])
const isCurrentContext = computed(() => props.isCurrent())
const batch = shallowRef(null), busy = ref(false), error = ref('')
const goalId = useId(), goalOpen = ref(false), switching = ref(false), refreshing = ref(false)
const waiting = computed(() => batch.value?.status === 'confirmation_required')
const sharedModel = computed(() => {
  const items = batch.value?.items
  const first = items?.[0]
  return waiting.value && first?.model && items.every(item => item.modelId === first.modelId && item.model === first.model) ? first.model : ''
})
const stateLabel = { expired: '确认已过期', failed: '失败', partial: '部分完成', completed: '已完成', running: '生成中',
  submitting: '正在提交', processing: '生成中', queued: '排队中', confirmation_required: '待总确认', cancelled: '已取消' }
function isVideoOutput(item, output) {
  return item.tool === 'generate_video' || output.kind === 'video' || String(output.mime || '').startsWith('video/')
}
function resultThumbnail(output) {
  const id = output.assetId || output.id
  return id ? `/api/canvas/images/${encodeURIComponent(id)}/thumbnail` : output.previewUrl || output.url
}
function fallbackResultImage(event, output) {
  const original = output.previewUrl || output.url
  if (original && event.currentTarget.src !== original && !event.currentTarget.dataset.originalTried) {
    event.currentTarget.dataset.originalTried = '1'
    event.currentTarget.src = original
  }
}
const path = () => `/api/desktop/image-batches/${encodeURIComponent(props.locator.batchProposalId)}`
let timer, epoch = 0, disposed = false
function isCurrent(rev) { return !disposed && rev === epoch && props.isCurrent() }
function recordError(reason, fallback) {
  if ([404,409,503].includes(reason.status)) batch.value = null
  error.value = reason.message || fallback
}
function schedule() {
  clearTimeout(timer)
  if (disposed || busy.value || !props.isCurrent()) return
  if (batch.value?.status === 'running') timer = setTimeout(poll, 2000)
}
async function poll() {
  if (disposed || busy.value || !props.isCurrent()) return
  const rev = ++epoch
  // Keep confirmation disabled until the updated batch revision is visible.
  refreshing.value = waiting.value
  try {
    const query = new URLSearchParams(props.locator.scope)
    const response = await props.api('GET', `${path()}?${query}`)
    if (isCurrent(rev)) { batch.value = response.batch; error.value = '' }
  } catch (reason) {
    if (isCurrent(rev)) recordError(reason, '无法读取批次状态')
  } finally { if (isCurrent(rev)) { refreshing.value = false; schedule() } }
}
async function mutate(action, item) {
  if (busy.value || switching.value || refreshing.value || disposed || props.disabled || !props.isCurrent()) return
  clearTimeout(timer)
  const rev = ++epoch
  busy.value = true
  error.value = ''
  try {
    const response = await props.api('POST', `${path()}/${action}`, { scope: props.locator.scope, revision: batch.value?.revision ?? 0,
      ...(item ? { targetId: item.targetId, attempt: item.attempt } : {}) })
    if (isCurrent(rev)) batch.value = response.batch
  } catch (reason) {
    if (isCurrent(rev)) recordError(reason, '无法更新批次')
  } finally {
    if (!disposed && rev === epoch) { busy.value = false; schedule() }
  }
}
watch([() => props.locator.batchProposalId, isCurrentContext, () => props.accountVersion], ([, current]) => {
  clearTimeout(timer)
  epoch++
  batch.value = null
  busy.value = false
  goalOpen.value = switching.value = refreshing.value = false
  error.value = ''
  if (current) void poll()
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; epoch++; clearTimeout(timer) })
</script>

<style scoped>
.batch-card { width: 100%; font-size: 13px; line-height: 1.55; }
.batch-card header,.batch-heading,.batch-row,.batch-progress,.batch-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
.batch-card header { justify-content: space-between; gap: 8px; }
.batch-card h3,.batch-card p { margin: 0; }
.batch-heading { min-width: 0; flex: 1 1 110px; color: var(--plan-muted); font-size: 12px; }
.batch-heading h3 { color: var(--plan-ink); font-size: 15px; line-height: 1.4; font-weight: 650; }
.batch-heading > span,.batch-card header > strong { font-variant-numeric: tabular-nums; }
.batch-card .batch-goal-toggle,.batch-prompt-label { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
.batch-card .batch-goal-toggle { padding: 2px 5px; min-height: 28px; border: 0; border-radius: 6px; }
.batch-card .batch-goal-toggle:hover { color: var(--plan-ink); background: var(--plan-hover); }
.batch-chevron { width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: translateY(-1px) rotate(45deg); }
.batch-goal-toggle[aria-expanded=true] .batch-chevron,.batch-prompt[open] .batch-chevron { transform: translateY(2px) rotate(225deg); }
.batch-card .batch-goal,.batch-progress,.batch-card .batch-acceptance { margin-top: 8px; color: var(--plan-muted); }
.batch-card .batch-goal { white-space: pre-wrap; }
.batch-progress { font-size: 12px; font-variant-numeric: tabular-nums; }
.batch-card progress { flex: 0 1 120px; min-width: 40px; height: 5px; }
.batch-card .media-model-picker { margin-top: 8px; }
.batch-card .batch-error,.batch-item.is-failed .batch-state { color: var(--plan-danger); }
.batch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); column-gap: 22px; margin: 12px 0 -8px; padding: 0; list-style: none; counter-reset: batch-item; }
.batch-item { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; gap: 6px; min-width: 0; padding: 10px 0 10px 24px; border-top: 1px solid var(--plan-line); counter-increment: batch-item; }
.batch-item::before { content: counter(batch-item, decimal-leading-zero); position: absolute; left: 0; top: 11px; font-size: 12px; color: var(--plan-muted); font-variant-numeric: tabular-nums; }
.batch-row { gap: 2px 8px; align-items: baseline; }
.batch-row strong { min-width: 0; font-weight: 600; }
.batch-state,.batch-meta,.batch-prompt .batch-bound { color: var(--plan-muted); font-size: 12px; }
.batch-item.is-completed .batch-state { color: var(--desk-success, var(--ui-success, var(--plan-ink))); }
.batch-meta { margin-top: 2px; gap: 2px 12px; }
.batch-prompt { min-width: 0; }
.batch-prompt summary { cursor: pointer; display: block; list-style: none; border-radius: 5px; }
.batch-prompt summary:hover .batch-prompt-label,.batch-prompt[open] .batch-prompt-label { color: var(--plan-ink); }
.batch-prompt p { margin-top: 6px; white-space: pre-wrap; }
.batch-card :where(button:not(.task-confirm)) { cursor: pointer; background: transparent; color: inherit; font: inherit; }
.batch-card button:not(.task-confirm):disabled { opacity: .55; cursor: default; }
.batch-results { display: flex; flex: none; gap: 4px; }
.batch-results.is-multi { display: grid; grid-template-columns: repeat(2, 44px); }
.batch-card .batch-result { position: relative; display: block; flex: none; width: 82px; height: 68px; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--border, #9d9dab66) 90%, transparent); border-radius: 9px; background: #111820; }
.batch-results.is-multi .batch-result { width: 44px; height: 44px; border-radius: 7px; }
.batch-result img,.batch-result video { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.batch-result svg { width: 22px; height: 22px; margin: auto; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; opacity: .75; }
.batch-result:hover { border-color: var(--accent, #6d9cff); filter: brightness(1.06); }
.batch-result > span { position: absolute; right: 3px; bottom: 3px; display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; color: #fff; background: #10151fd9; font-size: 10px; line-height: 1; }
.batch-result-placeholder { display: grid; place-items: center; width: 54px; height: 44px; border-radius: 9px; background: color-mix(in srgb, currentColor 5%, transparent); }
.batch-result-placeholder span { width: 12px; height: 12px; border: 2px solid color-mix(in srgb, currentColor 24%, transparent); border-top-color: var(--accent, #6d9cff); border-radius: 50%; animation: batch-result-spin 1s linear infinite; }
.batch-item-alert,.batch-retry { grid-column: 1 / -1; }
.batch-card button.batch-retry,.batch-card > button { justify-self: start; padding: 4px 9px; border-radius: 8px; border: 1px solid var(--plan-line); font-size: 12px; }
.batch-card button.batch-retry:hover:enabled,.batch-card > button:hover:enabled { background: var(--plan-hover); }
@keyframes batch-result-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .batch-result-placeholder span { animation: none; } }
</style>
