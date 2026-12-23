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
    <div v-if="batch.returnedOutputs > 0" class="batch-delivery" role="group" aria-label="交付操作">
      <button type="button" :disabled="deliveryBusy" @click="exportAllResults">{{ deliveryBusy ? '正在读取交付清单…' : '批量另存全部结果' }}</button>
      <button type="button" :disabled="deliveryBusy" @click="downloadManifest">下载交付清单</button>
      <small v-if="deliveryNotice" role="status">{{ deliveryNotice }}</small>
    </div>
    <div v-if="batch.children?.length" class="batch-partitions" aria-label="内部执行分区">
      <span v-for="child in batch.children" :key="child.childId">子批次 {{ child.index }} · {{ child.itemCount }} 项 · {{ stateLabel[child.status] }}<template v-if="child.returnedOutputs"> · {{ child.returnedOutputs }}/{{ child.expectedOutputs }} 个结果</template></span>
    </div>
    <div v-if="['running','paused'].includes(batch.status)" class="batch-controls" role="group" aria-label="调度控制">
      <button type="button" :disabled="busy || refreshing" @click="control(batch.paused ? 'resume' : 'pause')">{{ batch.paused ? '恢复调度' : '暂停调度' }}</button>
      <button type="button" :disabled="busy || refreshing" @click="control('cancel_queued')">取消剩余任务</button>
      <small v-if="batch.paused">已暂停新的提交；已提交的任务仍继续收回执。</small>
    </div>
    <p v-if="batch.acceptance?.status === 'ready'" class="batch-acceptance" role="status" aria-label="程序回执验收结果">{{ batch.acceptance.summary }}</p>
    <MediaModelPicker v-if="waiting" :plan-id="batch.batchProposalId" :api="api" :revision="batch.revision" :read-only="busy || disabled || refreshing" @switching="switching = $event" @updated="poll" />
    <p v-if="error" class="batch-error" role="alert">{{ error }}</p>
    <ol class="batch-grid">
      <li v-for="item in visibleBatchItems" :key="item.targetId" class="batch-item" :class="`is-${item.status}`">
        <details class="batch-prompt">
          <summary>
            <span class="batch-row">
              <input v-if="isEditing(item,'title')" ref="editInput" v-model="editDraft" class="batch-title-input" maxlength="120" aria-label="编辑任务标题" @click.stop @dblclick.stop @keydown.enter.prevent="saveEdit(item)" @keydown.esc.prevent="cancelEdit" @blur="saveEdit(item,true)" />
              <strong v-else title="双击编辑标题" @dblclick.prevent.stop="beginEdit(item,'title')">{{ item.title }}</strong>
              <span v-if="item.status !== 'confirmation_required' && item.status !== 'expired'" class="batch-state">{{ item.status === 'completed' && item.returnedOutputs < item.expectedOutputs ? `结果不足 ${item.returnedOutputs}/${item.expectedOutputs}` : stateLabel[item.status] }}<template v-if="item.progress && item.status !== 'completed'"> {{ item.progress }}%</template></span>
            </span>
            <span class="batch-meta">{{ taskFacts(item, !sharedModel) }}<span class="batch-prompt-label">提示词 <span class="batch-chevron" aria-hidden="true"></span></span></span>
          </summary>
          <p v-if="sharedModel" class="batch-bound">模型：{{ sharedModel }}</p>
          <textarea v-if="isEditing(item,'prompt')" ref="editInput" v-model="editDraft" class="batch-prompt-input" rows="5" maxlength="32000" aria-label="编辑任务提示词" @click.stop @keydown.ctrl.enter.prevent="saveEdit(item)" @keydown.meta.enter.prevent="saveEdit(item)" @keydown.esc.prevent="cancelEdit" @blur="saveEdit(item,true)"></textarea>
          <p v-else title="双击编辑提示词" @dblclick.prevent.stop="beginEdit(item,'prompt')">{{ item.prompt }}</p>
        </details>
        <div v-if="waiting && modelGroupFor(item)" class="batch-task-model" @click.stop>
          <span>此任务模型</span>
          <CustomSelect compact class="batch-task-model-select" :model-value="taskModelRef(item)" :options="taskModelOptions(item)"
            :aria-label="`${item.title}的任务模型`" :disabled="busy || switching || refreshing || taskModelBusy"
            panel-class="task-choice-panel media-model-panel" :menu-width="300" @change="changeTaskModel(item, $event)" />
        </div>
        <!-- Results are evidence attached to the receipt: render them immediately, not behind a toggle. -->
        <div v-if="item.outputs.length" class="batch-results" :class="{ 'is-multi': item.outputs.length > 1 }" :aria-label="`${item.title}的生成结果`">
          <button v-for="(output, index) in item.outputs" :key="output.id" type="button" class="batch-result" :aria-label="item.outputs.length > 1 ? `打开候选 ${index + 1}` : '打开结果'" :title="item.outputs.length > 1 ? `候选 ${index + 1}` : '打开结果'" @click="emit('open', output, $event.currentTarget)">
            <video v-if="isVideoOutput(item, output)" :src="output.url" muted playsinline preload="metadata" aria-hidden="true"></video>
            <svg v-else-if="output.mime === 'image/svg+xml'" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="16" rx="2.5" /><path d="m5 17 4-4 3 2.5 3.5-4L20 16M8 9h.01" /></svg>
            <img v-else :src="resultThumbnail(output)" alt="" loading="lazy" decoding="async" @load="emit('displayed',output.assetId || output.id)" @error="fallbackResultImage($event, output)" />
            <span v-if="item.outputs.length > 1" aria-hidden="true">{{ index + 1 }}</span>
          </button>
        </div>
        <div v-else-if="item.status === 'processing' || item.status === 'queued'" class="batch-result-placeholder" aria-hidden="true"><span></span></div>
        <p v-if="item.error" class="batch-error batch-item-alert">{{ item.error.message }}</p>
        <button v-if="item.status === 'failed'" type="button" class="batch-retry" :disabled="busy || disabled" @click="mutate('retry', item)">仅重试此项</button>
      </li>
    </ol>
    <nav v-if="batchTotalItems > batchPageSize" class="batch-pager" aria-label="任务明细分页">
      <button type="button" :disabled="batchPage === 0" @click="batchPage--">上一页</button>
      <span>第 {{ batchPage + 1 }} / {{ batchPageCount }} 页 · 本页 {{ visibleBatchItems.length }} / 共 {{ batchTotalItems }} 项</span>
      <button type="button" :disabled="batchPage + 1 >= batchPageCount" @click="batchPage++">下一页</button>
    </nav>
    </template>
    <template v-else><p v-if="error" role="alert">{{ error }}</p><button v-if="error" type="button" @click="poll">重新读取批次</button><p v-else role="status">正在核验批次…</p></template>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import MediaModelPicker from './MediaModelPicker.vue'
import CustomSelect from '../CustomSelect.vue'
import { taskFacts } from './generationPlanPresentation.js'
import { pageAttachmentEntries } from '../../utils/creationAttachments.js'
import './generation-plan.css'
import { feedback } from '../../utils/feedbackSound.js'
import { taskCue } from '../../utils/starlight.js'

const props = defineProps({ locator: { type: Object, required: true }, api: { type: Function, required: true }, isCurrent: { type: Function, required: true }, disabled: Boolean, accountVersion: Number })
const emit = defineEmits(['open','displayed'])
const isCurrentContext = computed(() => props.isCurrent())
const batch = shallowRef(null), busy = ref(false), error = ref('')
watch(batch,(next,prev)=>{
  if(next && prev && next.batchProposalId===prev.batchProposalId && props.isCurrent())feedback(taskCue(prev.status,next.status))
})
const editing = ref(null), editDraft = ref(''), editSaving = ref(false), editInput = ref(null)
const isEditing = (item, field) => editing.value?.taskId === item.taskId && editing.value?.field === field
function beginEdit(item, field) {
  if (!waiting.value || busy.value || switching.value || refreshing.value || taskModelBusy.value || props.disabled) return
  editing.value = { taskId:item.taskId, field }
  editDraft.value = field === 'title' ? item.title : item.prompt
  nextTick(() => { editInput.value?.focus?.(); if(field==='title')editInput.value?.select?.() })
}
function cancelEdit() { editDraft.value = ''; editing.value = null }
async function saveEdit(item, fromBlur = false) {
  const current = editing.value
  if (!current || current.taskId !== item.taskId || editSaving.value) return
  const value = editDraft.value.trim(), original = current.field === 'title' ? item.title : item.prompt
  if (value === original) { cancelEdit(); return }
  if (!value) {
    cancelEdit()
    error.value = current.field === 'title' ? '任务标题不能为空。' : '任务提示词不能为空。'
    if (!fromBlur) nextTick(() => { void poll() })
    return
  }
  editing.value = null; editSaving.value = true; error.value = ''
  try {
    await props.api('PUT', `/api/desktop/tasks/${encodeURIComponent(item.taskId)}`, { [current.field]: value, batchProposalId: batch.value.batchProposalId })
    await poll()
  } catch (reason) {
    error.value = reason.message || '任务内容保存失败，请稍后重试。'
    void poll()
  } finally { editSaving.value = false; editDraft.value = '' }
}
const taskModels = shallowRef(null), taskModelBusy = ref(false)
const deliveryBusy = ref(false), deliveryNotice = ref('')
const goalId = useId(), goalOpen = ref(false), switching = ref(false), refreshing = ref(false)
const batchPageSize = 24
const batchPage = ref(0)
const batchTotalItems = computed(() => batch.value?.itemPage?.total ?? batch.value?.items?.length ?? 0)
const waiting = computed(() => batch.value?.status === 'confirmation_required')
const batchPageState = computed(() => batch.value?.itemPage
  ? { items: batch.value.items, page: batchPage.value, pageCount: Math.max(1, Math.ceil(batchTotalItems.value / batchPageSize)) }
  : pageAttachmentEntries(batch.value?.items || [], batchPage.value, batchPageSize))
const visibleBatchItems = computed(() => batchPageState.value.items)
const batchPageCount = computed(() => batchPageState.value.pageCount)
watch(batchPageCount, count => { if (batchPage.value >= count) batchPage.value = count - 1 }, { flush: 'sync' })
watch(batchPage, () => { if (batch.value?.itemPage || (batch.value?.items?.length || 0) > batchPageSize) void poll() })
const sharedModel = computed(() => {
  const items = batch.value?.items
  const first = items?.[0]
  return waiting.value && first?.model && items.every(item => item.modelId === first.modelId && item.model === first.model) ? first.model : ''
})
const stateLabel = { expired: '确认已过期', failed: '失败', partial: '部分完成', completed: '已完成', running: '生成中', paused: '已暂停',
  submitting: '正在提交', processing: '生成中', queued: '排队中', confirmation_required: '待总确认', cancelled: '已取消' }
function isVideoOutput(item, output) {
  return item.tool === 'generate_video' || output.kind === 'video' || String(output.mime || '').startsWith('video/')
}
function resultThumbnail(output) {
  const id = output.assetId || output.id
  return id ? `/api/canvas/images/${encodeURIComponent(id)}/thumbnail` : output.previewUrl || output.url
}
function modelGroupFor(item) {
  const groups = taskModels.value?.groups || []
  const group = groups.find(row => row.taskIds?.includes(item.taskId))
  return group?.candidates?.length > 1 ? group : null
}
function taskModelRef(item) {
  const group = modelGroupFor(item)
  return group?.candidates.find(candidate => candidate.value === item.modelId || candidate.value === `desktop:${item.modelId}`)?.ref || ''
}
function taskModelOptions(item) {
  return (modelGroupFor(item)?.candidates || []).map(candidate => ({
    value: candidate.ref,
    label: `${candidate.provider} · ${candidate.label || candidate.modelName}`,
    description: candidate.billing?.display || '价格未知',
  }))
}
async function refreshTaskModels() {
  if (taskModelBusy.value || disposed || !props.isCurrent() || batch.value?.status !== 'confirmation_required') return
  taskModelBusy.value = true
  try {
    const result = await props.api('GET', `/api/desktop/generation-plans/${encodeURIComponent(props.locator.batchProposalId)}/models`)
    if (!disposed && props.isCurrent()) taskModels.value = result
  } catch (reason) { if (!disposed) deliveryNotice.value = reason?.message || '读取任务模型候选失败，可展开明细后重试。' }
  finally { taskModelBusy.value = false }
}
async function changeTaskModel(item, candidateRef) {
  const group = modelGroupFor(item)
  if (!group || !candidateRef || taskModelBusy.value || busy.value || refreshing.value || disposed || props.disabled) return
  taskModelBusy.value = true;error.value = ''
  const revoked = ++epoch
  try {
    const result = await props.api('PUT', `/api/desktop/generation-plans/${encodeURIComponent(props.locator.batchProposalId)}/model-selection`, { revision:taskModels.value.revision, snapshotId:taskModels.value.snapshotId, candidateRef, groupKey:group.key, taskIds:[item.taskId] })
    if (!disposed && props.isCurrent()) { taskModels.value = result; batch.value = { ...batch.value, revision:result.revision }; await poll() }
  } catch (reason) { if (isCurrent(revoked)) { error.value = reason?.message || '切换任务模型失败'; await refreshTaskModels() } }
  finally { if (!disposed && props.isCurrent()) taskModelBusy.value = false }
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
    if (batch.value?.itemPage || (batch.value?.items?.length || 0) > batchPageSize) {
      query.set('pageSize', String(batchPageSize))
      query.set('offset', String(batchPage.value * batchPageSize))
    }
    const response = await props.api('GET', `${path()}?${query}`)
    if (isCurrent(rev)) { batch.value = response.batch; error.value = ''; if (response.batch?.status === 'confirmation_required') void refreshTaskModels() }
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
async function control(action) {
  if (busy.value || refreshing.value || disposed || props.disabled || !props.isCurrent()) return
  clearTimeout(timer)
  const rev = ++epoch
  busy.value = true
  error.value = ''
  try {
    const response = await props.api('POST', `${path()}/control`, { scope: props.locator.scope, action })
    if (isCurrent(rev)) { batch.value = response.batch; schedule() }
  } catch (reason) {
    if (isCurrent(rev)) recordError(reason, '调度操作失败')
  } finally {
    if (!disposed && rev === epoch) { busy.value = false; schedule() }
  }
}
async function fetchManifest() {
  const query = new URLSearchParams(props.locator.scope)
  return (await props.api('GET', `${path()}/manifest?${query}`)).manifest
}
async function exportAllResults() {
  if (deliveryBusy.value || disposed) return
  deliveryNotice.value = ''
  const bridge = window.walangxDesktop
  if (typeof bridge?.exportAssets !== 'function') { deliveryNotice.value = '批量另存到指定目录需要使用桌面工作台。'; return }
  deliveryBusy.value = true
  try {
    const manifest = await fetchManifest(), ids = [...new Set(manifest.items.flatMap(item => item.outputs.map(output => output.id)).filter(Boolean))]
    if (!ids.length) { deliveryNotice.value = '交付清单中暂无可另存的结果。'; return }
    const result = await bridge.exportAssets(ids)
    deliveryNotice.value = result?.canceled ? '已取消另存，没有改动任何结果。' : `已请求另存 ${ids.length} 个真实结果。`
  } catch (reason) { deliveryNotice.value = reason?.message || '读取交付清单失败，请稍后重试。' }
  finally { deliveryBusy.value = false }
}
async function downloadManifest() {
  if (deliveryBusy.value || disposed) return
  deliveryBusy.value = true;deliveryNotice.value = ''
  let url = ''
  try {
    const manifest = await fetchManifest(), blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
    url = URL.createObjectURL(blob)
    const anchor = document.createElement('a');anchor.href = url;anchor.download = `交付清单-${manifest.batchId.slice(0, 8)}.json`;anchor.click()
    deliveryNotice.value = '已生成交付清单，可交给支持 JSON 的工具核对素材、缺失与失败项。'
  } catch (reason) { deliveryNotice.value = reason?.message || '生成交付清单失败。' }
  finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1500);deliveryBusy.value = false }
}
watch([() => props.locator.batchProposalId, isCurrentContext, () => props.accountVersion], ([, current]) => {
  clearTimeout(timer)
  epoch++
  batch.value = null
  taskModels.value = null
  busy.value = false
  goalOpen.value = switching.value = refreshing.value = false
  batchPage.value = 0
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
.batch-partitions { display: flex; flex-wrap: wrap; gap: 5px 7px; margin-top: 8px; }
.batch-partitions span { padding: 3px 8px; border: 1px solid var(--plan-line); border-radius: 999px; color: var(--plan-muted); font-size: 11px; line-height: 1.4; white-space: nowrap; }
.batch-pager { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px 12px; margin-top: 12px; color: var(--plan-muted); font-size: 11px; }
.batch-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 10px; }
.batch-controls small { color: var(--plan-muted); font-size: 11px; }
.batch-delivery { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 9px; }
.batch-delivery small { color: var(--plan-muted); font-size: 11px; }
.batch-task-model { grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; margin-top: 7px; color: var(--plan-muted); font-size: 11px; }
.batch-task-model > span { flex: none; white-space: nowrap; }
.batch-task-model-select { flex: 0 1 auto; width: fit-content; min-width: 0; max-width: min(100%, 300px); color: var(--plan-ink); }
.batch-task-model :deep(.cselect.compact .cselect-trigger) { min-height: 30px; height: 30px; padding: 3px 8px 3px 10px; border: 1px solid var(--plan-line); border-radius: 9px; background: color-mix(in srgb, var(--plan-ink) 5%, transparent); color: inherit; font: inherit; font-size: 12px; }
.batch-task-model :deep(.cselect.compact .cselect-trigger-copy strong) { font: inherit; font-weight: 550; }
.batch-task-model :deep(.cselect.compact .cselect-trigger-copy small) { font-size: 11px; color: var(--plan-muted); }
.batch-task-model :deep(.cselect.compact .cselect-trigger:is(:hover:enabled, [aria-expanded=true])) { background: var(--plan-hover); }
.batch-task-model :deep(.cselect.compact .cselect-trigger:focus-visible) { outline: 2px solid var(--desk-link, var(--ui-focus, currentColor)); outline-offset: 2px; }
.batch-progress { font-size: 12px; font-variant-numeric: tabular-nums; }
.batch-card progress { flex: 0 1 120px; min-width: 40px; height: 5px; }
.batch-card .media-model-picker { margin-top: 8px; }
.batch-card .batch-error,.batch-item.is-failed .batch-state { color: var(--plan-danger); }
.batch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); column-gap: 22px; margin: 12px 0 -8px; padding: 0; list-style: none; counter-reset: batch-item; }
.batch-item { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start; gap: 6px; min-width: 0; padding: 10px 0 10px 24px; border-top: 1px solid var(--plan-line); counter-increment: batch-item; }
.batch-item::before { content: counter(batch-item, decimal-leading-zero); position: absolute; left: 0; top: 11px; font-size: 12px; color: var(--plan-muted); font-variant-numeric: tabular-nums; }
.batch-row { gap: 2px 8px; align-items: baseline; }
.batch-row strong { min-width: 0; font-weight: 600; }
.batch-title-input,.batch-prompt-input { box-sizing: border-box; width: 100%; min-width: 0; border: 1px solid var(--plan-line); border-radius: 7px; background: var(--plan-surface); color: var(--plan-ink); font: inherit; outline: none; }
.batch-title-input { height: 28px; padding: 2px 7px; font-weight: 600; }
.batch-prompt-input { display: block; margin-top: 6px; padding: 6px 8px; resize: vertical; line-height: 1.55; white-space: pre-wrap; }
.batch-title-input:focus,.batch-prompt-input:focus { border-color: var(--plan-action); box-shadow: 0 0 0 2px color-mix(in srgb, var(--plan-action) 22%, transparent); }
.batch-row strong[title^="双击"],.batch-prompt p[title^="双击"] { cursor: text; }
.batch-state,.batch-meta,.batch-prompt .batch-bound { color: var(--plan-muted); font-size: 12px; }
.batch-item.is-completed .batch-state { color: var(--desk-success, var(--ui-success, var(--plan-ink))); }
.batch-meta { margin-top: 2px; gap: 2px 12px; }
.batch-prompt { grid-column: 1; grid-row: 1; min-width: 0; }
.batch-prompt summary { cursor: pointer; display: block; list-style: none; border-radius: 5px; }
.batch-prompt summary:hover .batch-prompt-label,.batch-prompt[open] .batch-prompt-label { color: var(--plan-ink); }
.batch-prompt p { margin-top: 6px; white-space: pre-wrap; }
.batch-card :where(button:not(.task-confirm)) { cursor: pointer; background: transparent; color: inherit; font: inherit; }
.batch-card button:not(.task-confirm):disabled { opacity: .55; cursor: default; }
.batch-results { grid-column: 2; grid-row: 1; display: flex; flex: none; gap: 4px; }
.batch-results.is-multi { display: grid; grid-template-columns: repeat(2, 44px); }
.batch-card .batch-result { position: relative; display: block; flex: none; width: 82px; height: 68px; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--border, #9d9dab66) 90%, transparent); border-radius: 9px; background: #111820; }
.batch-results.is-multi .batch-result { width: 44px; height: 44px; border-radius: 7px; }
.batch-result img,.batch-result video { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.batch-result svg { width: 22px; height: 22px; margin: auto; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; opacity: .75; }
.batch-result:hover { border-color: var(--accent, #6d9cff); filter: brightness(1.06); }
.batch-result > span { position: absolute; right: 3px; bottom: 3px; display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; color: #fff; background: #10151fd9; font-size: 10px; line-height: 1; }
.batch-result-placeholder { grid-column: 2; grid-row: 1; display: grid; place-items: center; width: 54px; height: 44px; border-radius: 9px; background: color-mix(in srgb, currentColor 5%, transparent); }
.batch-result-placeholder span { width: 12px; height: 12px; border: 2px solid color-mix(in srgb, currentColor 24%, transparent); border-top-color: var(--accent, #6d9cff); border-radius: 50%; animation: batch-result-spin 1s linear infinite; }
.batch-item-alert,.batch-retry { grid-column: 1 / -1; }
.batch-card button.batch-retry,.batch-card > button { justify-self: start; padding: 4px 9px; border-radius: 8px; border: 1px solid var(--plan-line); font-size: 12px; }
.batch-card button.batch-retry:hover:enabled,.batch-card > button:hover:enabled { background: var(--plan-hover); }
@keyframes batch-result-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .batch-result-placeholder span { animation: none; } }
</style>
