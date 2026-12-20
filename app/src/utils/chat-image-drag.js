export const CHAT_IMAGE_DRAG = 'application/x-vel-chat-image'
let active = null

export function hasChatImageDrag(event) {
  return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types).includes(CHAT_IMAGE_DRAG))
}

export function beginChatImageDrag(event, payload) {
  if (!event.dataTransfer || !event.isTrusted) return false
  const token = crypto.randomUUID()
  active = { token, payload }
  event.dataTransfer.clearData()
  event.dataTransfer.setData(CHAT_IMAGE_DRAG, token)
  event.dataTransfer.effectAllowed = 'copy'
  return true
}

export function endChatImageDrag() { active = null }

export function allowChatImageDrop(event) {
  if (!hasChatImageDrag(event)) return false
  event.stopPropagation()
  event.preventDefault()
  event.dataTransfer.dropEffect = active ? 'copy' : 'none'
  return true
}

export function takeChatImageDrop(event) {
  if (!hasChatImageDrag(event)) return null
  event.stopPropagation()
  event.preventDefault()
  const current = active
  active = null
  if (!event.isTrusted || !current || event.dataTransfer.getData(CHAT_IMAGE_DRAG) !== current.token) return null
  return current.payload
}
