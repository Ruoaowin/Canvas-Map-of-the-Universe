// Vue adaptation of DEEIX-Chat/components/ui/message-scroller.tsx (d472483).
// Copyright 2026 DEEIX. Apache-2.0; see docs/lalang-rebuild/DEEIX-STREAMING.md.
import { nextTick, onUnmounted, ref, watch } from 'vue'

export function useLalangChatScroll(viewportRef, contentRef) {
  const atBottom = ref(true)
  const fadeTop = ref(false), fadeBottom = ref(false)
  function updateEdges() {
    const el = viewportRef.value
    const range = el ? el.scrollHeight - el.clientHeight : 0
    fadeTop.value = range > 1 && el.scrollTop > 1
    fadeBottom.value = range > 1 && range - el.scrollTop > 1
  }
  let cleanup = () => {}
  let disposed = false

  function pin() {
    const viewport = viewportRef.value
    if (!viewport || disposed) return
    if (atBottom.value) viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
    updateEdges()
  }
  function follow() { void nextTick(pin) }
  function toBottom() { atBottom.value = true; follow() }
  function jumpToLatest() {
    const el = viewportRef.value
    if (!el) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return toBottom()
    el.focus({ preventScroll:true })
    el.scrollTo({top:el.scrollHeight,behavior:'smooth'})
  }

  watch([viewportRef, contentRef], ([viewport, content]) => {
    cleanup()
    if (!viewport || !content) { fadeTop.value=false; fadeBottom.value=false; atBottom.value=true; return }
    const gap = () => viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    const onScroll = () => { atBottom.value = gap() <= Math.min(48,Math.max(1,(viewport.scrollHeight-viewport.clientHeight)/3)); updateEdges() }
    // Update before paint; ResizeObserver also catches image/font size changes.
    const mutations = new MutationObserver(pin)
    const resize = new ResizeObserver(pin)
    mutations.observe(content, { childList: true, characterData: true, subtree: true })
    resize.observe(content)
    resize.observe(viewport)
    viewport.addEventListener('scroll', onScroll, { passive: true })
    cleanup = () => {
      mutations.disconnect()
      resize.disconnect()
      viewport.removeEventListener('scroll', onScroll)
    }
    toBottom()
  }, { flush: 'post' })

  onUnmounted(() => { disposed = true; cleanup() })
  return { atBottom, follow, toBottom, fadeTop, fadeBottom, jumpToLatest }
}
