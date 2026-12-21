<script setup>
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import CustomSelect from '../CustomSelect.vue'
import MediaModelPicker from './MediaModelPicker.vue'
import { isDesktopStudio } from '../../utils/desktopStudio.js'
const props=defineProps({task:{type:Object,required:true},api:{type:Function,required:true},isCurrent:{type:Function,required:true},autoPoll:{type:Boolean,default:true},fixedParameters:{type:Boolean,default:false}})
const emit=defineEmits(['update','completed'])
const busy=ref(false),error=ref(''),prompt=ref(props.task.prompt),parameters=ref({...props.task.parameters});let timer=null,disposed=false,reading=false
const waiting=computed(()=>props.task.status==='confirmation_required')
const fieldId = useId()
const options = values => values.map(value => ({ value, label: value }))
const imageRatios = options(['1:1','16:9','9:16','3:2','2:3','4:3','3:4'])
const videoRatios = options(['16:9','9:16'])
const imageResolutions = options(['1K','2K','4K'])
const videoResolutions = options(['720p','1080p'])
const isVideo = computed(() => props.task.kind === 'video')
const canChoose = computed(()=>isDesktopStudio && waiting.value && !props.fixedParameters && !!props.task.feature)
const taskModel = task => task.source==='custom' ? 'desktop:'+task.modelId : task.modelId
const modelId = ref(taskModel(props.task))
const modelOptions = ref([])
const selectedModel = computed(()=>modelOptions.value.find(m=>m.value===modelId.value))
const billingSource = computed(()=>selectedModel.value?.source || props.task.source)
const choices = (values,defaults) => Array.isArray(values) && values.length && values.every(v=>typeof v==='string') ? options(values) : defaults
const ratios = computed(()=>choices(selectedModel.value?.ratios,isVideo.value?videoRatios:imageRatios))
const resolutions = computed(()=>choices(selectedModel.value?.resolutions,isVideo.value?videoResolutions:imageResolutions))
function adjustParameters() {
  for (const [key,list] of [['ratio',ratios.value],['resolution',resolutions.value]]) {
    if(!list.some(o=>o.value===parameters.value[key])) parameters.value[key]=list.find(o=>o.value==='1:1')?.value || list[0].value
  }
}
async function loadModels(){
  if(!canChoose.value)return
  const id=props.task.id
  try {
    const result=await props.api('GET','/api/desktop/tasks/'+encodeURIComponent(id)+'/models')
    if(disposed || id!==props.task.id || !waiting.value)return
    modelOptions.value=result.options || []
    if(selectedModel.value)adjustParameters()
  } catch { if(!disposed)error.value='候选模型加载失败，仍可使用当前模型。' }
}
const numericKey = computed(() => isVideo.value ? 'duration' : 'count')
const numericLabel = computed(() => isVideo.value ? '时长（秒）' : '数量')
const numericMax = computed(() => isVideo.value ? Math.max(30, Number(props.task.parameters?.duration) || 0) : 4)
const numericValue = computed({
  get: () => parameters.value[numericKey.value],
  set: value => { parameters.value[numericKey.value] = value },
})
function normalizeNumber(value) {
  const number = Number(value)
  return Math.min(numericMax.value, Math.max(1, Number.isFinite(number) ? Math.round(number) : 1))
}
function stepNumber(delta) {
  numericValue.value = normalizeNumber(normalizeNumber(numericValue.value) + delta)
}
const patch=task=>{if(!disposed&&props.isCurrent()){const completed=props.task.status!=='completed'&&task.status==='completed';emit('update',task);if(completed)emit('completed',task)}}
function schedule() {
  clearTimeout(timer)
  if (props.autoPoll && !disposed && props.isCurrent() && ['submitting', 'processing'].includes(props.task.status)) timer = setTimeout(read, 4000)
}
async function read() {
  if (reading || disposed || !props.isCurrent()) return
  reading = true
  const current = props.task
  try {
    const result = await props.api('GET', '/api/me/custom-api/tasks/' + encodeURIComponent(current.id))
    if (props.task === current) patch(result.task)
  } catch (reason) {
    if (props.isCurrent()) error.value = reason.message
  } finally {
    reading = false
    schedule()
  }
}
async function modelsUpdated(){try{const result=await props.api('GET','/api/me/custom-api/tasks/'+encodeURIComponent(props.task.id));if(!disposed&&props.isCurrent())emit('update',result.task)}catch(reason){if(props.isCurrent())error.value=reason.message}}
defineExpose({confirmPending:()=>waiting.value && !props.fixedParameters && !busy.value ? act('confirm') : false})
async function act(operation) {
  if (busy.value || !props.isCurrent()) return
  busy.value = true
  error.value = ''
  try {
    const path = '/api/me/custom-api/tasks/' + encodeURIComponent(props.task.id)
    if (operation === 'confirm' && !props.fixedParameters) {
      parameters.value[numericKey.value] = normalizeNumber(numericValue.value)
      const result = await props.api('PUT', path, { prompt: prompt.value, parameters: parameters.value })
      if(disposed || !props.isCurrent() || result.task.status!=='confirmation_required') throw Error('任务或模型已变化，请重新确认。')
      patch(result.task)
    }
    const result = await props.api('POST', path + '/' + operation, operation==='confirm' && props.task.revision!==undefined ? {revision:props.task.revision} : {})
    patch(result.task)
    schedule()
    return result.task.status
  } catch (reason) {
    if (props.isCurrent()) error.value = reason.message
  } finally {
    busy.value = false
  }
}
watch(() => [props.task.status, props.autoPoll], schedule)
onMounted(() => { if (props.autoPoll) void read(); void loadModels() })
onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
</script>
<template>
 <section class="custom-api-task" :aria-busy="busy||['submitting','processing'].includes(task.status)">
  <header><strong>{{ task.kind==='video'?'视频':'图片' }} · {{ billingSource==='platform'?'平台模型':'自定义 API' }}</strong><span>{{ {confirmation_required:'待确认',submitting:'正在提交',processing:'生成中',completed:'已完成',failed:'失败',cancelled:'已取消'}[task.status] }}</span></header>
  <MediaModelPicker v-if="canChoose" :plan-id="task.id" :api="api" :revision="task.revision ?? 0" @updated="modelsUpdated" />
  <p v-else>{{ task.model }} · {{ task.source==='platform'?'平台积分计费':'上游 Key 计费' }}</p>
  <template v-if="waiting">
    <template v-if="!fixedParameters">
      <label class="task-prompt">提示词<textarea v-model="prompt" rows="5" /></label>
      <div class="parameters">
        <div class="task-param">
          <span>比例</span>
          <CustomSelect v-model="parameters.ratio" :options="ratios" aria-label="比例" panel-class="task-choice-panel" :disabled="busy" />
        </div>
        <div class="task-param">
          <span>分辨率</span>
          <CustomSelect v-model="parameters.resolution" :options="resolutions" aria-label="分辨率" panel-class="task-choice-panel" :disabled="busy" />
        </div>
        <div class="task-param">
          <label :for="fieldId">{{ numericLabel }}</label>
          <div class="task-stepper">
            <button type="button" :aria-label="`减少${numericLabel}`" :title="`减少${numericLabel}`" :disabled="busy || normalizeNumber(numericValue) <= 1" @click="stepNumber(-1)">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" /></svg>
            </button>
            <input :id="fieldId" v-model.number="numericValue" type="number" min="1" :max="numericMax" step="1" inputmode="numeric" :disabled="busy" @blur="numericValue = normalizeNumber(numericValue)" />
            <button type="button" :aria-label="`增加${numericLabel}`" :title="`增加${numericLabel}`" :disabled="busy || normalizeNumber(numericValue) >= numericMax" @click="stepNumber(1)">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8M8 4v8" /></svg>
            </button>
          </div>
        </div>
      </div>
    </template>
    <div class="task-actions">
      <button type="button" class="task-confirm" :disabled="busy" @click="act('confirm')">确认生成</button>
      <button type="button" :disabled="busy" @click="act('cancel')">取消</button>
    </div>
  </template>
  <div v-else-if="['submitting','processing'].includes(task.status)" class="loading" role="status"><span class="spinner" aria-hidden="true"/>{{ task.status==='submitting'?'正在提交任务':'等待生成结果' }} {{ task.progress?task.progress+'%':'' }}</div>
  <div v-if="task.outputs?.length" class="outputs"><div v-for="item in task.outputs" :key="item.id||item.url"><video v-if="task.kind==='video'" :src="item.url" controls playsinline /><img v-else :src="item.url" alt="自定义 API 生成结果" /><a v-if="isDesktopStudio" :href="item.originalUrl || item.url" :download="item.name || ''">下载原件</a><a v-else :href="item.url" target="_blank" rel="noopener">查看 / 下载</a></div></div>
  <p v-if="task.status==='completed'">结果已保存到资产库</p><p v-if="task.error||task.pollError||error" class="error" role="alert">{{error||task.error?.message||task.pollError}}</p><button v-if="task.status==='processing'||error" type="button" @click="read">刷新状态</button>
 </section>
</template>
<style scoped>
.custom-api-task {
  --task-ink: var(--ui-text, inherit);
  --task-muted: var(--ch-muted, var(--ui-muted, currentColor));
  --task-panel: var(--ch-card, var(--ui-surface, #242527));
  --task-line: var(--ch-card-border, var(--ui-border, rgba(128, 128, 128, .25)));
  --task-field: var(--ch-chip, rgba(128, 128, 128, .08));
  display: grid;
  gap: 12px;
  box-sizing: border-box;
  width: min(100%, 520px);
  min-width: 0;
  max-width: 100%;
  padding: 16px;
  border: 1px solid var(--task-line);
  border-radius: 16px;
  background: var(--task-panel);
  color: var(--task-ink);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.custom-api-task header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 8px; }
.custom-api-task header span, .custom-api-task > p { color: var(--task-muted); }
.custom-api-task > p { margin: 0; }
.custom-api-task label { display: flex; flex-direction: column; gap: 4px; min-width: 0; max-width: 100%; }
.custom-api-task :is(input, select, textarea) {
  box-sizing: border-box;
  display: block;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--task-line);
  border-radius: 8px;
  background: var(--task-field);
  color: inherit;
  font: inherit;
}
.custom-api-task .task-prompt textarea {
  resize: vertical;
  min-height: 104px;
  max-height: max(104px, min(320px, 48vh));
  overflow-wrap: anywhere;
}
.parameters { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 112px), 1fr)); gap: 8px; }
.task-param { display: grid; gap: 4px; min-width: 0; }
.task-param :deep(.cselect-trigger), .task-stepper {
  box-sizing: border-box;
  height: 36px;
  min-height: 36px;
  border: 1px solid var(--task-line);
  border-radius: 10px;
  background: var(--task-field);
  color: inherit;
}
.task-model :deep(.cselect-trigger) { min-height:52px; height:auto; padding-block:6px; }
.task-model :deep(.cselect-trigger-copy small) { color:var(--task-muted); }
.task-param :deep(.cselect) { color: inherit; }
.task-param :deep(.cselect-trigger) { font: inherit; padding-inline: 10px; }
.task-param :deep(.cselect-trigger-copy strong) { font-size: inherit; font-weight: 500; }
.task-param :deep(.cselect-trigger:hover:not(:disabled)), .task-param :deep(.cselect.open .cselect-trigger) {
  border-color: var(--task-line);
  background: color-mix(in srgb, var(--task-panel) 90%, currentColor);
  box-shadow: none;
}
.task-param :deep(.cselect-trigger:focus-visible) {
  outline: 2px solid var(--ui-focus, currentColor);
  outline-offset: 1px;
  box-shadow: none;
}
.task-stepper { display: grid; grid-template-columns: 32px minmax(0, 1fr) 32px; align-items: stretch; }
.custom-api-task .task-stepper button {
  display: grid;
  place-items: center;
  justify-self: stretch;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 9px;
}
.custom-api-task .task-stepper button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 10%, transparent); }
.task-stepper svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.custom-api-task .task-stepper input {
  appearance: textfield;
  min-height: 0;
  border: 0;
  border-radius: 4px;
  padding: 0 2px;
  background: transparent;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.task-stepper input::-webkit-inner-spin-button, .task-stepper input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.task-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.custom-api-task button {
  justify-self: start;
  min-height: 32px;
  max-width: 100%;
  padding: 6px 12px;
  border: 1px solid var(--task-line);
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.custom-api-task button:hover:not(:disabled) { background: var(--task-field); }
.custom-api-task button.task-confirm { border-color: transparent; background: var(--task-field); font-weight: 650; }
.custom-api-task button.task-confirm:hover:not(:disabled) { background: color-mix(in srgb, currentColor 13%, transparent); }
.custom-api-task button:disabled { opacity: .5; cursor: default; }
.custom-api-task :is(button, input, select, textarea):focus-visible { outline: 2px solid var(--ui-focus, currentColor); outline-offset: 1px; }
.loading { display: flex; align-items: center; gap: 8px; padding: 12px 0; }
.spinner { width: 16px; height: 16px; flex: none; border: 2px solid rgba(128, 128, 128, .25); border-top-color: currentColor; border-radius: 50%; animation: spin 1s linear infinite; }
.outputs { display: grid; min-width: 0; gap: 12px; }
.outputs img, .outputs video { display: block; width: 100%; max-height: 420px; object-fit: contain; border-radius: 8px; }
.outputs a { color: inherit; }
.custom-api-task .error { color: var(--ch-danger, var(--ui-danger, #e87676)); }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>

<style>
.cselect-panel-portal.task-choice-panel {
  --task-menu-surface: var(--ui-surface, #242527);
  --task-menu-ink: var(--ui-text, #f3f5f8);
  gap: 2px;
  padding: 4px;
  border-color: color-mix(in srgb, var(--task-menu-ink) 14%, transparent);
  border-radius: 12px;
  background: var(--task-menu-surface);
  color: var(--task-menu-ink);
  box-shadow: 0 8px 24px rgb(0 0 0 / .18);
}
.cselect-panel-portal.task-choice-panel.light {
  --task-menu-surface: var(--ui-surface, #fff);
  --task-menu-ink: var(--ui-text, #172033);
}
@supports (backdrop-filter: blur(12px)) {
  @media not (prefers-reduced-transparency: reduce) {
    html.theme-glass:not([data-studio-glass-level="实色"]) .cselect-panel-portal.task-choice-panel {
      background: color-mix(in srgb, var(--task-menu-surface) calc(14% + var(--studio-reading-glass-mask, .84) * 86%), transparent);
      backdrop-filter: blur(12px);
    }
  }
}
.cselect-panel-portal.task-choice-panel .cselect-option,
.cselect-panel-portal.task-choice-panel .cselect-option.active {
  min-height: 32px;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
}
.task-choice-panel .cselect-option:is(:hover, :focus-visible) { background: color-mix(in srgb, currentColor 9%, transparent); }
.task-choice-panel .cselect-option:focus-visible { outline: 2px solid var(--ui-focus, currentColor); outline-offset: -2px; }
.task-choice-panel .cselect-option-copy strong { font-size: 13px; font-weight: 500; }
.task-choice-panel .cselect-check { background: transparent; color: inherit; }
</style>
