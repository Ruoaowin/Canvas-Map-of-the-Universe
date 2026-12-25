import {readFile} from 'node:fs/promises'
import {check,digest,hash,safeJson,uid,allowed} from './contracts.mjs'
import {verifyMaster} from './instances.mjs'

const token=s=>typeof s==='string'&&/^[\w.:-]{1,96}$/.test(s)&&!['__proto__','constructor','prototype'].includes(s)
const pending='confirmation_required'
const scopeId=({projectId,nodeId,bundleId,bundleVersion})=>digest([projectId,nodeId,bundleId,bundleVersion])
const snapshot=p=>digest([p.state,p.bindings,p.sourceRefs,p.bundleVersion])
const terminal=['bound','rejected','regenerate','cancelled','failed','unknown']
function parseDraft(buffer,sha){
  check(buffer.length<=256*1024,'LIMIT_EXCEEDED')
  const doc=JSON.parse(buffer.toString('utf8'));safeJson(doc)
  check(typeof doc.schema==='string'&&/^[a-z][\w.-]*\.generation\/1$/.test(doc.schema)&&doc.status==='draft'&&doc.productionReady===false,'NOT_MEDIA_DRAFT')
  check(doc.sourceSha256===sha,'INPUT_CHANGED')
  check(Array.isArray(doc.tasks)&&doc.tasks.length>0&&doc.tasks.length<=24,'INVALID_DRAFT')
  const seen=new Set()
  return doc.tasks.map(t=>{
    check(token(t?.key)&&!seen.has(t.key)&&typeof t.title==='string'&&t.title.trim()&&t.title.length<=120&&typeof t.prompt==='string'&&t.prompt.trim()&&t.prompt.length<=32000,'INVALID_DRAFT')
    check(t.feature==='image-to-image'&&t.count===1&&t.background==='transparent'&&t.output_format==='png'&&t.acceptSvg===false&&token(t.ratio)&&token(t.resolution),'INVALID_DRAFT')
    seen.add(t.key)
    return {key:t.key,title:t.title,prompt:t.prompt,ratio:t.ratio,resolution:t.resolution,count:1}
  })
}

export function createPluginMedia({db,ledger,assets,tasks,routes,active,nodeFor,definition,config}){
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_media(id TEXT PRIMARY KEY,scope TEXT,body TEXT);
    CREATE INDEX IF NOT EXISTS media_scope ON plugin_media(scope);`)
  const save=x=>{db.prepare('INSERT OR REPLACE INTO plugin_media VALUES(?,?,?)').run(x.id,x.scopeKey,JSON.stringify(x));return x}
  const all=scope=>db.prepare('SELECT body FROM plugin_media WHERE scope=? ORDER BY rowid').all(scope).map(row=>JSON.parse(row.body))
  const find=(scope,id)=>{check(token(id));const x=db.prepare('SELECT body FROM plugin_media WHERE scope=? AND id=?').get(scope,id);check(x,'NOT_FOUND');return JSON.parse(x.body)}
  const inflight=new Map()
  const matches=(a,b)=>a.metadataRef===b.metadataRef&&a.key===b.key
  const latest=(x,rows)=>!rows.some(y=>matches(x,y)&&y.attempt>x.attempt)
  async function draft(scope,node,b,metadataRef){
    const p=node.plugin,assetRef=p.sourceRefs?.[0]||p.assetRefs[0]
    check(assetRef&&!assetRef.startsWith('pa_')&&p.assetRefs.includes(metadataRef),'SCOPE_DENIED')
    let entry,receipt
    for(const receiptId of [...p.receiptIds].reverse()){
      const candidate=await ledger.receipt(scope.projectId,{receiptId})
      entry=candidate?.artifacts.find(a=>a.ref===metadataRef)
      if(entry){receipt=candidate;break}
    }
    check(entry?.mime==='application/json'&&entry.role==='metadata'&&entry.parentRefs.includes(assetRef)&&receipt.nodeId===scope.nodeId&&receipt.bundleId===scope.bundleId&&receipt.bundleVersion===scope.bundleVersion&&receipt.bundleDigest===b.digest&&receipt.configRevision===config(b).configRevision,'SCOPE_DENIED')
    check(receipt.inputStateDigest===digest(p.state),'INPUT_CHANGED')
    const source=await ledger.resolve(scope.projectId,assetRef)
    const items=parseDraft(await ledger.read(scope.projectId,metadataRef),source.sha256)
    return {assetRef,sourceSha256:source.sha256,metadataRef,items}
  }
  const corrected=(prompt,note)=>note?`${prompt}\n本次修正要求（仅适用于此项）：${note}`:prompt
  async function create(scope,node,b,d,item,modelId,prior,correction=''){
    check(typeof correction==='string'&&correction.length<=800,'INVALID_ARGUMENT')
    item={...item,correction,prompt:corrected(item.prompt,correction)}
    const quote=await routes.quote(modelId,item)
    check(quote.route.eligible&&quote.route.modelId===modelId,'MODEL_UNSUPPORTED')
    const scopeKey=scopeId(scope),attempt=(prior?.attempt||0)+1
    const id='pm_'+digest([scopeKey,d.metadataRef,scope.revision,d.sourceSha256,item,modelId,attempt])
    const pluginMedia={scopeKey,routeDigest:quote.route.routeDigest,modelId,sourceSha256:d.sourceSha256}
    const task=await tasks.create('image',{idempotencyKey:id,modelId,title:item.title,prompt:item.prompt,
      referenceImages:[{assetId:d.assetRef,expectedOriginalSha256:d.sourceSha256,role:'reference'}],ratio:item.ratio,resolution:item.resolution,count:1,background:'transparent',output_format:'png',acceptSvg:false},
      {canvas:true,pluginMedia})
    check(task.id===id&&task.pluginMedia?.scopeKey===scopeKey&&task.status===pending&&`desktop:${task.selection.modelId}`===modelId&&task.feature==='image-to-image'&&task.parameters.background==='transparent'&&task.parameters.count===1&&task.references.length===1&&task.references[0].assetId===d.assetRef,'TASK_CHANGED')
    return save({...item,...scope,id,scopeKey,attempt,modelId,model:quote.route.label,quoteDigest:quote.quoteDigest,estimate:quote.estimate,
      assetRef:d.assetRef,sourceSha256:d.sourceSha256,metadataRef:d.metadataRef,routeDigest:quote.route.routeDigest,
      receiptCount:node.plugin.receiptIds.length,previousMaster:node.plugin.masters?.find(m=>m.key===item.key)?.ref||null,
      generation:b.generation,bundleDigest:b.digest,stateDigest:snapshot(node.plugin),status:pending,progress:0})
  }
  async function assertCurrent(x){
    const b=active(x.bundleId,x.bundleVersion,x.generation)
    const {node}=await nodeFor(x)
    // Other approved outputs may append receipts, but edits to the node may not
    // silently reuse an old cost authorization, even after editing back.
    const added=node.plugin.receiptIds.slice(x.receiptCount)
    check(node.plugin.nodeRevision===x.nodeRevision+added.length,'REVISION_CONFLICT')
    for(const receiptId of added){
      const receipt=await ledger.receipt(x.projectId,{receiptId})
      check(receipt?.output?.master?.metadataRef===x.metadataRef,'INPUT_CHANGED')
    }
    check((node.plugin.masters?.find(m=>m.key===x.key)?.ref||null)===x.previousMaster,'INPUT_CHANGED')
    check(snapshot(node.plugin)===x.stateDigest&&b.digest===x.bundleDigest,'INPUT_CHANGED')
    const d=await draft(x,node,b,x.metadataRef),item=d.items.find(t=>t.key===x.key)
    check(item&&d.sourceSha256===x.sourceSha256&&d.assetRef===x.assetRef&&corrected(item.prompt,x.correction)===x.prompt,'INPUT_CHANGED')
    const q=await routes.quote(x.modelId,item)
    check(q.route.eligible&&q.route.routeDigest===x.routeDigest&&q.quoteDigest===x.quoteDigest,'QUOTE_CHANGED')
    active(x.bundleId,x.bundleVersion,x.generation)
  }
  async function original(x){
    const task=tasks.get(x.id),asset=assets.get(x.outputId)
    check(asset?.kind==='image'&&task?.pluginMedia?.scopeKey===x.scopeKey&&task.outputs?.length===1&&task.outputs[0].id===asset.id&&`desktop:${task.selection.modelId}`===x.modelId,'SCOPE_DENIED')
    const buf=await readFile(assets.locate(asset).path)
    check((!asset.sha256||hash(buf)===asset.sha256)&&(!x.outputSha256||hash(buf)===x.outputSha256),'INPUT_CHANGED')
    return buf
  }
  async function refresh(x){
    if(terminal.includes(x.status)||x.status==='reviewing'||inflight.has(x.id))return x
    const task=await tasks.statusPlugin(x.id,x.scopeKey)
    check(task.pluginMedia.scopeKey===x.scopeKey,'SCOPE_DENIED')
    x.progress=task.progress||0;x.status=task.status
    if(task.error)x.error=task.error.code||'GENERATION_FAILED'
    if(task.submission?.outcome==='unknown'||task.submission?.state==='unknown')x.status='unknown'
    if(x.status==='completed'){
      try{
        x.outputId=task.outputs?.[0]?.id
        const bytes=await original(x);x.outputSha256=hash(bytes)
        x.alpha=await verifyMaster(bytes)
        x.status=x.alpha.alphaPass?'reviewing':'regenerate'
        x.outputRef='pmout_'+x.id
      }catch(e){x.status='regenerate';x.error=e.code||'INVALID_PNG'}
    }
    return save(x)
  }
  function view(x,rows){
    const task=tasks.get(x.id);check(task?.pluginMedia?.scopeKey===x.scopeKey,'NOT_FOUND')
    const data=tasks.view(task)
    return {...x,latest:latest(x,rows),task:{...data,outputs:[],submission:null,error:x.error?{code:x.error,message:x.error}:undefined},actualCost:task.cost??null}
  }
  async function call(r,local={}){
    const {method,params:p={},bundleId,bundleVersion,projectId,nodeId}=r
    safeJson(p);const b=active(bundleId,bundleVersion)
    const {node,revision,nodeRevision}=await nodeFor(r,method!=='media.get'&&method!=='media.capabilities')
    definition(b,node);allowed(b,'assets.readSelected');allowed(b,'artifacts.createInProject');allowed(b,'jobs.local')
    check(node.plugin.bundleVersion===bundleVersion,'STATE_INCOMPATIBLE')
    const scope={projectId,nodeId,bundleId,bundleVersion,revision,nodeRevision},s=scopeId(scope)
    if(method==='media.capabilities')return {items:await routes.list()}
    if(method==='media.draft')return draft(scope,node,b,p.metadataRef)
    const rows=all(s)
    if(method==='media.get'){
      const selected=p.id?[find(s,p.id)]:rows
      const items=[];for(const x of selected)items.push(view(await refresh(x),rows))
      return {items}
    }
    if(method==='media.prepare'){
      const d=await draft(scope,node,b,p.metadataRef)
      check(Array.isArray(p.keys)&&p.keys.length>0&&p.keys.length<=24&&new Set(p.keys).size===p.keys.length&&p.keys.every(k=>d.items.some(i=>i.key===k)))
      const items=[]
      for(const key of p.keys){
        const prior=rows.find(x=>matches(x,{key,metadataRef:p.metadataRef})&&latest(x,rows))
        if(prior){check(prior.modelId===p.modelId,'TASK_CHANGED');items.push(view(await refresh(prior),rows));continue}
        items.push(view(await create(scope,node,b,d,d.items.find(i=>i.key===key),p.modelId),rows))
      }
      return {items}
    }
    const x=await refresh(find(s,p.id));check(latest(x,rows),'STALE_HANDLE')
    if(method==='media.confirm'){
      check(x.status===pending&&!inflight.has(x.id)&&typeof local.confirmFee==='function','PERMISSION_DENIED')
      await assertCurrent(x)
      check(await local.confirmFee(view(x,rows))===true,'USER_CANCELLED')
      await assertCurrent(x)
      x.status='queued';save(x)
      const task=Promise.resolve().then(()=>tasks.confirmPlugin(x.id,x.scopeKey,async()=>{check(find(s,x.id).status==='queued','CANCELLED');await assertCurrent(x)}))
        .catch(e=>{const current=find(s,x.id);if(current.status==='queued')save({...current,status:tasks.get(x.id)?.status===pending?pending:'unknown',error:e.code||'SUBMISSION_UNKNOWN'})})
        .finally(()=>inflight.delete(x.id))
      inflight.set(x.id,task);return view(x,rows)
    }
    if(method==='media.cancel'){
      check([pending,'queued'].includes(x.status),'TASK_CHANGED')
      const result=await tasks.cancelPlugin(x.id,s);check(result.status==='cancelled','TASK_CHANGED');x.status='cancelled'
    }else if(method==='media.reject'){
      check(x.status==='reviewing','TASK_CHANGED');x.status='rejected'
    }else if(method==='media.retry'){
      check(['failed','regenerate','rejected','cancelled'].includes(x.status),'TASK_CHANGED')
      const d=await draft(scope,node,b,x.metadataRef)
      return view(await create(scope,node,b,d,d.items.find(i=>i.key===x.key),p.modelId||x.modelId,x,p.correction??x.correction),rows)
    }else if(method==='media.bindOutput'){
      check(x.status==='reviewing'&&x.alpha?.alphaPass&&snapshot(node.plugin)===x.stateDigest&&x.bundleDigest===b.digest,'INPUT_CHANGED')
      check((node.plugin.masters?.find(m=>m.key===x.key)?.ref||null)===x.previousMaster,'INPUT_CHANGED')
      await draft(scope,node,b,x.metadataRef)
      const buffer=await original(x)
      const master={key:x.key,taskId:x.id,modelId:x.modelId,sourceSha256:x.sourceSha256,assetRef:x.assetRef,metadataRef:x.metadataRef,sha256:x.outputSha256,attempt:x.attempt,estimate:x.estimate,version:bundleVersion}
      const result=await ledger.commit({...scope,jobId:x.id,requestId:r.requestId,reviewIds:[uid()],output:{master},master,
        stages:[{stageRef:uid(),role:'reference',preview:false,buffer,mime:'image/png',sha256:x.outputSha256,parentRefs:[x.assetRef,x.metadataRef]}]})
      save({...x,status:'bound',outputRef:result.receipt.artifacts[0].ref});return {...result,nodeRevision:result.node.plugin.nodeRevision}
    }else check(false,'PERMISSION_DENIED')
    return view(save(x),rows)
  }
  async function preview(projectId,ref){
    const row=db.prepare('SELECT body FROM plugin_media WHERE id=?').get(ref.slice(6));check(row,'NOT_FOUND')
    const x=JSON.parse(row.body);check(x.projectId===projectId&&x.outputRef===ref&&x.alpha,'NOT_FOUND')
    await nodeFor(x);return original(x)
  }
  function context(scope){
    const rows=all(scopeId(scope))
    return rows.filter(x=>latest(x,rows)).slice(-24).map(x=>({key:x.key,title:x.title,status:x.status,attempt:x.attempt,alphaPass:x.alpha?.alphaPass,error:x.error,model:x.model,visualReview:x.status==='bound'?'accepted':x.status==='rejected'?'rejected':'unconfirmed'}))
  }
  return {call,preview,context,busy:()=>inflight.size>0,close:()=>Promise.allSettled([...inflight.values()])}
}
