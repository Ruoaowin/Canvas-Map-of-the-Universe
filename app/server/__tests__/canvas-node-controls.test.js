import { readFileSync } from 'node:fs'
import { parse, compileTemplate } from '@vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
import { canvasWorldRectToViewportRect, resolveCanvasToolbarPosition, resolveCanvasToolFormPosition } from '../../src/utils/canvas-toolbar-position.js'

const component = name => readFileSync(new URL(`../../src/components/${name}.vue`, import.meta.url), 'utf8')
const styles = name => readFileSync(new URL(`../../src/styles/${name}`, import.meta.url), 'utf8')
const workbench = component('PreviewArchitecture')

describe('shared node control chrome', () => {
  it('compiles all node bar templates and uses the common bar for all selection and reference paths', () => {
    for (const name of ['PreviewArchitecture', 'CanvasNodeBar', 'CanvasNodeAction', 'CanvasMultiBar', 'CanvasReferenceBar', 'CanvasImageSettings', 'CanvasVideoSettings']) {
      const { descriptor, errors } = parse(component(name), { filename: `${name}.vue` })
      expect(errors, name).toEqual([])
      expect(compileTemplate({ source: descriptor.template.content, filename: `${name}.vue`, id: `test-${name}` }).errors, name).toEqual([])
    }
    expect(workbench).toMatch(/<CanvasNodeBar :kind="selectedNodeBarKind"/)
    for (const kind of ['image', 'video', 'prompt', 'info', 'upload', 'edit-node', 'node']) expect(workbench).toContain(`return '${kind}'`)
    for (const kind of ['frame', 'frame-draw', 'image-tools', 'image-tool-apply', 'info-fields', 'edit-scope', 'edit-parameters', 'edit-run', 'import-input', 'import-source', 'import-results']) {
      expect(workbench).toMatch(new RegExp(`<CanvasNodeBar[^>]*kind="${kind}"`))
    }
    expect(component('CanvasMultiBar')).toMatch(/<CanvasNodeBar[\s\S]*\? 'group' : 'selection'/)
    expect(component('CanvasReferenceBar')).toMatch(/<CanvasNodeBar kind="reference"/)
  })

  it('anchors prompt controls at viewport level and uses the theme instead of adding separate light/dark bars', () => {
    expect(workbench.indexOf('data-canvas-bar-anchor')).toBeGreaterThan(workbench.indexOf('class="canvas-world"'))
    expect(workbench).not.toMatch(/\.prompt-card-(?:controlbar|reference-orb)|\.wc-image-action|\.canvas-multi-bar-btn/)
    const chrome = styles('canvas-node-bars.css')
    expect(chrome).toContain('--node-bar-tint: var(--wb-float-bg,')
    expect(chrome).not.toMatch(/\.light\s|data-theme=|#[\da-f]{3,8}\b/i)
    expect(chrome).toContain(':focus-visible')
    expect(component('CanvasNodeAction')).toContain(':aria-label="label"')
    const glass = styles('themes/soft-glass/soft-glass.css')
    expect(glass).not.toMatch(/\.wc-toolbar-float|\.canvas-multi-bar/)
  })

  it('preserves the fixed toolbar size on a tiny node and flips a reference stack away from the window bottom', () => {
    const viewportRect = { width: 1104, height: 676 }
    const anchorRect = canvasWorldRectToViewportRect({ left: 0, top: 0, w: 280, h: 200 }, { x: 1050, y: 510, scale: .6 })
    const position = resolveCanvasToolbarPosition({ viewportRect, anchorRect, toolbarWidth: 302, toolbarHeight: 96 })
    expect(position.placement).toBe('top')
    expect(position.left + 151).toBeLessThanOrEqual(viewportRect.width - 16)
    expect(position.top + 96 + 12).toBe(anchorRect.top)
  })
})

describe('historical image capsules', () => {
  const viewportRect = { width: 1120, height: 700 }
  const capsuleInsets = { left: 72, right: 40, top: 64 }

  it('centers independent top and bottom rows even when the node is narrower than either', () => {
    const anchorRect = { left: 530, top: 240, right: 570, bottom: 270 }
    const place = (toolbarWidth, preferTop) => resolveCanvasToolbarPosition({
      viewportRect, anchorRect, capsuleInsets, toolbarWidth, toolbarHeight: 120, preferTop,
    })
    expect(place(905, true)).toEqual({ left: 550, top: 108, placement: 'top' })
    expect(place(725, false)).toEqual({ left: 550, top: 282, placement: 'bottom' })
  })

  it('slides full-width rows into reach at the edges without changing their size', () => {
    const place = (anchorRect, preferTop = true, toolbarWidth = 905) => resolveCanvasToolbarPosition({
      viewportRect, anchorRect, capsuleInsets, toolbarWidth, toolbarHeight: 120, preferTop,
    })
    expect(place({ left: -18, right: 42, top: 270, bottom: 320 }).left - 452.5).toBe(72)
    expect(place({ left: 1080, right: 1140, top: 270, bottom: 320 }).left + 452.5).toBe(1080)
    expect(place({ left: 470, right: 530, top: -40, bottom: 25 }).top).toBe(64)
    expect(place({ left: 470, right: 530, top: 640, bottom: 710 }, false)).toMatchObject({ top: 480, placement: 'viewport' })
    expect(place({ left: 1080, right: 1140, top: 270, bottom: 320 }, true, 1040).left + 520).toBe(1120)
  })
})

describe('canvas image tool panel placement', () => {
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom })
  const desktop = { viewportWidth: 1120, viewportHeight: 715, formHeight: 416 }
  const place = (anchorRect, toolbarRect, viewport = desktop) => resolveCanvasToolFormPosition({ ...viewport, anchorRect, toolbarRect })

  it('aligns to the toolbar top and clears both the scaled image and toolbar', () => {
    const card = canvasWorldRectToViewportRect({ left: 200, top: 280, w: 480, h: 640 }, { x: 28, y: 20, scale: .6 })
    expect(place(card, rect(103, 128, 503, 178))).toEqual({ left: 519, top: 128, width: 300, maxHeight: 443 })
    const smallCard = canvasWorldRectToViewportRect({ left: 200, top: 280, w: 100, h: 120 }, { x: 28, y: 20, scale: .6 })
    expect(place(smallCard, rect(85, 128, 485, 178)).left).toBe(501)
  })

  it('flips left near the right edge and clamps vertically without scaling', () => {
    expect(place(rect(820, 600, 1050, 870), rect(740, 540, 1108, 590))).toEqual({ left: 424, top: 287, width: 300, maxHeight: 443 })
  })

  it('uses available space outside a wide image before covering the preview', () => {
    const toolbar = rect(372, 68, 748, 118)
    const card = rect(25, 128, 1095, 540)
    const panel = place(card, toolbar)
    expect(panel).toMatchObject({ top: 556, maxHeight: 147 })
    expect(panel.top + panel.maxHeight).toBe(703)
    const tall = place(rect(25, 70, 1095, 715), rect(372, 12, 748, 62))
    expect(tall.top).toBe(78)
    expect(tall.top + tall.maxHeight).toBeLessThanOrEqual(703)
  })

  it('constrains both dimensions in a small viewport', () => {
    const panel = place(rect(8, 32, 238, 260), rect(12, 12, 228, 60), { viewportWidth: 240, viewportHeight: 320, formHeight: 416 })
    expect(panel.left + panel.width).toBe(228)
    expect(panel.top).toBeGreaterThanOrEqual(76)
    expect(panel.top + panel.maxHeight).toBeLessThanOrEqual(308)
  })
})
