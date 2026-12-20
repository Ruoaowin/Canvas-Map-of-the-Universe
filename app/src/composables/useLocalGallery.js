import { ref, computed, shallowReactive, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { GALLERY_PAGE, CACHE_LIMIT, galleryWindow, createGalleryBudget, pageFor, assetUrl } from '../utils/galleryBudget.js'

// Probe at most one local video at once. Detach the decoder as soon as the poster is ready.
function poster(item, signal) {
  return new Promise((resolve,reject)=>{
    const video=document.createElement('video')
    let done=false
    const expire=setTimeout(()=>finish(null),6000)
    const cancel=()=>finish(null)
    function finish(blob) {
      if(done) return
      done=true;clearTimeout(expire);signal.removeEventListener('abort',cancel)
      video.onloadeddata=video.onerror=null
      video.removeAttribute('src');video.load()
      if(blob) resolve(blob)
      else reject(new Error('视频无封面'))
    }
    video.onloadeddata=()=>{
      try {
        const ratio=Math.min(1,360/video.videoWidth,320/video.videoHeight)
        const canvas=document.createElement('canvas')
        canvas.width=video.videoWidth*ratio;canvas.height=video.videoHeight*ratio
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height)
        canvas.toBlob(finish,'image/webp',.8)
      } catch { finish(null) }
    }
    video.onerror=cancel; video.muted=true; video.preload='auto'
    signal.addEventListener('abort',cancel,{once:true});video.src=assetUrl(item)
  })
}

async function loadThumb(item,signal) {
  let blob
  if(item.kind==='video') blob=await poster(item,signal)
  else {
    const r=await fetch(assetUrl(item)+'/thumbnail',{signal})
    if(!r.ok) throw new Error('缩略图不可用')
    blob=await r.blob()
  }
  signal.throwIfAborted()
  const url=URL.createObjectURL(blob)
  try {
    const image=new Image();image.src=url
    await image.decode()
    signal.throwIfAborted()
    return url
  } catch (e) { URL.revokeObjectURL(url);throw e }
}

export function useLocalGallery() {
  const viewport=ref(null), total=ref(0),loading=ref(true),error=ref('')
  const kind=ref('all'), order=ref('newest'), text=ref(''), query=ref(''), compact=ref(false)
  const width=ref(0),height=ref(0),top=ref(0),direction=ref(1),speed=ref(0),paused=ref(false)
  const index=ref(-1), active=ref(0)
  const pages=shallowReactive(new Map()), images=shallowReactive(new Map())
  const requests=new Map(), running=new Map(), lru=new Map()
  const budget=createGalleryBudget(navigator.hardwareConcurrency||4,navigator.deviceMemory||4)
  const policy=ref(budget.policy())
  const layout=computed(()=>galleryWindow(total.value,width.value,height.value,top.value,compact.value?116:158,policy.value.buffer,direction.value))
  const itemAt=i=>pages.get(pageFor(i))?.[i%GALLERY_PAGE]
  const current=computed(()=>index.value<0?null:itemAt(index.value))
  const tiles=computed(()=>{
    const {start,end,visibleStart,visibleEnd}=layout.value
    return Array.from({length:Math.max(0,end-start)},(_,k)=>{
      const i=start+k
      return {i,item:itemAt(i),distance:Math.max(0,visibleStart-i,i-visibleEnd+1)}
    })
  })
  let generation=0,disposed=false,observer,settle,searchTimer,frame,monitor,lastFrame=0,frameGap=0,lastScroll=0,lastY=0
  function setPolicy() {
    const next=budget.policy(speed.value)
    if(next.parallel!==policy.value.parallel || next.buffer!==policy.value.buffer) policy.value=next
  }
  function observeFrame(t) {
    if(lastFrame) frameGap=Math.max(frameGap,t-lastFrame)
    lastFrame=t
    if(running.size) monitor=requestAnimationFrame(observeFrame)
    else {monitor=0;lastFrame=0;frameGap=0}
  }
  function release(id) {
    const url=images.get(id)
    if(url) URL.revokeObjectURL(url)
    lru.delete(id);images.delete(id)
  }
  function trim() {
    const visible=new Set(tiles.value.map(t=>t.item?.id))
    for(const id of lru.keys()) {
      if(lru.size<=CACHE_LIMIT) break
      if(!visible.has(id)) release(id)
    }
  }
  function start(item) {
    const id=item.id, ctrl=new AbortController(), start=performance.now()
    running.set(id,{ctrl,video:item.kind==='video'})
    if(!monitor) monitor=requestAnimationFrame(observeFrame)
    loadThumb(item,ctrl.signal).then(url=>{
      if(ctrl.signal.aborted || disposed) return URL.revokeObjectURL(url)
      images.set(id,url); lru.set(id,true); trim()
      budget.sample(performance.now()-start,frameGap); frameGap=0
    }).catch(()=>{
      if(ctrl.signal.aborted || disposed) return
      images.set(id,null);lru.set(id,true);trim();budget.sample(0,0,true)
    }).finally(()=>{
      running.delete(id)
      if(!disposed) {setPolicy();pump()}
    })
  }
  function pump() {
    if(disposed || paused.value || index.value>=0 || document.hidden || !policy.value.parallel || !height.value || error.value) return
    let videoBusy=[...running.values()].some(task=>task.video)
    const work=tiles.value.filter(t=>t.item && !images.has(t.item.id) && !running.has(t.item.id))
    work.sort((a,b)=>a.distance-b.distance || (a.i-b.i)*direction.value)
    for(const {item,distance} of work) {
      if(running.size>=policy.value.parallel) break
      if(item.kind==='video') {
        if(videoBusy || distance || speed.value>.12) continue
        videoBusy=true
      }
      start(item)
    }
  }
  function abortObsolete() {
    const ids=new Set(tiles.value.map(t=>t.item?.id))
    for(const [id,{ctrl}] of running) if(paused.value || document.hidden || index.value>=0 || !ids.has(id)) ctrl.abort()
    for(const id of ids) if(lru.delete(id)) lru.set(id,true)
  }
  async function readPage(offset, signal) {
    const params = new URLSearchParams({ kind:kind.value, order:order.value, q:query.value, limit:String(GALLERY_PAGE), offset:String(offset) })
    const response = await fetch('/api/canvas/images/gallery?' + params, { signal, cache:'no-store' })
    if (!response.ok) throw Error('读取本机图库失败，请重试。')
    return response.json()
  }
  // Read all needed metadata, including rows outside the virtual window, without loading thumbnails.
  async function selectRange(start, end, signal, includes = () => true) {
    const epoch = generation, count = total.value, result = new Map()
    const first = Math.max(0, start), last = Math.min(end, count - 1)
    for (let p = pageFor(first); p <= pageFor(last) && last >= first; p++) {
      signal.throwIfAborted()
      const offset = p * GALLERY_PAGE
      const items = pages.get(p)
      const data = items ? { items, offset, total: count } : await readPage(offset, signal)
      if (disposed || epoch !== generation || data.total !== count || data.offset !== offset || data.items.length !== Math.min(GALLERY_PAGE, count - offset)) {
        throw Error('图库已变化，请刷新后重新选择。')
      }
      const limit = Math.min(last + 1 - offset, data.items.length)
      for (let i = Math.max(0, first - offset); i < limit; i++) {
        const item = data.items[i]
        if (includes(offset + i)) result.set(item.id, item)
      }
    }
    signal.throwIfAborted()
    return result
  }
  const selectAll = signal => selectRange(0, total.value - 1, signal)
  async function getPage(p) {
    if(p<0 || disposed) return
    if(pages.has(p)) return pages.get(p)
    if(requests.has(p)) return requests.get(p).promise
    const ctrl=new AbortController(), epoch=generation
    const promise=(async()=>{
      try {
        const data=await readPage(p*GALLERY_PAGE,ctrl.signal)
        if(disposed || epoch!==generation || ctrl.signal.aborted) return
        total.value=data.total;pages.set(p,data.items);error.value=''
        if(pages.size>5) {
          const farthest=[...pages.keys()].sort((a,b)=>Math.abs(b-p)-Math.abs(a-p))[0]
          pages.delete(farthest)
        }
        return data.items
      } catch(err) {
        if(!ctrl.signal.aborted && !disposed && epoch===generation) error.value=err.message || '本机图库读取失败。'
      } finally {
        if(requests.get(p)?.ctrl===ctrl) requests.delete(p)
        if(!disposed && epoch===generation && !ctrl.signal.aborted) loading.value=false
      }
    })()
    requests.set(p,{ctrl,promise});return promise
  }
  function sync() {
    if(disposed) return
    abortObsolete()
    if(index.value>=0 || paused.value || document.hidden || loading.value || error.value) return
    const {start,end,visibleStart,visibleEnd}=layout.value
    const wanted=new Set()
    // Keep tile metadata live while edge scrolling; the budget still pauses thumbnail decoding.
    for(let i=pageFor(start);i<=pageFor(end-1);i++) wanted.add(i)
    for(const [p,job] of requests) if(!wanted.has(p)) {job.ctrl.abort();requests.delete(p)}
    for(const p of wanted) void getPage(p)
    if(active.value<visibleStart || active.value>=visibleEnd) active.value=visibleStart
    pump()
  }
  watch([tiles,policy,paused,index,loading],sync,{flush:'post'})
  function scroll() {
    if(frame) return
    frame=requestAnimationFrame(t=>{
      frame=0
      if(!viewport.value) return
      const y=viewport.value.scrollTop,dy=y-lastY
      if(dy) direction.value=dy>0?1:-1
      speed.value=Math.abs(dy)/Math.max(12,Math.min(50,t-lastScroll))
      top.value=lastY=y;lastScroll=t;setPolicy();sync()
      clearTimeout(settle)
      settle=setTimeout(()=>{speed.value=0;setPolicy();sync()},110)
    })
  }
  function invalidate() {
    generation++
    for(const {ctrl} of requests.values()) ctrl.abort()
    requests.clear();pages.clear()
    for(const {ctrl} of running.values()) ctrl.abort()
  }
  function refresh(clear=false) {
    invalidate()
    if(clear) for(const id of lru.keys()) release(id)
    loading.value=true; error.value='';index.value=-1;active.value=0;top.value=lastY=0
    speed.value=0; direction.value=1;setPolicy();total.value=0
    if(viewport.value) viewport.value.scrollTop=0
    return getPage(0)
  }
  watch([kind,order,query],()=>refresh())
  watch(text,value=>{
    clearTimeout(searchTimer)
    if(value) searchTimer=setTimeout(()=>{query.value=value.trim()},190)
    else query.value=''
  })
  function position(i, focus=false) {
    const {columns,pitch}=layout.value,el=viewport.value
    if(!el) return
    const y=Math.floor(i/columns)*pitch
    if(y<el.scrollTop) el.scrollTop=y
    else if(y+pitch>el.scrollTop+el.clientHeight) el.scrollTop=y+pitch-el.clientHeight
    active.value=i;top.value=lastY=el.scrollTop
    if(focus) nextTick(()=>el.querySelector(`[data-tile="${i}"]`)?.focus({preventScroll:true}))
  }
  let navigation=0
  async function navigate(i,focus=false) {
    if(i<0 || i>=total.value) return
    const n=++navigation,epoch=generation
    if(!itemAt(i)) await getPage(pageFor(i))
    if(disposed || n!==navigation || generation!==epoch || !itemAt(i)) return
    if(!focus) index.value=i
    position(i,focus)
  }
  function close() {
    navigation++
    const i=index.value
    index.value=-1
    if(i>=0) position(i,true)
  }
  function updateItem(id, patch) {
    const key=String(id)
    for(const [p,items] of pages) {
      const at=items.findIndex(item=>String(item.id)===key)
      if(at<0) continue
      const next=items.slice()
      next[at]={...next[at],...patch}
      pages.set(p,next)
      return next[at]
    }
    return null
  }
  function gridKey(e,i) {
    const {columns}=layout.value
    const target={ArrowLeft:i-1,ArrowRight:i+1,ArrowDown:i+columns,ArrowUp:i-columns,Home:0,End:total.value-1}[e.key]
    if(target==null) return
    e.preventDefault();navigate(Math.max(0,Math.min(total.value-1,target)),true)
  }
  function measure() {
    if(!viewport.value) return
    const first=layout.value.visibleStart
    width.value=viewport.value.clientWidth;height.value=viewport.value.clientHeight
    if(first && index.value<0) nextTick(()=>position(first))
    sync()
  }
  watch(compact,()=>{
    const i=active.value
    nextTick(()=>position(i))
  })
  onMounted(()=>{
    observer=new ResizeObserver(measure);observer.observe(viewport.value);measure()
    document.addEventListener('visibilitychange',sync);refresh()
  })
  onBeforeUnmount(()=>{
    disposed=true;invalidate();observer?.disconnect();document.removeEventListener('visibilitychange',sync)
    cancelAnimationFrame(frame);cancelAnimationFrame(monitor);clearTimeout(settle);clearTimeout(searchTimer)
    for(const id of lru.keys()) release(id)
  })
  return {viewport,total,loading,error,kind,order,text,query,compact,paused,layout,tiles,images,index,active,current,policy,refresh,scroll,gridKey,navigate,close,selectAll,selectRange,updateItem}
}
