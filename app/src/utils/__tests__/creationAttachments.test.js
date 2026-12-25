import { describe, expect, it } from 'vitest'
import {
  CREATION_ATTACHMENT_LIMIT,
  AGENT_ATTACHMENT_LIMIT,
  creationAttachmentLimit,
  CREATION_IMAGE_MAX_BYTES,
  CREATION_VIDEO_MAX_BYTES,
  CREATION_VIDEO_MAX_SECONDS,
  CREATION_ATTACHMENT_TOTAL_BYTES,
  creationAttachmentTotalBytes,
  creationTotalBudgetIssue,
  assetSelectionHint,
  assetToCreationAttachment,
  attachmentKey,
  creationAttachmentIssue,
  creationAttachmentKind,
  mergeCreationAttachments,
  filterAttachmentEntries,
  pageAttachmentEntries,
  planAssetSelection,
  uniqueCreationAttachments,
} from '../creationAttachments.js'

const imageAsset = (overrides = {}) => ({
  id: 'asset-img-1', name: '参考图.png', kind: 'image', mime: 'image/png', size: 1024, hasPreview: 1, ...overrides,
})
const videoAsset = (overrides = {}) => ({
  id: 'asset-vid-1', name: '片段.mp4', kind: 'video', mime: 'video/mp4', size: 2048, duration: 8, originalDuration: 12, sourceStart: 0, sourceEnd: 8, ...overrides,
})

describe('创作附件类型与限制', () => {
  it('识别图片、视频与文本附件，并以资产 id 去重', () => {
    expect(creationAttachmentKind(imageAsset())).toBe('image')
    expect(creationAttachmentKind(videoAsset())).toBe('video')
    expect(creationAttachmentKind({ name: 'notes.txt', type: 'text/plain' })).toBe('')
    expect(attachmentKey(assetToCreationAttachment(imageAsset()))).toBe('asset:asset-img-1')
    expect(attachmentKey({ name: 'a.png', size: 10, type: 'image/png' })).toBe('a.png:10:image/png')
  })

  it('图片仅支持常见格式且不超过 48 MB', () => {
    expect(creationAttachmentIssue(imageAsset(), { mode: 'agent' })).toBe('')
    expect(creationAttachmentIssue(imageAsset({ mime: 'image/svg+xml', name: 'a.svg' }), { mode: 'agent' })).toMatch(/PNG、JPG、WebP、GIF/)
    expect(creationAttachmentIssue(imageAsset({ size: CREATION_IMAGE_MAX_BYTES + 1 }), { mode: 'image' })).toMatch(/48 MB/)
  })

  it('Agent接受视频分析素材，视频创作模式受模型参考能力约束且共用格式大小时长规则', () => {
    const ok = { mode: 'video', videoReferencesAllowed: true, publicVideoRequired: false }
    expect(creationAttachmentIssue(videoAsset(), ok)).toBe('')
    expect(creationAttachmentIssue(videoAsset(), { mode: 'agent', videoReferencesAllowed: false })).toBe('')
    expect(creationAttachmentIssue(videoAsset({ size: CREATION_VIDEO_MAX_BYTES + 1 }), { mode: 'agent', skipVideoSize: true })).toBe('')
    expect(creationAttachmentIssue(videoAsset({ duration: CREATION_VIDEO_MAX_SECONDS + 2 }), { mode: 'agent' })).toMatch(/3 分钟/)
    expect(creationAttachmentIssue(videoAsset(), { ...ok, videoReferencesAllowed: false })).toMatch(/不接受视频作为参考/)
    expect(creationAttachmentIssue(videoAsset(), { ...ok, publicVideoRequired: true })).toMatch(/需要公开链接/)
    expect(creationAttachmentIssue(videoAsset({ mime: 'video/quicktime', name: 'a.mov' }), ok)).toMatch(/MP4、WebM、OGG/)
    expect(creationAttachmentIssue(videoAsset({ size: CREATION_VIDEO_MAX_BYTES + 1 }), ok)).toMatch(/24 MB/)
    expect(creationAttachmentIssue(videoAsset({ duration: CREATION_VIDEO_MAX_SECONDS + 2 }), ok)).toMatch(/3 分钟/)
    expect(creationAttachmentIssue(videoAsset({ duration: 0 }), ok)).toMatch(/缺少已确认的时长/)
    expect(creationAttachmentIssue({ name: 'local.mp4', type: 'video/mp4', size: 2048 }, ok)).toBe('')
  })

  it('音频模式不接受附件；agent 模式接受文本文件', () => {
    expect(creationAttachmentIssue(imageAsset(), { mode: 'audio' })).toMatch(/音频创作不接受附件/)
    expect(creationAttachmentIssue({ name: 'notes.md', type: 'text/markdown', size: 12 }, { mode: 'agent' })).toBe('')
    expect(creationAttachmentIssue({ name: 'notes.md', type: 'text/markdown', size: 12 }, { mode: 'image' })).toMatch(/不接受/)
  })
})

describe('资产库素材转成输入框附件', () => {
  it('图片复用资产地址与预览，不重复上传', () => {
    const attachment = assetToCreationAttachment(imageAsset())
    expect(attachment).toMatchObject({
      assetId: 'asset-img-1', name: '参考图.png', kind: 'image', type: 'image/png', mimeType: 'image/png',
      url: '/api/canvas/images/asset-img-1', previewUrl: '/api/canvas/images/asset-img-1/preview',
      file: null, fromAssetLibrary: true,
    })
  })

  it('视频保留时长与片段范围', () => {
    const attachment = assetToCreationAttachment(videoAsset())
    expect(attachment).toMatchObject({
      assetId: 'asset-vid-1', kind: 'video', type: 'video/mp4',
      url: '/api/canvas/images/asset-vid-1', previewUrl: '/api/canvas/images/asset-vid-1',
      duration: 8, originalDuration: 12, sourceStart: 0, sourceEnd: 8,
    })
  })

  it('追加时按资产 id 去重并限制最多 5 个', () => {
    const first = assetToCreationAttachment(imageAsset({ id: 'a' }))
    const second = assetToCreationAttachment(imageAsset({ id: 'b' }))
    const result = mergeCreationAttachments([first], [first, second, assetToCreationAttachment(imageAsset({ id: 'c' })), assetToCreationAttachment(imageAsset({ id: 'd' })), assetToCreationAttachment(imageAsset({ id: 'e' })), assetToCreationAttachment(imageAsset({ id: 'f' }))])
    expect(result.added.map(item => item.assetId)).toEqual(['b', 'c', 'd', 'e'])
    expect(result.skipped).toBe(1)
    expect(result.limitReached).toBe(true)
    expect(result.files).toHaveLength(CREATION_ATTACHMENT_LIMIT)
  })

  it('Agent 目录与普通创作数量分开，支持50项登记而不截断普通模式', () => {
    expect(AGENT_ATTACHMENT_LIMIT).toBe(50)
    expect(creationAttachmentLimit('agent')).toBe(AGENT_ATTACHMENT_LIMIT)
    for (const mode of ['image', 'video', 'audio']) expect(creationAttachmentLimit(mode)).toBe(CREATION_ATTACHMENT_LIMIT)
    const incoming = Array.from({ length: 55 }, (_, i) => assetToCreationAttachment(imageAsset({ id: `batch-${i}`, name: `商品-${i}.png` })))
    const filled = mergeCreationAttachments([], incoming, creationAttachmentLimit('agent'))
    expect(filled.added).toHaveLength(AGENT_ATTACHMENT_LIMIT)
    expect(filled.limitReached).toBe(true)
    expect(filled.added[0].assetId).toBe('batch-0')
    expect(filled.added[49].assetId).toBe('batch-49')
    const appended = mergeCreationAttachments(filled.files, [assetToCreationAttachment(imageAsset({ id: 'late-1' })), assetToCreationAttachment(imageAsset({ id: 'late-2' }))], AGENT_ATTACHMENT_LIMIT)
    expect(appended.added).toEqual([])
    expect(appended.limitReached).toBe(true)
    expect(appended.files).toHaveLength(50)
  })
  it('素材管理按名称类型筛选并稳定分页，移除后的列表不改变原始槽位', () => {
    const entries = Array.from({ length: 205 }, (_, i) => ({ file: { name: i === 77 ? '蓝衬衫.png' : `素材-${i + 1}.${i % 3 ? 'png' : 'md'}`, type: i % 3 ? 'image/png' : 'text/markdown' }, index: i, kindLabel: i % 3 ? '图片' : '文档' }))
    expect(filterAttachmentEntries(entries, '蓝衬衫')).toEqual([entries[77]])
    expect(filterAttachmentEntries(entries, '文档')).toHaveLength(Math.ceil(205 / 3))
    expect(filterAttachmentEntries(entries, '')).toEqual(entries)
    expect(pageAttachmentEntries(entries, 0).items).toHaveLength(40)
    expect(pageAttachmentEntries(entries, 5)).toMatchObject({ page: 5, pageCount: 6, total: 205 })
    expect(pageAttachmentEntries(entries, 5).items).toHaveLength(5)
    expect(pageAttachmentEntries(entries, 99)).toMatchObject({ page: 5 })
    expect(pageAttachmentEntries(entries, -3)).toMatchObject({ page: 0 })
    expect(pageAttachmentEntries(entries, 2).items[0].index).toBe(80)
  })
})

describe('资产库计数与合并口径一致', () => {
  const rows = Array.from({ length: 6 }, (_, i) => imageAsset({ id: String(i + 1) }))
  it.each([[0, 0, 0, 5], [0, 4, 4, 1], [0, 5, 5, 0], [4, 0, 0, 1], [4, 4, 0, 1], [4, 5, 1, 0]])('已有 %i 选择 %i 时仅新增 %i、剩余 %i', (existingCount, selectedCount, added, remaining) => {
    const existingIds = rows.slice(0, existingCount).map(x => x.id)
    const items = rows.slice(0, selectedCount)
    const plan = planAssetSelection({items: [...items, ...items], existingCount, existingIds: [...existingIds, ...existingIds]})
    expect(plan).toMatchObject({existing: existingCount, remaining, duplicates: selectedCount - added})
    expect(plan.additions).toHaveLength(added)
    const existing = rows.slice(0, existingCount).map(assetToCreationAttachment)
    const result = mergeCreationAttachments([...existing, ...existing], plan.additions.map(assetToCreationAttachment))
    expect(result.files).toHaveLength(existingCount + added)
    expect(result.limitReached).toBe(false)
  })
  it('同名不同资产并存，重复的本地附件与库内附件仅占各自一个槽位', () => {
    const local = {name:'参考图.png', size:1024, type:'image/png'}
    const a = assetToCreationAttachment(rows[0]), b = assetToCreationAttachment(rows[1])
    expect(uniqueCreationAttachments([local, local, a, b, a])).toEqual([local, a, b])
  })
})

describe('资产库选择提示', () => {
  const base = { mode: 'image', existingIds: [], existingCount: 0 }
  it('空选择不提示，已有附件跳过且不重复', () => {
    expect(assetSelectionHint({ ...base, items: [] })).toBe('')
    expect(assetSelectionHint({ ...base, items: [imageAsset()], existingIds: ['asset-img-1'], existingCount: 1 })).toBe('所选素材已在附件中。')
  })

  it('超过剩余数量、类型不支持、重复与大小限制给出明确提示', () => {
    expect(assetSelectionHint({ ...base, mode: 'video', videoReferencesAllowed: true, items: [videoAsset()], existingCount: 2 })).toBe('')
    expect(assetSelectionHint({ ...base, mode: 'video', videoReferencesAllowed: true, items: [imageAsset({ id: '1' }), imageAsset({ id: '2' }), imageAsset({ id: '3' }), imageAsset({ id: '4' })], existingCount: 2 })).toMatch(/还可添加 3 项/)
    expect(assetSelectionHint({ ...base, items: [imageAsset({ id: '1' }), imageAsset({ id: '2' }), imageAsset({ id: '3' }), imageAsset({ id: '4' }), imageAsset({ id: '5' }), imageAsset({ id: '6' })] })).toMatch(/最多添加 5 个/)
    expect(assetSelectionHint({ ...base, mode: 'agent', items: [videoAsset()] })).toBe('')
    expect(assetSelectionHint({ ...base, mode: 'video', videoReferencesAllowed: true, publicVideoRequired: true, items: [videoAsset()] })).toMatch(/需要公开链接/)
    expect(assetSelectionHint({ ...base, items: [imageAsset({ mime: 'image/svg+xml', name: 'a.svg' })] })).toMatch(/PNG、JPG、WebP、GIF/)
    expect(assetSelectionHint({ ...base, items: [imageAsset({ size: CREATION_IMAGE_MAX_BYTES + 1 })] })).toMatch(/48 MB/)
  })
})
describe('附件总体积预算', () => {
  it('按60 MB汇总并明确拒绝超出的增量', () => {
    expect(CREATION_ATTACHMENT_TOTAL_BYTES).toBe(60 * 1024 * 1024)
    const first = { size: 20 * 1024 * 1024 }
    const second = { size: 30 * 1024 * 1024 }
    const third = { size: 11 * 1024 * 1024 }
    expect(creationAttachmentTotalBytes([first, second])).toBe(50 * 1024 * 1024)
    expect(creationTotalBudgetIssue([first, second], [third])).toMatch(/60 MB/)
    expect(creationTotalBudgetIssue([first], [second])).toBe('')
  })
})
