import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, clipboard, net, protocol, safeStorage, screen, session, shell, Tray } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStudioHandler, isStudioUrl, ONBOARDING_URL, STUDIO_SCHEME, WORKBENCH_URL } from './host.mjs'
import { createDesktopUsage } from './usage.mjs'
import { mountLaunchView } from './launch-view.mjs'
import { createEditorHost } from './editor-host.mjs'
import { createProgramSpaceReader } from './program-space.mjs'
import { LIVE_EDITOR_REASONS, LIVE_UPDATE_DELAY, liveReleaseFor } from './live-release.mjs'
import { createInstallerUpdate, latestEndpoint, manualDownload, checkRelease, repository as UPDATE_REPOSITORY } from './installer-update.mjs'
import { installedApp, prepareHandoff } from './installer-handoff.mjs'
import { electronUpdateRequest } from './update-network.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const runtimeDir = join(root, 'runtime')
const sessionToken = randomBytes(32).toString('hex')
const platformHosts = new Set(['walangx.cn', 'www.walangx.cn', 'desktop.walangx.cn', 'pay.walangx.cn'])
const usageIntervalMs = 60 * 1000
let window
let workbenchService
const editorHost=createEditorHost(root,()=>workbenchService.editor)
let startup
let usage
let usageTimer
let quitInProgress = false
let shuttingDown = false
let restartRequested = false
let liveWatcher
let liveTimer
let livePending
let liveRendererReady = false
let storageOperationActive = false

const configuration = JSON.parse(readFileSync(join(runtimeDir, 'release-config.json'), 'utf8'))
const liveRelease = liveReleaseFor(process.execPath, { release: configuration.release === true, packaged: app.isPackaged })

protocol.registerSchemesAsPrivileged([{
  scheme: STUDIO_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}])

const dataDir = (!app.isPackaged && process.env.WALANGX_DESKTOP_DEV_DATA_DIR) ||
  join(process.env.LOCALAPPDATA || app.getPath('appData'), configuration.release === true ? 'WalangxStudio' : 'WalangxStudioDev')
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
app.setPath('userData', dataDir)
// Outside INSTDIR: the installer replaces its entire contents during upgrades.
const localWork=app.isPackaged&&!liveRelease?join(dirname(process.execPath),'..',`.${basename(process.execPath,'.exe')}-work`):dataDir
if(app.isPackaged&&!liveRelease){
  try{
    const temp=join(localWork,'temp')
    mkdirSync(temp,{recursive:true,mode:0o700})
    app.setPath('temp',temp);process.env.TEMP=process.env.TMP=temp
  }catch{console.warn('安装目录旁的临时空间不可用，请检查写入权限。')}
}
const primaryInstance = app.requestSingleInstanceLock()
if (!primaryInstance) app.quit()

function displayWindow() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  if (!window.isVisible()) window.show()
  window.focus()
}

// ── 用户偏好：关闭按钮行为（首次默认询问） ────────────────────────────────
const preferencesFile = join(dataDir, 'preferences.json')
const CLOSE_BEHAVIORS = new Set(['ask', 'minimize', 'quit'])
const preferences = readPreferences()
let tray
let allowClose = false
let closePromptOpen = false

function readPreferences() {
  const state = { closeBehavior: 'ask', lastImageSaveDirectory: '', lastExportDirectory: '' }
  try {
    const saved = JSON.parse(readFileSync(preferencesFile, 'utf8'))
    if (saved && CLOSE_BEHAVIORS.has(saved.closeBehavior)) state.closeBehavior = saved.closeBehavior
    for (const key of ['lastImageSaveDirectory', 'lastExportDirectory']) {
      if (typeof saved?.[key] === 'string' && saved[key].length <= 1024 && isAbsolute(saved[key])) state[key] = saved[key]
    }
  } catch {}
  return state
}
function rememberedDirectory(key) {
  const value = preferences[key]
  if (!value) return ''
  try { return statSync(value).isDirectory() ? value : '' } catch { return '' }
}

function savePreferences(patch) {
  Object.assign(preferences, patch)
  try { writeFileSync(preferencesFile, JSON.stringify(preferences, null, 2), 'utf8') } catch {}
  return { ...preferences }
}

function trayImage() {
  for (const file of [join(runtimeDir, 'icon.png'), join(root, 'build', 'icon.png')]) {
    try {
      const image = nativeImage.createFromPath(file)
      if (!image.isEmpty()) return image.resize({ width: 16, height: 16 })
    } catch {}
  }
  try { return app.getFileIcon(process.execPath, { size: 'small' }) } catch { return nativeImage.createEmpty() }
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray
  tray = new Tray(trayImage())
  tray.setToolTip('浪浪创意工作台 · 后台运行中')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开工作台', click: () => displayWindow() },
    { type: 'separator' },
    { label: '退出程序', click: () => { allowClose = true; app.quit() } },
  ]))
  tray.on('click', () => displayWindow())
  tray.on('double-click', () => displayWindow())
  return tray
}

function hideToTray() {
  if (!window || window.isDestroyed()) return
  ensureTray()
  window.hide()
  try {
    tray?.displayBalloon?.({
      title: '浪浪创意工作台',
      content: '已最小化到托盘，生成任务会继续在后台跑完。双击托盘图标恢复窗口。',
    })
  } catch {}
}

async function promptCloseBehavior() {
  if (!window || window.isDestroyed() || closePromptOpen) return
  closePromptOpen = true
  try {
    const { response, checkboxChecked } = await dialog.showMessageBox(window, {
      type: 'question',
      title: '关闭窗口',
      message: '退出程序，还是最小化到托盘？',
      detail: '最小化到托盘后，正在排队和生成中的图片/视频会继续在后台完成；双击托盘图标即可恢复窗口。'
        + '选择会记在这里，随时可以在「桌面设置 → 偏好设置」里修改。',
      buttons: ['最小化到托盘', '退出程序'],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: '记住我的选择，下次不再询问',
      checkboxChecked: false,
      noLink: true,
    })
    const mode = response === 1 ? 'quit' : 'minimize'
    if (checkboxChecked) savePreferences({ closeBehavior: mode })
    if (mode === 'quit') {
      allowClose = true
      window.close()
    } else {
      hideToTray()
    }
  } finally {
    closePromptOpen = false
  }
}

// ── 窗口尺寸记忆：首次启动直接最大化，之后恢复上次的大小/位置 ──────────────
const windowStateFile = join(dataDir, 'window-state.json')
const MIN_WINDOW_WIDTH = 1120   // 工作台 <1080px 会出锁定遮罩，窗口下限留出 DPI/滚动条余量
const MIN_WINDOW_HEIGHT = 700
let windowStateTimer

function readWindowState() {
  try {
    const saved = JSON.parse(readFileSync(windowStateFile, 'utf8'))
    const b = saved?.bounds
    const valid = b && [b.x, b.y, b.width, b.height].every(Number.isFinite)
    if (!valid) return { maximized: saved?.maximized !== false }
    const area = screen.getDisplayMatching({ x: b.x, y: b.y, width: Math.max(1, b.width), height: Math.max(1, b.height) }).workArea
    const onScreen = b.x + b.width > area.x + 120 && b.x < area.x + area.width - 120
      && b.y + b.height > area.y + 80 && b.y < area.y + area.height - 80
    if (!onScreen) return { maximized: saved.maximized !== false }
    return { maximized: saved.maximized !== false, bounds: b }
  } catch {
    return { maximized: true }   // 没有记录 → 首次启动全屏
  }
}

let initialRestoreBounds
function persistWindowState() {
  if (!window || window.isDestroyed()) return
  try {
    const maximized = window.isMaximized()
    const bounds = maximized ? initialRestoreBounds||window.getNormalBounds() : window.getBounds()
    writeFileSync(windowStateFile, JSON.stringify({ maximized, bounds }), 'utf8')
  } catch {}
}

function scheduleWindowStateSave() {
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(persistWindowState, 400)
  windowStateTimer.unref?.()
}

const installation = installedApp({
  packaged: app.isPackaged && process.platform === 'win32' && process.arch === 'x64',
  release: configuration.release, live: liveRelease, executable: process.execPath,
  version: app.getVersion(), localAppData: process.env.LOCALAPPDATA,
})
const updateEndpoint = app.isPackaged ? latestEndpoint : String(process.env.WALANGX_UPDATE_ENDPOINT || latestEndpoint).trim()
const updateCache = { at: 0, value: null, installer: null }
const UPDATE_CACHE_MS = 30 * 60 * 1000
const updateDirectory = join(localWork, 'setup-updates')
let finishInstall
let preparingInstall = false
const updateRequest = electronUpdateRequest({ net, session, whenReady: () => app.whenReady() })
const updater = createInstallerUpdate({
  directory: updateDirectory, installation, fetchImpl: updateRequest,
  notify(state) {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        window.webContents.mainFrame?.url.split(/[?#]/, 1)[0] === WORKBENCH_URL) {
      window.webContents.send('studio:update-state', state)
    }
  },
})

let checkingRelease
let releaseController
async function checkUpdate(force = false) {
  if (checkingRelease) return checkingRelease
  if (quitInProgress || restartRequested) return { ok: false, error: '工作台正在退出。' }
  // Keep the selected asset fixed until the active/paused task is resolved.
  if (updateCache.value && !['idle', 'cancelled'].includes(updater.state.phase)) return updateCache.value
  releaseController = new AbortController()
  checkingRelease = readLatestRelease(force, releaseController.signal).finally(() => { checkingRelease = null; releaseController = null })
  return checkingRelease
}

async function readLatestRelease(force, signal) {
  const now = Date.now()
  if (!force && updateCache.value && now - updateCache.at < UPDATE_CACHE_MS) return updateCache.value
  try {
    const { notice: value, installer } = await checkRelease(app.getVersion(), !!installation,
      { endpoint: updateEndpoint, fetchImpl: updateRequest, signal })
    signal.throwIfAborted()
    updateCache.installer = installer
    updateCache.at = now
    updateCache.value = value
    return value
  } catch (error) {
    if (!signal.aborted) {
      updateCache.at = 0
      updateCache.installer = null
      updateCache.value = null
    }
    return { ok: false, routeFailures: error?.routeFailures,
      error: signal.aborted ? '已停止检查' : updateEndpoint !== latestEndpoint ? '开发更新源检查失败' : (error?.message || '更新信息不可用') }
  }
}

async function installUpdate(version) {
  const asset = updateCache.installer
  if (!installation || !asset || asset.version !== version || updater.state.phase !== 'ready' ||
      preparingInstall || restartRequested || quitInProgress || !workbenchService) return { ok: false, error: '安装包尚未就绪。' }
  if (editorHost.active || storageOperationActive || workbenchService.liveUpdateBlockReason()) return { ok: false, waiting: true }
  preparingInstall = true
  let held = false
  try {
    const installer = await updater.prepare(asset)
    if (!installer && updater.state.phase === 'connecting') return { ok: false, repairing: true }
    if (!installer) return { ok: false, error: updater.state.error || '安装前校验失败，请重新下载。' }
    if (editorHost.active || storageOperationActive || quitInProgress || restartRequested || workbenchService.holdForLiveRestart()) {
      return { ok: false, waiting: true }
    }
    held = true
    const start = await prepareHandoff({ installation: { ...installation, previous: updater.rollbackPath }, helper: join(runtimeDir, 'StudioUpdate.exe'), installer, asset, directory: updateDirectory })
    const grant = await start()
    if (quitInProgress || restartRequested) return { ok: false, error: '工作台正在退出。' }
    finishInstall = grant
    allowClose = true
    setImmediate(() => app.quit())
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error.code ? '准备安装失败，请检查磁盘空间或手动安装。' : error.message }
  } finally {
    if (!finishInstall) {
      if (held) workbenchService.releaseRestartHold()
      updater.restore()
      preparingInstall = false
    }
  }
}

async function openExternal(rawUrl) {  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, error: '链接地址无效。' }
  }
  if (url.protocol !== 'https:' || !platformHosts.has(url.hostname) || url.port || url.username || url.password) {
    return { ok: false, error: '该链接无法由工作台打开。' }
  }
  await shell.openExternal(url.href)
  return { ok: true }
}

function sealSecret(value) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用。')
  return safeStorage.encryptString(value).toString('base64')
}

function openSecret(encoded) {
  return safeStorage.decryptString(Buffer.from(encoded, 'base64'))
}

async function ensureWorkbenchService() {
  if (!usage.hasAccepted()) throw new Error('请先启用工作台。')
  if (workbenchService) return workbenchService
  if (!startup) {
    startup = import('./runtime/service.mjs')
      .then(({ startDesktopService }) => startDesktopService({
        dataDir,
        sessionToken,
        pluginTrust: JSON.parse(readFileSync(join(root,'plugin-trust.json'),'utf8')).filter(k=>k.fingerprint&&k.bundleIds?.length&&!k.publisherId.startsWith('local.')),
        pluginPolicies:JSON.parse(readFileSync(join(root,'plugin-policies.json'),'utf8')),
        allowUnsignedPlugins:(()=>{try{const policy=JSON.parse(readFileSync(join(root,'plugin-signing.json'),'utf8'));return policy.mode==='disabled'&&policy.scope==='local-plugin-development'}catch{return false}})(),
        pluginWorkerPath: join(runtimeDir,'worker.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
        appVersion: app.getVersion(),
        modelRegistry:true,
        sealSecret,
        openSecret,
        recordCreativeTask: id => usage.recordCreativeTask(id),
        openExternal,
      }))
      .then(service => {
        workbenchService = service
        return service
      })
      .finally(() => { startup = undefined })
  }
  return startup
}

async function openWorkbench() {
  try {
    await ensureWorkbenchService()
    if (!window || window.isDestroyed()) return { ok: false, error: '工作台窗口已关闭。' }
    await window.loadURL(WORKBENCH_URL)
    return { ok: true }
  } catch (error) {
    if (!app.isPackaged) console.error(error.message)
    return { ok: false, error: '本地工作台启动失败，请重试。' }
  }
}

async function showTerms() {
  await window?.loadURL(ONBOARDING_URL)
  return { ok: true }
}

function checkLiveRelease() {
  if (!liveRelease || quitInProgress || restartRequested || !window || window.isDestroyed()) return
  const target = liveRelease.nextBuild()
  if (!target) {
    if (livePending) {
      livePending = undefined
      liveRelease.report(liveRendererReady ? 'ready' : 'starting')
    }
    return
  }
  if (livePending?.target !== target) livePending = { target, reason: 'not-ready' }
  const busy = ((editorHost.active || storageOperationActive) && 'busy') || workbenchService?.liveUpdateBlockReason()
  liveRelease.report('waiting', target, busy || livePending.reason)
  if (!busy && livePending.reason !== 'invalid' && !window.webContents.isDestroyed() &&
      window.webContents.mainFrame?.url.split(/[?#]/, 1)[0] === WORKBENCH_URL) {
    // The mounted workbench answers only after it has checked and saved its data.
    // A subframe or delayed page navigation must never suppress this pulse.
    if (!livePending.version) {
      try {
        if (!liveRelease.verifyBuild(target)) throw Error('invalid')
        const meta = JSON.parse(readFileSync(join(liveRelease.root,'versions',target,'resources','app.asar','package.json'),'utf8'))
        if (!/^\d+\.\d+\.\d+$/.test(meta.version)) throw Error('invalid')
        livePending.version = meta.version
        livePending.reason = 'confirmation'
      } catch { livePending.reason = 'invalid'; return }
    }
    window.webContents.send('studio:live-update', target, livePending.version)
  }
}

function observeLiveRelease() {
  if (!liveRelease) return
  try {
    liveWatcher = watch(liveRelease.root, { persistent: false }, (_event, filename) => {
      if (filename === 'current' || !filename) checkLiveRelease()
    })
    liveWatcher.on('error', () => liveWatcher.close())
  } catch { /* Polling also handles replacement and transient file access. */ }
  liveTimer = setInterval(checkLiveRelease, LIVE_UPDATE_DELAY)
  liveTimer.unref()
  checkLiveRelease()
}

function relaunchStudio() {
  if (liveRelease) {
    app.relaunch({ execPath: liveRelease.launcher, args: [] })
    return
  }
  app.relaunch({ args: process.argv.slice(1).filter(arg => !['--updated', '--update-restored'].includes(arg)) })
}

function requestRestart() {
  if(editorHost.active)return {ok:false,error:'请先保存或关闭本地编辑。'}
  restartRequested = true
  setImmediate(() => app.quit())
  return { ok: true }
}

function storageCommand(callback) {
  return async (...args) => {
    if (!workbenchService || !usage.hasAccepted() || restartRequested || quitInProgress || preparingInstall) return { ok: false, error: '工作台暂不可用。' }
    if (storageOperationActive) return { ok: false, error: '正在处理另一项储存操作。' }
    storageOperationActive = true
    try {
      return { ok: true, ...await callback(workbenchService.storage, window.webContents.session, ...args) }
    } catch (cause) {
      return { ok: false, error: cause?.status ? cause.message : '本机储存操作失败，请检查磁盘后重试。' }
    } finally { storageOperationActive = false }
  }
}

async function storageSnapshot(storage, studioSession) {
  const [state, browserBytes] = await Promise.all([storage.summary(), studioSession.getCacheSize().catch(() => 0)])
  return { ...state, cacheBytes: state.coverCache.bytes + browserBytes }
}

const CHANNEL_BACKUP_LIMIT = 8 * 1024 * 1024

async function readChannelBackup(path) {
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > CHANNEL_BACKUP_LIMIT) throw new Error('Invalid backup size')
    const buffer = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset > info.size) throw new Error('Backup changed during read')
    return JSON.parse(buffer.subarray(0, offset).toString('utf8'))
  } finally { await file.close() }
}

async function exportChannelSettings() {
  const { response } = await dialog.showMessageBox(window, {
    type: 'question', title: '导出渠道配置', message: '选择备份内容',
    detail: '普通备份包含渠道、分组、模型和本地功能路由。完整备份还会包含明文 API Key 与高级配置，请妥善保管。',
    buttons: ['仅导出配置', '包含密钥', '取消'], defaultId: 0, cancelId: 2, noLink: true,
  })
  if (response === 2 || quitInProgress) return { canceled: true }
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: '保存渠道备份', defaultPath: join(app.getPath('documents'), 'walangx-channels.json'),
    filters: [{ name: '工作台配置', extensions: ['json'] }],
  })
  if (canceled || !filePath || quitInProgress) return { canceled: true }
  const document = await workbenchService.channelSettings.export(response === 1)
  if (!await writeBackup(filePath, document)) return { ok: false, error: '配置备份超过 8 MB。' }
  return { count: document.channels.length }
}

async function writeBackup(filePath, document) {
  const bytes = Buffer.from(JSON.stringify(document, null, 2), 'utf8')
  if (bytes.length > CHANNEL_BACKUP_LIMIT) return false
  const temporary = join(dirname(filePath), `.${basename(filePath)}.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    try { await file.writeFile(bytes); await file.sync() } finally { await file.close() }
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  return true
}

async function importChannelSettings() {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: '导入渠道配置', properties: ['openFile'],
    filters: [{ name: '工作台配置', extensions: ['json'] }],
  })
  if (canceled || !filePaths[0] || quitInProgress) return { canceled: true }
  let document
  try { document = await readChannelBackup(filePaths[0]) }
  catch { return { ok: false, error: '无法读取配置，请选择不超过 8 MB 的有效 JSON 文件。' } }
  if (quitInProgress || restartRequested) return { canceled: true }
  const count = await workbenchService.channelSettings.import(document)
  return { count }
}

async function exportCallScripts(_storage, _session, id) {
  if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) return { ok: false, error: '脚本标识无效。' }
  const document = workbenchService.callScripts.export(id)
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: id ? '导出调用脚本' : '导出全部调用脚本',
    defaultPath: join(app.getPath('documents'), id ? `${id}.call-scripts.json` : 'walangx.call-scripts.json'),
    filters: [{ name: '调用脚本包', extensions: ['json'] }],
  })
  if (canceled || !filePath || quitInProgress) return { canceled: true }
  if (!await writeBackup(filePath, document)) return { ok: false, error: '脚本包超过 8 MB。' }
  return { count: document.scripts.length }
}

async function importCallScripts() {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: '导入调用脚本包', properties: ['openFile'],
    filters: [{ name: '调用脚本包', extensions: ['json'] }],
  })
  if (canceled || !filePaths[0] || quitInProgress || restartRequested) return { canceled: true }
  let document
  try { document = await readChannelBackup(filePaths[0]) }
  catch { return { ok: false, error: '请选择不超过 8 MB 的有效脚本包 JSON 文件。' } }
  if (quitInProgress || restartRequested) return { canceled: true }
  return workbenchService.callScripts.import(document)
}

function registerIpc() {
  function register(name, callback, pageUrl) {
    const pagePath = pageUrl && new URL(pageUrl).pathname
    ipcMain.handle('studio:' + name, (event, ...args) => {
      const frame = event.senderFrame
      if (event.sender !== window?.webContents || frame?.parent || !isStudioUrl(frame?.url)
        || (pagePath && new URL(frame.url).pathname !== pagePath)) {
        throw new Error('Window is not authorized')
      }
      return callback(...args)
    })
  }
  register('get-terms', () => ({
    ...configuration.terms,
    development: configuration.release !== true,
    activated: usage.hasAccepted(),
    pending: usage.isPending(),
    workbenchReady: Boolean(workbenchService),
  }), ONBOARDING_URL)
  register('accept-terms', () => usage.accept(), ONBOARDING_URL)
  register('open-workbench', openWorkbench, ONBOARDING_URL)
  register('show-terms', showTerms)
  register('open-external', rawUrl => {
    if (!usage.hasAccepted()) return { ok: false, error: '请先启用工作台。' }
    return openExternal(rawUrl)
  })
  register('open-velapi', async () => {
    if (!usage.hasAccepted()) return { ok: false, error: '请先启用工作台。' }
    try {
      await shell.openExternal('http://api.velapi.cc/')
      return { ok: true }
    } catch {
      return { ok: false, error: '浏览器打开失败，请手动访问 api.velapi.cc。' }
    }
  }, WORKBENCH_URL)
  register('open-project-repository', async () => {
    await shell.openExternal(`https://github.com/${UPDATE_REPOSITORY}`)
  }, WORKBENCH_URL)
  register('check-update', force => checkUpdate(force === true), WORKBENCH_URL)
  register('update-state', () => updater.state, WORKBENCH_URL)
  let downloadGeneration = 0
  register('download-update', async version => {
    const generation = downloadGeneration
    if (checkingRelease) await checkingRelease
    if (generation !== downloadGeneration) return { ok: false, error: '下载操作已停止。' }
    const asset = updateCache.installer
    if (!asset || version !== asset.version || !installation || quitInProgress || restartRequested || preparingInstall) {
      return { ok: false, error: '安装包信息已变化，请重新检查更新。' }
    }
    if (!updater.start(asset)) return { ok: false, error: '更新任务正在进行。' }
    return { ok: true }
  }, WORKBENCH_URL)
  async function stopDownload(command) {
    downloadGeneration++
    releaseController?.abort()
    await updater[command]()
    return updater.state
  }
  register('pause-update', () => stopDownload('pause'), WORKBENCH_URL)
  register('cancel-update', () => stopDownload('cancel'), WORKBENCH_URL)
  register('install-update', installUpdate, WORKBENCH_URL)
  register('image-action', async (action, bytes, name) => {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 128 * 1024 ** 2) return {ok:false,error:'无效或过大的图片。'}
    const data = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    const signature=data.subarray(0,12).toString('hex')
    const ext=signature.startsWith('89504e470d0a1a0a')?'png':signature.startsWith('ffd8ff')?'jpg':/^52494646.{8}57454250/.test(signature)?'webp':signature.startsWith('47494638')?'gif':''
    if (!ext) return {ok:false,error:'不支持的图片格式。'}
    if (action==='copy') {
      const image=nativeImage.createFromBuffer(data)
      if (image.isEmpty()) return {ok:false,error:'图片解码失败。'}
      clipboard.writeImage(image)
      return {ok:true}
    }
    if (action!=='save') return {ok:false}
    const base=basename(String(name||'图片')).replace(/\.[^.]+$/,'').replace(/[<>:"|?*\x00-\x1f]/g,'_').slice(0,100)||'图片'
    const {filePath,canceled}=await dialog.showSaveDialog(window,{title:'图片另存为',defaultPath:join(rememberedDirectory('lastImageSaveDirectory')||app.getPath('pictures'),base+'.'+ext),filters:[{name:ext.toUpperCase()+' 图片',extensions:[ext]}]})
    if (canceled || !filePath) return {canceled:true}
    if (!filePath.toLowerCase().endsWith('.'+ext)) return {ok:false,error:'请保留原图扩展名。'}
    const handle=await open(filePath,'w')
    try { await handle.writeFile(data) } finally { await handle.close() }
    savePreferences({ lastImageSaveDirectory: dirname(filePath) })
    return {ok:true}
  }, WORKBENCH_URL)
  register('copy-text', text => {
    if (typeof text !== 'string' || !text.trim() || text.length > 1_000_000) return { ok: false }
    clipboard.writeText(text)
    return { ok: true }
  }, WORKBENCH_URL)
  register('open-update-page', async rawUrl => {
    let url
    if (rawUrl === 'release' && updateCache.value?.version) rawUrl = 'https://github.com/' + UPDATE_REPOSITORY + '/releases/tag/v' + updateCache.value.version
    try { url = new URL(rawUrl) } catch { return { ok: false, error: '更新地址无效。' } }
    // Only the exact first-party download endpoint or an official release page.
    const githubPage = url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username && !url.password
      && url.pathname.startsWith(`/${UPDATE_REPOSITORY}/releases/`)
    if (url.href !== manualDownload && url.href !== 'https://walangx.cn/downloads/studio/SHA256SUMS.txt' && !githubPage) {
      return { ok: false, error: '该链接无法由工作台打开。' }
    }
    await shell.openExternal(url.href)
    return { ok: true }
  }, WORKBENCH_URL)
  register('exit', () => { app.quit() }, ONBOARDING_URL)
  register('live-workbench-ready', () => {
    const version = app.getVersion()
    if (!liveRelease) return { buildId: '', version, installed: !!installation, restored: process.argv.includes('--update-restored') }
    liveRendererReady = true
    liveRelease.report('ready')
    setImmediate(checkLiveRelease)
    return { buildId: liveRelease.id, version }
  }, WORKBENCH_URL)
  register('live-release-notes', target => {
    if(!liveRelease||target!==liveRelease.nextBuild())return null
    const file=join(liveRelease.root,'versions',target,'update-notes.json')
    if(!existsSync(file))return null
    const value=JSON.parse(readFileSync(file,'utf8'))
    return value&&Array.isArray(value.entries)?value:null
  }, WORKBENCH_URL)
  register('defer-live-update', (target, reason) => {
    if (!liveRelease || livePending?.target !== target) return
    livePending.reason = LIVE_EDITOR_REASONS.has(reason) ? reason : 'busy'
    liveRelease.report('waiting', target, livePending.reason)
  }, WORKBENCH_URL)
  register('apply-live-update', target => {
    if (!liveRelease || !target || liveRelease.nextBuild() !== target || restartRequested || quitInProgress || editorHost.active || storageOperationActive || !workbenchService) {
      return { ok: false }
    }
    if (!liveRelease.verifyBuild(target)) {
      if (livePending?.target === target) livePending.reason = 'invalid'
      liveRelease.report('waiting', target, 'invalid')
      return { ok: false, invalid: true }
    }
    const reason = workbenchService.holdForLiveRestart()
    if (reason) {
      liveRelease.report('waiting', target, reason)
      return { ok: false }
    }
    liveRelease.report('waiting', target, 'restarting')
    return requestRestart()
  }, WORKBENCH_URL)
  register('restart', () => {
    if (restartRequested) return { ok: true }
    if (quitInProgress) return { ok: false, error: '程序正在退出。' }
    if (preparingInstall) return { ok: false, error: '正在准备安装更新。' }
    if (liveRelease && !existsSync(liveRelease.launcher)) {
      return { ok: false, error: '找不到工作台启动文件，请先恢复该文件。' }
    }
    return requestRestart()
  }, WORKBENCH_URL)
  register('get-preferences', () => ({
    closeBehavior: preferences.closeBehavior,
  }))
  register('set-close-behavior', mode => {
    if (!CLOSE_BEHAVIORS.has(mode)) throw new Error('无效的关闭行为')
    return savePreferences({ closeBehavior: mode })
  })
  register('import-channel-settings', storageCommand(importChannelSettings), WORKBENCH_URL)
  register('local-edit',request=>{
    if(!workbenchService||!usage.hasAccepted()||quitInProgress||restartRequested||preparingInstall)return {error:'工作台暂不可用。'}
    return editorHost.call(request)
  },WORKBENCH_URL)
  register('project-export',storageCommand(async (_storage,_session,id,options,name)=>{
    const safeName=String(name||'画布项目').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,60)
    const {canceled,filePath}=await dialog.showSaveDialog(window,{title:'导出画布项目',defaultPath:`${safeName}.zip`,filters:[{name:'画布项目 ZIP',extensions:['zip']}]})
    if(canceled||!filePath)return {cancelled:true}
    if(!/\.zip$/i.test(filePath))return {ok:false,error:'请选择 .zip 文件名。'}
    return workbenchService.projectArchive.export(id,options,filePath)
  }),WORKBENCH_URL)
  register('project-import',storageCommand(async()=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(window,{title:'导入为新画布项目',properties:['openFile'],filters:[{name:'画布项目 ZIP',extensions:['zip']}]})
    if(canceled||!filePaths.length)return {cancelled:true}
    return workbenchService.projectArchive.import(filePaths[0])
  }),WORKBENCH_URL)
  register('export-channel-settings', storageCommand(exportChannelSettings), WORKBENCH_URL)
  register('import-call-scripts', storageCommand(importCallScripts), WORKBENCH_URL)
  register('export-call-scripts', storageCommand(exportCallScripts), WORKBENCH_URL)
  const readProgramSpace = createProgramSpaceReader(process.execPath)
  register('get-program-space', () => readProgramSpace(), WORKBENCH_URL)
  register('get-storage', storageCommand(storageSnapshot), WORKBENCH_URL)
  register('plugin-studio',storageCommand(async (_storage,_session,r)=>{
    const {requestId,method}=r
    const local={}
    try{
      if(method==='vision.confirm')local.confirmVision=async card=>(await dialog.showMessageBox(window,{
        type:'question',title:'确认独立视觉模型费用',message:`${card.model} · ${card.purpose}`,
        detail:`${card.estimate.display}\n本次将向 ${card.provider} 发送 ${card.images.length} 张图片：\n${card.images.map(i=>`${i.kind} · ${i.width}×${i.height} · ${i.sha256}`).join('\n')}\n仅授权本次，不授权生产。`,
        buttons:['取消','确认费用并提交视觉分析'],defaultId:0,cancelId:0})).response===1
      if(method==='memory.confirm')local.confirmMemory=async card=>(await dialog.showMessageBox(window,{
        type:'question',title:'确认保存项目经验',message:`${card.bundleId} · ${card.kind}`,detail:card.text,
        buttons:['取消','确认记录'],defaultId:0,cancelId:0})).response===1
      if(method==='media.confirm')local.confirmFee=async row=>{
        const result=await dialog.showMessageBox(window,{type:'question',title:'确认单项生图费用',
          message:`${row.title} · ${row.model} · 1 张透明 PNG`,
          detail:`${row.estimate.display}\n模型：${row.modelId} · ${row.ratio} · ${row.resolution}\n将向此模型发送以下提示词和 1 张完整参考原件（SHA-256 ${row.sourceSha256}）。\n${row.prompt}\n仅授权本次请求，重试需另行确认。`,
          buttons:['取消','确认费用并生成 1 张'],defaultId:0,cancelId:0})
        return result.response===1
      }
      if(method==='attachments.import'||method==='attachments.export'){
        const importing=method==='attachments.import'
        const {canceled,filePaths}=await dialog.showOpenDialog(window,importing?
          {title:'选择独立生产附件',properties:['openFile'],filters:[{name:'分层、校样及核验',extensions:['psd','tif','tiff','png','json']}]}:
          {title:'选择导出目录',properties:['openDirectory','createDirectory']})
        if(canceled||!filePaths.length)return {requestId,data:{cancelled:true}}
        if(importing){
          const file=await open(filePaths[0],'r')
          try{
            const stat=await file.stat(),filename=basename(filePaths[0])
            if(!stat.isFile()||stat.size>128*1024**2)throw Error('SIZE_LIMIT')
            const mime=({psd:'image/vnd.adobe.photoshop',tif:'image/tiff',tiff:'image/tiff',png:'image/png',json:'application/json'})[filename.split('.').pop().toLowerCase()]
            local.file={filename,mime,buffer:await file.readFile()}
          }finally{await file.close()}
        }else local.directory=filePaths[0]
      }
      if(['documents.start','delivery.resolve'].includes(method)){
        const production=method==='delivery.resolve'
        const reply=await dialog.showMessageBox(window,{type:'question',title:production?'核对生产审批':'连接本机 Photoshop',message:production?'确认本次生产决定？':'在空闲 Photoshop 中新建副本文档？',detail:production?`${r.params.decision} · ${r.params.bindingDigest}`:`${r.params.width} × ${r.params.height} · ${r.params.layers?.length} 层 · ${r.params.format}`,buttons:['取消','确认'],defaultId:0,cancelId:0})
        if(reply.response!==1)return {requestId,data:{cancelled:true}}
      }
      return {requestId,data:await workbenchService.plugins.studio(r,local)}
    }catch(e){const code=e.code||'STUDIO_FAILED';return {requestId,ok:false,error:{code,message:code,retryable:code==='BUSY'}}}
  }),WORKBENCH_URL)
  // Only these fixed operations cross the privileged boundary. The renderer
  // never chooses a filesystem path for package loading, signing or export.
  let pickedBundle
  register('plugin-manage',storageCommand(async (_storage,_session,method,params={})=>{
    const requestId=randomBytes(16).toString('hex')
    try {
      const plugins=workbenchService.plugins
      if(method==='bundles.dropInspect'){
        const name=String(params?.name||'').slice(0,260)
        if(!/\.(wlplugin|zip)$/i.test(name))throw Object.assign(new Error(),{code:'UNSUPPORTED_FILE'})
        const raw=params?.bytes
        let bytes
        if(raw instanceof ArrayBuffer)bytes=Buffer.from(new Uint8Array(raw))
        else if(ArrayBuffer.isView(raw))bytes=Buffer.from(new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength))
        else throw Object.assign(new Error(),{code:'PACKAGE_INVALID'})
        if(bytes.length<22||bytes.length>128*1024*1024)throw Object.assign(new Error(),{code:'LIMIT_EXCEEDED'})
        pickedBundle=null
        const info=await plugins.manage('bundles.inspect',{buffer:bytes})
        const packageRef=randomBytes(24).toString('hex')
        if(info.compatible&&info.signatureValid)pickedBundle={buffer:bytes,packageRef,info,expires:Date.now()+300000}
        return {requestId,data:{...info,cancelled:false,packageRef,fileName:name,dropped:true}}
      }
      if(method==='bundles.pick'){
        pickedBundle=null
        const {canceled,filePaths}=await dialog.showOpenDialog(window,{title:'选择智能体捆绑包',properties:['openFile'],filters:[{name:'工作台插件',extensions:['wlplugin']}]})
        if(canceled||!filePaths[0])return {requestId,data:{cancelled:true}}
        const file=await open(filePaths[0],'r')
        try {
          const stat=await file.stat()
          if(!stat.isFile()||stat.size>128*1024*1024)throw Object.assign(new Error(),{code:'LIMIT_EXCEEDED'})
          const buffer=await file.readFile()
          const info=await plugins.manage('bundles.inspect',{buffer})
          const packageRef=randomBytes(24).toString('hex')
          if(info.compatible&&info.signatureValid)pickedBundle={buffer,packageRef,info,expires:Date.now()+300000}
          return {requestId,data:{...info,cancelled:false,packageRef}}
        }finally{await file.close()}
      }
      const clean={...params};delete clean.buffer
      if(['bundles.inspect','bundles.install','bundles.upgrade'].includes(method)){
        if(!pickedBundle||pickedBundle.packageRef!==clean.packageRef||pickedBundle.expires<Date.now())throw Object.assign(new Error(),{code:'STALE_HANDLE'})
        clean.buffer=pickedBundle.buffer
        if(method!=='bundles.inspect')pickedBundle=null
      }
      return {requestId,data:await plugins.manage(method,clean)}
    }catch(e){return {ok:false,requestId,error:{code:e.code||'PACKAGE_INVALID',message:e.code||'捆绑包检查失败'}}}
  }),WORKBENCH_URL)
  register('plugin-review',storageCommand(async (_storage,_session,envelope)=>{
    if(envelope?.method!=='reviews.resolve')return {ok:false,error:{code:'PERMISSION_DENIED'}}
    return workbenchService.plugins.rpc(envelope,{human:true})
  }),WORKBENCH_URL)
  register('plugin-export',storageCommand(async (_storage,_session,request)=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(window,{title:'导出项目插件文件',properties:['openDirectory','createDirectory']})
    if(canceled||!filePaths[0])return {cancelled:true,items:[]}
    return workbenchService.plugins.ledger.exportFiles(request,filePaths[0])
  }),WORKBENCH_URL)
  register('export-assets', storageCommand(async (storage, _studioSession, ids) => {
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
      return { ok: false, error: '请选择有效的素材。' }
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: '选择素材另存为目录', properties: ['openDirectory', 'createDirectory'],
      defaultPath: rememberedDirectory('lastExportDirectory') || app.getPath('downloads'), buttonLabel: '另存到此文件夹',
    })
    if (canceled || !filePaths[0] || quitInProgress || restartRequested) return { canceled: true }
    const directory = filePaths[0]
    const results = await storage.exportOriginals(directory, [...new Set(ids)])
    savePreferences({ lastExportDirectory: directory })
    return { directory, results }
  }), WORKBENCH_URL)
  register('choose-storage-folder', storageCommand(async (storage, studioSession, kind) => {
    if (kind !== 'image' && kind !== 'video') return { ok: false, error: '未知的媒体储存类别。' }
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: kind === 'image' ? '选择新图片的储存位置' : '选择新视频的储存位置',
      properties: ['openDirectory'],
      defaultPath: app.getPath('documents'),
      buttonLabel: '使用此文件夹',
    })
    if (canceled || !filePaths[0] || quitInProgress) return { canceled: true }
    storage.choose(kind, filePaths[0])
    return storageSnapshot(storage, studioSession)
  }), WORKBENCH_URL)
  register('reset-storage-folder', storageCommand(async (storage, studioSession, kind) => {
    storage.choose(kind)
    return storageSnapshot(storage, studioSession)
  }), WORKBENCH_URL)
  register('open-storage-folder', storageCommand(async (storage, _studioSession, kind, assetId) => {
    if (assetId !== undefined) {
      if (kind === 'asset') {
        shell.showItemInFolder(storage.locateOriginal(assetId))
        return {}
      }
      if (kind !== 'image') return { ok: false, error: '请选择图片。' }
      const original = await storage.prepareImageFile(assetId, app.getPath('pictures'))
      shell.showItemInFolder(original)
      return {}
    }
    const failure = await shell.openPath(storage.reveal(kind))
    return failure ? { ok: false, error: '打开目录失败，请检查磁盘是否可用。' } : {}
  }), WORKBENCH_URL)
  register('clear-local-cache', storageCommand(async (storage, studioSession) => {
    await storage.clearCovers()
    await studioSession.clearCache()
    return storageSnapshot(storage, studioSession)
  }), WORKBENCH_URL)
}

function protectRenderer(studioSession) {
  studioSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  studioSession.setPermissionCheckHandler(() => false)
  studioSession.webRequest.onBeforeRequest(({ url }, reply) => {
    reply({ cancel: /^(https?|wss?|ftp|file):/i.test(url) })
  })
}

async function boot() {
  usage = createDesktopUsage({
    databasePath: join(dataDir, 'usage.sqlite'),
    endpoint: configuration.usageEndpoint,
    termsVersion: configuration.terms.version,
  })
  const partition = 'persist:walangx-studio'
  const studioSession = session.fromPartition(partition)
  protectRenderer(studioSession)
  studioSession.protocol.handle(STUDIO_SCHEME, createStudioHandler({
    onboardingDir: join(root, 'onboarding'),
    workbenchDir: join(runtimeDir, 'workbench'),
    getService: () => workbenchService,
    sessionToken,
  }))

  Menu.setApplicationMenu(null)
  registerIpc()
  const savedWindow = readWindowState()
  const display=savedWindow.bounds?screen.getDisplayMatching(savedWindow.bounds):screen.getPrimaryDisplay()
  const initialBounds=savedWindow.maximized?display.workArea:savedWindow.bounds
  window = new BrowserWindow({
    width: initialBounds?.width ?? 1360,
    height: initialBounds?.height ?? 900,
    ...(initialBounds ? { x:initialBounds.x, y:initialBounds.y } : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    backgroundColor: '#120d18',
    autoHideMenuBar: true,
    title: '浪浪创意工作台',
    ...(app.isPackaged ? {} : { icon: join(root, 'build', 'icon.png') }),
    webPreferences: {
      partition,
      preload: join(root, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  })
  // The compositor may signal ready while only the background has painted.
  // Keep the launcher visible until the document also has a first frame.
  const initialWindow=window
  let shown=false,paintReady=false,documentReady=false,showFallback,splash
  function showInitial(force=false){
    if(shown || initialWindow.isDestroyed() || quitInProgress || (!force && !(paintReady && documentReady)))return
    shown=true
    clearTimeout(showFallback)
    initialWindow.show()
    if(savedWindow.maximized){
      const w=display.workArea
      initialRestoreBounds=savedWindow.bounds||{x:w.x+Math.round(w.width*.1),y:w.y+Math.round(w.height*.1),width:Math.round(w.width*.8),height:Math.round(w.height*.8)}
      initialWindow.maximize()
      initialWindow.once('unmaximize',()=>{
        if(initialWindow.isDestroyed()||quitInProgress)return
        initialWindow.setBounds(initialRestoreBounds)
        initialRestoreBounds=null
      })
    }
    if(!splash?.active && documentReady)initialWindow.webContents.send('studio:launch-visible',false)
  }
  if(usage.hasAccepted()){
    try{splash=mountLaunchView(initialWindow,runtimeDir,()=>showInitial(true))}catch{}
  }
  const finishSplash=event=>{if(event.sender===initialWindow.webContents)void splash?.finish()}
  ipcMain.on('studio:launch-finished',finishSplash)
  initialWindow.once('closed',()=>ipcMain.off('studio:launch-finished',finishSplash))
  initialWindow.once('ready-to-show',()=>{
    if(shown)return
    paintReady=true
    showFallback=setTimeout(()=>showInitial(true),2500)
    showInitial()
  })
  initialWindow.webContents.once('dom-ready',()=>{
    if(splash)splash.ready.then(ok=>{if(!initialWindow.isDestroyed())initialWindow.webContents.send('studio:launch-visible',ok&&splash.active)})
    initialWindow.webContents.executeJavaScript('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
      .then(()=>{documentReady=true;showInitial()}).catch(()=>{})
  })
  initialWindow.once('closed',()=>clearTimeout(showFallback))
  for (const eventName of ['resize', 'move', 'maximize', 'unmaximize', 'close']) {
    window.on(eventName, scheduleWindowStateSave)
  }
  window.on('close', event => {
    if(editorHost.active&&!shuttingDown&&!quitInProgress){event.preventDefault();window.webContents.send('studio:editor-close');return}
    if (allowClose || shuttingDown) return
    const mode = preferences.closeBehavior
    if (mode === 'quit') return
    event.preventDefault()
    if (mode === 'minimize') { hideToTray(); return }
    void promptCloseBehavior()   // 首次关闭：询问并可选记住
  })
  if (primaryInstance) liveRelease?.report('starting')
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) { liveRendererReady = false;void editorHost.dispose() }
  })
  window.webContents.on('render-process-gone', () => { liveRendererReady = false;void editorHost.dispose() })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isStudioUrl(url)) event.preventDefault()
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (usage.hasAccepted()) void openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  if(splash)await Promise.race([splash.ready,new Promise(resolve=>setTimeout(resolve,1500))])
  const initial = usage.hasAccepted() && (await openWorkbench()).ok
  if(!initial)void splash?.finish()
  if (!initial) await window.loadURL(ONBOARDING_URL)
  observeLiveRelease()
  usageTimer = setInterval(() => { void usage.flush().catch(() => {}) }, usageIntervalMs)
  usageTimer.unref()
}

if (primaryInstance) {
  app.on('second-instance', () => {
    displayWindow()
    checkLiveRelease()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if(editorHost.active&&!shuttingDown&&!quitInProgress&&window&&!window.isDestroyed()){event.preventDefault();displayWindow();window.webContents.send('studio:editor-close');return}
    if (shuttingDown || !usage) return
    event.preventDefault()
    if (quitInProgress) return
    quitInProgress = true
    persistWindowState()
    clearInterval(usageTimer)
    clearInterval(liveTimer)
    liveWatcher?.close()
    void (async () => {
      try {
        releaseController?.abort()
        await updater.pause()
        if (startup) await startup.catch(() => {})
        await editorHost.dispose()
        try { await workbenchService?.close() } finally { await usage.close() }
        if (finishInstall) await finishInstall()
      } catch {
        if (finishInstall) {
          dialog.showErrorBox('更新已暂停', '工作台未正常完成保存，保留原版本。请重新打开后再试。')
          restartRequested = true
        }
      } finally {
        shuttingDown = true
        try { if (restartRequested) relaunchStudio() } finally { app.quit() }
      }
    })().catch(() => {})
  })
  app.whenReady().then(boot).catch(error => {
    console.error('Desktop startup failed:', error.message)
    app.exit(1)
  })
}
