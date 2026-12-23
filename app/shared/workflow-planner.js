import { normalizeTaskWorkflow } from './task-workflow.js'

// Take one snapshot per run. A downstream job waits for all its inputs and a new user action.
export function readyWorkflowStage(prompts, links, lookup, usable) {
  const parents = card => links.filter(l=>l.to===card.id).map(l=>lookup(l.from)).filter(c=>c?.workflowKind==='image_output')
  if (!prompts.some(c=>parents(c).length)) return prompts
  return prompts.filter(card => {
    const output = links.filter(l=>l.from===card.id).map(l=>lookup(l.to)).find(c=>c?.workflowKind==='image_output')
    return output && !output.loading && !usable(output) && parents(card).every(usable)
  })
}

const str = v => typeof v === 'string' ? v.trim() : ''
const check = (ok, why) => { if (!ok) throw Error(why) }

// The model decides what an output represents. Counts are declarations, not numbers mined from prose.
function imageGraph(plan) {
  check(Array.isArray(plan.items) && plan.items.length > 0 && plan.items.length <= 24, '每次可编排 1 至 24 个出图项')
  check(plan.count === plan.items.length, '交付数量与任务明细不符')
  const used = new Set(), unique = new Set(), tasks = []
  for (const [i, item] of plan.items.entries()) {
    const parents = item?.dependsOn ?? [], refs = item?.sources ?? []
    const title = str(item?.title), target = str(item?.target), prompt = str(item?.prompt), modelRef = str(item?.modelRef)
    check(Array.isArray(parents) && new Set(parents).size === parents.length && parents.every(n => Number.isInteger(n) && n >= 1 && n <= i), '前置结果必须指向此前的任务且不能重复')
    check(Array.isArray(refs) && new Set(refs).size === refs.length && refs.length + parents.length <= 6, '参考图编号重复或输入过多')
    check(title && prompt && target.length + prompt.length < 640, '每个出图项需要标题和完整提示词，目标与提示词合计少于 640 字')
    const pending = item.pendingInput === true
    const key = JSON.stringify([[...refs].sort(), [...parents].sort(), target, prompt, pending])
    check(!unique.has(key), '重复任务，请明确各自目标或区别')
    unique.add(key)
    refs.forEach(n => used.add(n))
    const id = `task${i+1}`, label = `${i+1} · ${title}`
    if (pending) tasks.push({id:`slot${i+1}`,kind:'image_input',title:'原图待绑定',goal:title,action:'绑定原图后才能生成',output:'待绑定图片',dependsOn:[],pendingInput:true})
    tasks.push({ id, kind:'image_prompt', title:label, goal:title, action:[target,prompt].filter(Boolean).join('\n'), output:title, ...(modelRef ? {modelRef} : {}),
      dependsOn:[...refs.map(n=>`ref${n}`), ...parents.map(n=>`result${n}`), ...(pending?[`slot${i+1}`]:[])] },
      { id:`result${i+1}`, kind:'image_output', title:label, goal:title, action:'接收对应结果', output:title, dependsOn:[id] })
  }
  const inputs = [...used].sort((a,b)=>a-b).map(n => ({ id:`ref${n}`, kind:'image_input', source:n, title:`参考图 ${n}`, goal:'提供指定参考图', action:'读取原图', output:'参考图', dependsOn:[] }))
  return [...inputs, ...tasks]
}

// Both the compact image notation and a fully model-authored mixed DAG use the same validator.
export function compilePlan(raw, sourceCount) {
  const plan = typeof raw === 'string' ? JSON.parse(raw) : raw
  const answer = str(plan?.question) || str(plan?.answer)
  if (answer) return { content:answer }
  check(str(plan?.title), '缺少工作流标题')
  check(!(plan.nodes && plan.items), '不能同时指定两种图结构')
  const graph = plan.nodes ?? imageGraph(plan)
  check(Array.isArray(graph) && graph.length <= 56, '节点列表无效或过长')
  const used = new Set()
  const nodes = graph.map(node => {
    check(node && typeof node.action === 'string' && node.action.length <= 640, '节点操作无效或过长')
    const { source, sourceIndex: ignored, ...entry } = node
    if (entry.kind !== 'image_input') return entry
    if (entry.pendingInput === true) {
      check(source===undefined && ignored===undefined, '待绑定图片不能同时携带已绑定来源')
      return entry
    }
    check(Number.isInteger(source) && source > 0 && source <= sourceCount && !used.has(source), '参考图缺失、越界或重复')
    used.add(source)
    return { ...entry, sourceIndex:source-1 }
  })
  const workflow = normalizeTaskWorkflow({ title:plan.title, nodes })
  check(workflow, '节点类型或依赖无效，请按依赖顺序排列且每个提示词只接一个输出')
  const images = workflow.nodes.filter(n=>n.kind==='image_output').length
  check(images <= 24 && (plan.count === undefined || plan.count === images), '声明的图片数量与输出节点数不符')
  const links = workflow.nodes.reduce((sum,n)=>sum+n.dependsOn.length,0)
  return {workflow, content:`${workflow.title} · ${nodes.length} 个节点，${links} 条连线${images ? `，${images} 个图片输出` : ''}。`}
}
