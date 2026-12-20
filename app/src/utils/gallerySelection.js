import { GALLERY_GAP } from './galleryBudget.js'

export function tileSelectionAction({ ctrlKey, metaKey, shiftKey }, selecting, anchor, index) {
  const append = Boolean(ctrlKey || metaKey)
  if (shiftKey) return { type: 'range', start: Math.min(anchor ?? index, index), end: Math.max(anchor ?? index, index), anchor: anchor ?? index, append }
  return { type: append || selecting ? 'toggle' : 'preview', anchor: index }
}

export function mergeGallerySelection(previous, matches, append = false) {
  return new Map([...(append ? previous : []), ...matches])
}

export function toggleGalleryItem(selected, item) {
  if (selected.has(item.id)) selected.delete(item.id)
  else selected.set(item.id, item)
}

export function galleryContextItems(selected, item) {
  return selected.has(item.id) ? [...selected.values()].map(row => row.id === item.id ? item : row) : [item]
}

export function isGallerySelectAll(event) {
  return !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'
}

export function dragRectangle(start, end) {
  return { left: Math.min(start.x, end.x), top: Math.min(start.y, end.y), right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y) }
}

// Match the virtual CSS grid in content coordinates, including its real gaps.
// A drag in a gutter or one that only touches a tile's edge does not hit it.
export function marqueeSpan(rect, { columns, cell, pitch }, total) {
  if (!total || rect.left >= rect.right || rect.top >= rect.bottom) return null
  const stride = cell + GALLERY_GAP
  const firstCol = Math.max(0, Math.floor((rect.left + GALLERY_GAP) / stride))
  const lastCol = Math.min(columns - 1, Math.ceil(rect.right / stride) - 1)
  const firstRow = Math.max(0, Math.floor((rect.top + GALLERY_GAP) / pitch))
  const lastRow = Math.min(Math.floor((total - 1) / columns), Math.ceil(rect.bottom / pitch) - 1)
  if (firstRow > lastRow || firstCol > lastCol || firstRow * columns + firstCol >= total) return null
  return { firstCol, lastCol, firstRow, lastRow }
}

export function marqueeContains(span, index, columns) {
  if (!span) return false
  const row = Math.floor(index / columns), col = index % columns
  return row >= span.firstRow && row <= span.lastRow && col >= span.firstCol && col <= span.lastCol
}

export function marqueeScrollSpeed(y, height) {
  const edge = Math.min(52, height / 3)
  if (!edge) return 0
  if (y < edge) return -Math.min(1, (edge - y) / edge) * 1.1
  if (y > height - edge) return Math.min(1, (y - height + edge) / edge) * 1.1
  return 0
}
