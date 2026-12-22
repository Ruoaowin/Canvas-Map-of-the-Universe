import { expect, it } from 'vitest'
import { conversationSnapshot, sumUsage } from '../creationUsage.js'

it('counts review tokens without changing the conversation gauge', () => {
  const rows = [{receivedAt:1,contextInputTokens:12000,inputTokens:12000},{receivedAt:2,contextRole:'review',contextInputTokens:80,inputTokens:80}]
  expect(conversationSnapshot(rows).used).toBe(12000)
  expect(sumUsage(rows,'inputTokens')).toBe(12080)
  expect(conversationSnapshot(rows.slice(1)).used).toBeNull()
})
it('distinguishes missing values from zero and respects receipt times', () => {
  const rows = [{receivedAt:2,contextInputTokens:0},{receivedAt:1,contextInputTokens:50},{receivedAt:3,contextInputTokens:null}]
  expect(conversationSnapshot(rows).used).toBe(0)
  expect(sumUsage(rows,'contextInputTokens')).toBeNull()
  expect(conversationSnapshot([{contextInputTokens:''}]).used).toBeNull()
})
