/**
 * 主进程保管安装包及校验信息。界面只使用版本号和显示数据。
 */

const SNOOZE_KEY = 'studio.update.snoozed'
const REMIND_INTERVAL_MS = 45 * 60 * 1000

export function parseVersion(value) {
  const text = String(value || '').trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** latest 比 current 新才返回 true；任一无法解析时按「不提醒」处理。 */
export function isNewerVersion(latest, current) {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}

export function readSnooze() {
  try { return sessionStorage.getItem(SNOOZE_KEY) || '' } catch { return '' }
}

export function writeSnooze(version) {
  try { sessionStorage.setItem(SNOOZE_KEY, String(version || '')) } catch { /* 仅影响本次提醒 */ }
}

export function clearSnooze() {
  try { sessionStorage.removeItem(SNOOZE_KEY) } catch { /* 忽略 */ }
}

export const updateRemindIntervalMs = REMIND_INTERVAL_MS

/**
 * 询问主进程最新版本。
 * @returns {Promise<{ok:true, latest:string, url:string, title:string, notes:string, newer:boolean} | {ok:false, error:string}>}
 */
export async function fetchLatestRelease(currentVersion, { force = false } = {}) {
  const bridge = typeof window === 'undefined' ? null : window.walangxDesktop
  if (!bridge?.checkUpdate) return { ok: false, error: '当前环境不支持检查更新' }
  try {
    const result = await bridge.checkUpdate(force === true)
    if (!result?.ok) return { ok: false, error: String(result?.error || '检查更新失败') }
    return {
      ok: true,
      latest: String(result.version || ''),
      url: String(result.url || ''),
      title: String(result.title || ''),
      notes: String(result.notes || ''),
      installed: result.installed === true,
      size: Number(result.size) || 0,
      coverage: result.coverage,
      mirrorAvailable: result.mirrorAvailable === true,
      newer: isNewerVersion(result.version, currentVersion),
    }
  } catch (error) {
    return { ok: false, error: error?.message || '检查更新失败' }
  }
}

export function updateBytes(value) {
  if (!value) return '0 MB'
  return value < 1024 * 1024 ? `${Math.max(1, Math.round(value / 1024))} KB` : `${(value / 1024 ** 2).toFixed(1)} MB`
}

export function updateRemaining(seconds) {
  if (!(seconds > 0)) return ''
  if (seconds < 60) return `约 ${seconds} 秒`
  const min = Math.ceil(seconds / 60)
  return min < 60 ? `约 ${min} 分钟` : `约 ${Math.floor(min / 60)} 小时 ${min % 60} 分钟`
}

export function updatePhaseLabel(state) {
  return ({ connecting: '正在连接', downloading: ({ slow: '下载较慢，正在继续', probing: '下载较慢，正在验证备用线路' })[state.linkHealth] || '正在下载',
    retrying: state.reason === 'slow-transfer' ? '已验证更快的官方线路，正在切换' : '正在尝试另一条官方线路',
    verifying: '正在校验安装包', ready: '校验通过', paused: '已暂停', cancelled: '已取消下载', failed: '下载未完成',
    waiting: '等待重启', installing: '正在准备安装' })[state.phase] || '发现新版本'
}
