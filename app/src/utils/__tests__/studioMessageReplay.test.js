import { describe, expect, it } from 'vitest'
import { canReplaceStudioReply, studioLinkedReplies, studioMessageText, studioReplayFiles } from '../studioMessageReplay.js'

describe('创作对话消息重发', () => {
  it('用原视频 ID 重发并保留裁剪区间，不复用旧预览和旧缓存', () => {
    const file = { attachmentId:'att1', assetId:'clip-1', name:'片段.mp4', kind:'video', type:'video', mimeType:'video/mp4', url:'blob:old', previewUrl:'blob:old', duration:4, originalDuration:12, sourceStart:3, sourceEnd:7 }
    const [restored] = studioReplayFiles([file], [{attachmentId:'att1', file:new Blob(), assetId:'wrong'}])
    expect(restored).toMatchObject({attachmentId:'att1', assetId:'clip-1', url:'/api/canvas/images/clip-1', previewUrl:'/api/canvas/images/clip-1', type:'video/mp4', duration:4, originalDuration:12, sourceStart:3, sourceEnd:7, file:null})
    expect(file.url).toBe('blob:old')
  })

  it('恢复老的图片原件和带作用域的本地文档', () => {
    expect(studioReplayFiles([{type:'image', originalUrl:'/api/canvas/images/img-1', previewUrl:'/api/canvas/images/img-1/thumbnail'}])[0])
      .toMatchObject({assetId:'img-1', url:'/api/canvas/images/img-1', previewUrl:'/api/canvas/images/img-1/thumbnail', type:'image/png'})
    expect(studioReplayFiles([{assetId:'doc-1', kind:'file', localPath:'本地文档', name:'说明.md'}])[0]).toMatchObject({assetId:'doc-1', file:null})
  })

  it('附件不可恢复时不以另一文件或纯文本代替', () => {
    const blob = new Blob(['original'], {type:'text/plain'})
    const file = {attachmentId:'att1', name:'说明.txt'}
    expect(() => studioReplayFiles([file], [{attachmentId:'att2', file:blob}])).toThrow('说明.txt')
    expect(() => studioReplayFiles([{kind:'video', assetId:'temp-1', url:'blob:expired'}])).toThrow('不可用')
    expect(() => studioReplayFiles([null])).toThrow('不可用')
    expect(studioReplayFiles([file], [{attachmentId:'att1', file:blob}])[0].file).toBe(blob)
  })

  it('编辑使用可见原文，保持其中的 Markdown 分隔符', () => {
    const text = '分析脚本\n--- 段落 ---\n继续说明'
    expect(studioMessageText({studioCreationPrompt:text, c:'完整记录'})).toBe(text)
    expect(studioMessageText({c:'分析脚本\n--- 文档.txt ---\n附件内容'})).toBe('分析脚本')
  })

  it('只按明确的父消息归组，重试保留已有任务和工程回执', () => {
    const owner = {id:'u1', role:'user', requestId:'r1'}
    const plain = {role:'assistant', parentMessageId:'u1', requestId:'r2', c:'普通回复'}
    const task = {role:'assistant', requestId:'r1', agentBatch:{}}
    const unrelated = {role:'assistant', parentMessageId:'u2', requestId:'r1'}
    expect(studioLinkedReplies([owner, plain, task, unrelated], owner)).toEqual([plain, task])
    expect(canReplaceStudioReply(plain)).toBe(true)
    expect(canReplaceStudioReply(task)).toBe(false)
    expect(canReplaceStudioReply({pluginJob:{}})).toBe(false)
    expect(canReplaceStudioReply({deliveryReceipts:[{}]})).toBe(false)
  })
})
