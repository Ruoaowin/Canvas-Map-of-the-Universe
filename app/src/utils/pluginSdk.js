export async function pluginCall(method, params = {}, context = {}) {
  const request = { apiVersion: '1.0', requestId: crypto.randomUUID(), bundleId: 'host', ...context, method, params }
  try {
    const review = method === 'reviews.resolve'
    const response = review ? null : await fetch('/api/desktop/plugins/v1/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    })
    const reply = review ? await window.walangxDesktop.resolvePluginReview(request) : await response.json()
    if (response?.ok === false || !reply.ok || reply.requestId !== request.requestId) {
      throw Object.assign(new Error(reply.error?.message || '插件服务响应异常'), { code: reply.error?.code || 'INVALID_REPLY' })
    }
    return reply.data
  } catch (error) {
    throw error.code ? error : Object.assign(new Error('插件服务连接失败'), { code: 'CONNECTION_ERROR', cause: error })
  }
}

export function pluginPreview(projectId, ref) {
  return projectId && ref ? `/api/desktop/plugins/v1/preview/${encodeURIComponent(projectId)}/${encodeURIComponent(ref)}` : ''
}

export function pluginJob(descriptor, tool, assetRef, layer, options, previousReceiptId) {
  const fields = tool.inputSchema?.properties?.options?.properties || {}
  const values = Object.fromEntries(Object.entries(options).filter(([key, value]) =>
    Object.hasOwn(fields, key) && key !== 'phase' && value !== '' && value != null))
  if (layer && fields.phase?.enum?.includes(layer.key)) values.phase = layer.key
  const params = { generation: descriptor.generation, command: tool.id, input: assetRef ? { assetRef } : {}, options: values }
  if (layer?.space === 'derived') {
    if (!previousReceiptId) throw new Error('请先生成预览')
    params.previousReceiptId = previousReceiptId
  }
  return params
}
