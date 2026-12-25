import {WebContentsView} from 'electron'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

// Independent renderer: the Vue bundle can parse and hydrate behind this view.
export function mountLaunchView(win,runtimeDir,show){
  const art=readFileSync(join(runtimeDir,'vel-focus.svg')).toString('base64')
  const logo=readFileSync(join(runtimeDir,'workbench','lockup.png')).toString('base64')
  const css=readFileSync(join(runtimeDir,'vel-launch.css'),'utf8').replace('../assets/vel-focus.svg','data:image/svg+xml;base64,'+art)
  const view=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:'startup-only'}})
  const wc=view.webContents
  const resize=()=>{if(!win.isDestroyed()){const {width,height}=win.getContentBounds();view.setBounds({x:0,y:0,width,height})}}
  let closed=false,started=0,finishing=false
  const cleanup=()=>{
    if(closed)return
    closed=true;clearTimeout(timeout);win.off('resize',resize)
    if(!win.isDestroyed())win.contentView.removeChildView(view)
    if(!wc.isDestroyed())wc.close()
  }
  const timeout=setTimeout(cleanup,30000)
  win.once('closed',cleanup);win.on('resize',resize)
  view.setBackgroundColor('#00000000');win.contentView.addChildView(view);resize()
  const document=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${css}
    body{margin:0}.vel-launch{background:#260819}.vel-launch-warm{animation:none}
    .mark{position:absolute;z-index:2147482001;width:min(330px,22.4vw,20.1vh);aspect-ratio:1.93;left:50%;top:50%;translate:-50% -50%;background:url(data:image/png;base64,${logo}) left center/auto 100% no-repeat;clip-path:polygon(0 0,100% 0,100% 36%,98% 42%,98% 78%,97.5% 86%,97.5% 100%,0 100%);filter:brightness(0) invert(1);animation:arrive .6s ease-out both;will-change:transform,opacity}
    @keyframes arrive{from{opacity:.15;transform:scale(.94)}to{opacity:1;transform:none}}
    html:not(.run) *{animation-play-state:paused!important}
    @media(prefers-reduced-motion:reduce){*{animation:none!important}}
  </style><div class="vel-launch"><div class="vel-launch-warm"></div><div class="vel-launch-lens"><div class="vel-launch-aperture"><div class="vel-launch-art"></div></div></div></div><div class="mark"></div>`
  const ready=wc.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(document)).then(()=>wc.executeJavaScript('new Promise(r=>{requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)));setTimeout(()=>r(true),180)})')).then(()=>{
    if(closed||win.isDestroyed())return false
    show();resize();started=Date.now()
    return wc.executeJavaScript(`new Promise(resolve=>{let done=false;function start(){if(done)return;done=true;document.documentElement.classList.add('run');resolve(true)}requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(start)));setTimeout(start,350)})`)
  }).catch(()=>{cleanup();return false})
  async function finish(){
    if(finishing||closed)return
    finishing=true
    try{
      if(!await ready||closed)return
      const reduced=await wc.executeJavaScript('matchMedia("(prefers-reduced-motion:reduce)").matches')
      if(!reduced){
        await new Promise(r=>setTimeout(r,Math.max(0,1600-(Date.now()-started))))
        if(closed)return
        const target=await win.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.studio-creation-page.active .ch-mark-slot')?.getBoundingClientRect();return r?.width?[r.x+r.width/2,r.y+r.height/2,r.width]:null})()`)
        if(!closed)await wc.executeJavaScript(`(async()=>{const t=${JSON.stringify(target)},m=document.querySelector('.mark'),opts={duration:680,easing:'cubic-bezier(.33,.54,.18,1)',fill:'forwards'};const end=t?'translate('+(t[0]-innerWidth/2)+'px,'+(t[1]-innerHeight/2)+'px) scale('+t[2]/m.offsetWidth+')':'none';m.animate([{opacity:1,transform:'none'},{opacity:0,transform:end}],opts);await Promise.race([document.querySelector('.vel-launch').animate([{opacity:1},{opacity:0}],opts).finished,new Promise(r=>setTimeout(r,900))]);return true})()`)
      }
    }catch{}finally{cleanup()}
  }
  return {ready,finish,view,get active(){return !closed}}
}
