// Development only. Run with the desktop Electron executable, a Vite dist directory,
// output JSON path and optional rounds/clicks. The fixture directory holds fixture.webm.
const { app, BrowserWindow, protocol, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const [build, output, rounds = '5', clicks = '100'] = process.argv.slice(2)
const profiling = process.argv.includes('--profile')
const rapid = process.argv.includes('--rapid')
const sustained = process.argv.includes('--sustained')
const verify = process.argv.includes('--verify')
const root = path.resolve(build), directory = path.dirname(path.resolve(output))
assert(!fs.existsSync(output), 'Choose a new result file')
app.setPath('userData', fs.mkdtempSync(path.join(directory, 'electron-')))
app.commandLine.appendSwitch('mute-audio')
protocol.registerSchemesAsPrivileged([{scheme:'velbench',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}])
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const report = {electron:process.versions.electron, build:path.basename(root), rounds:+rounds, clicks:+clicks, rapid, results:[]}
function sample(count){
  const mixed=count>70, nodes=[],links=[]
  for(let i=0;i<count;i++){
    const n={id:'qa'+i,kind:'prompt',cx:110+i%10*445,cy:200+Math.floor(i/10)*360,cw:360,ch:300,r:'4:3',o:i+1,promptText:'Card '+i,cnt:'1'}
    if(mixed && i%6===0){
      Object.assign(n,{kind:'image',assetId:'pic'+i,url:'/api/canvas/images/pic'+i+'/preview',_mime:'image/jpeg',_manualSize:true})
      if(i%12===0){n.resultStackId='stack'+i;n.resultStackOrder=1}
      else {n.resultStackId='stack'+(i-6);n.resultStackOrder=2;n.cx=nodes[i-6].cx;n.cy=nodes[i-6].cy}
    }else if(mixed && i%15===1){
      Object.assign(n,{kind:'video',assetId:'clip'+i,url:'/api/canvas/images/clip'+i,_mime:'video/webm',_manualSize:true})
    }else if(mixed && i>8 && i%3===2)n.kind='info'
    nodes.push(n)
    if(mixed && i>0 && links.length<200)links.push({id:'edge'+i,from:'qa'+(i-1),to:n.id,kind:'workflow',role:'workflow_dependency'})
  }
  return {id:'sample-'+count,name:'Isolated canvas',nodeCount:count,revision:1,document:{nodes,links,frames:[],groups:[],camera:{scale:.55,x:0,y:0}}}
}

// This runs only in the isolated test renderer. rAF records a DOM observation,
// not physical display latency. Tap, drag, pan and marquee never share samples.
function probe(){
  window.audit?.stop()
  const controller=new AbortController(), opts={capture:true,signal:controller.signal}
  const $=selector=>document.querySelector(selector),all=selector=>[...document.querySelectorAll(selector)]
  const world=$('.canvas-world'),rect=e=>e.getBoundingClientRect()
  const targets=all('.canvas-card.is-prompt').filter(el=>{
    const r=rect(el),x=Math.round(r.x+r.width*.47),y=Math.round(r.y+r.height*.22)
    return r.x>400&&r.y>144&&r.right<innerWidth-130&&r.bottom<innerHeight-150&&
      document.elementFromPoint(x,y)?.closest('.canvas-card')===el&&
      document.elementFromPoint(r.x-12,r.y-12)?.matches('.infinite-cv,.canvas-world,.canvas-links-layer')
  })
  if(targets.length<2)throw Error('Missing two accessible cards: '+JSON.stringify(all('.canvas-card').slice(0,7).map(e=>[e.dataset.cardId,rect(e)])))
  const points=targets.slice(0,2).map(el=>{const r=rect(el);return {id:el.dataset.cardId,x:Math.round(r.x+r.width*.47),y:Math.round(r.y+r.height*.22),left:Math.round(r.x),top:Math.round(r.y),right:Math.round(r.right),bottom:Math.round(r.bottom)}})
  const stats={mounted:all('.canvas-card').length,visible:all('.canvas-card').filter(el=>{const r=rect(el);return r.x<innerWidth&&r.y<innerHeight&&r.right>0&&r.bottom>0}).length,
    stacks:all('.canvas-result-stack-badge').length,images:all('.canvas-card-img').filter(e=>e.naturalWidth>0).length,videos:all('.canvas-card-video').filter(e=>e.readyState>0).length,links:all('[data-link-id]').length,
    select:[],clear:[],pan:[],drag:[],marquee:[],ends:[],firstPan:[],firstDrag:[],errors:[],wrongState:[],long:[],clickGaps:[],events:0,hit:[],heapBefore:performance.memory?.usedJSHeapSize,queue:[],dispatch:[],endByAction:[],dragAfterThreshold:[],inputToThreshold:[]}
  let phase='',expected=[],last=0,prevClick=0,down=0,first=0,startValue=''
  let sx=0,sy=0,threshold=0
  const ob=new PerformanceObserver(l=>stats.long.push(...l.getEntries().map(e=>e.duration)))
  ob.observe({type:'longtask'})
  function frame(){
    if(controller.signal.aborted)return
    const now=performance.now()
    if(down && phase && phase!=='click'){
      if(last)stats[phase].push(now-last)
      last=now
      if(first>0 && (phase==='pan'||phase==='drag')){
        const style=phase==='pan'?world.style:targets[0].style
        if(style.transform!==startValue){
          stats[phase==='pan'?'firstPan':'firstDrag'].push(now-first)
          if(phase==='drag'&&threshold){stats.dragAfterThreshold.push(now-threshold);stats.inputToThreshold.push(threshold-first)}
          first=-1
        }
      }
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  document.addEventListener('pointerdown',e=>{down=performance.now();last=0;first=0;sx=e.clientX;sy=e.clientY;threshold=0;startValue=(phase==='pan'?world:targets[0]).style.transform},opts)
  document.addEventListener('pointermove',e=>{
    if(down&&!first)first=performance.now()
    if(down&&!threshold&&Math.hypot(e.clientX-sx,e.clientY-sy)>=6)threshold=performance.now()
  },opts)
  let dispatched,expectedId
  window.addEventListener('pointerup',()=>{
    if(!phase || !dispatched)return
    stats.dispatch.push([phase,performance.now()-dispatched])
    if(phase==='click'){
      const id=expectedId
      queueMicrotask(()=>{
        const actual=$('.canvas-card.selected')?.dataset.cardId||''
        if(id!==actual)stats.wrongState.push({id,actual})
      })
    }
  },{signal:controller.signal})
  document.addEventListener('pointerup',e=>{
    down=0
    const start=performance.now(),action=phase
    if(!action)return
    stats.queue.push(start-e.timeStamp)
    dispatched=start
    const id=action==='click'?expected.shift():null
    expectedId=id
    if(action==='click'){if(prevClick)stats.clickGaps.push(start-prevClick);prevClick=start}
    stats.events++
    requestAnimationFrame(()=>{
      const dt=performance.now()-start
      if(action==='click'){
        const actual=$('.canvas-card.selected')?.dataset.cardId||''
        if(id!==actual)stats.errors.push({id,actual})
        stats[id?'select':'clear'].push(dt)
      }else{
        stats.ends.push(dt)
        stats.endByAction.push([action,dt])
        if(action==='marquee')stats.hit.push(all('.canvas-card.selected').length)
      }
    })
  },opts)
  window.audit={stop(){controller.abort();ob.disconnect()},begin(name,ids=[]){phase=name;expected=ids},result(){ob.disconnect();stats.heapAfter=performance.memory?.usedJSHeapSize;return stats}}
  return points
}

async function run(){
  const jpg=await require('sharp')({create:{width:1920,height:1080,channels:3,background:'#5683a8'}}).jpeg().toBuffer()
  const clip=fs.readFileSync(path.join(directory,'fixture.webm'))
  const ses=session.fromPartition('canvas-test')
  ses.webRequest.onErrorOccurred(details=>console.error(details.error,details.url.slice(0,100)))
  ses.webRequest.onBeforeRequest((details,done)=>done({cancel:!['velbench:','blob:','data:'].includes(new URL(details.url).protocol)}))
  let project, holdReceipt, releaseReceipt, putCount=0
  const json=value=>Response.json(value)
  ses.protocol.handle('velbench',async req=>{
    const url=new URL(req.url),name=url.pathname
    if(url.hostname!=='app')return new Response(null,{status:404})
    if(name==='/arch-preview'){
      const html=fs.readFileSync(path.join(root,'index.html'),'utf8').replace('<head>',`<head><script>const logStack=console.error.bind(console);console.error=(...args)=>logStack(...args.map(a=>a?.stack||a));window.walangxDesktop={};window.__WALANGX_VEL_LAUNCH__=true;localStorage.setItem('preview_canvas_grid_snap','0');localStorage.setItem('walangx:feedback-sound:v1','{"enabled":false}')</script>`)
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8'}})
    }
    if(name==='/auth/me')return json({id:'desktop',name:'Canvas QA'})
    if(name==='/api/desktop/prompts')return json({total:0,items:[],sources:[],tags:[],page:1,pageSize:20})
    if(name==='/api/canvas/projects')return json({projects:[{id:project.id,name:project.name,nodeCount:project.nodeCount}]})
    if(name==='/api/canvas/projects/'+project.id+'/document' && req.method==='PUT'){
      project.document=(await req.json()).document;project.revision++
      putCount++
      if(holdReceipt){
        holdReceipt=false
        await new Promise(resolve=>{releaseReceipt=resolve})
        return Response.json({code:'REVISION_CONFLICT',currentRevision:project.revision},{status:409})
      }
      return json({project:{id:project.id,name:project.name,revision:project.revision}})
    }
    if(name==='/api/canvas/projects/'+project.id)return json({project})
    if(name.startsWith('/api/canvas/images/')&&req.method==='GET'){
      const video=name.includes('/clip'),buf=video?clip:jpg
      return new Response(buf,{headers:{'Content-Type':video?'video/webm':'image/jpeg','Content-Length':String(buf.length)}})
    }
    if(name.startsWith('/api/desktop/')||name.startsWith('/auth/'))return json({})
    if(name.startsWith('/api/'))return Response.json({error:'fixture: no data'},{status:404})
    const file=path.resolve(root,'.'+name)
    if(!file.startsWith(root+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return new Response(null,{status:404})
    const mime={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}
    const body=file.endsWith('.css') ? fs.readFileSync(file,'utf8').replace(/@import\s+"https:[^"]+";/g,'') : fs.readFileSync(file)
    return new Response(body,{headers:{'Content-Type':mime[path.extname(file)]||'application/octet-stream'}})
  })
  const win=new BrowserWindow({show:false,width:1760,height:990,useContentSize:true,webPreferences:{session:ses,offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true,nodeIntegration:false}})
  const wc=win.webContents,js=s=>wc.executeJavaScript(s)
  async function metrics(){
    const {metrics}=await wc.debugger.sendCommand('Performance.getMetrics')
    return Object.fromEntries(metrics.filter(v=>v.name.endsWith('Duration')||['LayoutCount','RecalcStyleCount'].includes(v.name)).map(v=>[v.name,v.value]))
  }
  wc.setFrameRate(60)
  let paints=0
  wc.on('paint',()=>paints++)
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  wc.on('console-message',details=>{if(details.level==='error')console.error(String(details.message).slice(0,350))})
  const mouse=(type,x,y,button='left')=>wc.sendInputEvent({type,x:Math.round(x),y:Math.round(y),button,clickCount:1,modifiers:type==='mouseMove'?[button+'Button']:[]})
  const click=async(x,y,i)=>{
    mouse('mouseDown',x,y);await pause(rapid?10+i%3:14+i%4*3)
    mouse('mouseUp',x,y);await pause(rapid?39+i%3:63+i%3*7)
  }
  const drag=async(x,y,dx,dy,button)=>{
    mouse('mouseDown',x,y,button);await pause(18)
    for(let i=1;i<=22;i++){const t=i/22,u=t*t*(3-2*t);mouse('mouseMove',x+dx*u,y+dy*u+3*Math.sin(Math.PI*t),button);await pause(8+i%3)}
    mouse('mouseUp',x+dx,y+dy,button);await pause(116)
  }
  async function checkInteractions(a,b,emptyX,emptyY){
    // A hidden window has no system focus: emulate document focus only in
    // this test renderer so the real native textarea emits focus and blur.
    if(!wc.debugger.isAttached())wc.debugger.attach()
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
    const wait=async (predicate,message)=>{
      const deadline=Date.now()+6000
      while(Date.now()<deadline){if(await predicate())return;await pause(35)}
      throw Error(message)
    }
    const pos=id=>js(`(()=>{const e=document.querySelector('[data-card-id="${id}"]');return [e.style.left,e.style.top,e.style.transform]})()`)
    const selected=()=>js(`Array.from(document.querySelectorAll('.canvas-card.selected'),el=>el.dataset.cardId)`)
    const undo=async (shift=false)=>{
      await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,shiftKey:${shift},bubbles:true,cancelable:true}))`)
      await pause(75)
    }
    const before=await pos(a.id)
    await js(`window.inputTrace=[];for(const type of ['pointerdown','pointerup','pointercancel','gotpointercapture','lostpointercapture','blur','pointermove'])document.addEventListener(type,e=>{if(type==='pointerdown')window.testPointer=e.pointerId;const c=e.target.closest?.('.canvas-card');inputTrace.push([type,e.clientX,e.clientY,c?.dataset.cardId,e.target.className,c?.style.transform])},true)`)
    for(const travel of [0,28]){
      mouse('mouseDown',a.x,a.y);await pause(50)
      if(travel){mouse('mouseMove',a.x+travel,a.y+6);await pause(100);assert.notEqual((await pos(a.id))[2],'')}
      await js(`document.querySelector('.infinite-cv').dispatchEvent(new PointerEvent('pointercancel',{pointerId:window.testPointer,pointerType:'mouse',bubbles:true}))`)
      mouse('mouseUp',a.x+travel,a.y+6);await pause(90)
      assert.deepEqual(await pos(a.id),before,'cancel restores transform')
      assert.deepEqual(await selected(),[],'cancel does not select')
    }
    await click(a.x,a.y,0)
    for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,x:b.x,y:b.y,button:'left',modifiers:['shift'],clickCount:1})
    await pause(100);assert.equal((await selected()).length,2,'shift selection')
    await click(emptyX,emptyY,0);assert.deepEqual(await selected(),[])
    await drag(a.x,a.y,26,18)
    const moved=await pos(a.id);assert.notDeepEqual(moved,before,'drag committed')
    await undo();assert.deepEqual(await pos(a.id),before,'undo')
    await undo(true);assert.deepEqual(await pos(a.id),moved,'redo')
    const editor=`document.querySelector('[data-card-id="${a.id}"] .prompt-card-editor')`
    await js(`${editor}.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`)
    await wait(()=>js(`document.activeElement.matches('textarea.prompt-card-ta')`),'editor not focused')
    await js(`(()=>{const t=document.activeElement;t.value='QA 中文编辑';t.dispatchEvent(new Event('input',{bubbles:true}));t.blur()})()`)
    await wait(()=>js(`${editor}.innerText.includes('QA 中文编辑')`),'editor lost changes')
    await click(emptyX,emptyY,0)
    await wait(()=>project.document.nodes.find(n=>n.id===a.id)?.promptText==='QA 中文编辑','edit not saved')
    const first=putCount
    holdReceipt=true
    const dragEditor=async(dx,dy)=>{
      const [cx,cy,hit]=await js(`(()=>{window.inputTrace=[];const el=${editor}; const r=el.getBoundingClientRect(),x=Math.round(r.x+r.width*.5),y=Math.round(r.y+r.height*.4);return [x,y,document.elementFromPoint(x,y).closest('.canvas-card')?.dataset.cardId]})()`)
      assert.equal(hit,a.id)
      wc.sendInputEvent({type:'mouseMove',x:cx,y:cy})
      await pause(35)
      await drag(cx,cy,dx,dy)
    }
    const origin=await pos(a.id)
    await dragEditor(32,14)
    assert.notDeepEqual(await pos(a.id),origin,'first edit must move the card: '+await js('JSON.stringify(window.inputTrace)'))
    await wait(()=>releaseReceipt,'mock conflict not reached')
    await dragEditor(-32,-14)
    const final=await pos(a.id)
    const sent=project.document.nodes.find(n=>n.id===a.id).cx
    assert.notEqual(final[0],sent+'px','second edit while saving must change position: '+await js('JSON.stringify(window.inputTrace)'))
    releaseReceipt()
    await wait(()=>putCount>=first+2,'second PUT missing after 409: '+JSON.stringify([sent,final]))
    const stored=project.document.nodes.find(n=>n.id===a.id)
    assert.equal(stored.cx+'px',final[0]);assert.equal(stored.cy+'px',final[1])
    await win.loadURL('velbench://app/arch-preview?section=workspace')
    await wait(()=>js(`!!document.querySelector('.enter-done [data-card-id="${a.id}"]')`),'reload missing')
    assert.deepEqual(await pos(a.id),final,'reopened coordinates')
    assert.equal(await js(`${editor}.innerText.includes('QA 中文编辑')`),true,'reopened prompt')
    console.log('PASS: cancel, shift, clear, drag, undo/redo, edit, concurrent 409, persisted reload',putCount,'PUTs')
    const title=await js(`document.querySelector('.prompt-card-editor').getAttribute('aria-label')`)
    assert(title)
    const originalTransform=await js(`document.querySelector('.canvas-world').style.transform`)
    await click(emptyX,emptyY,1);await click(emptyX,emptyY,2)
    await wait(()=>js(`document.querySelector('.canvas-world').style.transform!==${JSON.stringify(originalTransform)}`),'double click focus')
    console.log('PASS: double click focus')
  }
  async function checkStack(){
    const find=()=>js(`(()=>{const cards=[...document.querySelectorAll('.has-result-stack')];for(const el of cards){const r=el.getBoundingClientRect();const x=Math.round(r.x+r.width*.5),y=Math.round(r.y+r.height*.5);if(x>320&&x<innerWidth-170&&y>190&&y<innerHeight-215&&document.elementFromPoint(x,y)?.closest('.canvas-card')===el)return {x,y,id:el.dataset.cardId}}})()`)
    const top=await find()
    assert(top,'missing visible stack')
    const stackId=project.document.nodes.find(n=>n.id===top.id).resultStackId
    const coords=()=>project.document.nodes.filter(n=>n.resultStackId===stackId).map(n=>[n.cx,n.cy,n.cw,n.ch])
    const before=coords();assert.equal(before.length,2)
    const waitForSave=async revision=>{
      const deadline=Date.now()+4500
      while(project.revision===revision&&Date.now()<deadline)await pause(40)
      assert.notEqual(project.revision,revision,'stack layout not submitted')
    }
    let revision=project.revision
    await drag(top.x,top.y,32,30)
    await waitForSave(revision)
    const moved=coords()
    assert.notEqual(moved[0][0],before[0][0]);assert.deepEqual(moved[0],moved[1])
    const grip=await js(`(()=>{const el=document.querySelector('[data-card-id="${top.id}"] .canvas-node-resize-handle');el.focus({preventScroll:true});el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));return !!el})()`)
    assert(grip);revision=project.revision;await waitForSave(revision)
    const sized=coords();assert.deepEqual(sized[0],sized[1]);assert.notEqual(sized[0][2],moved[0][2])
    for(const target of [moved,before]){
      revision=project.revision
      await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,bubbles:true,cancelable:true}))`)
      await waitForSave(revision);assert.deepEqual(coords(),target)
    }
    console.log('PASS: stack move, keyboard resize and two undos kept both layer geometries')
  }
  async function checkCoverage(emptyX,emptyY){
    const mark=()=>js(`(()=>{const visible=[...document.querySelectorAll('.canvas-card')].filter(e=>{const r=e.getBoundingClientRect();return r.left<innerWidth&&r.top<innerHeight&&r.bottom>0&&r.right>0});return {ids:visible.map(e=>e.dataset.cardId),matrix:document.querySelector('.canvas-world').style.transform}})()`)
    const before=await mark()
    // Stay inside the isolated viewport (and clear of controls) on both legs.
    const dx=emptyX>580?-505:505
    mouse('mouseDown',emptyX,emptyY,'middle');await pause(50)
    for(let i=1;i<=25;i++){mouse('mouseMove',emptyX+dx*i/25,emptyY,'middle');await pause(13)}
    await pause(180)
    const moved=await mark()
    assert.notEqual(moved.matrix,before.matrix)
    assert(moved.ids.length>0,'overscan exhausted during pan')
    for(let i=24;i>=0;i--){mouse('mouseMove',emptyX+dx*i/25,emptyY,'middle');await pause(13)}
    mouse('mouseUp',emptyX,emptyY,'middle');await pause(200)
    const end=await mark()
    assert.deepEqual(end.ids,before.ids,'pan back must remount original nodes')
    console.log('PASS: long pan and return, visible counts',before.ids.length,moved.ids.length,end.ids.length)
  }
  for(const count of [30,70,150,300]){
    if(sustained && count<150)continue
    if(verify && count!==30 && count!==150)continue
    project=sample(count)
    await win.loadURL('velbench://app/arch-preview?section=workspace')
    if(process.argv.includes('--pan-study')){
      // Diagnostic only: compare permanent canvas promotion with the normal path.
      await wc.insertCSS('.canvas-world{will-change:transform!important}',{cssOrigin:'user'})
    }
    if(profiling && !wc.debugger.isAttached()){
      wc.debugger.attach()
      await wc.debugger.sendCommand('Profiler.enable')
      await wc.debugger.sendCommand('Performance.enable')
    }
    await js(`new Promise((ok,fail)=>{let n=0;const id=setInterval(()=>{if(document.querySelector('.enter-done .canvas-card')&&!document.querySelector('#app-loading')){clearInterval(id);ok(true)}else if(++n>100){clearInterval(id);fail(Error(document.body.innerText.slice(0,220))) }},60)})`)
    await pause(1100)
    if(profiling){
      const animations=await js(`document.getAnimations().reduce((r,a)=>{const k=(a.animationName||a.transitionProperty||'web')+':'+a.playState;r[k]=(r[k]||0)+1;return r},{})`)
      const m1=await metrics();await pause(750);const m2=await metrics()
      console.log('idle',count,JSON.stringify(animations),Math.round((m2.RecalcStyleDuration-m1.RecalcStyleDuration)*1000),'ms style')
    }
    const [a,b]=await js(`(${probe.toString()})()`),x=a.left-12,y=a.top-12
    await click(a.x,a.y,0);await click(x,y,1)
    if(!await js(`!document.querySelector('.selected.canvas-card')`))throw Error('Warm-up deselection failed')
    if(verify){if(count===30)await checkInteractions(a,b,x,y);else {await checkCoverage(x,y);await checkStack()}continue}
    if(profiling && process.argv.includes('--style-trace')){
      const totals={},reasons={},changes=[]
      const collect=(_,method,args)=>{
        if(method!=='Tracing.dataCollected')return
        for(const event of args.value){
          if(event.pid!==wc.getOSProcessId())continue
          const data=event.args?.data||{},cause=event.name
          if(cause==='UpdateLayoutTree')changes.push([Math.round(event.dur/100)/10,event.args?.endData?.elementCount])
          if(cause.endsWith('InvalidationTracking')){
            const reason=[data.reason,data.extraData,data.changedClass,data.changedAttribute].filter(Boolean).join('/')||cause
            reasons[reason]=(reasons[reason]||0)+1
            const el=(data.nodeName||'').slice(0,65)
            totals[el]=(totals[el]||0)+1
          }
        }
      }
      wc.debugger.on('message',collect)
      await wc.debugger.sendCommand('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking',transferMode:'ReportEvents'})
      await click(a.x,a.y,1);await click(x,y,2)
      await wc.debugger.sendCommand('Tracing.end');await pause(200)
      wc.debugger.removeListener('message',collect)
      const top=o=>Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,8)
      console.log('trace',count,JSON.stringify([changes.slice(0,24),top(reasons),top(totals)]))
      continue
    }
    if(profiling && process.argv.includes('--compare-css')){
      const options={original:'',ports:'.canvas-card>.canvas-link-handle::before,.canvas-card>.canvas-link-handle::after{animation:none!important}',
        flow:'.canvas-link-flow{animation:none!important}',
        combined:'.canvas-card>.canvas-link-handle::before,.canvas-card>.canvas-link-handle::after,.canvas-link-flow{animation:none!important}',
        isolate:'.canvas-card{contain:layout style!important}',
        static:'.canvas-world *,.canvas-world *::before,.canvas-world *::after{animation:none!important;transition:none!important}'}
      for(const [key,css] of Object.entries(options)){
        const sheet=css && await wc.insertCSS(css,{cssOrigin:'user'})
        await pause(220);const start=await metrics()
        for(let j=0;j<6;j++){await click(a.x,a.y,j);await click(x,y,j+1)}
        const end=await metrics()
        console.log(count,key,'style/total',Math.round(1000*(end.RecalcStyleDuration-start.RecalcStyleDuration)),Math.round(1000*(end.TaskDuration-start.TaskDuration)))
        if(sheet)await wc.removeInsertedCSS(sheet)
      }
      continue
    }
    const ids=Array.from({length:+clicks},(_,i)=>i%2?'':(i%4?b:a).id)
    for(let round=1;round<=+rounds;round++){
      await js(`(${probe.toString()})()`)
      const initial=profiling && await metrics()
      if(profiling)await wc.debugger.sendCommand('Profiler.start')
      paints=0
      await js(`audit.begin('click',${JSON.stringify(ids)})`)
      for(let i=0;i<ids.length;i++){
        const target=i%4?b:a,jitter=i%5-2
        await click((i%2?x:target.x)+jitter,(i%2?y:target.y)-jitter,i)
      }
      if(profiling){
        const end=await metrics(),{profile}=await wc.debugger.sendCommand('Profiler.stop')
        const events=profile.nodes.filter(n=>n.hitCount).sort((a,b)=>b.hitCount-a.hitCount).slice(0,12)
        console.log(count,'tap',Object.entries(end).map(([k,v])=>k+':'+(v-initial[k]).toFixed(3)).join(', '),events.map(n=>`${n.callFrame.functionName}:${n.hitCount}`).join(', '))
      }
      await js(`audit.begin('pan')`)
      const loops=sustained?4:1
      for(let j=0;j<loops;j++){
        await drag(x,y,65,32,'middle');await drag(x+65,y+32,-65,-32,'middle')
      }
      await js(`audit.begin('drag')`)
      for(let j=0;j<loops;j++){
        await drag(a.x,a.y,26,18);await drag(a.x+26,a.y+18,-26,-18)
      }
      await js(`audit.begin('marquee')`)
      await drag(x,y,a.right-x+7,a.bottom-y+7)
      await js(`audit.begin('')`);await click(x,y,0)
      await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
      const stats=await js('audit.result()')
      const renderer=app.getAppMetrics().find(p=>p.pid===wc.getOSProcessId())
      report.results.push({count,round,paints,revision:project.revision,rendererKB:renderer?.memory.workingSetSize,...stats})
      console.log(count,round,'mounted',stats.mounted,'visible',stats.visible,'images',stats.images,'clips',stats.videos,'links',stats.links,'pick errors',stats.errors.length,'events',stats.events,'hits',stats.hit)
      fs.writeFileSync(output,JSON.stringify(report))
      assert.equal(stats.events,+clicks+4*loops+1)
    }
  }
  win.destroy()
}
process.stdout.on('error',()=>app.exit(1))
process.stderr.on('error',()=>app.exit(1))
setTimeout(()=>app.exit(2),60000+Number(rounds)*4*(Number(clicks)*240+5000)).unref()
app.whenReady().then(run).then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
