<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { desktopAdapters, desktopModelFeatureLabels, desktopListFormats, isNanoImageModel, MAX_GROUP_MODELS } from '../../shared/desktop-model-config.js'
import { builtInCallTemplates, callKinds as kinds } from '../../shared/desktop-call-templates.js'
import { MODEL_CATALOG } from '../data/modelCatalog.js'
import { gptImageProfileForName } from '../../shared/image-size-presets.js'
import { studioRequest } from '../utils/desktopStudio.js'
import CustomSelect from './CustomSelect.vue'
import DesktopCallPicker from './DesktopCallPicker.vue'
import DesktopSettingsIcon from './DesktopSettingsIcon.vue'
import ModelArchiveProfile from './ModelArchiveProfile.vue'

const props = defineProps({ channels: Array, connections: Array, callScriptNames: Object, theme: String, busy: Boolean })
const emit = defineEmits(['refresh', 'group-saved', 'group-removed', 'scripts-changed'])
const channelId = ref('')
const groupId = ref('')
const channelForm = reactive({ name: '', baseUrl: '' })
const groupForm = reactive({ name: '', key: '', protocol: 'openai' })
const channelNameInput = ref(null)
const groupNameInput = ref(null)
const channelDraft = ref(false)
const groupDraft = ref(false)
const showKey = ref(false)
const modelDraft = ref(null)
const modelBefore = ref('')
const audioText = ref('你好，欢迎使用浪浪创意工作台。')
const audioVoice = ref('alloy')
const audioPreview = ref('')
const audioError = ref('')
const callPickerOpen = ref(false)
const query = ref('')
const modelName = ref('')
const selected = ref([])
const catalog = ref([])
const showCatalog = ref(false)
const catalogQuery = ref('')
const pending = ref('')
const notice = ref('')
const error = ref('')
const groupSaveRequest = ref(null)
const groupSaved = ref(false)
const groupSaveError = ref('')
const locked = computed(() => Boolean(props.busy || pending.value))

const channel = computed(() => props.channels?.find(row => row.id === channelId.value))
const groups = computed(() => (props.connections || []).filter(row => row.channelId === channelId.value))
const group = computed(() => groups.value.find(row => row.id === groupId.value))
const hasChannel = computed(() => Boolean(channel.value || channelDraft.value))
const hasGroup = computed(() => Boolean(group.value || groupDraft.value))
const models = computed(() => group.value?.models || [])
const adapter = id => desktopAdapters[id]
const methodFor = id => builtInCallTemplates.find(entry => entry.id === id)
const methodName = row => (row.callScriptId && props.callScriptNames?.[row.callScriptId]) || methodFor(row.adapter)?.name || row.adapter
const searchable = (row, q) => `${row.label || ''} ${row.model || row.id}`.toLowerCase().includes(q.trim().toLowerCase())
const filtered = computed(() => models.value.filter(row => searchable(row, query.value)))
const catalogMatches = computed(() => catalog.value.filter(row => searchable(row, catalogQuery.value)))
const selectedVisible = computed(() => filtered.value.filter(row => selected.value.includes(row.id)))
const allSelected = computed(() => !!filtered.value.length && filtered.value.length === selectedVisible.value.length)
const channelDirty = computed(() => channelDraft.value || Boolean(channel.value && (
  channelForm.name !== channel.value.name || channelForm.baseUrl !== channel.value.baseUrl
)))
const groupDirty = computed(() => groupDraft.value
  ? Boolean(groupForm.name || groupForm.key.trim() || groupForm.protocol !== 'openai')
  : Boolean(group.value && (
    groupForm.name !== group.value.name || groupForm.protocol !== group.value.protocol || groupForm.key.trim()
  )))
const modelDirty = computed(() => Boolean(modelDraft.value && JSON.stringify(modelDraft.value) !== modelBefore.value))
const audioModel = computed(() => adapter(modelDraft.value?.adapter)?.kind === 'audio')
const verifyDisabled = computed(() => locked.value || modelDirty.value || groupDirty.value || channelDirty.value
  || (audioModel.value && (!audioText.value.trim() || !audioVoice.value.trim())))
const availableNames = computed(() => new Set(models.value.map(row => row.model)))

function readChannel(row) {
  Object.assign(channelForm, { name: row?.name || '', baseUrl: row?.baseUrl || '' })
}

function clearAudioPreview() {
  if (audioPreview.value) URL.revokeObjectURL(audioPreview.value)
  audioPreview.value = audioError.value = ''
}

onBeforeUnmount(clearAudioPreview)

function closeModel() {
  clearAudioPreview()
  callPickerOpen.value = false
  modelDraft.value = null
  modelBefore.value = ''
}

function resetModelList() {
  closeModel()
  query.value = ''
  modelName.value = ''
  selected.value = []
  showCatalog.value = false
  catalog.value = []
  catalogQuery.value = ''
}

function readGroup(row, keepModels = false) {
  Object.assign(groupForm, { name: row?.name || '', key: '', protocol: row?.protocol || 'openai' })
  showKey.value = false
  resetGroupSaveStatus()
  if (!keepModels) resetModelList()
}

function chooseGroup(id) {
  groupDraft.value = false
  groupId.value = id || ''
  readGroup(group.value)
}

function chooseChannel(id) {
  channelDraft.value = false
  channelId.value = id || ''
  readChannel(channel.value)
  chooseGroup(groups.value[0]?.id)
}

watch(() => [props.channels, props.connections], () => {
  if (!hasChannel.value) chooseChannel(props.channels?.[0]?.id)
  else if (!hasGroup.value && groups.value.length) chooseGroup(groups.value[0].id)
}, { immediate: true })

async function confirmDrafts(channelToo = true) {
  if (locked.value) return false
  const saved = await saveGroup()
  if (locked.value) return false
  if (!saved) return window.confirm('分组修改未保存。确认放弃这些修改？')
  const dirty = (channelToo && channelDirty.value) || modelDirty.value
  return !dirty || window.confirm('放弃当前未保存的设置？')
}

function confirmClose() {
  return confirmDrafts()
}

defineExpose({ confirmClose, saveGroup })

async function visitChannel(id) {
  if (id === channelId.value || !await confirmDrafts()) return
  error.value = notice.value = ''
  chooseChannel(id)
}

async function visitGroup(id) {
  if (id === groupId.value || !await confirmDrafts(false)) return
  error.value = notice.value = ''
  chooseGroup(id)
}

async function startChannel() {
  if (!await confirmDrafts()) return
  error.value = notice.value = ''
  chooseChannel('')
  channelId.value = crypto.randomUUID()
  channelDraft.value = true
  await nextTick()
  channelNameInput.value?.focus()
}

async function startGroup() {
  if (!channel.value || !await confirmDrafts(false)) return
  error.value = notice.value = ''
  chooseGroup('')
  groupId.value = crypto.randomUUID()
  groupDraft.value = true
  await nextTick()
  groupNameInput.value?.focus()
}

async function perform(action, operation) {
  if (groupSaveRequest.value) {
    const saved = await groupSaveRequest.value
    if (!saved && action !== 'channel') return
  }
  if (locked.value) return
  pending.value = action
  error.value = notice.value = ''
  try { await operation() }
  catch (reason) { error.value = reason.message }
  finally { pending.value = '' }
}

function saveChannel() {
  const baseUrl = channelForm.baseUrl.trim()
  const nextUrl = baseUrl.replace(/\/+$/, '')
  const changing = channel.value && channel.value.baseUrl !== nextUrl
  const clearsKeys = changing && groups.value.some(row => row.hasKey)
  if (clearsKeys && !window.confirm('更换服务地址会清除这个渠道的已存密钥。保存后请为各分组填写密钥。继续？')) return
  return perform('channel', async () => {
    const result = await studioRequest(`channels/${channelId.value}`, 'PUT', { name: channelForm.name, baseUrl })
    channelDraft.value = false
    readChannel(result.channel)
    if (changing) {
      groupForm.key = ''
      showKey.value = false
      catalog.value = []
      showCatalog.value = false
    }
    emit('refresh')
    notice.value = '渠道已保存。'
  })
}

async function persistGroup(rows, key = groupForm.key.trim() || undefined) {
  if (!channel.value) throw new Error('请先保存渠道。')
  if (channelDirty.value) throw new Error('请先保存渠道的修改。')
  if (!groupForm.name.trim()) throw new Error('请填写分组名称。')
  const result = await studioRequest(`connections/${groupId.value}`, 'PUT', {
    channelId: channelId.value, baseUrl: channel.value.baseUrl, name: groupForm.name, protocol: groupForm.protocol,
    ...(rows === undefined ? {} : { models: rows }), ...(key === undefined ? {} : { key }),
  })
  groupDraft.value = false
  readGroup(result.connection, true)
  if (rows === undefined) emit('group-saved', result.connection)
  else emit('refresh')
  return result.connection
}

function resetGroupSaveStatus() {
  groupSaved.value = false
  groupSaveError.value = ''
}

async function saveGroup() {
  if (groupSaveRequest.value) return groupSaveRequest.value
  if (!groupDirty.value) return true
  if (locked.value) return false
  resetGroupSaveStatus()
  const invalidateCatalog = group.value?.protocol !== groupForm.protocol || Boolean(groupForm.key.trim())
  // Share a single write with any navigation or model action triggered by the same blur.
  groupSaveRequest.value = persistGroup().then(async () => {
    if (invalidateCatalog) {
      showCatalog.value = false
      catalog.value = []
    }
    await nextTick()
    groupSaved.value = true
    return true
  }).catch(reason => {
    groupSaveError.value = reason.message || '分组保存失败，请重试。'
    return false
  }).finally(() => { groupSaveRequest.value = null })
  return groupSaveRequest.value
}

function onGroupFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) void saveGroup()
}

function onGroupEnter(event) {
  if (event.isComposing || event.target.tagName !== 'INPUT') return
  event.preventDefault()
  event.target.blur()
}

async function changeGroupProtocol(protocol) {
  const id = groupId.value
  if (groupSaveRequest.value) await groupSaveRequest.value
  if (id !== groupId.value || locked.value) return
  groupForm.protocol = protocol
  await saveGroup()
}

function clearKey() {
  if (!window.confirm(`清除「${group.value.name}」已保存的 API Key？`)) return
  return perform('group', async () => {
    await persistGroup(models.value, '')
    showCatalog.value = false
    catalog.value = []
    notice.value = '已清除 API Key。'
  })
}

function removeChannel(row) {
  if (!window.confirm(`删除渠道「${row.name}」及其所有 Key 分组和模型？`)) return
  return perform('remove', async () => {
    await studioRequest(`channels/${row.id}`, 'DELETE')
    if (channelId.value === row.id) chooseChannel(props.channels.find(item => item.id !== row.id)?.id)
    emit('refresh')
    notice.value = '渠道已删除。'
  })
}

const deleteDialog=ref(null)
const deletingGroup=ref(null)
const addGroupButton=ref(null)
async function removeGroup(row) {
  if (groupSaveRequest.value) await groupSaveRequest.value
  if (locked.value || deletingGroup.value || !groups.value.some(g=>g.id===row.id)) return
  deletingGroup.value=row
  await nextTick()
  deleteDialog.value?.showModal()
}
async function finishGroupRemoval(confirmed) {
  const row=deletingGroup.value
  if (!row || locked.value) return
  deleteDialog.value?.close()
  deletingGroup.value=null
  if (confirmed && groups.value.some(g=>g.id===row.id)) {
    await perform('remove',async()=>{
      const result=await studioRequest('connections/'+row.id,'DELETE')
      if (groupId.value===row.id) {
        const i=groups.value.findIndex(g=>g.id===row.id)
        chooseGroup((groups.value[i+1] || groups.value[i-1])?.id)
      }
      emit('group-removed',{id:row.id,routes:result.routes})
      notice.value='Key 分组已删除。'
    })
  }
  await nextTick()
  const input=groupNameInput.value || addGroupButton.value
  if (input?.isConnected && !input.disabled) input.focus({preventScroll:true})
}

function pullModels() {
  return perform('pull', async () => {
    if (channelDirty.value) throw new Error('请先保存渠道的修改。')
    if (groupDraft.value || groupDirty.value) await persistGroup()
    const result = await studioRequest(`connections/${groupId.value}/discover`, 'POST', {})
    catalog.value = result.models || []
    catalogQuery.value = ''
    showCatalog.value = true
    notice.value = catalog.value.length ? `发现 ${catalog.value.length} 个模型，选择要加入分组的模型。` : '服务未返回模型列表，可以手动添加。'
  })
}

function adapterFor(kind, protocol) {
  const entries = Object.entries(desktopAdapters).filter(([, spec]) => spec.kind === kind)
  return (entries.find(([, spec]) => spec.protocol === protocol) || entries[0])?.[0]
}

function suggestAdapter(name, label) {
  if (isNanoImageModel(name) || isNanoImageModel(label)) return 'gemini-image'
  const found = MODEL_CATALOG.find(row => row.id === name)
  const declared=catalog.value.find(item=>item.id===name)?.archive?.type
  const kind = found?.categories.find(item => item === 'image' || item === 'video') || (['image','video'].includes(declared)?declared:null) || (
    /(?:^|[-_/])(sora|veo|seedance|kling|video|wan)(?:[-_/\d]|$)/i.test(name) ? 'video'
      : gptImageProfileForName(name) || /(?:image|dall-e|imagen|seedream|seededit|banana|flux)/i.test(name) ? 'image' : 'text'
  )
  return adapterFor(kind, groupForm.protocol)
}

function addModel(name, label) {
  name = String(name || '').trim()
  if (!name || locked.value) return
  return perform('model', async () => {
    if (availableNames.value.has(name)) throw new Error('当前分组已包含这个模型。')
    if (models.value.length >= MAX_GROUP_MODELS) throw new Error(`每个分组最多配置 ${MAX_GROUP_MODELS} 个模型。`)
    const template = suggestAdapter(name, label)
    const entry = { id: crypto.randomUUID(), model: name, label: label || name, adapter: template, capabilities: [...adapter(template).capabilities], tools: false }
    await persistGroup([...models.value, entry])
    modelName.value = ''
    query.value = ''
    notice.value = '模型已添加。'
  })
}

function openModel(row, kind) {
  if (locked.value || (modelDirty.value && !window.confirm('放弃当前模型未保存的修改？'))) return
  clearAudioPreview()
  const copy = { ...row, capabilities: [...row.capabilities] }
  modelDraft.value = copy
  modelBefore.value = JSON.stringify(copy)
  if (kind && adapter(copy.adapter)?.kind !== kind) {
    applyCallMethod(methodFor(adapterFor(kind, adapter(copy.adapter)?.protocol || groupForm.protocol)))
  }
}

function selectAllModelFeatures() {
  const row = modelDraft.value
  row.capabilities = [...adapter(row.adapter).capabilities]
}

function applyCallMethod(entry) {
  const row = modelDraft.value
  if (!row || !entry) return
  callPickerOpen.value = false
  if ((row.callScriptId || row.adapter) === entry.id) return
  clearAudioPreview()
  row.adapter = entry.baseAdapter
  if (entry.source === 'custom') row.callScriptId = entry.id
  else delete row.callScriptId
  selectAllModelFeatures()
  if (!row.capabilities.includes('agent')) row.tools = false
}

function saveModel() {
  return perform('model', async () => {
    const draft = modelDraft.value
    if (!draft.model.trim() || !draft.capabilities.length) throw new Error('请填写模型名称并选择至少一项功能。')
    if (models.value.some(row => row.id !== draft.id && row.model === draft.model)) throw new Error('当前分组已包含这个模型。')
    await persistGroup(models.value.map(row => row.id === draft.id ? draft : row))
    closeModel()
    notice.value = '模型已保存。'
  })
}

function verifyModel(row) {
  if (verifyDisabled.value) return
  return perform('verify', async () => {
    if (audioModel.value) {
      clearAudioPreview()
      try {
        const clip = await studioRequest(`connections/${groupId.value}/audio-preview`, 'POST', {
          modelId: row.id, text: audioText.value, voice: audioVoice.value,
        }, { responseType: 'blob' })
        audioPreview.value = URL.createObjectURL(clip)
      } catch (cause) {
        audioError.value = cause.message
      }
      return
    }
    const result = await studioRequest(`connections/${groupId.value}/probe`, 'POST', { modelId: row.id })
    notice.value = `已从服务端确认模型 ${result.model}。`
  })
}

function onAudioPlaybackError() {
  clearAudioPreview()
  audioError.value = '工作台无法播放这段音频。请检查上游返回的格式。'
}

function toggleAll() {
  selected.value = allSelected.value ? [] : filtered.value.map(row => row.id)
}

function removeModels(rows) {
  if (!rows.length || !window.confirm(rows.length === 1 ? `从当前分组移除「${rows[0].model}」？` : `从当前分组移除所选 ${rows.length} 个模型？`)) return
  return perform('remove', async () => {
    const ids = new Set(rows.map(row => row.id))
    await persistGroup(models.value.filter(row => !ids.has(row.id)))
    selected.value = selected.value.filter(id => !ids.has(id))
    if (ids.has(modelDraft.value?.id)) closeModel()
    notice.value = `已移除 ${ids.size} 个模型。`
  })
}
</script>

<template>
  <div class="channels-layout" :aria-busy="Boolean(pending)">
    <dialog ref="deleteDialog" class="group-delete" aria-labelledby="group-delete-title" @cancel.prevent="finishGroupRemoval(false)" @keydown.stop>
      <strong id="group-delete-title">删除 Key 分组「{{ deletingGroup?.name }}」？</strong>
      <p>该分组的密钥和模型将一起移除，其他分组不受影响。</p>
      <div><button autofocus type="button" class="action" @click="finishGroupRemoval(false)">取消</button>
        <button type="button" class="action danger" @click="finishGroupRemoval(true)">确认删除</button></div>
    </dialog>
    <aside class="channel-rail" aria-label="渠道列表">
      <div class="rail-heading"><strong>渠道</strong><button class="icon-btn" type="button" aria-label="新增渠道" title="新增渠道" :disabled="locked" @click="startChannel"><DesktopSettingsIcon name="plus" /></button></div>
      <ul class="rail-list">
        <li v-for="row in channels" :key="row.id" :class="{ current: row.id === channelId }">
          <button class="rail-choice" type="button" :title="row.name" :aria-current="row.id === channelId ? 'true' : undefined" :disabled="locked" @click="visitChannel(row.id)">{{ row.name }}</button>
          <button class="icon-btn danger" type="button" :aria-label="`删除渠道 ${row.name}`" title="删除渠道" :disabled="locked" @click="removeChannel(row)"><DesktopSettingsIcon name="bin" /></button>
        </li>
        <li v-if="channelDraft" class="current"><span class="rail-choice">{{ channelForm.name || '新渠道' }}</span></li>
      </ul>
    </aside>
    <div v-if="!hasChannel" class="channels-empty">
      <DesktopSettingsIcon name="channel" />
      <strong>{{ busy ? '正在读取渠道…' : '还没有渠道' }}</strong>
      <p v-if="!busy">先添加服务地址，再为每个 Key 分组选择模型。</p>
      <button v-if="!busy" type="button" class="action filled" @click="startChannel"><DesktopSettingsIcon name="plus" />新增渠道</button>
      <p v-if="error" class="local-error" role="alert">{{ error }}</p>
    </div>
    <section v-else class="channel-detail" aria-label="渠道设置">
      <form class="channel-head" @submit.prevent="saveChannel">
        <label>渠道名称<input ref="channelNameInput" v-model.trim="channelForm.name" required maxlength="100" :disabled="locked" placeholder="如 Vel" /></label>
        <label>服务地址<input v-model.trim="channelForm.baseUrl" type="url" required maxlength="2048" :disabled="locked" placeholder="https://api.example.com" /></label>
        <button v-if="channelDirty" class="action filled" type="submit" :disabled="locked">{{ pending === 'channel' ? '保存中…' : '保存渠道' }}</button>
      </form>
      <div class="group-layout">
        <aside class="channel-rail" aria-label="Key 分组列表">
          <div class="rail-heading"><strong>Key 分组</strong><button ref="addGroupButton" class="icon-btn" type="button" aria-label="新增 Key 分组" title="新增 Key 分组" :disabled="locked || !channel" @click="startGroup"><DesktopSettingsIcon name="plus" /></button></div>
          <ul class="rail-list">
            <li v-for="row in groups" :key="row.id" :class="{ current: row.id === groupId }">
              <button class="rail-choice" type="button" :title="row.name" :aria-current="row.id === groupId ? 'true' : undefined" :disabled="locked" @click="visitGroup(row.id)">{{ row.name }}</button>
              <button class="icon-btn danger" type="button" :aria-label="`删除分组 ${row.name}`" title="删除分组" :disabled="locked" @click="removeGroup(row)"><DesktopSettingsIcon name="bin" /></button>
            </li>
            <li v-if="groupDraft" class="current"><span class="rail-choice">{{ groupForm.name || '新分组' }}</span></li>
          </ul>
        </aside>
        <div v-if="!hasGroup" class="channels-empty">
          <strong>{{ channel ? '还没有 Key 分组' : '先保存渠道' }}</strong>
          <p v-if="channel">同一个地址可以使用多组密钥，每组只显示自己的模型。</p>
          <button v-if="channel" type="button" class="action filled" :disabled="locked" @click="startGroup"><DesktopSettingsIcon name="plus" />新增 Key 分组</button>
          <p v-if="error" class="local-error" role="alert">{{ error }}</p>
          <p v-else-if="notice" class="local-notice" role="status">{{ notice }}</p>
        </div>
        <section v-else class="group-detail" aria-label="组内模型设置">
          <form class="group-fields" @submit.prevent="saveGroup" @focusout="onGroupFocusOut" @keydown.enter="onGroupEnter" @input="resetGroupSaveStatus">
            <div class="group-name-field">
              <div class="group-name-label">
                <label for="channel-group-name">分组名称</label>
                <span v-if="groupSaveRequest || groupSaved" class="group-save-status" role="status">{{ groupSaveRequest ? '保存中…' : '已自动保存' }}</span>
              </div>
              <input id="channel-group-name" ref="groupNameInput" v-model.trim="groupForm.name" required maxlength="100" :disabled="locked" :readonly="Boolean(groupSaveRequest)" :aria-describedby="groupSaveError ? 'group-save-error' : undefined" placeholder="如 生图" />
            </div>
            <div class="key-field">
              <div class="key-label"><label for="channel-group-key">API Key</label><button v-if="group?.hasKey" class="key-clear" type="button" :disabled="locked" @click="clearKey">清除密钥</button></div>
              <div class="key-input">
                <input id="channel-group-key" v-model="groupForm.key" :type="showKey ? 'text' : 'password'" autocomplete="off" spellcheck="false" maxlength="4096" :disabled="locked" :readonly="Boolean(groupSaveRequest)" :aria-describedby="groupSaveError ? 'group-save-error' : undefined" :placeholder="group?.hasKey ? '已保存，输入新密钥可替换' : '填写此分组的密钥'" />
                <button class="icon-btn key-toggle" type="button" :aria-label="showKey ? '隐藏输入的密钥' : '显示输入的密钥'" :aria-pressed="showKey" :title="showKey ? '隐藏输入的密钥' : '显示输入的密钥'" @click="showKey = !showKey"><DesktopSettingsIcon :name="showKey ? 'eye' : 'hidden'" /></button>
              </div>
            </div>
          </form>
          <p v-if="groupSaveError" id="group-save-error" class="local-error" role="alert">{{ groupSaveError }}</p>
          <p v-else-if="error" class="local-error" role="alert">{{ error }}</p>
          <p v-else-if="notice" class="local-notice" role="status">{{ notice }}</p>
          <div class="model-toolbar">
            <div class="model-list-head"><strong>分组模型</strong><span class="model-count">{{ models.length }}</span></div>
            <label class="select-all"><input type="checkbox" :checked="allSelected" :indeterminate="!allSelected && selectedVisible.length > 0" :disabled="locked || !filtered.length" @change="toggleAll" />全选当前列表</label>
            <label class="model-search"><DesktopSettingsIcon name="search" /><input v-model="query" type="search" aria-label="搜索模型" placeholder="搜索模型" @input="selected = []" /></label>
            <button class="action danger" type="button" :disabled="locked || !selectedVisible.length" @click="removeModels(selectedVisible)"><DesktopSettingsIcon name="bin" />批量移除<span v-if="selectedVisible.length">{{ selectedVisible.length }}</span></button>
          </div>
          <div class="model-toolbar add-toolbar">
            <form class="model-add" @submit.prevent="addModel(modelName)">
              <input v-model.trim="modelName" required maxlength="200" :disabled="locked" aria-label="输入模型名称" placeholder="输入模型名称" />
              <button class="action" type="submit" :disabled="locked || !modelName"><DesktopSettingsIcon name="plus" />增加模型</button>
            </form>
            <div class="model-discover"><span>列表格式</span><CustomSelect :model-value="groupForm.protocol" :options="desktopListFormats" aria-label="列表格式" compact :menu-width="236" teleport-target=".studio-settings" :disabled="locked" @change="changeGroupProtocol" />
              <button class="action" type="button" :disabled="locked" @click="pullModels"><DesktopSettingsIcon name="refresh" />{{ pending === 'pull' ? '拉取中…' : '拉取模型列表' }}</button>
            </div>
          </div>
          <section v-if="showCatalog" class="found-models" aria-label="拉取结果">
            <div class="found-head"><strong>拉取结果 · {{ catalog.length }}</strong><input v-model="catalogQuery" aria-label="筛选拉取结果" type="search" placeholder="筛选拉取结果" /><button class="icon-btn" aria-label="关闭拉取结果" type="button" @click="showCatalog = false"><DesktopSettingsIcon name="close" /></button></div>
            <p v-if="!catalogMatches.length">{{ catalog.length ? '没有匹配的模型。' : '可以在上方输入模型名称。' }}</p>
            <ul v-else>
              <li v-for="row in catalogMatches.slice(0, 60)" :key="row.id"><span :title="row.id">{{ row.id }} <small v-if="row.archive">· {{row.archive.maker}} / {{row.archive.type}}</small></span><button class="action" type="button" :disabled="locked || availableNames.has(row.id)" @click="addModel(row.id, row.label)">{{ availableNames.has(row.id) ? '已添加' : '添加' }}</button></li>
            </ul>
            <p v-if="catalogMatches.length > 60">继续搜索可缩小结果范围。</p>
          </section>
          <ul v-if="filtered.length" class="group-model-list" aria-label="组内模型">
            <li v-for="row in filtered" :key="row.id">
              <div class="group-model-row" :class="{ active: modelDraft?.id === row.id }">
                <input v-model="selected" type="checkbox" class="model-check" :value="row.id" :aria-label="`选择模型 ${row.model}`" :disabled="locked" />
                <button type="button" class="model-title" :title="row.model" :aria-expanded="modelDraft?.id === row.id" :aria-label="`配置模型 ${row.model}`" @click="modelDraft?.id === row.id && !modelDirty ? closeModel() : openModel(row)"><DesktopSettingsIcon name="model" /><strong>{{ row.model }}</strong></button>
                <button type="button" class="model-adapter" :title="`接口类型 · ${methodName(row)}`" :aria-expanded="modelDraft?.id === row.id" @click="openModel(row)"><span>{{ methodName(row) }}</span><i aria-hidden="true"></i></button>
                <div class="model-kinds" aria-label="模型类别">
                  <button v-for="(label, kind) in kinds" :key="kind" type="button" :aria-label="`${row.model} · ${label}`" :aria-pressed="adapter(row.adapter)?.kind === kind" :title="`设为${label}模型`" :disabled="locked" @click="openModel(row, kind)">{{ label }}</button>
                </div>
                <button class="action danger remove-model" type="button" :aria-label="`移除模型 ${row.model}`" :disabled="locked" @click="removeModels([row])"><DesktopSettingsIcon name="bin" />移除</button>
              </div>
              <form v-if="modelDraft?.id === row.id" class="model-config" @submit.prevent="saveModel">
                <ModelArchiveProfile :model="modelDraft.model" />
                <label>上游模型名<input v-model.trim="modelDraft.model" maxlength="200" required :disabled="locked" /></label>
                <label>显示名称<input v-model.trim="modelDraft.label" maxlength="120" :disabled="locked" /></label>
                <div class="model-method-field">
                  <label :for="`call-method-${row.id}`">接口类型</label>
                  <button :id="`call-method-${row.id}`" type="button" class="call-method-trigger" aria-label="接口类型" aria-haspopup="dialog" :aria-expanded="callPickerOpen" :disabled="locked" @click="callPickerOpen = true">
                    <strong :title="methodName(modelDraft)">{{ methodName(modelDraft) }}</strong><DesktopSettingsIcon name="chevron" />
                  </button>
                </div>
                <fieldset class="model-caps"><legend>可用功能</legend>
                  <label v-for="feature in adapter(modelDraft.adapter).capabilities" :key="feature"><input v-model="modelDraft.capabilities" type="checkbox" :disabled="locked" :value="feature" />{{ desktopModelFeatureLabels[feature] }}</label>
                  <button v-if="modelDraft.capabilities.length < adapter(modelDraft.adapter).capabilities.length" class="select-model-features" type="button" :disabled="locked" @click="selectAllModelFeatures">全选</button>
                  <label v-if="modelDraft.capabilities.includes('agent')"><input v-model="modelDraft.tools" type="checkbox" :disabled="locked" />Agent 工具调用</label>
                </fieldset>
                <div v-if="audioModel && !modelDirty" class="audio-preview-fields">
                  <label>试听文本<textarea v-model="audioText" maxlength="4096" rows="2" :disabled="locked" /></label>
                  <label>音色<input v-model.trim="audioVoice" maxlength="100" :disabled="locked" @keydown.enter.prevent /></label>
                  <p v-if="audioError" class="audio-preview-error" role="alert">{{ audioError }}</p>
                  <audio v-if="audioPreview" :src="audioPreview" controls preload="metadata" aria-label="试听音频" @error="onAudioPlaybackError" />
                </div>
                <div class="model-config-actions">
                  <button class="action verify-model" type="button" :disabled="verifyDisabled" @click="verifyModel(row)">{{ pending === 'verify' ? '验证中…' : audioModel ? '验证并试听' : '验证模型' }}</button>
                  <button class="action" type="button" :disabled="locked" @click="closeModel">取消</button>
                  <button class="action filled" type="submit" :disabled="locked">保存模型</button>
                </div>
              </form>
            </li>
          </ul>
          <p v-else class="empty-models">{{ query ? '当前分组没有匹配的模型。' : '还没有模型。输入模型名称，或从服务端拉取列表。' }}</p>
        </section>
      </div>
    </section>
    <DesktopCallPicker v-if="modelDraft && callPickerOpen"
      :kind="adapter(modelDraft.adapter)?.kind" :active-id="modelDraft.callScriptId || modelDraft.adapter"
      :model-name="modelDraft.model" :theme="theme" @select="applyCallMethod"
      @close="callPickerOpen = false" @changed="emit('scripts-changed', $event.scripts)" />
  </div>
</template>

<style scoped>
.group-delete { margin:auto; width:min(380px,85vw); color:var(--ink); background:var(--rail); border:1px solid var(--line); border-radius:18px; padding:22px; overflow-wrap:anywhere; }
.group-delete::backdrop { background:rgba(0,0,0,.46) }
.group-delete p { margin:10px 0 20px; color:var(--muted) }
.group-delete div { display:flex; justify-content:flex-end; gap:10px }
.group-delete .action { min-height:40px; padding:0 16px; background:var(--field-hover) }
.channels-layout,.group-layout { display:grid; grid-template-columns:clamp(132px,15.38%,176px) minmax(0,1fr); min-width:0; min-height:0; height:100%; }
.group-layout { grid-template-columns:clamp(122px,16.53%,160px) minmax(0,1fr); flex:1; }
.channel-rail { display:flex; flex-direction:column; gap:8px; min-width:0; min-height:0; padding:12px 8px; border-inline-end:1px solid var(--line-soft); background:var(--rail); }
.rail-heading,.rail-list li { display:flex; align-items:center; justify-content:space-between; gap:4px; }
.rail-heading { padding:0 5px 0 8px; min-height:36px; }
.rail-heading strong,.model-list-head strong,.found-head strong { font-size:14px; }
.rail-list,.group-model-list,.found-models ul { display:grid; align-content:start; list-style:none; min-width:0; margin:0; padding:0; gap:6px; }
.rail-list { overflow:auto; }
.rail-list li { padding-inline-end:5px; min-width:0; border-radius:9px; }
.rail-list li:hover,.rail-list li.current { background:var(--field-hover); }
.channels-layout button { font:inherit; color:inherit; cursor:pointer; }
.channels-layout :focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.channels-layout button:disabled,.channels-layout input:disabled { opacity:.44; cursor:default; }
.channels-layout .rail-choice { display:block; text-align:left; padding:0 8px; min-width:0; min-height:40px; flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; border:0; background:transparent; }
.rail-list span.rail-choice { line-height:40px; }
.icon-btn,.action { display:inline-flex; align-items:center; justify-content:center; gap:6px; padding:0 9px; min-height:32px; border:1px solid transparent; border-radius:8px; background:transparent; white-space:nowrap; }
.icon-btn { width:32px; padding:0; flex:none; }
.icon-btn svg,.action svg,.model-search svg { width:15px; height:15px; flex:none; }
.channels-layout .danger { color:var(--danger); }
.channels-layout :is(.icon-btn,.action):hover:not(:disabled) { background:var(--field-hover); }
.channels-layout .action.filled { background:var(--active); color:var(--active-ink); }
.channels-layout .action.filled:hover:not(:disabled) { background:color-mix(in srgb,var(--active) 88%,var(--ink)); }
.channel-detail { display:flex; flex-direction:column; min-width:0; min-height:0; }
.channel-head,.group-fields { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr); align-items:end; gap:12px; }
.channel-head { padding:14px 16px 16px; border-bottom:1px solid var(--line-soft); }
.channel-head:has(.filled) { grid-template-columns:minmax(0,1fr) minmax(0,2fr) auto; }
.channels-layout label,.key-field,.group-name-field { display:grid; gap:6px; min-width:0; font-size:12px; font-weight:500; }
.channels-layout input:not([type=checkbox]) { min-width:0; width:100%; height:32px; box-sizing:border-box; border:1px solid var(--line); background:var(--field); border-radius:999px; padding:0 11px; color:var(--ink); font:inherit; font-size:13px; }
.channels-layout input::placeholder { color:var(--placeholder); }
.channels-layout input:focus { border-color:var(--accent); }
.group-detail { padding:18px 16px; min-height:0; min-width:0; overflow:auto; }
.group-fields { margin-bottom:22px; }
.group-name-label,.key-label { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.group-save-status { color:var(--muted); font-size:11px; white-space:nowrap; }
.key-label .key-clear { padding:0 3px; font-size:11px; color:var(--muted); }
.key-label .key-clear:hover:not(:disabled) { color:var(--danger); }
.key-input { position:relative; }
.key-input input { padding-inline-end:35px !important; }
.channels-layout .key-toggle { position:absolute; right:4px; top:0; color:var(--muted); }
.model-toolbar,.model-list-head,.model-add,.model-discover { display:flex; align-items:center; min-width:0; gap:8px; }
.model-toolbar { gap:12px; flex-wrap:wrap; margin:0 0 14px; }
.model-list-head { flex:none; gap:7px; }
.model-count,.empty-models,.channels-empty p,.found-models p { color:var(--muted); font-size:12px; }
.channels-layout .select-all { display:flex; align-items:center; gap:6px; white-space:nowrap; cursor:pointer; }
.channels-layout input[type=checkbox] { width:16px; height:16px; margin:0; flex:none; accent-color:var(--accent); cursor:pointer; }
.model-search { position:relative; flex:0 1 224px; margin-inline-start:auto; }
.model-search > svg { position:absolute; inset-inline-start:11px; top:9px; color:var(--muted); pointer-events:none; }
.model-search input { padding-inline-start:31px !important; }
.add-toolbar { justify-content:space-between; }
.model-add { flex:1 1 280px; }
.model-add input { flex:1; }
.model-discover { flex:0 1 auto; gap:8px; white-space:nowrap; }
.model-discover > span { font-size:12px; color:var(--muted); }
.model-discover :deep(.cselect) { min-width:132px; max-width:171px; }
.channels-layout :deep(.cselect-trigger) { min-height:32px; border-radius:999px; border-color:var(--line); box-shadow:none; background:var(--field-hover); color:var(--ink); }
.channels-layout :deep(.cselect-trigger strong) { color:var(--ink); }
.channels-layout :deep(.cselect-trigger small) { display:none; }
.group-model-row { display:grid; grid-template-columns:auto minmax(0,1fr) minmax(0,1.04fr) auto auto; gap:10px; align-items:center; min-height:44px; padding:3px 10px 3px 12px; border:1px solid var(--line); border-radius:18px; background:var(--field); }
.group-model-row.active { border-color:var(--accent); }
.model-title,.model-adapter { display:flex; align-items:center; text-align:left; gap:8px; min-width:0; min-height:32px; padding:0; border:0; background:transparent; }
.model-title :is(strong,span),.model-adapter span { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.model-title svg { flex:none; }
.channels-layout .model-adapter { font-size:12px; justify-content:space-between; color:var(--muted); }
.model-adapter i { border-top:1px solid currentColor; border-right:1px solid currentColor; width:5px; height:5px; transform:rotate(45deg); flex:none; margin:0 4px 0 0; }
.model-kinds { display:flex; gap:2px; background:var(--pill); border-radius:999px; padding:2px; }
.channels-layout .model-kinds button { background:transparent; border:0; min-height:24px; border-radius:999px; padding:0 6px; font-size:12px; color:var(--muted); }
.channels-layout .model-kinds button:hover:not(:disabled),.channels-layout .model-kinds button[aria-pressed=true] { background:var(--active); color:var(--active-ink); }
.channels-layout .remove-model { padding:0 5px; }
.model-config,.found-models { margin:8px 0; padding:12px; background:var(--field); border:1px solid var(--line); border-radius:12px; }
.model-config { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr)); gap:12px; }
.model-method-field { display:grid; align-content:start; gap:6px; min-width:0; }
.channels-layout .call-method-trigger { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; min-height:32px; padding:0 10px; border:1px solid var(--line); border-radius:999px; background:var(--field-hover); text-align:start; }
.call-method-trigger strong { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
.call-method-trigger svg { width:14px; height:14px; flex:none; color:var(--muted); }
.model-caps { grid-column:1/-1; display:flex; align-items:center; flex-wrap:wrap; gap:10px; padding:8px 0 0; margin:0; border:0; }
.model-caps label { display:flex; align-items:center; }
.channels-layout .select-model-features { margin-inline-start:2px; padding:2px 6px; border:0; border-radius:4px; background:transparent; color:var(--muted); font-size:12px; }
.channels-layout .select-model-features:hover:not(:disabled) { color:var(--ink); background:var(--field-hover); }
.audio-preview-fields { grid-column:1/-1; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,144px); gap:10px; align-items:start; }
.audio-preview-fields textarea { width:100%; min-width:0; min-height:54px; resize:vertical; box-sizing:border-box; border:1px solid var(--line); border-radius:10px; padding:7px 11px; background:var(--field); color:var(--ink); font:inherit; }
.audio-preview-fields textarea:focus { border-color:var(--accent); }
.audio-preview-fields audio { grid-column:1/-1; width:min(100%,420px); height:44px; }
.audio-preview-error { grid-column:1/-1; margin:0; color:var(--danger); font-size:12px; overflow-wrap:anywhere; }
.model-config-actions { grid-column:1/-1; display:flex; flex-wrap:wrap; justify-content:flex-end; gap:6px; }
.verify-model { margin-inline-end:auto; }
.found-head,.found-models li { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.found-models ul { max-height:178px; overflow:auto; margin-top:8px; }
.found-models li span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.found-head input { max-width:220px; margin-inline-start:auto; }
.local-notice,.local-error { margin:-8px 0 12px; overflow-wrap:anywhere; font-size:12px; }
.local-notice { color:var(--muted); }
.local-error { color:var(--danger); }
.channels-empty { display:flex; min-width:0; flex-direction:column; justify-content:center; align-items:center; gap:10px; text-align:center; padding:20px; }
.channels-empty p { margin:0; }
@media(max-width:1180px) {
  .model-toolbar { gap:8px; }
  .model-search { flex:1 1 110px; }
  .model-add,.model-discover { flex:1 1 100%; }
  .model-discover > .action { margin-inline-start:auto; }
  .model-title svg { display:none; }
}
@media(max-width:870px) {
  .channels-layout,.group-layout { grid-template-columns:minmax(0,1fr); grid-auto-rows:auto; height:auto; }
  .channel-rail { border-inline-end:0; border-bottom:1px solid var(--line-soft); padding:6px 10px; }
  .rail-list { display:flex; flex-wrap:wrap; }
  .rail-list li { max-width:100%; }
  .channel-head:has(.filled),.channel-head,.group-fields { grid-template-columns:minmax(0,1fr); gap:8px; }
  .channels-empty { min-height:100px; }
  .group-detail { overflow:visible; }
  .model-kinds { grid-column:2/4; width:max-content; }
  .group-model-row { grid-template-columns:auto minmax(0,1fr) minmax(0,1fr) auto; }
  .remove-model { grid-row:1; grid-column:4; }
}
@media(max-width:460px) {
  .model-discover { flex-wrap:wrap; }
  .group-model-row { gap:4px; }
}
</style>
