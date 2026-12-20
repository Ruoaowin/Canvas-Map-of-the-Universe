import { onBeforeUnmount, shallowRef } from 'vue'
import { dragRectangle, marqueeScrollSpeed, marqueeSpan } from '../utils/gallerySelection.js'

const clamp = (value, max) => Math.max(0, Math.min(value, max))
const interactive = 'button,a,input,select,textarea,label,dialog,[contenteditable],[role="button"],[role="menu"]'

export function useGalleryMarquee({ viewport, layout, total, canStart, canClear, onCommit, onBlank }) {
  const preview = shallowRef(null), box = shallowRef(null)
  let drag, frame

  function begin(event) {
    const el = viewport.value
    if (!el || drag || !canClear() || !event.isPrimary || event.pointerType !== 'mouse' || event.button !== 0 ||
        event.target.closest(interactive)) return
    const bounds = el.getBoundingClientRect()
    if (el.contains(event.target) && event.clientX >= bounds.left + el.clientWidth) return // native scrollbar
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top
    const grid = layout.value
    drag = {
      el, id: event.pointerId, x: event.clientX, y: event.clientY, downX: event.clientX, downY: event.clientY,
      start: { x: clamp(x, el.clientWidth), y: clamp(y, el.clientHeight) + el.scrollTop },
      append: event.ctrlKey || event.metaKey, moved: false, allowed: canStart(),
      columns: grid.columns, cell: grid.cell, pitch: grid.pitch,
    }
    event.preventDefault()
    el.focus({ preventScroll: true })
    el.setPointerCapture(event.pointerId)
  }

  function sync(time, autoScroll) {
    if (!drag?.moved) return
    const { el, x, y } = drag
    const grid = layout.value
    if (grid.columns !== drag.columns || grid.cell !== drag.cell || grid.pitch !== drag.pitch) return cancel()
    const bounds = el.getBoundingClientRect()
    const width = el.clientWidth, height = el.clientHeight
    const offset = y - bounds.top
    const speed = marqueeScrollSpeed(offset, height)
    if (autoScroll && speed) el.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) * Math.min(32, time - (drag.lastTime ?? time - 16)))
    drag.lastTime = time
    const top = el.scrollTop
    const rect = dragRectangle(drag.start, { x: clamp(x - bounds.left, width), y: top + clamp(offset, height) })
    const span = marqueeSpan(rect, grid, total.value)
    const boundsKey = span && `${span.firstCol}:${span.lastCol}:${span.firstRow}:${span.lastRow}`
    if (!preview.value || drag.boundsKey !== boundsKey) {
      preview.value = { span, columns: grid.columns, append: drag.append }
      drag.boundsKey = boundsKey
    }
    const boxTop = Math.max(top, rect.top), boxBottom = Math.min(top + height, rect.bottom)
    const boundsStyle = { left: `${rect.left}px`, top: `${boxTop}px`, width: `${rect.right - rect.left}px`, height: `${Math.max(0, boxBottom - boxTop)}px` }
    if (Object.keys(boundsStyle).some(key => boundsStyle[key] !== box.value?.[key])) box.value = boundsStyle
  }

  function tick(time) {
    frame = 0
    sync(time, true)
    if (drag) frame = requestAnimationFrame(tick)
  }

  function move(event) {
    if (drag?.id !== event.pointerId) return
    if (!(event.buttons & 1)) return cancel()
    drag.x = event.clientX
    drag.y = event.clientY
    if (Math.hypot(drag.x - drag.downX, drag.y - drag.downY) < 4 || drag.moved) return
    drag.moved = true
    if (drag.allowed) frame = requestAnimationFrame(tick)
  }

  function release() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    const current = drag
    drag = null
    if (current?.el.hasPointerCapture(current.id)) current.el.releasePointerCapture(current.id)
    box.value = null
  }

  function end(event) {
    if (drag?.id !== event.pointerId || event.button !== 0) return
    drag.x = event.clientX
    drag.y = event.clientY
    if (Math.hypot(drag.x - drag.downX, drag.y - drag.downY) >= 4) drag.moved = true
    if (drag.allowed) sync(performance.now(), false)
    if (!drag) return
    const { moved, allowed } = drag
    release()
    if (moved && allowed && preview.value) onCommit(preview.value)
    else if (!moved) onBlank()
  }

  function cancel() {
    release()
    preview.value = null
  }
  function lost(event) { if (drag?.id === event.pointerId) cancel() }
  onBeforeUnmount(cancel)
  return { preview, box, begin, move, end, lost, cancel, isActive: () => Boolean(drag) }
}
