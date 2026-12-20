export const GALLERY_PAGE = 60
export const GALLERY_GAP = 12
export const CACHE_LIMIT = 64
export const MAX_THUMBNAILS = 6

// Only mounted tiles between [start, end) can request a thumbnail. Index pages are separate.
export function galleryWindow(total, width, height, top, density = 160, buffer = 1, direction = 1) {
  const gap = GALLERY_GAP
  // Full-page galleries need a distinct compact layout even on a wide monitor.
  const columns = Math.max(1, Math.min(density < 150 ? 10 : 8, Math.floor((width + gap) / (density + gap))))
  const cell = Math.max(1, (width - (columns - 1) * gap) / columns)
  const pitch = Math.round(Math.min(208, cell * .82)) + 30 + gap
  const rows = Math.ceil(total / columns)
  const first = Math.min(Math.max(0, rows - 1), Math.max(0, Math.floor(top / pitch)))
  const last = Math.min(rows, Math.ceil((top + Math.max(height, 1)) / pitch))
  const spare = Math.max(0, Math.floor(CACHE_LIMIT / columns) - (last - first))
  const ahead = Math.min(buffer, spare)
  const behind = Math.min(1, buffer, spare - ahead)
  const start = Math.max(0, first - (direction < 0 ? ahead : behind)) * columns
  const end = Math.min(total, (last + (direction > 0 ? ahead : behind)) * columns)
  return { columns, cell, pitch, start, end, visibleStart:first * columns, visibleEnd:Math.min(total,last * columns),
    offset:first * pitch, height:Math.max(0,rows * pitch - gap) }
}

// Additive increase / multiplicative decrease. Fast navigation pauses admission, never starts a burst.
export function createGalleryBudget(cores=4, memory=4) {
  const ceiling = Math.max(2, Math.min(MAX_THUMBNAILS, Math.ceil(cores / 2), memory <= 2 ? 2 : memory <= 4 ? 4 : 6))
  let limit=Math.min(3,ceiling), latency=0, smooth=0, cooldown=0
  function sample(ms, frameGap=0, failed=false) {
    latency=latency ? .78*latency+.22*ms : ms
    if(failed || frameGap>42 || latency>270) {
      limit=Math.max(1,Math.floor(limit/2)); smooth=0; cooldown=3
    } else if(cooldown>0) cooldown--
    else if(latency<155 && frameGap<25 && ++smooth>=Math.max(3,limit)) {
      limit=Math.min(ceiling,limit+1); smooth=0
    }
  }
  function policy(speed=0) {
    if(speed>2.3) return {parallel:0,buffer:0}
    if(speed>.65) return {parallel:1,buffer:0}
    if(speed>.12) return {parallel:Math.min(limit,2),buffer:1}
    return {parallel:limit,buffer:limit>=4 ? 2 : 1}
  }
  return {sample,policy,ceiling}
}

export function pageFor(index) { return Math.floor(index/GALLERY_PAGE) }
export function assetUrl(item) { return `/api/canvas/images/${encodeURIComponent(item.id)}` }
// Reuse the same local asset, never re-upload a thumbnail or copy arbitrary canvas layout fields.
export function galleryAsset(item) {
  const url = assetUrl(item)
  return {
    id:item.id, assetId:item.id, name:item.name, kind:item.kind, mime:item.mime, size:item.size, source:item.source,
    number:item.number,
    url, originalUrl:url, previewUrl:item.hasPreview || item.mime==='image/svg+xml' ? `${url}/preview` : url,
    previewMime:item.previewMime, svgInfo:item.layerCount ? {layerCount:item.layerCount} : undefined,
    layout:{r:item.ratio, _duration:item.duration, _originalDuration:item.originalDuration,
      _sourceStart:item.sourceStart, _sourceEnd:item.sourceEnd},
  }
}
export function mediaBytes(value) {
  let size=Number(value)||0, unit=0
  const units=['B','KB','MB','GB','TB']
  while(size>=1024 && unit<units.length-1) {size/=1024;unit++}
  return `${size.toLocaleString('zh-CN',{maximumFractionDigits:1})} ${units[unit]}`
}
export function mediaFormat(item) {
  const ext=item.mime?.split('/')[1]?.split('+')[0]
  return ext==='jpeg'?'JPG':ext?.toUpperCase() || (item.kind==='video'?'视频':'图片')
}
