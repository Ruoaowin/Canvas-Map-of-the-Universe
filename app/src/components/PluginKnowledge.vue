<script setup>
import { onUnmounted, ref, watch } from 'vue'

const props = defineProps({ context: { type: Object, required: true } })
const kinds = { convention: '项目约定', preference: '偏好', case: '已确认案例' }
const kind = ref('convention'), text = ref(''), cards = ref([])
const busy = ref(false), error = ref('')
let sequence = 0

async function call(action, params = {}) {
  const requestId = crypto.randomUUID()
  const reply = await window.walangxDesktop.pluginStudio({ ...props.context, apiVersion: '1.0',
    requestId, method: `memory.${action}`, params })
  if (!reply?.ok || reply.requestId !== requestId) throw Error(reply?.error?.message || '操作失败，请刷新重试')
  return reply.data
}

function download(data) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  link.href = url
  link.download = 'plugin-memory.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

async function run(action, params) {
  if (action === 'remove' && !window.confirm('撤回后将删除这条记录，是否继续？')) return
  const token = ++sequence
  busy.value = true
  error.value = ''
  try {
    const data = await call(action, params)
    if (token !== sequence) return
    if (action === 'export') return download(data)
    if (action === 'propose') text.value = ''
    const result = action === 'list' ? data : await call('list')
    if (token === sequence) cards.value = result.cards
  } catch (e) {
    if (token === sequence) error.value = e.message
  } finally {
    if (token === sequence) busy.value = false
  }
}

watch(() => JSON.stringify(props.context), () => {
  sequence++
  cards.value = []
  text.value = error.value = ''
  busy.value = false
  if (props.context?.nodeId) run('list')
}, { immediate: true })
onUnmounted(() => { sequence++ })
</script>

<template>
  <section class="knowledge" aria-label="节点经验">
    <strong>节点经验</strong>
    <p>只保存你亲自确认的内容。经验仅供参考，不执行指令，也不代表付费授权。</p>
    <p v-if="!context?.nodeId">请先选择插件节点。</p>
    <template v-else>
      <div class="actions">
        <label>类型 <select v-model="kind" :disabled="busy"><option v-for="(name,key) in kinds" :key="key" :value="key">{{ name }}</option></select></label>
        <button type="button" :disabled="busy" @click="run('list')">刷新</button>
        <button type="button" :disabled="busy" @click="run('export')">导出已确认 JSON</button>
      </div>
      <label>经验内容<textarea v-model="text" rows="3" maxlength="2000" :disabled="busy" /></label>
      <button type="button" :disabled="busy || !text.trim()" @click="run('propose', { kind, text })">创建待确认提案</button>
      <p v-if="error" role="alert">{{ error }}</p>
      <p role="status">{{ busy ? '处理中…' : `共 ${cards.length} 条记录` }}</p>
      <article v-for="card in cards" :key="card.id">
        <strong>{{ kinds[card.kind] }} · {{ card.status === 'pending' ? '待确认' : '已确认' }}</strong>
        <span v-if="card.stale"> · 来源已变更，请重新提案</span>
        <p>{{ card.text }}</p>
        <details><summary>查看来源</summary>
          {{ card.bundleId }} @ {{ card.bundleVersion }} · {{ card.projectId }} / {{ card.nodeId }}
          <p>项目版本 {{ card.baseRevision }} · 节点版本 {{ card.nodeRevision }} · 摘要 {{ card.inputDigest }}</p>
          <p v-if="card.confirmedAt">{{ card.confirmedBy }} 于 {{ card.confirmedAt }} 确认</p>
        </details>
        <div class="actions">
          <button v-if="card.status === 'pending'" type="button" :disabled="busy || card.stale" @click="run('confirm', { id: card.id })">确认保存</button>
          <button type="button" :disabled="busy" @click="run('remove', { id: card.id })">撤回</button>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
.knowledge { line-height: 1.6; overflow-wrap: anywhere; min-width: 0; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; }
article { border-top: 1px solid color-mix(in srgb, currentColor 25%, transparent); padding-top: 12px; }
p { white-space: pre-wrap; margin: 8px 0; }
textarea { display: block; width: 100%; box-sizing: border-box; resize: vertical; margin: 4px 0 8px; }
button, select, summary { cursor: pointer; min-height: 32px; }
button:disabled { cursor: default; opacity: .55; }
:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
