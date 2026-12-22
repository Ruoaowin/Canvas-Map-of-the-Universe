<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, computed, useId, watch } from 'vue'
import Icon from './DesktopSettingsIcon.vue'
import DesktopGalleryViewer from './DesktopGalleryViewer.vue'
import { useLocalGallery } from '../composables/useLocalGallery.js'
import { useGalleryMarquee } from '../composables/useGalleryMarquee.js'
import { mediaBytes as bytes, mediaFormat } from '../utils/galleryBudget.js'
import { marqueeContains } from '../utils/gallerySelection.js'
import { assetNumberLabel, hasAssetNumber } from '../../shared/asset-library.js'

const props = defineProps({ title:{type:String,default:'本地图库'}, selection:Map, suspended:Boolean, embedded:Boolean, originalChecks:Map, existingIds:Set, assetSelection:Boolean, selectionPending:Boolean, dragSelect:Boolean })
const emit = defineEmits(['toggle-item','reset-selection','item-contextmenu','usage','asset-click','marquee-select','clear-selection'])
const titleId = useId(), managerId = useId()
const bridge = window.walangxDesktop
const state=ref(null), busy=ref(''), error=ref(''), notice=ref('')
const settings=ref(null), settingsTrigger=ref(null), confirmCache=ref(false),clearTrigger=ref(null),cancelClear=ref(null)
const {viewport,total,loading,error:pageError,kind,order,text,query,compact,paused,layout,tiles,images,index,active,current,policy,
  refresh:reload,scroll,gridKey,navigate,close,selectAll,selectRange,updateItem}=useLocalGallery()
const ready = computed(() => total.value > 0 && !loading.value && !pageError.value && query.value === text.value.trim())
const marquee = useGalleryMarquee({
  viewport, layout, total,
  canClear: () => props.assetSelection && !props.selectionPending && !paused.value && index.value < 0,
  canStart: () => ready.value,
  onCommit: hit => emit('marquee-select', hit),
  onBlank: () => emit('clear-selection'),
})
const { box: marqueeBox, preview: marqueePreview } = marquee
function tilePressed(tile) {
  const hit = marqueePreview.value
  const existing = props.selection?.has(tile.item.id)
  return hit ? marqueeContains(hit.span, tile.i, hit.columns) || Boolean(hit.append && existing) : existing
}
function clickTile(event, tile) {
  if (suppressTileClick) { suppressTileClick = false; return }
  if (props.assetSelection) emit('asset-click', { event, item: tile.item, index: tile.i })
  else if (props.selection) emit('toggle-item', tile.item)
  else navigate(tile.i)
}
const dragSelectActive = ref(false)
let tileDrag = null, suppressTileClick = false, suppressTimer = 0
function cancelTileDrag() {
  const state = tileDrag
  tileDrag = null
  if (state?.timer) clearTimeout(state.timer)
  dragSelectActive.value = false
  if (state?.onMove) {
    window.removeEventListener('pointermove', state.onMove, true)
    window.removeEventListener('pointerup', state.onUp, true)
    window.removeEventListener('pointercancel', state.onCancel, true)
  }
  if (state?.captured && state.el.hasPointerCapture?.(state.id)) {
    try { state.el.releasePointerCapture(state.id) } catch {}
  }
}
function addDraggedTile(item) {
  if (!tileDrag || !item) return
  const id = String(item.id)
  if (tileDrag.visited.has(id)) return
  tileDrag.visited.add(id)
  if (!props.selection?.has(id)) emit('toggle-item', item)
}
function tileAtPoint(x, y) {
  const hit = document.elementFromPoint?.(x, y)?.closest?.('.gallery-tile')
  if (!hit || !viewport.value?.contains(hit)) return null
  return tiles.value.find(tile => tile.item && String(tile.i) === hit.dataset.tile)?.item || null
}
function startTileDrag(event, tile) {
  if (!props.dragSelect || !props.selection || props.selectionPending || paused.value) return
  if (!event.isPrimary || event.button !== 0) return
  cancelTileDrag()
  suppressTileClick = false
  const el = viewport.value, state = { id: event.pointerId, x0: event.clientX, y0: event.clientY, el, anchor: tile.item, visited: new Set(), captured: false, timer: 0 }
  state.onMove = event => moveTileDrag(event)
  state.onUp = event => endTileDrag(event)
  state.onCancel = event => { if (event.pointerId === state.id) cancelTileDrag() }
  window.addEventListener('pointermove', state.onMove, true)
  window.addEventListener('pointerup', state.onUp, true)
  window.addEventListener('pointercancel', state.onCancel, true)
  state.timer = setTimeout(() => {
    if (tileDrag !== state) return
    state.timer = 0
    dragSelectActive.value = true
    try { el.setPointerCapture(state.id); state.captured = true } catch {}
    addDraggedTile(state.anchor)
  }, 350)
  tileDrag = state
}
function moveTileDrag(event) {
  const state = tileDrag
  if (!state || state.id !== event.pointerId) return
  if (!(event.buttons & 1)) { cancelTileDrag(); return }
  if (!dragSelectActive.value) {
    if (Math.hypot(event.clientX - state.x0, event.clientY - state.y0) > 8) cancelTileDrag()
    return
  }
  event.preventDefault()
  addDraggedTile(tileAtPoint(event.clientX, event.clientY))
}
function endTileDrag(event) {
  const state = tileDrag
  if (!state || state.id !== event.pointerId) return
  if (!dragSelectActive.value) { cancelTileDrag(); return }
  event.preventDefault()
  suppressTileClick = true
  clearTimeout(suppressTimer)
  suppressTimer = setTimeout(() => { suppressTileClick = false }, 0)
  cancelTileDrag()
}
function lostTileDrag(event) { if (tileDrag?.id === event.pointerId) cancelTileDrag() }
function onGalleryPointerMove(event) { marquee.move(event); moveTileDrag(event) }
function onGalleryPointerUp(event) { marquee.end(event); endTileDrag(event) }
function onGalleryPointerCancel(event) { marquee.lost(event); lostTileDrag(event) }
watch([kind, text, order], () => emit('reset-selection'))
watch([paused, compact], () => { marquee.cancel(); cancelTileDrag() })
watch(() => props.suspended, async value => {
  paused.value = value
  if (value || !bridge?.getStorage) return
  // Closing settings must not lose the user's selection or scroll position on an unchanged page.
  const previous = state.value?.local
  await readUsage()
  if (previous && state.value && (previous.count !== state.value.local.count || previous.bytes !== state.value.local.bytes)) {
    emit('reset-selection')
    reload(true)
  }
})
const media=[{kind:'image',title:'图片'},{kind:'video',title:'视频'}]
const filters=[{kind:'all',title:'全部'},...media]
const directoryIssue=computed(()=>state.value && media.some(row=>!state.value[row.kind].available))
const date=new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'})
function summary(m){return `${assetNumberLabel(m.number)} · ${m.name} · ${mediaFormat(m)} · ${bytes(m.size)} · ${date.format(m.createdAt)}`}
function duration(n){return n>0 ? `${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`:'视频'}
function openContextMenu(event,item){emit('item-contextmenu',{item,x:event.clientX,y:event.clientY})}
function originalNote(item){
  const id=String(item.id), status=props.originalChecks?.get(id)
  if(status==='missing') return '原文件不可用'
  if(status==='error') return '原文件检查失败'
  if(status==='pending') return '正在检查原文件…'
  if(props.existingIds?.has(id)) return '已在输入框中'
  return ''
}
async function run(method,label,options={}) {
  if(busy.value) return
  busy.value=label;error.value='';notice.value=''
  try {
    const result=await bridge?.[method]?.(options.kind)
    if (!result?.ok) throw Error(result?.error || '本机存储读取失败，请重试。')
    if(result.canceled) return
    if(result.local) {
      state.value=result
      if(props.embedded) emit('usage',`${result.local.count} 项 · ${bytes(result.local.bytes)}`)
    }
    if(options.notice) notice.value=options.notice
  } catch (reason) {error.value=reason.message}
  finally {busy.value=''}
}
function readUsage(){if (bridge?.getStorage) return run('getStorage','正在读取占用…')}
function refresh(){emit('reset-selection');readUsage();reload(true)}
function refreshAfterDelete(){readUsage();reload(true)}
function applyItemUpdate(id,patch){return updateItem(id,patch)}
defineExpose({ refreshAfterDelete, applyItemUpdate, ready, selectAll, selectRange, navigate,
  beginMarquee: marquee.begin, cancelMarquee: marquee.cancel, marqueeActive: marquee.isActive })
function open(type){return run('openStorageFolder','正在打开目录…',{kind:type})}
function choose(type){return run('chooseStorageFolder','等待选择文件夹…',{kind:type,notice:'新文件将写入所选目录，旧素材保留在原位置。'})}
function reset(type){return run('resetStorageFolder','正在恢复默认目录…',{kind:type,notice:'新文件将写入默认目录，旧素材保留在原位置。'})}
async function showCacheConfirmation(){confirmCache.value=true;await nextTick();cancelClear.value?.focus()}
async function hideCacheConfirmation(){confirmCache.value=false;await nextTick();clearTrigger.value?.focus()}
async function clear(){
  if(busy.value) return
  await run('clearLocalCache','正在清理缓存…',{notice:'缓存已清理，项目、草稿和原始素材均已保留。'})
  await hideCacheConfirmation()
}
function showSettings(){if(props.embedded) return;paused.value=true;notice.value='';settings.value?.showModal()}
function dismissSettings(){
  if(busy.value) return
  if(confirmCache.value) return hideCacheConfirmation()
  settings.value.close();paused.value=false;notice.value='';settingsTrigger.value?.focus()
}
function resetFilters(){kind.value='all';text.value='';query.value=''}
onMounted(readUsage)
onBeforeUnmount(() => { cancelTileDrag(); clearTimeout(suppressTimer) })
</script>

<template>
  <section class="desktop-storage" :class="{ embedded, 'asset-selection-enabled': assetSelection, 'drag-select-enabled': dragSelect, 'is-drag-selecting': dragSelectActive }" :aria-labelledby="embedded ? undefined : titleId" :aria-label="embedded ? title : undefined" @keydown.stop @keyup.stop @paste.stop
    @pointermove="onGalleryPointerMove" @pointerup="onGalleryPointerUp" @pointercancel="onGalleryPointerCancel" @lostpointercapture="onGalleryPointerCancel">
    <header v-if="!embedded" class="storage-heading">
      <div class="storage-title"><h3 :id="titleId">{{ title }}</h3><span v-if="state">{{state.local.count}} 项 · {{bytes(state.local.bytes)}}</span></div>
      <div class="storage-actions">
        <slot name="actions" :ready="ready" />
        <button type="button" :disabled="!!busy || loading" class="storage-icon" title="刷新图库和占用" aria-label="刷新图库和占用" @click="refresh"><Icon name="refresh"/></button>
        <button v-if="bridge?.getStorage" type="button" ref="settingsTrigger" class="manage-storage" aria-haspopup="dialog" @click="showSettings"><Icon name="sliders"/>存储管理</button>
      </div>
    </header>
    <p v-if="directoryIssue || (error&&!paused)" class="storage-error" role="alert">{{error || '部分目录不可用，请到工作台的存储管理检查磁盘。'}}</p>
    <div class="gallery-tools">
      <div class="gallery-kinds" role="group" aria-label="素材类型">
        <button type="button" v-for="f in filters" :key="f.kind" :aria-pressed="kind===f.kind" :aria-label="f.title" @click="kind=f.kind">{{f.title}}<span v-if="state && f.kind!=='all'">{{state[f.kind].count}}</span></button>
      </div>
      <div class="gallery-controls">
        <label class="gallery-search"><Icon name="search"/><input type="search" placeholder="搜索文件名" aria-label="搜索文件名" maxlength="128" v-model="text"/></label>
        <select v-model="order" aria-label="素材排序"><option value="newest">最新优先</option><option value="oldest">最早优先</option><option value="size">文件从大到小</option></select>
        <button class="storage-icon" type="button" :title="compact?'切换大图':'切换紧凑视图'" :aria-label="compact?'切换大图':'切换紧凑视图'" @click="compact=!compact">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" aria-hidden="true"><rect v-for="n in (compact?4:9)" :key="n" :x="3+(n-1)%(compact?2:3)*(compact?11:7)" :y="3+Math.floor((n-1)/(compact?2:3))*(compact?11:7)" :width="compact?7:4" :height="compact?7:4" rx="1"/></svg>
        </button>
      </div>
    </div>
    <div ref="viewport" class="gallery-viewport" :tabindex="assetSelection ? -1 : undefined" :data-parallel="policy.parallel" :data-cache-size="images.size" :aria-busy="loading" aria-label="本机素材列表" role="region" @scroll.passive="scroll">
      <div v-if="loading || pageError || !total" class="gallery-state" role="status">
        <Icon :name="pageError?'refresh':query?'search':'image'"/>
        <strong>{{loading?'正在读取图库…':pageError||(query?'没有匹配的素材':kind==='video'?'还没有本地视频':kind==='image'?'还没有本地图片':'本地图库还没有素材')}}</strong>
        <button v-if="pageError" type="button" @click="refresh">重新加载</button>
        <button v-else-if="query||kind!=='all'" type="button" @click="resetFilters">查看全部</button>
        <p v-else-if="!loading">工作台保存的图片和视频会显示在这里。</p>
      </div>
      <div v-else class="gallery-track" :style="{height:layout.height+'px'}">
        <div class="gallery-grid" :style="{gridTemplateColumns:`repeat(${layout.columns},minmax(0,1fr))`,gridAutoRows:(layout.pitch-12)+'px',transform:`translateY(${Math.floor(layout.start/layout.columns)*layout.pitch}px)`}">
          <template v-for="tile in tiles" :key="tile.i">
            <button v-if="tile.item" type="button" class="gallery-tile" :data-tile="tile.i" :data-id="tile.item.id" :data-number="hasAssetNumber(tile.item.number) ? tile.item.number : undefined" :tabindex="active===tile.i?0:-1" :title="summary(tile.item)"
              :aria-label="`${selection || marqueePreview?'选择':'查看'} ${assetNumberLabel(tile.item.number)} ${tile.item.name}，第 ${tile.i+1} 项，共 ${total} 项${originalNote(tile.item) ? `，${originalNote(tile.item)}` : ''}`"
              :aria-pressed="tilePressed(tile)" :aria-haspopup="selection || marqueePreview ? undefined : 'dialog'"
              @contextmenu.prevent.stop="openContextMenu($event,tile.item)" @pointerdown="startTileDrag($event,tile)"
              @focus="active=tile.i" @keydown="gridKey($event,tile.i)" @click="clickTile($event,tile)">
              <span class="gallery-cover">
                <span class="gallery-number" :class="{ missing: !hasAssetNumber(tile.item.number) }" :title="hasAssetNumber(tile.item.number) ? `素材编号 ${assetNumberLabel(tile.item.number)}` : '素材编号缺失'">{{ assetNumberLabel(tile.item.number) }}</span>
                <span v-if="selection || marqueePreview" class="gallery-check" aria-hidden="true"><Icon v-if="tilePressed(tile)" name="check"/></span>
                <img v-if="images.get(tile.item.id)" :src="images.get(tile.item.id)" alt="" draggable="false" decoding="async"/>
                <span v-else-if="images.has(tile.item.id) && tile.item.kind!=='video'" class="gallery-missing"><Icon name="image"/>{{ embedded && originalChecks?.get(String(tile.item.id)) === 'ready' ? '暂不支持预览' : '预览不可用' }}</span>
                <Icon v-else-if="tile.item.kind==='video'" name="play"/>
                <span v-if="tile.item.kind==='video'" class="gallery-badge"><Icon name="play"/>{{duration(tile.item.duration)}}</span>
                <span v-else-if="['image/gif','image/svg+xml'].includes(tile.item.mime)" class="gallery-badge">{{mediaFormat(tile.item)}}</span>
              </span>
              <span v-if="embedded && originalNote(tile.item)" class="gallery-original-note" :class="{ unavailable: ['missing', 'error'].includes(originalChecks?.get(String(tile.item.id))) }">{{ originalNote(tile.item) }}</span>
              <span class="gallery-name">{{tile.item.name}}</span>
            </button>
            <div v-else class="gallery-placeholder" aria-hidden="true"></div>
          </template>
        </div>
      </div>
      <div v-if="marqueeBox" class="gallery-marquee" :style="marqueeBox" aria-hidden="true"></div>
    </div>
    <slot name="feedback" />
    <slot v-if="selection" name="selection" :ready="ready" :total="total" :select-all="selectAll" />
    <footer v-else-if="total&&!pageError" class="gallery-footer"><span>{{layout.visibleStart+1}}–{{layout.visibleEnd}} / {{total}} 项</span><span>点击查看大图　← → 切换素材</span></footer>
    <DesktopGalleryViewer v-if="current" :item="current" :index="index" :total="total" :page-error="pageError" @navigate="navigate" @close="close"/>
    <dialog v-if="!embedded" ref="settings" class="storage-manager" :aria-labelledby="managerId" @cancel.stop.prevent="dismissSettings">
      <header class="storage-heading"><h3 :id="managerId">存储管理</h3><button type="button" class="storage-icon" aria-label="关闭存储管理" :disabled="!!busy" @click="dismissSettings"><Icon name="close"/></button></header>
      <p>更改目录仅影响新文件，已保存的素材仍可在图库中查看。</p>
      <div v-if="state" class="storage-list">
        <section v-for="entry in media" :key="entry.kind" class="storage-row">
          <div><h4><Icon :name="entry.kind==='image'?'image':'play'"/>{{entry.title}}目录 <span>{{state[entry.kind].count}} 项 · {{bytes(state[entry.kind].bytes)}}</span></h4>
            <span v-if="!state[entry.kind].available" class="storage-error">目录不可用</span>
            <code>{{state[entry.kind].path}}</code>
          </div>
          <div class="storage-actions">
            <button v-if="state[entry.kind].custom" type="button" :aria-label="`恢复${entry.title}默认目录`" :disabled="!!busy" @click="reset(entry.kind)">恢复默认</button>
            <button type="button" :aria-label="`更改${entry.title}目录`" :disabled="!!busy" @click="choose(entry.kind)">更改目录</button>
            <button type="button" class="storage-icon" :aria-label="`打开${entry.title}目录`" title="打开目录" :disabled="!!busy||!state[entry.kind].available" @click="open(entry.kind)"><Icon name="folder"/></button>
          </div>
        </section>
        <section class="storage-row"><div><h4><Icon name="disk"/>工作台数据目录</h4><code>{{state.local.path}}</code></div>
          <button type="button" :disabled="!!busy" @click="open('local')">打开数据目录</button>
        </section>
        <section class="storage-row"><div><h4><Icon name="bin"/>本地缓存 <span>{{bytes(state.cacheBytes)}}</span></h4>
          <p>{{confirmCache?'清理后，部分封面需要联网重新加载。':'仅清理封面和界面缓存，保留项目、草稿和原始素材。'}}</p></div>
          <div v-if="confirmCache" class="storage-actions" role="group" aria-label="确认清理本地缓存"><button type="button" ref="cancelClear" :disabled="!!busy" @click="hideCacheConfirmation">取消</button><button type="button" class="storage-danger" :disabled="!!busy" @click="clear">确认清理</button></div>
          <button v-else ref="clearTrigger" type="button" :disabled="!!busy" @click="showCacheConfirmation">清理缓存</button>
        </section>
      </div>
      <p v-if="error" class="storage-error" role="alert">{{error}}</p>
      <p v-else-if="notice||busy" role="status">{{notice||busy}}</p>
      <button v-if="!state && !busy" type="button" @click="readUsage">重新读取</button>
    </dialog>
  </section>
</template>

<style scoped>
.desktop-storage{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;gap:16px;font-size:13px;color:var(--ink);container-type:inline-size;--quiet:color-mix(in srgb,var(--ink) 72%,var(--bg));--soft:color-mix(in srgb,var(--ink) 6%,var(--bg));--focus:color-mix(in srgb,var(--accent) 55%,var(--ink))}
.desktop-storage *{box-sizing:border-box}.desktop-storage.embedded{gap:10px}
.desktop-storage :is(h3,h4,p){margin:0}.desktop-storage h3{font-size:19px;font-weight:650}.desktop-storage p,.gallery-footer,.storage-title span,.storage-row h4 span{color:var(--quiet)}
.storage-heading,.storage-title,.storage-actions,.gallery-tools,.gallery-kinds,.gallery-controls,.gallery-search,.gallery-footer,.storage-row,.storage-row h4{display:flex;align-items:center;gap:10px;min-width:0}
.storage-heading,.storage-row,.gallery-tools,.gallery-footer{justify-content:space-between;flex:none}.storage-title{gap:13px;align-items:baseline;flex-wrap:wrap}.storage-title span,.gallery-footer{font-variant-numeric:tabular-nums}
.desktop-storage :is(button,select){font:inherit;color:inherit;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;min-height:34px;padding:0 12px;border:1px solid var(--line);border-radius:var(--r-sm);background:var(--field);white-space:nowrap}
.desktop-storage button:hover:enabled,.gallery-tools select:hover{background:var(--field-hover)}.desktop-storage button:disabled{opacity:.55;cursor:default}.desktop-storage :is(button,select):focus-visible,.gallery-search:focus-within{outline:2px solid var(--focus);outline-offset:1px}
.desktop-storage .storage-icon{width:34px;padding:0;flex:none}.storage-heading .storage-icon{border-color:transparent;background:none}.storage-actions{gap:8px;flex-wrap:wrap}
.gallery-tools{gap:12px;flex-wrap:wrap}.gallery-kinds{gap:2px;padding:3px;background:var(--soft);border-radius:11px}.gallery-kinds button{border:none;background:transparent;color:var(--quiet);min-height:30px;gap:6px;border-radius:8px}.gallery-kinds button span{font-size:12px;font-variant-numeric:tabular-nums}.gallery-kinds button[aria-pressed=true]{color:var(--ink);background:var(--panel);box-shadow:0 1px 4px #0002;font-weight:600}.gallery-kinds button:focus-visible{outline-offset:-2px}
.gallery-controls{gap:8px}.gallery-controls select{height:35px;padding:0 8px;max-width:135px}.gallery-controls .gallery-search{background:var(--field);border:1px solid var(--line);border-radius:var(--r-sm);padding:0 10px;height:35px;width:clamp(180px,24cqw,288px);color:var(--quiet);gap:7px}.gallery-search svg{flex:none;width:16px}.gallery-search input{border:none;background:none;color:var(--ink);padding:0;width:100%;min-width:0;font:inherit;outline:none}.gallery-search input::placeholder{color:var(--quiet)}.desktop-storage .gallery-search input:focus-visible{outline:none;box-shadow:none}
.gallery-viewport{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;position:relative;scrollbar-width:thin;overflow-anchor:none;scrollbar-gutter:stable;contain:strict}.gallery-track{position:relative;width:100%}.gallery-grid{display:grid;position:absolute;top:0;left:0;width:100%;gap:12px}
.gallery-grid .gallery-tile{position:relative;min-width:0;display:grid;grid-template-rows:minmax(0,1fr) 23px;grid-template-columns:minmax(0,1fr);height:100%;gap:7px;padding:0;align-items:stretch;border:0;border-radius:12px;background:none;text-align:left;contain:layout paint}.gallery-grid .gallery-tile:hover:enabled{background:none}.desktop-storage .gallery-tile:focus-visible{outline:none}.gallery-tile:focus-visible::after{position:absolute;content:"";inset:0;border:2px solid var(--focus);border-radius:inherit;pointer-events:none;z-index:3}
.gallery-cover,.gallery-placeholder{border-radius:12px;display:grid;place-items:center;background:var(--soft);height:100%;width:100%;overflow:hidden;position:relative;color:var(--quiet)}.gallery-placeholder{height:calc(100% - 30px)}
.gallery-cover img{width:100%;height:100%;object-fit:cover;display:block;min-width:0;min-height:0;pointer-events:none}.gallery-tile:hover:not(:focus-visible) .gallery-cover::after{position:absolute;content:'';inset:0;box-shadow:inset 0 0 0 2px var(--focus);border-radius:inherit;pointer-events:none}
html[data-theme="light"] .gallery-cover::before{position:absolute;content:"";inset:0;border:1px solid var(--line);border-radius:inherit;pointer-events:none;z-index:1}
.gallery-original-note{position:absolute;inset:auto 6px 36px 6px;z-index:2;max-width:max-content;border-radius:5px;background:var(--panel);color:var(--ink);padding:2px 5px;font-size:11px;line-height:16px;pointer-events:none}.gallery-original-note.unavailable{color:var(--ui-danger)}
.gallery-name{display:block;text-overflow:ellipsis;overflow:hidden;font-size:12px;line-height:18px;min-width:0;align-self:start;padding:0 3px;color:var(--ink)}.gallery-missing{display:grid;justify-items:center;gap:6px;font-size:12px}.gallery-badge{position:absolute;bottom:8px;left:8px;padding:3px 7px;border-radius:6px;display:flex;gap:4px;align-items:center;color:white;background:#0c101acc;font-size:11px;font-weight:600}.gallery-badge svg{width:13px;height:13px;fill:currentColor}
.gallery-number{position:absolute;z-index:2;top:8px;left:8px;padding:3px 7px;border-radius:6px;background:#0c101acc;color:#fff;font-size:11px;line-height:15px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:.02em;pointer-events:none;box-shadow:0 1px 4px #0003}.gallery-number.missing{background:#8a4b12dd}
.gallery-footer{font-size:12px;gap:5px;flex-wrap:wrap}.gallery-state{min-height:100%;display:flex;gap:10px;align-items:center;justify-content:center;flex-direction:column;color:var(--quiet);text-align:center}.gallery-state strong{font-size:15px;color:var(--ink)}.gallery-state svg{width:42px;height:42px;stroke-width:1.25}
.gallery-check{position:absolute;z-index:1;top:10px;right:10px;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#0b101877;border:1.5px solid white;box-shadow:0 1px 4px #0003;color:white}
.gallery-tile[aria-pressed=true] .gallery-check{background:var(--primary)}
.asset-selection-enabled{user-select:none}
.asset-selection-enabled .gallery-viewport:focus{outline:2px solid var(--focus);outline-offset:1px}
.asset-selection-enabled .gallery-tile[aria-pressed=true] .gallery-cover::after{position:absolute;content:'';inset:0;box-shadow:inset 0 0 0 2px var(--accent);border-radius:inherit;pointer-events:none}
.drag-select-enabled .gallery-tile{touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.drag-select-enabled.is-drag-selecting{cursor:crosshair}
.drag-select-enabled.is-drag-selecting .gallery-tile{cursor:crosshair}
.drag-select-enabled.is-drag-selecting .gallery-tile[aria-pressed=true] .gallery-cover{box-shadow:inset 0 0 0 2px var(--accent)}
.gallery-marquee{position:absolute;z-index:4;border:1px solid var(--accent);background:color-mix(in srgb,var(--accent) 18%,transparent);pointer-events:none}
@media(forced-colors:active){.gallery-marquee{border-color:Highlight}.asset-selection-enabled .gallery-tile[aria-pressed=true] .gallery-cover::after{border:2px solid Highlight}}
.gallery-check svg{width:16px;height:16px;stroke-width:2.4}
.storage-manager{margin:auto;inset:0;position:fixed;width:min(740px,94vw);max-height:90dvh;overflow:auto;padding:22px 24px;background:var(--panel);border:1px solid var(--line-soft);border-radius:20px;color:var(--ink);font:inherit;box-shadow:var(--wb-float-shadow,0 24px 80px #0004)}.storage-manager::backdrop{background:var(--wb-scrim,#090e177d)}.storage-manager>p{margin:8px 0 10px;line-height:1.65}.storage-list{margin-top:14px}.storage-row{gap:18px;padding:18px 0;border-top:1px solid var(--line-soft)}.storage-row:last-child{padding-bottom:2px}.storage-row>div:first-child{flex:1;min-width:0}.storage-row h4{font-size:14px;font-weight:600;flex-wrap:wrap;gap:7px}.storage-row h4 span{font-size:12px;font-weight:400;margin-left:3px}.storage-row code,.storage-row p{margin-top:7px;display:block;user-select:text;overflow-wrap:anywhere;font:inherit;font-size:12px;color:var(--quiet)}.desktop-storage .storage-error,.desktop-storage .storage-danger{color:var(--storage-error)}
@container(max-width:675px){.gallery-controls{width:100%}.gallery-controls .gallery-search{flex:1}.desktop-storage .storage-title{gap:4px 10px}.gallery-kinds button{padding-inline:10px}}
@container(max-width:420px){.storage-title span,.gallery-footer span:last-child{display:none}.desktop-storage h3{font-size:16px}.gallery-controls select{max-width:110px}.manage-storage svg{display:none}.gallery-kinds{width:100%}.gallery-kinds button{flex:1}}
@media(max-width:670px){.storage-row{flex-direction:column;align-items:start;gap:12px;padding:14px 0}.storage-manager{padding:16px}}
@media(forced-colors:active){.gallery-kinds button[aria-pressed=true]{outline:2px solid Highlight;outline-offset:-2px}}
</style>
