import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetExportCandidate, assetExportName, summarizeAssetExport } from '../../../shared/asset-export.js'
import { exportAssetOriginals } from '../../../desktop/service/asset-export.mjs'

describe('export names and results', () => {
  it('preserves correct extensions and infers or corrects image/video extensions from MIME', () => {
    expect(assetExportName('海报.v2.JPEG', 'image/jpeg')).toBe('海报.v2.JPEG')
    expect(assetExportName('展示.v2', 'video/quicktime; codecs=abc', 'video')).toBe('展示.v2.mov')
    expect(assetExportName('结果.png', 'image/svg+xml')).toBe('结果.svg')
    expect(assetExportName('', 'video/x-matroska', 'video')).toBe('视频.mkv')
    expect(assetExportName('../../AUX.png', 'image/png')).not.toMatch(/[\\/]/)
    expect(assetExportName('CON.png', 'image/png')).toBe('_CON.png')
    expect(assetExportName('AUX .png', 'image/png')).toBe('_AUX.png')
    expect(assetExportName('CONOUT$.png', 'image/png')).toBe('_CONOUT$.png')
  })
  it('inserts collision numbers before the extension and respects the filename byte limit', () => {
    expect(assetExportCandidate('海报.v2.JPG', 1)).toBe('海报.v2 (1).JPG')
    expect(assetExportCandidate('README', 2)).toBe('README (2)')
    const bounded = assetExportCandidate('😀'.repeat(100) + '.webm', 999)
    expect(Buffer.byteLength(bounded)).toBeLessThanOrEqual(255)
    expect(bounded).toMatch(/^😀+ \(999\)\.webm$/u)
  })
  it('lists successful and failed items by original ID, including missing results', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(summarizeAssetExport(items, [{ id: 'b', ok: true, filename: '海报 (1).png' }, { id: 'a', ok: false, error: '磁盘已满' }], '无返回结果')).toEqual({
      saved: [{ item: items[1], filename: '海报 (1).png' }],
      failed: [{ item: items[0], error: '磁盘已满' }, { item: items[2], error: '无返回结果' }],
    })
  })
  it('copies originals byte-for-byte, avoids existing files and directories, and continues after a missing source', async () => {
    // Keep disposable test files inside the source workspace.
    const root = await mkdtemp(resolve('.asset-export-test-'))
    try {
      const target = join(root, 'destination')
      await mkdir(target)
      await mkdir(join(target, '素材 (1).webm'))
      await writeFile(join(target, '素材.webm'), 'existing')
      const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 255, 30])
      const path = join(root, 'original')
      await writeFile(path, bytes)
      const results = await exportAssetOriginals(target, ['first', 'missing', 'last'], id => ({
        name: '素材.webm', kind: 'video', mime: 'video/webm', path: id === 'missing' ? join(root, 'missing') : path,
      }))
      expect(results).toEqual([
        { id: 'first', ok: true, filename: '素材 (2).webm' },
        { id: 'missing', ok: false, error: '原文件或目标目录不存在。' },
        { id: 'last', ok: true, filename: '素材 (3).webm' },
      ])
      expect(await readFile(join(target, '素材.webm'), 'utf8')).toBe('existing')
      expect(await readFile(join(target, results[0].filename))).toEqual(bytes)
      expect(await readFile(join(target, results[2].filename))).toEqual(bytes)
      expect(await readFile(path)).toEqual(bytes)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
