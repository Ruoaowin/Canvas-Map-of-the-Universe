// Program-owned delivery reconciliation. Request links are explicit and scoped;
// age, completion time and numbering are never evidence of ownership.
const ACTIVE=new Set(['queued','pending','submitting','processing','running'])
export function buildDeliveryReceipt({requestRef,revision=1,targets=[],tasks=[],displayed=[],available=()=>true}={}) {
  if(typeof requestRef!=='string'||!requestRef)throw Object.assign(new Error('缺少请求标识'),{code:'DELIVERY_REQUEST_REQUIRED'})
  const linked=new Map()
  for(const task of tasks||[]){
    const owner=task?.delivery?.requestRef||task?.requestRef
    if(owner!==requestRef)continue
    if(task.delivery?.revision!==undefined&&Number(task.delivery.revision)!==Number(revision))continue
    if(Number(task.delivery?.scopeRevision??revision)>Number(revision))continue
    linked.set(task.id,task)
  }
  const shown=new Set(displayed||[]),rows=[],seen=new Set()
  let expected=0,verified=0
  for(const target of targets||[]){
    const want=Math.max(0,Number(target.expected)||0);expected+=want
    const bound=[...linked.values()].filter(task=>task.targetRef===target.id||(task.targetRefs||[]).includes(target.id)||target.taskRefs?.includes(task.id))
    const outputs=[]
    for(const task of bound){
      if(task.status!=='completed')continue
      for(const output of task.outputs||[]){
        if(output?.preview===true||output?.role==='reference')continue
        const id=String(output?.assetId||output?.id||''),identity=id?`${task.kind||'media'}:${id}`:''
        if(!identity||seen.has(identity))continue
        seen.add(identity)
        if(outputs.length>=want)continue
        let state='ready';try{state=typeof available==='function'?available(output,task):available}catch{state='error'}
        if(state===false||state==='missing'||state==='error'){continue}
        outputs.push({id,outputId:output.id,assetId:output.assetId||output.id,taskRef:task.id,displayState:shown.has(id)?'displayed':'unrecorded',readable:true})
      }
    }
    verified+=outputs.length
    const statuses=bound.map(task=>task.status),missing=want-outputs.length
    const state=missing===0?'fulfilled':statuses.some(status=>ACTIVE.has(status))?'running':statuses.some(status=>status==='confirmation_required'||status==='awaiting_confirmation')?'pending':statuses.some(status=>status==='failed')?'failed':statuses.some(status=>status==='cancelled')?'cancelled':bound.length?'missing':'unlinked'
    rows.push({targetRef:target.id,expected:want,available:outputs.length,missing,state,outputs})
  }
  const executionState=rows.every(row=>row.state==='fulfilled')?'completed':rows.some(row=>row.state==='running')?'running':rows.some(row=>row.state==='pending')?'pending':rows.some(row=>row.state==='failed')?'partial':verified?'partial':rows.some(row=>row.state==='missing')?'partial':'no_verified_delivery'
  return {requestRef,revision,taskRefs:[...linked.keys()],executionState,expected,verifiedOutputs:rows.flatMap(row=>row.outputs),missingTargets:rows.filter(row=>row.missing>0).map(({outputs,...row})=>row),displayState:rows.flatMap(row=>row.outputs).every(row=>row.displayState==='displayed')&&rows.every(row=>row.missing===0)?'displayed':'not_fully_displayed',errorCode:rows.find(row=>row.state==='failed')?'TASK_FAILED':''}
}

export function renderDeliveryReceipt(receipt) {
  const count=receipt.verifiedOutputs?.length||0
  if(receipt.executionState==='completed'){
    const uncounted=receipt.verifiedOutputs?.filter(output=>output.displayState!=='displayed').length||0
    return uncounted?`已核实本次生成的 ${count} 张图片；其中 ${uncounted} 张等待界面展示确认。`:`已找到本次生成的 ${count} 张图片，已展示，未重复生成。`
  }
  if(receipt.executionState==='running')return `已核实本次 ${receipt.expected} 张中 ${count} 张可用结果，其余任务仍在进行。`
  if(receipt.executionState==='pending')return `本次计划仍待确认，尚未提交生成。`
  if(receipt.executionState==='no_verified_delivery')return `未查到属于本次请求的完成结果，不采用历史任务或其他编号代替。`
  const missing=(receipt.missingTargets||[]).reduce((sum,row)=>sum+row.missing,0)
  return `本次 ${receipt.expected} 张中已核实 ${count} 张，仍缺 ${missing} 张；缺失目标未自动重做。`
}
