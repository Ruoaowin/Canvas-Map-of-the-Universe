import { describe, expect, it } from 'vitest'
import { hasThinkingStep, setExecutionStep, taskExecutionRows } from '../chat-workflow.js'
import { restoreLalangChatMessages } from '../lalang-chat-run.js'
import { groupReplyTasks, replyImageEntry } from '../reply-image-results.js'
import { shouldShowReplyTools } from '../reply-tool-disclosure.js'

const output = index => ({ id: `output-${index}`, name: `测试图 ${index}`, url: `/original/${index}`, previewUrl: `/preview/${index}` })
const image = (id, ...outputs) => ({ id, kind: 'image', status: 'completed', source: 'custom', model: '测试模型', outputs })

describe('reply presentation', () => {
  it('inserts a single public summary after the text model without recording a new tool', () => {
    const message = { id:'a', role:'assistant', status:'thinking', studioCreationMode:'agent', toolTrace:[] }
    setExecutionStep(message, 'input', 'completed')
    setExecutionStep(message, 'textModel', 'running', 'model')
    setExecutionStep(message, 'analyze', 'running')
    expect(taskExecutionRows(message, true).map(row=>row.id)).toEqual(['input','textModel','analyze'])
    message.thinking = '模型摘要第一段\n\n' + '长文本'.repeat(200)
    expect(taskExecutionRows(message, true)[2]).toMatchObject({ title:'思考过程', status:'running' })
    message.planSummary = '另一份计划说明'
    message.c = '回复正文'
    message.status = 'completed'
    const [restored] = restoreLalangChatMessages(JSON.parse(JSON.stringify([message])))
    const rows = taskExecutionRows(restored)
    expect(rows.map(row=>row.id)).toEqual(['input','textModel','thinking','analyze'])
    expect(rows[2]).toMatchObject({status:'completed',detail:message.thinking,sourceLabel:'模型摘要'})
    expect(restored.executionSteps).toHaveLength(3)
    expect(restored.toolTrace).toEqual([])
    expect(restored.c).toBe('回复正文')
  })

  it('never inserts a placeholder for an empty message or a plan, including historical and pending cards', () => {
    const message = { studioCreationMode:'agent', agentTasks:true, executionSteps:[
      {id:'input',status:'completed'},{id:'textModel',status:'completed'},
      {id:'thinking',status:'unavailable',detail:'旧占位'},{id:'analyze',status:'completed'},
    ], customApiTasks:[{id:'1',kind:'image',model:'fixture',status:'confirmation_required'}] }
    for (const thinking of [null, undefined, '', ' \n ', 123]) {
      for (const streaming of [true,false]) {
        const current = {...message,thinking,planSummary:'七个独立目标'}
        const rows = taskExecutionRows(current,streaming)
        expect(hasThinkingStep(current)).toBe(false)
        expect(rows.some(step=>step.id==='thinking')).toBe(false)
        expect(rows.find(step=>step.id==='1:run').status).toBe('confirmation_required')
        expect(JSON.stringify(rows)).not.toMatch(/七个独立目标|未提供|等待模型返回|旧占位/)
      }
    }
    const withSummary = taskExecutionRows({...message,thinking:'确实返回的摘要'})
    expect(withSummary.filter(step=>step.id==='thinking')).toHaveLength(1)
    expect(withSummary[2].detail).toBe('确实返回的摘要')
  })

  it('preserves actual partial summaries and keeps legacy chat disclosures separate', () => {
    const message = { executionSteps:[{id:'textModel',status:'completed'}],status:'completed' }
    expect(taskExecutionRows({...message,thinking:'首段',status:'cancelled'})[1].status).toBe('cancelled')
    expect(hasThinkingStep({thinking:'旧消息'})).toBe(false)
    expect(taskExecutionRows({executionSteps:[{id:'audio',status:'completed'}]})).toHaveLength(1)
  })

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
