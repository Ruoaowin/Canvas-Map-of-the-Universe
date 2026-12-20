import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { canvasControlLane } from '../utils/canvasControlAccess.js'

const leftChrome = ['.dock', '.ws-dock', '.ga-panel:not(.ga-fullscreen)']
const chrome = ['.topbar', '.canvas-hud', '.canvas-mini-map', ...leftChrome]

// Measure once after layout and after chrome/camera changes, never change the
// viewport or document. The single edge panel doesn't chase individual bars.
export function useCanvasControlAccess(viewport, enabled, anchorSelector, moving, chromeState) {
  const lane = shallowRef(null)
  let raf = 0
  function update() {
    raf = 0
    const el = viewport()
    if (!enabled() || !el) { lane.value = null; return }
    if (moving()) return
    const v = el.getBoundingClientRect()
    if (v.width <= 0 || v.height <= 0) return
    const shell = el.closest('.app-shell')
    const rect = selector => {
      const target = shell?.querySelector(selector)
      const r = target?.getBoundingClientRect()
      return r?.width > 0 && r?.height > 0 && getComputedStyle(target).visibility === 'visible' ? r : null
    }
    const top = Math.max(v.top, rect('.topbar')?.bottom ?? v.top) + 10
    const bottom = Math.min(v.bottom, rect('.canvas-hud')?.top ?? v.bottom) - 10
    const left = Math.max(v.left, ...leftChrome.map(s => rect(s)?.right ?? v.left)) + 10
    const right = v.right - 42 // leave the right-edge workbench handles operable
    const anchor = anchorSelector() && rect(anchorSelector())
    const visibleAnchor = anchor && anchor.left < v.right && anchor.right > v.left && anchor.top < v.bottom && anchor.bottom > v.top ? anchor : null
    const next = canvasControlLane({ viewport: v, left, right, top, bottom, minimap: rect('.canvas-mini-map'), anchor: visibleAnchor })
    if (Object.keys(next).some(key => next[key] !== lane.value?.[key])) lane.value = next
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(update) }
  watch([viewport, enabled], ([el, active], _previous, cleanup) => {
    schedule()
    if (!el || !active) return
    const shell = el.closest('.app-shell')
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    const seen = new Set()
    const syncChrome = () => {
      const targets = new Set(chrome.map(s => shell?.querySelector(s)).filter(Boolean))
      for (const node of seen) if (!targets.has(node)) { observer.unobserve(node); seen.delete(node) }
      for (const node of targets) if (!seen.has(node)) { observer.observe(node); seen.add(node) }
      schedule()
    }
    syncChrome()
    window.addEventListener('resize', syncChrome)
    const stop = watch(chromeState, syncChrome, { flush: 'post' })
    cleanup(() => { observer.disconnect(); window.removeEventListener('resize', syncChrome); stop() })
  }, { flush: 'post' })
  watch([anchorSelector, moving], schedule, { flush: 'post' })
  onBeforeUnmount(() => cancelAnimationFrame(raf))
  return { lane, schedule }
}
