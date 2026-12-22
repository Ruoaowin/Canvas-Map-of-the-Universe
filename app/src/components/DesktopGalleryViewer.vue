<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import Icon from './DesktopSettingsIcon.vue'
import { assetUrl, mediaBytes, mediaFormat } from '../utils/galleryBudget.js'
import { assetNumberLabel } from '../../shared/asset-library.js'
const props=defineProps({item:{type:Object,required:true},index:Number,total:Number,pageError:String})
const emit=defineEmits(['close','navigate'])
const dialog=ref(null), stage=ref(null), image=ref(null), video=ref(null)
const status=ref('loading'), error=ref(''), dims=ref(null), factor=ref(1), dx=ref(0), dy=ref(0)
const bounds=ref({w:1,h:1}), revealing=ref(false), retry=ref(0)
const menu=ref(null), actionBusy=ref(''), notice=ref('')
let noticeTimer=0
const src=computed(()=>assetUrl(props.item))
const isVideo=computed(()=>props.item.kind==='video')
const ratio=computed(()=>dims.value ? Math.min(1,bounds.value.w/dims.value.w,bounds.value.h/dims.value.h) : 1)
const scale=computed(()=>ratio.value*factor.value)
const stamp=computed(()=>new Date(props.item.createdAt).toLocaleString('zh-CN',{hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}))
const imageStyle=computed(()=>({visibility:dims.value?'visible':'hidden',width:(dims.value?.w||1)+'px',height:(dims.value?.h||1)+'px',
  transform:`translate(${dx.value}px,${dy.value}px) scale(${scale.value})`}))
let observer,drag
function clampPan(x,y){
  const w=Math.max(0,((dims.value?.w||0)*scale.value-bounds.value.w)/2)
  const h=Math.max(0,((dims.value?.h||0)*scale.value-bounds.value.h)/2)
  dx.value=Math.max(-w,Math.min(w,x));dy.value=Math.max(-h,Math.min(h,y))
}
function fit(){factor.value=1;dx.value=0;dy.value=0;drag=null}
function zoom(value,event){
  if(!dims.value || isVideo.value) return
  const next=Math.min(Math.max(8,1/ratio.value),Math.max(1,value))
  const r=stage.value.getBoundingClientRect(),x=event?event.clientX-r.left-r.width/2:0,y=event?event.clientY-r.top-r.height/2:0
  const change=next/factor.value;factor.value=next
  clampPan(x+(dx.value-x)*change,y+(dy.value-y)*change)
}
function begin(e){
  if(factor.value<=1 || e.button!==0 || isVideo.value) return
  stage.value.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX-dx.value,y:e.clientY-dy.value}
}
function pan(e){ if(drag?.id===e.pointerId) clampPan(e.clientX-drag.x,e.clientY-drag.y) }
function endPan(){drag=null}
function ready(e){
  if(e.target!==image.value && e.target!==video.value) return
  const w=e.target.videoWidth||e.target.naturalWidth,h=e.target.videoHeight||e.target.naturalHeight
  if(w && h) dims.value={w,h}
  status.value='ready'
}
function failed(e){ if(e.target===image.value || e.target===video.value) status.value='failed' }
function close(){dialog.value?.close();emit('close')}
function closeMenu(){menu.value=null}
function openMenu(e){
  menu.value={x:Math.max(8,Math.min(e.clientX,window.innerWidth-228)),y:Math.max(8,Math.min(e.clientY,window.innerHeight-188))}
}
function notify(text){notice.value=text;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{notice.value=''},2400)}
async function readImage(){const response=await fetch(src.value);if(!response.ok)throw Error('读取原图失败');return new Uint8Array(await response.arrayBuffer())}
async function imageAction(action){
  if(action==='copy'&&(isVideo.value||status.value!=='ready'))return
  actionBusy.value=action;closeMenu()
  try{
    const result=await window.walangxDesktop?.imageAction?.(action,await readImage(),item.name)
    if(!result?.ok)throw Error(result?.error||'当前环境不支持此操作')
    if(!result.canceled)notify(action==='copy'?'已复制图片，可粘贴到其他应用':'已另存图片')
  }catch(e){notify(e.message||'操作失败')}
  finally{actionBusy.value=''}
}
async function copyName(){closeMenu();try{const result=await window.walangxDesktop?.copyText?.(String(item.name||''));if(!result?.ok)throw Error('复制失败');notify('已复制素材名称')}catch(e){notify(e.message)}}
async function revealFromMenu(){closeMenu();await reveal()}
function step(n){if(props.index+n>=0 && props.index+n<props.total) emit('navigate',props.index+n)}
function key(e){
  if(e.ctrlKey || e.metaKey || e.altKey || e.target.tagName==='VIDEO') return
  if(e.key==='ArrowRight') step(1)
  else if(e.key==='ArrowLeft') step(-1)
  else if(e.key==='+' || e.key==='=') zoom(factor.value*1.25)
  else if(e.key==='-') zoom(factor.value/1.25)
  else if(e.key==='0') fit()
  else return
  e.preventDefault()
}
async function reveal(){
  if (revealing.value) return
  const id=props.item.id
  error.value='';revealing.value=true
  try {
    const response=await window.walangxDesktop.openStorageFolder('asset',id)
    if(!response?.ok) throw Error(response?.error || '定位失败，请检查文件所在磁盘。')
  } catch(e){ if(id===props.item.id) error.value=e.message }
  finally{revealing.value=false}
}
function reset(){video.value?.pause();fit();dims.value=null;status.value='loading';error.value=''}
watch(()=>props.item.id,reset)
onMounted(async()=>{
  dialog.value.showModal();await nextTick()
  if(!stage.value) return
  observer=new ResizeObserver(([entry])=>{bounds.value={w:entry.contentRect.width,h:entry.contentRect.height};clampPan(dx.value,dy.value)})
  observer.observe(stage.value)
})
onBeforeUnmount(()=>{clearTimeout(noticeTimer);video.value?.pause();observer?.disconnect();dialog.value?.close()})
</script>
<template>
  <dialog ref="dialog" class="local-viewer" aria-label="本地素材查看器" @keydown.stop="key" @keyup.stop @pointerdown="closeMenu" @cancel.stop.prevent="close" @click.self="close">
    <header>
      <div class="title"><em class="number">{{assetNumberLabel(item.number)}}</em><strong :title="item.name">{{item.name}}</strong><span>{{index+1}} / {{total}}</span></div>
      <button type="button" class="gallery-locate" :aria-disabled="revealing" @click="reveal" title="在文件夹中选中原始素材"><Icon name="folder"/>定位文件</button>
      <button type="button" title="关闭 · Esc" aria-label="关闭查看器" autofocus @click="close"><Icon name="close"/></button>
    </header>
    <div class="viewer-body">
      <button type="button" class="prev" title="上一个 · ←" aria-label="上一个素材" :disabled="index===0" @click="step(-1)"><Icon name="previous"/></button>
      <div ref="stage" class="stage" :class="{magnified:factor>1}" @pointerdown="closeMenu();begin($event)" @pointermove="pan" @lostpointercapture="endPan" @pointercancel="endPan" @pointerup="endPan" @contextmenu.prevent.stop="openMenu"
           @wheel.stop.prevent="zoom(factor * ($event.deltaY>0?.82:1.22),$event)" @dblclick="!isVideo && (factor>1?fit():zoom(Math.max(2,1/ratio),$event))">
        <video v-if="isVideo" :key="item.id+retry" ref="video" controls playsinline preload="metadata" :src="src" @loadedmetadata="ready" @error="failed"/>
        <img v-else ref="image" :key="item.id+retry" :src="item.mime==='image/svg+xml'?src+'/preview':src" :alt="item.name" :style="imageStyle" draggable="false" decoding="async" @load="ready" @error="failed"/>
        <div v-if="status!=='ready'" class="stage-status" role="status">
          <template v-if="status==='failed'">素材暂时打不开，请检查磁盘或文件格式。<button type="button" @click="reset();retry++">重试</button></template>
          <template v-else>正在加载…</template>
        </div>
      </div>
      <button type="button" class="next" title="下一个 · →" aria-label="下一个素材" :disabled="index>=total-1" @click="step(1)"><Icon name="next"/></button>
    </div>
    <p v-if="error||pageError" class="viewer-error" role="alert">{{error||pageError}}</p>
    <footer>
      <div class="meta"><span>{{mediaFormat(item)}}</span><span v-if="dims">{{dims.w}} × {{dims.h}}</span><span>{{mediaBytes(item.size)}}</span><span>{{stamp}}</span></div>
      <div v-if="!isVideo" class="zoom-tools" aria-label="缩放图片">
        <button type="button" title="缩小 · −" aria-label="缩小" :disabled="factor<=1" @click="zoom(factor/1.3)"><Icon name="minus"/></button>
        <button type="button" title="按原始尺寸查看" aria-label="原始尺寸" :disabled="!dims" @click="zoom(1/ratio)">{{Math.round(scale*100)}}%</button>
        <button type="button" title="放大 · +" aria-label="放大" :disabled="!dims||factor>=Math.max(8,1/ratio)" @click="zoom(factor*1.3)"><Icon name="plus"/></button>
        <button type="button" title="适应窗口 · 0" aria-label="适应窗口" @click="fit"><Icon name="fit"/></button>
      </div>
    </footer>
    <div v-if="menu" class="viewer-context-menu" role="menu" aria-label="图片操作" :style="{left:menu.x+'px',top:menu.y+'px'}" @pointerdown.stop @contextmenu.prevent>
      <button type="button" role="menuitem" :disabled="isVideo||status!=='ready'||Boolean(actionBusy)" @click="imageAction('copy')">{{actionBusy==='copy'?'正在复制…':'复制图片'}}<kbd>Ctrl+C</kbd></button>
      <button type="button" role="menuitem" :disabled="isVideo||status!=='ready'||Boolean(actionBusy)" @click="imageAction('save')">图片另存为…</button>
      <button type="button" role="menuitem" @click="revealFromMenu">在文件夹中显示</button>
      <button type="button" role="menuitem" @click="copyName">复制素材名称</button>
    </div>
    <p v-if="notice" class="viewer-notice" role="status">{{notice}}</p>
  </dialog>
</template>
<style scoped>
.local-viewer{position:fixed;inset:0;margin:auto;width:calc(100vw - 56px);height:calc(100dvh - 56px);max-width:none;max-height:none;padding:0;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:20px;overflow:hidden;box-sizing:border-box;font:inherit}
.local-viewer[open]{display:flex;flex-direction:column}.local-viewer::backdrop{background:#06090fc7}
header,footer,.title,.zoom-tools,.meta,button{display:flex;align-items:center;gap:10px}
header,footer{flex-wrap:wrap;padding:12px 18px;background:var(--panel)}.title{flex:1;min-width:0}.title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px}.title span,.meta{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.title em.number{font-style:normal;font-size:12px;font-weight:600;color:var(--muted);font-variant-numeric:tabular-nums;flex:none}
.local-viewer[open] button{min-height:36px;padding:0 9px;justify-content:center;color:var(--ink);background:transparent;border:none;border-radius:10px;font:inherit;cursor:pointer;gap:7px}.local-viewer button:hover:enabled{background:var(--field-hover)}.local-viewer button:disabled,.local-viewer button[aria-disabled=true]{opacity:.4;cursor:default}.local-viewer button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.viewer-body{flex:1;min-height:0;display:grid;grid-template-columns:58px minmax(0,1fr) 58px;align-items:center;grid-template-rows:minmax(0,1fr)}.viewer-body button{justify-self:center;min-height:48px}.viewer-body svg{width:24px;height:24px}
.stage{position:relative;width:100%;height:100%;overflow:hidden;display:flex;justify-content:center;align-items:center;touch-action:none}.stage.magnified{cursor:grab}.stage.magnified:active{cursor:grabbing}
.stage img{max-width:none;max-height:none;flex:none;user-select:none;pointer-events:none;transform-origin:center}.stage video{width:100%;height:100%;object-fit:contain}
.stage-status{position:absolute;inset:0;display:flex;gap:14px;align-items:center;justify-content:center;background:var(--bg);color:var(--muted)}.viewer-error{margin:0 20px;color:var(--danger)}
footer{justify-content:space-between;min-height:40px}.meta{gap:15px;flex-wrap:wrap}.zoom-tools{gap:2px;font-variant-numeric:tabular-nums}.zoom-tools button:nth-child(2){min-width:64px}
@media(max-width:780px){.local-viewer{width:calc(100vw - 12px);height:calc(100dvh - 12px)}.viewer-body{grid-template-columns:38px minmax(0,1fr) 38px}header,footer{padding:8px 10px;gap:6px}.meta{gap:7px}.meta span:last-child{display:none}.viewer-body button{padding-inline:4px}}
.viewer-context-menu{position:fixed;z-index:20;display:flex;flex-direction:column;gap:2px;width:220px;padding:6px;border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:0 14px 40px #0008}.local-viewer[open] .viewer-context-menu button{justify-content:space-between;width:100%;min-height:34px;padding:5px 9px;border-radius:8px;text-align:left;font-size:13px}.viewer-context-menu kbd{font:inherit;font-size:11px;color:var(--muted)}.viewer-notice{position:absolute;left:50%;bottom:66px;transform:translateX(-50%);margin:0;padding:8px 14px;border:1px solid var(--line);border-radius:999px;background:var(--panel);color:var(--ink);box-shadow:0 8px 24px #0006;font-size:13px;pointer-events:none}
</style>
