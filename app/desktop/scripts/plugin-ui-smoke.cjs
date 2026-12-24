// Development only: electron app/desktop/scripts/plugin-ui-smoke.cjs
const { app, BrowserWindow, protocol, session, ipcMain } = require('electron')
const fs = require('node:fs')
const { join, resolve, extname, sep } = require('node:path')
const { generateKeyPairSync, randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const base = resolve(process.argv[2] || join(__dirname, '../../../.patch/sdk-224'))
const flag = process.argv.indexOf('--scenario')
const scenario = flag < 0 ? {} : JSON.parse(fs.readFileSync(resolve(process.argv[flag+1]),'utf8'))
const root = join(base, 'ui'), bundle = resolve(base, scenario.bundle || 'incoming')
const out = fs.mkdtempSync(join(base, 'ui-test-'))
console.log(out)
app.setPath('userData', out)
app.setPath('sessionData', out)
app.commandLine.appendSwitch('mute-audio')
protocol.registerSchemesAsPrivileged([{ scheme:'velbench', privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true} }])
const report = { electron:process.versions.electron, simulatedApproval:true, phases:[], reviews:[] }
let service, win
const js = code => win.webContents.executeJavaScript(code)
async function wait(code) {
  for(let i=0;i<150;i++) {
    const result = await js(code)
    if(result) return result
    await new Promise(r=>setTimeout(r,100))
  }
  throw Error('Timeout: '+code)
}
async function run() {
  const { openStore, openAssets } = await import('../service/store.js')
  const { createCanvasProjectService } = await import('../../server/services/canvas-project-service.js')
  const packaged=process.argv.includes('--bundled')
  const { startDesktopService } = await import(packaged?require('node:url').pathToFileURL(join(base,'service-build/service.mjs')).href:'../service/index.mjs')
  const { packDirectory } = await import('../service/plugins/packages.mjs')
  const dataDir = join(out,'studio')
  fs.mkdirSync(dataDir)
  const store = openStore(dataDir), assets = openAssets(dataDir,store)
  const projects = createCanvasProjectService({dataDir,ownsAsset:(_,id)=>!!assets.get(id)})
  const input = scenario.image ? resolve(base,scenario.image) : join(bundle,'test/item.jpg')
  const mime = extname(input).toLowerCase()==='.png' ? 'image/png' : 'image/jpeg'
  const bytes = fs.readFileSync(input)
  const {id:assetId} = await assets.save({bytes,name:'input'+extname(input),mime})
  const image = { id:randomUUID(), kind:'image', assetId, url:`/api/canvas/images/${assetId}/preview`, _mime:mime,cx:440,cy:190,cw:320,ch:360,o:1 }
  const project = await projects.create('desktop',{name:'UI Smoke',document:{nodes:[image],links:[],groups:[],frames:[],camera:{scale:1,x:0,y:0}}})
  store.close()
  const {bundleId,version:bundleVersion,publisherId,permissions:grants,contributes} = require(join(bundle,'payload/manifest.json'))
  const fixture = scenario.saves ? null : require(join(bundle,'proof/exchange-example.json'))
  const {privateKey,publicKey} = generateKeyPairSync('ed25519'), keyId = randomUUID()
  const buffer = packDirectory(join(bundle,'payload'),privateKey,keyId)
  fs.writeFileSync(join(out,'fixture-prompts.json'),JSON.stringify({items:[],sources:[],tags:[]}))
  const sessionToken = randomUUID()
  service = await startDesktopService({dataDir,sessionToken,sealSecret:()=>{throw Error('offline')},openSecret:()=>'',
    pluginWorkerPath:packaged?join(base,'service-build/worker.cjs'):undefined,
    promptLibraryFile:join(out,'fixture-prompts.json'),
    platform:{status:async()=>({connected:false}),request:async()=>{throw Error('offline')}},
    pluginTrust:[{publisherId,keyId,publicKey:publicKey.export({type:'spki',format:'pem'})}]})
  const host = service.plugins
  const {digest,signatureValid} = await host.manage('bundles.inspect',{buffer})
  assert(signatureValid)
  report.digest = digest
  const packageRef=randomUUID()
  ipcMain.handle('studio:plugin-manage',async(event,method,params)=>{
    assert(event.sender===win.webContents)
    if(method==='bundles.pick')return {ok:true,data:{...await host.manage('bundles.inspect',{buffer}),packageRef,cancelled:false}}
    if(method==='bundles.install'){
      assert.equal(params.packageRef,packageRef);assert.deepEqual(params.grants,grants)
      params.buffer=buffer
    }
    return {ok:true,data:await host.manage(method,params)}
  })
  const node = scenario.node ? contributes.nodes.find(n=>n.id===scenario.node) : contributes.nodes[0]
  assert(node,'Unknown scenario node')
  report.node = node.id
  report.version = bundleVersion
  const descriptor=JSON.parse(fs.readFileSync(join(bundle,'payload',node.path),'utf8'))
  const phases=descriptor.editor.layers?.map(l=>l.key)||[]
  if(scenario.scene)ipcMain.handle('studio:plugin-studio',async(event,data)=>{
    assert(event.sender===win.webContents&&['project.commitPatch','project.restore','memory.list'].includes(data.method))
    try{return {ok:true,requestId:data.requestId,data:await host.studio(data)}}catch(e){return {ok:false,requestId:data.requestId,error:{code:e.code}}}
  })
  if(scenario.mediaKey)ipcMain.handle('studio:plugin-studio',async(event,data)=>{
    assert(event.sender===win.webContents&&['media.get','media.draft','media.prepare','media.capabilities'].includes(data.method))
    const result=await host.studio(data)
    if(data.method==='media.prepare'){
      assert.equal(result.items.length,1);const [row]=result.items
      assert.equal(row.status,'confirmation_required');assert.equal(row.key,scenario.mediaKey)
      report.card={key:row.key,status:row.status,estimate:row.estimate,modelId:row.modelId}
    }
    return {ok:true,requestId:data.requestId,data:result}
  })
  ipcMain.handle('studio:plugin-export',async(event,request)=>{
    assert(event.sender===win.webContents && request.projectId===project.id)
    const directory=join(out,'export')
    fs.mkdirSync(directory)
    const result=await host.ledger.exportFiles(request,directory)
    report.exports=result.items
    return result
  })
  ipcMain.handle('studio:plugin-review',async(event,data)=>{
    assert(event.sender===win.webContents && data.method==='reviews.resolve' && data.projectId===project.id && data.bundleId===bundleId && data.params.decision==='approve')
    const reply=await host.rpc(data,{human:true})
    if(reply.ok)report.reviews.push(data.params.reviewId)
    return reply
  })
  const ses = session.fromPartition('ui-smoke')
  ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_,done)=>done({cancel:true}))
  ses.protocol.handle('velbench',async req=>{
    const url = new URL(req.url), name = url.pathname
    if(url.hostname!=='app') return new Response(null,{status:404})
    if(name==='/arch-preview') {
      const html = fs.readFileSync(join(root,'index.html'),'utf8').replace('<head>',`<head><script>window.__WALANGX_VEL_LAUNCH__=true;localStorage.setItem('walangx:feedback-sound:v1','{"enabled":false}')</script>`)
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self'"}})
    }
    if(name.startsWith('/api/')||name.startsWith('/auth/')) {
      return fetch(service.origin+name+url.search,{method:req.method,redirect:'error',headers:{'x-walangx-desktop-session':sessionToken,'content-type':req.headers.get('content-type')||'application/json'},body:req.body?await req.arrayBuffer():undefined})
    }
    const file = resolve(root,'.'+name)
    if(!file.startsWith(root+sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) return new Response(null,{status:404})
    const mime = {'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'}
    const body = file.endsWith('.css') ? fs.readFileSync(file,'utf8').replace(/@import\s+"https:[^"]+";/g,'') : fs.readFileSync(file)
    return new Response(body,{headers:{'Content-Type':mime[extname(file)]||'application/octet-stream'}})
  })
  for(const name of ['mark-workbench-ready','live-workbench-ready','get-preferences','update-state','check-update'])ipcMain.handle('studio:'+name,()=>({ok:true}))
  win = new BrowserWindow({show:false,width:1760,height:1100,webPreferences:{preload:resolve(__dirname,'../preload.cjs'),session:ses,offscreen:true,backgroundThrottling:false,contextIsolation:true,sandbox:true,nodeIntegration:false}})
  win.webContents.on('console-message',d=>console.log(d.message?.slice(0,500)))
  await win.loadURL('velbench://app/arch-preview?section=workspace')
  await js(`window.$=s=>document.querySelector(s);window.btn=t=>[...document.querySelectorAll('dialog[open] button')].find(b=>!b.disabled&&b.innerText.startsWith(t));void 0`)
  const card = `[data-card-id="${image.id}"]`
  const click = async title=>{const label=JSON.stringify(title);await wait(`!!btn(${label})`);await js(`btn(${label}).click()`)}
  async function capture(name){
    await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    await new Promise(r=>setTimeout(r,280))
    const pic=await win.webContents.capturePage()
    fs.writeFileSync(join(out,name+'.png'),pic.toPNG())
  }
  await wait(`!!$('.enter-done .studio-settings-button') && !!$('${card}')`)
  await js(`$('.studio-settings-button').click()`)
  await click('插件')
  await click('＋ 安装捆绑包')
  await wait(`document.querySelectorAll('dialog[open] fieldset .permission input').length>=${grants.length}`)
  for(let i=0;i<grants.length;i++)await js(`document.querySelectorAll('dialog[open] fieldset .permission input')[${i}].click()`)
  await click('确认安装')
  await wait(`!!$('article.entry [role="switch"][aria-checked="false"]:not(:disabled)')`)
  await js(`$('article.entry [role="switch"]').click()`)
  await wait(`!!$('article.entry [role="switch"][aria-checked="true"]:not(:disabled)')`)
  report.settingsVerified=true
  await capture('management')
  await js(`$('button[aria-label="关闭桌面设置"]').click()`)
  await wait(`!$('button[aria-label="关闭桌面设置"]')`)
  const [x,y] = await wait(`(()=>{const img=$('${card} img');if(!img?.naturalWidth)return;const r=img.getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()`)
  for(const type of ['mouseMove','mouseDown','mouseUp']) win.webContents.sendInputEvent({type,x,y,button:'left',clickCount:1})
  report.selected = await wait(`$('${card}').className.includes('selected')`)
  console.log('selected')
  await wait(`(()=>{const button=[...document.querySelectorAll('button[aria-label]')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(descriptor.title)});if(!button||button.disabled)return false;button.click();return true})()`)
  if(scenario.scene){
    await wait(`!!btn('运行当前命令')`)
    await js(`(()=>{const e=Array.from(document.querySelectorAll('dialog aside select')).find(x=>Array.from(x.options).some(o=>o.value==='工程编辑'));e.value='工程编辑';e.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await js(`(()=>{const e=$('dialog aside input[maxlength="40000"]');e.value=${JSON.stringify(JSON.stringify(scenario.scene))};e.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await click('运行当前命令');await click('确认并继续')
    await wait(`!!$('.objects [data-object="E-001"]')`)
    await click('E-001');await wait(`$('.objects').innerText.includes('已选 1')`)
    for(const command of scenario.commands){
      await js(`(()=>{const e=$('.objects form input');e.value=${JSON.stringify(command)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`)
      await click('预览修改');await click('采用提案');await wait(`!!$('.objects form input:not(:disabled)')`)
    }
    await click('撤销');await wait(`!!$('.objects form input:not(:disabled)') && $('.objects').innerText.includes('(220, 1702)')`)
    await js(`$('.objects').scrollIntoView({block:'start'})`);await capture('object-editor')
    const current=(await host.ledger.project(project.id)).document.nodes.find(n=>n.kind==='plugin')
    const state=JSON.parse(await host.ledger.read(project.id,current.plugin.objectVersion.stateRef))
    report.positions=state.project.instances.map(({id,cx,cy,locked})=>({id,cx,cy,locked}))
    assert.equal(report.positions[0].cy,1702);assert.equal(report.positions[0].cx,220);assert(report.positions[2].locked)
    report.passed=true;return
  }
  if(scenario.mediaKey){
    const offline=openStore(dataDir)
    offline.write('connection','local',{id:'local',baseUrl:'https://offline.invalid',credential:'fixture',models:[{id:'test-image',label:'离线测试渠道',adapter:'openai-images',model:'gpt-image-1',capabilities:['image-to-image']}]})
    offline.close()
    await click('运行当前命令');await click('确认并继续');await click('读取任务单')
    const panel='dialog .media'
    await wait(`document.querySelectorAll('${panel} input[type=checkbox]').length===6`)
    await js(`(()=>{const model=$('${panel} select');model.selectedIndex=1;model.dispatchEvent(new Event('change',{bubbles:true}));const box=[...document.querySelectorAll('${panel} label')].find(el=>el.innerText.includes(${JSON.stringify(scenario.mediaKey)}));box.querySelector('input').click()})()`)
    await click('创建待确认卡')
    await wait(`!!$('${panel} .lc-task') && $('${panel} figure img')?.naturalWidth>0`)
    await js(`$('${panel} .lc-task').scrollIntoView({block:'center'})`)
    assert(report.card);assert.equal(report.reviews.length,1);await capture('pending-fee');report.passed=true;return
  }else if (scenario.saves) {
    assert(scenario.saves.length)
    const persisted = async () => (await host.ledger.project(project.id)).document.nodes.find(n=>n.kind==='plugin').plugin
    for (const state of scenario.saves) {
      for (const [i,key] of phases.entries()) {
        const selector = `document.querySelectorAll('dialog[open] main > button')[${i}]`
        await wait(`!${selector}?.disabled && !!${selector}`)
        await js(`${selector}.click()`)
        await wait(`${selector}.getAttribute('aria-pressed')==='true' && !!$('dialog .surface svg')`)
        const count = await js(`document.querySelectorAll('dialog .point').length`)
        for (const point of state[key].slice(count)) {
          await click('添加坐标')
          await js(`(async()=>{const inputs=$('dialog .point:last-of-type').querySelectorAll('input');
            for(const [i,v] of ${JSON.stringify([point.x,point.y])}.entries()){
              inputs[i].value=v;inputs[i].dispatchEvent(new Event('change',{bubbles:true}));await Promise.resolve()
            }})()`)
        }
      }
      await click('保存节点')
      await wait(`!!btn('运行当前命令')`)
      const saved=await persisted()
      assert.deepEqual(saved.state,state)
      report.phases.push({revision:saved.nodeRevision,counts:Object.fromEntries(phases.map(k=>[k,state[k].length]))})
      await capture('saved-'+report.phases.length)
    }
    await click('运行当前命令')
    await wait(`!!btn('确认并继续')`)
    assert.equal((await persisted()).receiptIds?.length || 0,0)
    await capture('review-0')
    await click('确认并继续')
    await wait(`!!btn('导出原件与产物') && !!$('dialog aside summary')`)
    const saved=await persisted()
    assert.equal(report.reviews.length,1)
    assert.equal(saved.receiptIds.length,1)
    const receipt=await host.ledger.receipt(project.id,{receiptId:saved.receiptIds[0]})
    report.roles=receipt.artifacts.map(a=>a.role)
    assert.deepEqual(report.roles,scenario.roles)
    assert.deepEqual(saved.state,scenario.saves.at(-1))
    await click('导出原件与产物')
    await wait(`$('dialog [role=status]').innerText.includes('已导出')`)
    assert.deepEqual(report.exports.map(e=>e.ref).sort(),[...saved.sourceRefs,...receipt.artifacts.map(a=>a.ref)].sort())
    for(const item of report.exports){
      assert(item.ok)
      const content=fs.readFileSync(join(out,'export',item.filename))
      assert(content.equals(saved.sourceRefs.includes(item.ref)?bytes:await host.ledger.read(project.id,item.ref)))
    }
  } else for(const phase of phases) {
    if(phase!==phases[0]) await click('预览 · '+phase)
    const size = await wait(`(()=>{const img=$('dialog .surface img');return $('dialog .surface svg')&&[img.naturalWidth,img.naturalHeight]})()`)
    console.log(phase,size)
    const points = fixture[phase].savedNodeState[phase]
    for(const {x,y} of points) await js(`(()=>{const svg=$('dialog .surface svg'),r=svg.getBoundingClientRect();svg.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+r.width*${x/size[0]},clientY:r.top+r.height*${y/size[1]}}))})()`)
    await click('保存节点')
    if(phase===phases[0]){
      await js(`(()=>{const el=$('dialog[open] aside select');el.selectedIndex=1;el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    }
    await click('运行当前命令')
    await wait(`!!btn('确认并继续')`)
    await capture('review-'+report.phases.length)
    await click('确认并继续')
    const receipts = await wait(`(()=>{const ids=[...document.querySelectorAll('dialog summary')].map(e=>e.innerText).filter(t=>t.startsWith('回执'));return ids.length===${report.phases.length+1}&&ids})()`)
    report.phases.push({phase,size,points:points.length,receipts})
    console.log(phase,receipts)
  }
  assert.equal(new Set(report.reviews).size,scenario.saves?1:phases.length)
  await wait(`document.querySelector('dialog[open] .surface img')?.naturalHeight>0 && document.querySelector('.plugin-shell img')?.naturalHeight>0`)
  await capture('receipts')
  report.passed = true
}
app.whenReady().then(run).catch(async e=>{
  report.error = e.stack
  console.error(e.stack)
  if(win) console.error(await js(`document.body.innerText.slice(-900)+' '+document.querySelector('.canvas-card')?.className`))
}).finally(async()=>{
  fs.writeFileSync(join(out,'result.json'),JSON.stringify(report,null,2))
  win?.destroy()
  await service?.close()
  app.exit(report.passed?0:1)
})
