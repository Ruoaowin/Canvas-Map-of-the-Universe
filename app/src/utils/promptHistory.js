export const PROMPT_HISTORY_STORAGE_KEY = 'studio.creation.promptHistory.v1'
export const PROMPT_HISTORY_LIMIT = 50
export const PROMPT_HISTORY_MAX_LENGTH = 8000

export function normalizePromptText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

export function normalizePromptHistory(values, limit = PROMPT_HISTORY_LIMIT) {
  const result = []
  for (const value of Array.isArray(values) ? values : []) {
    const text = normalizePromptText(value).slice(0, PROMPT_HISTORY_MAX_LENGTH)
    if (!text || result.includes(text)) continue
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

export function addPromptHistory(entries, value, limit = PROMPT_HISTORY_LIMIT) {
  const text = normalizePromptText(value).slice(0, PROMPT_HISTORY_MAX_LENGTH)
  if (!text) return normalizePromptHistory(entries, limit)
  return normalizePromptHistory([text, ...(Array.isArray(entries) ? entries : []).filter(item => item !== text)], limit)
}

export function removePromptHistory(entries, value) {
  return (Array.isArray(entries) ? entries : []).filter(item => item !== value)
}

export function filterPromptHistory(entries, query) {
  const needle = normalizePromptText(query).toLowerCase()
  return (Array.isArray(entries) ? entries : []).filter(item => {
    const candidate = item.toLowerCase()
    return needle ? candidate !== needle && candidate.includes(needle) : true
  })
}

export function promptHistoryLabel(value, max = 36) {
  const compact = String(value || '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(compact)
  return chars.length > max ? chars.slice(0, max).join('') + '…' : compact
}
