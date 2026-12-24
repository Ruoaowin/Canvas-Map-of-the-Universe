/**
 * Infinite-canvas card link graph (ref workflow).
 * Pure helpers — no DOM / Vue. Used by PreviewArchitecture + unit tests.
 */

export const CANVAS_LINKS_KEY = 'preview_canvas_links'
export const CANVAS_MAX_INBOUND = 20
export const CANVAS_MAX_LINKS = 200

export const CANVAS_LINK_ROLES = Object.freeze([
  { value: 'reference_image', label: '参考图' },
  { value: 'reference_video', label: '参考视频' },
  { value: 'first_frame', label: '首帧' },
  { value: 'last_frame', label: '尾帧' },
  { value: 'character', label: '角色' },
  { value: 'style', label: '风格' },
  { value: 'shot_script', label: '镜头脚本' },
  { value: 'reference_audio', label: '参考音频' },
  { value: 'product_info', label: '产品信息' },
  { value: 'workflow_dependency', label: '任务依赖' },
  { value: 'edit_source', label: '编辑源图' },
  { value: 'result_source', label: '结果来源' },
  { value: 'result_output', label: '生成输出' },
  { value: 'import-input', label: '拆解输入' },
  { value: 'import-result', label: '拆解结果' },
  { value: 'matting-input', label: '抠图输入' },
  { value: 'matting-result', label: '抠图结果' },
  { value: 'bg-base', label: '背景底图' },
  { value: 'bg-remove', label: '移除区域' },
  { value: 'bg-result', label: '补齐结果' },
])

const CANVAS_LINK_ROLE_VALUES = new Set(CANVAS_LINK_ROLES.map((item) => item.value))
const LEGACY_LINK_ROLE = Object.freeze({
  ref: 'reference_image',
  'video-ref': 'reference_video',
  info: 'product_info',
  'edit-source': 'edit_source',
  'seedream-ref': 'edit_source',
  result: 'result_source',
  'result-output': 'result_output',
  'import-input': 'import-input',
  'import-result': 'import-result',
  'matting-input': 'matting-input',
  'matting-result': 'matting-result',
  'bg-base': 'bg-base',
  'bg-remove': 'bg-remove',
  'bg-result': 'bg-result',
})

export function normalizeCanvasLinkRole(role, kind = 'ref') {
  if (kind === 'workflow') return 'workflow_dependency'
  const value = String(role || '').trim()
  if (CANVAS_LINK_ROLE_VALUES.has(value)) return value
  return LEGACY_LINK_ROLE[String(kind || 'ref')] || 'reference_image'
}

export function canvasLinkRoleLabel(role, kind = 'ref') {
  const normalized = normalizeCanvasLinkRole(role, kind)
  return CANVAS_LINK_ROLES.find((item) => item.value === normalized)?.label || '参考图'
}

export function makeLinkId(from, to) {
  return 'lnk_' + String(from) + '_' + String(to) + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)
}

export function normalizeLink(raw) {
  if (!raw || typeof raw !== 'object') return null
  const from = raw.from
  const to = raw.to
  if (from == null || to == null || String(from) === String(to)) return null
  const kind = String(raw.kind || 'ref')
  const role = normalizeCanvasLinkRole(raw.role, kind)
  return {
    id: raw.id || makeLinkId(from, to),
    from,
    to,
    ...(typeof raw.fromPort === 'string' && raw.fromPort && { fromPort: raw.fromPort }),
    ...(typeof raw.toPort === 'string' && raw.toPort && { toPort: raw.toPort }),
    kind,
    role,
    label: canvasLinkRoleLabel(role, kind),
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : 0,
  }
}

export function loadCanvasLinks(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  try {
    const raw = storage && storage.getItem ? storage.getItem(CANVAS_LINKS_KEY) : null
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.map(normalizeLink).filter(Boolean).slice(0, CANVAS_MAX_LINKS)
  } catch { return [] }
}

export function saveCanvasLinks(links, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  try {
    const list = (links || []).map(normalizeLink).filter(Boolean).slice(0, CANVAS_MAX_LINKS)
    if (storage && storage.setItem) storage.setItem(CANVAS_LINKS_KEY, JSON.stringify(list))
  } catch {}
}

export function inboundLinks(links, cardId) {
  const id = String(cardId)
  return (links || []).filter((l) => l && String(l.to) === id).slice().sort((a, b) => (a.order || 0) - (b.order || 0))
}

export function outboundLinks(links, cardId) {
  const id = String(cardId)
  return (links || []).filter((l) => l && String(l.from) === id)
}

function reindexInbound(links, toId) {
  const id = String(toId)
  const inbound = inboundLinks(links, id)
  const map = new Map(inbound.map((l, i) => [l.id, i]))
  return (links || []).map((l) => {
    if (!l || String(l.to) !== id) return l
    return { ...l, order: map.has(l.id) ? map.get(l.id) : l.order }
  })
}

export function addCanvasLink(links, from, to, opts = {}) {
  const maxInbound = Number.isFinite(Number(opts.maxInbound)) ? Number(opts.maxInbound) : CANVAS_MAX_INBOUND
  const n = normalizeLink({ from, to, kind: opts.kind || 'ref', role: opts.role, fromPort: opts.fromPort, toPort: opts.toPort })
  if (!n) return { links: links || [], link: null, error: 'invalid' }
  let list = (links || []).slice()
  const existing = list.find((l) => String(l.from) === String(n.from) && String(l.to) === String(n.to)
    && l.fromPort === n.fromPort && l.toPort === n.toPort)
  if (existing) return { links: list, link: existing, error: null }
  const inbound = inboundLinks(list, n.to)
  if (inbound.length >= maxInbound) return { links: list, link: null, error: 'max_inbound' }
  n.order = inbound.length
  list.push(n)
  list = reindexInbound(list, n.to)
  if (list.length > CANVAS_MAX_LINKS) list = list.slice(-CANVAS_MAX_LINKS)
  return { links: list, link: n, error: null }
}

export function batchAddCanvasLinks(links, sourceIds, toId, opts = {}) {
  let list = links || []
  const maxInbound = Number.isFinite(Number(opts.maxInbound)) ? Number(opts.maxInbound) : CANVAS_MAX_INBOUND
  for (const s of sourceIds || []) {
    const r = addCanvasLink(list, s, toId, { ...opts, maxInbound })
    if (r.error === 'max_inbound') return { links: list, error: 'max_inbound' }
    list = r.links
  }
  return { links: list, error: null }
}

export function removeLinksForCard(links, cardId) {
  const id = String(cardId)
  return (links || []).filter((l) => l && String(l.from) !== id && String(l.to) !== id)
}

export function removeLinkById(links, linkId) {
  const id = String(linkId)
  const removed = (links || []).filter((l) => l && String(l.id) === id)
  let list = (links || []).filter((l) => l && String(l.id) !== id)
  for (const l of removed) list = reindexInbound(list, l.to)
  return list
}

export function updateCanvasLinkRole(links, linkId, role) {
  const id = String(linkId)
  const normalized = normalizeCanvasLinkRole(role)
  return (links || []).map((link) => String(link?.id) === id
    ? { ...link, role: normalized, label: canvasLinkRoleLabel(normalized, link.kind) }
    : link)
}

export function pruneOrphanLinks(links, aliveIds) {
  const set = new Set((aliveIds || []).map(String))
  return (links || []).filter((l) => l && set.has(String(l.from)) && set.has(String(l.to)))
}

export function pruneDuplicateLinks(links) {
  const best = new Map()
  for (const l of links || []) {
    if (!l) continue
    const k = JSON.stringify([String(l.from), String(l.to), l.fromPort, l.toPort])
    const prev = best.get(k)
    if (!prev || (Number(l.order) || 0) < (Number(prev.order) || 0)) best.set(k, l)
  }
  return [...best.values()]
}

export function replaceWorkbenchFromLinks(links, cardId, max = CANVAS_MAX_INBOUND) {
  return inboundLinks(links, cardId).map((l) => l.from).slice(0, max)
}

export function mergeWorkbenchFromLinks(currentIds, links, cardId, max = CANVAS_MAX_INBOUND) {
  const fromLinks = replaceWorkbenchFromLinks(links, cardId, max)
  const out = []
  const seen = new Set()
  for (const id of [...fromLinks, ...(currentIds || [])]) {
    const k = String(id)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(id)
    if (out.length >= max) break
  }
  return out
}

export function setInboundFromSources(links, toId, sourceIds, opts = {}) {
  const id = String(toId)
  const maxInbound = Number.isFinite(Number(opts.maxInbound)) ? Number(opts.maxInbound) : CANVAS_MAX_INBOUND
  let list = (links || []).filter((l) => !(l && String(l.to) === id))
  const seen = new Set()
  const sources = []
  for (const s of sourceIds || []) {
    const k = String(s)
    if (!k || k === id || seen.has(k)) continue
    seen.add(k)
    sources.push(k)
    if (sources.length >= maxInbound) break
  }
  for (let i = 0; i < sources.length; i++) {
    list.push(normalizeLink({ id: makeLinkId(sources[i], id), from: sources[i], to: id, kind: opts.kind || 'ref', role: opts.role, order: i }))
  }
  return list
}

export function linkResultsToSources(links, resultIds, sourceIds, opts = {}) {
  let list = links || []
  for (const rid of resultIds || []) {
    const r = batchAddCanvasLinks(list, sourceIds, rid, opts)
    list = r.links
  }
  return list
}

export function buildCanvasLinkAdjacency(links = []) {
  const adjacency = new Map()
  for (const link of links || []) {
    if (!link?.id) continue
    for (const endpoint of [link.from, link.to]) {
      const id = String(endpoint ?? '')
      if (!id) continue
      if (!adjacency.has(id)) adjacency.set(id, [])
      adjacency.get(id).push(link)
    }
  }
  return adjacency
}

export function incidentCanvasLinks(adjacency, nodeIds = []) {
  const found = new Map()
  for (const nodeId of nodeIds || []) {
    for (const link of adjacency?.get?.(String(nodeId)) || []) found.set(String(link.id), link)
  }
  return [...found.values()]
}

export function resolveResultLinkSources(promptCardId, referenceSourceIds = []) {
  if (promptCardId != null && String(promptCardId) !== '') return [promptCardId]
  const seen = new Set()
  return (referenceSourceIds || []).filter((id) => {
    const key = String(id)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Remove source -> result when the same source already flows through source -> prompt -> result. */
export function pruneTransitiveResultSourceLinks(links, promptIds = [], resultIds = []) {
  const list = (links || []).filter(Boolean)
  const promptSet = new Set((promptIds || []).map(String))
  const resultSet = new Set((resultIds || []).map(String))
  if (!promptSet.size || !resultSet.size) return list

  const promptsByResult = new Map()
  const edgeSet = new Set()
  for (const link of list) {
    const from = String(link.from)
    const to = String(link.to)
    edgeSet.add(from + '=>' + to)
    if (!promptSet.has(from) || !resultSet.has(to)) continue
    if (!promptsByResult.has(to)) promptsByResult.set(to, [])
    promptsByResult.get(to).push(from)
  }

  return list.filter((link) => {
    const from = String(link.from)
    const to = String(link.to)
    if (!resultSet.has(to) || promptSet.has(from)) return true
    const prompts = promptsByResult.get(to) || []
    return !prompts.some((promptId) => edgeSet.has(from + '=>' + promptId))
  })
}

export function collectDownstream(links, fromId, opts = {}) {
  const maxDepth = Number.isFinite(Number(opts.maxDepth)) ? Number(opts.maxDepth) : 1
  const maxNodes = Number.isFinite(Number(opts.maxNodes)) ? Number(opts.maxNodes) : 100
  const seen = new Set()
  const out = []
  let frontier = [String(fromId)]
  for (let depth = 0; depth < maxDepth; depth++) {
    const next = []
    for (const id of frontier) {
      for (const edge of outboundLinks(links, id)) {
        const tid = edge.to
        const k = String(tid)
        if (seen.has(k)) continue
        seen.add(k)
        out.push(tid)
        next.push(k)
        if (out.length >= maxNodes) return out
      }
    }
    frontier = next
    if (!frontier.length) break
  }
  return out
}

export function cardWorldRect(card) {
  const x = Number(card && card.cx) || 0
  const y = Number(card && card.cy) || 0
  const w = Number(card && card.cw) || 100
  const h = Number(card && card.ch) || 100
  return { x, y, w, h, left: x, top: y, right: x + w, bottom: y + h }
}

export function linkPathD(fromRect, toRect) {
  const a = fromRect || {}
  const b = toRect || {}
  const x1 = Number(a.right != null ? a.right : ((a.x || 0) + (a.w || 0)))
  const y1 = Number(a.top != null ? a.top : a.y || 0) + (Number(a.h) || 0) / 2
  const x2 = Number(b.left != null ? b.left : b.x || 0)
  const y2 = Number(b.top != null ? b.top : b.y || 0) + (Number(b.h) || 0) / 2
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45)
  return 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2
}

export function linkMidpoint(fromRect, toRect) {
  const a = fromRect || {}
  const b = toRect || {}
  const x1 = Number(a.right != null ? a.right : ((a.x || 0) + (a.w || 0)))
  const y1 = Number(a.top != null ? a.top : a.y || 0) + (Number(a.h) || 0) / 2
  const x2 = Number(b.left != null ? b.left : b.x || 0)
  const y2 = Number(b.top != null ? b.top : b.y || 0) + (Number(b.h) || 0) / 2
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
}

export function draftLinkPathD(fromRect, toX, toY) {
  const a = fromRect || {}
  const x1 = Number(a.right != null ? a.right : ((a.x || 0) + (a.w || 0)))
  const y1 = Number(a.top != null ? a.top : a.y || 0) + (Number(a.h) || 0) / 2
  const x2 = Number(toX) || 0
  const y2 = Number(toY) || 0
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45)
  return 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2
}

/** mode:
 *  - grid/fan: cards to the RIGHT of source in multi-row grid (agent assign default, like node-graph)
 *  - row: horizontal strip BELOW source, each row centered on source midX
 */
export function layoutPromptFanOut(sourceRects, index, size = { w: 320, h: 348 }, gap = 28, opts = {}) {
  const rects = (sourceRects || []).filter(Boolean)
  let maxRight = 80, minTop = 80, maxBottom = 80, midX = 200, midY = 200, sumCx = 0, sumCy = 0, nR = 0
  for (const r of rects) {
    const left = Number(r.left != null ? r.left : r.x || 0)
    const right = Number(r.right != null ? r.right : (left + (r.w || 0)))
    const top = Number(r.top != null ? r.top : r.y || 0)
    const h0 = Number(r.h != null ? r.h : ((r.bottom != null && r.top != null) ? (r.bottom - r.top) : 0)) || 0
    const bottom = Number(r.bottom != null ? r.bottom : (top + h0))
    if (Number.isFinite(right)) maxRight = Math.max(maxRight, right)
    if (Number.isFinite(top)) minTop = Math.min(minTop, top)
    if (Number.isFinite(bottom)) maxBottom = Math.max(maxBottom, bottom)
    if (Number.isFinite(left) && Number.isFinite(right)) {
      sumCx += (left + right) / 2
      sumCy += (top + bottom) / 2
      nR++
    }
  }
  if (nR) { midX = sumCx / nR; midY = sumCy / nR }
  const cardW = size.w || 320
  const cardH = size.h || 348
  const cellW = Math.max(300, Number(opts.cellW) || cardW, cardW)
  const cellH = Math.max(340, Number(opts.cellH) || cardH, cardH)
  const g = Number.isFinite(Number(gap)) ? Number(gap) : 28
  const startIndex = Math.max(0, Number(opts.startIndex) || 0)
  const i = Math.max(0, index) + startIndex
  const mode = String(opts.mode || 'grid')

  // RIGHT-side multi-row grid (default UX for agent assign)
  if (mode === 'grid' || mode === 'fan') {
    const total = Math.max(1, Number(opts.total) || (i + 1))
    let cols = Number(opts.cols)
    if (!(cols > 0)) {
      // prefer ~2 rows when many cards — matches fan-out screenshots
      if (total <= 5) cols = total
      else if (total <= 14) cols = Math.ceil(total / 2)
      else cols = Math.min(8, Math.ceil(Math.sqrt(total)))
    }
    cols = Math.max(1, Math.min(8, cols))
    const col = i % cols
    const row = Math.floor(i / cols)
    const rowCount = Math.max(1, Math.ceil(total / cols))
    // leave room for curved links from source → first column
    const linkLane = Math.max(56, Number(opts.linkLane) || 64)
    const gapX = g + 4
    const gapY = g + 8
    const startX = maxRight + linkLane
    const gridH = rowCount * cellH + Math.max(0, rowCount - 1) * gapY
    // vertically center the whole grid on source midY
    let startY = midY - gridH / 2
    if (Number.isFinite(Number(opts.alignTop)) && opts.alignTop) startY = minTop
    const x = startX + col * (cellW + gapX) + Math.max(0, (cellW - cardW) / 2)
    const y = startY + row * (cellH + gapY)
    return { x, y, w: cardW, h: cardH, cellW, cellH, col, row, cols, midX, midY, mode: 'grid' }
  }

  // horizontal strip under source
  const total = Math.max(1, Number(opts.total) || (i + 1))
  let maxPerRow = Number(opts.maxPerRow)
  if (!(maxPerRow > 0)) maxPerRow = total <= 10 ? total : Math.ceil(total / 2)
  maxPerRow = Math.max(1, Math.min(12, maxPerRow))
  const row = Math.floor(i / maxPerRow)
  const col = i % maxPerRow
  const rowCount = Math.ceil(total / maxPerRow)
  const cardsInThisRow = row < rowCount - 1 ? maxPerRow : (total - maxPerRow * (rowCount - 1))
  const rowWidth = cardsInThisRow * cellW + Math.max(0, cardsInThisRow - 1) * g
  const rowLeft = midX - rowWidth / 2
  const x = rowLeft + col * (cellW + g) + Math.max(0, (cellW - cardW) / 2)
  const yBase = maxBottom + g + 12
  const y = yBase + row * (cellH + g)
  return { x, y, w: cardW, h: cardH, cellW, cellH, col, row, midX, mode: 'row' }
}

/**
 * Agent 分配专用：参考图右侧、固定单元格、严格行列（绝不会对角线扇出）
 * @returns {{x,y,w,h,col,row,cols,rows}[]}
 */
export function layoutAssignPromptGrid(sourceRect, total, cellW = 360, cellH = 400, gap = 32, opts = {}) {
  // Align with CANVAS_MAX_PROMPTS=100; hard grid never diagonals
  const n = Math.max(0, Math.min(100, Math.floor(Number(total) || 0)))
  if (!n) return []
  const w = Math.max(280, Number(cellW) || 360)
  const h = Math.max(320, Number(cellH) || 400)
  const g = Number.isFinite(Number(gap)) ? Number(gap) : 32
  const linkLane = Math.max(64, Number(opts.linkLane) || 80)
  // Target: ~2 horizontal rows (figure-2 style)
  let cols = Number(opts.cols)
  if (!(cols > 0)) {
    if (n <= 4) cols = n
    else if (n <= 12) cols = Math.ceil(n / 2)
    else cols = Math.min(7, Math.ceil(n / 2))
  }
  cols = Math.max(1, Math.min(10, Math.floor(cols)))
  const rows = Math.ceil(n / cols)
  const src = sourceRect || {}
  const srcRight = Number(src.right != null ? src.right : ((src.x || src.left || 0) + (src.w || 0))) || 200
  const srcTop = Number(src.top != null ? src.top : (src.y || 0)) || 80
  const srcBottom = Number(src.bottom != null ? src.bottom : (srcTop + (src.h || 200))) || (srcTop + 200)
  const srcMidY = (srcTop + srcBottom) / 2
  const startX = Number.isFinite(Number(opts.startX)) ? Number(opts.startX) : (srcRight + linkLane)
  const gridH = rows * h + Math.max(0, rows - 1) * g
  // Default: top-align to source so rows go right then down; optional vCenter
  let startY
  if (Number.isFinite(Number(opts.startY))) {
    startY = Number(opts.startY)
  } else if (opts.vCenter) {
    startY = srcMidY - gridH / 2
    if (!Number.isFinite(startY)) startY = srcTop
    startY = Math.max(-40, startY)
  } else {
    startY = srcTop
    if (!Number.isFinite(startY)) startY = 80
  }
  const out = []
  for (let i = 0; i < n; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    out.push({
      x: startX + col * (w + g),
      y: startY + row * (h + g),
      w, h, col, row, cols, rows,
    })
  }
  return out
}

export function layoutPromptGridBatch(sourceRects, sizes = [], gap = 24, opts = {}) {
  const list = (sizes || []).map((s) => ({ w: Math.max(280, Number(s && s.w) || 360), h: Math.max(320, Number(s && s.h) || 380) }))
  if (!list.length) return []
  const cellW = Math.max(...list.map((s) => s.w), Number(opts.cellW) || 0, 360)
  const cellH = Math.max(...list.map((s) => s.h), Number(opts.cellH) || 0, 400)
  const n = list.length
  const cols = Number(opts.cols) || (n <= 5 ? n : Math.ceil(n / 2))
  const maxPerRow = cols
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(layoutPromptFanOut(sourceRects, i, list[i], gap, { cellW, cellH, total: n, cols, maxPerRow: cols, mode: opts.mode || 'grid' }))
  }
  return out
}

/**
 * Strict horizontal multi-row grid positions. Never diagonal.
 * @returns {{x,y,w,h,col,row,cols,rows,startX,startY}[]}
 */
export function layoutStrictGrid(total, cellW, cellH, gap = 32, opts = {}) {
  const n = Math.max(0, Math.floor(Number(total) || 0))
  if (!n) return []
  const w = Math.max(120, Number(cellW) || 280)
  const h = Math.max(120, Number(cellH) || 280)
  const g = Number.isFinite(Number(gap)) ? Number(gap) : 32
  let cols = Number(opts.cols)
  if (!(cols > 0)) {
    if (n <= 4) cols = n
    else if (n <= 12) cols = Math.ceil(n / 2)
    else cols = Math.min(6, Math.ceil(n / 2))
  }
  cols = Math.max(1, Math.min(12, Math.floor(cols)))
  const rows = Math.ceil(n / cols)
  const startX = Number.isFinite(Number(opts.startX)) ? Number(opts.startX) : 80
  let startY = Number.isFinite(Number(opts.startY)) ? Number(opts.startY) : 80
  if (!Number.isFinite(startY)) startY = 80
  const out = []
  for (let i = 0; i < n; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    out.push({
      x: startX + col * (w + g),
      y: startY + row * (h + g),
      w,
      h,
      col,
      row,
      cols,
      rows,
      startX,
      startY,
    })
  }
  return out
}

/**
 * Gen results: place to the right of source/prompt rects in strict rows.
 * On overlap with occupied rects, shift the whole board down by full cell height only.
 */
export function layoutGenResultGrid(sourceRects, total, cellW = 280, cellH = 280, gap = 32, opts = {}) {
  const n = Math.max(0, Math.floor(Number(total) || 0))
  if (!n) return []
  const w = Math.max(120, Number(cellW) || 280)
  const h = Math.max(120, Number(cellH) || 280)
  const g = Number.isFinite(Number(gap)) ? Number(gap) : 32
  const linkLane = Math.max(48, Number(opts.linkLane) || 72)
  let cols = Number(opts.cols)
  if (!(cols > 0)) cols = n <= 3 ? n : Math.min(4, n)
  cols = Math.max(1, Math.min(8, Math.floor(cols)))

  const rects = (Array.isArray(sourceRects) ? sourceRects : [sourceRects]).filter(Boolean)
  let maxRight = 200
  let minTop = 80
  if (Number.isFinite(Number(opts.startX))) maxRight = Number(opts.startX) - linkLane
  if (Number.isFinite(Number(opts.startY))) minTop = Number(opts.startY)
  if (rects.length) {
    maxRight = -Infinity
    minTop = Infinity
    for (const r of rects) {
      const left = Number(r.x != null ? r.x : r.left) || 0
      const top = Number(r.y != null ? r.y : r.top) || 0
      const rw = Number(r.w != null ? r.w : r.width) || 200
      const right = Number(r.right != null ? r.right : left + rw)
      maxRight = Math.max(maxRight, right)
      minTop = Math.min(minTop, top)
    }
    if (!Number.isFinite(maxRight)) maxRight = 200
    if (!Number.isFinite(minTop)) minTop = 80
  }

  let startX = maxRight + linkLane
  let startY = minTop
  if (Number.isFinite(Number(opts.startX))) startX = Number(opts.startX)
  if (Number.isFinite(Number(opts.startY))) startY = Number(opts.startY)

  const occupied = Array.isArray(opts.occupied) ? opts.occupied : []
  function hits(sx, sy) {
    for (let i = 0; i < n; i++) {
      const col = i % cols
      const row = Math.floor(i / cols)
      const x = sx + col * (w + g)
      const y = sy + row * (h + g)
      for (const o of occupied) {
        const ox = Number(o.x != null ? o.x : o.cx) || 0
        const oy = Number(o.y != null ? o.y : o.cy) || 0
        const ow = Number(o.w != null ? o.w : o.cw) || 200
        const oh = Number(o.h != null ? o.h : o.ch) || 200
        if (!(x + w + g <= ox || ox + ow + g <= x || y + h + g <= oy || oy + oh + g <= y)) return true
      }
    }
    return false
  }

  for (let guard = 0; guard < 40; guard++) {
    if (!hits(startX, startY)) break
    startY += h + g
  }

  return layoutStrictGrid(n, w, h, g, { cols, startX, startY })
}
