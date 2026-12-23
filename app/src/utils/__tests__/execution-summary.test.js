import { describe, expect, it } from 'vitest'
import { isEnglishOnlySummary, normalizeExecutionSummary } from '../execution-summary.js'
describe('execution summary presentation',()=>{
  it('cleans markdown and repeated headings without rewriting content',()=>{
    expect(normalizeExecutionSummary('## 计划\n**核对图片**\n\n**核对图片**\n- *保留原图*\n- *保留原图*\n结尾')).toBe('计划\n核对图片\n保留原图\n结尾')
  })
  it('folds English-only raw summaries but recognizes real Chinese summaries',()=>{
    expect(isEnglishOnlySummary('**Planning** the canvas update')).toBe(true)
    expect(isEnglishOnlySummary('正在核对画布 update')).toBe(false)
    expect(normalizeExecutionSummary('')).toBe('')
  })
})
