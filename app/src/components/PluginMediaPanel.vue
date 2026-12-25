<script setup>
import { computed, onUnmounted, ref } from 'vue'
import PluginMediaItem from './PluginMediaItem.vue'

const props = defineProps({ context:Object, receipts:Array, write:Function })
const emit = defineEmits(['busy','saved'])
const files = computed(() => props.receipts.filter(r => r.bundleVersion === props.context.bundleVersion)
  .flatMap(r => r.artifacts.filter(a => a.role === 'metadata').map(a => ({ ...a, receiptId:r.receiptId }))))
const metadataRef = ref(''), modelId = ref(''), selected = ref([])
const draft = ref(null), models = ref([]), rows = ref([]), busy = ref(false), error = ref('')
const model = computed(() => models.value.find(m => m.modelId === modelId.value))
// Host polling can reorder records. Keep each confirmation button under the same item.
const tasks = computed(() => rows.value.filter(r => r.metadataRef === metadataRef.value)
  .sort((a,b) => a.key.localeCompare(b.key, 'zh-CN', { numeric:true }) || b.attempt - a.attempt))
const active = new Set(['queued','processing','submitting','completed'])
let timer, disposed = false, sequence = 0

async function call(action, params = {}, project = {}) {
  const requestId = crypto.randomUUID()
  const reply = await window.walangxDesktop.pluginStudio({ apiVersion:'1.0', ...props.context, ...project,
    method:`media.${action}`, requestId, params })
  if (!reply?.ok || reply.requestId !== requestId) throw Error(reply?.error?.message || reply?.error?.code || '生图服务响应异常')
  return reply.data
}
function schedule() {
  clearTimeout(timer)
  if (!disposed && tasks.value.some(r => active.has(r.status))) timer = setTimeout(refresh, 2400)
}
async function refresh() {
  const token = ++sequence
  try {
    const data = await call('get')
    if (token === sequence) rows.value = data.items
  } catch (e) {
    if (token === sequence) error.value = e.message
  } finally {
    if (token === sequence) schedule()
  }
}
async function run(fn = () => {}) {
  if (busy.value || disposed) return
  clearTimeout(timer)
  ++sequence // Ignore a pending poll when a local action starts.
  busy.value = true
  emit('busy', true)
  error.value = ''
  try { await fn() }
  catch (e) { error.value = e.message }
  finally {
    if (!disposed) await refresh()
    busy.value = false
    emit('busy', false)
  }
}
function open(file) {
  run(async () => {
    metadataRef.value = file.ref
    draft.value = null
    models.value = []
    selected.value = []
    modelId.value = ''
    draft.value = await call('draft', { metadataRef:file.ref })
    models.value = (await call('capabilities')).items
  })
}
function prepare() {
  if (!model.value?.eligible || !selected.value.length) return
  run(async () => {
    const { items } = await call('prepare', { metadataRef:metadataRef.value, keys:[...selected.value], modelId:modelId.value })
    rows.value = [...items, ...rows.value.filter(r => !items.some(i => i.id === r.id))]
    selected.value = []
  })
}
function act(action, { id },correction) {
  run(async () => {
    if (action === 'bindOutput') {
      await props.write(project => call(action, { id }, project))
      emit('saved')
    } else {
      const row = await call(action, { id,...(correction?{correction}:{}) })
      rows.value = [row, ...rows.value.filter(r => r.id !== row.id)]
    }
  })
}
onUnmounted(() => {
  disposed = true
  ++sequence
  clearTimeout(timer)
  if (busy.value) emit('busy', false)
})
</script>

<template>
  <section v-if="files.length" class="media" aria-label="插件生图">
    <strong>透明 PNG · 图生图</strong>
    <p>从已提交的元数据读取任务单。创建确认卡不会生成图片，逐项确认后才会外发原图与提示词并可能产生费用。</p>
    <button v-for="file in files" :key="file.ref" :disabled="busy" :aria-pressed="metadataRef === file.ref"
      @click="open(file)">读取任务单 · {{ file.name || file.ref }} · {{ file.receiptId }}</button>
    <template v-if="draft">
      <label>生成模型
        <select v-model="modelId" :disabled="busy">
          <option disabled value="">请选择模型</option>
          <option v-for="m in models" :key="m.modelId" :value="m.modelId" :disabled="!m.eligible">{{ m.label }} · {{ m.source }} {{ m.reason }}</option>
        </select>
      </label>
      <p v-if="model">图生图 · 原生透明 PNG · {{ model.quoteSupported ? '支持报价' : '费用未知' }} · {{ model.sizes?.ratios?.join(' / ') }} {{ model.sizes?.resolutions?.join(' / ') }}</p>
      <p v-else-if="!busy && !models.some(m => m.eligible)">暂无支持图生图与原生透明 PNG 的可用模型。</p>
      <div class="grid">
        <div v-for="item in draft.items" :key="item.key">
          <label><input type="checkbox" v-model="selected" :value="item.key" :disabled="busy" />{{ item.key }} · {{ item.title }}</label>
          <details><summary>{{ item.ratio }} · {{ item.resolution }} · 查看提示词</summary>{{ item.prompt }}</details>
        </div>
      </div>
      <button class="primary" :disabled="busy || !model?.eligible || !selected.length" @click="prepare">创建待确认卡（{{ selected.length }}）</button>
    </template>
    <button v-if="metadataRef" :disabled="busy" @click="run()">刷新任务</button>
    <p v-if="busy" role="status">正在处理…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="grid">
      <PluginMediaItem v-for="row in tasks" :key="[row.id,row.assetRef,row.outputRef,row.attempt].join(':')" :row="row"
        :project-id="context.projectId" :busy="busy" @action="(action,note)=>act(action,row,note)" />
    </div>
  </section>
</template>

<style scoped>
.media { margin-top:16px; background:#101822; border-radius:12px; padding:16px }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr)); gap:12px; margin:12px 0 }
label { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:8px }
summary { color:#b5e6ff; cursor:pointer }
[role=alert] { color:#ffb9ab }
button { overflow-wrap:anywhere }
</style>
