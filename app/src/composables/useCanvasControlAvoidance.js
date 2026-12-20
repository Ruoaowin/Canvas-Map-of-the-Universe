import { onBeforeUnmount, watch } from 'vue'
import { placeCanvasControls } from '../utils/canvasControlPlacement.js'

// The layout only runs for the explicit, enlarged preference. Read every base
// rect first, then apply a screen-space offset without touching the camera or nodes.
const targets = '.canvas-frame-ui, .canvas-tool-panel, .wc-toolbar-float.show, .canvas-multi-bar-anchor, .canvas-world .canvas-card .canvas-node-bar--embedded, .workflow-prompt-actions'

export function useCanvasControlAvoidance(getViewport, getCamera, enabled, motion, bottomInset) {
  let offsets = new Map(), frame = 0, shiftedForm = null, previousFormShift = { x: 0, y: 0 }
  const base = (el, view) => {
    const r = el.getBoundingClientRect()
    const { x = 0, y = 0 } = offsets.get(el) || {}
    const left = r.left - view.left - x, top = r.top - view.top - y
    return { left, top, right: left + r.width, bottom: top + r.height, width: r.width, height: r.height }
  }
  function reset() {
    for (const el of offsets.keys()) {
      el.style.removeProperty('--canvas-control-shift')
      el.removeAttribute('data-control-overlap')
    }
    offsets.clear()
    shiftedForm?.style.removeProperty('translate')
    shiftedForm = null
    previousFormShift = { x: 0, y: 0 }
  }
  function layout() {
    frame = 0
    const viewport = getViewport()
    if (!enabled() || !viewport) { reset(); return }
    if (motion()) return
    const view = viewport.getBoundingClientRect()
    if (!view.width || !view.height) { reset(); return }
    const shell = viewport.closest('.app-shell')
    const header = shell?.querySelector('.topbar')?.getBoundingClientRect()
    const bounds = { left: 12, top: Math.max(12, (header?.bottom || 0) - view.top + 8), right: view.width - 12, bottom: view.height - bottomInset() }
    const visible = r => r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < view.width && r.top < view.height
    const blocked = [...(shell?.querySelectorAll('.dock, .ws-dock, .ga-panel, .canvas-hud, .canvas-mini-map') || [])]
      .map(e => base(e, view)).filter(visible)
    const cardBodies = [...viewport.querySelectorAll('.canvas-card[data-card-id]')].map(e => base(e, view)).filter(visible)
    const candidates = [], form = viewport.querySelector('.ctp-form')
    const crowdEdge = 8
    if (shiftedForm && shiftedForm !== form) {
      shiftedForm.style.removeProperty('translate')
      shiftedForm = null
      previousFormShift = { x: 0, y: 0 }
    }
    for (const el of viewport.querySelectorAll(targets)) {
      const owner = el.closest('.canvas-frame, .canvas-card')
      const anchor = owner && base(owner, view)
      if ((anchor && !visible(anchor)) || getComputedStyle(el).visibility !== 'visible' || el.closest('[aria-hidden="true"]')) continue
      const rect = el.matches('.canvas-tool-panel') ? base(el.querySelector('.ctp-control-row') || el, view) : base(el, view)
      // A shifted panel passes its own delta to its control row / form.
      if (el.matches('.canvas-tool-panel')) {
        const prior = offsets.get(el)
        if (prior && el.querySelector('.ctp-control-row')) { rect.left -= prior.x; rect.right -= prior.x; rect.top -= prior.y; rect.bottom -= prior.y }
      }
      if (!(rect.width > 1 && rect.height > 1)) continue
      const world = el.matches('.canvas-frame-ui, .canvas-world .canvas-node-bar--embedded, .workflow-prompt-actions')
      const cssScale = world ? (Number(el.currentCSSZoom) || 1) * getCamera().scale : 1
      const priority = el.matches('.canvas-frame-ui') ? 0 : el.matches('.canvas-tool-panel') ? 1 : world ? 3 : 2
      candidates.push({ el, anchor, rect, cssScale, priority })
    }
    // Visible parts of scroll-bound strips are obstacles, but never relocate the
    // strips out of their own clip. This keeps a scrolled-in button usable.
    for (const { el, rect } of candidates) {
      const scroller = el.closest('.canvas-import-tool-body')
      if (!scroller) continue
      const clip = base(scroller, view)
      const r = { left: Math.max(rect.left, clip.left), top: Math.max(rect.top, clip.top), right: Math.min(rect.right, clip.right), bottom: Math.min(rect.bottom, clip.bottom) }
      if (r.right > r.left && r.bottom > r.top) blocked.push(r)
    }
    // Frame titles keep their lane when an image tool receives focus. Within the
    // same priority, let the focused (or expanded) controls reserve space first.
    const focused = viewport.ownerDocument.activeElement
    candidates.sort((a, b) => a.priority - b.priority || Number(b.el.contains(focused)) - Number(a.el.contains(focused)))
    const next = new Map()
    for (const { el, anchor, rect, cssScale, priority } of candidates) {
      const ownsPopup = !!el.querySelector('button[aria-expanded="true"], input:focus, textarea:focus, select:focus')
      const preferred = { left: rect.left, top: rect.top }
      const old = offsets.get(el)
      const ownAnchor = el.matches('.video-playback-bar') ? null : anchor
      // These bars keep their existing scroll container. Moving them outside it
      // would clip the row and strand its buttons even with a clear screen slot.
      const inScrollRegion = el.closest('.canvas-import-tool-body')
      const obstacles = priority === 0 ? [...blocked, ...cardBodies] : blocked
      const place = (near, reach) => placeCanvasControls({ preferred: near, anchor: ownAnchor, size: rect, bounds, obstacles, reach })
      const pin = old && (ownsPopup || el.matches(':focus-within:not(.canvas-tool-panel)') && priority === 0)
      const pos = inScrollRegion ? preferred : pin ? { left: rect.left + old.x, top: rect.top + old.y } : place(preferred, 420) ??
        // One deterministic fallback lane, not a global node reflow. If this
        // also fails, keep the row within the visible edge and surface it on focus.
        place({ left: bounds.right - rect.width, top: preferred.top }, 240)
      const inside = (start, low, high) => Math.max(low, Math.min(high, start))
      const fallback = { left: inside(rect.left, bounds.left, bounds.right - rect.width),
        top: inside(rect.top, bounds.top, Math.max(bounds.top, view.height - crowdEdge - rect.height)) }
      const x = (pos ?? fallback).left - rect.left, y = (pos ?? fallback).top - rect.top
      next.set(el, { x, y, cssScale, collision: !pos })
      if (!inScrollRegion) blocked.push({ left: rect.left + x, top: rect.top + y, right: rect.right + x, bottom: rect.bottom + y })
      if (priority === 1 && form) {
        // Form follows its own toolbar's real placement; it is reserved for
        // later rows. The pre-existing form helper still owns its scroll size.
        const r = base(form, view), pull = offsets.get(el)
        const priorForm = shiftedForm === form ? previousFormShift : { x: 0, y: 0 }
        const tx = x - (pull?.x || 0) - priorForm.x, ty = y - (pull?.y || 0) - priorForm.y
        const top = Math.max(bounds.top, Math.min(r.top + ty, bounds.bottom - Math.min(r.height, bounds.bottom - bounds.top)))
        const left = Math.max(bounds.left, Math.min(r.left + tx, bounds.right - r.width))
        const fy = top - (r.top + ty), fx = left - (r.left + tx)
        form.style.translate = fx || fy ? `${fx}px ${fy}px` : ''
        shiftedForm = form
        previousFormShift = { x: fx, y: fy }
        blocked.push({ left, top, right: left + r.width, bottom: Math.min(bounds.bottom, top + r.height) })
      }
    }
    for (const el of offsets.keys()) if (!next.has(el)) {
      el.style.removeProperty('--canvas-control-shift'); el.removeAttribute('data-control-overlap')
    }
    for (const [el, n] of next) {
      const shift = `${n.x / n.cssScale}px ${n.y / n.cssScale}px`
      if (el.style.getPropertyValue('--canvas-control-shift') !== shift) el.style.setProperty('--canvas-control-shift', shift)
      el.toggleAttribute('data-control-overlap', n.collision)
    }
    offsets = next
  }
  function schedule() {
    if ((enabled() || offsets.size) && !frame) frame = requestAnimationFrame(layout)
  }
  watch([getViewport, enabled], ([viewport, active], _old, onCleanup) => {
    if (!viewport || !active) { schedule(); return }
    // Child/visibility changes (e.g. drawing mode, embedded state and portal
    // triggers) can happen without a camera or toolbar resize.
    const observer = new MutationObserver(schedule)
    observer.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-expanded'] })
    viewport.addEventListener('focusout', schedule)
    viewport.addEventListener('scroll', schedule, true)
    schedule()
    onCleanup(() => { observer.disconnect(); viewport.removeEventListener('focusout', schedule); viewport.removeEventListener('scroll', schedule, true) })
  }, { flush: 'post' })
  onBeforeUnmount(() => { cancelAnimationFrame(frame); reset() })
  return schedule
}
