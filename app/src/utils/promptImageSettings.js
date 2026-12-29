import { imageSizeForRatio } from '../../shared/image-size-presets.js'

export const IMAGE_PANEL_RATIOS = Object.freeze(['1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', 'auto'])
const resolutionEdges = { '1K': 1024, '2K': 2048, '4K': 4096 }

export function imagePanelPixels(ratio, resolution, { fixed = false, align = true, reference = null } = {}) {
  if (fixed) {
    const mapped = imageSizeForRatio(ratio, resolution, reference)
    if (!mapped || mapped === 'auto') return null
    const [width, height] = mapped.split('x').map(Number)
    return { width, height }
  }
  const [w, h] = /^\d{1,2}:\d{1,2}$/.test(ratio) ? ratio.split(':').map(Number) : []
  if (!w || !h) return null
  const edge = resolutionEdges[resolution]
  if (!edge) return null
  const step = align ? 16 : 1
  const round = value => Math.max(step, Math.round(value / step) * step)
  return { width: round(edge * w / Math.max(w, h)), height: round(edge * h / Math.max(w, h)) }
}

export function findImagePanelPreset(width, height, settings) {
  const step = settings.align ? 16 : 1
  const dim = raw => /^\d{1,5}$/.test(String(raw).trim()) ? Math.round(Number(raw) / step) * step : 0
  const w = dim(width), h = dim(height)
  if (!w || !h) return null
  // Keep the current choice ahead of another equivalent preset.
  const choices = [{ ratio: settings.ratio, resolution: settings.resolution }, ...settings.ratios.flatMap(ratio => settings.resolutions.map(resolution => ({ ratio, resolution })))]
  for (const choice of choices) {
    if (!settings.ratios.includes(choice.ratio) || !settings.resolutions.includes(choice.resolution)) continue
    const pixels = imagePanelPixels(choice.ratio, choice.resolution, settings)
    if (pixels?.width === w && pixels.height === h) return choice
  }
  return null
}

export function ratioTileRect(ratio) {
  const [w, h] = ratio.split(':').map(Number)
  const width = Math.round(24 * w / Math.max(w, h))
  const height = Math.round(24 * h / Math.max(w, h))
  return { x: (24 - width) / 2 + 1, y: (24 - height) / 2 + 1, width: width - 2, height: height - 2 }
}

export function imagePanelPosition(anchor, bounds, width, height, gap = 8) {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  let left = clamp(anchor.left, bounds.left, bounds.right - width)
  let top
  if (anchor.top - height - gap >= bounds.top) top = anchor.top - height - gap
  else if (anchor.bottom + gap + height <= bounds.bottom) top = anchor.bottom + gap
  else {
    if (anchor.right + gap + width <= bounds.right) left = anchor.right + gap
    else if (anchor.left - gap - width >= bounds.left) left = anchor.left - gap - width
    top = clamp(anchor.top - height / 2, bounds.top, bounds.bottom - height)
  }
  return { left, top }
}
