import { isAgentAffirmation, isBareAgentContinue, requestedProductCount } from './agent-clarification.js'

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
  if (!passiveReply(reply)) return false
  if (reply.agentImageClarification === true || reply.agentClarification) return true
  // Compatibility with legacy plain-text replies. Do not classify every question (e.g. a completed offer) as pending.
  const last = String(reply.c || '').trim().split(/\n/).at(-1) || ''
  if (/(?:请(?:你|您)?确认|是否确认|回复[“「【]?确定|可以确认按)/u.test(last)) return true
  return /[?？](?:[\s”」]*)$/.test(last) && /(?:比例|尺寸|大小|分辨率|风格|颜色|数量|几张|背景|aspect ratio|resolution|size|style|colou?r|background)/i.test(last)
    && /(?:什么|哪|多少|几|请|要|选|确认|可以吗|what|which|how many|prefer|choose)/i.test(last)
}

export function shortClarification(text) {
  const value = String(text || '').trim().replace(/[。！!]+$/, '')
  return /^(?:比例[：:\s]*|用|改成|选|我选|要)?\d{1,4}\s*[：:×xX/]\s*\d{1,4}(?:\s*(?:的)?比例)?$/u.test(value)
    || isBareAgentContinue(value) || requestedProductCount(value) !== null
    || /^(?:横版|竖版|横向|纵向|方形|正方形|横图|竖图|[1248]K|\d{1,4}\s*(?:张|个))$/i.test(value)
}

const turnText = row => row?.accountOperationText || row?.c
const styleNumbers = '零一二三四五六七八九'

// A short, positive choice of scope, not a new brief or an execution action.
export function selectedAgentStyleCount(text) {
  const value = String(text || '').normalize('NFKC').trim().replace(/[。！!]+$/, '').replace(/^(?:确认|确定)[,、\s]*/, '')
  const match = /^(?:(?<agree>好(?:的)?|可以|行)[,，、\s]+)?(?<link>那(?:么)?就|就|先)?\s*(?<verb>按(?:照)?|改(?:为|用|成)|用|做|只做)?\s*(?<known>这|现有|已有|已(?:确认|辨认|识别)|能辨认|目前)?[的]?\s*(?<number>\d{1,2}|十[一二三四五六]?|[一二两三四五六七八九])\s*款\s*(?:(?:分别|各|每款)\s*)?(?<make>生成|出图|做图|做|制作|来|出)?\s*(?:吧|就好|即可)?(?:[,，、\s]*(?:背景|底色|版式|比例|尺寸|分辨率)(?:改成|改为|换成|换为|用|为|保持|不变)[^!?？。；;\n]{0,32})?$/u.exec(value)
  if (!match || !['agree','link','verb','make'].some(part => match.groups[part])
      || /(?:不要|不想|不用|取消|停止|算了|暂缓|稍后|先别|不生成|不出图)/.test(value)) return null
  const raw = match.groups.number.replace('两', '二')
  const count = /^\d+$/.test(raw) ? Number(raw) : raw.startsWith('十') ? 10 + (raw[1] ? styleNumbers.indexOf(raw[1]) : 0) : styleNumbers.indexOf(raw)
  return count >= 1 && count <= 16 ? count : null
}

export function continuesAgentImageTask(text, prior) {
  const value = String(text || '').trim().replace(/[。！!]+$/, '')
  if (isAgentAffirmation(value)) return Boolean(prior?.awaitingReply || prior?.styleClarification)
  return (prior?.styleClarification && selectedAgentStyleCount(value) !== null) || shortClarification(value)
    || /^(?:先做已确认(?:的)?\s*(?:[1-9]\d*|[一二三四五六七八九十])\s*件)$/u.test(value)
}

function linkedReply(rows, user) {
  return rows.slice(rows.indexOf(user) + 1).findLast(row => row.role === 'assistant' && row.parentMessageId === user.id)
}

function passiveReply(reply) {
  return reply?.status === 'completed' && !reply.customApiTasks?.length && !reply.action && !reply.generation
    && !reply.agentBatch && !reply.agentImageTerminal
}

function styleClarification(root, reply) {
  const request = String(turnText(root) || '')
  const answer = String(reply?.c || '')
  // Reply prose only identifies a possible clarification; never take counts,
  // asset identity, execution permission, or approvals from the answer.
  return passiveReply(reply) && !reply.agentClarification
    && /款/.test(request) && /图|照片|背景|底色/.test(request) && /分开|分别|每款|各(?:自|出|给|一|1)|一款一张/.test(request)
    && /(?:\d+|[一二两三四五六七八九十]+)\s*款|款数|款式数量/.test(answer)
    && /(?:[?？]|请(?:再|先)?(?:确认|补充|补传)|确认按|还(?:缺|差)|能否)/.test(answer)
}

// Older clients sometimes persisted an empty task for a short answer. Repair only
// the immediately preceding, explicitly linked exchange; never scan for arbitrary uploads.
function recoverBrokenImageTurn(before, previousUser, reply) {
  const choice = previousUser.agentImageChoice
  if (!passiveReply(reply) || reply.agentClarification || reply.agentImageClarification || previousUser.files?.length
      || !/(?:重(?:新)?(?:上传|发|传|附)|再(?:次)?(?:上传|传|附)|没有(?:可用的?)?(?:原图|参考图))/.test(String(reply.c || ''))
      || before.filter(row => row.role === 'user' && row.id === previousUser.id).length !== 1
      || previousUser.agentImageTask?.id !== previousUser.id || !Array.isArray(previousUser.agentImageTask.keys) || previousUser.agentImageTask.keys.length
      || choice?.mode !== '' || !validId(choice.taskId) || !Array.isArray(choice.omit)
      || previousUser.studioCreationUseHistory === false
      || (selectedAgentStyleCount(turnText(previousUser)) === null && !isAgentAffirmation(turnText(previousUser)))) return null
  const preceding = before.slice(0, before.indexOf(previousUser))
  const root = preceding.findLast(row => row.role === 'user')
  if (!root || root.id !== choice.taskId || root.agentImageTask?.id !== root.id
      || before.filter(row => row.role === 'user' && row.id === root.id).length !== 1
      || typeof root.agentImageScope?.account !== 'string' || !previousUser.agentImageScope) return null
  const question = linkedReply(preceding,root)
  if (question?.agentClarification) return null
  const prior = {styleClarification:styleClarification(root,question), awaitingReply:requestsClarification(question)}
  if (!continuesAgentImageTask(turnText(previousUser), prior)) return null
  const ordered = normalizeImageEntries(root.files, root.id)
  const keys = root.agentImageTask.keys
  if (!ordered.length || ordered.length > AGENT_IMAGE_LIMIT || !Array.isArray(keys) || keys.length !== ordered.length
      || ordered.some((entry,i) => !entry.assetId || entry.key !== keys[i]) || choice.omit.length > keys.length
      || new Set(choice.omit).size !== choice.omit.length || choice.omit.some(key => !keys.includes(key))) return null
  return {id:root.id, entries:ordered.filter(entry => !choice.omit.includes(entry.key)), ...prior}
}

// Only the immediately preceding exchange in this scope may supply an active task.
// Committed entries point to exact source message IDs; no history/name/thumbnail search.
export function priorAgentImageTask(messages, scope, currentId = '', { allowLegacy = true } = {}) {
  const mine = messages.filter(row => agentMessageMatches(row, scope, allowLegacy))
  const currentIndex = mine.findIndex(row => row.id === currentId)
  const before = currentIndex === -1 ? mine : mine.slice(0, currentIndex)
  const previousUser = before.findLast(row => row.role === 'user')
  if (!previousUser) return null
  const reply = linkedReply(before, previousUser)
  const saved = previousUser.agentImageTask
  if (!reply || reply.customApiTasks?.length || reply.action || reply.generation || reply.agentBatch || reply.agentImageTerminal) return null
  const recovered = recoverBrokenImageTurn(before, previousUser, reply)
  if (recovered) return recovered
  // A committed binding is available for an explicitly continued task even when the
  // model asked in prose rather than using the clarification tool. It is not automatically sent.
  const awaitingReply = requestsClarification(reply)
  if (!awaitingReply && reply.errorCode !== 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE'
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
  return { id, entries: sourceEntries, awaitingReply, styleClarification: styleClarification(byMessage.get(id),reply),
    ...(reply.agentClarification?.taskId === id ? {clarification:reply.agentClarification} : {}) }
}

export function selectAgentImageTask({ messages, scope, current, allowLegacy = true, history = true }) {
  const prior = history ? priorAgentImageTask(messages, scope, current.id, { allowLegacy }) : null
  return bindAgentImageTask(prior, current)
}

// The model picker can reuse the computed prior instead of scanning chat history on every keystroke.
export function bindAgentImageTask(prior, current) {
  const choice = current.agentImageChoice || {}
  // Explicit slot selections may be queued while an earlier turn runs. A choice
  // captured for one pending task cannot remove/activate attachments in another.
  const matchedChoice = Boolean(prior && choice.taskId === prior.id)
  const explicitContinuation = choice.mode === 'continue' && matchedChoice
  const own = normalizeImageEntries(current.files, current.id)
  const text = turnText(current)
  const styleCount = selectedAgentStyleCount(text)
  const continued = !!prior && choice.mode !== 'new' && (explicitContinuation ||
    (choice.mode !== 'continue' && (!choice.taskId || matchedChoice) && continuesAgentImageTask(text,prior)))
  // null means reconfirm visible styles from the originals. Never copy a number from assistant prose.
  const choosingStyles = continued && prior.styleClarification && (styleCount !== null || isAgentAffirmation(text))
  // Explicit continuation adds submitted attachments in order. Removing the old
  // chip and submitting a replacement is atomic; a new task never sees old chips.
  const dropped = new Set(matchedChoice && Array.isArray(choice.omit) ? choice.omit.slice(0, AGENT_IMAGE_LIMIT) : [])
  const seen = new Set()
  const entries = [...(continued ? prior.entries.filter(row => !dropped.has(row.key)) : []), ...own]
    .filter(({key, assetId}) => { const id = assetId || key; return !seen.has(id) && seen.add(id) })
  return { id: continued ? prior.id : current.id, entries, continued, ...(choosingStyles && entries.length ? {styleCountChoice:styleCount} : {}) }
}
