import { reactive } from 'vue'
import { cues, synthesize, priority, soundGate } from './starlight.js'
import { openingTime, portalRate } from './portalScore.js'

const key='walangx:feedback-sound:v1'
const defaults={enabled:true,volume:60,importantOnly:false,launch:true,muted:[]}
export const soundGroups=[
  ['启动与界面',{launch:'秘境之门 · 启动',tap:'轻触',select:'选中',on:'开启',off:'关闭',open:'展开',close:'收起'}],
  ['画布编辑',{move:'落位',create:'新建',link:'连线',remove:'删除',undo:'撤销',redo:'重做'}],
  ['消息与任务',{send:'发送',reply:'回复',info:'提示',success:'成功',warning:'注意',error:'失败',cancel:'取消',complete:'完成'}],
]
const important=new Set(['complete','error','warning','reply','success'])
function read(){
  try {
    const saved=JSON.parse(localStorage.getItem(key))
    return {enabled:saved?.enabled!==false,importantOnly:saved?.importantOnly===true,launch:saved?.launch!==false,
      muted:Array.isArray(saved?.muted)?saved.muted.filter(id=>Object.hasOwn(cues,id)):[],
      volume:Number.isFinite(saved?.volume)?Math.min(100,Math.max(0,saved.volume)):defaults.volume}
  }catch{return {...defaults}}
}
export const soundSettings=reactive(read())
export const cueEnabled=id=>id==='launch'?soundSettings.launch:!soundSettings.muted.includes(id)
export const cueActive=id=>soundSettings.enabled && soundSettings.volume>0 && cueEnabled(id) && (!soundSettings.importantOnly || important.has(id))
export function toggleCues(ids,enabled){
  const muted=new Set(soundSettings.muted)
  for(const id of ids)if(Object.hasOwn(cues,id))enabled?muted.delete(id):muted.add(id)
  setSound({muted:[...muted],...(ids.includes('launch')?{launch:enabled}:{})})
}
export function resetSound(){silence();setSound({...defaults,muted:[]})}
export function stopSoundPreview(){silence()}
let ctx,master,installed=false,timer,pending='',allow=soundGate()
const cache=new Map(),voices=new Set()
// Keep zero silent; lift the first audible step without changing 60–100%.
export function feedbackGain(level){
  if(!(level>0))return 0
  const percent=level<60 ? 25+35*(Math.max(1,level)-1)/59 : Math.min(100,level)
  return percent/100*.72
}
const volume=()=>soundSettings.enabled ? feedbackGain(soundSettings.volume) : 0
function silence(){
  stopPortal()
  clearTimeout(timer);pending=''
  for(const voice of voices){try{voice.stop()}catch{}}
  voices.clear()
}
function unlock(){
  if(!installed || !volume() || document.hidden)return
  try{
    if(!ctx){
      const Audio=window.AudioContext || window.webkitAudioContext
      if(!Audio)return
      ctx=new Audio({latencyHint:'interactive'})
      master=ctx.createGain();master.gain.value=volume()
      if(ctx.createDynamicsCompressor){
        const limiter=ctx.createDynamicsCompressor()
        limiter.threshold.value=-4;limiter.knee.value=2;limiter.ratio.value=16;limiter.attack.value=.002;limiter.release.value=.12
        master.connect(limiter);limiter.connect(ctx.destination)
      }else master.connect(ctx.destination)
    }
    if(ctx.state==='suspended')ctx.resume().catch(()=>{})
  }catch{/* Audio is optional, including on devices with no output. */}
}
function play(name,preview=false){
  if(!ctx || !master || !volume() || document.hidden || (!preview && (!cueActive(name)||!allow(name,performance.now()))))return
  try{
    if(!cache.has(name)){
      const data=synthesize(name),buffer=ctx.createBuffer(2,data[0].length,24000)
      data.forEach((channel,i)=>buffer.copyToChannel(channel,i));cache.set(name,buffer)
    }
    if(voices.size>=4){const oldest=voices.values().next().value;voices.delete(oldest);oldest.stop()}
    const voice=ctx.createBufferSource();voice.buffer=cache.get(name);voice.connect(master)
    voice.onended=()=>{voices.delete(voice);voice.disconnect()}
    voice.start();voices.add(voice)
  }catch{/* Never block a canvas or chat action. */}
}
export function setSound(patch,preview=false){
  Object.assign(soundSettings,patch)
  soundSettings.volume=Math.max(0,Math.min(100,Number(soundSettings.volume)||0))
  try{localStorage.setItem(key,JSON.stringify(soundSettings))}catch{}
  if(!volume())silence()
  if(!soundSettings.launch || soundSettings.importantOnly)stopPortal()
  if(master)master.gain.setTargetAtTime(volume(),ctx.currentTime,.015)
  if(preview && cueActive('on'))previewSound('on')
}
export function previewSound(name='complete'){
  silence();unlock();if(Object.hasOwn(cues,name))play(name,true)
}
let portal=null,waitingForWindow=null
export function stopPortal(){
  if(waitingForWindow){document.removeEventListener('visibilitychange',waitingForWindow);waitingForWindow=null}
  const p=portal
  if(!p)return
  portal=null
  p.worker?.terminate();clearTimeout(p.timeout)
  ctx?.removeEventListener('statechange',p.schedule)
  const now=ctx?.currentTime||0
  p.gain.gain.setTargetAtTime(0,now,.014)
  for(const node of p.nodes)node?.stop(now+.08)
  setTimeout(()=>p.gain.disconnect(),100)
}
export function beginPortal(preview=false,started=performance.now()){
  stopPortal()
  if(!installed || !volume() || (!preview && (!soundSettings.launch || soundSettings.importantOnly)))return
  if(document.hidden){
    if(!preview){
      waitingForWindow=()=>{if(!document.hidden)beginPortal(false,started)}
      document.addEventListener('visibilitychange',waitingForWindow)
    }
    return
  }
  unlock()
  if(!ctx || !master)return
  try{
    const p={gain:ctx.createGain(),nodes:[],buffers:[],started,exitAt:preview?openingTime*1000:null}
    p.gain.connect(master)
    p.schedule=()=>{
      if(portal!==p || ctx.state!=='running' || document.hidden)return
      const elapsed=(performance.now()-p.started)/1000
      for(const i of [0,1]){
        if(!p.buffers[i] || p.nodes[i] || (i && p.exitAt===null))continue
        const offset=elapsed-(i?p.exitAt/1000:0)
        if(offset>(i ? .18 : .36))continue // Never replay an old launch on the first click.
        const node=ctx.createBufferSource();node.buffer=p.buffers[i];node.connect(p.gain)
        node.start(ctx.currentTime+Math.max(0,-offset),Math.max(0,offset));p.nodes[i]=node
      }
    }
    portal=p
    ctx.addEventListener('statechange',p.schedule)
    p.worker=new Worker(new URL('./portal.worker.js',import.meta.url),{type:'module'})
    p.worker.onmessage=({data:{exit,channels}})=>{
      if(portal!==p)return
      const buffer=ctx.createBuffer(2,channels[0].length,portalRate)
      channels.forEach((ch,i)=>buffer.copyToChannel(ch,i));p.buffers[Number(exit)]=buffer
      p.schedule();if(exit)p.worker.terminate()
    }
    p.worker.onerror=()=>{if(portal===p)stopPortal()}
    if(preview)p.timeout=setTimeout(()=>{if(portal===p)stopPortal()},4400)
  }catch{stopPortal()}
}
export function revealPortal(){
  if(waitingForWindow)stopPortal()
  const p=portal
  if(!p || p.exitAt!==null)return
  p.exitAt=performance.now()-p.started
  p.schedule();clearTimeout(p.timeout);p.timeout=setTimeout(()=>{if(portal===p)stopPortal()},2650)
}
// A business receipt takes precedence over the initiating click, regardless
// of whether the listener runs in the capture or bubble phase.
export function feedback(name){
  if(!installed || !ctx || !volume() || document.hidden || !Object.hasOwn(cues,name))return
  if(!cueActive(name))return
  if(pending){if(priority(name)>=priority(pending))pending=name;return}
  pending=name
  timer=setTimeout(()=>{const cue=pending;pending='';play(cue)},32)
}
export function installFeedback(){
  if(installed)return
  installed=true
  const controller=new AbortController(),options={capture:true,signal:controller.signal}
  const listen=(target,type,fn)=>target.addEventListener(type,fn,options)
  for(const type of ['pointerdown','keydown','touchend','click'])listen(document,type,e=>{if(e.isTrusted)unlock()})
  const ignore=e=>!e.isTrusted || e.target?.closest?.('[data-sound-ignore],:disabled,[aria-disabled="true"],audio,video,[contenteditable="true"]')
  listen(document,'click',e=>{
    if(ignore(e) || e.detail>1)return
    const el=e.target.closest?.('button,a[href],summary,[role="button"],[role="menuitem"],[role="tab"],[role="switch"],[role="option"],[data-card-id],input[type="submit"],input[type="button"]')
    if(!el || e.target.closest('input:not([type="button"]):not([type="submit"]),textarea,select'))return
    if(el.matches('summary'))feedback(el.parentElement.open?'close':'open')
    else if(el.matches('[role="tab"],[role="option"],button[aria-selected]'))feedback('select')
    else if(el.hasAttribute('aria-expanded'))feedback(el.getAttribute('aria-expanded')==='true'?'close':'open')
    else if(el.hasAttribute('aria-pressed') || el.matches('[role="switch"]'))feedback((el.getAttribute('aria-pressed')||el.getAttribute('aria-checked'))==='true'?'off':'on')
    else feedback(el.matches('[data-card-id],[role="tab"],[role="option"]')?'select':'tap')
  })
  listen(document,'change',e=>{
    if(ignore(e))return
    if(e.target.matches('input[type="radio"]'))feedback('select')
    else if(e.target.matches('input[type="checkbox"]'))feedback(e.target.checked?'on':'off')
    else if(e.target.matches('select,input[type="range"],input[type="color"]'))feedback('select')
    else if(e.target.type==='file' && e.target.files.length)feedback('create')
  })
  listen(document,'close',()=>feedback('close'))
  listen(document,'submit',()=>feedback('send'))
  listen(document,'visibilitychange',()=>{if(document.hidden)silence()})
  listen(window,'app-toast',e=>feedback(({success:'success',warning:'warning',warn:'warning',error:'error',danger:'error'})[e.detail?.type]||'info'))
  listen(window,'storage',e=>{if(e.key===key){Object.assign(soundSettings,read());if(!volume())silence();else if(!soundSettings.launch || soundSettings.importantOnly)stopPortal();if(master)master.gain.value=volume()}})
  return ()=>{installed=false;controller.abort();silence();cache.clear();ctx?.close().catch(()=>{});ctx=master=null;allow=soundGate()}
}
