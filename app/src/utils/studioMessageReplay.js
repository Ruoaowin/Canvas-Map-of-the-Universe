import { isAgentImage, agentImageId, agentOriginalUrl } from '../../shared/agent-image-context.js'

const assetIdPattern = /^[A-Za-z0-9_-]{1,128}$/

export function studioMessageText(message) {
  if (!message) return ''
  const prompt = message.studioCreationPrompt || message.accountOperationText
  return prompt ? String(prompt).trim() : String(message.c || '').split(/\n--- [^\n]+ ---\n/, 1)[0].trim()
}

// Resolve only the original recorded by this turn. A preview URL, moved file or
// missing attachment must not silently turn a media request into a text request.
export function studioReplayFiles(files = [], cached = []) {
  return files.map((row, index) => {
    const raw = row?.attachmentId ? cached.find(file => file?.attachmentId === row.attachmentId) : null
    if (!row) throw new Error(`附件 ${index + 1} 不可用，请重新添加原件后发送。`)
    const attachmentId = row.attachmentId || raw?.attachmentId || `replay-${index}`
    const name = row.originalName || row.name || raw?.name || `附件${index + 1}`
    const image = isAgentImage(row), video = row.kind === 'video' || /^video\//.test(row.mimeType || row.type || '')
    const assetId = image ? agentImageId(row) : row.assetId
    if (typeof assetId === 'string' && assetIdPattern.test(assetId) && !assetId.startsWith('temp-')) {
      if (image || video) {
        const url = row.localPath && typeof row.url === 'string' && row.url.startsWith(`/api/desktop/local-materials/${assetId}/content?`)
          ? row.url : agentOriginalUrl(assetId)
        const prefix = video ? 'video/' : 'image/'
        const mimeType = [row.mimeType, row.type].find(value => typeof value === 'string' && value.startsWith(prefix)) || (video ? 'video/mp4' : 'image/png')
        const original = agentOriginalUrl(assetId)
        const previewUrl = row.previewUrl === `${original}/preview` || row.previewUrl === `${original}/thumbnail` ? row.previewUrl : url
        return { ...row, file:null, videoRef:undefined, assetId, attachmentId, name, url, previewUrl, mimeType, type:mimeType, kind:video ? 'video' : 'image' }
      }
      // Path-backed documents are resolved on the host using the original
      // message's verified scope; the renderer never reads the stored path.
      if (row.kind === 'file' && row.localPath) return { ...row, file:null, attachmentId, name }
    }
    if (raw?.file) return { ...raw, attachmentId, name }
    throw new Error(`附件「${name}」不可用，请重新添加原件后发送。`)
  })
}

export function studioLinkedReplies(messages, user) {
  return messages.filter(row => row.role === 'assistant' && (
    row.parentMessageId ? row.parentMessageId === user.id : Boolean(user.requestId && user.requestId === row.requestId)
  ))
}

export function canReplaceStudioReply(reply) {
  return !reply.action && !reply.generation && !reply.videoAnalysisTask && !reply.customApi && !reply.customApiTasks?.length &&
    !reply.agentBatch && !reply.agentTasks && !reply.pluginJob && !reply.pluginNodeId && !reply.workflow && !reply.workflowProposal &&
    !reply.accountCard && !reply.recharge && !reply.balance && !reply.deliveryReceipts?.length
}
