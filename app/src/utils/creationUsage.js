function amount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

// Reviews consume tokens but use a separate prompt, not the conversation window.
export function conversationSnapshot(records) {
  let last, used = null
  for (const row of records) {
    if (row.contextRole === 'review') continue
    const n = amount(row.contextInputTokens)
    if (n === null || (last && Number(last.receivedAt || 0) > Number(row.receivedAt || 0))) continue
    last = row
    used = n
  }
  return { last, used }
}

export function sumUsage(rows, key) {
  if (!rows.length) return null
  let total = 0
  for (const row of rows) {
    const n = amount(row[key])
    if (n === null) return null
    total += n
  }
  return total
}
