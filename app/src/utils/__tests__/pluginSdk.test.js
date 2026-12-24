import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginCall, pluginJob, pluginPreview } from '../pluginSdk.js'
import { sanitizeCanvasProjectDocument } from '../canvasProjectPersistence.js'
import { addCanvasLink, pruneDuplicateLinks } from '../canvasLinks.js'

afterEach(() => vi.unstubAllGlobals())

describe('插件请求与画布协议', () => {
  it('只展开匹配的 RC1 回复并保留错误码', async () => {
    const fetch = vi.fn(async (url, init) => {
      const envelope = JSON.parse(init.body)
      expect(url).toBe('/api/desktop/plugins/v1/rpc')
      expect(init.method).toBe('POST')
      expect(envelope).toMatchObject({ apiVersion:'1.0', bundleId:'host', method:'nodes.list', params:{} })
      return Response.json({ ok:true, requestId:envelope.requestId, data:{ items:[] } })
    })
    vi.stubGlobal('fetch', fetch)
    expect(await pluginCall('nodes.list')).toEqual({ items:[] })
    fetch.mockResolvedValueOnce(Response.json({ ok:false, error:{ code:'STALE', message:'失效' } }, { status:409 }))
    await expect(pluginCall('nodes.saveState')).rejects.toMatchObject({ code:'STALE' })
    fetch.mockResolvedValueOnce(Response.json({ ok:true, requestId:'other' }))
    await expect(pluginCall('jobs.get')).rejects.toMatchObject({ code:'INVALID_REPLY' })
  })
  it('审批只走主进程，不回退到 HTTP', async () => {
    const fetch = vi.fn()
    const resolvePluginReview = vi.fn(({ requestId, params }) => ({ ok:true, requestId, data:params }))
    vi.stubGlobal('fetch',fetch)
    vi.stubGlobal('window',{ walangxDesktop:{ resolvePluginReview } })
    const params = { reviewId:'r', bindingDigest:'d', decision:'approve', selection:{} }
    expect(await pluginCall('reviews.resolve',params,{ nodeId:'n' })).toEqual(params)
    expect(resolvePluginReview).toHaveBeenCalledWith(expect.objectContaining({ nodeId:'n', method:'reviews.resolve', params }))
    vi.stubGlobal('window',{})
    await expect(pluginCall('reviews.resolve',params)).rejects.toMatchObject({ code:'CONNECTION_ERROR' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('只提交已声明选项；衍生层必须带回执，键和引用由宿主补全', () => {
    const descriptor = { generation:2 }
    const tool = { id:'make', inputSchema:{ properties:{ options:{ properties:{ phase:{ enum:['a','b'] }, size:{} } } } } }
    const layer = { key:'b', space:'derived' }
    expect(() => pluginJob(descriptor,tool,'source',layer,{})).toThrow()
    expect(pluginJob(descriptor,tool,'source',layer,{ size:1, ignored:2 },'rc')).toEqual({
      command:'make', generation:2, previousReceiptId:'rc', input:{assetRef:'source'}, options:{ phase:'b', size:1 },
    })
    expect(pluginJob(descriptor,tool,'source',{ key:'other' },{ phase:'a' }).options).toEqual({})
    expect(pluginPreview('p','a/b')).toBe('/api/desktop/plugins/v1/preview/p/a%2Fb')
  })
  it('缺件时保留业务状态、预览与端口连线，不写入临时 UI 字段', () => {
    const plugin = { bundleId:'example', type:'sample', state:{ loading:true }, ports:[{id:'in'}], previewRef:'preview', receiptIds:['r'] }
    const node = { id:'n', kind:'plugin', cx:1, cy:2, cw:200, ch:180, plugin }
    const { nodes, links } = sanitizeCanvasProjectDocument({ nodes:[{ ...node, _objectUrl:'blob:tmp' }], links:[{ from:'a', to:'n', fromPort:'out', toPort:'in' }] })
    expect(nodes).toEqual([node])
    expect(links[0]).toMatchObject({ from:'a', to:'n', fromPort:'out', toPort:'in' })
    const added = addCanvasLink(links,'a','n',{ fromPort:'out', toPort:'other' })
    expect(pruneDuplicateLinks(added.links)).toHaveLength(2)
  })
})
