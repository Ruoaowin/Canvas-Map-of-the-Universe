<script setup>
import { computed, ref, watch } from 'vue'
import { pluginCall } from '../utils/pluginSdk.js'

const props = defineProps({ context:Object, write:Function, disabled:Boolean, commandLimit:Number })
const emit = defineEmits(['busy','initialized','saved'])
const snapshot = ref(null)
const selection = ref(null)
const proposal = ref(null)
const versions = ref([])
const text = ref('')
const error = ref('')
const busy = ref(false)
const canvas = ref(null)
const drag = ref(null)
const original = ref(false)
const locked = computed(() => props.disabled || busy.value)
const scene = computed(() => (!original.value && proposal.value?.scene) || snapshot.value?.scene)
const ids = computed(() => selection.value?.selectedIds || [])
const thumbnails=computed(()=>new Map((snapshot.value?.thumbnails||[]).map(t=>[t.key,`data:image/png;base64,${t.png}`])))
const selected = computed(() => new Set(ids.value))
const affected = computed(() => new Set(proposal.value?.affectedIds))
const binding = () => ({ baseRevision:snapshot.value.baseRevision, inputDigest:snapshot.value.inputDigest })
const call = (method, params = {}) => pluginCall(method, params, props.context)
let dismissed, reloadRequested = false

async function load() {
  drag.value = proposal.value = snapshot.value = null
  versions.value = []
  let data
  try { data = await call('project.readSnapshot') }
  catch (e) {
    if (e.code !== 'NOT_FOUND') throw e
    emit('initialized', false)
    return
  }
  snapshot.value = data
  selection.value = data.selection
  original.value = false
  if (data.pending?.proposalId && data.pending.proposalId !== dismissed) proposal.value = data.pending
  emit('initialized', true)
  versions.value = (await call('project.history')).items
}
async function run(fn, previousError = '') {
  if (locked.value) return
  busy.value = true
  emit('busy', true)
  error.value = previousError
  try { await fn() }
  catch (e) {
    error.value = [e.code,e.message].filter(Boolean).join(' · ')
    if (fn !== load && /STALE|CONFLICT|REVISION|DIGEST|EXPIRED|INPUT_CHANGED/.test(e.code)) reloadRequested = true
  } finally {
    busy.value = false
    emit('busy', false)
    if (reloadRequested) refresh(error.value)
  }
}
function refresh(previousError = '') {
  reloadRequested = busy.value
  if (!busy.value) run(load, previousError)
}
watch([() => props.context.revision, () => props.disabled], () => {
  drag.value = null
  if (!props.disabled) refresh()
}, { immediate:true })

async function choose(scope) {
  const data = await call('objects.selection', { ...binding(), ...scope })
  selection.value = data.selection || data
}
function select(scope) {
  if (!proposal.value) run(() => choose(scope))
}
async function propose(input) {
  const data = await call('objects.propose', { ...binding(), ...input })
  original.value = false
  proposal.value = data
  snapshot.value.messages = [...(snapshot.value.messages || []), {role:'user',content:input.text || '选区编辑'}, {role:'assistant',content:data.summary}].slice(-80)
}
function move(targets, dx, dy) {
  return propose({ operations:targets.map(id => ({ type:'move', id, dx, dy })) })
}
function dismiss() {
  dismissed = proposal.value.proposalId
  proposal.value = null
  select({ids:ids.value})
}
function apply(change) {
  run(async () => {
    const method = change.proposalId ? 'project.commitPatch' : 'project.restore'
    const params = { ...binding(), ...change }
    const requestId = crypto.randomUUID()
    await props.write(async project => {
      const reply = await window.walangxDesktop.pluginStudio({ ...props.context, ...project, apiVersion:'1.0', requestId, method, params })
      if (!reply.ok || reply.requestId !== requestId) throw Object.assign(new Error(reply.error?.message || '项目回执不匹配'), { code:reply.error?.code })
      return reply.data
    })
    proposal.value = null
    if (change.proposalId) text.value = ''
    emit('saved')
    reloadRequested = true
  })
}

// Screen CTM accounts for SVG letterboxing, dialog scrolling and display scale.
function position(e) {
  const p = new DOMPoint(e.clientX,e.clientY).matrixTransform(canvas.value.getScreenCTM().inverse())
  return { x:Math.max(0,Math.min(scene.value.width, Math.round(p.x))), y:Math.max(0,Math.min(scene.value.height, Math.round(p.y))) }
}
function start(e) {
  if (locked.value || proposal.value || drag.value || e.button !== 0) return
  const id = e.target.closest('[data-object]')?.dataset.object
  canvas.value.focus({ preventScroll:true })
  canvas.value.setPointerCapture(e.pointerId)
  drag.value = { id, pointer:e.pointerId, start:position(e), left:e.clientX, top:e.clientY, dx:0, dy:0 }
}
function track(e) {
  const d = drag.value
  if (!d || d.pointer !== e.pointerId) return
  const p = position(e)
  const moved = Math.hypot(e.clientX-d.left,e.clientY-d.top) >= 4
  d.dx = moved ? p.x-d.start.x : 0
  d.dy = moved ? p.y-d.start.y : 0
}
function bounds(d) {
  return { x:d.start.x+Math.min(0,d.dx), y:d.start.y+Math.min(0,d.dy), width:Math.abs(d.dx), height:Math.abs(d.dy) }
}
const box = computed(() => drag.value && !drag.value.id ? bounds(drag.value) : selection.value?.rect)
function finish(e) {
  const d = drag.value
  if (!d || d.pointer !== e.pointerId) return
  track(e)
  drag.value = null
  if (!d.dx && !d.dy) {
    if (e.shiftKey && d.id) select({ ids:selected.value.has(d.id) ? ids.value.filter(id => id !== d.id) : [...ids.value,d.id] })
    else select(d.id ? { ids:[d.id] } : { point:d.start })
  } else if (!d.id) {
    if (d.dx && d.dy) select({ rect:bounds(d) })
  } else if (!scene.value.instances.find(i => i.id === d.id)?.locked) {
    run(async () => {
      if (!selected.value.has(d.id)) await choose({ ids:[d.id] })
      await move([d.id],d.dx,d.dy)
    })
  } else error.value = '该对象已锁定'
}
function transform(item) {
  const delta = !item.locked && drag.value?.id === item.id ? drag.value : null
  return `translate(${Number(item.cx)+(delta?.dx || 0)} ${Number(item.cy)+(delta?.dy || 0)}) rotate(${Number(item.rotation) || 0})`
}
function keydown(e) {
  if (e.key === 'Escape') {
    e.preventDefault()
    if (drag.value) drag.value = null
    else if (!locked.value && proposal.value) dismiss()
    else select({ ids:[] })
    return
  }
  if (locked.value || proposal.value || drag.value) return
  const delta = { ArrowUp:[0,-1], ArrowDown:[0,1], ArrowLeft:[-1,0], ArrowRight:[1,0] }[e.key]
  if (delta && ids.value.length) {
    e.preventDefault()
    const step = e.shiftKey ? 10 : 1
    run(() => move(ids.value,delta[0]*step,delta[1]*step))
  }
}
</script>

<template>
  <section class="objects" aria-label="对象编辑" :aria-busy="busy">
    <div role="status">{{ busy ? '正在同步对象…' : disabled ? '完成当前操作后可继续编辑对象' : '' }}</div>
    <div v-if="error" role="alert">{{ error }} <button :disabled="locked" @click="run(load)">重新读取</button></div>
    <p v-else-if="!scene && !locked">首次建档：在下方命令表单选择编辑操作，填入已确认的清单 JSON 并运行。</p>
    <div v-if="scene" class="workspace">
      <div>
        <strong>{{ proposal && !original ? '提案预览 · 尚未采用' : '对象布局' }}</strong> · {{ scene.width }} × {{ scene.height }} px
        <svg ref="canvas" :viewBox="`0 0 ${scene.width} ${scene.height}`" tabindex="0" aria-label="对象画布，方向键移动选区" :aria-disabled="locked || !!proposal"
          @pointerdown.prevent="start" @pointermove="track" @pointerup="finish" @lostpointercapture="drag=null" @pointercancel="drag=null" @keydown="keydown">
          <rect width="100%" height="100%" fill="#233244" />
          <g v-for="item in scene.instances" :key="item.id" :data-object="item.id" :transform="transform(item)"
            :class="{ chosen:selected.has(item.id), affected:affected.has(item.id), fixed:item.locked }">
            <title>{{ item.id }} · {{ item.title }} {{ item.locked ? '已锁定' : '' }}</title>
            <rect :x="-item.w/2" :y="-item.h/2" :width="Number(item.w)" :height="Number(item.h)" rx="4" />
            <image v-if="thumbnails.has(item.key)" :href="thumbnails.get(item.key)" :x="-item.w/2" :y="-item.h/2" :width="item.w" :height="item.h" preserveAspectRatio="none" />
            <text v-else text-anchor="middle" dominant-baseline="middle" :font-size="Math.min(item.w/4,item.h/2)">{{ item.id }}</text>
          </g>
          <rect v-if="box" class="box" :x="box.x" :y="box.y" :width="box.width ?? box.w" :height="box.height ?? box.h" />
        </svg>
        <small>几何示意 · 拖动单个对象，空白处框选。Shift 点选增减对象，方向键移动 1 px，Shift 加速至 10 px。Esc 取消。</small>
      </div>
      <div class="controls">
        <strong :title="snapshot.versionId">版本 {{ snapshot.versionId?.slice?.(0,8) || snapshot.versionId }} · 修订 {{ snapshot.baseRevision }}</strong>
        <div>
          <button v-for="(label,action) in {undo:'撤销',redo:'重做'}" :key="action" :disabled="locked || !!proposal" @click="apply({action})">{{ label }}</button>
          <button :disabled="locked || !!proposal" @click="select({ids:[]})">清空选区</button>
        </div>
        <details><summary>版本历史 ({{ versions.length }})</summary>
          <div class="scroll"><div v-for="v in versions" :key="v.versionId">
            <button :disabled="locked || !!proposal || v.versionId === snapshot.versionId" @click="apply({versionId:v.versionId})">{{ v.versionId === snapshot.versionId ? '当前' : '恢复' }} · {{ v.versionId }}</button>
            {{ v.summary }} <small>{{ new Date(v.createdAt).toLocaleString() }}</small>
          </div></div>
        </details>
        <strong aria-live="polite">已选 {{ ids.length }} / {{ scene.instances.length }} · {{ ids.join('、') || '未选择对象' }}</strong>
        <div class="scroll" @keydown="keydown">
          <button v-for="item in scene.instances" :key="item.id" :aria-pressed="selected.has(item.id)" :disabled="locked || !!proposal" @click="select({ids:[item.id]})">
            {{ item.id }} · {{ item.title }} ({{ item.cx }}, {{ item.cy }}) {{ item.locked ? '已锁定' : '' }}
          </button>
        </div>
        <div v-if="snapshot.messages?.length" class="scroll" role="log" aria-label="已保存对话">
          <div v-for="(m,i) in snapshot.messages" :key="i"><b>{{ m.role === 'user' ? '我' : '助手' }}：</b>{{ m.content }}</div>
        </div>
        <div v-if="proposal" class="review">
          <strong>{{ proposal.summary }}</strong>
          <div>影响对象：{{ proposal.affectedIds?.join('、') || '无' }}</div>
          <div v-if="proposal.conflicts?.length" role="alert">冲突：{{ proposal.conflicts }}</div>
          <details><summary>修改前后明细</summary><pre class="scroll">修改前：{{ proposal.before }}<br>修改后：{{ proposal.after }}</pre></details>
          <button @click="original=!original">{{ original ? '查看提案' : '查看原版' }}</button>
          <button :disabled="locked" @click="dismiss">关闭预览</button>
          <button class="primary" :disabled="locked || original || !proposal.proposalId || !proposal.scene || !!proposal.conflicts?.length" @click="apply({proposalId:proposal.proposalId})">采用提案</button>
        </div>
        <form v-else @submit.prevent="run(() => propose({text:text.trim()}))">
          <label>编辑指令<input v-model="text" :disabled="locked" :maxlength="commandLimit" placeholder="例如：下移 12 像素" /></label>
          <button class="primary" :disabled="locked || !text.trim()">预览修改</button>
        </form>
      </div>
    </div>
  </section>
</template>

<style scoped>
.objects { margin-top:12px; overflow-wrap:anywhere }
.workspace { display:grid; grid-template-columns:minmax(0,1.3fr) minmax(0,1fr); gap:16px; padding:14px; background:#101822; border-radius:12px }
.controls { display:grid; grid-template-columns:minmax(0,1fr); align-content:start; gap:8px }
svg { display:block; width:100%; height:clamp(280px,50vh,620px); margin:8px 0; touch-action:none; user-select:none; cursor:crosshair }
g { cursor:grab; fill:#405774; stroke:#c3d2e8 }
g.fixed { cursor:not-allowed; stroke-dasharray:4 3; fill:#414552 }
g.chosen { fill:#126481; stroke:#93e6ff; stroke-width:3 }
g.affected { stroke:#ffcd78; stroke-width:3 }
rect { vector-effect:non-scaling-stroke }
text { fill:white; stroke:none; pointer-events:none }
.box { stroke:#93e6ff; stroke-dasharray:5 3; fill:#93e6ff14; pointer-events:none }
.scroll { max-height:148px; overflow:auto; white-space:pre-wrap; user-select:text }
.review { padding:8px; border-left:3px solid #ffcd78 }
summary { cursor:pointer; color:#b5e6ff }
[role=alert] { color:#ffb9ab }
small { color:#bbcbe1 }
:focus-visible { outline:2px solid #86d7ff; outline-offset:1px }
@media(max-width:760px) { .workspace { grid-template-columns:minmax(0,1fr) } }
</style>
