const kindLabel = { image: '图片', video: '视频' }

export function replyImageEntry(raw, key, info) {
  const item = typeof raw === 'string' ? { url: raw } : raw
  const src = item?.previewUrl || item?.url || item?.originalUrl
  if (!src) return null
  return {
    key, item, src,
    original: item.originalUrl || item.url || src,
    label: [...info, item.name].filter(Boolean).join(' · '),
  }
}

export function groupReplyTasks(tasks = []) {
  const groups = []
  for (const task of tasks) {
    const outputs = task.kind === 'image' && task.status === 'completed' && !task.error && !task.pollError
      ? (task.outputs || []).map((item, i) => replyImageEntry(item, `${task.id}:${i}`, [
          `${kindLabel[task.kind]} · ${task.source === 'platform' ? '平台模型' : '自定义 API'}`,
          task.model, task.source === 'platform' ? '平台积分计费' : '上游 Key 计费', '已完成', '结果已保存到资产库',
        ])) : []
    if (!outputs.length || outputs.some(item => !item)) {
      groups.push({ key: `task:${task.id}`, task })
      continue
    }
    const last = groups.at(-1)
    if (last?.images) last.images.push(...outputs)
    else groups.push({ key: `images:${task.id}`, images: outputs })
  }
  return groups
}
