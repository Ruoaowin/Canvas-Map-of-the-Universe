<script setup>
import { computed, ref } from 'vue'
import TaskCard from './lalang-cards/TaskCard.vue'
import { pluginPreview } from '../utils/pluginSdk.js'

const props = defineProps({ row:Object, projectId:String, busy:Boolean })
const emit = defineEmits(['action'])
const correction=ref(props.row.correction||'')
const sourceReady = ref(false), outputReady = ref(false), reviewed = ref(false), dark = ref(false)
const status = { queued:'排队中', submitting:'正在提交', processing:'生成中', completed:'校验中', cancelled:'已取消',
  unknown:'提交状态未知', failed:'生成失败', reviewing:'待视觉复核', regenerate:'技术校验未通过', rejected:'已退回', bound:'已绑定' }
const waiting = computed(() => props.row.status === 'confirmation_required')
const running = computed(() => ['queued','submitting','processing','completed'].includes(props.row.status))
const disabled = computed(() => props.busy || props.row.latest === false)
const meta = computed(() => {
  const { task, modelId } = props.row
  return [
    { label:'生成模型', value:task?.model || modelId },
    { label:'渠道 / 模型 ID', value:[task?.source,modelId].filter(Boolean).join(' / ') },
    { label:'输出', value:'原生透明 PNG · 1 张' },
    { label:'规格', value:[props.row.ratio || task?.parameters?.ratio,props.row.resolution || task?.parameters?.resolution].filter(Boolean).join(' · ') || '见任务单' },
  ]
})
</script>

<template>
  <section class="item">
    <strong>{{ row.key }} · {{ row.title }} · 第 {{ row.attempt }} 次{{ row.latest === false ? '（历史）' : '' }}</strong>
    <figure v-if="waiting || row.status === 'reviewing'">
      <figcaption>{{ waiting ? '确认后将外发这张原图' : '参考原图' }}</figcaption>
      <img :src="pluginPreview(projectId,row.assetRef)" alt="外发原图" @load="sourceReady = true" @error="sourceReady = false" />
      <small v-if="!sourceReady">等待原图加载，若加载失败请重新打开节点。</small>
    </figure>
    <TaskCard :title="row.title" :status="status[row.status] || row.status || '未知'" :meta="meta"
      :instruction="row.prompt" :busy="disabled" :configuration-error="sourceReady ? '' : '请先核对原图'"
      :billing="row.estimate?.display || '费用未知，请核对服务商计费规则'" :error="row.error || row.task?.pollError || ''"
      @confirm="waiting && sourceReady && !disabled && emit('action','confirm')" @cancel="emit('action','cancel')" />
    <details><summary>任务与来源 · {{ row.task?.id || row.id }}</summary>
      原图 {{ row.assetRef }} · SHA-256 {{ row.sourceSha256 }}<br />任务单 {{ row.metadataRef }}<br />结果 {{ row.outputRef || '—' }}
      <p v-if="row.outputSha256">原件 SHA-256 {{ row.outputSha256 }}</p>
      <pre v-if="row.alpha">Alpha / 边距：{{ row.alpha }}</pre>
    </details>
    <div v-if="running" role="status">
      <progress :value="row.progress || undefined" max="100" aria-label="生图进度" /> {{ row.progress || 0 }}%
    </div>
    <figure v-if="row.outputRef">
      <figcaption>模型原始 PNG <button :aria-pressed="dark" @click="dark = !dark">切换深浅底</button></figcaption>
      <img :class="{ dark }" :src="pluginPreview(projectId,row.outputRef)" alt="模型原始 PNG"
        @load="outputReady = true" @error="outputReady = reviewed = false" />
      <small v-if="!outputReady">等待原件加载，若加载失败请重新打开节点。</small>
    </figure>
    <template v-if="row.status === 'reviewing' && row.latest !== false">
      <label><input type="checkbox" v-model="reviewed" :disabled="busy || !outputReady || !sourceReady" />已核对造型、透明背景与边缘，无错型、白底、棋盘格或截边</label>
      <button :disabled="busy" @click="emit('action','reject')">退回此项</button>
      <button class="primary" :disabled="busy || !reviewed || !outputReady || !sourceReady" @click="emit('action','bindOutput')">确认外观并绑定原件</button>
    </template>
    <p v-if="row.status === 'unknown' || row.task?.submission?.outcome === 'unknown'">上游提交状态未知，请先核对服务商记录，避免重复扣费。</p>
    <template v-else-if="row.latest !== false && ['failed','regenerate','rejected','cancelled'].includes(row.status)">
      <label>修正要求<textarea v-model="correction" maxlength="800" placeholder="说明需要排除的内容或保留的细节" /></label>
      <button :disabled="busy" @click="emit('action','retry',correction.trim())">仅重试此项 · 重新待确认</button>
    </template>
  </section>
</template>

<style scoped>
.item { min-width:0; border:1px solid #495871; border-radius:10px; padding:12px; --ui-surface:#18202b; --ui-text:#eef4ff; --ui-muted:#bbcbe1; --ui-link:#b5e6ff; --ui-danger:#ffb9ab }
.item :deep(.lc-task) { margin:8px 0; box-sizing:border-box; max-width:100% }
.item :deep(.lc-task-foot) { flex-wrap:wrap }
.item :deep(.lc-task-ins), pre { white-space:pre-wrap; user-select:text }
figure { margin:8px 0 }
img { display:block; width:100%; max-height:50vh; object-fit:contain; background:white; border-radius:6px }
.dark { background:#080c12 }
summary { cursor:pointer; color:#b5e6ff }
details { user-select:text; font-size:12px }
label { display:flex; align-items:center; gap:8px; margin:8px 0 }
</style>
