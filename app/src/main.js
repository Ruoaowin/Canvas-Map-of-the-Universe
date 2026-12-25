import { createApp, nextTick } from 'vue'
import App from './App.vue'
import router from './router'
import './style.css'
import './styles/ui-action-foregrounds.css'
import './styles/brand-polish.css'
import './styles/theme-vars.css'
import './styles/themes/soft-glass/soft-glass.css'
import { installSoftGlassMotion } from './styles/themes/soft-glass/soft-glass-motion.js'
import { installSoftGlassPreset, upgradeSoftGlassPresets } from './styles/themes/soft-glass/soft-glass-preset.js'
import { currentTheme, initTheme } from './utils/themeManager.js'
import { initCustomThemes } from './utils/themeStore.js'
import { loadPublishedUiTheme, startPublishedUiThemeSync } from './utils/uiThemeClient.js'
import { isDesktopStudio } from './utils/desktopStudio.js'

initTheme()
initCustomThemes()
upgradeSoftGlassPresets()
installSoftGlassMotion()
// 一键预览：?themePreset=soft-glass（幂等安装并启用「柔和玻璃」）
if (new URLSearchParams(window.location.search).get('themePreset') === 'soft-glass') {
  try { installSoftGlassPreset() } catch (error) { console.error('soft glass preset failed:', error) }
}
const previewTheme = new URLSearchParams(window.location.search).get('theme')
if (previewTheme === 'light' || previewTheme === 'dark') {
  currentTheme.value = previewTheme
  document.documentElement.setAttribute('data-theme', previewTheme)
}
const app = createApp(App)
app.use(router)

function finishBoot() {
  const loader = document.getElementById('app-loading')
  if (!loader) return
  if (isDesktopStudio) {
    if(window.__studioBoot){window.__studioBoot.mounted=true;window.__studioBoot.finish();return}
    loader.remove()
    return
  }
  loader.setAttribute('aria-busy', 'false')
  loader.classList.add('is-leaving')
  window.setTimeout(() => loader.remove(), 240)
}

function showBootError(error) {
  console.error('Walangx app startup failed:', error)
  const loader = document.getElementById('app-loading')
  const title = document.getElementById('app-loading-title')
  const hint = loader?.querySelector('.app-loading__copy p')
  if (!loader) return
  loader.classList.add('is-error')
  if (title) title.textContent = '工作台启动失败'
  if (hint) hint.textContent = '请刷新页面重试'
  loader?.setAttribute('aria-busy', 'false')
  loader?.querySelector('.app-loading__state')?.replaceChildren(document.createTextNode('需要重试'))
  loader?.querySelector('.app-loading__spinner')?.remove()
  loader?.querySelector('.app-loading__progress span')?.classList.add('is-stalled')
  const retry = loader?.querySelector('.app-loading__retry')
  if (retry) {
    retry.hidden = false
    retry.addEventListener('click', () => window.location.reload(), { once: true })
  }
}

if(isDesktopStudio && document.getElementById('app-loading')){
  const loader=document.getElementById('app-loading')
  const boot=window.__studioBoot={mounted:false,ready:false,visibleAt:null,ending:false}
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const frame=()=>new Promise(resolve=>{requestAnimationFrame(resolve);setTimeout(resolve,90)})
  boot.visible=(async()=>{
    boot.independent=await Promise.race([window.walangxDesktop.launchVisible?.()??Promise.resolve(),wait(2200)])
    await frame();await frame()
    boot.visibleAt=performance.now()
  })()
  const watchdog=setTimeout(()=>{if(!boot.ready)showBootError(new Error('工作台界面未就绪'))},30000)
  boot.finish=async()=>{
    if(!boot.mounted||!boot.ready||boot.ending)return
    boot.ending=true;clearTimeout(watchdog)
    await boot.visible
    if(!reduced&&!boot.skipped)await wait(Math.max(0,(boot.independent?550:1600)-(performance.now()-boot.visibleAt)))
    await frame();await frame()
    boot.reveal?.();loader.setAttribute('aria-busy','false');loader.classList.add('is-leaving')
    if(!reduced&&!boot.independent)await wait(460)
    loader.remove();document.documentElement.classList.remove('desktop-boot');boot.finishedAt=performance.now()
    await frame();await frame();window.walangxDesktop.finishLaunch?.()
  }
  window.addEventListener('studio:boot-error',()=>{clearTimeout(watchdog);showBootError(new Error('工作台初始化失败'))},{once:true})
}

Promise.race([
  isDesktopStudio ? Promise.resolve(false) : loadPublishedUiTheme(),
  new Promise(resolve => window.setTimeout(resolve, 5_000, false)),
]).then(() => router.isReady())
  .then(() => {
    app.mount('#app')
    if (!isDesktopStudio) startPublishedUiThemeSync()
    return nextTick()
  })
  .then(() => new Promise(resolve => {requestAnimationFrame(resolve);if(isDesktopStudio)setTimeout(resolve,90)}))
  .then(finishBoot)
  .catch(showBootError)
