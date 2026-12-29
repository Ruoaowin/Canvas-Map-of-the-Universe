const { contextBridge, ipcRenderer, webUtils } = require('electron')

function invoke(name, ...args) {
  return ipcRenderer.invoke('studio:' + name, ...args)
}

const launchVisible=new Promise(resolve=>ipcRenderer.once('studio:launch-visible',(_,independent)=>resolve(!!independent)))
contextBridge.exposeInMainWorld('walangxDesktop', Object.freeze({
  launchVisible:()=>launchVisible,
  finishLaunch:()=>ipcRenderer.send('studio:launch-finished'),
  // Returns the real local path for a File chosen by the user. Clipboard blobs
  // and synthetic files return an empty string and keep their managed upload path.
  localFilePath: file => {
    try { return webUtils.getPathForFile(file) || '' } catch { return '' }
  },
  getTerms: () => invoke('get-terms'),
  acceptTerms: () => invoke('accept-terms'),
  openWorkbench: () => invoke('open-workbench'),
  showTerms: () => invoke('show-terms'),
  openExternal: url => invoke('open-external', url),
  openProjectRepository: () => invoke('open-project-repository'),
  openVelapi: () => invoke('open-velapi'),
  checkUpdate: force => invoke('check-update', force === true),
  downloadUpdate: version => invoke('download-update', version),
  pauseUpdate: () => invoke('pause-update'),
  cancelUpdate: () => invoke('cancel-update'),
  updateState: () => invoke('update-state'),
  installUpdate: version => invoke('install-update', version),
  onUpdateState: callback => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('studio:update-state', listener)
    return () => ipcRenderer.removeListener('studio:update-state', listener)
  },
  openUpdatePage: url => invoke('open-update-page', url),
  imageAction: (action, bytes, name) => invoke('image-action', action, bytes, name),
  exportAssets: ids => invoke('export-assets', ids),
  localEdit: request=>invoke('local-edit',request),
  onEditorClose:callback=>{
    if(typeof callback!=='function')return ()=>{}
    const listener=()=>callback()
    ipcRenderer.on('studio:editor-close',listener)
    return ()=>ipcRenderer.removeListener('studio:editor-close',listener)
  },
  exportProject: (id,options,name) => invoke('project-export',id,options,name),
  importProject: () => invoke('project-import'),
  pluginManage: (method,params) => invoke('plugin-manage',method,params),
  pluginStudio: envelope => invoke('plugin-studio',envelope),
  resolvePluginReview: envelope => invoke('plugin-review',envelope),
  exportPluginFiles: request => invoke('plugin-export',request),
  copyText: text => invoke('copy-text', text),
  exit: () => invoke('exit'),
  restart: () => invoke('restart'),
  markWorkbenchReady: () => invoke('live-workbench-ready'),
  liveReleaseNotes: target => invoke('live-release-notes', target),
  deferLiveUpdate: (buildId, reason) => invoke('defer-live-update', buildId, reason),
  applyLiveUpdate: buildId => invoke('apply-live-update', buildId),
  onLiveUpdate: callback => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, buildId, version) => callback(buildId, version)
    ipcRenderer.on('studio:live-update', listener)
    return () => ipcRenderer.removeListener('studio:live-update', listener)
  },
  getPreferences: () => invoke('get-preferences'),
  setCloseBehavior: mode => invoke('set-close-behavior', mode),
  importChannelSettings: () => invoke('import-channel-settings'),
  exportChannelSettings: () => invoke('export-channel-settings'),
  importCallScripts: () => invoke('import-call-scripts'),
  exportCallScripts: id => invoke('export-call-scripts', id),
  getProgramSpace: () => invoke('get-program-space'),
  getStorage: () => invoke('get-storage'),
  chooseStorageFolder: kind => invoke('choose-storage-folder', kind),
  resetStorageFolder: kind => invoke('reset-storage-folder', kind),
  openStorageFolder: (kind, assetId) => invoke('open-storage-folder', kind, assetId),
  clearLocalCache: () => invoke('clear-local-cache'),
}))
