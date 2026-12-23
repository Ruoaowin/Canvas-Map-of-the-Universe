export const REASONING_LEVELS = Object.freeze(['off','minimal','low','medium','high','xhigh','max'])
export const REASONING_LABELS = Object.freeze({ off:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最大' })
const ADAPTER_DEFAULTS = Object.freeze({
  responses:['low','medium','high'],
  chat_completions:['off','low','medium','high'],
  generate_content:['low','medium','high'],
  messages:['off','low','medium','high'],
})
export function normalizeReasoningLevels(declared, adapter='') {
  if (declared === false) return []
  if (declared === true) return [...(ADAPTER_DEFAULTS[adapter] || [])]
  if (Array.isArray(declared)) return [...new Set(declared.map(value=>String(value||'').trim().toLowerCase()).filter(value=>REASONING_LEVELS.includes(value)))]
  if (declared !== undefined && declared !== null) return []
  return [...(ADAPTER_DEFAULTS[adapter] || [])]
}
export function reasoningLevelLabel(value) {
  return value==='auto'?'自动':REASONING_LABELS[value]||String(value||'')
}
