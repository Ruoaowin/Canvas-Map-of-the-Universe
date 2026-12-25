/* ══════════════════════════════════════════════════════════════════════════
   首页创作输入框附件：类型 / 数量 / 大小限制与资产库素材转换
   ──────────────────────────────────────────────────────────────────────────
   本地上传与资产库选择共用同一套限制：
     - 图片 PNG/JPG/WebP/GIF，单张 ≤ 48 MB
     - 视频 MP4/WebM/OGG，压缩后 ≤ 24 MB、≤ 3 分钟
     - 单次所选附件总体积 ≤ 60 MB（超出时先自动压缩）
     - 每次最多 5 个附件；视频参考还受当前模型能力约束
   ══════════════════════════════════════════════════════════════════════════ */

import { normalizeMediaDuration } from './canvasMedia.js'
import { assetUrl } from './galleryBudget.js'

export const CREATION_ATTACHMENT_LIMIT = 5
// Agent registers a local catalogue; this count is independent of how many
// pixels a vision model can consume in one request.
export const AGENT_ATTACHMENT_LIMIT = 50
export const creationAttachmentLimit = mode => mode === 'agent' ? AGENT_ATTACHMENT_LIMIT : CREATION_ATTACHMENT_LIMIT
export const CREATION_IMAGE_MAX_BYTES = 48 * 1024 * 1024
export const CREATION_VIDEO_MAX_BYTES = 24 * 1024 * 1024
export const CREATION_VIDEO_MAX_SECONDS = 180
export const CREATION_ATTACHMENT_TOTAL_BYTES = 60 * 1024 * 1024
export const CREATION_IMAGE_MIME_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const CREATION_VIDEO_MIME_TYPES = Object.freeze(['video/mp4', 'video/webm', 'video/ogg'])

const IMAGE_TYPES = new Set(CREATION_IMAGE_MIME_TYPES)
const VIDEO_TYPES = new Set(CREATION_VIDEO_MIME_TYPES)
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i
const VIDEO_EXT = /\.(mp4|webm|og[gv])$/i
const DOCUMENT_EXT = /\.(txt|md|csv|json)$/i
const EXT_MIME = Object.freeze({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', ogv: 'video/ogg',
})

function attachmentAssetNumber(item) {
  const value = Number(item?.number ?? item?.assetNumber)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export function normalizeAttachmentMime(item) {
  return String(item?.mimeType || item?.mime || item?.type || '').split(';')[0].trim().toLowerCase()
}

export function attachmentMime(item) {
  const declared = normalizeAttachmentMime(item)
  if (declared) return declared
  const name = String(item?.name || item?.originalName || '')
  const match = /\.([a-z0-9]+)$/i.exec(name)
  return match ? (EXT_MIME[match[1].toLowerCase()] || '') : ''
}

export function creationAttachmentKind(item) {
  if (!item) return ''
  const explicit = String(item.kind || item.mediaType || '').toLowerCase()
  if (explicit === 'image' || explicit === 'video') return explicit
  const mime = normalizeAttachmentMime(item)
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  const name = String(item.name || item.originalName || '')
  if (IMAGE_EXT.test(name)) return 'image'
  if (VIDEO_EXT.test(name)) return 'video'
  return ''
}

export function isCreationDocument(item) {
  const name = String(item?.name || item?.originalName || '')
  const mime = normalizeAttachmentMime(item)
  return DOCUMENT_EXT.test(name) || mime.startsWith('text/') || mime === 'application/json'
}

export function isCreationLibraryItem(item) {
  return Boolean(item?.fromAssetLibrary || (item?.id && !(item instanceof Blob) && (item.kind === 'image' || item.kind === 'video')))
}

export function attachmentDuration(item) {
  const selected = item?.duration ?? item?.layout?._duration
  if (selected !== undefined && selected !== null && selected !== '') return normalizeMediaDuration(selected)
  return normalizeMediaDuration(item?.originalDuration ?? item?.layout?._originalDuration)
}

export function attachmentKey(item) {
  if (!item) return ''
  const assetId = String(item.assetId || (item.fromAssetLibrary ? item.id : '') || '').trim()
  if (assetId) return `asset:${assetId}`
  return `${String(item.name || item.originalName || '')}:${Number(item.size) || 0}:${attachmentMime(item)}`
}

/** 单个附件在指定创作模式 / 模型下是否可用；可用返回空字符串。 */
export function creationAttachmentIssue(item, options = {}) {
  if (!item) return '附件无效。'
  const mode = options.mode || 'agent'
  const library = options.library ?? isCreationLibraryItem(item)
  const kind = creationAttachmentKind(item)
  if (mode === 'audio') return '音频创作不接受附件。'
  if (!kind) {
    if (isCreationDocument(item)) return mode === 'agent' ? '' : '当前模式不接受这类附件。'
    return '当前模式不接受这类附件。'
  }
  const mime = attachmentMime(item)
  const size = Number(item.size) || 0
  if (kind === 'image') {
    if (mime && !IMAGE_TYPES.has(mime)) return '仅支持 PNG、JPG、WebP、GIF 图片。'
    if (size > CREATION_IMAGE_MAX_BYTES) return '单张图片最大 48 MB。'
    return ''
  }
  if (mode !== 'video' && mode !== 'agent') return '当前模式不接受视频附件，请选择图片。'
  if (mode === 'video') {
    if (!options.videoReferencesAllowed) return '当前模型不接受视频作为参考，可以改用图片。'
    if (options.publicVideoRequired) return '这个模型的参考视频需要公开链接，不能添加本机视频。'
  }
  if (mime && !VIDEO_TYPES.has(mime)) return '仅支持 MP4、WebM、OGG 视频。'
  if (!options.skipVideoSize && size > CREATION_VIDEO_MAX_BYTES) return '视频最大 24 MB。'
  const duration = attachmentDuration(item)
  if (library && !duration) return '视频缺少已确认的时长，无法添加。'
  if (duration > CREATION_VIDEO_MAX_SECONDS + 0.5) return '视频最长 3 分钟，请先裁剪片段。'
  return ''
}

/** 从资产库条目生成输入框附件对象；提交时复用该资产，不重复上传。 */
export function assetToCreationAttachment(item) {
  const id = String(item?.id || item?.assetId || '').trim()
  const kind = creationAttachmentKind(item)
  const mime = attachmentMime(item) || (kind === 'video' ? 'video/mp4' : 'image/png')
  const url = item?.url || assetUrl({ id })
  const hasPreview = Boolean(item?.hasPreview || item?.previewMime || item?.mime === 'image/svg+xml')
  const previewUrl = kind === 'image' && hasPreview ? `${url}/preview` : url
  const attachment = {
    attachmentId: `asset_${id}`,
    assetId: id,
    assetNumber: attachmentAssetNumber(item),
    name: item?.name || (kind === 'video' ? '视频素材' : '图片素材'),
    originalName: item?.name || '',
    type: mime,
    mimeType: mime,
    kind,
    size: Number(item?.size) || 0,
    url,
    previewUrl: item?.previewUrl || previewUrl,
    file: null,
    fromAssetLibrary: true,
  }
  if (kind === 'video') {
    const duration = attachmentDuration(item)
    const sourceStart = Number(item?.sourceStart ?? item?.layout?._sourceStart ?? 0) || 0
    attachment.duration = duration
    attachment.originalDuration = normalizeMediaDuration(item?.originalDuration ?? item?.layout?._originalDuration, duration)
    attachment.sourceStart = sourceStart
    attachment.sourceEnd = Number(item?.sourceEnd ?? item?.layout?._sourceEnd ?? (sourceStart + duration)) || (sourceStart + duration)
  }
  return attachment
}

export function uniqueCreationAttachments(files = []) {
  const seen = new Set()
  return files.filter(file => {
    if (!file) return false
    const key = attachmentKey(file)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function creationAttachmentTotalBytes(files = []) {
  return (Array.isArray(files) ? files : []).reduce((sum, item) => sum + Math.max(0, Number(item?.size) || 0), 0)
}

/** 现有附件加上候选附件后的总体积；超限时返回可直接展示的提示。 */
export function creationTotalBudgetIssue(existing = [], incoming = [], limit = CREATION_ATTACHMENT_TOTAL_BYTES) {
  const total = creationAttachmentTotalBytes([...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])])
  return total > Number(limit) ? `附件总体积不能超过 ${Math.round(Number(limit) / 1024 / 1024)} MB。` : ''
}

/** Stable collection search and windowing for the Agent attachment manager. */
export function filterAttachmentEntries(entries = [], query = '') {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return entries.slice()
  return entries.filter(entry => `${entry?.file?.name || ''} ${entry?.file?.type || ''} ${entry?.kindLabel || ''}`.toLowerCase().includes(needle))
}
export function pageAttachmentEntries(entries = [], page = 0, pageSize = 40) {
  const size = Math.max(1, Math.floor(Number(pageSize) || 40))
  const pageCount = Math.max(1, Math.ceil(entries.length / size))
  const current = Math.min(pageCount - 1, Math.max(0, Math.floor(Number(page) || 0)))
  return { page: current, pageCount, total: entries.length, items: entries.slice(current * size, current * size + size) }
}

/** 追加附件：按资产 id 或文件指纹去重，并守住总数量上限。 */
export function mergeCreationAttachments(existing, incoming, limit = CREATION_ATTACHMENT_LIMIT) {
  const files = uniqueCreationAttachments(existing || [])
  const seen = new Set(files.map(attachmentKey))
  const added = []
  let skipped = 0
  let limitReached = false
  for (const item of incoming || []) {
    if (!item) continue
    const key = attachmentKey(item)
    if (seen.has(key)) { skipped += 1; continue }
    if (files.length >= limit) { limitReached = true; break }
    files.push(item)
    added.push(item)
    seen.add(key)
  }
  return { files, added, skipped, limitReached }
}

/** 选择计数与真正写入共用 ID 口径；同名不同 ID 不是重复项。 */
export function planAssetSelection({ items = [], existingIds = [], existingCount = 0, limit = CREATION_ATTACHMENT_LIMIT } = {}) {
  const used = new Set(existingIds.map(String).filter(Boolean))
  const unique = new Map()
  for (const item of items) {
    const id = String(item?.id || item?.assetId || '')
    if (id && !unique.has(id)) unique.set(id, item)
  }
  const additions = [...unique].filter(([id]) => !used.has(id)).map(([, item]) => item)
  const existing = Math.max(used.size, Number(existingCount) || 0)
  const available = Math.max(0, limit - existing)
  return { additions, existing, available, remaining: Math.max(0, available - additions.length), duplicates: unique.size - additions.length }
}

/** 资产库选择器底部的提示；空字符串表示当前选择可以确认。 */
export function assetSelectionHint({
  items = [],
  mode = 'agent',
  videoReferencesAllowed = false,
  publicVideoRequired = false,
  existingIds = [],
  existingCount = 0,
  limit = CREATION_ATTACHMENT_LIMIT,
} = {}) {
  if (!items.length) return ''
  const { additions, available: remaining } = planAssetSelection({ items, existingIds, existingCount, limit })
  if (!additions.length) return '所选素材已在附件中。'
  if (additions.length > remaining) {
    return remaining > 0 && remaining < limit ? `还可添加 ${remaining} 项附件，请减少选择。` : `一次最多添加 ${limit} 个附件。`
  }
  for (const item of additions) {
    const issue = creationAttachmentIssue(item, {
      mode,
      videoReferencesAllowed,
      publicVideoRequired,
      library: true,
    })
    if (issue) return `「${item.name || '素材'}」${issue}`
  }
  return ''
}
