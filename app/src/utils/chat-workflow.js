export const executionTitles = Object.freeze({
  canvas: '读取画布', input: '准备输入', model: '查看模型', textModel: '查看文本模型',
  imageModel: '查看图像模型', videoModel: '查看视频模型', reply: '生成回复',
  plan: '创建工作流', draft: '创建生成流程', submit: '提交生成', audio: '生成音频',
  analyze: '理解请求', inspect: '读取工具与上下文', purpose: '确认任务目标', audit: '核对结果',
})
const states = new Map([
  ['confirmation_required', 'confirmation_required'], ['awaiting_details', 'confirmation_required'],
  ['pending', 'queued'], ['queued', 'queued'], ['submitting', 'running'], ['processing', 'running'],
  ['running', 'running'], ['submitted', 'running'], ['completed', 'completed'], ['partial', 'partial'],
  ['failed', 'failed'], ['error', 'failed'], ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['interrupted', 'interrupted'],
])
const text = value => typeof value === 'string' ? value.trim().slice(0, 400) : ''

export function setExecutionStep(message, id, status, detail = '') {
  if (!Object.hasOwn(executionTitles, id) || !states.has(status)) return
  const step = { id, title: executionTitles[id], status, detail: text(detail) }
  const steps = (message.executionSteps ||= [])
  const index = steps.findIndex(item => item.id === id)
  if (index >= 0) steps[index] = step
  else {
    const beforeReply = ['model', 'textModel', 'imageModel', 'videoModel'].includes(id)
    const replyIndex = beforeReply ? steps.findIndex(item => item.id === 'reply') : -1
    if (replyIndex >= 0) steps.splice(replyIndex, 0, step)
    else steps.push(step)
  }
}

export function settleExecutionSteps(message, status, detail = '') {
  for (const step of message.executionSteps || []) {
    if (step.status === 'running') setExecutionStep(message, step.id, status, detail)
  }
}

// Read back what the project actually retained, not what the model intended to write.
export function auditCanvas(workflow, groupId, sources, document) {
  const ids = new Map((document?.nodes || []).filter(n=>n.groupId===groupId).map(n=>[n.id,n]))
  const edges = new Map((document?.links || []).map(link=>[`${link.from}→${link.to}`,link]))
  let links=0, outputs=0, pending=0
  for (const n of workflow.nodes) {
    const id=`${groupId}_${n.id}`, saved=ids.get(id)
    if (!saved || saved.workflowKind!==n.kind) throw Error(`节点「${n.title}」未通过回读核对。`)
    if (n.kind==='image_input' && n.pendingInput) {
      if (saved.assetId) throw Error('待绑定输入被意外替换。')
      pending++
    } else if (n.kind==='image_input' && (!saved.assetId || saved.assetId!==sources[n.sourceIndex]?.assetId)) throw Error('参考图与计划不一致。')
    if (n.kind==='image_output') outputs++
    for (const from of n.dependsOn) {
      const edge = edges.get(`${groupId}_${from}→${id}`)
      if (!edge) throw Error(`节点「${n.title}」缺少前置连线。`)
      if (n.kind==='image_prompt' && ids.get(`${groupId}_${from}`)?.workflowKind==='image_input' &&
          ((edge.role && edge.role!=='reference_image') || (edge.kind && edge.kind!=='ref'))) throw Error('参考图的连线类型与计划不一致。')
      links++
    }
  }
  return `${workflow.nodes.length} 个节点、${links} 条连线${outputs ? `、${outputs} 个图片输出位` : ''}${pending ? `、${pending} 个原图待绑定` : ''}`
}

export function auditMedia(tasks) {
  const rows=tasks || []
  const pending=rows.filter(t=>t.status==='confirmation_required').length
  const active=rows.filter(t=>['processing','submitting','queued','pending'].includes(t.status)).length
  const failed=rows.filter(t=>t.status==='failed').length
  const cancelled=rows.filter(t=>t.status==='cancelled').length
  let saved=0, missing=0
  for (const task of rows.filter(t=>t.status==='completed')) {
    const received=new Set((task.outputs || []).map(item=>item?.id || item?.url).filter(Boolean)).size
    saved+=received
    missing+=Math.max(0, (Number(task.parameters?.count) || 1)-received)
  }
  const detail=[saved && `已收到 ${saved} 份素材`,missing && `少于预期 ${missing} 份`,failed && `${failed} 个任务失败`,cancelled && `${cancelled} 个已取消`,active && `${active} 个处理中`,pending && `${pending} 个待确认`].filter(Boolean).join('，')
  const status=active?'running':pending?'confirmation_required':failed || missing ? (saved?'partial':'failed') : cancelled ? (saved?'partial':'cancelled') : saved?'completed':'interrupted'
  const next=pending?'请核对任务卡后确认。':active?'请等待实际结果。':failed||missing?'请核对任务详情，未自动重试。':'等待你的下一步指示。'
  return {status, detail, report:`${detail || '尚未收到有效回执'}。${next}`}
}

function taskRows(task, key) {
  const status = states.get(task.status)
  if (!status) return []
  const kind = ({ image: '图片', video: '视频', audio: '音频' })[task.kind] || '素材'
  const details = [kind, text(task.model || task.modelId)].filter(Boolean).join(' · ')
  const progress = Number(task.progress)
  const waiting = status === 'confirmation_required'
  return [
    { id: `${key}:draft`, title: '创建生成流程', status: 'completed', detail: details },
    { id: `${key}:run`, title: waiting ? '确认生成' : '查看生成进度', status,
      detail: text(task.error?.message || task.error || task.pollError) || (waiting ? '任务已准备，等待确认。' : status === 'running' && progress > 0 && progress <= 100 ? `进度 ${Math.round(progress)}%` : status === 'completed' && task.outputs?.length ? `${task.outputs.length} 项素材已保存` : details) },
  ]
}

// The thinking disclosure is a view of this message, never another tool call.
// Keep long summaries out of setExecutionStep's 400-character status field.
export function hasThinkingStep(message) {
  if (typeof message?.thinking !== 'string' || !message.thinking.trim()) return false
  return message.studioCreationMode === 'agent' || (Array.isArray(message.executionSteps) &&
    message.executionSteps.some(step => step.id === 'textModel' || step.id === 'analyze'))
}

function insertThinkingStep(steps, message, streaming) {
  if (!hasThinkingStep(message)) return
  const model = steps.findIndex(step => step.id === 'textModel')
  const analyze = steps.findIndex(step => step.id === 'analyze')
  const pending = streaming && !message.c && !message.agentBatch && !message.customApiTasks?.length
  const ended = ['cancelled', 'interrupted', 'error', 'failed'].includes(message.status)
  const status = ended ? (message.status === 'cancelled' ? 'cancelled' : 'interrupted')
    : pending ? 'running' : 'completed'
  steps.splice(model >= 0 ? model + 1 : Math.max(0, analyze), 0, {
    id: 'thinking', title: '思考过程', status, detail: message.thinking.trim(), sourceLabel: '模型摘要',
  })
}

export function taskExecutionRows(message, streaming = false) {
  // Derive this optional row from the summary only, even for restored replies.
  const steps = (Array.isArray(message?.executionSteps) ? message.executionSteps : []).filter(step => step?.id !== 'thinking').slice(0, 12)
  insertThinkingStep(steps, message, streaming)
  const tasks = Array.isArray(message?.customApiTasks) ? message.customApiTasks : []
  const activeTasks = tasks.filter(task => task && states.has(task.status))
  if (activeTasks.length) {
    const modelSteps = { image: 'imageModel', video: 'videoModel' }
    const taskRowsWithModel = activeTasks.flatMap(task => {
      const modelStep = modelSteps[task.kind]
      const model = text(task.model || task.modelId)
      const route = modelStep && model ? [{ id: `${task.id}:model`, title: executionTitles[modelStep], status: 'completed', detail: model }] : []
      return [...route, ...taskRows(task, String(task.id))]
    })
    const routedModels = new Set(activeTasks.filter(task => text(task.model || task.modelId)).map(task => modelSteps[task.kind]))
    const earlier = steps.filter(step => {
      if (step.status === 'completed' && (step.id === 'reply' || routedModels.has(step.id))) return false
      if (step.id === 'model' && activeTasks.some(task => [task.model, task.modelId].includes(step.detail))) return false
      return step.id !== 'draft' && (step.id !== 'submit' || step.status === 'failed')
    })
    if (!message.agentTasks) return [...earlier, ...taskRowsWithModel]
    const {status,detail}=auditMedia(activeTasks)
    return [...earlier, ...taskRowsWithModel, {id:'audit', title:executionTitles.audit, status, detail}]
  }
  const gen = message?.generation
  if (gen && !gen.submissionPending) {
    const status = states.get(gen.status)
    if (status) return [...steps, { id: 'generation', title: '查看生成进度', status,
      detail: text(gen.error?.message || gen.error) || (Number(gen.progress) > 0 ? `进度 ${Math.min(100, Math.round(gen.progress))}%` : '') }]
  }
  if (message?.videoAnalysisTask && states.has(message.videoAnalysisTask.status)) {
    const task = message.videoAnalysisTask
    return [...steps, { id: 'video-analysis', title: '分析视频', status: states.get(task.status), detail: text(task.error) }]
  }
  const action = message?.action || message?.canvasAction
  if (action && ['confirmation_required', 'awaiting_details', 'cancelled'].includes(action.status)) return [...steps, ...taskRows(action, 'action')]
  return steps
}
