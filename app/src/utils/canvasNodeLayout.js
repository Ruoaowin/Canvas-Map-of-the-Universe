export const CANVAS_GRID_SIZE = 24

const NODE_RESIZE_LIMITS = Object.freeze({
  image: Object.freeze({ minW: 120, minH: 96, maxW: 2400, maxH: 2400 }),
  video: Object.freeze({ minW: 280, minH: 190, maxW: 2400, maxH: 2400 }),
  prompt: Object.freeze({ minW: 280, minH: 260, maxW: 1800, maxH: 1800 }),
  info: Object.freeze({ minW: 280, minH: 240, maxW: 1800, maxH: 1800 }),
  'seedream-operation': Object.freeze({ minW: 480, minH: 520, maxW: 1800, maxH: 1800 }),
  directorstage: Object.freeze({ minW: 280, minH: 190, maxW: 1440, maxH: 1080 }),
  'canvas-import-tool': Object.freeze({ minW: 280, minH: 200, maxW: 900, maxH: 960 }),
})

const CANVAS_IMPORT_TOOL_SIZE = Object.freeze({ w: 320, h: 250 })

export function canvasImportToolNodeSize() {
  return { ...CANVAS_IMPORT_TOOL_SIZE }
}

const PROMPT_NODE_PRESETS = Object.freeze({
  auto: { w: 360, h: 300 },
  '1:1': { w: 340, h: 300 },
  '16:9': { w: 400, h: 290 },
  '9:16': { w: 300, h: 340 },
  '4:3': { w: 380, h: 300 },
  '3:4': { w: 320, h: 330 },
})

export function promptNodeSize(ratio = 'auto') {
  const key = String(ratio || 'auto').trim().toLowerCase()
  const preset = PROMPT_NODE_PRESETS[key]
  if (preset) return { ...preset }

  const [rawW, rawH] = key.split(':').map(Number)
  const aspectW = rawW > 0 ? rawW : 0
  const aspectH = rawH > 0 ? rawH : 0
  if (!(aspectW > 0 && aspectH > 0)) return { ...PROMPT_NODE_PRESETS.auto }

  const MIN_W = 300
  const MAX_W = 420
  const MIN_H = 290
  const MAX_H = 340
  const ratioValue = aspectW / aspectH
  const width = Math.round(MIN_W + Math.min(1, Math.max(0, (ratioValue - 0.56) / 1.22)) * (MAX_W - MIN_W))
  const portraitWeight = Math.min(1, Math.max(0, (1 - ratioValue) / 0.44))
  const height = Math.round(MIN_H + portraitWeight * (MAX_H - MIN_H))
  return { w: width, h: height }
}

export function imageNodeSize(ratio = '1:1') {
  const [rawW, rawH] = String(ratio || '1:1').split(':').map(Number)
  const aspectW = rawW > 0 ? rawW : 1
  const aspectH = rawH > 0 ? rawH : 1
  const base = 420
  if (aspectW >= aspectH) {
    const w = Math.min(640, Math.max(280, Math.round(base * (aspectW / aspectH))))
    return { w, h: Math.max(140, Math.round(w * (aspectH / aspectW))) }
  }
  const h = Math.min(640, Math.max(280, Math.round(base * (aspectH / aspectW))))
  return { w: Math.max(140, Math.round(h * (aspectW / aspectH))), h }
}

// Only newly imported photographs use this size policy. Existing layouts and
// generated / sliced artwork keep their own width and geometry.
export const IMPORT_IMAGE_HEIGHT = imageNodeSize('1:1').h
export function importedImageSize(width, height) {
  const ratio = Number(width) / Number(height)
  const aspect = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  return { w: Math.max(1, Math.round(IMPORT_IMAGE_HEIGHT * aspect)), h: IMPORT_IMAGE_HEIGHT }
}

export function importedBatchLayout(cards, columns = 3, gap = 24) {
  let x = 0, y = 0, rowHeight = 0, width = 0
  const positions = cards.map(({cw, ch}, i) => {
    if (i && i % columns === 0) { y += rowHeight + gap; x = rowHeight = 0 }
    const pos = {x, y}
    rowHeight = Math.max(rowHeight, ch)
    x += cw
    width = Math.max(width, x)
    x += gap
    return pos
  })
  return { positions, width, height:y+rowHeight }
}

export function imageNodeSizeFromPixels(pixelWidth, pixelHeight, preferredWidth = 0) {
  const sourceWidth = Number(pixelWidth)
  const sourceHeight = Number(pixelHeight)
  if (!(sourceWidth > 0 && sourceHeight > 0)) return imageNodeSize('1:1')

  const aspect = sourceWidth / sourceHeight
  const requestedWidth = Number(preferredWidth)
  const width = requestedWidth > 0
    ? Math.max(80, Math.round(requestedWidth))
    : imageNodeSize(`${sourceWidth}:${sourceHeight}`).w

  return {
    w: width,
    h: Math.max(1, Math.round(width / aspect)),
  }
}

export function imageResolutionLabel(pixelWidth, pixelHeight) {
  const width = Math.round(Number(pixelWidth) || 0)
  const height = Math.round(Number(pixelHeight) || 0)
  return width > 0 && height > 0 ? `${width} × ${height}` : ''
}

export function snapCanvasCoordinate(value, enabled, gridSize = CANVAS_GRID_SIZE) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || !enabled) return numeric
  const step = Number(gridSize)
  if (!(step > 0)) return numeric
  return Math.round(numeric / step) * step
}

export function canvasNodeResizeLimits(kind = 'image') {
  return { ...(NODE_RESIZE_LIMITS[String(kind || 'image').toLowerCase()] || NODE_RESIZE_LIMITS.image) }
}

export function resizeCanvasNodeSize({ width, height, deltaX = 0, deltaY = 0, zoom = 1, kind = 'image' } = {}) {
  const limits = canvasNodeResizeLimits(kind)
  const safeZoom = Number(zoom) > 0 ? Number(zoom) : 1
  const startWidth = Number(width) > 0 ? Number(width) : limits.minW
  const startHeight = Number(height) > 0 ? Number(height) : limits.minH
  return {
    w: Math.round(Math.max(limits.minW, Math.min(limits.maxW, startWidth + Number(deltaX || 0) / safeZoom))),
    h: Math.round(Math.max(limits.minH, Math.min(limits.maxH, startHeight + Number(deltaY || 0) / safeZoom))),
  }
}

export function canvasNodeContentScale(width, height, baseWidth, baseHeight) {
  const w = Number(width)
  const h = Number(height)
  const bw = Number(baseWidth)
  const bh = Number(baseHeight)
  if (!(w > 0 && h > 0 && bw > 0 && bh > 0)) return 1
  const areaScale = Math.sqrt((w * h) / (bw * bh))
  return Math.max(0.78, Math.min(2.6, Math.round(areaScale * 1000) / 1000))
}

export function compactPromptNode(card) {
  if (!card || !['prompt'].includes(String(card.kind || card.type || '').toLowerCase())) return false
  const size = promptNodeSize(card.ratio || card.r || 'auto')
  if (card._manualSize === true) {
    const limits = canvasNodeResizeLimits('prompt')
    const width = Math.max(limits.minW, Math.min(limits.maxW, Math.round(Number(card.cw) || size.w)))
    const height = Math.max(limits.minH, Math.min(limits.maxH, Math.round(Number(card.ch) || size.h)))
    const changed = Number(card.cw) !== width || Number(card.ch) !== height
    if (changed) {
      card.cw = width
      card.ch = height
    }
    return changed
  }
  const customHeight = card._promptHeightCustomized === true
  const height = customHeight
    ? Math.max(size.h, Math.min(900, Math.round(Number(card.ch) || size.h)))
    : size.h
  const changed = Number(card.cw) !== size.w || Number(card.ch) !== height
  if (changed) {
    card.cw = size.w
    card.ch = height
  }
  return changed
}

export function upgradeImageNodeSize(card) {
  if (!card) return false
  if (card._uniformImport === true) return false
  const kind = String(card.kind || card.type || '').toLowerCase()
  if (kind === 'directorstage' || kind === 'prompt' || kind === 'info' || kind === 'video' || kind === 'canvas-import-tool' || (kind === 'media' && card.mediaType === 'video')) return false
  if (card._manualSize === true) return false

  const target = imageNodeSize(card.r || card.ratio || '1:1')
  const currentW = Number(card.cw)
  const currentH = Number(card.ch)
  if (!(currentW > 0 && currentH > 0)) {
    card.cw = target.w
    card.ch = target.h
    return true
  }

  const currentArea = currentW * currentH
  const targetArea = target.w * target.h
  if (currentArea >= targetArea * 0.98) return false

  const scale = Math.sqrt(targetArea / currentArea)
  card.cw = Math.round(currentW * scale)
  card.ch = Math.round(currentH * scale)
  return true
}

export function compactImportToolNode(card) {
  if (!card || String(card.kind || card.type || '').toLowerCase() !== 'canvas-import-tool') return false
  // Manual size is always preserved.
  if (card._manualSize === true) return false
  const status = String(card.status || 'idle').toLowerCase()
  // Only truly idle / waiting-input nodes without any task, result, error or
  // matting activity may be shrunk to the compact single-image size. Every
  // other state keeps its current height.
  if (status === 'idle' || status === 'waiting-input' || status === '') {
    if (card.error) return false
    if (Array.isArray(card.importTaskIds) && card.importTaskIds.length) return false
    if (Array.isArray(card.currentRunTaskIds) && card.currentRunTaskIds.length) return false
    if (Array.isArray(card.completedTaskIds) && card.completedTaskIds.length) return false
    if (Array.isArray(card.failedTaskIds) && card.failedTaskIds.length) return false
    if (Array.isArray(card.cancelledTaskIds) && card.cancelledTaskIds.length) return false
    if (Array.isArray(card.resultCardIds) && card.resultCardIds.length) return false
    if (Number(card.totalNodes) > 0) return false
    // Matting-related activity: pending matting queue or a matting/bg pending card.
    if (card._mattingPending || card.mattingPending || card._bgAutoComplete || card._bgBase || card._bgRemove) return false
  } else {
    // queued / running / failed / partial / cancelled / completed / any other
    // terminal or active state must keep its current height.
    return false
  }
  const size = CANVAS_IMPORT_TOOL_SIZE
  const width = Math.round(Number(card.cw) || size.w)
  const height = Math.round(Number(card.ch) || size.h)
  const changed = width !== size.w || height !== size.h
  if (changed) {
    card.cw = size.w
    card.ch = size.h
  }
  return changed
}

export function normalizeCanvasNodeSize(card) {
  return compactPromptNode(card) || upgradeImageNodeSize(card) || compactImportToolNode(card)
}

function flowNodeId(node) {
  return String(node?.id ?? '').trim()
}

function flowNodeRect(node) {
  const w = Math.max(1, Number(node?.cw) || 220)
  const h = Math.max(1, Number(node?.ch) || 220)
  const x = Number.isFinite(Number(node?.cx)) ? Number(node.cx) : 0
  const y = Number.isFinite(Number(node?.cy)) ? Number(node.cy) : 0
  return { x, y, w, h, left: x, top: y, right: x + w, bottom: y + h }
}

function flowNodeCenter(node) {
  const rect = flowNodeRect(node)
  return {
    x: rect.left + rect.w / 2,
    y: rect.top + rect.h / 2,
  }
}

function flowNodeBaseLayer(node) {
  const kind = String(node?.kind || node?.type || '').toLowerCase()
  const hasGeneratedProvenance = !!(
    node?.provenance?.promptNodeId ||
    node?.provenance?.taskId ||
    node?.provenance?.sourceNodeIds?.length ||
    node?._taskId ||
    node?._req?.sourcePromptCardId
  )

  if (!kind) return 1
  if (kind === 'prompt' || kind === 'seedream-operation') return 1
  if (kind === 'info' || kind === 'frame') return 0
  if (kind === 'image' || kind === 'video') return hasGeneratedProvenance ? 2 : 0
  if (kind === 'media') {
    const mediaType = String(node?.mediaType || '').toLowerCase()
    return hasGeneratedProvenance || mediaType === 'video' ? 2 : 0
  }
  if (kind.includes('prompt') || kind.includes('operation')) return 1
  return hasGeneratedProvenance ? 2 : 1
}

function flowGraphFromLinks(nodes, links) {
  const idSet = new Set((nodes || []).map(flowNodeId).filter(Boolean))
  const incoming = new Map()
  const outgoing = new Map()
  for (const node of nodes || []) {
    const id = flowNodeId(node)
    if (!id) continue
    incoming.set(id, [])
    outgoing.set(id, [])
  }
  for (const link of links || []) {
    const from = String(link?.from ?? '').trim()
    const to = String(link?.to ?? '').trim()
    if (!from || !to || from === to) continue
    if (!idSet.has(from) || !idSet.has(to)) continue
    incoming.get(to)?.push(from)
    outgoing.get(from)?.push(to)
  }
  return { incoming, outgoing }
}

function flowStronglyConnectedComponents(nodeIds, outgoing) {
  const indexMap = new Map()
  const lowLink = new Map()
  const stack = []
  const onStack = new Set()
  const components = []
  let index = 0

  function visit(id) {
    indexMap.set(id, index)
    lowLink.set(id, index)
    index += 1
    stack.push(id)
    onStack.add(id)

    for (const next of outgoing.get(id) || []) {
      if (!indexMap.has(next)) {
        visit(next)
        lowLink.set(id, Math.min(lowLink.get(id), lowLink.get(next)))
      } else if (onStack.has(next)) {
        lowLink.set(id, Math.min(lowLink.get(id), indexMap.get(next)))
      }
    }

    if (lowLink.get(id) === indexMap.get(id)) {
      const component = []
      while (stack.length) {
        const last = stack.pop()
        onStack.delete(last)
        component.push(last)
        if (last === id) break
      }
      components.push(component)
    }
  }

  for (const id of nodeIds || []) {
    if (!indexMap.has(id)) visit(id)
  }

  return components
}

export function layoutCanvasNodesByFlow(nodes, links = [], opts = {}) {
  const list = (Array.isArray(nodes) ? nodes : []).filter((node) => node && flowNodeId(node))
  if (!list.length) return []

  const baseGapX = Number.isFinite(Number(opts.columnGap)) ? Number(opts.columnGap) : 136
  const baseGapY = Number.isFinite(Number(opts.rowGap)) ? Number(opts.rowGap) : 28
  const left = Number.isFinite(Number(opts.startX)) ? Number(opts.startX) : Math.min(...list.map((node) => flowNodeRect(node).left))
  const top = Number.isFinite(Number(opts.startY)) ? Number(opts.startY) : Math.min(...list.map((node) => flowNodeRect(node).top))
  const { incoming, outgoing } = flowGraphFromLinks(list, links)

  const nodeById = new Map(list.map((node) => [flowNodeId(node), node]))
  const nodeIds = list.map(flowNodeId)
  const baseLayers = new Map(nodeIds.map((id) => [id, flowNodeBaseLayer(nodeById.get(id))]))

  const components = flowStronglyConnectedComponents(nodeIds, outgoing)
  const componentByNode = new Map()
  components.forEach((component, index) => {
    component.forEach((id) => componentByNode.set(id, index))
  })

  const compMeta = components.map((component, index) => {
    const members = component.map((id) => nodeById.get(id)).filter(Boolean)
    const baseLayer = Math.max(0, ...component.map((id) => baseLayers.get(id) || 0))
    const avgY = members.length ? members.reduce((sum, node) => sum + flowNodeCenter(node).y, 0) / members.length : 0
    const avgX = members.length ? members.reduce((sum, node) => sum + flowNodeCenter(node).x, 0) / members.length : 0
    return {
      id: index,
      ids: component,
      members,
      baseLayer,
      avgY,
      avgX,
      layer: baseLayer,
      inbound: new Set(),
      outbound: new Set(),
    }
  })

  for (const link of links || []) {
    const from = String(link?.from ?? '').trim()
    const to = String(link?.to ?? '').trim()
    if (!from || !to || from === to) continue
    const fromComp = componentByNode.get(from)
    const toComp = componentByNode.get(to)
    if (fromComp == null || toComp == null || fromComp === toComp) continue
    compMeta[fromComp].outbound.add(toComp)
    compMeta[toComp].inbound.add(fromComp)
  }

  const indegree = new Map(compMeta.map((component) => [component.id, component.inbound.size]))
  const queue = compMeta
    .filter((component) => component.inbound.size === 0)
    .sort((a, b) => a.baseLayer - b.baseLayer || a.avgY - b.avgY || a.avgX - b.avgX || a.id - b.id)
  const processed = new Set()

  while (queue.length) {
    const current = queue.shift()
    if (!current || processed.has(current.id)) continue
    processed.add(current.id)

    for (const nextId of current.outbound) {
      const next = compMeta[nextId]
      if (!next) continue
      next.layer = Math.max(next.layer, current.layer + 1, next.baseLayer)
      indegree.set(next.id, Math.max(0, (indegree.get(next.id) || 0) - 1))
      if (indegree.get(next.id) === 0) {
        queue.push(next)
        queue.sort((a, b) => a.layer - b.layer || a.baseLayer - b.baseLayer || a.avgY - b.avgY || a.avgX - b.avgX || a.id - b.id)
      }
    }
  }

  for (const component of compMeta) {
    if (!processed.has(component.id)) {
      component.layer = Math.max(component.layer, component.baseLayer)
    }
  }

  const compactLayers = [...new Set(compMeta.map((component) => component.layer))].sort((a, b) => a - b)
  const layerIndex = new Map(compactLayers.map((layer, index) => [layer, index]))
  const grouped = new Map()

  for (const component of compMeta) {
    const compactLayer = layerIndex.get(component.layer) ?? 0
    if (!grouped.has(compactLayer)) grouped.set(compactLayer, [])
    grouped.get(compactLayer).push(component)
  }

  const placements = new Map()
  let cursorX = left
  const layers = [...grouped.entries()].sort((a, b) => a[0] - b[0])

  for (const [layer, componentsInLayer] of layers) {
    const members = componentsInLayer.flatMap((component) => component.members.map((node) => ({
      node,
      id: flowNodeId(node),
      width: Math.max(1, Number(node?.cw) || 220),
      height: Math.max(1, Number(node?.ch) || 220),
      center: flowNodeCenter(node),
      layer,
      componentLayer: component.layer,
      anchorY: (() => {
        const parentYs = []
        for (const parentId of incoming.get(flowNodeId(node)) || []) {
          const parentPlacement = placements.get(parentId)
          if (parentPlacement) parentYs.push(parentPlacement.y + parentPlacement.h / 2)
        }
        return parentYs.length ? parentYs.reduce((sum, value) => sum + value, 0) / parentYs.length : flowNodeCenter(node).y
      })(),
      originalY: flowNodeCenter(node).y,
      originalX: flowNodeCenter(node).x,
    })))

    members.sort((a, b) => a.anchorY - b.anchorY || a.originalY - b.originalY || a.originalX - b.originalX || a.id.localeCompare(b.id))

    const layerWidth = Math.max(1, ...members.map((item) => item.width))
    const totalHeight = members.reduce((sum, item) => sum + item.height, 0) + Math.max(0, members.length - 1) * baseGapY
    const centerY = members.length
      ? members.reduce((sum, item) => sum + item.anchorY, 0) / members.length
      : top
    let cursorY = centerY - totalHeight / 2
    if (!Number.isFinite(cursorY)) cursorY = top

    for (const item of members) {
      const x = Math.round(cursorX + Math.max(0, (layerWidth - item.width) / 2))
      const y = Math.round(cursorY)
      placements.set(item.id, {
        id: item.id,
        x,
        y,
        w: item.width,
        h: item.height,
        layer: item.layer,
        rank: item.componentLayer,
      })
      cursorY += item.height + baseGapY
    }

    cursorX += layerWidth + baseGapX
  }

  return list.map((node) => {
    const id = flowNodeId(node)
    const placement = placements.get(id)
    if (placement) return placement
    const rect = flowNodeRect(node)
    return {
      id,
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      w: rect.w,
      h: rect.h,
      layer: 0,
      rank: 0,
    }
  })
}

function batchRect(card) {
  const cx = Number(card?.cx) || 0
  const cy = Number(card?.cy) || 0
  const cw = Math.max(1, Number(card?.cw) || 1)
  const ch = Math.max(1, Number(card?.ch) || 1)
  return { left: cx - cw / 2, top: cy - ch / 2, right: cx + cw / 2, bottom: cy + ch / 2 }
}

/**
 * Finds a collision-free translation (dx, dy) for a batch of result cards so
 * they do not overlap existing canvas nodes and, when possible, stay inside
 * the current visible world viewport. The offset is applied to every card in
 * the batch so relative geometry is preserved. Never moves the camera.
 */
export function offsetCanvasImportBatch({ cards = [], existing = [], gap = 24, viewportWorld = null, maxRings = 40 } = {}) {
  const batch = (Array.isArray(cards) ? cards : []).filter(card => card && card.id != null).map(batchRect)
  if (!batch.length) return { dx: 0, dy: 0 }
  const batchIds = new Set((cards || []).map(card => String(card?.id || '')).filter(Boolean))
  const existingRects = (Array.isArray(existing) ? existing : [])
    .filter(card => card && !batchIds.has(String(card?.id)))
    .map(card => {
      const rect = batchRect(card)
      return { left: rect.left - gap, top: rect.top - gap, right: rect.right + gap, bottom: rect.bottom + gap }
    })
  const intersects = (dx, dy) => existingRects.some(rect => {
    for (const item of batch) {
      if (item.right + dx > rect.left && item.left + dx < rect.right && item.bottom + dy > rect.top && item.top + dy < rect.bottom) return true
    }
    return false
  })
  const hasViewport = viewportWorld && Number.isFinite(Number(viewportWorld.left)) && Number.isFinite(Number(viewportWorld.right))
  const inViewport = (dx, dy) => {
    if (!hasViewport) return true
    const minX = Math.min(...batch.map(item => item.left + dx))
    const maxX = Math.max(...batch.map(item => item.right + dx))
    const minY = Math.min(...batch.map(item => item.top + dy))
    const maxY = Math.max(...batch.map(item => item.bottom + dy))
    return minX >= Number(viewportWorld.left) && maxX <= Number(viewportWorld.right)
      && minY >= Number(viewportWorld.top) && maxY <= Number(viewportWorld.bottom)
  }
  const step = Math.max(24, Math.round(CANVAS_GRID_SIZE))
  let fallback = null
  for (let ring = 0; ring <= maxRings; ring += 1) {
    const candidates = []
    if (ring === 0) candidates.push([0, 0])
    for (let axis = -ring; axis <= ring; axis += 1) {
      candidates.push([axis * step, -ring * step], [axis * step, ring * step], [-ring * step, axis * step], [ring * step, axis * step])
    }
    for (const [dx, dy] of candidates) {
      if (intersects(dx, dy)) continue
      if (fallback === null) fallback = { dx, dy }
      if (inViewport(dx, dy)) return { dx, dy }
    }
  }
  return fallback || { dx: 0, dy: 0 }
}
