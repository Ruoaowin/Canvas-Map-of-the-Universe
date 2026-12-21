<template>
  <section v-if="isCurrentContext" class="batch-card" aria-label="批量图片生成总卡" :aria-busy="busy">
    <template v-if="batch">
    <header>
      <div class="batch-heading"><h3>任务计划</h3><p>{{ batch.goal || '媒体生成' }} · 共 {{ batch.confirmedTargetCount }} 项任务</p></div>
      <button v-if="batch.status === 'confirmation_required'" type="button" :disabled="busy || disabled" @click="mutate('confirm')">确认这 {{ batch.confirmedTargetCount }} 项</button>
      <strong v-else>{{ stateLabel[batch.status] }}</strong>
    </header>
    <div class="batch-progress" role="status"><progress :value="batch.progress" max="100" aria-label="总进度" /> {{ batch.fulfilled ?? batch.completed }}/{{ batch.confirmedTargetCount }} 项足额交付<template v-if="batch.expectedOutputs"> · 已取得 {{ batch.returnedOutputs }}/{{ batch.expectedOutputs }} 个结果</template><span v-if="batch.failed"> · {{ batch.failed }} 项失败</span></div>
    <p v-if="batch.acceptance?.status === 'ready'" class="batch-acceptance" role="status" aria-label="程序回执验收结果">{{ batch.acceptance.summary }}</p>
    <MediaModelPicker v-if="batch.status === 'confirmation_required'" :plan-id="batch.batchProposalId" :api="api" :revision="batch.revision ?? 0" @updated="poll" />
    <p v-if="error" class="batch-error" role="alert">{{ error }}</p>
    <ol class="batch-grid">
      <li v-for="item in batch.items" :key="item.targetId" class="batch-item" :class="`is-${item.status}`">
        <div class="batch-item-copy">
          <div class="batch-row"><strong :title="item.title">{{ item.title }}</strong><span class="batch-state">{{ item.status === 'completed' && item.returnedOutputs < item.expectedOutputs ? `结果不足 ${item.returnedOutputs}/${item.expectedOutputs}` : stateLabel[item.status] }}<template v-if="item.progress && item.status !== 'completed'"> {{ item.progress }}%</template></span></div>
          <p class="batch-meta" :title="item.model">{{ item.model }}<template v-if="item.count > 1"> · {{ item.count }} 个候选</template> · {{ item.bindings.length ? item.bindings.map(x => `参考 ${x.number}`).join('、') : '无参考图' }}<template v-if="item.dependsOn?.length"> · 依赖 {{ item.dependsOn.join('、') }}</template></p>
          <details class="batch-prompt"><summary>提示词</summary><p>{{ item.prompt }}</p></details>
        </div>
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
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import MediaModelPicker from './MediaModelPicker.vue'

const props = defineProps({ locator: { type: Object, required: true }, api: { type: Function, required: true }, isCurrent: { type: Function, required: true }, disabled: Boolean, accountVersion: Number })
const emit = defineEmits(['open'])
const isCurrentContext = computed(() => props.isCurrent())
const batch = shallowRef(null), busy = ref(false), error = ref('')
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
  try {
    const query = new URLSearchParams(props.locator.scope)
    const response = await props.api('GET', `${path()}?${query}`)
    if (isCurrent(rev)) { batch.value = response.batch; error.value = '' }
  } catch (reason) {
    if (isCurrent(rev)) recordError(reason, '无法读取批次状态')
  } finally { if (isCurrent(rev)) schedule() }
}
async function mutate(action, item) {
  if (busy.value || disposed || props.disabled || !props.isCurrent()) return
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
  error.value = ''
  if (current) void poll()
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; epoch++; clearTimeout(timer) })
</script>

<style scoped>
.batch-card { padding: 12px; border: 1px solid var(--border, #9d9dab66); border-radius: 14px; overflow-wrap: anywhere; }
.batch-card header,.batch-row,.batch-progress { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.batch-card header { margin-bottom: 6px; }
.batch-card h3,.batch-card p { margin: 0; }
.batch-heading { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.batch-heading h3 { flex: none; font-size: .95em; }
.batch-heading p { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted, #9d9dab); }
.batch-card p,.batch-card summary,.batch-row span,.batch-progress { font-size: .78em; line-height: 1.4; }
.batch-progress { justify-content: flex-start; gap: 6px; flex-wrap: wrap; color: var(--muted, #9d9dab); }
.batch-card progress { flex: 0 1 120px; min-width: 40px; height: 5px; }
.batch-acceptance { margin-top: 4px !important; color: var(--muted, #9d9dab); }
.batch-card .batch-error { color: var(--danger, #c24446); margin-top: 3px; }
.batch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 7px; margin: 9px 0 0; padding: 0; list-style: none; counter-reset: batch-item; }
.batch-item { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; min-width: 0; padding: 8px 9px 8px 30px; border: 1px solid color-mix(in srgb, var(--border, #9d9dab66) 72%, transparent); border-radius: 10px; background: color-mix(in srgb, currentColor 3%, transparent); counter-increment: batch-item; }
.batch-item::before { content: counter(batch-item); position: absolute; left: 10px; top: 9px; font-size: .75em; color: var(--muted, #9d9dab); font-variant-numeric: tabular-nums; }
.batch-item-copy { min-width: 0; }
.batch-row { justify-content: flex-start; gap: 6px; align-items: baseline; min-width: 0; }
.batch-row strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .86em; }
.batch-state { flex: 0 0 auto; color: var(--muted, #9d9dab); white-space: nowrap; }
.batch-item.is-completed .batch-state { color: #63c998; }
.batch-item.is-failed .batch-state { color: var(--danger, #c24446); }
.batch-meta { margin-top: 2px !important; color: var(--muted, #9d9dab); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.batch-prompt { margin-top: 3px; color: var(--muted, #9d9dab); }
.batch-prompt summary { cursor: pointer; width: fit-content; }
.batch-prompt[open] summary { margin-bottom: 4px; }
.batch-prompt p { padding: 5px 7px; border-radius: 6px; background: color-mix(in srgb, currentColor 5%, transparent); white-space: pre-wrap; color: var(--fg, inherit); }
.batch-card button,.batch-card summary { cursor: pointer; }
.batch-card button { color: inherit; border: 1px solid currentColor; padding: 4px 8px; border-radius: 6px; background: transparent; }
.batch-card button:disabled { opacity: .65; cursor: default; }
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
.batch-card .batch-retry { justify-self: start; padding: 3px 7px; font-size: .76em; }
@keyframes batch-result-spin { to { transform: rotate(360deg); } }
@media (max-width: 620px) { .batch-grid { grid-template-columns: 1fr; } }
@media (prefers-reduced-motion: reduce) { .batch-result-placeholder span { animation: none; } }
</style>
