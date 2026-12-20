<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive } from 'vue'
import DesktopStorageSettings from './DesktopStorageSettings.vue'
import Icon from './DesktopSettingsIcon.vue'
import { assetUrl, galleryAsset, mediaBytes } from '../utils/galleryBudget.js'
import { galleryContextItems, isGallerySelectAll, marqueeContains, mergeGallerySelection, tileSelectionAction, toggleGalleryItem } from '../utils/gallerySelection.js'
import { assetExportCandidate, assetExportName, summarizeAssetExport } from '../../shared/asset-export.js'
import { assetNumberLabel, assetRenameName, splitAssetName } from '../../shared/asset-library.js'

const props = defineProps({
  suspended:Boolean,
  usedIds:{ type:Array, default: () => [] },
  useLimit:Number,
  useAssets:{ type:Function, required:true },
  removeAssets:{ type:Function, required:true },
})
const page = ref(null), gallery = ref(null), confirm = ref(null), selectButton = ref(null)
const menuEl = ref(null), renameDialog = ref(null), renameInput = ref(null), deleteButton = ref(null)
const exportDialog = ref(null)
const selecting = ref(false), collecting = ref(''), removing = ref(false), exporting = ref(false), error = ref(''), exportNotice = ref('')
const selected = shallowReactive(new Map()), exportReport = ref(null)
const menu = ref(null), rename = ref(null)
const deleteItems = ref([]), deleteError = ref('')
let anchor = null, controller, infoToken = 0, deleteTrigger, exportTrigger, mounted = false
const pending = computed(() => !!collecting.value || removing.value || exporting.value)
const deleteTarget = computed(() => deleteItems.value.length === 1 ? deleteItems.value[0] : null)
const chatHint = computed(() => {
  if (!selected.size) return ''
  const additions = [...selected.values()].filter(item => !props.usedIds.includes(item.id))
  if (!additions.length) return '所选素材已在对话中。'
  if (additions.length > props.useLimit) return `对话还可添加 ${props.useLimit} 项。`
  if (additions.some(item => item.kind === 'video' && !(item.duration > 0))) return '请取消选择时长未知的视频，再添加到对话。'
  return ''
})
const confirmTitle = computed(() => deleteTarget.value
  ? `删除素材 ${assetNumberLabel(deleteTarget.value.number)} · ${deleteTarget.value.name}？`
  : `删除所选的 ${deleteItems.value.length} 项素材？`)
const deleteDescription = computed(() => deleteTarget.value
  ? `将从本地图库删除「${deleteTarget.value.name}」且无法恢复。引用这些素材的画布和对话可能无法再打开原文件。`
  : '将从本地图库一并删除，且无法恢复。引用这些素材的画布和对话可能无法再打开原文件。')
const menuStyle = computed(() => menu.value ? { left: menu.value.left + 'px', top: menu.value.top + 'px' } : {})

function clear() {
  controller?.abort()
  controller = null
  collecting.value = ''
  gallery.value?.cancelMarquee()
  anchor = null
  selected.clear()
  error.value = ''
}
function toggleMode() {
  if (removing.value || exporting.value) return
  closeContextMenu()
  clear()
  selecting.value = !selecting.value
}
function replaceSelection(items) {
  selected.clear()
  for (const [id, item] of items) selected.set(id, item)
}
function clickAsset({ event, item, index }) {
  if (pending.value || !gallery.value) return
  const action = tileSelectionAction(event, selecting.value, anchor, index)
  if (action.type === 'preview') {
    anchor = action.anchor
    void gallery.value.navigate(index)
  } else if (gallery.value.ready) {
    anchor = action.anchor
    if (action.type === 'toggle') {
      selecting.value = true
      error.value = ''
      toggleGalleryItem(selected, item)
    } else {
      void collectSelection(signal => gallery.value.selectRange(action.start, action.end, signal), '正在选择范围…', action.append)
    }
  }
}
async function collectSelection(load, label, append = false, marquee = false) {
  if (pending.value || !gallery.value?.ready) {
    if (marquee) gallery.value?.cancelMarquee()
    return
  }
  const request = new AbortController()
  controller = request
  selecting.value = true
  collecting.value = label
  error.value = ''
  try {
    const matches = await load(request.signal)
    if (!request.signal.aborted) replaceSelection(mergeGallerySelection(selected, matches, append))
  } catch (cause) {
    if (!request.signal.aborted) error.value = cause.message || '选择失败，请重试。'
  } finally {
    if (controller === request) {
      controller = null
      collecting.value = ''
      if (marquee) gallery.value?.cancelMarquee()
    }
  }
}
function selectMatches() {
  if (!gallery.value?.ready || pending.value) return
  gallery.value.cancelMarquee()
  void collectSelection(gallery.value.selectAll, '正在全选…')
}
function selectMarquee({ span, columns, append }) {
  anchor = null
  void collectSelection(signal => span ? gallery.value.selectRange(
    span.firstRow * columns + span.firstCol, span.lastRow * columns + span.lastCol, signal,
    index => marqueeContains(span, index, columns),
  ) : new Map(), '正在完成框选…', append, true)
}
function use(target) {
  if (pending.value || !selected.size) return
  error.value = props.useAssets(target, [...selected.values()].map(galleryAsset)) || ''
}

// ── 右键菜单：显示目标素材的文件大小 / 原图分辨率，并提供重命名、删除 ──
function sizeTextFor(item) {
  const size = Number(item?.size)
  return Number.isFinite(size) && size > 0 ? mediaBytes(size) : '未知（缺少文件大小信息）'
}
function resolutionText(width, height) {
  const w = Number(width), h = Number(height)
  return w > 0 && h > 0 ? `${w} × ${h} 像素` : ''
}
function probeVideoResolution(id, token) {
  return new Promise(resolve => {
    const video = document.createElement('video')
    let settled = false, timer
    const finish = value => {
      if (settled) return
      settled = true; clearTimeout(timer)
      video.onloadedmetadata = video.onerror = null
      video.removeAttribute('src'); video.load()
      resolve(value)
    }
    timer = setTimeout(() => finish(''), 2500)
    video.preload = 'metadata'
    video.muted = true
    video.onloadedmetadata = () => finish(resolutionText(video.videoWidth, video.videoHeight))
    video.onerror = () => finish('')
    video.src = `/api/canvas/images/${encodeURIComponent(id)}`
    video.load()
    if (token !== infoToken) finish('')
  })
}
async function loadAssetInfo(item, token) {
  const id = String(item.id)
  const current = () => token === infoToken && menu.value?.item?.id === id
  if ((item.kind || 'image') === 'video') {
    const text = await probeVideoResolution(id, token).catch(() => '')
    if (!current()) return
    menu.value.resolutionText = text || '未知（原文件不可用或缺少分辨率信息）'
    menu.value.resolutionState = text ? 'ready' : 'missing'
    return
  }
  try {
    const response = await fetch(`/api/canvas/images/${encodeURIComponent(id)}/info`, { cache: 'no-store' })
    const data = await response.json().catch(() => ({}))
    if (!current()) return
    if (!response.ok || data?.ok !== true) {
      const missing = response.status === 404 || /不存在|缺失|无法读取/.test(data?.error || '')
      menu.value.resolutionText = missing ? '原文件不可用，无法读取' : '暂不可用（读取信息失败）'
      menu.value.resolutionState = 'missing'
      return
    }
    const text = resolutionText(data.image?.width, data.image?.height)
    menu.value.resolutionText = text || '未知（缺少分辨率信息）'
    menu.value.resolutionState = text ? 'ready' : 'missing'
  } catch {
    if (!current()) return
    menu.value.resolutionText = '暂不可用（读取信息失败）'
    menu.value.resolutionState = 'missing'
  }
}
function openContextMenu({ item, x, y }) {
  if (!item || pending.value) return
  gallery.value?.cancelMarquee()
  const token = ++infoToken
  const left = Number(x) || 8, top = Number(y) || 8
  menu.value = {
    item, items: galleryContextItems(selected, item), left, top,
    sizeText: sizeTextFor(item),
    resolutionText: '正在读取…', resolutionState: 'loading',
  }
  nextTick(() => {
    const el = menuEl.value
    if (!el || !menu.value || token !== infoToken) return
    const rect = el.getBoundingClientRect()
    menu.value.left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - rect.width - 8))
    menu.value.top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - rect.height - 8))
    el.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
  })
  if (menu.value.items.length === 1) void loadAssetInfo(item, token)
}
function closeContextMenu({ restoreFocus = false } = {}) {
  const id = menu.value?.item?.id
  infoToken += 1
  menu.value = null
  if (restoreFocus && id) nextTick(() => focusAsset(id))
}
function focusAsset(id, fallback = selectButton.value) {
  const tile = id && document.querySelector(`.desktop-asset-page .gallery-tile[data-id="${CSS.escape(String(id))}"]`)
  const trigger = tile || (fallback?.isConnected && !fallback.disabled ? fallback : selectButton.value)
  const focusable = trigger?.disabled ? page.value?.querySelector('.manage-storage, .gallery-viewport') : trigger
  focusable?.focus({ preventScroll: true })
}
function menuKeydown(event) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = [...(menuEl.value?.querySelectorAll('[role="menuitem"]') || [])]
  if (!items.length) return
  event.preventDefault()
  const current = items.indexOf(document.activeElement)
  items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
}
function onOutsidePointer(event) {
  if (!menu.value) return
  if (event.target?.closest?.('.asset-context-menu')) return
  closeContextMenu()
}
function onGlobalKey(event) {
  if (props.suspended || event.target.closest?.('dialog,input,select,textarea,[contenteditable]') ||
      document.querySelector('dialog[open]') || (!page.value?.contains(event.target) && event.target !== document.body)) return
  if (event.key === 'Escape' && (menu.value || selecting.value || gallery.value?.marqueeActive())) {
    if (removing.value || exporting.value) return
    event.preventDefault()
    event.stopPropagation()
    if (menu.value) closeContextMenu({ restoreFocus: true })
    else {
      clear()
      selecting.value = false
      selectButton.value?.focus()
    }
  } else if (isGallerySelectAll(event)) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat && !pending.value) {
      closeContextMenu({ restoreFocus: true })
      selectMatches()
    }
  }
}
function onViewportChange(event) {
  // Closing another dialog can deliver a delayed scroll event from inside that dialog.
  if (menu.value && !event.target?.closest?.('dialog')) closeContextMenu()
}

// ── 重命名：扩展名与已有引用保持不变，允许同名素材 ──────────
function menuRename() {
  const item = menu.value?.item
  if (!item || menu.value.items.length !== 1) return
  closeContextMenu()
  const { base, extension } = splitAssetName(item.name || '')
  rename.value = { item, originalName: item.name || '', base, extension, value: base, error: '', busy: false }
  nextTick(() => {
    renameDialog.value?.showModal()
    renameInput.value?.focus()
    renameInput.value?.select()
  })
}
function closeRename() {
  if (rename.value?.busy) return
  renameDialog.value?.close()
}
function resetRename() {
  if (rename.value?.busy) return
  const id = rename.value?.item.id
  rename.value = null
  nextTick(() => focusAsset(id))
}
async function submitRename() {
  const state = rename.value
  if (!state || state.busy) return
  const normalized = assetRenameName(state.value, state.originalName)
  if (!normalized.ok) {
    state.error = normalized.error
    await nextTick()
    renameInput.value?.focus()
    return
  }
  state.error = ''
  state.busy = true
  try {
    const response = await fetch(`/api/canvas/images/${encodeURIComponent(state.item.id)}/name`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: normalized.name }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data?.ok !== true || !data.item) throw new Error(data?.error || '重命名失败，请重试。')
    const updated = data.item
    gallery.value?.applyItemUpdate(updated.id, { name: updated.name, number: updated.number })
    if (selected.has(String(updated.id))) selected.set(String(updated.id), { ...selected.get(String(updated.id)), name: updated.name, number: updated.number })
    state.busy = false
    renameDialog.value?.close()
    window.$toast?.(`已重命名为 ${assetNumberLabel(updated.number)} · ${updated.name}`, 'info', 2400)
  } catch (e) {
    state.busy = false
    state.error = e?.message || '重命名失败，请重试。'
    await nextTick()
    if (rename.value === state && renameDialog.value?.open) renameInput.value?.focus()
  }
}

// ── 右键与工具栏均在打开确认框时固定目标，单项与集合共用确认框 ──
function askDelete(items, trigger) {
  if (pending.value || !items.length) return
  closeContextMenu()
  deleteTrigger = trigger
  deleteItems.value = items
  deleteError.value = ''
  nextTick(() => confirm.value?.showModal())
}
function menuDelete() {
  if (menu.value) askDelete(menu.value.items, { id: menu.value.item.id })
}
function askDeleteSelected(event) {
  askDelete([...selected.values()], { button: event.currentTarget })
}
function dismissDelete() {
  if (removing.value) return
  confirm.value?.close()
}
function onConfirmClose() {
  const trigger = deleteTrigger
  deleteTrigger = null
  deleteItems.value = []
  deleteError.value = ''
  nextTick(() => focusAsset(trigger?.id, trigger?.button))
}
async function confirmDelete() {
  if (pending.value || !deleteItems.value.length) return
  const items = deleteItems.value
  const target = deleteTarget.value
  removing.value = true
  error.value = ''
  deleteError.value = ''
  try {
    const removed = await props.removeAssets(items)
    const remaining = items.filter(item => !removed?.has?.(String(item.id)))
    for (const id of removed || []) selected.delete(String(id))
    if (removed?.size) {
      anchor = null
      gallery.value?.refreshAfterDelete()
    }
    if (remaining.length) {
      deleteItems.value = remaining
      deleteError.value = target ? '该素材未能删除，请检查后重试。' : `${remaining.length} 项未删除，可以重试。`
    } else {
      if (!selected.size && items.length > 1) selecting.value = false
      confirm.value?.close()
      if (target) window.$toast?.(`已删除素材 ${assetNumberLabel(target.number)} · ${target.name}`, 'info', 2200)
    }
  } catch (e) {
    deleteError.value = e?.message || '删除失败，请重试。'
  } finally {
    removing.value = false
    if (deleteError.value) {
      await nextTick()
      if (confirm.value?.open) deleteButton.value?.focus()
    }
  }
}

async function downloadOriginal(item) {
  const response = await fetch(assetUrl(item), { cache: 'no-store' })
  if (!response.ok) throw new Error(response.status === 404 ? '原文件不存在。' : `读取原文件失败（HTTP ${response.status}）。`)
  const blob = await response.blob()
  const filename = assetExportCandidate(assetExportName(item.name, item.mime || blob.type, item.kind))
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  try { link.click() } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
function menuExport() {
  const state = menu.value
  if (!state) return
  closeContextMenu()
  void saveAssets(state.items, { id: state.item.id })
}
function exportSelected(event) {
  void saveAssets([...selected.values()], { button: event.currentTarget })
}
function onExportReportClose() {
  const trigger = exportTrigger
  exportTrigger = null
  exportReport.value = null
  nextTick(() => focusAsset(trigger?.id, trigger?.button))
}
function announceExport(message) {
  if (window.$toast) window.$toast(message, 'info', 3600)
  else exportNotice.value = message
}
async function saveAssets(items, trigger) {
  if (pending.value || !items.length) return
  exportNotice.value = ''
  const bridge = window.walangxDesktop
  const desktop = typeof bridge?.exportAssets === 'function'
  if (!desktop && items.length > 1) {
    error.value = '网页端不支持批量另存到指定目录，请逐个下载或在桌面端操作。'
    focusAsset(trigger.id, trigger.button)
    return
  }
  exporting.value = true
  error.value = ''
  let result, failure
  try {
    if (desktop) result = await bridge.exportAssets(items.map(item => item.id))
    else await downloadOriginal(items[0])
  } catch (cause) {
    failure = desktop ? '无法完成本机另存，请检查工作台和磁盘后重试。' : cause.message || '下载失败，请重试。'
  } finally {
    exporting.value = false
  }
  if (!mounted) return
  if (result?.canceled || (!desktop && !failure)) {
    if (!desktop) announceExport('已请求下载原文件，请查看浏览器下载列表。')
    await nextTick()
    focusAsset(trigger.id, trigger.button)
    return
  }
  const report = summarizeAssetExport(items, result?.results || [], failure || result?.error)
  if (!report.failed.length) {
    announceExport(`已另存 ${report.saved.length} 项到 ${result.directory}`)
    await nextTick()
    focusAsset(trigger.id, trigger.button)
    return
  }
  // Leave only failed targets from this operation selected; keep unrelated selections untouched.
  for (const { item } of report.saved) selected.delete(item.id)
  for (const { item } of report.failed) selected.set(item.id, item)
  selecting.value = true
  exportTrigger = trigger
  exportReport.value = { ...report, directory: result?.directory }
  await nextTick()
  exportDialog.value?.showModal()
}
onMounted(() => {
  mounted = true
  window.addEventListener('pointerdown', onOutsidePointer, true)
  window.addEventListener('keydown', onGlobalKey, true)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
})
onBeforeUnmount(() => {
  mounted = false
  controller?.abort()
  infoToken += 1
  window.removeEventListener('pointerdown', onOutsidePointer, true)
  window.removeEventListener('keydown', onGlobalKey, true)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
})
</script>

<template>
  <section ref="page" class="page active desktop-asset-page" data-page="assets" aria-label="资产库"
    @pointerdown="gallery?.beginMarquee($event)">
    <DesktopStorageSettings ref="gallery" title="资产库" :suspended="suspended" :selection="selecting ? selected : undefined"
      asset-selection :selection-pending="pending" @asset-click="clickAsset" @marquee-select="selectMarquee" @clear-selection="clear"
      @reset-selection="clear" @item-contextmenu="openContextMenu">
      <template #feedback>
        <p v-if="!selecting && error" class="asset-feedback" role="alert">{{ error }}</p>
        <p v-if="exportNotice" role="status">{{ exportNotice }}</p>
      </template>
      <template #actions="{ ready }">
        <div class="asset-top-actions" role="group" aria-label="资产库选择操作">
          <button ref="selectButton" type="button" class="select-mode" :aria-pressed="selecting" :disabled="removing || exporting || (!selecting && !ready)" @click="toggleMode">
            <Icon :name="selecting ? 'close' : 'check'" />{{ selecting ? '取消选择' : '选择' }}
          </button>
          <button v-if="selected.size || exporting" type="button" aria-label="另存为所选素材" :disabled="!ready || pending" @click="exportSelected">{{ exporting ? '正在另存…' : '另存为' }}</button>
        </div>
      </template>
      <template #selection="{ ready, total }">
        <footer class="asset-actions" aria-label="已选素材操作">
          <div class="action-group">
            <strong role="status">{{ collecting || `已选 ${selected.size} 项` }}</strong>
            <button type="button" :disabled="pending || !ready || selected.size===total" :title="`选择当前筛选的 ${total} 项素材`" @click="selectMatches">全选</button>
            <button type="button" :disabled="removing || exporting || (!selected.size && !collecting)" @click="clear">清空选择</button>
          </div>
          <div class="action-group">
            <button type="button" class="delete" title="删除所选" aria-label="删除所选" :disabled="!ready || !selected.size || pending" @click="askDeleteSelected"><Icon name="bin"/></button>
            <button type="button" :disabled="!ready || !selected.size || pending || !!chatHint" @click="use('chat')">添加到对话</button>
            <button type="button" class="to-canvas" :disabled="!ready || !selected.size || pending" @click="use('canvas')">放入画布</button>
          </div>
          <p v-if="error || chatHint" :role="error?'alert':'status'">{{ error || chatHint }}</p>
        </footer>
      </template>
    </DesktopStorageSettings>
    <div v-if="menu" ref="menuEl" class="asset-context-menu" role="menu" aria-label="素材操作菜单" :style="menuStyle"
      @contextmenu.prevent @keydown="menuKeydown">
      <header class="asset-context-head">
        <strong v-if="menu.items.length > 1">已选 {{ menu.items.length }} 项</strong>
        <strong v-else :title="menu.item.name"><span class="asset-context-number">{{ assetNumberLabel(menu.item.number) }}</span>{{ menu.item.name }}</strong>
        <dl v-if="menu.items.length === 1">
          <div><dt>文件大小</dt><dd data-asset-info="size">{{ menu.sizeText }}</dd></div>
          <div><dt>原图分辨率</dt><dd data-asset-info="resolution" :class="`is-${menu.resolutionState}`">{{ menu.resolutionText }}</dd></div>
        </dl>
      </header>
      <div class="asset-context-actions">
        <button v-if="menu.items.length === 1" type="button" role="menuitem" data-asset-action="rename" @click="menuRename">重命名</button>
        <button type="button" role="menuitem" data-asset-action="export" @click="menuExport">另存为</button>
        <button type="button" role="menuitem" data-asset-action="delete" class="danger" @click="menuDelete">删除</button>
      </div>
    </div>
    <dialog ref="renameDialog" class="rename-confirm" aria-labelledby="rename-asset-title" @cancel.prevent="closeRename" @keydown.stop @close="resetRename">
      <form v-if="rename" @submit.prevent="submitRename">
        <h3 id="rename-asset-title">重命名 {{ assetNumberLabel(rename.item.number) }}</h3>
        <p class="rename-note">仅修改显示名称，扩展名保持不变，已有引用不受影响。允许同名素材，以编号区分。</p>
        <label class="rename-field" :class="{ invalid: Boolean(rename.error) }">
          <span class="rename-label">素材名称</span>
          <span class="rename-control">
            <input ref="renameInput" v-model="rename.value" type="text" maxlength="255" autocomplete="off" spellcheck="false"
              aria-label="素材名称" :aria-invalid="Boolean(rename.error)" :aria-describedby="rename.error ? 'rename-asset-error' : undefined" :disabled="rename.busy" placeholder="输入新的素材名称" @input="rename.error = ''" />
            <span v-if="rename.extension" class="rename-extension" title="扩展名保持不变">{{ rename.extension }}</span>
          </span>
        </label>
        <p v-if="rename.error" id="rename-asset-error" class="rename-error" role="alert">{{ rename.error }}</p>
        <div class="action-group">
          <button type="button" :disabled="rename.busy" @click="closeRename">取消</button>
          <button type="submit" class="primary" :disabled="rename.busy || !rename.value.trim()">{{ rename.busy ? '正在保存…' : '确认重命名' }}</button>
        </div>
      </form>
    </dialog>
    <dialog ref="confirm" class="delete-confirm" aria-labelledby="remove-assets-title" @cancel.prevent="dismissDelete" @keydown.stop @close="onConfirmClose">
      <h3 id="remove-assets-title">{{ confirmTitle }}</h3>
      <p>{{ deleteDescription }}</p>
      <p v-if="deleteError" id="delete-asset-error" class="delete-error" role="alert">{{ deleteError }}</p>
      <div class="action-group">
        <button autofocus type="button" :disabled="removing" @click="dismissDelete">取消</button>
        <button ref="deleteButton" type="button" class="delete" :aria-describedby="deleteError ? 'delete-asset-error' : undefined" :disabled="removing" @click="confirmDelete">{{ removing ? '正在删除…' : '确认删除' }}</button>
      </div>
    </dialog>
    <dialog ref="exportDialog" class="export-report" aria-labelledby="asset-export-title" @keydown.stop @close="onExportReportClose">
      <template v-if="exportReport">
        <h3 id="asset-export-title">另存为结果</h3>
        <p role="alert">成功 {{ exportReport.saved.length }} 项，失败 {{ exportReport.failed.length }} 项。失败项仍在选择中，可重试。</p>
        <p v-if="exportReport.directory" class="export-directory">目标目录：{{ exportReport.directory }}</p>
        <h4>未保存</h4>
        <ul><li v-for="{ item, error: reason } in exportReport.failed" :key="item.id">{{ assetNumberLabel(item.number) }} · {{ item.name }}：{{ reason }}</li></ul>
        <template v-if="exportReport.saved.length">
          <h4>已保存</h4>
          <ul><li v-for="{ item, filename } in exportReport.saved" :key="item.id">{{ assetNumberLabel(item.number) }} · {{ filename }}</li></ul>
        </template>
        <div class="action-group"><button type="button" autofocus @click="exportDialog.close()">关闭</button></div>
      </template>
    </dialog>
  </section>
</template>

<style scoped>
.desktop-asset-page{min-height:0;min-width:0;box-sizing:border-box;overflow:hidden;background:var(--bg);color:var(--ink);padding:clamp(24px,3.5vh,52px) clamp(32px,5vw,128px) 24px max(106px,5vw);font:14px/1.5 'Segoe UI','Microsoft YaHei',sans-serif}
.desktop-asset-page .desktop-storage{width:100%;max-width:1850px;align-self:center;gap:20px}
.desktop-asset-page :deep(.storage-title h3){font-size:23px;letter-spacing:.02em}
.desktop-asset-page .select-mode[aria-pressed=true]{background:var(--active);color:var(--active-ink)}
.asset-top-actions,.asset-actions,.action-group{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.export-report{position:fixed;inset:0;margin:auto;width:min(540px,calc(100vw - 36px));max-height:80dvh;overflow:auto;padding:22px 24px;background:var(--panel);border:1px solid var(--line-soft);border-radius:20px;color:var(--ink);font:inherit;box-shadow:var(--wb-float-shadow,0 18px 58px #0004)}
.export-report::backdrop{background:var(--wb-scrim,#090e177d)}
.export-report h3,.export-report h4{margin:0}.export-report p,.export-report ul{margin:8px 0 14px;overflow-wrap:anywhere}.export-report ul{padding-inline-start:22px}.export-report [role=alert]{color:var(--danger)}.export-directory{color:var(--muted)}
.export-report .action-group{justify-content:flex-end}.export-report button{font:inherit;color:var(--ink);min-height:36px;cursor:pointer;padding:0 14px;border:0;border-radius:var(--r-sm);background:var(--field-hover)}.export-report button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.asset-actions{flex:none;justify-content:space-between;border-top:1px solid var(--line-soft);padding-top:14px}
.asset-actions strong{font-weight:600;font-variant-numeric:tabular-nums;margin-right:6px}
.asset-actions p{flex-basis:100%;text-align:right;margin:0;overflow-wrap:anywhere}
.asset-actions p[role=alert],.desktop-asset-page p.asset-feedback,.desktop-asset-page .delete{color:var(--danger)}
.asset-actions .action-group:first-child button,.asset-actions button.delete{background:none;border-color:transparent;padding-inline:8px}
.asset-actions button.to-canvas{color:var(--on-primary);background:var(--primary);border-color:transparent}
.desktop-asset-page .asset-actions .to-canvas:hover:enabled{background:var(--wb-action-hover,var(--primary))}
.delete-confirm,.rename-confirm{position:fixed;inset:0;margin:auto;width:min(392px,calc(100vw - 36px));max-height:90dvh;padding:22px 24px;background:var(--panel);border:1px solid var(--line-soft);border-radius:20px;color:var(--ink);font:inherit;box-shadow:var(--wb-float-shadow,0 18px 58px #0004)}
.delete-confirm::backdrop,.rename-confirm::backdrop{background:var(--wb-scrim,#090e177d)}
.delete-confirm h3,.rename-confirm h3{font-size:17px;margin:0}.delete-confirm p,.rename-confirm p{color:var(--muted);margin:10px 0 20px;line-height:1.65}
.delete-confirm .action-group,.rename-confirm .action-group{justify-content:flex-end}.delete-confirm button,.rename-confirm button{font:inherit;color:var(--ink);min-height:36px;cursor:pointer;padding:0 14px;border:0;border-radius:var(--r-sm);background:var(--field-hover)}
.delete-confirm button.delete{background:var(--ui-danger-solid);color:var(--ui-on-danger)}.rename-confirm button.primary{background:var(--primary);color:var(--on-primary,#fff);font-weight:600}.delete-confirm button:focus-visible,.rename-confirm button:focus-visible,.asset-context-menu button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.delete-confirm button:disabled,.rename-confirm button:disabled{opacity:.55;cursor:default}
.delete-confirm .delete-error,.rename-confirm .rename-error{color:var(--ui-danger);margin:-8px 0 14px;font-size:13px}
.asset-context-menu{position:fixed;z-index:80;width:252px;padding:8px;border:1px solid var(--line-soft);border-radius:14px;background:var(--panel);color:var(--ink);box-shadow:var(--wb-float-shadow,0 18px 48px #0005);font:13px/1.45 'Segoe UI','Microsoft YaHei',sans-serif}
.asset-context-head{padding:5px 7px 9px;border-bottom:1px solid var(--line-soft);min-width:0}
.asset-context-head strong{display:flex;align-items:baseline;gap:7px;min-width:0;font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asset-context-number{flex:none;color:var(--muted);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.asset-context-head dl{margin:7px 0 0;display:grid;gap:4px}
.asset-context-head dl>div{display:flex;gap:8px;align-items:baseline;font-size:12px;min-width:0}
.asset-context-head dt{flex:none;color:var(--muted)}
.asset-context-head dd{margin:0;min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.asset-context-head dd.is-loading{color:var(--muted)}
.asset-context-head dd.is-missing{color:var(--ui-warning)}
.asset-context-actions{display:grid;gap:2px;padding-top:6px}
.asset-context-actions button{display:flex;align-items:center;min-height:34px;width:100%;padding:0 9px;border:0;border-radius:8px;background:transparent;color:var(--ink);font:inherit;text-align:left;cursor:pointer}
.asset-context-actions button:hover,.asset-context-actions button:focus-visible{background:var(--field-hover)}
.asset-context-actions button.danger{color:var(--danger)}
.rename-field{display:flex;flex-direction:column;gap:6px;margin:0 0 16px}
.rename-label{font-size:12px;color:var(--muted)}
.rename-control{display:flex;align-items:center;min-height:40px;padding:0 0 0 12px;border:1px solid var(--line);border-radius:10px;background:var(--field);overflow:hidden}
.rename-field.invalid .rename-control{border-color:var(--ui-danger)}
.rename-control:focus-within{outline:2px solid var(--ui-focus);outline-offset:2px}
.rename-control input{flex:1;min-width:0;height:38px;padding:0;border:0;background:transparent;color:var(--ink);font:inherit;outline:none}
.rename-extension{flex:none;align-self:stretch;display:flex;align-items:center;padding:0 12px;border-left:1px solid var(--line-soft);background:var(--soft,color-mix(in srgb,var(--ink) 5%,transparent));color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;user-select:none}
.rename-note{margin:8px 0 14px!important;font-size:12px;line-height:1.6!important}
@media(max-width:1160px){.desktop-asset-page{padding-inline:96px 24px}}
@media(max-width:760px){.desktop-asset-page{padding:16px 14px 12px 74px}.desktop-asset-page .desktop-storage{gap:12px}.asset-actions{padding-top:8px}.action-group{gap:4px}.desktop-asset-page :deep(.storage-heading){flex-wrap:wrap}.desktop-asset-page :deep(.storage-title h3){font-size:18px}}
</style>
