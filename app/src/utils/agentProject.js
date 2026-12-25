// A role, an explicitly selected node, and a thread-bound project are distinct.
// Never infer a writable target from an assistant output or the last canvas pick.
export function agentProjectPlan({agent,entries,cards,thread,images,history=true}) {
  const definitions=entries.map(e=>e.definition).filter(d=>d.bundleId===agent.bundleId&&d.bundleVersion===agent.bundleVersion&&d.generation===agent.generation&&d.agents.some(a=>a.id===agent.agentId))
  const compatible=c=>c?.kind==='plugin'&&definitions.some(d=>d.type===c.plugin?.type&&d.bundleId===c.plugin.bundleId&&d.bundleVersion===c.plugin.bundleVersion&&d.publisherId===c.plugin.publisherId)
  const ids=[...new Set(images.map(i=>i.assetId).filter(Boolean))]
  if(agent.nodeId){
    const node=cards.find(c=>c.id===agent.nodeId&&compatible(c))
    if(!node)throw Error('原专业工程已不可用，请重新选择智能体。')
    if(ids.some(id=>!node.plugin.sourceRefs?.includes(id)))throw Error('新图片与所选工程原件不一致。请切换至该智能体的独立入口新建工程。')
    return {nodeId:node.id}
  }
  const project=definitions.find(d=>d.tools.some(t=>t.outputSchema?.properties?.resume)) || (definitions.length===1?definitions[0]:null)
  if(!project)return {roleOnly:true}
  const bound=cards.filter(c=>compatible(c)&&c.plugin.type===project.type&&c.plugin.chatThread===thread&&c.plugin.chatAgent===agent.agentId)
  if(ids.length>1)throw Error('请先选择一张主图创建工程，其余素材可在工程内按角色绑定。')
  if(ids.length){
    const existing=bound.find(c=>c.plugin.sourceRefs?.[0]===ids[0])
    if(existing)return {nodeId:existing.id}
    return {definition:project,assetId:ids[0]}
  }
  if(!history||!bound.length)return {roleOnly:true}
  if(bound.length>1)throw Error('本对话有多个工程，请从智能体菜单选择要继续的工程。')
  return {nodeId:bound[0].id}
}
