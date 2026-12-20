export function resolveCanvasToolbarPosition({
  viewportRect,
  anchorRect,
  toolbarWidth = 360,
  toolbarHeight = 46,
  gap = 12,
  edgePadding = 16,
  bottomInset = 100,
  preferTop = false,
  // Natural-width capsules can slide away from fixed canvas chrome, but never shrink.
  capsuleInsets,
} = {}) {
  const viewportWidth = Math.max(1, Number(viewportRect?.width) || 1)
  const viewportHeight = Math.max(1, Number(viewportRect?.height) || 1)
  const viewportLeft = Number(viewportRect?.left) || 0
  const viewportTop = Number(viewportRect?.top) || 0
  const naturalWidth = Math.max(1, Number(toolbarWidth) || 360)
  const width = capsuleInsets ? naturalWidth : Math.min(naturalWidth, Math.max(1, viewportWidth - edgePadding * 2))
  const height = Math.max(1, Number(toolbarHeight) || 46)
  const safeTop = capsuleInsets?.top ?? edgePadding
  const safeBottom = Math.max(safeTop, viewportHeight - Math.max(0, Number(bottomInset) || 0))

  const anchorLeft = Number(anchorRect?.left ?? viewportLeft)
  const anchorTop = Number(anchorRect?.top ?? viewportTop)
  const anchorRight = Number(anchorRect?.right ?? anchorLeft)
  const anchorBottom = Number(anchorRect?.bottom ?? anchorTop)

  const centeredLeft = (anchorLeft + anchorRight) / 2 - viewportLeft
  const leftPad = capsuleInsets?.left ?? edgePadding
  const rightPad = capsuleInsets?.right ?? edgePadding
  const minLeft = leftPad + width / 2
  const maxLeft = viewportWidth - rightPad - width / 2
  const left = capsuleInsets && maxLeft < minLeft
    ? Math.min(Math.max(centeredLeft, width / 2), Math.max(width / 2, viewportWidth - width / 2))
    : Math.min(Math.max(centeredLeft, minLeft), Math.max(minLeft, maxLeft))

  const belowTop = anchorBottom - viewportTop + gap
  const aboveTop = anchorTop - viewportTop - gap - height
  const clampedPreferredTop = Math.max(safeTop, aboveTop)
  const preferredTopFits = clampedPreferredTop + height <= anchorTop - viewportTop
  let top
  let placement
  if (capsuleInsets) {
    const preferred = preferTop ? aboveTop : belowTop
    top = Math.min(Math.max(preferred, safeTop), Math.max(safeTop, safeBottom - height))
    placement = top === preferred ? (preferTop ? 'top' : 'bottom') : 'viewport'
  } else if (preferTop && preferredTopFits) {
    top = clampedPreferredTop
    placement = 'top'
  } else if (belowTop + height <= safeBottom) {
    top = belowTop
    placement = 'bottom'
  } else if (aboveTop >= safeTop) {
    top = aboveTop
    placement = 'top'
  } else {
    top = Math.min(Math.max(belowTop, safeTop), Math.max(safeTop, safeBottom - height))
    placement = 'viewport'
  }

  return { left, top, placement }
}

export function resolveCanvasToolFormPosition({ viewportWidth, viewportHeight, anchorRect, toolbarRect, formHeight }) {
  const edge = 12
  const gap = 16
  const right = Math.max(edge + 1, viewportWidth - edge)
  const bottom = Math.max(edge + 1, viewportHeight - edge)
  const width = Math.min(300, right - edge)
  const maxHeight = Math.max(1, Math.min(520, Math.floor(viewportHeight * 0.62), bottom - edge))
  const height = Math.min(formHeight || maxHeight, maxHeight)
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max)
  const top = clamp(toolbarRect.top, edge, bottom - height)
  const rightX = Math.max(edge, Math.max(anchorRect.right, toolbarRect.right) + gap)
  const leftX = Math.min(right - width, Math.min(anchorRect.left, toolbarRect.left) - gap - width)
  if (rightX + width <= right) return { left: rightX, top, width, maxHeight }
  if (leftX >= edge) return { left: leftX, top, width, maxHeight }

  // A wide image can leave no room on either side. Use a scrollable slot
  // outside the image if possible, otherwise keep at least the toolbar clear.
  const left = clamp(toolbarRect.right - width, edge, right - width)
  function verticalSlot(above, below) {
    const aboveEnd = clamp(above - gap, edge, bottom)
    const belowStart = clamp(below + gap, edge, bottom)
    const aboveRoom = aboveEnd - edge
    const belowRoom = bottom - belowStart
    return belowRoom >= height || belowRoom >= aboveRoom
      ? { top: belowStart, room: belowRoom }
      : { top: aboveEnd - Math.min(height, aboveRoom), room: aboveRoom }
  }
  let slot = verticalSlot(Math.min(anchorRect.top, toolbarRect.top), Math.max(anchorRect.bottom, toolbarRect.bottom))
  if (slot.room < Math.min(120, height)) slot = verticalSlot(toolbarRect.top, toolbarRect.bottom)
  if (!slot.room) return { left, top, width, maxHeight }
  return { left, top: slot.top, width, maxHeight: Math.min(maxHeight, slot.room) }
}

export function canvasWorldRectToViewportRect(worldRect, camera = {}, viewportWidth = 1, viewportHeight = 1) {
  const scale = Math.max(0.01, Number(camera?.scale) || 1)
  const x = Number(camera?.x) || 0
  const y = Number(camera?.y) || 0
  const left = x + (Number(worldRect?.left) || 0) * scale
  const top = y + (Number(worldRect?.top) || 0) * scale
  const width = Math.max(0, Number(worldRect?.w) || 0) * scale
  const height = Math.max(0, Number(worldRect?.h) || 0) * scale
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    viewportWidth: Math.max(1, Number(viewportWidth) || 1),
    viewportHeight: Math.max(1, Number(viewportHeight) || 1),
  }
}
