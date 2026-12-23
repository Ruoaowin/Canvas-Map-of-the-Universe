<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import DesktopRouteSettings from './DesktopRouteSettings.vue'
import { soundSettings, setSound, previewSound, beginPortal } from '../utils/feedbackSound.js'
import { defaultResultPreferences, resultPreferenceError, IMAGE_TIMEOUT_DEFAULT, IMAGE_TIMEOUT_MAX, RESULT_FORMATS, RESULT_TRANSPORTS } from '../../shared/canvas-result-preferences.js'
import { studioRequest } from '../utils/desktopStudio.js'
import { defaultReferencePreferences, referencePreferenceError, REFERENCE_LINK_MINUTES, REFERENCE_TARGETS } from '../../shared/reference-preferences.js'
import {
  APPEARANCE_THEMES,
  GLASS_LEVELS,
  glassLevel,
  appearance,
  initAppearance,
  resetTheme,
  setTheme,
  setThemeParam,
  themeParams,
} from '../utils/appearanceThemes.js'
import DesktopChannelSettings from './DesktopChannelSettings.vue'
import DesktopSettingsIcon from './DesktopSettingsIcon.vue'
import DesktopStorageSettings from './DesktopStorageSettings.vue'
import DesktopVersionPane from './DesktopVersionPane.vue'
import StudioRelayBanner from './StudioRelayBanner.vue'
import {
  CANVAS_CONTROL_MIN, CANVAS_CONTROL_MAX, CANVAS_CONTROL_STEP,
  canvasControlMinimum, formatCanvasControlMinimum, parseCanvasControlMinimum, setCanvasControlMinimum,
} from '../utils/canvasControlPreferences.js'
import DesktopCloudPane from './DesktopCloudPane.vue'
import {
  applyOptionPrefs,
  addOption,
  creationParamPrefs,
  hideOption,
  isGroupHidden,
  resetMode,
  restoreOption,
  setGroupHidden,
} from '../utils/creationParamPrefs.js'

const props = defineProps({
  projectId: String,
  projectName: String,
  theme: String,
  beforeSync: Function,
  canvasPlugins: { type: Array, default: () => [] },
  promptSource: { type: String, default: '' },
  appVersion: { type: String, default: '' },
  appBuild: { type: String, default: '' },
  updateState: { type: Object, default: () => ({ checking: false, text: '', latest: '' }) },
})
const emit = defineEmits(['close', 'changed', 'project-changed', 'platform-status', 'theme', 'appearance', 'toggle-plugin', 'prompt-source', 'open-prompts', 'check-update', 'canvas-results'])

const controlScaleDraft = ref(formatCanvasControlMinimum(canvasControlMinimum.value))
const controlScaleError = ref('')
const controlScaleRange = `${formatCanvasControlMinimum(CANVAS_CONTROL_MIN)}–${formatCanvasControlMinimum(CANVAS_CONTROL_MAX)}`

function commitControlScale(value, input) {
  if (value == null) controlScaleError.value = `请输入 ${controlScaleRange}，从 1.0× 起每次增加 0.2×，保留一位小数。未更改。`
  else if (!setCanvasControlMinimum(value)) controlScaleError.value = '未能保存控制条偏好，原设置未更改。'
  else controlScaleError.value = ''
  controlScaleDraft.value = formatCanvasControlMinimum(canvasControlMinimum.value)
  if (input) input.value = controlScaleDraft.value
}

function confirmControlScale(event) {
  if (event.isComposing) return
  const input = event.currentTarget
  if (input.value !== formatCanvasControlMinimum(canvasControlMinimum.value)) {
    commitControlScale(parseCanvasControlMinimum(input.value), input)
  }
}

function stepControlScale(direction) {
  const next = canvasControlMinimum.value + direction * CANVAS_CONTROL_STEP
  if (next >= CANVAS_CONTROL_MIN && next <= CANVAS_CONTROL_MAX) commitControlScale(next)
}

const tabs = [
  ['channels', '渠道', 'channel'], ['routes', '功能路由', 'route'], ['plugins', '插件', 'plugin'],
  ['appearance', '外观', 'palette'], ['platform', '云端模式', 'cloud'], ['system', '偏好设置', 'sliders'],
  ['storage', '本地存储', 'disk'], ['params', '创作参数', 'sliders'], ['about', '版本与更新', 'download'],
]
const paramCustomGroups = [
  { mode: 'image', modeLabel: '图片创作', key: 'ratio', label: '比例', options: ['auto', '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '5:4', '4:5', '21:9', '9:21', '2:1', '1:2', '3:1'], labelOf: value => (value === 'auto' ? '自动' : value) },
  { mode: 'image', modeLabel: '图片创作', key: 'resolution', label: '分辨率', options: ['auto', '1K', '2K', '4K'] },
  { mode: 'image', modeLabel: '图片创作', key: 'quality', label: '质量', options: ['auto', 'low', 'medium', 'high'], labelOf: value => ({ auto: '自动', low: '低', medium: '中', high: '高' }[value] || value) },
  { mode: 'image', modeLabel: '图片创作', key: 'imageBackground', label: '背景', options: ['auto', 'opaque', 'transparent'], labelOf: value => ({ auto: '自动', opaque: '不透明', transparent: '透明' }[value] || value) },
  { mode: 'video', modeLabel: '视频创作', key: 'ratio', label: '比例', options: ['16:9', '9:16', '1:1', '4:3', '3:4'] },
  { mode: 'video', modeLabel: '视频创作', key: 'resolution', label: '分辨率', options: ['480p', '720p', '1080p'] },
  { mode: 'video', modeLabel: '视频创作', key: 'duration', label: '时长（滑杆）' },
  { mode: 'agent', modeLabel: 'Agent', key: 'contextWindow', label: '上下文', options: ['200k', '500k', '1M'] },
]
const paramModes = [
  { id: 'image', label: '图片创作', icon: 'image', desc: '选择首页图片创作中显示的参数，点击选项即可切换显示或隐藏。' },
  { id: 'video', label: '视频创作', icon: 'play', desc: '选择首页视频创作中显示的参数，点击选项即可切换显示或隐藏。' },
  { id: 'agent', label: 'Agent', icon: 'code', desc: '选择首页 Agent 输入区显示的上下文长度，点击选项即可切换显示或隐藏。' },
]
const appearanceThemes = APPEARANCE_THEMES
const themeDetails = ref({})
function toggleThemeDetails(id) { themeDetails.value = { ...themeDetails.value, [id]: !themeDetails.value[id] } }
function chooseTheme(id) { setTheme(id) }
initAppearance()
const paramDraft = ref({})
const paramNotice = ref('')
function paramKey(group) { return group.mode + ':' + group.key }
function paramRow(group) { return creationParamPrefs?.[group.mode]?.[group.key] || {} }
function paramOptions(group) {
  const base = (group.options || []).map(value => ({ value, label: group.labelOf ? group.labelOf(value) : value }))
  const visible = applyOptionPrefs(group.mode, group.key, base)
  const hidden = (paramRow(group).hiddenOptions || []).map(value => ({ value, label: group.labelOf ? group.labelOf(value) : value, hidden: true }))
  return [...visible.map(item => ({ ...item, hidden: false })), ...hidden.filter(row => !visible.some(item => String(item.value) === String(row.value)))]
}
function paramIsHidden(group) { return isGroupHidden(group.mode, group.key) }
function toggleParamGroup(group) { setGroupHidden(group.mode, group.key, !paramIsHidden(group)); paramNotice.value = '' }
function toggleParamOption(group, option) {
  if (option.hidden) {
    const custom = !(group.options || []).some(value => String(value) === String(option.value))
    restoreOption(group.mode, group.key, option.value, { custom })
  } else hideOption(group.mode, group.key, option.value)
  paramNotice.value = ''
}
function addParamOption(group) {
  const draft = String(paramDraft.value[paramKey(group)] || '')
  const result = addOption(group.mode, group.key, draft)
  if (!result.ok) { paramNotice.value = result.error; return }
  paramDraft.value[paramKey(group)] = ''
  paramNotice.value = '已添加 ' + draft
}
function resetParamMode(mode) { resetMode(mode); paramNotice.value = '已恢复默认参数' }
const closeBehaviorOptions = [
  { value: 'ask', label: '每次询问我', desc: '关闭窗口时选择如何处理。' },
  { value: 'minimize', label: '最小化到托盘', desc: '窗口收进托盘，任务继续执行。' },
  { value: 'quit', label: '直接退出程序', desc: '退出时，进行中的任务会中断。' },
]
const section = ref('channels')
const dialog = ref(null)
const channelEditor = ref(null)
const busy = ref(false)
const backupBusy = ref(false)
const notice = ref('')
const error = ref('')
const connectionState = ref({ channels: [], connections: [], routes: {}, callScriptNames: {} })
const platformModels = ref([])
const platform = ref(null)
const pending = ref(null)
const cloudProjects = ref([])
const syncState = ref(null)
const closeBehavior = ref('ask')
const savedReferences = ref(null)
const referenceDraft = ref(defaultReferencePreferences())
const hostState = ref({})
const referenceNotice = ref('')
const referenceFailure = ref('')
const referenceIssue = computed(() => referencePreferenceError(referenceDraft.value))
const referenceDirty = computed(() => savedReferences.value && Object.keys(referenceDraft.value).some(k => referenceDraft.value[k] !== savedReferences.value[k]))
function loadReferenceValues(data) {
  savedReferences.value = { ...defaultReferencePreferences(), ...data.referenceImages }
  referenceDraft.value = { ...savedReferences.value }
  hostState.value = data.referenceHost || {}
}
function referenceEdited() { referenceNotice.value = ''; referenceFailure.value = '' }
function hostToggled() {
  // A hidden invalid field must never prevent switching off the listener.
  if (!referenceDraft.value.hostEnabled && referenceIssue.value) {
    referenceDraft.value.port = savedReferences.value.port
    referenceDraft.value.publicBase = savedReferences.value.publicBase
  }
}
async function saveReferences(checkOnly = false) {
  if (busy.value || !savedReferences.value || referenceIssue.value || (checkOnly && referenceDirty.value)) return
  busy.value = true
  referenceEdited()
  try {
    if (checkOnly) {
      await studioRequest('reference-host/check', 'POST')
      referenceNotice.value = referenceDraft.value.publicBase ? '公网映射已连通本地图床。' : '本机取图正常。'
    } else {
      loadReferenceValues(await studioRequest('settings/reference-images', 'PUT', referenceDraft.value))
      referenceNotice.value = '已保存，下次提交生效。'
    }
  } catch (err) { referenceFailure.value = err.message || '操作失败，请重试。' }
  finally { busy.value = false }
}
const savedResults = ref(null)
const resultDraft = ref(defaultResultPreferences())
const resultNotice = ref('')
const resultFailure = ref('')
const resultIssue = computed(() => resultPreferenceError(resultDraft.value))
const resultDirty = computed(() => savedResults.value && (resultDraft.value.timeoutSeconds !== savedResults.value.timeoutSeconds ||
  resultDraft.value.transport !== savedResults.value.transport ||
  resultDraft.value.autoExpandSvgLayers !== savedResults.value.autoExpandSvgLayers ||
  RESULT_FORMATS.some(({ id }) => resultDraft.value.formats.includes(id) !== savedResults.value.formats.includes(id))))
function loadResultValues(value) {
  savedResults.value = { autoExpandSvgLayers: false, ...value }
  resultDraft.value = { ...savedResults.value, formats: [...value.formats] }
}
function resultEdited() { resultNotice.value = ''; resultFailure.value = '' }
async function saveResults() {
  if (!resultDirty.value || resultIssue.value || busy.value) return
  busy.value = true
  resultEdited()
  try {
    const { canvasResults } = await studioRequest('settings/canvas-results', 'PUT', resultDraft.value)
    loadResultValues(canvasResults)
    emit('canvas-results', canvasResults)
    resultNotice.value = '已保存。'
  } catch (reason) { resultFailure.value = reason.message || '保存失败，请重试。' }
  finally { busy.value = false }
}
const promptSources = ref(null)
const feature = ref('agent')
const routeDrafts = ref({})
const routeDirty = computed(() => Object.keys(routeDrafts.value).length > 0)
let pollId
let destroyed = false

watch(() => platform.value?.connected, connected => {
  if (typeof connected === 'boolean') emit('platform-status', connected)
})

async function guarded(operation) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  error.value = ''
  try { await operation() }
  catch (reason) { error.value = reason.message }
  finally { busy.value = false }
}

async function reloadSettings() {
  const data = await studioRequest('settings')
  if (!resultDirty.value) loadResultValues(data.canvasResults || defaultResultPreferences())
  if (!referenceDirty.value) loadReferenceValues(data)
  connectionState.value = { channels: data.channels || [], connections: data.connections || [], routes: data.routes || {}, callScriptNames: data.callScriptNames || {} }
  const response = await fetch('/api/models').catch(() => null)
  platformModels.value = response?.ok ? (await response.json()).models || [] : []
}

function refreshModels() {
  return guarded(async () => {
    await reloadSettings()
    emit('changed')
  })
}

async function saveRoute(id, payload) {
  busy.value = true
  notice.value = error.value = ''
  try {
    const { route } = await studioRequest('routes/' + id, 'PUT', payload)
    connectionState.value.routes[id] = route
    emit('changed')
  } finally { busy.value = false }
}

const cloudLoading = ref(false)
const cloudListError = ref('')
const cloudSyncError = ref('')
let cloudRequest = 0
async function reloadPlatform() {
  const request = ++cloudRequest
  const projectId = props.projectId
  cloudLoading.value = true
  cloudSyncError.value = cloudListError.value = ''
  try {
    const status = await studioRequest('platform')
    if (destroyed || request !== cloudRequest) return
    if (!status.connected || platform.value?.account?.id !== status.account?.id) {
      syncState.value = null
      cloudProjects.value = []
    }
    platform.value = status
    pending.value = status.pending
    if (!status.connected) return
    const [state, list] = await Promise.allSettled([
      projectId ? studioRequest('sync/' + encodeURIComponent(projectId)) : null,
      studioRequest('sync/projects'),
    ])
    if (destroyed || request !== cloudRequest || projectId !== props.projectId) return
    syncState.value = state.status === 'fulfilled' ? state.value : null
    if (state.status === 'rejected') cloudSyncError.value = state.reason?.message || '同步状态读取失败。'
    if (list.status === 'fulfilled') cloudProjects.value = list.value.projects || []
    else cloudListError.value = list.reason?.message || '云项目列表读取失败。'
  } finally {
    if (request === cloudRequest) cloudLoading.value = false
  }
}
function refreshCloud() {
  if (cloudLoading.value) return
  error.value = notice.value = ''
  void reloadPlatform().catch(reason => { if (section.value === 'platform') error.value = reason.message })
}
watch(() => props.projectId, () => {
  syncState.value = null
  if (section.value === 'platform' && platform.value?.connected) {
    void reloadPlatform().catch(reason => { if (section.value === 'platform') error.value = reason.message })
  }
})

function poll() {
  clearTimeout(pollId)
  if (!pending.value || destroyed) return
  pollId = setTimeout(async () => {
    try {
      const result = await studioRequest('platform/poll', 'POST')
      if (result.status === 'connected') {
        pending.value = null
        platform.value = { connected: true, account: result.account }
        await reloadPlatform()
        await reloadSettings()
        emit('changed')
        notice.value = '已连接哇浪。'
      } else if (['expired', 'denied', 'cancelled'].includes(result.status)) {
        pending.value = null
        error.value = result.status === 'denied' ? '浏览器已拒绝授权。' : '授权已结束，可重新登录。'
      }
    } catch (reason) { error.value = reason.message }
    poll()
  }, (pending.value.interval || 3) * 1000)
}

function startLogin() {
  return guarded(async () => {
    pending.value = await studioRequest('platform/start', 'POST')
    poll()
  })
}

function disconnectPlatform() {
  return guarded(async () => {
    platform.value = await studioRequest('platform/logout', 'POST')
    await reloadPlatform()
    await reloadSettings()
    emit('changed')
  })
}

function sync(mode, id = props.projectId) {
  return guarded(async () => {
    if (mode !== 'disable' && props.beforeSync && !await props.beforeSync()) throw new Error('请等待本地项目及对话保存完成，再试一次。')
    const target = mode === 'open' ? 'sync/open' : 'sync/' + encodeURIComponent(id)
    const result = await studioRequest(target, 'POST', mode === 'open' ? { cloudId: id } : { mode })
    await reloadPlatform()
    if (result.status === 'queued') {
      notice.value = '已保留同步请求。恢复连接后会自动重试。'
      return
    }
    if (mode === 'disable') {
      notice.value = '已关闭此项目的同步。'
      return
    }
    emit('project-changed', result.projectId || id)
    notice.value = result.status === 'conflict' ? '已保留本机冲突副本并取回云端版本。' : '项目已同步。'
  })
}

function updateScriptNames(scripts) {
  const callScriptNames = Object.fromEntries(scripts.map(({ id, name }) => [id, name]))
  connectionState.value = { ...connectionState.value, callScriptNames }
}

function onGroupRemoved({id,routes}) {
  const state=connectionState.value
  connectionState.value={...state,connections:state.connections.filter(row=>row.id!==id),routes:routes || state.routes}
  emit('changed')
}
function updateSavedGroup(connection) {
  const state = connectionState.value
  const exists = state.connections.some(row => row.id === connection.id)
  const connections = exists
    ? state.connections.map(row => row.id === connection.id ? connection : row)
    : [...state.connections, connection]
  connectionState.value = { ...state, connections }
  emit('changed')
}

async function selectTab(tab) {
  if (busy.value && section.value === 'routes') return
  if (section.value === 'channels' && tab !== section.value) {
    const saved = await channelEditor.value?.saveGroup()
    if (saved === false) return
  }
  if (section.value !== tab) {
    section.value = tab
    notice.value = ''
    error.value = ''
  }
  if (tab === 'platform') refreshCloud()
  if (tab === 'system') {
    void loadCloseBehavior()
    if (!promptSources.value) void loadPromptSources()
  }
}

const sourceLoading = ref(false)
const sourceError = ref('')
const sourceTotal = ref(0)
async function loadPromptSources() {
  if (sourceLoading.value) return
  sourceLoading.value = true
  sourceError.value = ''
  try {
    const library = await studioRequest('prompts?pageSize=1')
    promptSources.value = library.sources || []
    sourceTotal.value = library.total ?? promptSources.value.reduce((sum, row) => sum + row.count, 0)
  } catch (reason) {
    sourceError.value = reason.message || '读取提示词来源失败。'
  } finally { sourceLoading.value = false }
}

async function loadCloseBehavior() {
  try {
    const prefs = await window.walangxDesktop?.getPreferences?.()
    if (prefs?.closeBehavior) closeBehavior.value = prefs.closeBehavior
  } catch { /* The default remains usable if the bridge is not ready. */ }
}

async function saveCloseBehavior(value) {
  if (closeBehavior.value === value) return
  await guarded(async () => {
    const prefs = await window.walangxDesktop.setCloseBehavior(value)
    closeBehavior.value = prefs.closeBehavior
    notice.value = '窗口偏好已保存。'
  })
}

async function canClose({ discardResults = true } = {}) {
  if (busy.value || backupBusy.value) return false
  if (discardResults && routeDirty.value && !window.confirm('功能路由尚未保存，放弃更改并关闭？')) return false
  if (discardResults && (referenceDirty.value || resultDirty.value) && !window.confirm('偏好设置尚未保存，放弃更改并关闭？')) return false
  return await channelEditor.value?.confirmClose() !== false && !busy.value && !backupBusy.value
}

async function close() {
  if (await canClose()) emit('close')
}

defineExpose({ canClose })

async function openWorkspaceSetting(target) {
  if (!await canClose()) return
  emit('close')
  emit(target)
}

async function backup(mode) {
  if (!await canClose({ discardResults: false })) return
  backupBusy.value = true
  await guarded(async () => {
    const method = mode === 'import' ? 'importChannelSettings' : 'exportChannelSettings'
    const result = await window.walangxDesktop[method]?.()
    if (!result?.ok) throw new Error(result?.error || '配置文件操作失败。')
    if (result.canceled) return
    if (mode === 'import') {
      await reloadSettings()
      emit('changed')
      notice.value = `已导入 ${result.count} 个渠道。`
    } else notice.value = `已导出 ${result.count} 个渠道。`
  })
  backupBusy.value = false
}

onMounted(() => {
  dialog.value.showModal()
  void guarded(async () => {
    await reloadSettings()
    platform.value = await studioRequest('platform')
    pending.value = platform.value.pending
    poll()
  })
})
onUnmounted(() => { destroyed = true; clearTimeout(pollId) })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" :class="['studio-settings', theme]" aria-labelledby="studio-settings-title" @cancel.prevent="close">
      <header class="studio-settings-head">
        <h2 id="studio-settings-title"><DesktopSettingsIcon name="sliders" />桌面设置</h2>
        <button type="button" aria-label="关闭桌面设置" title="关闭设置" @click="close"><DesktopSettingsIcon name="close" /></button>
      </header>
      <div class="studio-settings-layout">
        <aside class="studio-settings-sidebar">
          <nav aria-label="设置分类">
            <button v-for="[tab, label, icon] in tabs" :key="tab" type="button" :aria-current="section === tab ? 'page' : undefined" @click="selectTab(tab)"><DesktopSettingsIcon :name="icon" /><span>{{ label }}</span></button>
          </nav>
          <StudioRelayBanner @failure="error = $event" />
          <div class="studio-settings-backup" aria-label="渠道配置备份">
            <div>
              <button type="button" aria-label="导入配置" :disabled="busy" @click="backup('import')"><DesktopSettingsIcon name="import" />导入</button>
              <button type="button" aria-label="导出配置" :disabled="busy" @click="backup('export')"><DesktopSettingsIcon name="export" />导出</button>
            </div>
            <small>含密钥的备份请妥善保管</small>
          </div>
        </aside>
        <section class="studio-settings-body" :class="{ 'studio-channel-page': section === 'channels', 'studio-storage-page': section === 'storage', 'studio-route-page': section === 'routes' }" :aria-busy="busy" :key="'body'">
          <p v-if="error" class="studio-feedback studio-error" role="alert">{{ error }}</p>
          <p v-else-if="notice" class="studio-feedback" role="status">{{ notice }}</p>
          <template v-if="section === 'params'">
            <form class="creation-form" aria-label="创作参数" @submit.prevent>
              <p v-if="paramNotice" class="creation-notice" role="status">{{ paramNotice }}</p>
              <section v-for="mode in paramModes" :key="mode.id" class="creation-card" :aria-labelledby="'creation-' + mode.id + '-title'">
                <header class="creation-card-head">
                  <span class="creation-mode-icon" aria-hidden="true"><DesktopSettingsIcon :name="mode.icon" /></span>
                  <div class="creation-mode-copy">
                    <h4 :id="'creation-' + mode.id + '-title'">{{ mode.label }}</h4>
                    <p>{{ mode.desc }}</p>
                  </div>
                  <button class="creation-reset" type="button" :aria-label="'恢复' + mode.label + '的默认参数'" @click="resetParamMode(mode.id)"><DesktopSettingsIcon name="refresh" />恢复默认</button>
                </header>
                <div class="creation-list">
                  <div v-for="group in paramCustomGroups.filter(item => item.mode === mode.id)" :key="group.key" class="creation-row" :class="{ 'is-hidden': paramIsHidden(group) }" :data-settings-param="group.mode + ':' + group.key">
                    <div class="creation-label">
                      <strong>{{ group.label }}</strong>
                      <label class="creation-toggle">
                        <input type="checkbox" :checked="!paramIsHidden(group)" @change="toggleParamGroup(group)" />
                        <span>显示</span>
                      </label>
                    </div>
                    <div v-if="group.options" class="creation-options">
                      <button
                        v-for="option in paramOptions(group)"
                        :key="String(option.value)"
                        type="button"
                        class="creation-chip"
                        :class="{ off: option.hidden }"
                        :aria-pressed="!option.hidden"
                        :aria-label="`${option.label}，${option.hidden ? '已在首页隐藏，点击恢复' : '已在首页显示，点击隐藏'}`"
                        :title="option.hidden ? '恢复显示' : '在首页隐藏'"
                        :data-param-option="group.key + ':' + option.value"
                        @click="toggleParamOption(group, option)"
                      ><span class="creation-chip-label">{{ option.label }}</span><span class="creation-symbol" aria-hidden="true">{{ option.hidden ? '＋' : '×' }}</span></button>
                      <div class="creation-add">
                        <input v-model="paramDraft[paramKey(group)]" :aria-label="'添加' + group.label" :placeholder="'添加自定义' + group.label" maxlength="32" @keydown.enter.prevent="addParamOption(group)" />
                        <button type="button" :aria-label="'添加自定义' + group.label" @click="addParamOption(group)"><DesktopSettingsIcon name="plus" /><span>添加</span></button>
                      </div>
                    </div>
                    <div v-else class="creation-slider-note">
                      <DesktopSettingsIcon name="sliders" />
                      <p>用滑杆选择 4–45 秒，上限由模型声明的时长决定。</p>
                    </div>
                  </div>
                </div>
              </section>
            </form>
          </template>
          <DesktopVersionPane v-if="section === 'about'" :version="appVersion" :build="appBuild" :update="updateState" @check="emit('check-update')" />
          <DesktopChannelSettings v-show="section === 'channels'" ref="channelEditor" :busy="busy" :channels="connectionState.channels" :connections="connectionState.connections" :call-script-names="connectionState.callScriptNames" :theme="theme" @refresh="refreshModels" @group-saved="updateSavedGroup" @group-removed="onGroupRemoved" @scripts-changed="updateScriptNames" />
          <DesktopRouteSettings v-if="section === 'routes'" v-model:feature="feature" v-model:drafts="routeDrafts"
            :state="connectionState" :platform-models="platformModels" :busy="busy" :persist="saveRoute" />
          <template v-else-if="section === 'plugins'">
            <section class="studio-card" aria-labelledby="studio-plugins-title">
              <header class="studio-section-head">
                <div>
                  <h3 id="studio-plugins-title">画布插件</h3>
                  <p>勾选后会出现在图片工具菜单里；隐藏的插件不会加载。</p>
                </div>
                <span class="studio-count">{{ canvasPlugins.filter(item => item.enabled).length }} / {{ canvasPlugins.length }} 已启用</span>
              </header>
              <div class="studio-check-list">
                <label v-for="plugin in canvasPlugins" :key="plugin.id" class="studio-check-row" :class="{ on: plugin.enabled }">
                  <input type="checkbox" :checked="plugin.enabled" @change="emit('toggle-plugin', plugin.id, $event.target.checked)" />
                  <span class="studio-check-copy">
                    <strong>{{ plugin.label }}</strong>
                    <small>{{ plugin.batch ? '批量处理' : '单张处理' }}</small>
                  </span>
                </label>
              </div>
            </section>
          </template>
          <template v-else-if="section === 'appearance'">
            <div class="studio-theme-grid" role="radiogroup" aria-label="主题">
              <div
                v-for="item in appearanceThemes"
                :key="item.id"
                class="studio-theme-item"
                :data-theme-card="item.id"
              >
                <div class="studio-theme-card" :class="{ on: appearance.theme === item.id }">
                  <button
                    type="button"
                    role="radio"
                    class="studio-theme-pick"
                    :aria-checked="appearance.theme === item.id"
                    :aria-label="`使用主题 ${item.name}`"
                    @click="chooseTheme(item.id)"
                  >
                    <span class="studio-theme-scene" :class="'is-' + item.id" aria-hidden="true">
                      <span class="studio-thumb-island"></span>
                      <span class="studio-thumb-panel">
                        <span class="studio-thumb-bar"></span>
                        <span class="studio-thumb-line"></span>
                        <span class="studio-thumb-line short"></span>
                      </span>
                      <span class="studio-thumb-card is-a"></span>
                      <span class="studio-thumb-card is-b"></span>
                      <span class="studio-thumb-card is-c"></span>
                    </span>
                    <span class="studio-theme-caption">
                      <span class="studio-theme-name">
                        <strong>{{ item.name }}</strong>
                        <DesktopSettingsIcon v-if="appearance.theme === item.id" class="studio-theme-check" name="check" />
                      </span>
                      <small>{{ item.desc }}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="studio-theme-detail-btn"
                    :aria-expanded="themeDetails[item.id] === true"
                    :aria-label="`${item.name}外观微调`"
                    :title="`${item.name}外观微调`"
                    :data-theme-detail="item.id"
                    @click="toggleThemeDetails(item.id)"
                  ><DesktopSettingsIcon name="sliders" /></button>
                </div>

                <div v-if="themeDetails[item.id] === true" class="studio-theme-params" :data-theme-params="item.id">
                  <div class="studio-param-row">
                    <span class="studio-param-name">明暗</span>
                    <div class="studio-segmented" role="group" aria-label="明暗">
                      <button type="button" :aria-pressed="theme === 'light'" @click="emit('theme', 'light')">浅色</button>
                      <button type="button" :aria-pressed="theme === 'dark'" @click="emit('theme', 'dark')">深色</button>
                    </div>
                  </div>
                  <div class="studio-param-row">
                    <span class="studio-param-name">强调色</span>
                    <div class="studio-param-inline">
                      <input type="color" :value="themeParams(item.id).accent || '#2563eb'" aria-label="强调色" @input="setThemeParam('accent', $event.target.value, item.id)" />
                      <button type="button" class="studio-secondary" @click="setThemeParam('accent', '', item.id)">默认</button>
                    </div>
                  </div>
                  <div class="studio-param-row">
                    <span class="studio-param-name">圆角</span>
                    <div class="studio-param-inline">
                      <input type="range" min="6" max="24" step="1" :value="themeParams(item.id).radius" :aria-label="`圆角 ${themeParams(item.id).radius}px`" @input="setThemeParam('radius', $event.target.value, item.id)" />
                      <b class="studio-param-value">{{ themeParams(item.id).radius }}px</b>
                    </div>
                  </div>
                  <div class="studio-param-row">
                    <span class="studio-param-name">弹窗遮罩</span>
                    <div class="studio-param-inline">
                      <input type="range" min="20" max="90" step="1" :value="themeParams(item.id).scrim" :aria-label="`遮罩 ${themeParams(item.id).scrim}%`" @input="setThemeParam('scrim', $event.target.value, item.id)" />
                      <b class="studio-param-value">{{ themeParams(item.id).scrim }}%</b>
                    </div>
                  </div>
                  <div v-if="item.id === 'glass'" class="studio-param-row">
                    <span class="studio-param-name">玻璃强度</span>
                    <div class="studio-segmented" role="group" aria-label="玻璃强度">
                      <button v-for="level in GLASS_LEVELS" :key="level.value" type="button" :data-appearance="`glass-${level.value}`" :aria-pressed="glassLevel(themeParams(item.id).glass).value === level.value" @click="setThemeParam('glass', level.value, item.id)">{{ level.label }}</button>
                    </div>
                  </div>
                  <div class="studio-theme-foot">
                    <button type="button" class="studio-secondary" data-appearance="reset" @click="resetTheme(item.id)">恢复本主题默认</button>
                    <button type="button" class="studio-secondary" @click="openWorkspaceSetting('appearance')">壁纸与主题管理</button>
                  </div>
                </div>
              </div>
            </div>
            <p class="studio-theme-note">只影响本机界面，不改画布和对话。</p>
          </template>
          <template v-else-if="section === 'system'">
            <section class="prefs-card" data-sound-ignore aria-labelledby="studio-sound-title">
              <header class="prefs-card-head">
                <h4 id="studio-sound-title">操作音效 · 星雾</h4>
                <span class="prefs-head-hint">本机即时生效，不混入作品</span>
              </header>
              <div class="prefs-close-options" role="group" aria-label="操作音效模式">
                <button v-for="option in [{id:'all',label:'全部反馈',desc:'轻触、画布操作与任务提示'},{id:'key',label:'仅重要提示',desc:'回复、成功、警告与失败'},{id:'off',label:'静音',desc:'关闭所有操作音效'}]" :key="option.id" type="button" class="prefs-choice" :aria-pressed="option.id===(!soundSettings.enabled?'off':soundSettings.importantOnly?'key':'all')" @click="setSound({enabled:option.id!=='off',importantOnly:option.id==='key'},option.id!=='off')">
                  <span class="prefs-choice-mark" aria-hidden="true"><DesktopSettingsIcon v-if="option.id===(!soundSettings.enabled?'off':soundSettings.importantOnly?'key':'all')" name="check" /></span>
                  <span class="prefs-choice-copy"><strong>{{ option.label }}</strong><small>{{ option.desc }}</small></span>
                </button>
              </div>
              <div class="sound-controls">
                <label><input type="checkbox" :checked="soundSettings.launch" :disabled="!soundSettings.enabled || soundSettings.importantOnly" @change="setSound({launch:$event.target.checked})" /> 启动音效 · 秘境之门</label>
                <button type="button" class="studio-secondary" :disabled="!soundSettings.enabled || !soundSettings.volume" @click="beginPortal(true)">试听入场</button>
                <small class="prefs-head-hint">仅在全部反馈且播放开场动画时自动响起</small>
              </div>
              <div class="sound-controls">
                <label for="studio-sound-level">音量 {{ soundSettings.volume }}%</label>
                <input type="range" min="0" max="100" id="studio-sound-level" :value="soundSettings.volume" :disabled="!soundSettings.enabled" @input="setSound({volume:$event.target.valueAsNumber})" @change="previewSound('reply')" />
                <button v-for="[cue,label] in [['tap','轻触'],['link','连线'],['complete','完成']]" :key="cue" type="button" class="studio-secondary" :disabled="!soundSettings.enabled || !soundSettings.volume" @click="previewSound(cue)">试听{{ label }}</button>
              </div>
            </section>
            <section class="prefs-card prefs-close-card" aria-labelledby="studio-system-title">
              <header class="prefs-card-head">
                <h4 id="studio-system-title">关闭窗口时</h4>
                <span class="prefs-head-hint">选择后立即生效</span>
              </header>
              <div class="prefs-close-options" role="group" aria-label="关闭窗口时">
                <button v-for="option in closeBehaviorOptions" :key="option.value" type="button" class="prefs-choice" :aria-pressed="closeBehavior === option.value" :disabled="busy" @click="saveCloseBehavior(option.value)">
                  <span class="prefs-choice-mark" aria-hidden="true"><DesktopSettingsIcon v-if="closeBehavior === option.value" name="check" /></span>
                  <span class="prefs-choice-copy"><strong>{{ option.label }}</strong><small>{{ option.desc }}</small></span>
                </button>
              </div>
              <div class="prefs-close-foot">
                <button type="button" class="studio-secondary" @click="selectTab('storage')"><DesktopSettingsIcon name="disk" />存储设置</button>
                <button type="button" class="studio-secondary" @click="guarded(() => window.walangxDesktop.showTerms())">查看使用条款</button>
              </div>
            </section>
            <section class="prefs-card" aria-labelledby="studio-control-scale-label">
              <header class="prefs-card-head">
                <h4><label id="studio-control-scale-label" for="studio-control-scale">控制条最小缩放比</label></h4>
                <span id="studio-control-scale-help" class="prefs-head-hint">立即应用到所有画布，不改变节点与画布倍率</span>
              </header>
              <div class="prefs-control-scale">
                <button type="button" class="studio-secondary" aria-label="减小控制条缩放比" :disabled="canvasControlMinimum <= CANVAS_CONTROL_MIN" @click="stepControlScale(-1)">−</button>
                <input id="studio-control-scale" v-model="controlScaleDraft" type="text" inputmode="decimal" maxlength="24"
                  aria-describedby="studio-control-scale-help studio-control-scale-status" :aria-invalid="!!controlScaleError"
                  @input="controlScaleError = ''" @focus="$event.target.select()" @blur="confirmControlScale"
                  @keydown.enter.prevent.stop="confirmControlScale" @keydown.up.prevent="stepControlScale(1)"
                  @keydown.down.prevent="stepControlScale(-1)" />
                <button type="button" class="studio-secondary" aria-label="增大控制条缩放比" :disabled="canvasControlMinimum >= CANVAS_CONTROL_MAX" @click="stepControlScale(1)">+</button>
                <button type="button" class="studio-secondary" aria-label="恢复控制条默认设置" @click="commitControlScale(CANVAS_CONTROL_MIN)">恢复默认</button>
              </div>
              <span id="studio-control-scale-status" role="status" class="prefs-head-hint" :class="{ 'studio-error': controlScaleError }">{{ controlScaleError || `${controlScaleRange}（每步 0.2×）` }}</span>
            </section>
            <form class="prefs-card prefs-reference" aria-labelledby="studio-refs-title" novalidate @submit.prevent="saveReferences()" @input="referenceEdited">
              <header class="prefs-card-head">
                <h4 id="studio-refs-title">参考图发送</h4>
                <span class="prefs-head-hint">只处理发送副本，画布原图和输出分辨率保持不变</span>
              </header>
              <div class="prefs-result-settings">
                <div class="prefs-result-row">
                  <label class="prefs-result-label" for="studio-reference-compress">自动压缩参考图</label>
                  <div class="ref-control">
                    <input id="studio-reference-compress" v-model="referenceDraft.compress" class="prefs-switch" type="checkbox" role="switch" :disabled="busy || !savedReferences" aria-describedby="reference-compress-help" />
                    <label v-if="referenceDraft.compress" class="ref-target">发送目标<select aria-label="参考图发送目标" v-model.number="referenceDraft.targetMB" :disabled="busy || !savedReferences"><option v-for="mb in REFERENCE_TARGETS" :key="mb" :value="mb">{{mb}} MB</option></select></label>
                    <small id="reference-compress-help">{{ referenceDraft.compress ? '按单次请求估算体积。超出目标时转为 WebP，保留透明背景，必要时等比缩小。动图和局部编辑保留原图。' : '按原文件发送。大图可能超过渠道的上传限制。' }}</small>
                  </div>
                </div>
                <div class="prefs-result-row">
                  <label class="prefs-result-label" for="studio-reference-host">本地 URL 图床</label>
                  <div class="ref-control">
                    <input id="studio-reference-host" v-model="referenceDraft.hostEnabled" class="prefs-switch" type="checkbox" role="switch" aria-describedby="reference-host-help" :disabled="busy || !savedReferences" @change="hostToggled" />
                    <small id="reference-host-help">{{referenceDraft.hostEnabled ? '链接有效期 '+REFERENCE_LINK_MINUTES+' 分钟，关闭图床即失效。可在画布「图片信息」中生成链接。' : '开启后，支持链接的自定义渠道可通过临时 URL 取图。'}}</small>
                  </div>
                </div>
                <template v-if="referenceDraft.hostEnabled">
                  <div class="prefs-result-row">
                    <label class="prefs-result-label" for="studio-reference-port">本机端口</label>
                    <div class="ref-control">
                      <input id="studio-reference-port" type="number" min="1024" max="65535" step="1" v-model.number="referenceDraft.port" :disabled="busy"/>
                      <small v-if="hostState.running">运行中 · {{hostState.origin}}</small>
                      <small v-else>只监听本机 127.0.0.1</small>
                    </div>
                  </div>
                  <div class="prefs-result-row">
                    <label class="prefs-result-label" for="studio-reference-base">公网映射地址（可选）</label>
                    <div class="ref-control">
                      <input id="studio-reference-base" v-model.trim="referenceDraft.publicBase" type="url" autocomplete="off" spellcheck="false" placeholder="https://img.example.com" :disabled="busy" aria-describedby="reference-public-help" />
                      <button type="button" class="studio-secondary" :disabled="busy || !!referenceIssue || referenceDirty || !hostState.running" @click="saveReferences(true)">检测连接</button>
                      <small id="reference-public-help">将自己的 HTTPS 地址转发到本机端口。留空或检测失败时，远程渠道仍内嵌发送。Gemini 需支持 fileData。公网链接持有者可取图。</small>
                    </div>
                  </div>
                </template>
              </div>
              <div class="prefs-result-footer">
                <span v-if="referenceIssue || referenceFailure || (!referenceDirty && hostState.warning)" role="alert" class="studio-error prefs-result-status">{{ referenceIssue || referenceFailure || hostState.warning }}</span>
                <span v-else role="status" class="prefs-result-status" :class="{ 'is-dirty': referenceDirty }">{{referenceDirty ? '有未保存的更改' : referenceNotice}}</span>
                <div class="prefs-result-actions">
                  <button type="button" aria-label="恢复参考图默认设置" class="studio-secondary" :disabled="busy || !savedReferences" @click="referenceDraft=defaultReferencePreferences();referenceEdited()">恢复默认</button>
                  <button class="studio-primary" type="submit" :disabled="busy || !savedReferences || (!referenceDirty && !hostState.warning) || !!referenceIssue">保存参考图设置</button>
                </div>
              </div>
            </form>
            <form class="prefs-card prefs-result-card" aria-labelledby="studio-results-title" novalidate @submit.prevent="saveResults">
              <header class="prefs-card-head">
                <h4 id="studio-results-title">画布结果节点</h4>
                <span class="prefs-head-hint">仅影响本机接收的生成结果</span>
              </header>
              <fieldset class="prefs-result-formats" :disabled="busy || !savedResults" @change="resultEdited">
                <legend>接收格式</legend>
                <div class="prefs-format-grid">
                  <label v-for="format in RESULT_FORMATS" :key="format.id" class="prefs-format">
                    <input v-model="resultDraft.formats" type="checkbox" :value="format.id" /><span>{{ format.label }}</span>
                  </label>
                </div>
              </fieldset>
              <div class="prefs-result-settings">
                <div class="prefs-result-row">
                  <span id="studio-transport-label" class="prefs-result-label">接收协议</span>
                  <div class="studio-segmented prefs-result-control" role="group" aria-labelledby="studio-transport-label">
                    <button v-for="option in RESULT_TRANSPORTS" :key="option.id" type="button" :aria-pressed="resultDraft.transport === option.id" :disabled="busy || !savedResults" @click="resultDraft.transport = option.id; resultEdited()">{{ option.label }}</button>
                  </div>
                </div>
                <div class="prefs-result-row">
                  <label for="studio-image-timeout" class="prefs-result-label">自定义渠道生图超时</label>
                  <div class="prefs-timeout-control">
                    <span class="prefs-number">
                      <input id="studio-image-timeout" v-model.number="resultDraft.timeoutSeconds" type="number" min="1" :max="IMAGE_TIMEOUT_MAX" step="1" required :disabled="busy || !savedResults" aria-describedby="result-timeout-hint" :aria-invalid="!!resultIssue" @input="resultEdited" />
                      <span aria-hidden="true">秒</span>
                    </span>
                    <small id="result-timeout-hint">默认 {{ IMAGE_TIMEOUT_DEFAULT }} 秒 · 可用范围 1–{{ IMAGE_TIMEOUT_MAX }} 秒</small>
                  </div>
                </div>
                <div class="prefs-result-row">
                  <label for="studio-svg-expand-layers" class="prefs-result-label">打开 SVG 时展开图层</label>
                  <input id="studio-svg-expand-layers" v-model="resultDraft.autoExpandSvgLayers" class="prefs-switch" type="checkbox" role="switch" :disabled="busy || !savedResults" @change="resultEdited" />
                </div>
              </div>
              <div class="prefs-result-footer">
                <span v-if="resultIssue || resultFailure" role="alert" class="studio-error prefs-result-status">{{ resultIssue || resultFailure }}</span>
                <span v-else role="status" class="prefs-result-status" :class="{ 'is-dirty': resultDirty }">{{ resultDirty ? '有未保存的更改' : resultNotice }}</span>
                <div class="prefs-result-actions">
                  <button type="button" class="studio-secondary" :disabled="busy || !savedResults" @click="resultDraft = defaultResultPreferences(); resultEdited()">恢复默认</button>
                  <button class="studio-primary" type="submit" :disabled="busy || !resultDirty || !!resultIssue">保存设置</button>
                </div>
              </div>
            </form>
            <section class="prefs-card prefs-prompt" aria-labelledby="studio-prompts-title">
              <header class="prefs-prompt-copy">
                <h4 id="studio-prompts-title">提示词来源</h4>
                <p id="studio-prompts-hint">打开提示词库时默认显示的内容，选择后自动保存。</p>
              </header>
              <div class="prefs-prompt-actions">
                <template v-if="sourceError">
                  <span class="studio-error" role="alert">{{ sourceError }}</span>
                  <button type="button" class="studio-secondary" @click="loadPromptSources">重试</button>
                </template>
                <select v-else aria-label="默认提示词来源" aria-describedby="studio-prompts-hint" :value="promptSource" :disabled="!promptSources" @change="emit('prompt-source', $event.target.value)">
                  <option v-if="!promptSources" :value="promptSource">正在读取…</option>
                  <template v-else>
                    <option v-if="promptSource && !promptSources.some(row => row.id === promptSource)" :value="promptSource" disabled>原来源暂不可用</option>
                    <option value="">全部提示词 · {{ sourceTotal }} 条</option>
                    <option v-for="row in promptSources" :key="row.id" :value="row.id">{{ row.name }} · {{ row.count }} 条</option>
                  </template>
                </select>
                <button type="button" class="studio-secondary" :disabled="busy" @click="openWorkspaceSetting('open-prompts')">打开提示词库</button>
              </div>
            </section>
          </template>
          <template v-else-if="section === 'storage'">
            <DesktopStorageSettings />
          </template>
          <DesktopCloudPane v-else-if="section === 'platform'"
            :platform="platform" :pending="pending" :project-id="projectId" :project-name="projectName"
            :sync-state="syncState" :projects="cloudProjects" :loading="cloudLoading" :busy="busy"
            :list-error="cloudListError" :sync-error="cloudSyncError"
            @login="startLogin" @logout="disconnectPlatform" @refresh="refreshCloud" @sync="sync"
            @reopen="guarded(() => studioRequest('platform/open', 'POST'))" />
        </section>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
/* The standalone desktop gallery and its settings entry share the same surface tokens. */
.studio-settings, :global(.desktop-asset-page) {
  --bg:var(--ui-surface-sunken,#191e27); --panel:var(--ui-surface-raised,#242d3b); --rail:color-mix(in srgb,var(--panel) 62%,var(--bg));
  --ink:var(--ui-text,#eef2f8); --muted:var(--ui-muted,#b6c2d6); --line:var(--ui-border,#414c60); --line-soft:var(--wb-divider,rgba(255,255,255,.10));
  --field:var(--ui-surface,#202732); --field-hover:color-mix(in srgb,var(--ink) 7%,var(--field)); --pill:var(--bg);
  --active:color-mix(in srgb,var(--ui-action,#1d4ed8) 26%,var(--field)); --active-ink:var(--ink); --accent:var(--ui-focus,#8ab4ff); --placeholder:var(--ui-subtle,#a6b2c3);
  --primary:var(--ui-action,#1d4ed8); --on-primary:var(--ui-on-action,#fff); --danger:var(--ui-danger,#fda29b); --success:var(--ui-success,#6ce9a6); --storage-error:var(--danger); --r-sm:9px; --r-md:12px;
  color-scheme:dark;
}
.studio-settings {
  --thumb-bg:#0b0f16; --thumb-panel:#39424f; --thumb-line:rgba(255,255,255,.16);
  --thumb-wall:#3b5473;
  color:var(--ink); box-sizing:border-box; position:fixed; inset:0; margin:auto;
  padding:0; width:min(1280px,calc(100vw - 40px)); max-width:none; height:min(780px,calc(100dvh - 40px)); max-height:none;
  overflow:hidden; background:var(--bg);
  border:1px solid var(--line); border-radius:18px; font:14px/1.45 "Segoe UI","Microsoft YaHei",sans-serif;
  box-shadow:var(--wb-float-shadow,0 28px 90px rgba(0,0,0,.45));
}
.studio-settings.light, :global(.desktop-asset-page.light) {
  --bg:var(--ui-surface,#fafbfd); --panel:var(--ui-surface-raised,#fff); --rail:color-mix(in srgb,var(--ink) 3%,var(--bg));
  --ink:var(--ui-text,#142039); --muted:var(--ui-muted,#536173); --line:var(--ui-border,#d7dce4); --line-soft:var(--wb-divider,rgba(15,23,42,.1));
  --field:var(--ui-surface-raised,#fff); --field-hover:color-mix(in srgb,var(--ink) 4%,var(--field)); --pill:var(--ui-surface-sunken,#e8edf3);
  --active:color-mix(in srgb,var(--primary) 10%,var(--field)); --active-ink:var(--ink); --accent:var(--ui-focus,#1d4ed8); --placeholder:var(--ui-subtle,#5c687a);
  --danger:var(--ui-danger,#b42318); --success:var(--ui-success,#067647);
  color-scheme:light;
}
.studio-settings.light {
  --thumb-bg:#eef2f7; --thumb-panel:#ffffff; --thumb-line:rgba(15,23,42,.10);
  --thumb-wall:#c6d4e4;
  box-shadow:var(--wb-float-shadow,0 24px 80px rgba(15,23,42,.2));
}
.studio-settings[open] { display:flex; flex-direction:column; }
.studio-settings::backdrop { background:var(--wb-scrim,rgba(4,6,10,.62)); }
.studio-settings-head { display:flex; flex:0 0 59px; align-items:center; justify-content:space-between; padding:0 14px 0 21px; border-bottom:1px solid var(--line-soft); box-sizing:border-box; background:var(--panel); }
.studio-settings-head h2 { display:flex; align-items:center; gap:9px; font-size:16px; font-weight:650; margin:0; }
.studio-settings-head h2 svg { color:var(--accent); }
.studio-settings-layout { display:grid; grid-template-columns:clamp(138px,13.35%,176px) minmax(0,1fr); flex:1; min-height:0; }
.studio-settings-sidebar { display:flex; min-height:0; flex-direction:column; justify-content:space-between; gap:12px; padding:20px 12px 18px; border-inline-end:1px solid var(--line-soft); background:var(--rail); }
.studio-settings-sidebar nav { display:grid; align-content:start; gap:4px; min-height:0; overflow:auto; }
.studio-settings :is(button, input, select):focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.studio-settings button { border:1px solid var(--line); background:var(--field); color:var(--ink); font:inherit; cursor:pointer; padding:0 12px; min-height:34px; border-radius:var(--r-sm); }
.studio-settings button:hover:not(:disabled) { background:var(--field-hover); }
.studio-settings button:disabled { opacity:.45; cursor:default; }
.studio-settings-head button { padding:0; min-width:32px; min-height:32px; display:grid; place-items:center; background:transparent; border-color:transparent; color:var(--muted); }
.studio-settings-head svg { width:16px; height:16px; }
.studio-settings-sidebar button { display:flex; align-items:center; gap:10px; border:0; background:transparent; white-space:nowrap; }
.studio-settings-sidebar nav button { position:relative; text-align:left; padding:0 12px; min-height:40px; border-radius:9px; }
.studio-settings-sidebar nav button[aria-current] { background:var(--active); color:var(--active-ink); font-weight:600; }
.studio-settings-sidebar nav button[aria-current]::before { content:''; position:absolute; left:0; top:10px; bottom:10px; width:3px; border-radius:3px; background:var(--accent); }
.studio-settings-sidebar :is(nav,.studio-settings-backup) svg { flex:none; }
.studio-settings-backup { display:grid; gap:8px; border-top:1px solid var(--line-soft); padding-top:11px; text-align:center; }
.studio-settings-backup > div { display:flex; justify-content:center; gap:4px; }
.studio-settings-backup button { gap:5px; padding:0 7px; font-size:13px; }
.studio-settings-backup svg { width:16px; height:16px; }
.studio-settings-backup small { font-size:11px; color:var(--muted); }
.studio-settings-body { min-width:0; min-height:0; overflow:auto; padding:22px; }
.studio-settings-body.studio-storage-page { display:flex;flex-direction:column;overflow:hidden;padding-block-end:14px; }
.studio-channel-page { display:flex; flex-direction:column; padding:0; overflow:hidden; }
.studio-channel-page > :deep(.channels-layout) { flex:1; height:auto; }
.studio-settings ::-webkit-scrollbar { width:10px; height:10px; }
.studio-settings ::-webkit-scrollbar-thumb { background:rgba(143,141,156,.48); border:3px solid transparent; background-clip:content-box; border-radius:999px; }
.studio-settings-body h3 { margin:20px 0 10px; font-size:15px; font-weight:650; }
.studio-settings-body > h3:first-of-type { margin-top:0; }
.studio-settings-body p { color:var(--muted); font-size:13px; }
.studio-settings-body .studio-feedback { margin:0 0 12px; }
.studio-channel-page .studio-feedback { margin:0; padding:8px 16px; border-bottom:1px solid var(--line-soft); }
.studio-settings-body .studio-error { color:var(--danger); overflow-wrap:anywhere; }
.studio-settings-body form { display:grid; gap:14px; }
.studio-settings .studio-primary { background:var(--primary); color:var(--on-primary); border-color:transparent; }
.studio-settings .studio-primary:hover:not(:disabled) { background:var(--wb-action-hover,var(--primary)); }
.studio-settings-body button[aria-pressed=true] { background:var(--active); color:var(--active-ink); border-color:var(--accent); }
.studio-primary { justify-self:end; }
.studio-settings-body.studio-route-page { display:flex; flex-direction:column; padding:0; overflow:hidden; }
.studio-route-page .studio-feedback { margin:0; padding:8px 22px; }
.studio-settings-body .route-editor { display:flex; gap:0; }
.studio-checklist { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr)); gap:10px 18px; }
.studio-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.studio-checklist label { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:start; gap:8px; min-width:0; overflow-wrap:anywhere; line-height:1.45; cursor:pointer; }
.studio-checklist label input { margin-top:2px; }
@media (max-width:1180px) { .studio-checklist { grid-template-columns:repeat(2,minmax(0,1fr)); } }
@media (max-width:760px) { .studio-checklist { grid-template-columns:minmax(0,1fr); } }
.studio-settings input[type=checkbox] { width:16px; height:16px; margin:0; flex:none; accent-color:var(--accent); }
.studio-option-list { display:grid; max-width:740px; gap:8px; list-style:none; margin:12px 0; padding:0; }
.studio-option-list > :is(button,label,li) { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:42px; text-align:left; padding:8px 12px; border-radius:10px; border:1px solid var(--line); background:var(--field); }
.studio-option-list button strong,.studio-option-list button small { display:block; }
.studio-option-list button small { color:var(--muted); margin-top:2px; }
.studio-more { margin:14px 0; }
@media(max-width:1180px) {
  .studio-settings-sidebar nav button{font-size:13px;gap:7px;padding-inline:8px}
  .studio-settings-backup button{gap:3px;padding-inline:4px;font-size:12px}
  .studio-settings-backup small{white-space:normal;overflow-wrap:anywhere;text-wrap:balance}
}
@media(min-width:871px) and (max-height:740px) {
  .studio-settings-sidebar{padding-block:12px;gap:9px}
  .studio-settings-sidebar nav button{min-height:35px}
}
@media(max-width:870px) {
  .studio-settings { width:calc(100vw - 20px); height:calc(100dvh - 20px); border-radius:22px; }
  .studio-settings-layout { grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr); }
  .studio-settings-sidebar { padding:6px 10px; flex-direction:row; align-items:center; border-inline-end:0; border-bottom:1px solid var(--line-soft); min-width:0; }
  .studio-settings-sidebar nav { grid-template-columns:repeat(3,minmax(0,1fr)); flex:1; }
  .studio-settings-sidebar nav button { min-height:32px; padding:0 8px; font-size:12px; }
  .studio-settings-sidebar nav svg,.studio-settings-backup small { display:none; }
  .studio-settings-backup { border:0; padding:0; }
  .studio-settings-backup > div { flex-wrap:wrap; }
  .studio-channel-page { display:block; overflow:auto; }
}
@media(max-width:620px) {
  .studio-settings-head { flex-basis:48px; }
  .studio-settings-sidebar { flex-wrap:wrap; gap:6px 12px; }
  .studio-settings-sidebar nav { flex-basis:100%; }
  .studio-settings-sidebar nav button { padding:0 4px; justify-content:center; }
  .studio-settings-backup button { min-height:26px; }
}
.studio-param-row { display:grid; gap:6px; padding:8px 0; border-bottom:1px solid var(--studio-line, rgba(128,128,128,.18)); }
.studio-param-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.studio-param-toggle { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--ui-muted); cursor:pointer; }
.studio-param-chips { display:flex; flex-wrap:wrap; gap:6px; }
.studio-param-chip { display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border:1px solid var(--studio-line, rgba(128,128,128,.28)); border-radius:999px; background:transparent; color:inherit; font:inherit; font-size:12px; cursor:pointer; }
.studio-param-chip span { opacity:.55; }
.studio-param-chip.off { opacity:.45; text-decoration:line-through; }
.studio-param-add { display:flex; gap:8px; align-items:center; }
.studio-param-add input { flex:1 1 auto; min-width:0; padding:5px 9px; border:1px solid var(--studio-line, rgba(128,128,128,.28)); border-radius:8px; background:transparent; color:inherit; font:inherit; font-size:12px; }
.studio-param-add button, .studio-param-reset { padding:4px 10px; border:1px solid var(--studio-line, rgba(128,128,128,.28)); border-radius:8px; background:transparent; color:inherit; font:inherit; font-size:12px; cursor:pointer; }
.studio-param-hint { margin:0; font-size:11.5px; color:var(--ui-muted); }
.studio-card.prompt-preferences { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px 20px; }
.prompt-preferences .studio-section-head { flex:1 1 280px; }
.prompt-source-actions { display:flex; flex:0 1 392px; align-items:center; gap:10px; max-width:100%; min-width:0; }
.prompt-source-actions select { font:inherit; font-size:13px; color:var(--ink); background:var(--panel); border:1px solid var(--line); border-radius:var(--r-sm); padding:0 10px; width:min(265px,100%); min-width:0; height:36px; cursor:pointer; text-overflow:ellipsis; }
.prompt-source-actions .studio-error { max-width:320px; font-size:13px; }
.prompt-source-actions .studio-secondary { min-height:36px; }
@media(max-width:760px) { .prompt-source-actions { flex-basis:100%; flex-wrap:wrap } .prompt-source-actions select { flex:1 1 220px; } }
/* ── 设置面板统一规范 ─────────────────────────────
   内容铺满面板可用宽度：网格类分组按容器自适应列数，线性表单另设可读上限。 */
.studio-settings-body { --studio-measure: 100%; }
.studio-settings-body > :not(.studio-channel-page) { max-width: var(--studio-measure); }
.studio-settings-body > form > *,
.studio-settings-body > section { max-width: var(--studio-measure); }
.studio-card { display: grid; gap: 14px; padding: 16px 18px; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--field); }
.studio-card + .studio-card { margin-top: 16px; }
.studio-card[aria-labelledby="studio-system-title"] .studio-more { margin: 0; }
.studio-settings-body .result-preferences { gap: 18px; min-width: 0; }
.result-formats { border: 0; margin: 0; padding: 0; min-width: 0; }
.result-formats legend, .result-control > :first-child { padding: 0; font-weight: 500; font-size: 13px; }
.result-format-options { display: flex; align-items: center; gap: 4px 24px; flex-wrap: wrap; margin-top: 6px; }
.result-format-options label { display: inline-flex; align-items: center; gap: 8px; min-height: 34px; font-size: 13px; cursor: pointer; }
.result-control { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px; }
.result-control > :first-child { flex-basis: 124px; }
.result-layer-control label { min-height: 30px; display: inline-flex; align-items: center; cursor: pointer; }
.result-layer-control input { width: 16px; height: 16px; margin: 0; accent-color: var(--primary); cursor: pointer; }
.result-layer-control input:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.result-formats + .result-control { padding-top: 16px; border-top: 1px solid var(--line); }
.result-control .result-transport { max-width: 100%; flex-wrap: wrap; }
.result-control .result-transport button[aria-pressed="true"] { background: var(--primary); color: var(--on-primary); font-weight: 600; }
.result-timeout-value { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; }
.result-timeout-value input { box-sizing: border-box; width: 98px; height: 36px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--line); color: var(--ink); background: var(--panel); font: inherit; font-variant-numeric:tabular-nums; }
.result-timeout-value span, .result-footer span { font-size: 12px; color: var(--muted); }
.result-footer span { overflow-wrap: anywhere; }
.studio-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.studio-section-head h3 { margin: 0; font-size: 14px; font-weight: 650; }
.studio-section-head p { margin: 4px 0 0; font-size: 12px; line-height: 1.55; color: var(--muted); }
.studio-count { flex: none; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, currentColor 8%, transparent); color: var(--muted); font-size: 11px; line-height: 1.6; white-space: nowrap; }
.studio-check-list { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.studio-check-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 10px; min-height: 74px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--bg); cursor: pointer; transition: border-color .15s ease, background-color .15s ease; }
.studio-check-row:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--line)); background: var(--field-hover); }
.studio-check-row.on { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); }
.studio-check-row input { margin: 2px 0 0; }
.studio-check-copy { display: grid; gap: 3px; min-width: 0; }
.studio-check-copy strong { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.studio-check-copy small { color: var(--muted); font-size: 11.5px; }
@media (max-width: 1180px) { .studio-check-list { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 860px) { .studio-check-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 560px) { .studio-check-list { grid-template-columns: minmax(0, 1fr); } }
.studio-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-top: 12px; border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent); }
.studio-card > .studio-row:first-of-type { padding-top: 0; border-top: 0; }
.studio-row-copy { display: grid; gap: 3px; min-width: 0; }
.studio-row-copy strong { font-size: 13px; font-weight: 600; }
.studio-row-copy small { color: var(--muted); font-size: 11.5px; line-height: 1.5; }
.studio-segmented { display: inline-flex; flex: none; padding: 3px; gap: 3px; border: 1px solid var(--line); border-radius: 9px; background: color-mix(in srgb, currentColor 4%, transparent); }
.studio-segmented button { padding: 5px 14px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 12.5px; cursor: pointer; }
.studio-segmented button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent, #fff); }
.studio-secondary { flex: none; padding: 6px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 12.5px; cursor: pointer; }
.studio-secondary:hover { background: color-mix(in srgb, currentColor 6%, transparent); }
@media (max-width: 760px) {
  .studio-row { flex-direction: column; align-items: stretch; gap: 8px; }
  .studio-segmented, .studio-secondary { align-self: flex-start; }
}
/* 偏好设置：单选行与卡片一致 */
.studio-option-list { max-width: 760px; gap: 4px; margin: 0; }
/* 偏好设置：选项铺成等宽卡片，避免右侧留下大片空白。 */
.studio-card[aria-labelledby="studio-system-title"] .studio-option-list {
  max-width: none;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 8px;
}
.studio-option-list > button, .studio-option-list > label, .studio-option-list > li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; padding: 8px 10px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.studio-option-list > :is(button, label):has(.studio-option-radio) { display: grid; grid-template-columns: auto minmax(0, 1fr); justify-content: start; }
.studio-option-list > button:hover, .studio-option-list > label:hover { background: color-mix(in srgb, currentColor 5%, transparent); }
.studio-option-list > button[aria-pressed="true"] { border-color: color-mix(in srgb, var(--accent) 42%, transparent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.studio-option-radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid color-mix(in srgb, currentColor 34%, transparent); }
.studio-option-radio.on { border-color: var(--accent); background: radial-gradient(circle, var(--accent) 0 42%, transparent 46%); }
.studio-option-copy { display: grid; gap: 2px; min-width: 0; }
.studio-option-copy strong { font-size: 13px; font-weight: 600; }
.studio-option-copy small { color: var(--muted); font-size: 11.5px; line-height: 1.5; }
/* 外观：一块底色、一组内容块、一行说明。内缩统一 6%，内间距与外间距按 10:16 取样。 */
.studio-theme-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); gap: 16px; align-items: start; }
.studio-theme-item { display: grid; gap: 10px; align-content: start; min-width: 0; }
.studio-theme-card {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 14px;
  overflow: hidden;
  background-color: var(--thumb-bg);
  /* 同色相的环境光 + 画布点阵，最多两层。 */
  background-image:
    radial-gradient(120% 82% at 0% 0%, color-mix(in srgb, var(--thumb-wall) 60%, transparent), transparent 70%),
    radial-gradient(circle, color-mix(in srgb, var(--ink) 7%, transparent) 1px, transparent 1.1px);
  background-size: 100% 100%, 16px 16px;
  transition: box-shadow .15s ease;
}
.studio-theme-card:hover { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 16%, transparent); }
.studio-theme-card.on { box-shadow: inset 0 0 0 2px var(--accent); }
.studio-theme-card .studio-theme-pick { position: absolute; inset: 0; display: block; width: 100%; padding: 0; border: 0; border-radius: inherit; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.studio-theme-scene { position: absolute; inset: 0; }
/* 顶栏、面板与画布卡片共用 6% 内缩和 6% 栏间距。 */
.studio-thumb-island { position: absolute; left: 6%; top: 6%; width: 26%; height: 5%; border-radius: 999px; border: 0; background: color-mix(in srgb, var(--thumb-panel) 92%, transparent); }
.studio-thumb-panel { position: absolute; left: 6%; top: 18%; width: 26%; height: 40%; display: grid; grid-template-rows: auto auto auto; align-content: start; gap: 7%; padding: 5%; border-radius: 6px; border: 0; background: var(--thumb-panel); }
.studio-thumb-bar { display: block; width: 52%; height: 7%; min-height: 2px; border-radius: 2px; background: color-mix(in srgb, var(--ink) 46%, transparent); }
.studio-thumb-line { display: block; width: 100%; height: 6%; min-height: 2px; border-radius: 2px; background: color-mix(in srgb, var(--ink) 24%, transparent); }
.studio-thumb-line.short { width: 64%; }
.studio-thumb-card { position: absolute; border-radius: 5px; border: 0; background: color-mix(in srgb, var(--thumb-panel) 80%, var(--thumb-bg)); }
.studio-thumb-card.is-a { left: 38%; top: 18%; width: 26%; height: 22%; }
.studio-thumb-card.is-b { left: 38%; top: 46%; width: 26%; height: 12%; }
.studio-thumb-card.is-c { left: 70%; top: 18%; width: 24%; height: 12%; }
.studio-theme-scene.is-glass .studio-thumb-panel,
.studio-theme-scene.is-glass .studio-thumb-island,
.studio-theme-scene.is-glass .studio-thumb-card {
  border: 0;
  background: color-mix(in srgb, var(--thumb-panel) 44%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .55);
  -webkit-backdrop-filter: blur(4px) saturate(1.05);
  backdrop-filter: blur(4px) saturate(1.05);
}
.studio-theme-scene.is-glass .studio-thumb-line { background: color-mix(in srgb, var(--ink) 32%, transparent); }
.studio-theme-scene.is-glass .studio-thumb-bar { background: color-mix(in srgb, var(--ink) 56%, transparent); }
/* 说明压在底部渐隐带上，左右内缩与内容块同为 6%。 */
.studio-theme-caption { position: absolute; left: 0; right: 0; bottom: 0; display: grid; gap: 3px; padding: 26px 6% 6%; background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--thumb-bg) 94%, transparent) 54%); color: var(--ink); }
.studio-theme-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
.studio-theme-name strong { min-width: 0; font-size: 13.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-theme-check { flex: none; width: 14px; height: 14px; color: var(--accent); }
.studio-theme-caption small { display: -webkit-box; font-size: 11.5px; line-height: 1.5; opacity: .76; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }
/* 微调：右上角的无框图标按钮，同样贴在 6% 内缩线上。 */
.studio-theme-card .studio-theme-detail-btn { position: absolute; right: 6%; top: 6%; z-index: 2; display: grid; place-items: center; min-width: 28px; min-height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--ink); opacity: .72; }
.studio-theme-card .studio-theme-detail-btn svg { width: 15px; height: 15px; }
.studio-theme-card .studio-theme-detail-btn:hover:not(:disabled) { opacity: 1; background: color-mix(in srgb, var(--ink) 14%, transparent); }
.studio-theme-card .studio-theme-detail-btn[aria-expanded="true"] { opacity: 1; background: color-mix(in srgb, var(--accent) 28%, transparent); }
.studio-theme-params { display: grid; gap: 2px; }
@media (max-width: 620px) {
  .studio-theme-grid { grid-template-columns: minmax(0, 1fr); }
}
.studio-theme-note { margin: 14px 2px 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.studio-param-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 10px; }
.studio-param-name { color: var(--muted); font-size: 12px; }
.studio-theme-foot { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 12px; }
.studio-param-inline { display: inline-flex; align-items: center; gap: 10px; flex: none; }
.studio-param-inline input[type="range"] { width: clamp(96px, 14vw, 168px); accent-color: var(--accent); }
.studio-param-inline input[type="color"] { width: 26px; height: 26px; padding: 0; border: 1px solid var(--line); border-radius: 50%; background: transparent; cursor: pointer; }
.studio-param-value { min-width: 42px; font-size: 12px; font-variant-numeric: tabular-nums; text-align: right; }

/* ── 创作参数：每组一张底面，标签、开关、选项各有稳定位置 ───────────── */
.studio-settings-body .creation-form { gap: 16px; }
.studio-settings-body .creation-notice { margin: 0; padding: 8px 12px; justify-self: start; border-radius: 9px; background: color-mix(in srgb, var(--accent) 10%, var(--field)); color: var(--ink); font-size: 12.5px; line-height: 1.55; }
.creation-card { min-width: 0; border: 1px solid var(--line); border-radius: 14px; background: var(--field); overflow: hidden; }
.creation-card-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 16px 18px 14px; border-bottom: 1px solid var(--line-soft); }
.creation-mode-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, var(--bg)); }
.creation-mode-icon svg { width: 19px; height: 19px; }
.creation-mode-copy { min-width: 0; }
.creation-mode-copy h4 { margin: 0; color: var(--ink); font-size: 15px; font-weight: 650; line-height: 1.4; }
.studio-settings-body .creation-mode-copy p { margin: 3px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.6; }
.studio-settings .creation-reset { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex: none; min-height: 32px; padding: 0 10px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--muted); font-size: 12.5px; font-weight: 550; white-space: nowrap; }
.studio-settings .creation-reset svg { width: 15px; height: 15px; }
.studio-settings .creation-reset:hover:not(:disabled) { background: var(--field-hover); color: var(--ink); }
.creation-list { padding: 0 18px 4px; }
.creation-row { display: grid; grid-template-columns: minmax(104px, 124px) minmax(0, 1fr); align-items: start; gap: 10px 24px; min-width: 0; padding: 14px 0; border-top: 1px solid var(--line-soft); }
.creation-row:first-child { border-top: 0; }
.creation-label { min-width: 0; padding-top: 4px; }
.creation-label strong { display: block; color: var(--ink); font-size: 14px; font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; }
.creation-row.is-hidden .creation-label strong { color: var(--muted); }
.creation-toggle { display: inline-flex; align-items: center; gap: 6px; margin-top: 5px; min-height: 24px; color: var(--muted); font-size: 12.5px; line-height: 1.4; cursor: pointer; }
.creation-toggle:hover { color: var(--ink); }
.creation-toggle input { margin: 0; cursor: pointer; }
.creation-options { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 6px; min-width: 0; min-height: 32px; }
.studio-settings .creation-chip { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 32px; min-height: 32px; padding: 0 9px; border: 1px solid var(--line-soft); border-radius: 8px; background: var(--pill); color: var(--ink); font-size: 12.5px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
.studio-settings .creation-chip[aria-pressed="true"] { border-color: var(--line-soft); background: var(--pill); color: var(--ink); font-weight: 500; }
.studio-settings .creation-chip:hover:not(:disabled) { border-color: color-mix(in srgb, var(--accent) 42%, var(--line)); background: var(--field-hover); color: var(--ink); }
.creation-symbol { display: inline-grid; place-items: center; min-width: 12px; color: var(--muted); font-size: 14px; font-weight: 400; line-height: 1; transform: translateY(-.5px); }
.studio-settings .creation-chip.off, .studio-settings .creation-chip.off[aria-pressed="false"] { border: 1px dashed var(--line); background: transparent; color: var(--muted); }
.creation-chip.off .creation-chip-label { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--muted) 70%, transparent); }
.creation-chip.off .creation-symbol { color: var(--accent); font-weight: 600; }
.studio-settings .creation-chip.off:hover:not(:disabled) { border-color: color-mix(in srgb, var(--accent) 42%, var(--line)); background: var(--field-hover); color: var(--ink); }
.creation-add { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.creation-add input { box-sizing: border-box; width: 146px; height: 32px; min-height: 32px; padding: 0 10px; border: 1px dashed color-mix(in srgb, var(--muted) 40%, var(--line)); border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 12.5px; }
.creation-add input::placeholder { color: var(--muted); opacity: 1; }
.creation-add input:hover { border-color: color-mix(in srgb, var(--accent) 46%, var(--line)); }
.creation-add input:focus { border-style: solid; border-color: var(--accent); background: var(--pill); }
.studio-settings .creation-add button { display: inline-flex; align-items: center; justify-content: center; gap: 3px; height: 32px; min-height: 32px; padding: 0 10px 0 7px; border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--line)); border-radius: 8px; background: color-mix(in srgb, var(--accent) 7%, transparent); color: var(--accent); font-size: 12.5px; font-weight: 600; white-space: nowrap; cursor: pointer; }
.studio-settings .creation-add button svg { width: 14px; height: 14px; }
.studio-settings .creation-add button:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 16%, transparent); border-color: var(--accent); }
.creation-slider-note { display: flex; align-items: flex-start; gap: 8px; min-height: 32px; padding: 5px 0; color: var(--muted); }
.creation-slider-note svg { flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--accent); }
.studio-settings-body .creation-slider-note p { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.65; }

/* ── 偏好设置：窗口行为、结果接收、提示词来源 ─────────────────────── */
.sound-controls{display:flex;flex-wrap:wrap;align-items:center;gap:10px;color:var(--ink);font-size:13px;font-variant-numeric:tabular-nums}
.sound-controls label{min-width:76px}
.sound-controls input[type=range]{flex:1 1 140px;min-width:90px;accent-color:var(--primary);cursor:pointer}
.prefs-card { display: grid; gap: 14px; min-width: 0; padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--field); }
.prefs-card + .prefs-card { margin-top: 16px; }
.prefs-card-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 16px; min-width: 0; }
.prefs-card-head h4, .prefs-prompt-copy h4 { margin: 0; color: var(--ink); font-size: 15px; font-weight: 650; line-height: 1.4; }
.prefs-head-hint { color: var(--muted); font-size: 12px; line-height: 1.55; }
.prefs-close-options { display: flex; flex-wrap: wrap; gap: 10px; }
.prefs-control-scale { display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px; }
.prefs-control-scale input { width: 7ch; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--pill); color: var(--ink); font: inherit; font-variant-numeric: tabular-nums; }
.prefs-control-scale input:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.studio-settings button.prefs-choice { display: grid; grid-template-columns: 22px minmax(0, 1fr); align-items: start; justify-content: start; flex: 1 1 210px; gap: 11px; min-width: 0; min-height: 66px; padding: 12px 14px; border: 1px solid var(--line-soft); border-radius: 12px; background: var(--bg); color: var(--ink); text-align: left; white-space: normal; transition: background-color .15s ease, border-color .15s ease; }
.studio-settings button.prefs-choice:hover:not(:disabled) { border-color: var(--line); background: var(--field-hover); }
.prefs-choice-mark { display: grid; place-items: center; width: 22px; height: 22px; margin-top: 0; border: 1.5px solid color-mix(in srgb, var(--muted) 55%, var(--bg)); border-radius: 50%; color: transparent; }
.prefs-choice-mark svg { width: 14px; height: 14px; stroke-width: 2.2; }
.studio-settings button.prefs-choice[aria-pressed="true"] { border-color: color-mix(in srgb, var(--accent) 52%, var(--line)); background: color-mix(in srgb, var(--accent) 9%, var(--bg)); color: var(--ink); }
.studio-settings button.prefs-choice[aria-pressed="true"]:hover:not(:disabled) { border-color: color-mix(in srgb, var(--accent) 70%, var(--line)); background: color-mix(in srgb, var(--accent) 12%, var(--bg)); }
.prefs-choice[aria-pressed="true"] .prefs-choice-mark { border-color: var(--primary); background: var(--primary); color: var(--on-primary); }
.prefs-choice-copy { display: grid; gap: 2px; min-width: 0; }
.prefs-choice-copy strong { color: inherit; font-size: 13.5px; font-weight: 650; line-height: 1.45; }
.studio-settings-body .prefs-choice-copy small { color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.55; overflow-wrap: anywhere; }
.prefs-close-foot { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.studio-settings .prefs-close-foot button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 34px; padding: 0 12px; background: transparent; color: var(--ink); font-size: 12.5px; }
.studio-settings .prefs-close-foot button svg { width: 15px; height: 15px; color: var(--muted); }
.studio-settings .prefs-close-foot button:hover:not(:disabled) { background: var(--field-hover); }
.studio-settings-body .prefs-result-card { gap: 14px; }
.prefs-result-formats { min-width: 0; margin: 0; padding: 0; border: 0; }
.prefs-result-formats legend { padding: 0; color: var(--ink); font-size: 13.5px; font-weight: 600; line-height: 1.5; }
.prefs-format-grid { display: grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap: 8px; margin-top: 9px; }
.prefs-format { display: flex; align-items: center; justify-content: center; gap: 7px; min-width: 0; height: 36px; padding: 0 6px; border: 1px solid var(--line-soft); border-radius: 9px; background: var(--bg); color: var(--ink); font-size: 13px; font-weight: 550; line-height: 1; white-space: nowrap; cursor: pointer; transition: border-color .15s ease, background-color .15s ease; }
.prefs-format input { margin: 0; cursor: pointer; }
.prefs-format:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.prefs-format:has(input:checked) { border-color: color-mix(in srgb, var(--accent) 52%, var(--line)); background: color-mix(in srgb, var(--accent) 8%, var(--bg)); }
.prefs-format:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
.prefs-result-formats:disabled .prefs-format { opacity: .55; cursor: default; }
.prefs-result-formats:disabled .prefs-format input { cursor: default; }
.prefs-result-settings { display: grid; margin-top: 1px; padding-top: 1px; border-top: 1px solid var(--line-soft); }
.prefs-result-row { display: grid; grid-template-columns: minmax(170px, 210px) minmax(0, 1fr); align-items: center; gap: 10px 24px; min-width: 0; padding: 12px 0; border-top: 1px solid var(--line-soft); }
.prefs-result-row:first-child { border-top: 0; }
.prefs-result-row:last-child { padding-bottom: 1px; }
.prefs-result-label { color: var(--ink); font-size: 13.5px; font-weight: 550; line-height: 1.55; overflow-wrap: anywhere; }
.studio-settings .prefs-result-control { justify-self: start; max-width: 100%; flex-wrap: wrap; background: var(--pill); }
.studio-settings .prefs-result-control button { min-height: 32px; padding: 0 15px; white-space: nowrap; }
.studio-settings .prefs-result-control button[aria-pressed="true"] { border-color: transparent; background: var(--primary); color: var(--on-primary); font-weight: 600; }
.studio-settings .creation-toggle input, .studio-settings .prefs-format input { accent-color: var(--primary); }
.prefs-timeout-control, .ref-control { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; }
.studio-settings .ref-control input.prefs-switch { flex: none; }
.studio-settings .ref-control .ref-target { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; color: var(--ink); }
.studio-settings .ref-control :is(input[type=number],input[type=url],select) { margin: 0; padding: 0 10px; height: 34px; border: 1px solid var(--line); border-radius: 9px; color: var(--ink); background: var(--panel); font-size: 13px; font-variant-numeric: tabular-nums; }
.studio-settings .ref-control select { width: auto; min-width: 90px; cursor: pointer; }
.studio-settings .ref-control input[type=number] { width: 95px; }
.studio-settings .ref-control input[type=url] { flex: 1 1 180px; min-width: 0; max-width: 100%; }
.studio-settings-body .ref-control small { flex: 1 1 260px; font-size: 12px; color: var(--muted); line-height: 1.55; overflow-wrap: anywhere; }
.studio-settings-body .ref-control :is(#reference-compress-help,#reference-public-help) { flex-basis: 100%; }
.studio-settings .prefs-reference input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.studio-settings .prefs-reference .prefs-result-status { flex: 1 1 130px; overflow-wrap: anywhere; }
@media (prefers-reduced-motion:reduce) { .studio-settings input.prefs-switch, .studio-settings input.prefs-switch::after { transition: none; } }
.prefs-number { display: inline-flex; align-items: center; box-sizing: border-box; height: 36px; border: 1px solid var(--line); border-radius: 9px; background: var(--panel); color: var(--muted); overflow: hidden; }
.prefs-number input { box-sizing: border-box; width: 64px; height: 34px; min-height: 0; margin: 0; padding: 0 4px 0 11px; border: 0; border-radius: 0; background: transparent; color: var(--ink); font: inherit; font-size: 13.5px; font-variant-numeric: tabular-nums; text-align: right; appearance: textfield; }
.prefs-number input::-webkit-inner-spin-button, .prefs-number input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.studio-settings .prefs-number input:focus-visible { outline: 0; }
.prefs-number:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; border-color: transparent; }
.prefs-number:has(input[aria-invalid="true"]) { border-color: var(--danger); }
.prefs-number > span { padding: 0 11px 0 2px; font-size: 12.5px; }
.studio-settings-body .prefs-timeout-control small { color: var(--muted); font-size: 12px; line-height: 1.55; }
.studio-settings input.prefs-switch { position: relative; display: inline-block; justify-self: start; box-sizing: border-box; width: 38px; height: 22px; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: 999px; background: var(--pill); appearance: none; cursor: pointer; transition: background-color .16s ease, border-color .16s ease; }
.studio-settings input.prefs-switch::after { content: ''; position: absolute; left: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--muted); transition: transform .16s ease, background-color .16s ease; }
.studio-settings input.prefs-switch:checked { border-color: var(--primary); background: var(--primary); }
.studio-settings input.prefs-switch:checked::after { transform: translateX(16px); background: var(--on-primary); }
.studio-settings input.prefs-switch:disabled { opacity: .45; cursor: default; }
.prefs-result-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; padding-top: 12px; border-top: 1px solid var(--line-soft); }
.prefs-result-status { display: inline-flex; align-items: center; gap: 6px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.studio-settings-body .prefs-result-status.studio-error { color: var(--danger); font-size: 12px; }
.prefs-result-status.is-dirty { color: var(--ink); font-weight: 550; }
.prefs-result-status.is-dirty::before { content: ''; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.prefs-result-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.studio-settings .prefs-result-actions button { min-height: 34px; padding: 0 14px; font-size: 12.5px; font-weight: 550; }
.prefs-prompt { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px 24px; }
.prefs-prompt-copy { flex: 1 1 250px; min-width: 0; }
.studio-settings-body .prefs-prompt-copy p { margin: 4px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.6; }
.prefs-prompt-actions { display: flex; align-items: center; flex: 0 1 392px; gap: 8px; min-width: 0; max-width: 100%; }
.prefs-prompt-actions select { flex: 1 1 160px; width: 0; min-width: 0; height: 36px; padding: 0 9px; border: 1px solid var(--line); border-radius: 9px; background: var(--panel); color: var(--ink); font: inherit; font-size: 13px; text-overflow: ellipsis; cursor: pointer; }
.prefs-prompt-actions select:hover:not(:disabled) { border-color: color-mix(in srgb, var(--accent) 42%, var(--line)); }
.prefs-prompt-actions select:disabled { opacity: .6; cursor: default; }
.studio-settings .prefs-prompt-actions .studio-secondary { display: inline-flex; align-items: center; justify-content: center; flex: none; min-height: 36px; padding: 0 13px; white-space: nowrap; }
.studio-settings-body .prefs-prompt-actions .studio-error { flex: 1 1 180px; min-width: 0; color: var(--danger); font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere; }

@media(max-width:960px) { .prefs-format-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media(max-width:620px) {
  .creation-list { padding: 0 14px 4px; }
  .creation-row { grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 12px 0; }
  .creation-label { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 0; }
  .creation-toggle { margin-top: 0; }
  .prefs-card { padding: 14px; }
  .prefs-result-row { grid-template-columns: minmax(0, 1fr); gap: 7px; padding: 11px 0; }
  .prefs-result-settings { border-top-color: var(--line-soft); }
  .prefs-result-footer { align-items: flex-start; }
  .prefs-result-actions { width: 100%; justify-content: flex-end; }
  .studio-settings .prefs-result-actions button { flex: 1 1 120px; }
  .prefs-format-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .prefs-close-foot { justify-content: flex-start; }
}
@media(max-width:480px) {
  .creation-card-head { grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px 12px; padding: 14px 14px 12px; }
  .creation-reset { grid-column: 2; justify-self: start; margin-left: -10px; }
}
</style>
