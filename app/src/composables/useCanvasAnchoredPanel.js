import { onMounted, onUnmounted } from 'vue'
import { imagePanelPosition } from '../utils/promptImageSettings.js'

// Node settings are in screen space even while the canvas moves at 60fps.
export function useCanvasAnchoredPanel(panel, getAnchor, getViewport) {
  let frame = 0, sizeObserver, positionObserver
  function place() {
    frame = 0
    const element = panel.value
    const anchor = getAnchor()
    const viewport = getViewport()
    if (!element || !anchor?.isConnected) return
    const rect = viewport?.getBoundingClientRect()
    const margin = 12
    const bounds = {
      left: Math.max(0, rect?.left ?? 0) + margin,
      top: Math.max(0, rect?.top ?? 0) + margin,
      right: Math.min(window.innerWidth, rect?.right ?? window.innerWidth) - margin,
      bottom: Math.min(window.innerHeight, rect?.bottom ?? window.innerHeight) - margin,
    }
    const shell = viewport?.closest('.app-shell')
    const assistant = shell?.querySelector('.ga-panel')?.getBoundingClientRect()
    if (assistant?.width && bounds.right - assistant.right >= 532) bounds.left = Math.max(bounds.left, assistant.right + margin)
    if (anchor.closest('.canvas-access')) {
      const header = shell?.querySelector('.topbar')?.getBoundingClientRect()
      bounds.top = Math.max(bounds.top, (header?.bottom ?? 0) + margin)
    }
    element.style.setProperty('--canvas-panel-max-width', `${Math.max(1, bounds.right - bounds.left)}px`)
    element.style.setProperty('--canvas-panel-max-height', `${Math.max(1, bounds.bottom - bounds.top)}px`)
    const pos = imagePanelPosition(anchor.getBoundingClientRect(), bounds, element.offsetWidth, element.offsetHeight)
    element.style.left = `${pos.left}px`
    element.style.top = `${pos.top}px`
    element.dataset.positioned = ''
  }
  function schedulePlace() {
    if (!frame) frame = requestAnimationFrame(place)
  }
  onMounted(() => {
    const anchor = getAnchor()
    sizeObserver = new ResizeObserver(schedulePlace)
    for (const el of [panel.value, anchor, getViewport(), anchor?.closest('.canvas-node-bar')]) if (el) sizeObserver.observe(el)
    positionObserver = new MutationObserver(schedulePlace)
    const floatingBar = anchor?.closest('.canvas-access') || anchor?.closest('[data-canvas-bar-anchor]')
    if (floatingBar) positionObserver.observe(floatingBar, { attributes: true, attributeFilter: ['style'] })
    window.addEventListener('resize', schedulePlace)
    window.addEventListener('scroll', schedulePlace, true)
    place()
    panel.value?.focus({ preventScroll: true })
  })
  onUnmounted(() => {
    cancelAnimationFrame(frame)
    sizeObserver?.disconnect()
    positionObserver?.disconnect()
    window.removeEventListener('resize', schedulePlace)
    window.removeEventListener('scroll', schedulePlace, true)
  })
}
