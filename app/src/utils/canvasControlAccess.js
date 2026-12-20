// Choose one bounded lane for the inspector. A lateral lane leaves the
// selected node visible; top/bottom are useful for wide nodes. If no minimum
// usable lane fits, show only the disclosure until the user requests the panel.
export function canvasControlLane({ viewport, top, left, right, bottom, minimap, anchor }) {
  const gap = 10
  const width = Math.min(540, Math.max(0, right - left))
  const height = Math.max(0, bottom - top)
  const east = { left: right - width, top, right, bottom }
  const west = { left, top, right: left + width, bottom }
  const candidates = anchor ? [
    { ...east, left: Math.max(east.left, anchor.right + gap) },
    { ...west, right: Math.min(west.right, anchor.left - gap) },
    { ...east, bottom: Math.min(bottom, anchor.top - gap) },
    { ...east, top: Math.max(top, anchor.bottom + gap) },
  ] : [east, west]
  const fits = (r, a, padding = 0) => !a || r.left >= a.right + padding || r.right <= a.left - padding || r.top >= a.bottom + padding || r.bottom <= a.top - padding
  const place = candidates.flatMap(r => fits(r, minimap, gap) ? [r] : [
    { ...r, bottom: Math.min(r.bottom, minimap.top - gap) },
    { ...r, right: Math.min(r.right, minimap.left - gap) },
  ])
  // Keep horizontal scrolling available before giving up the side lane.
  const viable = place.filter(r => r.right - r.left >= Math.min(320, width) && r.bottom - r.top >= Math.min(330, height) && fits(r, anchor, gap))
  const rank = r => Math.min(500, r.bottom - r.top) + (r.right - r.left) / 2 + (r.right === right ? 80 : 0)
  const fallback = fits(east, minimap, gap) ? east : { ...east, bottom: Math.min(bottom, minimap.top - gap) }
  const chosen = viable.sort((a, b) => rank(b) - rank(a))[0] || fallback
  return {
    x: chosen.left - viewport.left,
    y: chosen.top - viewport.top,
    width: Math.max(0, chosen.right - chosen.left),
    height: Math.max(0, chosen.bottom - chosen.top),
    needsDisclosure: viable.length === 0 || width < 260,
  }
}
