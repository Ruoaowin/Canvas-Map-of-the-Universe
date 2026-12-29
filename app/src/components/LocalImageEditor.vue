<template>
  <Teleport to="body">
    <dialog ref="dlg" class="raster" aria-label="本地编辑" @cancel.prevent="leave" @keydown.stop="key" @pointerdown.stop @wheel.stop>
      <header :inert="confirming"><strong>本地编辑</strong><small v-if="state">原件 #{{String(state.number).padStart(4,'0')}}　/　{{state.version ? '版本 '+state.version : '未编辑'}}</small>
        <span class="grow"/><button data-edit="cancel" :disabled="busy" @click="leave">取消</button>
        <button class="primary" data-edit="save" :disabled="busy || !state || state.preview || (!state.undo && !state.imported)" @click="run('save')">保存到画布</button></header>
      <main v-if="state" :inert="confirming">
        <section class="workspace">
          <div class="edit-tools" role="group" aria-label="图片编辑工具">
            <div class="tool-set" v-for="(set,index) in toolGroups" :key="index">
              <button v-for="tool in set" :key="tool.id" :data-edit="tool.id" :aria-label="tool.label" :aria-pressed="tool.mode ? state.tool===tool.command : undefined" :title="toolTitle(tool)" :disabled="!can(tool.precondition || tool.command)" @click="cmd(tool.command)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="tool.path"/></svg><span>{{tool.label}}</span>
              </button>
            </div>
            <div class="tool-set">
              <input type="color" v-model="paint" aria-label="铅笔和填充颜色" title="铅笔和填充颜色" :disabled="busy||state.preview" />
              <button data-edit="fill" :disabled="!can('vel.fillPixels')" :title="state.selection?'填充选区':'填充整个当前层'" @click="cmd('vel.fillPixels',{color:paintRGB()})"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 13 9-9 8 8-9 9zM6 2l7 7M4 13h14M21 16s-2 2-2 3a2 2 0 0 0 4 0c0-1-2-3-2-3Z"/></svg>{{state.selection?'填充选区':'填充'}}</button>
            </div>
            <div class="tool-set">
              <button v-if="!state.preview" data-edit="preview" :disabled="!can('image.adjustments.invert')" @click="run('preview')" title="反相预览 · Ctrl + I 直接应用"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor"/></svg>反相</button>
              <template v-else><button data-edit="revert" :disabled="busy" @click="run('revert')">取消预览</button><button class="primary" data-edit="apply" :disabled="busy" @click="run('apply')">应用</button></template>
            </div>
            <button class="fit" :disabled="busy" @click="actual=!actual">{{actual?'适合窗口':'100%'}}</button>
          </div>
          <div class="board" ref="board"><div class="paper" :class="{actual}" :style="imageSize" @pointerdown="begin" @pointermove="track" @pointerup="finish" @pointercancel="gesture=null"><img :src="url" draggable="false" alt="本地编辑预览"/><span v-if="gesture && state.tool.endsWith('rectMarquee')" class="rubber" :style="rubber"/></div></div>
          <footer>{{state.width}} × {{state.height}} px <span class="grow"/>{{state.selection?'已有选区 · 填充仅作用于选区':state.tool.endsWith('pencil')?'铅笔 · 1 px':'拖动建立矩形选区'}}<span class="grow"/>{{state.preview?'预览中 · 尚未应用':`历史 ${state.undo} / ${state.undo+state.redo}`}}</footer>
        </section>
        <aside><h3>图层 <small>{{state.count}} / 4</small>
          <span class="order-tools"><button v-for="item in orderTools" :key="item.id" :data-edit="item.id" :aria-label="item.label" :title="item.label" :disabled="!can(item.command)" @click="cmd(item.command)"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.path"/></svg></button></span>
          </h3>
          <div v-for="i in layers" :key="i" class="layer" :class="{on:state.active===i}">
            <button class="wide" :data-edit="'layer'+i" :disabled="busy || state.preview" @click="run('layer'+i)"><span class="name">{{state.layers[i].name}}</span> <small>{{visible(i)?'显示':'隐藏'}}</small></button>
          </div>
          <div class="layer-tools" role="group" aria-label="图层操作">
            <button data-edit="duplicate" :disabled="!can('layer.duplicate')" aria-label="复制图层" title="复制图层 · Ctrl+J" @click="run('duplicate')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2m6-1h7m-3.5-3.5v7"/></svg></button>
            <button data-edit="toggle" :disabled="!can('layer.setProps')" :aria-label="visible(state.active)?'隐藏图层':'显示图层'" :title="visible(state.active)?'隐藏图层':'显示图层'" @click="run('toggle')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12Q12-3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path v-if="!visible(state.active)" d="M3 3l18 18"/></svg></button>
            <label title="不透明度"><input aria-label="图层不透明度" type="number" min="0" max="100" step="1" :disabled="busy||state.preview" :value="Math.round(active.opacity*100)" @keydown.enter.prevent="$event.target.blur()" @change="opacity" />%</label>
            <button v-for="n in [50,100]" :key="n" :data-edit="'opacity'+n" :aria-label="`不透明度 ${n}%`" :aria-pressed="Math.round(active.opacity*100)===n" @click="run('opacity',n)" :disabled="busy||state.preview">{{n}}%</button>
          </div>
          <div class="blend-tools" role="group" aria-label="混合与蒙版">
            <select aria-label="混合模式" :value="active.blend==='multiply'?'Multiply':'Normal'" :disabled="!can('layer.setProps')" @change="cmd('layer.setProps',{blend:$event.target.value})"><option value="Normal">正常</option><option value="Multiply">正片叠底</option></select>
            <button v-if="active.mask" data-edit="mask" :disabled="!can('layer.layerMask.enabled')" @click="cmd('layer.layerMask.enabled')">{{active.mask.enabled?'停用蒙版':'启用蒙版'}}</button>
            <button v-else data-edit="mask" title="先建立选区，再创建蒙版" :disabled="!can('layer.layerMask.revealSelection')" @click="cmd('layer.layerMask.revealSelection')">选区蒙版</button>
            <template v-if="active.mask"><button class="mask-color" v-for="(label,k) in {black:'黑',gray:'灰',white:'白'}" :key="k" :aria-label="`用${label}色填充蒙版`" :title="`用${label}色填充蒙版`" :style="{'--swatch':k}" :disabled="!can('edit.fill')" @click="cmd('edit.fill',{target:'mask',contents:k})"></button></template>
          </div>
          <hr/><button class="wide" @click="run('import')" :disabled="busy||state.preview||state.undo>0||state.redo>0||state.imported">打开 .pcraft 作为新版本</button>
          <details><summary>命令菜单</summary><button v-for="item in menu" :key="item.id" class="wide" :title="item.disabledReason||item.params" :disabled="!can(item.id)" @click="cmd(item.id)">{{item.menu.join(' / ')}} · {{item.label}}</button></details>
          <p>{{state.format==='velr'?'旧版 VELR · 保存将新建 PCraft，旧版不变。':state.format==='pcraft'?'PCraft v1 · RGB 8 位':'本地原件 · 8 位'}}</p>
          <p>保存会创建新素材和分层版本，保留原件与节点连线。</p></aside>
      </main>
      <div v-else class="blank">{{error || '正在读取原件…'}}</div>
      <div v-if="error && state" role="alert" class="error">{{error}}</div>
      <div v-if="confirming" class="confirm"><b>放弃未保存的编辑？</b><p>已保存的版本和原图不会改变。</p><button data-edit="stay" @click="confirming=false">继续编辑</button> <button data-edit="discard" @click="run('cancel')">放弃编辑</button></div>
    </dialog>
  </Teleport>
</template>
<script setup>
import {ref, shallowRef, computed, nextTick, onMounted, onUnmounted, watch} from 'vue'
const board=ref(null), viewport=ref([0,0,1])
const observer=new ResizeObserver(([entry])=>{viewport.value=[entry.contentRect.width,entry.contentRect.height,window.devicePixelRatio]})
watch(board,el=>{observer.disconnect();if(el)observer.observe(el)})
onUnmounted(()=>observer.disconnect())
const imageSize=computed(()=>{
 const [w,h,dpi]=viewport.value, {width,height}=state.value
 const scale=actual.value?1/dpi:Math.min(w/width,h/height)
 return {width:width*scale+'px',height:height*scale+'px'}
})
const props=defineProps({target:Object}), emit=defineEmits(['close','saved'])
const dlg=ref(null),state=shallowRef(null),url=ref(''),busy=ref(false),actual=ref(false),error=ref(''),confirming=ref(false)
const layers=computed(()=>Array.from({length:state.value.count},(_,i)=>state.value.count-i-1))
const paint=ref('#ff3c28')
const paintRGB=()=>paint.value.slice(1).match(/../g).map(x=>parseInt(x,16))
const toolGroups=[
  [
    {id:'undo',label:'撤销',command:'edit.undo',shortcut:'Ctrl+Z',path:'M9 5 3 11l6 6M4 11h9a7 7 0 0 1 7 7'},
    {id:'redo',label:'重做',command:'edit.redo',shortcut:'Ctrl+Shift+Z / Ctrl+Y',path:'M15 5l6 6-6 6M20 11h-9a7 7 0 0 0-7 7'},
  ],[
    {id:'rect',label:'矩形选区',command:'tools.select.rectMarquee',mode:true,shortcut:'M',path:'M3 8V4h4m4 0h2m4 0h4v4m0 4v1m0 4v3h-4m-4 0h-2m-4 0H3v-3m0-4v-1'},
    {id:'pencil',label:'铅笔',command:'tools.select.pencil',precondition:'vel.pencil',mode:true,shortcut:'B',path:'M4 15 16 3l5 5L9 20l-6 1zM13 6l5 5M4 15l5 5'},
  ],[
    {id:'all',label:'全选',command:'select.all',shortcut:'Ctrl+A',path:'M3 3h18v18H3zM7 7h10v10H7z'},
    {id:'inverse',label:'反选',command:'select.inverse',shortcut:'Ctrl+Shift+I',path:'M3 3h18v18H3zM3 10l7-7M14 21l7-7M7 17 17 7M7 12v5h5M12 7h5v5'},
    {id:'deselect',label:'取消选区',command:'select.deselect',shortcut:'Ctrl+D',path:'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M8 8l8 8m0-8-8 8'},
  ],
]
const orderTools=[
  {id:'up',label:'上移一层',command:'layer.arrange.bringForward',path:'M5 10l7-7 7 7M12 3v17'},
  {id:'down',label:'下移一层',command:'layer.arrange.sendBackward',path:'M5 14l7 7 7-7M12 3v17'},
]
const visible=i=>!!(state.value.visible & (1<<i))
let off,closed=false
function opacity(e){
 const n=e.target.valueAsNumber
 if(!Number.isInteger(n)||n<0||n>100){e.target.value=Math.round(state.value.layers[state.value.active].opacity*100);error.value='请输入 0–100 的整数';return}
 run('opacity',n)
}
const active=computed(()=>state.value.layers[state.value.active])
const menu=computed(()=>state.value.commands.filter(x=>x.menu.length&&x.params==='{}'))
const commandState=computed(()=>new Map((state.value?.commands||[]).map(command=>[command.id,command])))
const can=id=>!busy.value&&commandState.value.get(id)?.enabled===true
const toolTitle=tool=>[tool.label,tool.shortcut,commandState.value.get(tool.precondition||tool.command)?.disabledReason].filter(Boolean).join(' · ')
const cmd=(id,params={})=>run('command',{id,params})
const gesture=ref(null)
function pixel(e){const r=e.currentTarget.getBoundingClientRect();const {width,height}=state.value;return {x:Math.max(0,Math.min(width-1,Math.floor((e.clientX-r.left)*width/r.width))),y:Math.max(0,Math.min(height-1,Math.floor((e.clientY-r.top)*height/r.height)))}}
function begin(e){if(e.button!==0||busy.value||state.value.preview||gesture.value||(state.value.tool.endsWith('pencil')&&!can('vel.pencil')))return;e.currentTarget.setPointerCapture(e.pointerId);gesture.value={id:e.pointerId,pts:[pixel(e)]}}
function track(e){const g=gesture.value;if(g?.id!==e.pointerId)return;if(g.pts.length>510)g.pts.pop();g.pts.push(pixel(e))}
function area(){const pts=gesture.value.pts,a=pts[0],b=pts.at(-1);return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x)+1,height:Math.abs(a.y-b.y)+1}}
const rubber=computed(()=>{const {x,y,width,height}=area(),w=state.value.width,h=state.value.height;return {left:100*x/w+'%',top:100*y/h+'%',width:100*width/w+'%',height:100*height/h+'%'}})
function finish(e){if(gesture.value?.id!==e.pointerId)return;track(e);const points=gesture.value.pts.map(({x,y})=>({x,y})),rect=area();gesture.value=null;if(state.value.tool.endsWith('pencil'))cmd('vel.pencil',{points,color:paintRGB()});else cmd('select.rect',rect)}
async function run(action,value){
  if(busy.value)return
  const focused=dlg.value?.contains(document.activeElement)?document.activeElement:null
 busy.value=true;error.value=''
 try{
  if(state.value){
   const id=({undo:'edit.undo',redo:'edit.redo',duplicate:'layer.duplicate',invert:'image.adjustments.invert',toggle:'layer.setProps',opacity:'layer.setProps'})[action]
   if(id){value={id,params:action==='opacity'?{opacity:value/100}:action==='toggle'?{visible:!visible(state.value.active)}:{}};action='command'}
   else if(/^layer[0-3]$/.test(action)){value={id:'layer.select',params:{layer:state.value.layers[Number(action.slice(-1))].id}};action='command'}
  }
  const request=action==='open'?{action,...props.target}:{action,session:state.value.session,value}
  const reply=await window.walangxDesktop.localEdit(request)
  if(reply.error)throw Error(reply.error)
  if(reply.saved || reply.cancelled){closed=true;reply.saved?emit('saved',reply.saved):emit('close');return}
  const next=URL.createObjectURL(new Blob([reply.png],{type:'image/png'}))
  if(url.value)URL.revokeObjectURL(url.value)
  url.value=next; state.value=reply
  }catch(e){error.value=e.message}finally{
    busy.value=false
    await nextTick()
    const dialog=dlg.value
    if(!closed&&dialog&&(!dialog.contains(document.activeElement)||document.activeElement===dialog)){
      const restore=focused?.isConnected&&!focused.matches(':disabled')?focused:null
      const previewButton=action==='preview'?'apply':['revert','apply'].includes(action)?'preview':null
      ;(restore||(previewButton&&dialog.querySelector(`[data-edit="${previewButton}"]:not(:disabled)`))||dialog).focus({preventScroll:true})
    }
  }
}
function leave(){if(busy.value)return;if(!state.value)return emit('close');if(state.value.undo||state.value.preview||state.value.imported)confirming.value=true;else run('cancel')}
function key(e){
 if(e.isComposing || e.repeat || busy.value)return
 if(e.key==='Escape'){e.preventDefault();if(confirming.value)confirming.value=false;else if(state.value?.preview)run('revert');else leave();return}
 if(!state.value||confirming.value||e.target.matches('input,textarea,select,[contenteditable]'))return
 if(state.value.preview && e.key==='Enter' && e.target===dlg.value){e.preventDefault();run('apply');return}
  if(e.altKey)return
  if(!(e.ctrlKey||e.metaKey)){
    const tool={KeyM:'rect',KeyB:'pencil'}[e.code]
    if(tool){e.preventDefault();dlg.value.querySelector(`[data-edit="${tool}"]`)?.click()}
    return
  }
 if(e.key.toLowerCase()==='i' && !e.shiftKey){e.preventDefault();if(can('image.adjustments.invert'))run('invert');return}
  const op=e.shiftKey?({KeyZ:'redo',KeyI:'inverse'})[e.code]:({KeyY:'redo',KeyZ:'undo',KeyJ:'duplicate',KeyS:'save',KeyA:'all',KeyD:'deselect'})[e.code]
 if(op){e.preventDefault();dlg.value.querySelector(`[data-edit="${op}"]`)?.click()}
}
onMounted(()=>{dlg.value.showModal();off=window.walangxDesktop.onEditorClose(leave);run('open')})
onUnmounted(()=>{off?.();if(url.value)URL.revokeObjectURL(url.value);if(!closed && state.value)void window.walangxDesktop.localEdit({action:'cancel',session:state.value.session})})
</script>
<style scoped>
.paper{position:relative;touch-action:none;cursor:crosshair;user-select:none}.rubber{box-sizing:border-box;pointer-events:none;position:absolute;border:1px dashed white;outline:1px dashed #222}summary{cursor:pointer;margin:12px 0}details button{margin-bottom:4px;text-align:left}
.name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;max-width:137px}aside input{width:72px;padding:7px 9px;color:inherit;background:#191c22;border:1px solid #59677d;border-radius:6px;margin:0 5px}
.raster{box-sizing:border-box;width:94vw;height:91vh;max-width:1650px;max-height:1150px;border:1px solid #414650;margin:auto;border-radius:16px;padding:0;color:#edf0f6;background:#202329;font:14px 'Microsoft YaHei UI',sans-serif;box-shadow:0 25px 100px #0008;overflow:hidden}.raster[open]{display:flex;flex-direction:column}.raster::backdrop{background:#0b0e17bb;backdrop-filter:blur(7px)}header,.bar,footer,h3,.wide{display:flex;align-items:center;gap:10px}.grow{flex:1}header{padding:14px 20px;border-bottom:1px solid #ffffff18}strong{font-size:17px}small,footer,p{color:#aeb6c4;font-size:12px}main{display:grid;grid-template-columns:minmax(0,1fr) 255px;min-height:0;flex:1}.workspace{display:flex;flex-direction:column;min-width:0;min-height:0}.bar,footer{padding:10px 14px}.board{flex:1;min-height:0;overflow:auto;background:#121419;display:flex;padding:28px}.paper{margin:auto;max-width:100%;max-height:100%;display:flex;background:repeating-conic-gradient(#9ca0a8 0 25%,#c4c7ce 0 50%) 50% / 20px 20px;box-shadow:0 6px 40px #0006}.paper.actual{max-width:none;max-height:none;flex:none}.paper img{width:100%;height:100%;max-width:100%;min-height:0;object-fit:contain;display:block}.raster:focus{outline:none}.raster button:focus-visible{outline:2px solid #9cbfff}.raster:has(.confirm) main,.raster:has(.confirm) header{pointer-events:none}.actual img{max-width:none}aside{padding:20px 16px;border-left:1px solid #ffffff18;overflow:auto}h3{font-size:13px;justify-content:space-between;margin:0 0 14px}hr{border:0;border-top:1px solid #ffffff18;margin:22px 0}.raster button{font:inherit;font-size:13px;color:inherit;background:#ffffff0d;border:1px solid #ffffff15;padding:8px 12px;cursor:pointer;border-radius:8px}.raster button:disabled{opacity:.45;cursor:default}.raster button:not(:disabled):hover{background:#ffffff24}.raster button.primary,.raster button.primary:hover{background:#416ad6}.wide{width:100%;justify-content:space-between}.layer{margin:4px 0}.layer.on button{background:#3b4864;border-color:#6688cc}aside .bar{padding:12px 0}aside p,.confirm p{line-height:1.75}.blank{margin:auto}.tip{color:#97b8ff}.error{padding:12px;background:#602c30}.confirm{position:absolute;inset:0;margin:auto;width:290px;height:fit-content;background:#292e38;border:1px solid #ffffff30;box-shadow:0 0 0 200vw #0009;border-radius:12px;padding:26px;z-index:2}
.raster main{grid-template-columns:minmax(0,1fr) 288px}
.raster aside{padding:14px;min-width:0;scrollbar-width:thin}
.raster h3{justify-content:flex-start;margin-bottom:9px}
.raster svg{width:17px;height:17px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.edit-tools,.tool-set,.order-tools,.layer-tools,.blend-tools,.layer-tools label{display:flex;align-items:center;gap:4px}
.edit-tools{padding:9px 12px;gap:9px;flex-wrap:wrap;border-bottom:1px solid #ffffff10;container-type:inline-size}
.tool-set+.tool-set{padding-left:9px;border-left:1px solid #ffffff24}
.raster :is(.edit-tools,.order-tools,.layer-tools,.blend-tools) button,.raster select{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:30px;padding:4px 7px;white-space:nowrap;border-radius:7px;font-size:12px}
.raster .tool-set button{height:34px;border-color:transparent;background:transparent}
.raster .tool-set button:hover:not(:disabled){background:#ffffff14}
.raster button[aria-pressed=true]{border-color:#6b99ff80;background:#345b9a70;color:#e4edff}
.raster .fit,.order-tools{margin-inline-start:auto}
.raster .edit-tools input[type=color]{cursor:pointer;width:30px;height:30px;border:1px solid #ffffff35;background:transparent;border-radius:7px;padding:3px}
.edit-tools input::-webkit-color-swatch-wrapper{padding:0}.edit-tools input::-webkit-color-swatch{border:none;border-radius:4px}
.layer-tools,.blend-tools{gap:4px;margin-top:10px;white-space:nowrap}
.raster .layer-tools button{flex:1;padding-inline:4px;min-width:28px}
.layer-tools label{font-size:12px;gap:1px;padding-right:5px;border-radius:6px;background:#141820;border:1px solid #ffffff26;color:#cbd6e7}
.raster .layer-tools input{box-sizing:border-box;margin:0;width:48px;height:28px;border:none;padding:2px 0 2px 3px;font:inherit;text-align:center;background:transparent}
.raster select{min-width:0;flex:1;border:1px solid #ffffff26;background:#171b22;color:inherit;padding-inline:5px}
.raster .blend-tools .mask-color{min-width:24px;padding:0;background:var(--swatch);min-height:24px;border:1px solid #ffffff40}
.raster .blend-tools .mask-color:hover{outline:1px solid #9abaff}
.raster :is(input,select):focus-visible{outline:2px solid #9cbfff;outline-offset:1px}
.raster hr{margin:15px 0}
@container(max-width:840px){.tool-set button span{display:none}.raster .tool-set button{padding-inline:6px}}
@media(max-width:760px){.raster main{grid-template-columns:1fr;grid-template-rows:minmax(210px,1fr) minmax(100px,34%);overflow:auto}.raster aside{border-left:0;border-top:1px solid #ffffff20}.raster header small,.raster footer .grow~.grow{display:none}.raster header,.raster footer{padding:8px;gap:4px}.raster .board{padding:10px}.raster .edit-tools{gap:4px;padding:6px}}
</style>
