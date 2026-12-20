import { describe, expect, it } from 'vitest'
import { THEME_CATEGORIES, THEME_QUICK_LABELS, THEME_TOKENS, TOKEN_BY_ID } from '../themeRegistry.js'
import { SOFT_GLASS_SWATCHES } from '../../styles/themes/soft-glass/soft-glass-palette.js'
import {
  isModeOverridden,
  quickRoleLabel,
  quickRoleTargets,
  removeModeOverride,
  searchThemeGroups,
} from '../themePanel.js'

describe('常用色角色', () => {
  it('柔和玻璃色卡的六个角色都有通用标签和有效主色', () => {
    expect(Object.keys(THEME_QUICK_LABELS)).toEqual(SOFT_GLASS_SWATCHES.map(swatch => swatch.id))
    for (const swatch of SOFT_GLASS_SWATCHES) {
      expect(TOKEN_BY_ID[swatch.id]).toBeTruthy()
      expect(THEME_QUICK_LABELS[swatch.id]).toBeTruthy()
      expect(swatch.tokens).toContain(swatch.id)
    }
  })

  it('柔和玻璃保留自身标签，默认 / 自定义主题显示通用标签', () => {
    const float = SOFT_GLASS_SWATCHES.find(swatch => swatch.id === 'float')
    expect(quickRoleLabel(float, true)).toBe('中透')
    expect(quickRoleLabel(float, false)).toBe('浮层')
    const text = SOFT_GLASS_SWATCHES.find(swatch => swatch.id === 'text')
    expect(quickRoleLabel(text, true)).toBe('正文')
    expect(quickRoleLabel(text, false)).toBe('文字')
  })

  it('常用色只联动当前模式下与主色相同的同组项，不覆盖独立配色', () => {
    const surface = SOFT_GLASS_SWATCHES.find(swatch => swatch.id === 'surface')
    const values = {
      surface: '#222428',
      canvasSurface: '#222428',
      panel: 'rgba(24,28,30,.82)',
      lnFill: '#1C1C1E',
    }
    expect(quickRoleTargets(surface, id => values[id])).toEqual(['surface', 'canvasSurface'])

    const action = SOFT_GLASS_SWATCHES.find(swatch => swatch.id === 'action')
    expect(quickRoleTargets(action, id => id === 'action' ? '#3058D4' : '#3058d4')).toEqual(['action', 'lnBlue'])
    expect(quickRoleTargets(action, id => id === 'action' ? '#3058D4' : '#123456')).toEqual(['action'])

    const float = SOFT_GLASS_SWATCHES.find(swatch => swatch.id === 'float')
    const transparent = {
      float: 'rgba(30, 34, 43, 0.74)',
      topbar: 'rgba(30,34,43,.74)',
      dock: 'rgba(30,34,43,.74)',
      lnGlass: 'rgba(30,34,43,.9)',
    }
    expect(quickRoleTargets(float, id => transparent[id])).toEqual(['float', 'topbar', 'dock'])
  })
})

describe('单项重置', () => {
  it('只重置当前模式并保留另一模式的覆盖', () => {
    const overrides = {
      action: { dark: '#111111', light: '#222222' },
      text: { dark: '#333333' },
    }
    expect(isModeOverridden(overrides, 'action', 'dark')).toBe(true)
    expect(isModeOverridden(overrides, 'action', 'light')).toBe(true)
    const afterDark = removeModeOverride(overrides, 'action', 'dark')
    expect(afterDark.action).toEqual({ light: '#222222' })
    expect(afterDark.text).toEqual({ dark: '#333333' })
    const afterLight = removeModeOverride(afterDark, 'action', 'light')
    expect(afterLight.action).toBeUndefined()
    expect(afterLight.text).toEqual({ dark: '#333333' })
    expect(overrides.action).toEqual({ dark: '#111111', light: '#222222' })
  })

  it('只有另一模式覆盖时不算当前模式被覆盖', () => {
    const overrides = { action: { light: '#222222' } }
    expect(isModeOverridden(overrides, 'action', 'dark')).toBe(false)
    expect(removeModeOverride(overrides, 'action', 'dark')).toEqual({ action: { light: '#222222' } })
  })
})

describe('细项搜索与用途分组', () => {
  it('空查询返回全部用途分类和全部颜色项', () => {
    const groups = searchThemeGroups('')
    expect(groups.map(group => group.id)).toEqual(THEME_CATEGORIES.map(category => category.id))
    expect(groups.flatMap(group => group.tokens)).toHaveLength(THEME_TOKENS.length)
  })

  it('搜索名称、用途、标识和分类都能命中', () => {
    const ids = query => new Set(searchThemeGroups(query).flatMap(group => group.tokens.map(token => token.id)))
    expect(ids('调用方式')).toEqual(new Set(['callDialogBg', 'callCardBg', 'callActiveBg', 'callFilterBg', 'callFieldBg', 'callCodeBg', 'callScrim']))
    for (const id of ['scrim', 'callScrim', 'imageViewerScrim']) expect(ids('遮罩').has(id)).toBe(true)
    expect(ids('阴影').has('shadow')).toBe(true)
    expect(ids('浮层').has('float')).toBe(true)
    expect(ids('浮层').has('lnGlass')).toBe(true)
    expect(ids('强调').has('action')).toBe(true)
    expect(ids('canvasbg').has('canvasBg')).toBe(true)
    expect(ids('状态色')).toEqual(new Set(['danger', 'dangerSolid', 'onDanger', 'success', 'warning', 'info']))
    expect(ids('不存在的内容')).toEqual(new Set())
  })
})
