import { describe, expect, it } from 'vitest'
import {
  assetNumber,
  assetNumberLabel,
  assetRenameName,
  hasAssetNumber,
  splitAssetName,
} from '../../../shared/asset-library.js'

describe('资产库素材编号', () => {
  it('格式化为可见的 #0001 短编号', () => {
    expect(assetNumber(1)).toBe(1)
    expect(assetNumber('42')).toBe(42)
    expect(assetNumber(0)).toBeNull()
    expect(assetNumber(-3)).toBeNull()
    expect(assetNumber(1.5)).toBeNull()
    expect(assetNumber('abc')).toBeNull()
    expect(hasAssetNumber(120)).toBe(true)
    expect(hasAssetNumber(undefined)).toBe(false)
    expect(assetNumberLabel(1)).toBe('#0001')
    expect(assetNumberLabel(42)).toBe('#0042')
    expect(assetNumberLabel(12345)).toBe('#12345')
    expect(assetNumberLabel(null)).toBe('#—')
  })
})

describe('资产库重命名规则', () => {
  it('拆分名称、保留最后一个扩展名', () => {
    expect(splitAssetName('海报.v2.png')).toEqual({ base: '海报.v2', extension: '.png' })
    expect(splitAssetName('同名素材')).toEqual({ base: '同名素材', extension: '' })
    expect(splitAssetName('片段.MP4')).toEqual({ base: '片段', extension: '.MP4' })
  })

  it('未输入扩展名时自动补回原扩展名', () => {
    expect(assetRenameName('新名字', '旧名字.png')).toMatchObject({ ok: true, name: '新名字.png', extension: '.png' })
    expect(assetRenameName('片段', '旧片段.mp4')).toMatchObject({ ok: true, name: '片段.mp4', extension: '.mp4' })
  })

  it('输入完整名称或改输入其他媒体扩展名时仍保留原扩展名', () => {
    expect(assetRenameName('新名字.png', '旧名字.png').name).toBe('新名字.png')
    expect(assetRenameName('新名字.jpg', '旧名字.png').name).toBe('新名字.png')
    expect(assetRenameName('新名字.jpeg', '旧名字.jpg').name).toBe('新名字.jpg')
    expect(assetRenameName('新名字.mp4', '旧名字.png').name).toBe('新名字.png')
  })

  it('保留名称里的中间点号，清除非法字符并允许同名素材', () => {
    expect(assetRenameName('我的海报.v2', '旧.png').name).toBe('我的海报.v2.png')
    expect(assetRenameName('  a/b:c*d?"e<f>g|h  ', '旧.png').name).toBe('abcdefgh.png')
    expect(assetRenameName('同名素材', '另一张同名素材.png').name).toBe('同名素材.png')
    expect(assetRenameName('  .  ', '旧.png')).toMatchObject({ ok: false })
  })

  it('空名称报错，名称过长时截断并保持扩展名', () => {
    expect(assetRenameName('', '旧.png').ok).toBe(false)
    expect(assetRenameName('   ', '旧.png').ok).toBe(false)
    expect(assetRenameName('.png', '旧.png').ok).toBe(false)
    expect(assetRenameName('/:*?', '旧.png').ok).toBe(false)
    const long = assetRenameName('长'.repeat(300), '旧.mp4')
    expect(long.ok).toBe(true)
    expect(long.name.endsWith('.mp4')).toBe(true)
    expect(Array.from(long.name).length).toBeLessThanOrEqual(255)
  })
})
