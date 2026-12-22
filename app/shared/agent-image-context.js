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
// A conversation catalogue may hold a larger working set; the executor sends
// at most eight pixels directly per model request and pages the rest on demand.
// Maximum effective inherited image catalogue. Per-message registration is a
// separate limit (currently 50) enforced by the composer and durable batches.
export const AGENT_IMAGE_LIMIT = 200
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

function linkedReply(rows, user) {
  return rows.slice(rows.indexOf(user) + 1).findLast(row => row.role === 'assistant' && row.parentMessageId === user.id)
}

function passiveReply(reply) {
  return reply?.status === 'completed' && !reply.customApiTasks?.length && !reply.action && !reply.generation
    && !reply.agentBatch
}

// A failed/incomplete reply does not consume the uploaded originals. They stay
// available as conversation context, without inferring intent from user wording.
function replyLeavesContextOpen(reply) {
  return Boolean(reply && !reply.customApiTasks?.length && !reply.action && !reply.generation
    && !reply.agentBatch
    && !['thinking','queued','sending','streaming','submitting','preparing','processing'].includes(reply.status))
}

// Repair an empty task binding saved by older versions. The explicit task link
// and the original verified asset keys are authoritative, never assistant prose.
function recoverBrokenImageTurn(before, previousUser, reply) {
  const choice = previousUser.agentImageChoice
  if (!passiveReply(reply) || previousUser.files?.length
      || before.filter(row => row.role === 'user' && row.id === previousUser.id).length !== 1
      || previousUser.agentImageTask?.id !== previousUser.id || !Array.isArray(previousUser.agentImageTask.keys) || previousUser.agentImageTask.keys.length
      || choice?.mode !== '' || !validId(choice.taskId) || !Array.isArray(choice.omit)
      || previousUser.studioCreationUseHistory === false) return null
  const preceding = before.slice(0, before.indexOf(previousUser))
  const root = preceding.findLast(row => row.role === 'user')
  if (!root || root.id !== choice.taskId || root.agentImageTask?.id !== root.id
      || before.filter(row => row.role === 'user' && row.id === root.id).length !== 1
      || typeof root.agentImageScope?.account !== 'string' || !previousUser.agentImageScope) return null
  const ordered = normalizeImageEntries(root.files, root.id)
  const keys = root.agentImageTask.keys
  if (!ordered.length || ordered.length > AGENT_IMAGE_LIMIT || !Array.isArray(keys) || keys.length !== ordered.length
      || ordered.some((entry,i) => !entry.assetId || entry.key !== keys[i]) || choice.omit.length > keys.length
      || new Set(choice.omit).size !== choice.omit.length || choice.omit.some(key => !keys.includes(key))) return null
  return {id:root.id, entries:ordered.filter(entry => !choice.omit.includes(entry.key))}
}

// Attachments are library assets in the same verified conversation scope. Pass
// them to the model for every turn until a real task/card closes the exchange.
// The model decides whether to reuse, replace or ignore them.
export function priorAgentImageTask(messages, scope, currentId = '', { allowLegacy = true } = {}) {
  const mine = messages.filter(row => agentMessageMatches(row, scope, allowLegacy))
  const currentIndex = mine.findIndex(row => row.id === currentId)
  const before = currentIndex === -1 ? mine : mine.slice(0, currentIndex)
  const previousUser = before.findLast(row => row.role === 'user')
  if (!previousUser) return null
  const reply = linkedReply(before, previousUser)
  const saved = previousUser.agentImageTask
  if (!reply || reply.customApiTasks?.length || reply.action || reply.generation || reply.agentBatch) return null
  // The current reply is still being produced; nobody has been asked to act yet.
  if (['thinking','queued','sending','streaming','submitting','preparing','processing'].includes(reply.status)) return null
  const recovered = recoverBrokenImageTurn(before, previousUser, reply)
  if (recovered) return recovered
  if (!replyLeavesContextOpen(reply)
      && !(validId(saved?.id) && Array.isArray(saved.keys))) return null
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
  // Only an explicit blocker signal from the model opens the human-action
  // reminder. Transport failures already have their own error surface.
  const needsActionReason = reply.needsHumanAction === true || reply.agentImageClarification === true || Boolean(reply.agentClarification)
    ? 'clarification' : '';
  return { id, entries: sourceEntries, needsAction:Boolean(needsActionReason), needsActionReason,
    ...(reply.agentClarification?.taskId === id ? {clarification:reply.agentClarification} : {}) }
}

export function selectAgentImageTask({ messages, scope, current, allowLegacy = true, history = true }) {
  const prior = history ? priorAgentImageTask(messages, scope, current.id, { allowLegacy }) : null
  return bindAgentImageTask(prior, current)
}

// UI intent is explicit: natural-language clarification flags never open the
// material manager. Inherited entries remain usable while this returns hidden.
export function agentMaterialTrayState(task, { userOpened = false } = {}) {
  const entries = Array.isArray(task?.entries) ? task.entries : []
  return { visible:userOpened === true && entries.length > 0, count:entries.length }
}

// Context selection is structural: same scope, active exchange, explicit mode
// and omissions. User wording is read by the LLM, not classified with regexes.
export function bindAgentImageTask(prior, current) {
  const choice = current.agentImageChoice || {}
  // Explicit slot selections may be queued while an earlier turn runs. A choice
  // captured for one pending task cannot remove/activate attachments in another.
  const matchedChoice = Boolean(prior && choice.taskId === prior.id)
  const explicitContinuation = choice.mode === 'continue' && matchedChoice
  const own = normalizeImageEntries(current.files, current.id).map(entry => ({ ...entry, origin:'current' }))
  const continued = Boolean(prior) && choice.mode !== 'new' &&
    (explicitContinuation || (choice.mode !== 'continue' && (!choice.taskId || matchedChoice)))
  // Explicit continuation adds submitted attachments in order. Removing the old
  // chip and submitting a replacement is atomic; a new task never sees old chips.
  const dropped = new Set(matchedChoice && Array.isArray(choice.omit) ? choice.omit.slice(0, AGENT_IMAGE_LIMIT) : [])
  const seen = new Set()
  const entries = [...(continued ? prior.entries.filter(row => !dropped.has(row.key)).map(entry => ({ ...entry, origin:'history' })) : []), ...own]
    .filter(({key, assetId}) => { const id = assetId || key; return !seen.has(id) && seen.add(id) })
  return { id: continued ? prior.id : current.id, entries, continued }
}
