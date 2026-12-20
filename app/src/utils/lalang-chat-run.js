// Vue adaptation of DEEIX-Chat use-chat-run-stream / message-submit-exchange.
// Upstream: DEEIX-AI/DEEIX-Chat @ d472483 (Apache-2.0); see docs/lalang-rebuild/DEEIX-STREAMING.md.
import { createLalangStreamBuffer } from '../composables/useLalangStreamBuffer.js'
import { readLalangChatStream } from './lalang-chat-stream.js'
import { settleExecutionSteps } from './chat-workflow.js'

const ACTIVE = new Set(['preparing', 'sending', 'thinking', 'streaming'])

export function isLalangReplyActive(message) {
  return message?.role === 'assistant' && ACTIVE.has(message.status)
}

// Account operations use the user's original text; attached documents stay model context.
export function chatAccountOperationText({ submission, sourceMessage, rawText = '' } = {}) {
  if (typeof submission?.accountOperationText === 'string') return submission.accountOperationText
  if (typeof sourceMessage?.accountOperationText === 'string') return sourceMessage.accountOperationText
  if (sourceMessage) return String(sourceMessage.c || '').split(/\n--- [^\n]+ ---\n/)[0]
  return typeof rawText === 'string' ? rawText : ''
}

export function normalizeChatAccountBalance(input, expectedOwnerUserId = '') {
  if (!input || input.source !== 'chat-account-balance' || input.type !== 'account_balance') return null
  const ownerUserId = typeof input.ownerUserId === 'string' ? input.ownerUserId.trim() : ''
  if (!ownerUserId || ownerUserId.length > 120 || (expectedOwnerUserId && ownerUserId !== String(expectedOwnerUserId))) return null
  if (typeof input.checkedAt !== 'string' || input.checkedAt.length > 64 || !Number.isFinite(Date.parse(input.checkedAt))) return null
  const balance = { source: 'chat-account-balance', type: 'account_balance', ownerUserId, checkedAt: new Date(input.checkedAt).toISOString() }
  for (const key of ['availableCredits', 'permanentCredits', 'monthlyCredits', 'promoCredits']) {
    const value = input[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
    balance[key] = value
  }
  return balance
}

export function applyChatAccountBalanceEvent(message, input, currentUserId) {
  const ownerUserId = String(message?.ownerUserId || '')
  if (!ownerUserId || ownerUserId !== String(currentUserId || '')) return null
  const balance = normalizeChatAccountBalance(input, ownerUserId)
  if (!balance) return null
  message.balance = balance
  message.balanceOwnerUserId = ownerUserId
  return balance
}

export function canDisplayChatBalanceMessage(message, currentUserId) {
  for (const card of [message?.customApi, ...(message?.customApiTasks || [])]) if (card && (!card.ownerUserId || card.ownerUserId !== String(currentUserId || '') || message.ownerUserId !== card.ownerUserId)) return false
  if (message?.accountCard && (!message.accountCard.ownerUserId || message.accountCard.ownerUserId !== String(currentUserId || '') || message.ownerUserId !== message.accountCard.ownerUserId)) return false
  if (!message || (!Object.hasOwn(message, 'balance') && !message.balanceOwnerUserId)) return true
  const ownerUserId = message.balance?.ownerUserId || message.balanceOwnerUserId
  return Boolean(ownerUserId) && ownerUserId === String(currentUserId || '') && (!message.ownerUserId || message.ownerUserId === ownerUserId)
}

export function buildChatAccountSafeContext(messages = [], userMessage = null, currentUserId = '') {
  const visible = messages.filter(message => canDisplayChatBalanceMessage(message, currentUserId))
  const userIndex = visible.indexOf(userMessage)
  const compact = userIndex < 0 ? visible.slice(-7) : [
    ...visible.slice(0, userIndex).filter(message => !message?.videoAnalysisTask).slice(-6), userMessage,
  ]
  const older = visible.slice(0, Math.max(0, visible.length - 7))
  const summary = older.slice(-12).map(message => {
    const role = message.role === 'assistant' ? '浪浪' : '用户'
    return role + '：' + String(message.c || '').replace(/\s+/g, ' ').slice(0, 180)
  }).join('\n').slice(-800)
  return { messages: compact.map(message => ({ role: message.role, content: message.c, ...(message.role === 'user' && typeof message.accountOperationText === 'string' ? { accountOperationText: message.accountOperationText } : {}) })), summary }
}

export function restoreLalangChatMessages(messages) {
  const ids = new Set()
  return (messages || []).map((source, index) => {
    const message = { ...source }
    let id = String(message.id || `${message.requestId || 'history'}_${message.role}_${index}`)
    while (ids.has(id)) id = `${id}_${index}`
    ids.add(id)
    message.id = id
    if (source.balance) {
      message.balanceOwnerUserId = typeof source.balance.ownerUserId === 'string' ? source.balance.ownerUserId.slice(0, 120) : ''
      message.balance = normalizeChatAccountBalance(source.balance, source.ownerUserId || '')
    }
    if (isLalangReplyActive(message)) {
      if (Array.isArray(message.executionSteps)) message.executionSteps = message.executionSteps.map(step => ({ ...step }))
      settleExecutionSteps(message, 'interrupted', '上次运行中断')
      message.status = 'interrupted'
      message.activity = ''
      message.error = '上次回复已中断，可以重试。'
      message.thinkingStatus = 'completed'
    }
    return message
  })
}

// One instance owns ONE reactive assistant message. No writes to messages.at(-1).
export function createLalangChatRun({ message, isCurrent = () => true, ownerUserId = '', getUserId, onEvent, onChange } = {}) {
  const controller = new AbortController()
  let terminal = false
  let disposed = false
  let stopRequested = false
  const ownerMatches = () => !ownerUserId || (typeof getUserId === 'function' && String(getUserId()) === String(ownerUserId))
  const writable = () => !disposed && !terminal && ownerMatches() && isCurrent()
  const buffer = createLalangStreamBuffer({
    onText(delta) {
      if (!writable()) return
      message.c = String(message.c || '') + delta
      message.status = 'streaming'
      message.activity = ''
      message.thinkingStatus = 'completed'
      onChange?.()
    },
    onThinking(delta) {
      if (!writable()) return
      message.thinking = String(message.thinking || '') + delta
      if (!message.c) {
        message.status = 'thinking'
        message.thinkingStatus = 'streaming'
      }
      onChange?.()
    },
  })

  message.status = 'preparing'
  message.activity = '正在准备消息…'
  message.error = ''

  function assertActive() {
    if (controller.signal.aborted) throw controller.signal.reason || new DOMException('已停止回复', 'AbortError')
    if (!writable()) throw new DOMException('对话已结束', 'AbortError')
  }

  // Attachment work may not support abort itself. Stop waiting and prevent its
  // late completion from starting another request or changing a newer reply.
  function waitFor(work) {
    return new Promise((resolve, reject) => {
      try { assertActive() } catch (error) { reject(error); return }
      const abort = () => reject(controller.signal.reason || new DOMException('已停止回复', 'AbortError'))
      controller.signal.addEventListener('abort', abort, { once: true })
      Promise.resolve().then(() => {
        assertActive()
        return typeof work === 'function' ? work() : work
      }).then(value => {
        try { assertActive(); resolve(value) } catch (error) { reject(error) }
      }, reject).finally(() => controller.signal.removeEventListener('abort', abort))
    })
  }

  function finish(status, error = '') {
    if (!writable()) return
    // Flush before setting a terminal status; a late frame must never undo it.
    buffer.flushNow()
    terminal = true
    buffer.reset()
    message.status = status
    message.activity = ''
    message.thinkingStatus = 'completed'
    message.error = error
    settleExecutionSteps(message, status === 'error' ? 'failed' : status, error)
    onChange?.()
  }

  return {
    id: message.id,
    message,
    signal: controller.signal,
    get stopped() { return stopRequested },
    assertActive,
    waitFor,
    completeLocal() { assertActive(); finish('completed') },
    setActivity(label) {
      if (writable()) { message.activity = label; onChange?.() }
    },
    // 局部编辑可等待服务端 300 秒，浏览器留出响应传输时间。
    async request(send, timeoutMs = 310000) {
      assertActive()
      message.status = 'sending'
      message.activity = '正在连接浪浪…'
      const timer = setTimeout(() => controller.abort(new Error('连接超时，请重试。')), timeoutMs)
      try { return await waitFor(send) } finally { clearTimeout(timer) }
    },
    async readResponse(response, { validate } = {}) {
      assertActive()
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        const failure = new Error(body.error || body.message || `请求失败（${response.status}）`)
        failure.code = String(body.code || `HTTP_${response.status}`)
        if (body.detail) failure.detail = String(body.detail)
        if (failure.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE' && typeof body.unavailableEntry === 'string') failure.unavailableEntry = body.unavailableEntry
        throw failure
      }
      message.status = 'sending'
      message.activity = '正在等待回复…'
      await readLalangChatStream(response, {
        signal: controller.signal,
        onEvent(payload) {
          assertActive()
          if (payload._thinking?.text) buffer.enqueueThinking(String(payload._thinking.text))
          if (typeof payload.content === 'string') buffer.enqueueText(payload.content)
          onEvent?.(payload, message)
        },
      })
      assertActive()
      buffer.flushNow()
      if (!String(message.c || '').trim() && !message.action && !message.generation && !message.videoScriptResult && !message.recharge && !message.balance && !message.customApi && !message.customApiTasks?.length) {
        throw new Error('未收到回复正文，请重试。')
      }
      if (validate) await waitFor(() => validate(message))
      finish('completed')
    },
    fail(error) {
      if (!writable()) return
      if (stopRequested) { finish('cancelled'); return }
      const text = String(error?.message || error || '回复中断，请重试。')
      // 把报错码与上游原始返回一并留在消息上，方便直接定位是协议、模型还是额度问题。
      const payload = error?.payload || null
      message.errorCode = String(error?.code || payload?.code || payload?.error?.code || '').trim().slice(0, 120)
      message.errorDetail = String(error?.detail || payload?.detail || payload?.raw || '').trim().slice(0, 2000)
      finish('error', text)
    },
    stop() {
      if (!writable()) return false
      stopRequested = true
      finish('cancelled')
      controller.abort(new DOMException('已停止回复', 'AbortError'))
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      buffer.reset()
      controller.abort(new DOMException('对话已关闭', 'AbortError'))
    },
  }
}
