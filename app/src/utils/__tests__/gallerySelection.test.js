import { describe, expect, it } from 'vitest'
import { dragRectangle, galleryContextItems, isGallerySelectAll, marqueeContains, marqueeScrollSpeed, marqueeSpan, mergeGallerySelection, tileSelectionAction, toggleGalleryItem } from '../gallerySelection.js'

const rows = Array.from({ length: 11 }, (_, i) => ({ id: String(i) }))
const selection = (...indices) => new Map(indices.map(i => [rows[i].id, rows[i]]))
const grid = { columns: 3, cell: 100, pitch: 80 }
const hits = span => rows.map((_, i) => i).filter(i => marqueeContains(span, i, grid.columns))

describe('filtered asset selection', () => {
  it('previews ordinarily, toggles in select mode or with Ctrl/Cmd, and can deselect the last item', () => {
    expect(tileSelectionAction({}, false, null, 2)).toEqual({ type: 'preview', anchor: 2 })
    expect(tileSelectionAction({}, true, null, 2)).toEqual({ type: 'toggle', anchor: 2 })
    expect(tileSelectionAction({ ctrlKey: true }, false, null, 2).type).toBe('toggle')
    expect(tileSelectionAction({ metaKey: true }, false, null, 2).type).toBe('toggle')
    const selected = selection(1)
    toggleGalleryItem(selected, rows[2])
    expect([...selected.keys()]).toEqual(['1', '2'])
    toggleGalleryItem(selected, rows[1])
    toggleGalleryItem(selected, rows[2])
    expect(selected.size).toBe(0)
  })
  it('selects inclusive Shift ranges in either direction and keeps the original anchor', () => {
    expect(tileSelectionAction({ shiftKey: true }, true, 8, 2)).toEqual({ type: 'range', start: 2, end: 8, anchor: 8, append: false })
    expect(tileSelectionAction({ shiftKey: true, ctrlKey: true }, true, 2, 8)).toEqual({ type: 'range', start: 2, end: 8, anchor: 2, append: true })
    expect(tileSelectionAction({ shiftKey: true, ctrlKey: false, metaKey: false }, false, null, 4)).toEqual({ type: 'range', start: 4, end: 4, anchor: 4, append: false })
  })
  it('recognizes Ctrl/Cmd+A; replacement contains only filtered results, addition preserves prior picks', () => {
    expect(isGallerySelectAll({ key: 'a', ctrlKey: true })).toBe(true)
    expect(isGallerySelectAll({ key: 'A', metaKey: true })).toBe(true)
    expect(isGallerySelectAll({ key: 'a', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(isGallerySelectAll({ key: 'a', metaKey: true, altKey: true })).toBe(false)
    expect(isGallerySelectAll({ key: 'b', ctrlKey: true })).toBe(false)
    expect([...mergeGallerySelection(selection(0, 1), selection(1, 3)).keys()]).toEqual(['1', '3'])
    expect([...mergeGallerySelection(selection(0, 1), selection(1, 3), true).keys()]).toEqual(['0', '1', '3'])
  })
  it('targets the whole selected set only if the right-clicked tile is selected', () => {
    const selected = selection(2, 4)
    const renamed = { ...rows[4], name: 'Updated.png' }
    expect(galleryContextItems(selected, renamed)).toEqual([rows[2], renamed])
    expect(galleryContextItems(selected, rows[5])).toEqual([rows[5]])
    expect([...selected.keys()]).toEqual(['2', '4'])
  })
})

describe('virtual gallery marquee', () => {
  it('hits intersecting cards, includes off-screen rows, and works in reverse', () => {
    const rect = dragRectangle({ x: 201, y: 267 }, { x: 95, y: 67 })
    expect(hits(marqueeSpan(rect, grid, rows.length))).toEqual([0, 1, 3, 4, 6, 7, 9, 10])
    const scrolled = dragRectangle({ x: 120, y: 60 }, { x: 300, y: 90 + 160 })
    expect(hits(marqueeSpan(scrolled, grid, rows.length))).toEqual([1, 2, 4, 5, 7, 8, 10])
  })
  it('ignores gutters, edge-only contact, zero area and non-existent final-row cells', () => {
    for (const rect of [
      { left: 100, top: 0, right: 112, bottom: 20 },
      { left: 0, top: 68, right: 60, bottom: 80 },
      { left: 0, top: 13, right: 0, bottom: 60 },
      { left: 223, top: 241, right: 350, bottom: 330 },
    ]) expect(marqueeSpan(rect, grid, rows.length)).toBeNull()
  })
  it('scrolls only near an edge and clamps speed outside the viewport', () => {
    expect(marqueeScrollSpeed(150, 300)).toBe(0)
    expect(marqueeScrollSpeed(25, 300)).toBeLessThan(0)
    expect(marqueeScrollSpeed(280, 300)).toBeGreaterThan(0)
    expect(marqueeScrollSpeed(350, 300)).toBe(marqueeScrollSpeed(300, 300))
  })
})
