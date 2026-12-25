const {app,BrowserWindow,ipcMain,protocol,session}=require('electron')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const dir=fs.mkdtempSync(path.resolve(__dirname,'../../../.patch/boot-'))
app.setPath('userData',dir);app.setPath('sessionData',dir);app.commandLine.appendSwitch('mute-audio')
protocol.registerSchemesAsPrivileged([{scheme:'walangx-studio',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}])
let win,svc,pass=false
const run=async()=>{
 const {startDesktopService}=await import('../runtime/service.mjs'),{createStudioHandler,WORKBENCH_URL}=await import('../host.mjs')
 const sessionToken=crypto.randomUUID();fs.writeFileSync(path.join(dir,'test.json'),'{"items":[]}')
 svc=await startDesktopService({dataDir:dir,sessionToken,sealSecret:String,openSecret:String,promptLibraryFile:path.join(dir,'test.json'),platform:{status:async()=>({connected:false})}})
 const ses=session.fromPartition('boot-test');ses.protocol.handle('walangx-studio',createStudioHandler({workbenchDir:path.resolve(__dirname,'../runtime/workbench'),getService:()=>svc,sessionToken}))
 ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}))
 for(const name of ['live-workbench-ready','get-preferences','update-state','check-update'])ipcMain.handle('studio:'+name,()=>({ok:true}))
 win=new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:1440,height:900,webPreferences:{preload:path.resolve(__dirname,'../preload.cjs'),session:ses,backgroundThrottling:false,sandbox:true,contextIsolation:true}});win.showInactive()
 const wc=win.webContents
 const {mountLaunchView}=await import('../launch-view.mjs')
 const splash=mountLaunchView(win,path.resolve(__dirname,'../runtime'),()=>{})
 console.log('launch attached',dir);assert(await splash.ready);console.log('launch painted')
 const sw=splash.view.webContents
 await sw.executeJavaScript(`window.samples=[];window.bad=0;function tick(t){samples.push(t);const r=document.querySelector('.vel-launch').getBoundingClientRect();if(r.width!==innerWidth||r.height!==innerHeight||r.x||r.y)bad++;requestAnimationFrame(tick)}requestAnimationFrame(tick)`)
 const shot=new Promise(resolve=>setTimeout(resolve,1150)).then(async()=>fs.writeFileSync(path.join(dir,'frame.png'),(await sw.capturePage()).toPNG()))
 wc.once('dom-ready',()=>wc.send('studio:launch-visible',true))
 const complete=new Promise(r=>ipcMain.once('studio:launch-finished',r))
 await win.loadURL(WORKBENCH_URL)
 console.log('loaded');setTimeout(async()=>{if(!win.isDestroyed())console.log(await wc.executeJavaScript('JSON.stringify(window.__studioBoot)'),await sw.executeJavaScript('samples.length'))},3500).unref();await Promise.all([complete,shot]);console.log('complete')
 const stats=await sw.executeJavaScript(`(()=>{const gaps=samples.slice(1).map((t,i)=>t-samples[i]).sort((a,b)=>a-b);return {frames:samples.length,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),bad,viewport:[innerWidth,innerHeight,devicePixelRatio]}})()`)
 stats.home=await wc.executeJavaScript(`!!window.__studioBoot?.ready&&!document.querySelector('#app-loading,.desktop-first-frame,.vel-launch')`)
 await splash.finish();console.log(dir,JSON.stringify(stats));fs.writeFileSync(path.join(dir,'stats.json'),JSON.stringify(stats))
 assert(stats.home&&stats.bad===0&&stats.frames>25&&!splash.active);pass=true
}
setTimeout(()=>app.exit(2),18000).unref()
app.whenReady().then(run).catch(console.error).finally(async()=>{win?.destroy();await svc?.close();app.exit(pass?0:1)})
