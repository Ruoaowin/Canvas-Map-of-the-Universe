<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { pluginCall, pluginPreview, pluginJob } from '../utils/pluginSdk.js'
import PluginAnnotationEditor from './PluginAnnotationEditor.vue'
import PluginFields from './PluginFields.vue'
import PluginInstances from './PluginInstances.vue'
import PluginStudioTools from './PluginStudioTools.vue'
import PluginMediaPanel from './PluginMediaPanel.vue'
import PluginObjectEditor from './PluginObjectEditor.vue'
import PluginVision from './PluginVision.vue'
import PluginKnowledge from './PluginKnowledge.vue'

const props = defineProps({ node: Object, projectId: String, revision: Number, descriptor: Object, write: Function, modes:Array })
const emit = defineEmits(['close','mode'])
const dialog = ref(null)
const plugin = computed(() => props.node.plugin)
const source = computed(() => (plugin.value.sourceRefs ?? plugin.value.assetRefs)?.[0])
const versionChanged = computed(() => props.descriptor && props.descriptor.bundleVersion !== plugin.value.bundleVersion)
const history = ref([])
const draft = ref(plugin.value.state)
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(plugin.value.state))
const layers = computed(() => props.descriptor?.editor?.layers || [])
const index = ref(0)
const layer = computed(() => layers.value[index.value])
const derived = computed(() => layer.value?.space === 'derived')
const image = computed(() => derived.value ? plugin.value.previewRef : source.value)
const ready = ref(null)
const receipts = ref([])
const previous = computed(() => receipts.value.find(r => r.bundleVersion === props.descriptor?.bundleVersion &&
  r.artifacts.some(a => a.preview && a.role === 'preview' && a.ref === plugin.value.previewRef)))
const refs = computed(() => [...new Set([...(plugin.value.assetRefs || []), plugin.value.previewRef,
  ...receipts.value.flatMap(r => r.artifacts.map(a => a.ref))].filter(Boolean))])
const agent = ref(null)
const masterKey=ref('')
const tools = computed(() => props.descriptor?.tools?.filter(t => !agent.value || agent.value.toolIds.includes(t.id)) || [])
const tool = ref(null)
const resumable = t => !!t?.outputSchema?.properties?.resume
const objectMode = computed(() => props.descriptor?.tools?.some(resumable) || !!plugin.value.objectVersion)
const objectBusy = ref(false)
const initialized = ref(false)
const commandLimit = computed(() => props.descriptor?.tools?.find(resumable)?.inputSchema?.properties?.options?.properties?.command?.maxLength)
const fields = computed(() => {
  const result = { ...tool.value?.inputSchema?.properties?.options?.properties }
  delete result.phase
  if (resumable(tool.value)) {
    delete result.resume
    delete result.command
    delete result.targets
    if (initialized.value || plugin.value.objectVersion) delete result.spec
    else if (result.spec) result.spec = { ...result.spec, title:'首次建档 · 已确认清单 JSON' }
  }
  return result
})
function visibleOutput(output) {
  if (!objectMode.value || !output?.resume) return output
  const result = { ...output }
  delete result.resume
  return result
}
const options = ref({})
watch(tools, list => { tool.value = list[0] }, { immediate: true })
watch([fields, previous, derived], () => {
  const values = {}
  for (const [key,field] of Object.entries(fields.value)) {
    values[key] = (derived.value && previous.value ? previous.value.output?.[key] : undefined)
      ?? field.const ?? props.descriptor?.defaults?.[key] ?? field.default ?? field.enum?.[0]
  }
  options.value = values
}, { immediate: true })
watch([image, index], () => { ready.value = null })

const editable = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const job = ref(null)
const review = ref(null)
const subjects = ref({})
const subjectsReady = computed(() => review.value?.subjectRefs?.every(id => Object.hasOwn(subjects.value, id)))
const status = { queued:'排队中', running:'处理中', committing:'提交中', needs_review:'等待人工确认', paused:'已暂停', succeeded:'已完成', failed:'执行失败', stale:'已失效', cancelled:'已取消' }
const mediaBusy = ref(false)
const locked = computed(() => busy.value || mediaBusy.value || !!review.value || job.value?.state === 'paused')
const canEdit = computed(() => editable.value && !!props.descriptor)
let disposed = false
let interrupt
const context = () => ({ bundleId: plugin.value.bundleId, bundleVersion: props.descriptor?.bundleVersion ?? plugin.value.bundleVersion,
  projectId: props.projectId, nodeId: props.node.id, revision: props.revision })
const rpc = (method, params, project) => pluginCall(method, params, { ...context(), ...project })
const write = fn => props.write(fn, props.node.id)
async function run(fn) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try { await fn() }
  catch (e) { error.value = [e.code, e.message].filter(Boolean).join(' · ') }
  finally { busy.value = false }
}
function change(key, value) {
  const next = { ...draft.value, [key]: value }
  if (layer.value?.space === 'source') {
    for (const item of layers.value.filter(l => l.space === 'derived')) {
      if (next[item.key]?.length) notice.value = '原图标注已变动，已清空衍生标注。保存后请重新生成预览。'
      next[item.key] = []
    }
  }
  history.value = [...history.value.slice(-49), draft.value]
  draft.value = next
}
async function save() {
  await write(project => rpc('nodes.saveState', { expectedNodeRevision: plugin.value.nodeRevision,
    stateVersion: plugin.value.stateVersion, state: draft.value, assetRefs: plugin.value.assetRefs }, project))
  draft.value = plugin.value.state
  history.value = []
  notice.value = '已保存标注与参数状态'
}
async function readReceipts() {
  const list = []
  for (const receiptId of [...(plugin.value.receiptIds || [])].reverse()) {
    try { list.push({ ...await rpc('artifacts.receipt', { receiptId }), receiptId }) }
    catch (e) { error.value = `回执 ${receiptId}：${e.message}` }
  }
  receipts.value = list
}
async function poll(initial, project) {
  const { jobId } = initial
  job.value = initial
  while (!disposed) {
    const result = await rpc('jobs.get', { jobId }, project)
    job.value = result
    if (!['queued','running','committing'].includes(result.state)) return result
    await new Promise(resolve => setTimeout(resolve, 600))
    if (interrupt) {
      const method = interrupt
      interrupt = null
      await rpc(method, { jobId }, project)
    }
  }
  throw new Error('编辑器已关闭')
}
async function execute(start) {
  interrupt = null
  const result = await write(async project => poll(await start(project), project))
  if (result.state === 'needs_review') {
    const item = await rpc('reviews.get', { reviewId: result.reviewId })
    if (item.state !== 'pending' || item.jobId !== result.jobId) throw new Error('审核已失效，请刷新')
    const phaseIndex = layers.value.findIndex(l => l.key === item.options?.phase)
    if (phaseIndex !== -1) index.value = phaseIndex
    else if (item.subjectRefs?.includes(plugin.value.previewRef)) {
      const i = layers.value.findIndex(l => l.space === 'derived')
      if (i !== -1) index.value = i
    }
    subjects.value = {}
    review.value = item
  } else if (result.state === 'succeeded') {
    await readReceipts()
    if (!result.receiptId) notice.value = '作业结束，未提交文件'
  }
}
async function start(project) {
  const params = pluginJob(props.descriptor, tool.value, source.value, layer.value, options.value, previous.value?.receiptId)
  if (resumable(tool.value) && params.options.spec) {
    let spec
    try { spec = JSON.parse(params.options.spec) } catch { throw new Error('请检查首次建档清单的 JSON 格式') }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec) || 'resume' in spec || ('base' in spec && 'log' in spec)) {
      throw new Error('请输入首次建档清单，恢复凭单由宿主管理')
    }
  }
  if(masterKey.value){params.masterKey=masterKey.value;params.input.assetRef=plugin.value.masters.find(m=>m.key===masterKey.value).ref}
  if (!agent.value) return rpc('jobs.start', params, project)
  const { contextRef, generation } = await rpc('agents.open', { agentId: agent.value.id, conversationId: props.node.id }, project)
  try { return await rpc('tools.invoke', { ...params, contextRef, generation }, project) }
  finally { rpc('agents.close', { contextRef }, project).catch(() => {}) }
}
function pauseReview() {
  return execute(async project => {
    const paused = await rpc('jobs.pause', { jobId: job.value.jobId }, project)
    review.value = null
    return paused
  })
}
function resolve(decision) {
  const { reviewId, bindingDigest } = review.value
  return execute(async project => {
    const result = await rpc('reviews.resolve', { reviewId, bindingDigest, decision, selection: {} }, project)
    review.value = null
    return result.job
  })
}
async function restore() {
  await readReceipts()
  if (!props.descriptor) return
  const result = await rpc('nodes.restore', {})
  editable.value = result.mode === 'editable' && result.node?.plugin?.nodeRevision === plugin.value.nodeRevision
  if (!editable.value) notice.value = result.reason || '版本已变化，请重新打开项目'
  else if (!versionChanged.value && result.lastJob && ['queued','running','committing','paused','needs_review'].includes(result.lastJob.state)) {
    await execute(() => result.lastJob)
  }
}
async function exportFiles() {
  const result = await window.walangxDesktop.exportPluginFiles({ projectId: props.projectId, nodeId: props.node.id, refs: refs.value })
  if (result.cancelled) { notice.value = '导出已取消'; return }
  const failed = result.items.filter(i => !i.ok)
  notice.value = `已导出 ${result.items.length - failed.length} 个文件`
  if (failed.length) error.value = `${failed.length} 个文件导出失败：${[...new Set(failed.map(i => i.code === 'EEXIST' ? '文件已存在，请选择其他目录' : i.code))].join('、')}`
}
function close() {
  if (!busy.value && !mediaBusy.value && !objectBusy.value && (!dirty.value || window.confirm('放弃未保存的节点修改？'))) emit('close')
}
onMounted(() => { dialog.value.showModal(); run(restore) })
onUnmounted(() => { disposed = true })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-labelledby="plugin-title" @cancel.prevent="close" @keydown.stop @pointerdown.stop @wheel.stop>
      <header><strong id="plugin-title">{{ plugin.title }} · v{{ plugin.bundleVersion }}</strong><button :disabled="busy || mediaBusy || objectBusy" @click="close">关闭</button></header>
      <small>{{ plugin.publisherId }} / {{ plugin.bundleId }} · 节点修订 {{ plugin.nodeRevision }}</small>
      <label v-if="canEdit && modes?.length>1">工作模式 <select :disabled="dirty||busy||mediaBusy||objectBusy||!!review" :value="plugin.type" @change="emit('mode',$event.target.value);$event.target.value=plugin.type"><option v-for="d in modes" :key="d.type" :value="d.type">{{d.title}}</option></select></label>
      <PluginObjectEditor v-if="objectMode && canEdit && !versionChanged" :context="context()" :write="write" :command-limit="commandLimit"
        :disabled="dirty || busy || mediaBusy || !!review || job?.state === 'paused'" @busy="objectBusy=$event" @initialized="initialized=$event"
        @saved="draft=plugin.state;history=[];readReceipts()" />
      <div class="columns" :inert="objectBusy">
        <main v-if="canEdit && layer">
          <button v-for="(l,i) in layers" :key="l.key" :aria-pressed="index === i" :disabled="locked || (l.space === 'derived' && (!previous || dirty || plugin.previewStale))" @click="index = i">
            {{ l.space === 'derived' ? '预览' : '原图' }} · {{ l.key }} {{ draft[l.key]?.length }}/{{ l.max }}
          </button>
          <PluginAnnotationEditor v-if="image" :key="`${index}:${image}`" :layer="layer" :points="draft[layer.key] || []" :readonly="locked"
            :src="pluginPreview(projectId,image)" @change="change(layer.key,$event)" @ready="ready = $event; if (!$event) error = '图像加载失败，请重新打开节点'" />
        </main>
        <main v-else>
          <img v-if="plugin.previewRef || source" :src="pluginPreview(projectId,plugin.previewRef || source)" alt="节点预览" />
          <PluginFields v-if="canEdit" :fields="descriptor.stateSchema.properties" :values="draft" :readonly="locked" @change="change" />
          <p v-else>{{ busy ? '正在恢复节点…' : '插件不可用或版本不匹配，保留只读预览。' }}</p>
        </main>
        <aside>
          <section v-if="review">
            <strong>人工审核 · {{ review.reason }}</strong>
            <p>{{ review.action }}</p>
            <div v-for="subject in review.subjectRefs" :key="subject">
              <img :src="pluginPreview(projectId,subject)" alt="审核绑定图"
                @load="subjects = {...subjects, [subject]: `${$event.target.naturalWidth} × ${$event.target.naturalHeight} px`}" @error="error = '审核图像加载失败，请重新打开节点'" />
              <small>{{ subject }} · {{ subjects[subject] }}</small>
            </div>
            <p>{{ job.command }} · 有效期至 {{ new Date(review.expiresAt).toLocaleString() }}</p>
            <pre>{{ review.options }}</pre>
            <details><summary>核对标注、素材与摘要</summary><pre>{{ review.annotations }}</pre><pre>{{ review.assets }}</pre>{{ review.bindingDigest }}</details>
            <button v-if="job.checkpointRef" :disabled="busy" @click="run(pauseReview)">暂停</button>
            <button :disabled="busy" @click="run(() => resolve('reject'))">拒绝</button>
            <button class="primary" :disabled="busy || !canEdit || dirty || !subjectsReady || (layer && !ready) || !!review.selectionSchema?.required?.length" @click="run(() => resolve('approve'))">确认并继续</button>
          </section>
          <template v-else-if="canEdit">
            <button :disabled="locked || !history.length" @click="draft = history.pop()">撤销</button>
            <button :disabled="locked || (!dirty && !versionChanged)" @click="run(save)">{{ versionChanged ? `使用 v${descriptor.bundleVersion} 保存节点` : '保存节点' }}</button>
            <label v-if="plugin.masters?.length">处理原件<select v-model="masterKey" :disabled="locked"><option value="">节点原始素材</option><option v-for="m in plugin.masters" :key="m.key" :value="m.key">{{m.key}} · 已确认 PNG</option></select></label>
            <label>智能体<select v-model="agent" :disabled="locked"><option :value="null">直接运行</option><option v-for="a in descriptor.agents" :key="a.id" :value="a">{{ a.title }}</option></select></label>
            <label>命令<select v-model="tool" :disabled="locked"><option v-for="t in tools" :key="t.id" :value="t">{{ t.title }}</option></select></label>
            <PluginFields :fields="fields" :values="options" :readonly="locked" @change="(key,value) => options = {...options,[key]:value}" />
            <button class="primary" :disabled="locked || dirty || versionChanged || !tool || (layer && !ready)" @click="run(() => execute(start))">{{ dirty || versionChanged ? '请先保存节点' : '运行当前命令' }}</button>
          </template>
          <p role="status">{{ notice || (busy ? '处理中…' : '') }} {{ status[job?.state] }} {{ job?.errorCode }}</p>
          <p v-if="error" role="alert">{{ error }}</p>
          <template v-if="busy && ['queued','running'].includes(job?.state)">
            <progress :value="job.progress ?? undefined" max="1" />
            <button :disabled="job.state !== 'running' || !job.checkpointRef" @click="interrupt = 'jobs.pause'">暂停</button><button @click="interrupt = 'jobs.cancel'">取消作业</button>
          </template>
          <template v-if="job?.state === 'paused' && !busy">
            <button @click="run(() => execute(project => rpc('jobs.resume',{jobId:job.jobId,checkpointRef:job.checkpointRef},project)))">继续作业</button>
            <button @click="run(() => execute(project => rpc('jobs.cancel',{jobId:job.jobId},project)))">取消作业</button>
          </template>
          <p v-if="plugin.previewStale">历史预览已失效，请使用原图重新生成。</p>
          <details v-for="r in receipts" :key="r.receiptId"><summary>回执 · {{ r.receiptId }}</summary>
            <template v-for="a in r.artifacts" :key="a.ref"><img v-if="a.preview" loading="lazy" :src="pluginPreview(projectId,a.ref)" alt="历史预览" /></template>
            <pre>{{ visibleOutput(r.output) }}</pre>
          </details>
          <button :disabled="busy || mediaBusy || !refs.length" @click="run(exportFiles)">导出原件与产物 ({{ refs.length }})</button>
          <PluginStudioTools v-if="!busy && !dirty && !review && job?.state!=='paused'" :inert="mediaBusy" :context="context()" :plugin="plugin" :write="write" :editable="canEdit && !versionChanged" :descriptor="descriptor" :layer="layer" @saved="draft=plugin.state;history=[];readReceipts()" />
        </aside>
      </div>
      <!-- H8 / H11: 独立视觉复核与项目经验面板 -->
      <section v-if="canEdit && initialized && !dirty && !busy && !review && !versionChanged" :inert="mediaBusy||objectBusy" :key="plugin.nodeRevision">
        <PluginVision :context="context()" />
        <PluginKnowledge :context="context()" />
      </section>
      <PluginMediaPanel v-if="canEdit && !versionChanged && !dirty && !busy && !review && job?.state !== 'paused'" :inert="objectBusy"
        :context="context()" :receipts="receipts" :write="write" @busy="mediaBusy = $event" @saved="draft=plugin.state;history=[];readReceipts()" />
      <PluginInstances v-if="plugin.masters?.length && canEdit && !versionChanged && !dirty && !busy && !review && job?.state !== 'paused'" :inert="mediaBusy || objectBusy" :context="context()" :masters="plugin.masters" :receipts="receipts" :write="write" @saved="draft=plugin.state;history=[];readReceipts()" />
    </dialog>
  </Teleport>
</template>

<style scoped>
dialog { margin:auto; box-sizing:border-box; width:min(1080px,94vw); max-height:92vh; overflow:auto; overscroll-behavior:contain; background:#18202b; color:#eef4ff; border:1px solid #495871; border-radius:16px; padding:20px; font:14px/1.55 system-ui; overflow-wrap:anywhere; color-scheme:dark }
dialog::backdrop { background:#060912aa }
header { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:17px }
.columns { display:grid; grid-template-columns:minmax(0,1fr) minmax(260px,32%); gap:20px; margin-top:16px }
aside { min-width:0; background:#101822; padding:16px; border-radius:12px }
aside img { display:block; max-height:100px; margin:8px 0 }
img { max-width:100%; max-height:52vh }
pre { white-space:pre-wrap; user-select:text }
small { color:#bbcbe1; font-size:12px }
dialog :deep(:is(button,input,select)) { box-sizing:border-box; max-width:100%; min-height:34px; margin:3px; border:1px solid #53647c; border-radius:7px; background:#243244; color:inherit; padding:5px 9px; font:inherit }
aside :deep(label) { display:grid; margin:10px 0 }
dialog :deep(button), summary { cursor:pointer }
dialog :deep(:disabled) { opacity:.55; cursor:default }
dialog :deep(button:hover:not(:disabled)),dialog :deep([aria-pressed=true]) { border-color:#86d7ff; color:#86d7ff }
dialog :deep(button.primary:not(:disabled)) { background:#b5e6ff; color:#12283a }
[role=alert] { color:#ffb9ab }
@media(max-width:760px) { .columns { grid-template-columns:minmax(0,1fr) } }
</style>
