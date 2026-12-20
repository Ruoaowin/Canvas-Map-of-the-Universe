// Choose a nearby free screen-space slot. Candidate lanes come only from the
// anchor, viewport and overlapping neighbours; there is no node reflow.
export function placeCanvasControls({ preferred, anchor, size, bounds, obstacles = [], gap = 8, reach = 420 }) {
  const w = size.width, h = size.height
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
  if (!(w > 0 && h > 0) || w > bounds.right - bounds.left + .1 || h > bounds.bottom - bounds.top + .1) return null
  const at = (left, top) => ({ left: clamp(left, bounds.left, bounds.right - w), top: clamp(top, bounds.top, bounds.bottom - h) })
  const base = at(preferred.left, preferred.top)
  const intersects = (p, q) => p.left + w + gap > q.left && p.left - gap < q.right && p.top + h + gap > q.top && p.top - gap < q.bottom
  const anchors = [anchor, ...obstacles].filter(Boolean)
  const clear = (p) => !anchors.some(q => intersects(p, q))
  if (!obstacles.some(q => intersects(base, q))) return base
  const dx = new Set([base.left]), dy = new Set([base.top])
  for (const q of anchors) {
    if (q.right < base.left - reach || q.left > base.left + w + reach || q.bottom < base.top - reach || q.top > base.top + h + reach) continue
    dx.add(q.left - w - gap); dx.add(q.right + gap)
    dy.add(q.top - h - gap); dy.add(q.bottom + gap)
  }
  // Keep the search bounded even on a densely populated canvas. Nearest first,
  // deterministic order for ties; prefer keeping the bar on its original axis.
  const nearest = (values, n) => [...values].sort((a, b) => Math.abs(a - n) - Math.abs(b - n)).slice(0, 14)
  let best = null, cost = Infinity
  for (const x of nearest(dx, base.left)) for (const y of nearest(dy, base.top)) {
    const p = at(x, y), distance = Math.hypot(p.left - base.left, p.top - base.top)
    if (distance > reach || !clear(p)) continue
    const score = distance + (p.left !== base.left && p.top !== base.top ? 10 : 0)
    if (score < cost) { best = p; cost = score }
  }
  return best
}
