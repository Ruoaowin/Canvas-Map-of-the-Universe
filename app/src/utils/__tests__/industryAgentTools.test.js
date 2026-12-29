import {describe, expect, it} from 'vitest'
import {readFileSync} from 'node:fs'
import {isInternalAgentPlugin, visibleCanvasCard, visiblePluginLaunchers} from '../industryAgentTools.js'

describe('图壳只作为智能体的内部工具', () => {
  const tuke = {kind: 'plugin', plugin: {bundleId: 'cn.walangx.tuke', publisherId: 'studio.tuke', type: 'tuke.project'}}
  const ordinary = {kind: 'plugin', plugin: {bundleId: 'sample.gallery', publisherId: 'sample', type: 'gallery.wall'}}
  it('不把图壳执行上下文显示成画布卡片，不影响其他插件', () => {
    expect(visibleCanvasCard(tuke)).toBe(false)
    expect(visibleCanvasCard(ordinary)).toBe(true)
    expect(visibleCanvasCard({kind: 'image', assetId: 'source'})).toBe(true)
    expect(isInternalAgentPlugin({bundleId: 'cn.walangx.tuke', publisherId: 'someone.else'})).toBe(false)
  })
  it('图片工具栏与添加菜单不提供图壳入口，保留普通插件', () => {
    const rows = [tuke, ordinary].map(definition => ({definition}))
    expect(visiblePluginLaunchers(rows)).toEqual([{definition: ordinary}])
  })
  it('画布绘制和聊天按钮不再把图壳导向工程编辑器', () => {
    const source = readFileSync(new URL('../../components/PreviewArchitecture.vue', import.meta.url), 'utf8')
    expect(source).toMatch(/visibleCanvasCard\(card\) && visible\.has/)
    expect(source).toMatch(/isInternalAgentPlugin\(definition\)\)return/)
    expect(source).toMatch(/isInternalAgentPlugin\(card\) \? null : card/)
    expect(source).not.toContain('打开专业工程 · 查看任务与复核')
  })
})
