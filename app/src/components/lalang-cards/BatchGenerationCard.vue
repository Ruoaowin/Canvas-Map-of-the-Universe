<template>
  <section v-if="isCurrentContext" class="batch-card" aria-label="批量图片生成总卡" :aria-busy="busy">
    <template v-if="batch">
    <header>
      <div><h3>任务计划</h3><p>{{ batch.goal || '媒体生成' }} · 共 {{ batch.confirmedTargetCount }} 项任务</p></div>
      <button v-if="batch.status === 'confirmation_required'" type="button" :disabled="busy || disabled" @click="mutate('confirm')">确认这 {{ batch.confirmedTargetCount }} 项</button>
      <strong v-else>{{ stateLabel[batch.status] }}</strong>
    </header>
    <div class="batch-progress" role="status"><progress :value="batch.progress" max="100" aria-label="总进度" /> {{ batch.completed }}/{{ batch.confirmedTargetCount }} 项完成<span v-if="batch.failed"> · {{ batch.failed }} 项失败</span></div>
    <p v-if="batch.acceptance?.status === 'ready'" class="batch-acceptance" role="status" aria-label="批次验收结果">{{ batch.acceptance.summary }}</p>
    <p v-if="error" class="batch-error" role="alert">{{ error }}</p>
    <ol>
      <li v-for="item in batch.items" :key="item.targetId">
        <div class="batch-row"><strong>{{ item.tool === 'generate_video' ? '视频' : '图片' }} · {{ item.title }}</strong><span>{{ stateLabel[item.status] }}<template v-if="item.progress && item.status !== 'completed'"> {{ item.progress }}%</template></span></div>
        <p>{{ item.model }}<template v-if="item.count > 1"> · {{ item.count }} 个候选</template> · {{ item.bindings.length ? item.bindings.map(x => `参考 ${x.number}`).join('、') : '无参考图' }}<template v-if="item.dependsOn?.length"> · 依赖 {{ item.dependsOn.join('、') }}</template></p>
        <details><summary>提示词</summary><p>{{ item.prompt }}</p></details>
        <div v-if="item.outputs.length" class="batch-results">
          <button v-for="(output, index) in item.outputs" :key="output.id" type="button" @click="emit('open', output, $event.currentTarget)">{{ item.count > 1 ? `候选 ${index + 1}` : '打开结果' }}</button>
        </div>
        <p v-if="item.error" class="batch-error">{{ item.error.message }}</p>
        <button v-if="item.status === 'failed'" type="button" :disabled="busy || disabled" @click="mutate('retry', item)">仅重试此项</button>
      </li>
    </ol>
    </template>
    <template v-else><p v-if="error" role="alert">{{ error }}</p><button v-if="error" type="button" @click="poll">重新读取批次</button><p v-else role="status">正在核验批次…</p></template>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

const props = defineProps({ locator: { type: Object, required: true }, api: { type: Function, required: true }, isCurrent: { type: Function, required: true }, disabled: Boolean, accountVersion: Number })
const emit = defineEmits(['open'])
const isCurrentContext = computed(() => props.isCurrent())
const batch = shallowRef(null), busy = ref(false), error = ref('')
const stateLabel = { expired: '确认已过期', failed: '失败', partial: '部分完成', completed: '已完成', running: '生成中',
  submitting: '正在提交', processing: '生成中', queued: '排队中', confirmation_required: '待总确认', cancelled: '已取消' }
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
    const response = await props.api('POST', `${path()}/${action}`, { scope: props.locator.scope,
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
.batch-card { padding: 14px; border: 1px solid var(--border, #9d9dab66); border-radius: 12px; overflow-wrap: anywhere; }
.batch-card header,.batch-row,.batch-progress { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.batch-card h3,.batch-card p { margin: 0 0 6px; }
.batch-card p,.batch-card summary,.batch-row span,.batch-progress { font-size: .875em; }
.batch-card progress { flex: 1; min-width: 40px; }
.batch-card ol { margin: 8px 0 0; padding-left: 24px; }
.batch-card li { border-top: 1px solid var(--border, #9d9dab66); margin: 6px 0; padding: 8px 0; }
.batch-card button,.batch-card summary { cursor: pointer; }
.batch-card button { color: inherit; border: 1px solid currentColor; padding: 4px 8px; border-radius: 6px; background: transparent; }
.batch-card button:disabled { opacity: .65; cursor: default; }
.batch-card .batch-error { color: var(--danger, #c24446); }
.batch-results { display: flex; gap: 12px; }
</style>
