import { splitAssetName } from './asset-library.js'

const extensions = {
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'], 'image/gif': ['gif'],
  'image/avif': ['avif'], 'image/bmp': ['bmp'], 'image/heic': ['heic'], 'image/heif': ['heif'],
  'image/svg+xml': ['svg'], 'image/tiff': ['tif', 'tiff'], 'image/x-icon': ['ico'],
  'video/mp4': ['mp4', 'm4v'], 'video/webm': ['webm'], 'video/quicktime': ['mov', 'qt'],
  'video/x-m4v': ['m4v', 'mp4'], 'video/mpeg': ['mpeg', 'mpg'], 'video/x-msvideo': ['avi'],
  'video/x-matroska': ['mkv'], 'video/ogg': ['ogv', 'ogg'],
}
const mediaExtensions = new Set(Object.values(extensions).flat())

export function assetExportName(name, mime, kind) {
  const sanitized = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim().replace(/^[. ]+|[. ]+$/g, '')
  const { base, extension } = splitAssetName(sanitized)
  const allowed = extensions[String(mime ?? '').split(';')[0].trim().toLowerCase()] || []
  const ext = extension.slice(1).toLowerCase()
  let stem = base || (kind === 'video' ? '视频' : '素材')
  let suffix = extension
  if (allowed.length && !allowed.includes(ext)) {
    if (ext && !mediaExtensions.has(ext)) stem += extension
    suffix = '.' + allowed[0]
  }
  stem = stem.replace(/[. ]+$/g, '')
  if (/^(con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(stem)) stem = '_' + stem
  return stem + suffix
}

export function assetExportCandidate(name, attempt = 0) {
  const { base, extension } = splitAssetName(name)
  const suffix = attempt ? ` (${attempt})` : ''
  // Fit the filename component in a 255-byte filesystem limit without cutting a code point.
  let size = suffix.length + extension.length
  let stem = ''
  for (const ch of base) {
    const code = ch.codePointAt(0)
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (size > 255) break
    stem += ch
  }
  return stem.replace(/[. ]+$/g, '') + suffix + extension
}

export function summarizeAssetExport(items, results, error = '未收到文件保存结果，请重试。') {
  const byId = new Map(results.map(result => [result.id, result]))
  const saved = [], failed = []
  for (const item of items) {
    const result = byId.get(item.id)
    if (result?.ok) saved.push({ item, filename: result.filename })
    else failed.push({ item, error: result?.error || error })
  }
  return { saved, failed }
}
