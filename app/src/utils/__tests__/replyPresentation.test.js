import { describe, expect, it } from 'vitest'
import { taskExecutionRows } from '../chat-workflow.js'
import { groupReplyTasks, replyImageEntry } from '../reply-image-results.js'
import { shouldShowReplyTools } from '../reply-tool-disclosure.js'

const output = index => ({ id: `output-${index}`, name: `测试图 ${index}`, url: `/original/${index}`, previewUrl: `/preview/${index}` })
const image = (id, ...outputs) => ({ id, kind: 'image', status: 'completed', source: 'custom', model: '测试模型', outputs })

describe('reply presentation', () => {
  it('always shows active steps, then prefers a per-reply override over the profile default', () => {
    expect(shouldShowReplyTools(true, false, true)).toBe(true)
    expect(shouldShowReplyTools(false, null, true)).toBe(false)
    expect(shouldShowReplyTools(false, null, false)).toBe(true)
    expect(shouldShowReplyTools(false, true, true)).toBe(true)
    expect(shouldShowReplyTools(false, false, false)).toBe(false)
  })

  it('flattens only adjacent completed image tasks in source order without mutating task data', () => {
    const first = image('A', output(3), output(1))
    const ongoing = { ...image('B'), status: 'processing' }
    const second = image('C', output(4))
    const failed = { ...image('D'), status: 'failed', error: { message: '上游失败' } }
    const tasks = [first, image('E', output(2)), ongoing, second, failed]
    const snapshot = structuredClone(tasks)
    const rows = groupReplyTasks(tasks)
    expect(rows[0].images.map(({ item }) => item.id)).toEqual(['output-3', 'output-1', 'output-2'])
    expect(rows[1].task).toBe(ongoing)
    expect(rows[2].images[0].item).toBe(second.outputs[0])
    expect(rows[3].task).toBe(failed)
    expect(tasks).toEqual(snapshot)
    expect(taskExecutionRows({ customApiTasks: tasks }).find(x => x.id === 'D:run').detail).toBe('上游失败')
  })

  it('preserves original download URLs and full caption text without rewriting legacy results', () => {
    const item = { ...output(1), originalUrl: '/download/original' }
    expect(replyImageEntry(item, 'key', ['已完成', '测试模型'])).toMatchObject({
      item, src: '/preview/1', original: '/download/original', label: '已完成 · 测试模型 · 测试图 1',
    })
    expect(replyImageEntry('/legacy.png', 'old', ['旧结果']).src).toBe('/legacy.png')
  })
})
