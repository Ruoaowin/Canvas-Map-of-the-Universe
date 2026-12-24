export function normalizeCanvasCamera(camera = {}) {
  return {
    x: Number.isFinite(Number(camera.x)) ? Number(camera.x) : 0,
    y: Number.isFinite(Number(camera.y)) ? Number(camera.y) : 0,
    scale: Math.min(4, Math.max(0.1, Number.isFinite(Number(camera.scale)) ? Number(camera.scale) : 1)),
  }
}

// A pan is measured in screen pixels. Moving its origin must not scale the delta.
export function rebaseCanvasCamera(camera, from = {}, to = {}) {
  const current = normalizeCanvasCamera(camera)
  return {
    ...current,
    x: current.x + (Number(from.x) || 0) - (Number(to.x) || 0),
    y: current.y + (Number(from.y) || 0) - (Number(to.y) || 0),
  }
}

export function canvasFrameToolbarStyle(frame, camera, viewportHeight, keepVisible = false, { viewportWidth = 0, drawing = false, controlMinimum = 1 } = {}) {
  const current = normalizeCanvasCamera(camera)
  const left = current.x + (Number(frame?.x) || 0) * current.scale
  const right = left + Math.max(320, Number(frame?.w) || 960) * current.scale
  const top = current.y + (Number(frame?.y) || 0) * current.scale
  const bottom = top + Math.max(240, Number(frame?.h) || 640) * current.scale
  const touchesViewport = keepVisible && bottom > 0 && top < viewportHeight && (!viewportWidth || (right > 0 && left < viewportWidth))
  const transform = `scale(${controlMinimum / current.scale})`
  // Reserve room for the capsule row without changing the artboard's position.
  const reservedWidth = (drawing ? 640 : 460) * controlMinimum
  const maxLeft = Math.max(12, viewportWidth - reservedWidth - 12)
  const horizontal = touchesViewport && viewportWidth ? `${(Math.max(12, Math.min(maxLeft, left)) - left) / current.scale}px` : '-1px'
  const wrap = controlMinimum > 1 && viewportWidth ? { maxWidth: `${Math.max(1, (viewportWidth - 24) / controlMinimum)}px` } : {}
  if (top < (controlMinimum > 1 ? 16 + 92 * controlMinimum : 108)) {
    // When the board itself is completely above the window, its controls leave with it.
    const offset = touchesViewport ? Math.max(10, 8 - top) : 10
    return { ...wrap, left: horizontal, transform, transformOrigin: 'left top', top: `${offset / current.scale}px`, bottom: '' }
  }
  return { ...wrap, left: horizontal, transform, transformOrigin: 'left bottom', top: '', bottom: `calc(100% + ${10 / current.scale}px)` }
}

export function canvasCameraTransform(camera = {}) {
  const current = normalizeCanvasCamera(camera)
  return `matrix(${current.scale}, 0, 0, ${current.scale}, ${current.x}, ${current.y})`
}

export function canvasViewportWorldRect(camera, width, height, overscan = 2) {
  const current = normalizeCanvasCamera(camera)
  const worldWidth = Math.max(1, Number(width) || 1) / current.scale
  const worldHeight = Math.max(1, Number(height) || 1) / current.scale
  const fixedOverscan = overscan && typeof overscan === 'object' ? overscan : null
  const marginX = fixedOverscan
    ? Math.max(0, Number(fixedOverscan.x ?? fixedOverscan.pixels) || 0) / current.scale
    : worldWidth * Math.max(0, Number(overscan) || 0)
  const marginY = fixedOverscan
    ? Math.max(0, Number(fixedOverscan.y ?? fixedOverscan.pixels) || 0) / current.scale
    : worldHeight * Math.max(0, Number(overscan) || 0)
  const left = -current.x / current.scale - marginX
  const top = -current.y / current.scale - marginY
  return {
    left,
    top,
    right: left + worldWidth + marginX * 2,
    bottom: top + worldHeight + marginY * 2,
    width: worldWidth + marginX * 2,
    height: worldHeight + marginY * 2,
  }
}

export function canvasRectsIntersect(left, right) {
  if (!left || !right) return false
  return Number(left.right) >= Number(right.left)
    && Number(left.left) <= Number(right.right)
    && Number(left.bottom) >= Number(right.top)
    && Number(left.top) <= Number(right.bottom)
}

export function canvasNodeRect(node = {}, fallback = { w: 280, h: 280 }) {
  const left = Number(node.cx ?? node.x ?? node.left) || 0
  const top = Number(node.cy ?? node.y ?? node.top) || 0
  const width = Math.max(1, Number(node.cw ?? node.w ?? node.width) || Number(fallback.w) || 280)
  const height = Math.max(1, Number(node.ch ?? node.h ?? node.height) || Number(fallback.h) || 280)
  return {
    x: left,
    y: top,
    w: width,
    h: height,
    left,
    top,
    right: left + width,
    bottom: top + height,
    midX: left + width / 2,
    midY: top + height / 2,
  }
}

export function canvasLinkGeometry(fromRect, toRect) {
  if (!fromRect || !toRect) return null
  const x1 = Number(fromRect.right)
  const y1 = Number(fromRect.midY)
  const x2 = Number(toRect.left)
  const y2 = Number(toRect.midY)
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45)
  const c1x = x1 + dx
  const c2x = x2 - dx
  const left = Math.min(x1, x2, c1x, c2x)
  const right = Math.max(x1, x2, c1x, c2x)
  const top = Math.min(y1, y2)
  const bottom = Math.max(y1, y2)
  return {
    d: `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`,
    mx: (x1 + x2) / 2,
    my: (y1 + y2) / 2,
    bounds: { left, top, right, bottom, width: right - left, height: bottom - top },
  }
}

export function visibleCanvasNodeIds(nodes, viewportRect, forceIds = []) {
  const forced = new Set((forceIds || []).map(String))
  const visible = new Set()
  for (const node of nodes || []) {
    const id = String(node?.id ?? '')
    if (!id) continue
    if (forced.has(id) || canvasRectsIntersect(canvasNodeRect(node), viewportRect)) visible.add(id)
  }
  return visible
}

export function createLatestFrameScheduler(callback, options = {}) {
  const requestFrame = options.requestFrame || globalThis.requestAnimationFrame
  const cancelFrame = options.cancelFrame || globalThis.cancelAnimationFrame
  let frameId = 0
  let latest

  function flush() {
    frameId = 0
    const value = latest
    latest = undefined
    callback(value)
  }

  function schedule(value) {
    latest = value
    if (!frameId) frameId = requestFrame(flush)
  }

  schedule.flush = () => {
    if (frameId) cancelFrame?.(frameId)
    if (frameId || latest !== undefined) flush()
  }
  schedule.cancel = () => {
    if (frameId) cancelFrame?.(frameId)
    frameId = 0
    latest = undefined
  }
  // Consumers already running in a pointer rAF must not enqueue a second one.
  schedule.now = value => {
    schedule.cancel()
    callback(value)
  }
  return schedule
}
