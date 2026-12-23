// Program-owned delivery reconciliation. Request links are explicit and scoped;
// age, completion time and numbering are never evidence of ownership.
const ACTIVE=new Set(['queued','pending','submitting','processing','running'])
export function buildDeliveryReceipt({requestRef,revision=1,targets=[],tasks=[],displayed=[],available=()=>true}={}) {
  if(typeof requestRef!=='string'||!requestRef)throw Object.assign(new Error('缺少请求标识'),{code:'DELIVERY_REQUEST_REQUIRED'})
  const linked=new Map()
  for(const task of tasks||[]){
    const owner=task?.delivery?.requestRef||task?.requestRef
    if(owner!==requestRef || !task.id)continue
    if(task.delivery?.revision!==undefined&&Number(task.delivery.revision)!==Number(revision))continue
    if(Number(task.delivery?.scopeRevision??revision)>Number(revision))continue
    linked.set(task.id,task)
  }
  const shown=new Set(displayed||[]),rows=[],seen=new Set()
  let expected=0,verified=0
  for(const target of targets||[]){
    const want=Number(target.expected)
    if(!target.id || !Number.isSafeInteger(want) || want<=0)continue
    expected+=want
    const bound=[...linked.values()].filter(task=>(task.delivery?.targetRef??task.targetRef)===target.id||(task.targetRefs||[]).includes(target.id)||target.taskRefs?.includes(task.id))
    const outputs=[]
    for(const task of bound){
      if(task.status!=='completed')continue
      for(const output of task.outputs||[]){
        if(output?.preview===true||output?.role==='reference')continue
        const id=String(output?.assetId||output?.id||''),identity=id?`${task.kind||'media'}:${id}`:''
        if(!identity||seen.has(identity))continue
        if(outputs.length>=want)continue
        let state='ready';try{state=typeof available==='function'?available(output,task):available}catch{state='error'}
        if(state!==true && state!=='ready')continue
        seen.add(identity)
        outputs.push({id,outputId:output.id,assetId:output.assetId||output.id,taskRef:task.id,displayState:shown.has(id)?'displayed':'unrecorded',readable:true})
      }
    }
    verified+=outputs.length
    const statuses=bound.map(task=>task.status),missing=want-outputs.length
    const state=missing===0?'fulfilled':statuses.some(status=>ACTIVE.has(status))?'running':statuses.some(status=>status==='confirmation_required'||status==='awaiting_confirmation')?'pending':statuses.some(status=>status==='failed')?'failed':statuses.some(status=>status==='cancelled')?'cancelled':bound.length?'missing':'unlinked'
    rows.push({targetRef:target.id,expected:want,available:outputs.length,missing,state,outputs})
  }
  const executionState=expected>0 && verified===expected && rows.every(row=>row.state==='fulfilled')?'completed':rows.some(row=>row.state==='running')?'running':rows.some(row=>row.state==='pending')?'pending':rows.some(row=>row.state==='failed')?'partial':verified?'partial':rows.some(row=>row.state==='missing')?'partial':'no_verified_delivery'
  return {requestRef,revision,taskRefs:[...linked.keys()],executionState,expected,verifiedOutputs:rows.flatMap(row=>row.outputs),missingTargets:rows.filter(row=>row.missing>0).map(({outputs,...row})=>row),displayState:executionState==='completed' && rows.every(row=>row.outputs.every(o=>o.displayState==='displayed'))?'displayed':'not_fully_displayed',errorCode:rows.find(row=>row.state==='failed')?'TASK_FAILED':''}
}

export function renderDeliveryReceipt(receipt) {
  const count=receipt.verifiedOutputs?.length||0
  if(receipt.executionState==='completed' && count>0 && count===receipt.expected){
    const uncounted=receipt.verifiedOutputs?.filter(output=>output.displayState!=='displayed').length||0
    const unit=receipt.kind==='media'?'项媒体结果':'张图片'
    return uncounted?`已核实本次生成的 ${count} ${unit}；其中 ${uncounted} 项等待界面展示确认。`:`已找到本次生成的 ${count} ${unit}，已展示，未重复生成。`
  }
  if(receipt.executionState==='running')return `预计 ${receipt.expected} 项，已核实 ${count} 项，部分任务仍在进行。`
  if(receipt.executionState==='pending')return `本次计划仍待确认，尚未提交生成。`
  if(receipt.executionState==='no_verified_delivery')return `未查到属于本次请求的完成结果，不采用历史任务或其他编号代替。`
  const missing=(receipt.missingTargets||[]).reduce((sum,row)=>sum+row.missing,0)
  return `本次 ${receipt.expected} 项中已核实 ${count} 项，仍缺 ${missing} 项；缺失目标未自动重做。`
}

// Callers supply only server-resolved tasks from the selected, visible request.
export async function reconcileDelivery(context, rows, {assets,upstream,signal}) {
  const linked=rows.filter(t=>t?.delivery?.requestRef===context.requestRef && Number(t.delivery.revision)===Number(context.revision))
  const targets=new Map(), ready=new Set()
  for(const task of linked){
    const id=task.delivery.targetRef
    if(id)targets.set(id,{id,expected:Number(task.parameters?.count)||1})
    if(task.status!=='completed')continue
    for(const output of task.outputs||[]){
      const assetId=output.assetId||output.id, asset=assets.get(assetId)
      if(!asset?.sha256 || asset.kind!==task.kind || output.preview || output.role==='reference')continue
      try {
        if(task.kind==='image')await upstream.readMedia({assetId,expectedOriginalSha256:asset.sha256},signal,'image')
        else { const {open}=await import('node:fs/promises');const handle=await open(assets.locate(asset).path,'r');try{if((await handle.stat()).size!==asset.size)continue}finally{await handle.close()} }
        ready.add(output)
      } catch {signal?.throwIfAborted()}
    }
  }
  const receipt=buildDeliveryReceipt({...context,targets:[...targets.values()],tasks:linked,available:o=>ready.has(o)})
  return {...receipt,kind:linked.every(t=>t.kind==='image')?'image':'media'}
}

// Last-resort assertion guard, not a classifier for user intent. Check both
// the main answer and any replacement prose returned by the reviewer.
export function claimsDelivery(text){
  if(/(?:已(?:经)?|成功)(?:为[您你])?(?:生成|完成|交付|制作|输出)(?:了)?\s*(?:全部|所有|共)?\s*[\d一二三四五六七八九十百]+\s*(?:张|幅|段|份|个)|(?:图|图片|视频|成品)(?:都|已经|已)?(?:做好了|生成好了|出好了)/u.test(String(text||'')))return true
  return /(?:已(?:经)?(?:全部|成功|为你|为您|实际|经|顺利|生成|制作|输出|交付|完成|返回|展示|找到|保存|提交|创建){1,5}.{0,34}(?:图片|图像|成图|视频|张|份|附件|作品|图稿|结果)|(?:图像|图片|成图|视频|图稿|作品|生成任务|结果).{0,24}(?:已(?:经)?.{0,10}(?:生成|完成|展示|交付|提交|保存)|生成完毕|编号(?:为|是|[:：])?\s*\d)|(?:generated|delivered|created)\s+(?:all\s+)?\d+\s+(?:images|videos)|(?:images|videos)\s+(?:have been |are )?(?:generated|ready|completed))/iu.test(String(text||''))
}
