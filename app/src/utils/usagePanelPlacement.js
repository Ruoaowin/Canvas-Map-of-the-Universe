// All coordinates are CSS pixels relative to the layout viewport. Keep the
// anchored edge fixed as the user switches tabs or expands tool details.
export function usagePanelPlacement(anchor, viewport, layoutHeight) {
  const { width, height, offsetTop = 0, offsetLeft = 0 } = viewport
  const margin = 12, gap = 8
  const panelWidth = Math.min(360, Math.max(1, width - 2 * margin))
  const left = Math.max(offsetLeft + margin, Math.min(anchor.right - panelWidth, offsetLeft + width - margin - panelWidth))
  const upperEdge = offsetTop + margin, lowerEdge = offsetTop + height - margin
  const aboveEnd = Math.min(anchor.top - gap, lowerEdge)
  const belowStart = Math.max(anchor.bottom + gap, upperEdge)
  const above = aboveEnd - upperEdge
  const below = lowerEdge - belowStart
  const upward = below < 520 && above > below
  const room = upward ? above : below
  // On very short screens leave enough room for the header and scrollable body.
  const overlay = room < 160
  const maxHeight = Math.max(1, Math.min(520, overlay ? height - 2 * margin : room))
  return {
    left: `${left}px`, width: `${panelWidth}px`, maxHeight: `${maxHeight}px`,
    top: overlay ? `${upperEdge}px` : upward ? 'auto' : `${belowStart}px`,
    bottom: !overlay && upward ? `${layoutHeight - aboveEnd}px` : 'auto',
  }
}
