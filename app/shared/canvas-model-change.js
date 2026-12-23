// Pure canvas workflow model changes. No persistence or generation happens here.
const copy = value => JSON.parse(JSON.stringify(value ?? null))
const fail = (message, code, status = 422) => Object.assign(new Error(message), { code, status })
const ACTIVE = new Set(['queued','pending','submitting','processing','running','generating'])
const OUTPUT_FIELDS = ['url','previewUrl','originalUrl','assetId','path','localPath','sha256','name','mime','size','width','height','duration','thumbnail','outputs','previewError','generation','generationId','_taskId','_uploading','_blankUpload','workflowTaskId','workflowTaskStatus','status','error','pollError','progress','submittedAt','completedAt','resultNotice']

function compatible(node, model) {
  const limits = model?.limits || model?.capabilitySpec?.inputs || model?.capabilitySpec?.inputs?.outputs
  const ratio = node.ratio, resolution = node.resolution
  if (limits?.ratios?.length && ratio && ratio !== 'auto' && !limits.ratios.includes(ratio)) return false
  if (limits?.resolutions?.length && resolution && resolution !== 'auto' && !limits.resolutions.includes(resolution)) return false
  const count = Number(node.cnt ?? node.count ?? 1)
  const max = Number(limits?.counts?.max ?? limits?.count?.max ?? 1), min = Number(limits?.counts?.min ?? limits?.count?.min ?? 1)
  return !Number.isFinite(count) || (count >= min && count <= max)
}

// Returns only the delta to persist. `mode:"update"` mutates model fields in
// place; `mode:"copy"` returns new nodes/links and never mutates the input.
export function computeCanvasModelChange({nodes=[],links=[],groups=[],workflowRef,revision,expectedRevision,targetModel,candidateRef,modelRef,nodeRefs,mode='update',changeId,dx=96,dy=0}={}) {
  if(!['update','copy'].includes(mode))throw fail('模型修改模式无效','CANVAS_MODEL_MODE_INVALID',400)
  const groupRef=workflowRef||targetModel?.workflowRef
  if(!groupRef)throw fail('缺少工作流引用','CANVAS_WORKFLOW_REF_REQUIRED',400)
  if(!changeId)throw fail('缺少幂等变更编号','CANVAS_CHANGE_ID_REQUIRED',400)
  if(expectedRevision!==undefined&&revision!==undefined&&Number(expectedRevision)!==Number(revision))throw fail('画布版本已变化，请回读后再修改','CANVAS_REVISION_CONFLICT',409)
  const modelId=String(targetModel?.id||modelRef||'')
  if(!modelId)throw fail('缺少已核对的目标模型','CANVAS_MODEL_REQUIRED',400)
  if(targetModel?.capabilities&&!targetModel.capabilities.includes('image-to-image')&&!targetModel.capabilities.includes('text-to-image'))throw fail('目标模型不支持图片生成','CANVAS_MODEL_INCOMPATIBLE',422)
  const groupNodes=nodes.filter(node=>node?.groupId===groupRef)
  if(!groupNodes.length)throw fail('找不到指定工作流','CANVAS_WORKFLOW_MISSING',404)
  if(groupNodes.some(node=>ACTIVE.has(node.status)||ACTIVE.has(node.workflowTaskStatus)||node._running||node.loading||node._uploading))throw fail('该工作流正在运行，整组未修改','CANVAS_WORKFLOW_RUNNING',409)
  const prompts=groupNodes.filter(node=>node.outputKind!=='video' && (node.workflowKind==='image_prompt'||node.kind==='image_prompt'))
  if(!prompts.length)throw fail('工作流没有可换模的图片提示词','CANVAS_PROMPTS_MISSING',422)
  let targets=prompts
  if(nodeRefs!==undefined){
    if(!Array.isArray(nodeRefs)||!nodeRefs.length)throw fail('nodeRefs 必须是非空节点引用数组','CANVAS_NODE_REFS_INVALID',400)
    const wanted=new Set(nodeRefs.map(String)),selected=prompts.filter(node=>wanted.has(node.id)||wanted.has(node.workflowStage))
    if(selected.length!==wanted.size)throw fail('部分目标不存在或不是图片提示词','CANVAS_NODE_REFS_INVALID',422)
    targets=selected
  }
  const selectedPrompts=new Set(targets.map(n=>n.id))
  const incompatible=targets.filter(node=>{
    const refs=Math.max(Number(node.requiredImages)||0,links.filter(l=>l.to===node.id&&(l.kind==='ref'||l.role==='reference_image')).length)
    const features=targetModel?.limits?.features || targetModel?.capabilities
    return !compatible(node,targetModel) || (features && !features.includes(refs?'image-to-image':'text-to-image')) || refs>Number(targetModel?.limits?.maxReferenceImages??Infinity)
  })
  if(incompatible.length)throw fail(`目标模型与节点参数不兼容：${incompatible.map(node=>node.title||node.id).join('、')}`,'CANVAS_MODEL_INCOMPATIBLE',422)
  if(mode==='update'){
    const selected=new Set(targets.map(node=>node.id)),updatedNodes=nodes.map(node=>selected.has(node.id)?{...copy(node),modelId,modelName:targetModel?.label||targetModel?.modelName||copy(node).modelName}:node)
    return {changeId,workflowRef:groupRef,mode,changed:(targets.length>0),updatedNodes,updatedLinks:copy(links),removedNodeIds:[],addedNodes:[],newGroup:null,updatedNodeIds:[...selected]}
  }
  const selected=new Set(groupNodes.map(node=>node.id)),newGroupId=`${groupRef}_copy_${String(changeId).replace(/[^A-Za-z0-9_-]/g,'')}`
  if(nodes.some(node=>node.groupId===newGroupId))return {changeId,workflowRef:groupRef,mode,changed:false,duplicate:true,updatedNodes:copy(nodes),updatedLinks:copy(links),removedNodeIds:[],addedNodes:[],newGroup:null,updatedNodeIds:[]}
  const idMap=new Map([...selected].map(id=>[id,`${newGroupId}_${id.startsWith(groupRef+'_')?id.slice(groupRef.length+1):id}`]))
  if(new Set(idMap.values()).size!==selected.size)throw fail('副本节点编号冲突','CANVAS_NODE_REFS_INVALID')
  const originalGroup=groups.find(group=>group.id===groupRef)||{id:groupRef,title:'',createdAt:Date.now()}
  const addedNodes=[]
  for(const node of groupNodes){
    const next={...copy(node),id:idMap.get(node.id),groupId:newGroupId,cx:Number(node.cx||0)+dx,cy:Number(node.cy||0)+dy}
    for(const field of ['_taskId','workflowTaskId','workflowTaskStatus','generation','generationId','generationError','error','pollError','status','progress','submittedAt','completedAt','resultNotice','_running','_uploading','_blankUpload'])delete next[field]
    if(selectedPrompts.has(node.id)){next.modelId=modelId;next.modelName=targetModel?.label||targetModel?.modelName||next.modelName}
    if(next.workflowKind==='image_output'||next.kind==='image_output'){
      for(const field of [...OUTPUT_FIELDS,'_imageId','_assetId','_req','provenance','generationParams','_objectUrl','_userBound'])delete next[field]
      Object.assign(next,{kind:'media',mediaType:'image',_blankUpload:true,_source:'blank-upload',loading:false,error:''})
    }
    addedNodes.push(next)
  }
  const addedLinks=[]
  for(const link of links){
    if(!idMap.has(link.from)||!idMap.has(link.to))continue
    addedLinks.push({...copy(link),id:`${link.id||`${link.from}→${link.to}`}@${newGroupId}`.replace(groupRef,newGroupId),from:idMap.get(link.from),to:idMap.get(link.to)})
  }
  return {changeId,workflowRef:groupRef,mode,changed:true,duplicate:false,updatedNodes:[...copy(nodes),...addedNodes],updatedLinks:[...copy(links),...addedLinks],removedNodeIds:[],addedNodes,newGroup:{...copy(originalGroup),id:newGroupId,title:`${originalGroup.title||'工作流'} · 副本`,sourceWorkflowRef:groupRef,createdAt:Date.now()},updatedNodeIds:targets.map(n=>idMap.get(n.id)),idMap:Object.fromEntries(idMap)}
}

export const applyCanvasModelChange = computeCanvasModelChange
