import { isBareAgentContinue, requestedProductCount } from './agent-clarification.js'

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export function isAgentImage(file) {
  return file?.kind === 'image' || file?.type === 'image' || String(file?.mimeType || file?.type || '').startsWith('image/')
}

export function agentImageId(file) {
  if (!isAgentImage(file)) return ''
  if (validId(file.assetId) && !file.assetId.startsWith('temp-')) return file.assetId
  // Legacy messages may have a canonical original URL, but a thumbnail, Blob or remote URL is not an original.
  const match = /^(?:walangx-studio:\/\/workbench)?\/api\/canvas\/images\/([A-Za-z0-9_-]{1,128})$/.exec(file.originalUrl || file.url || '')
  return match && !match[1].startsWith('temp-') ? match[1] : ''
}

export const agentOriginalUrl = id => `/api/canvas/images/${encodeURIComponent(id)}`
export const agentThumbnailUrl = id => `${agentOriginalUrl(id)}/thumbnail`
export const supportedAgentImage = mime => imageTypes.has(mime)
export const AGENT_IMAGE_LIMIT = 8
export const AGENT_IMAGE_MISSING = '参考原图已失效、不可访问或仅有缩略图。请移除不可用图片，或重新添加原图后再发送。'

export function agentMessageImageEntries(files, messageId) {
  let ordinal = 0
  return (files || []).flatMap((file, index) => {
    if (!isAgentImage(file)) return []
    const assetId = agentImageId(file)
    const key = `${messageId}:${assetId || `missing_${ordinal}`}`
    return [{ key, messageId, assetId, index, ordinal:++ordinal, name:String(file.originalName || file.name || '图片附件').slice(0,255) }]
  })
}

function normalizeImageEntries(files, messageId) {
  const seen = new Set()
  return agentMessageImageEntries(files,messageId).filter(({key}) => !seen.has(key) && seen.add(key))
}

export function agentImageDisplayLabel(entry) {
  return entry.ordinal ? `图 ${entry.ordinal} · ${entry.name}` : entry.name
}

export function agentMessageMatches(message, scope, allowLegacy = false) {
  const thread = message?.studioCreationThreadId || (message?.studioCreationMode === 'agent' ? 'legacy' : '')
  if (!message || !validId(message.id) || thread !== scope.thread) return false
  if (message.agentImageScope) {
    const { owner, project, session, thread: boundThread, account } = message.agentImageScope
    return owner === scope.owner && message.ownerUserId === owner && project === scope.project && session === scope.session && boundThread === scope.thread && account === scope.account
  }
  if (scope.account !== undefined || !allowLegacy || (message.ownerUserId && message.ownerUserId !== scope.owner)) return false
  // Home threads share project storage with canvas; their own UUID identifies their message stream.
  return scope.thread ? (!message.workflowProjectId || message.workflowProjectId === scope.project)
    : (message.role === 'user' || message.workflowProjectId === scope.project)
}

function requestsClarification(reply) {
  if (!reply || reply.status !== 'completed' || reply.customApiTasks?.length || reply.action || reply.generation || reply.agentImageTerminal) return false
  if (reply.agentImageClarification === true) return true
  // Compatibility with legacy plain-text replies. Do not classify every question (e.g. a completed offer) as pending.
  const last = String(reply.c || '').trim().split(/\n/).at(-1) || ''
  return /[?？](?:[\s”」]*)$/.test(last) && /(?:比例|尺寸|大小|分辨率|风格|颜色|数量|几张|背景|aspect ratio|resolution|size|style|colou?r|background)/i.test(last)
    && /(?:什么|哪|多少|几|请|要|选|确认|what|which|how many|prefer|choose)/i.test(last)
}

export function shortClarification(text) {
  const value = String(text || '').trim().replace(/[。！!]+$/, '')
  return /^(?:比例[：:\s]*|用|改成|选|我选|要)?\d{1,4}\s*[：:×xX/]\s*\d{1,4}(?:\s*(?:的)?比例)?$/u.test(value)
    || isBareAgentContinue(value) || requestedProductCount(value) !== null
    || /^(?:横版|竖版|横向|纵向|方形|正方形|横图|竖图|[1248]K|\d{1,4}\s*(?:张|个))$/i.test(value)
}

export function continuesAgentImageTask(text) {
  const value = String(text || '').trim().replace(/[。！!]+$/, '')
  return shortClarification(value) || /^(?:先做已确认(?:的)?\s*(?:[1-9]\d*|[一二三四五六七八九十])\s*件)$/u.test(value)
}

// Only the immediately preceding exchange in this scope may supply an active task.
// Committed entries point to exact source message IDs; no history/name/thumbnail search.
export function priorAgentImageTask(messages, scope, currentId = '', { allowLegacy = true } = {}) {
  const mine = messages.filter(row => agentMessageMatches(row, scope, allowLegacy))
  const currentIndex = mine.findIndex(row => row.id === currentId)
  const before = currentIndex === -1 ? mine : mine.slice(0, currentIndex)
  const previousUser = before.findLast(row => row.role === 'user')
  if (!previousUser) return null
  const reply = before.slice(before.lastIndexOf(previousUser) + 1).findLast(row => row.role === 'assistant' && row.parentMessageId === previousUser.id)
  const saved = previousUser.agentImageTask
  if (!reply || reply.customApiTasks?.length || reply.action || reply.generation || reply.agentImageTerminal) return null
  // A committed binding is available for an explicitly continued task even when the
  // model asked in prose rather than using the clarification tool. It is not automatically sent.
  if (!requestsClarification(reply) && reply.errorCode !== 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE'
      && !(reply.status === 'completed' && validId(saved?.id) && Array.isArray(saved.keys))) return null
  const byMessage = new Map(before.filter(row => row.role === 'user').map(row => [row.id, row]))
  const sourceEntries = saved && Array.isArray(saved.keys) ? saved.keys.slice(0, AGENT_IMAGE_LIMIT).flatMap(key => {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/.test(key)) return []
    const [mid] = key.split(':')
    const source = normalizeImageEntries(byMessage.get(mid)?.files, mid).find(row => row.key === key)
    // History edits/deletions must not turn a required source into silent text-to-image.
    return [source || { key, messageId:mid, assetId:'', name:'已失效的原图' }]
  }) : normalizeImageEntries(previousUser.files, previousUser.id)
  const id = validId(saved?.id) ? saved.id : previousUser.id
  // Removing every image leaves a binding with no images, not a reason to
  // recreate the old list or silently change the active task ID.
  if (!sourceEntries.length && !(id !== previousUser.id && normalizeImageEntries(byMessage.get(id)?.files, id).length)) return null
  return { id, entries: sourceEntries, ...(reply.agentClarification?.taskId === id ? {clarification:reply.agentClarification} : {}) }
}

export function selectAgentImageTask({ messages, scope, current, allowLegacy = true, history = true }) {
  const prior = history ? priorAgentImageTask(messages, scope, current.id, { allowLegacy }) : null
  const choice = current.agentImageChoice || {}
  // Explicit slot selections may be queued while an earlier turn runs. A choice
  // captured for one pending task cannot remove/activate attachments in another.
  const matchedChoice = Boolean(prior && choice.taskId === prior.id)
  const explicitContinuation = choice.mode === 'continue' && matchedChoice
  const own = normalizeImageEntries(current.files, current.id)
  const continued = !!prior && choice.mode !== 'new' && (explicitContinuation ||
    (choice.mode !== 'continue' && continuesAgentImageTask(current.accountOperationText || current.c)))
  // Explicit continuation adds submitted attachments in order. Removing the old
  // chip and submitting a replacement is atomic; a new task never sees old chips.
  const dropped = new Set(matchedChoice && Array.isArray(choice.omit) ? choice.omit.slice(0, AGENT_IMAGE_LIMIT) : [])
  const seen = new Set()
  const entries = [...(continued ? prior.entries.filter(row => !dropped.has(row.key)) : []), ...own]
    .filter(({key, assetId}) => { const id = assetId || key; return !seen.has(id) && seen.add(id) })
  return { id: continued ? prior.id : current.id, entries, continued }
}
