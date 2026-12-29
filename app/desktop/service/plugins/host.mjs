import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {mkdir} from 'node:fs/promises'
import {createPackages} from './packages.mjs'
import {createLedger} from './ledger.mjs'
import {runWorker} from './runner.mjs'
import {createWorkBridge} from './work-bridge.mjs'
import {createStudioTools} from './studio-tools.mjs'
import {createWorkspace} from './workspace.mjs'
import {createVision} from './vision.mjs'
import {createKnowledge} from './knowledge.mjs'
import {createPluginMedia} from './media.mjs'
import {createMediaRoutes} from './media-routes.mjs'
import {allowed,check,checkAnnotations,digest,hash,mapPrevious,object,publicTool,safeJson,stateSource,uid,usable,validate} from './contracts.mjs'

const terminal=new Set(['succeeded','failed','cancelled','stale'])
const now=()=>new Date().toISOString()
const nodeIn=(project,id)=>project.document.nodes.find(n=>n.kind==='plugin'&&n.id===id)
const shortId=s=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(s)&&s!=='.'&&s!=='..'
const sameRevision=(a,b)=>check(a===b,'REVISION_CONFLICT','项目已更新，请刷新后重试',{currentRevision:b})
const scoped=(r,job)=>job && job.projectId===r.projectId && job.bundleId===r.bundleId && job.nodeId===r.nodeId
const jobView=j=>({jobId:j.jobId,state:j.state,attempt:j.attempt,revision:j.resultRevision??j.revision,progress:j.progress,
  step:j.step,message:j.message,command:j.command,checkpointRef:j.checkpointRef,reviewId:j.review?.reviewId,receiptId:j.receiptId,
  updatedAt:j.updatedAt,errorCode:j.errorCode,output:j.output,leases:j.leases})
const errors={
  SCOPE_DENIED:'当前项目或节点未授权该操作',PERMISSION_DENIED:'插件未获得所需权限',BUNDLE_DISABLED:'插件未启用',
  INPUT_CHANGED:'素材、配置或标注已经变化',STALE_HANDLE:'旧调用已失效，请重新打开',REVIEW_STALE:'确认依据已变化',
  BUNDLE_BUSY:'请等待当前作业安全结束',SCHEMA_INVALID:'数据不符合声明',NOT_FOUND:'未找到对应记录',
  REQUEST_ID_CONFLICT:'同一请求号已用于不同参数',WORKER_FAILED:'处理器未完成，请核对输入和标注',
}
export function failure(requestId,e){
  const code=/^[A-Z][A-Z0-9_]{1,63}$/.test(e?.code||'')?e.code:'HOST_ERROR'
  return {ok:false,requestId,error:{code,message:errors[code]||code,retryable:['BUNDLE_BUSY','HOST_BUSY','QUEUE_FULL'].includes(code),details:e?.details}}
}

// One authority per desktop profile. Package versions never carry user state.
export async function createPluginHost({dir,projects,assets,userId='desktop',trust=[],workerPath,appVersion,policies=[],psAdapter,renderProof,allowUnsigned=false}){
  await mkdir(dir,{recursive:true})
  const ledger=createLedger({dir,projects,assets,userId})
  await ledger.recover()
  const db=new DatabaseSync(join(dir,'host.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, owner TEXT, body TEXT);
    CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, body TEXT);
    CREATE TABLE IF NOT EXISTS requests (key TEXT PRIMARY KEY, digest TEXT, result TEXT);
    CREATE TABLE IF NOT EXISTS stages (job TEXT, id TEXT, meta TEXT, data BLOB, PRIMARY KEY(job,id));
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, target TEXT, body TEXT);
    CREATE INDEX IF NOT EXISTS events_scope ON events(scope,target,seq);`)
  const running=new Map(),jobs=new Map(),sessions=new Map(),selections=new Map(),subscriptions=new Map(),draining=new Set()
  let closing=false,tail=Promise.resolve(),activeWrites=0
  function serial(fn){
    activeWrites++
    const result=tail.then(fn).finally(()=>{activeWrites--})
    tail=result.catch(()=>{})
    return result
  }
  const bundleJobs=id=>[...jobs.values()].filter(j=>j.bundleId===id&&!terminal.has(j.state))
  const packages=createPackages({dir,trust,allowUnsigned,canChange:id=>!studio.busy(id)&&!bundleJobs(id).some(j=>j.state!=='paused'||running.has(j.jobId))})
  const studio=createStudioTools({dir,ledger,policies,psAdapter,nodeFor,definition,active,saveNode})
  let media,vision,identity=async()=>userId
  const account=async()=>digest([userId,await identity()])
  const workspace=createWorkspace({db,ledger,nodeFor,active,definition,account})
  async function getSnapshot(r){
    check(r.accountId===await account(),'SCOPE_DENIED')
    const data=await workspace.snapshot(r)
    check(r.accountId===await account(),'SCOPE_DENIED')
    return data
  }
  const knowledge=createKnowledge({dir:join(dir,'knowledge'),getSnapshot})
  function attachMedia(deps){
    check(!media,'HOST_BUSY')
    if(deps.platform?.status)identity=async()=>{
      const status=await deps.platform.status()
      check(!status.connected||status.account?.id,'SCOPE_DENIED')
      return status.connected?'account:'+status.account.id:'local'
    }
    if(deps.upstream)vision=createVision({dir:join(dir,'vision'),models:deps.models,awareness:deps.awareness,upstream:deps.upstream,ledger,getSnapshot})
    media=createPluginMedia({db,ledger,assets,tasks:deps.tasks,routes:createMediaRoutes(deps),active,nodeFor,definition,config})
  }
  const enabled=()=>packages.list().filter(b=>b.state==='enabled'&&!draining.has(b.bundleId)).map(b=>packages.get(b.bundleId))
  function active(id,version,generation){
    const b=packages.get(id)
    check(b?.state==='enabled'&&!draining.has(id),'BUNDLE_DISABLED')
    check(version===b.manifest.version && (generation===undefined || generation===b.generation),'STALE_HANDLE')
    return b
  }
  function config(b){
    if(!b?.config?.schema)return {values:{},configRevision:0}
    const row=db.prepare('SELECT body FROM settings WHERE id=?').get(b.digest)
    return row?JSON.parse(row.body):{values:b.config.defaults,configRevision:1}
  }
  const liveConfig=b=>({...config(b),schema:b.config.schema})
  const summarize=rows=>rows.map(({id,title})=>({id,title}))
  function catalog(){
    return packages.list().map(row=>{
      const b=packages.get(row.bundleId)
      return {...row,name:b.manifest.name||row.bundleId,publisherId:b.manifest.publisherId,agents:summarize(b.agents),
        nodes:summarize(b.nodes),tools:summarize(b.tools),resources:b.resources,config:liveConfig(b)}
    })
  }
  function event(scope,id,type,b,payload,job){
    const item={apiVersion:'1.0',eventId:uid(),scope,id,type,at:now(),bundleId:b?.manifest?.bundleId||job?.bundleId||payload.bundleId,
      bundleVersion:b?.manifest?.version||job?.bundleVersion,generation:b?.generation??job?.generation,
      projectId:job?.projectId,nodeId:job?.nodeId,jobId:job?.jobId,requestId:job?.requestId,revision:job?.resultRevision??job?.revision,payload}
    const seq=Number(db.prepare('INSERT INTO events(scope,target,body) VALUES(?,?,?)').run(scope,id,JSON.stringify(item)).lastInsertRowid)
    if(seq%100===0)db.prepare("DELETE FROM events WHERE seq<=? OR json_extract(body,'$.at')<?").run(seq-10000,new Date(Date.now()-7*86400000).toISOString())
    return seq
  }
  function notify(j,type,payload){
    event('project',j.projectId,type,null,payload,j)
    return event('job',j.jobId,type,null,payload,j)
  }
  function persist(j){
    j.updatedAt=now();jobs.set(j.jobId,j)
    db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?)').run(j.jobId,userId,JSON.stringify(j))
  }
  function state(j,next,code){
    j.state=next;j.errorCode=code
    if(terminal.has(next)){
      db.prepare('DELETE FROM stages WHERE job=?').run(j.jobId)
      delete j.checkpoint;delete j.checkpointRef;delete j.decision
      if(j.review?.state==='pending')j.review.state='stale'
    }
    persist(j);notify(j,'job.state',{state:next,attempt:j.attempt,errorCode:code})
  }
  function interrupt(j,next,code){
    if(terminal.has(j.state))return
    check(j.state!=='committing','BUNDLE_BUSY')
    running.get(j.jobId)?.abort.abort()
    if(j.review?.state==='pending')j.review.state='stale'
    if(next==='paused'){delete j.review;delete j.decision}
    state(j,next,code)
  }
  function invalidate(id,reason){
    for(const [k,s] of sessions)if(s.bundleId===id)sessions.delete(k)
    for(const [k,s] of selections)if(s.bundleId===id)selections.delete(k)
    for(const j of bundleJobs(id))interrupt(j,'stale',reason)
  }
  function contributions(b){
    if(b?.state!=='enabled')return []
    return ['agents','tools','nodes','prompts','resources'].flatMap(kind=>b[kind].map(v=>`${b.manifest.bundleId}:${kind}:${v.id}`))
  }
  async function manage(method,p={}){
    check(!closing,'HOST_BUSY')
    return serial(async()=>{
      if(method==='bundles.list')return {items:catalog()}
      if(method==='bundles.inspect')return packages.inspect(p.buffer)
      const id=p.bundleId
      check(shortId(id))
      check(!studio.busy(id),'BUNDLE_BUSY')
      const prior=packages.get(id),before=contributions(prior)
      let result
      if(method==='bundles.install'||method==='bundles.upgrade'){
        const info=await packages.inspect(p.buffer)
        check(info.signatureValid||allowUnsigned===true,'SIGNATURE_INVALID');check(info.bundleId===id&&info.digest===p.digest,'CONTENT_MISMATCH')
        result=method==='bundles.install'?await packages.install(p.buffer,p.grants):await packages.upgrade(p.buffer,p.fromVersion,p.grants)
        invalidate(id,'STALE_HANDLE')
      }else if(method==='bundles.enable')result=await packages.enable(id,p.digest)
      else if(method==='bundles.disable'){
        const pending=bundleJobs(id)
        check(!pending.some(j=>j.state==='committing'),'BUNDLE_BUSY')
        draining.add(id)
        try{
          for(const j of pending)interrupt(j,p.mode!=='cancel'&&j.checkpoint?'paused':'cancelled')
          await Promise.allSettled(pending.map(j=>running.get(j.jobId)?.task))
          result=await packages.disable(id)
          for(const [k,s] of sessions)if(s.bundleId===id)sessions.delete(k)
          for(const [k,s] of selections)if(s.bundleId===id)selections.delete(k)
        }finally{draining.delete(id)}
      }else if(method==='bundles.uninstall'||method==='bundles.rollback'){
        result=method==='bundles.rollback'?await packages.rollback(id,p.expectedDigest):await packages.uninstall(id,p.expectedDigest)
        invalidate(id,'STALE_HANDLE')
      }else if(method==='config.update'){
        const b=packages.get(id);check(b?.config.schema,'NOT_FOUND')
        check(!bundleJobs(id).some(j=>j.state==='committing'),'BUNDLE_BUSY')
        const prev=config(b);sameRevision(p.expectedConfigRevision,prev.configRevision)
        validate(b.config.schema,p.values);safeJson(p.values,65536)
        result={values:p.values,configRevision:prev.configRevision+1}
        db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(b.digest,JSON.stringify(result));invalidate(id,'INPUT_CHANGED')
      }else check(false,'PERMISSION_DENIED')
      const current=packages.get(id),after=contributions(current)
      event('catalog','host','bundle.state',current||prior,{bundleId:id,state:result.state||'configured'})
      event('catalog','host','catalog.changed',current||prior,{bundleId:id,added:after.filter(k=>!before.includes(k)),removed:before.filter(k=>!after.includes(k))})
      return result
    })
  }

  function nodeCatalog(){
    return enabled().filter(b=>b.grants.includes('canvas.ownNode')).flatMap(b=>b.nodes.map(n=>({
      ...n,type:n.id,bundleId:b.manifest.bundleId,bundleVersion:b.manifest.version,publisherId:b.manifest.publisherId,
      stateVersion:b.manifest.stateVersion,defaults:config(b).values,generation:b.generation,available:true,grants:b.grants,
      agents:b.agents.filter(a=>a.nodeTypes.includes(n.id)),
      tools:b.tools.filter(t=>n.toolIds.includes(t.id)&&t.nodeTypes.includes(n.id)&&usable(b,t)).map(t=>publicTool(b,t)),
    })))
  }
  async function nodeFor(r,write=false){
    const project=await ledger.project(r.projectId),node=nodeIn(project,r.nodeId)
    check(node&&node.plugin.bundleId===r.bundleId,'NOT_FOUND')
    if(write)sameRevision(r.revision,project.revision)
    return {node,revision:project.revision,nodeRevision:node.plugin.nodeRevision}
  }
  function definition(b,node){
    allowed(b,'canvas.ownNode')
    const p=node.plugin,def=b.nodes.find(n=>n.id===p.type)
    check(def && p.publisherId===b.manifest.publisherId && b.manifest.stateVersion===p.stateVersion,'STATE_INCOMPATIBLE')
    validate(def.stateSchema,p.state)
    return def
  }
  async function saveNode(r,b,create){
    const p=r.params,old=create?null:(await nodeFor(r,true)).node
    const def=create?b.nodes.find(n=>n.id===p.type):definition(b,old)
    allowed(b,'canvas.ownNode');check(def,'NOT_FOUND')
    if(old){sameRevision(p.expectedNodeRevision,old.plugin.nodeRevision);check(p.stateVersion===old.plugin.stateVersion,'STATE_INCOMPATIBLE')}
    const selected=selections.get(p.selectionRef)
    if(p.selectionRef)check(selected && selected.projectId===r.projectId && selected.bundleId===r.bundleId && selected.expires>Date.now() && selected.generation===b.generation,'STALE_HANDLE')
    const refs=selected?.assets.map(a=>a.assetRef)??old?.plugin.assetRefs??[]
    const sourceRefs=selected?.assets.map(a=>a.assetRef)??old?.plugin.sourceRefs??refs.slice(0,1)
    const bindings=selected?.bindings??old?.plugin.bindings??sourceRefs.map((assetRef,i)=>({role:i?'reference':'source',assetRef}))
    const merged=[...new Set([...refs,...(old?.plugin.assetRefs||[])])]
    if(p.assetRefs)check(Array.isArray(p.assetRefs)&&p.assetRefs.every(ref=>merged.includes(ref)),'SCOPE_DENIED')
    const source=sourceRefs.length?await ledger.resolve(r.projectId,sourceRefs[0]):null
    if(selected)for(const asset of selected.assets)check((await ledger.resolve(r.projectId,asset.assetRef)).sha256===asset.sha256,'INPUT_CHANGED')
    const stateData=create ? p.state??def.initialState : p.state
    check(object(stateData),'SCHEMA_INVALID')
    const changed=!!old && (digest(sourceRefs)!==digest(old.plugin.sourceRefs??old.plugin.assetRefs.slice(0,1))||digest(stateSource(def,stateData))!==digest(stateSource(def,old.plugin.state)))
    const previewStale=!!old?.plugin.previewRef&&(changed||!!old?.plugin.previewStale)
    const derived=old?.plugin.previewRef&&!previewStale?await ledger.resolve(r.projectId,old.plugin.previewRef):null
    checkAnnotations(def,stateData,source,derived)
    const g=p.geometry||{cx:40,cy:40,cw:340,ch:260}
    if(create)check([g.cx,g.cy,g.cw,g.ch].every(Number.isFinite)&&g.cw>0&&g.ch>0&&g.cw<16384&&g.ch<16384)
    const node=old||{id:'pn_'+uid(),kind:'plugin',cx:g.cx,cy:g.cy,cw:g.cw,ch:g.ch}
    node.plugin={...old?.plugin,type:def.id,bundleId:r.bundleId,bundleVersion:r.bundleVersion,publisherId:b.manifest.publisherId,
      title:def.title,ports:def.ports,stateVersion:b.manifest.stateVersion,nodeRevision:old?.plugin.nodeRevision||1,
      state:stateData,assetRefs:merged,sourceRefs,bindings,previewStale}
    if(create&&p.chatThread){
      check(typeof p.chatThread==='string'&&p.chatThread.length<=512&&b.agents.some(a=>a.id===p.chatAgent&&a.nodeTypes.includes(def.id)),'SCOPE_DENIED')
      node.plugin.chatThread=p.chatThread;node.plugin.chatAgent=p.chatAgent
    }
    const data=await ledger.saveNode(r.projectId,r.revision,node,{create})
    const invalidatedReviewIds=[]
    for(const j of jobs.values())if(j.projectId===r.projectId&&!terminal.has(j.state)&&j.state!=='committing'){
      if(j.review)invalidatedReviewIds.push(j.review.reviewId)
      interrupt(j,'stale','REVISION_CONFLICT')
    }
    event('project',r.projectId,'node.changed',b,{nodeId:node.id,nodeRevision:data.nodeRevision,revision:data.revision,mode:'editable'})
    return {...data,nodeId:node.id,stateDigest:digest(stateData),invalidatedReviewIds,mode:'editable'}
  }
  async function fresh(j,b){
    const {node}=await nodeFor(j,true)
    const p=node.plugin
    check(j.digest===b.digest && p.nodeRevision===j.nodeRevision && digest(p.state)===j.snapshot.stateDigest && digest(config(b))===digest(j.config),'INPUT_CHANGED')
    for(const a of j.assets){
      check(p.assetRefs.includes(a.assetRef),'SCOPE_DENIED')
      check((await ledger.resolve(j.projectId,a.assetRef)).sha256===a.sha256,'INPUT_CHANGED')
    }
    return node
  }
  function schedule(){
    if(closing)return
    for(const j of jobs.values()){
      if(running.size>=2)break
      if(j.state!=='queued'||draining.has(j.bundleId)||[...running.values()].some(t=>t.bundleId===j.bundleId))continue
      const abort=new AbortController(),row={abort,bundleId:j.bundleId}
      running.set(j.jobId,row)
      row.task=execute(j,abort.signal).catch(e=>{
        if(!terminal.has(j.state)&&j.state!=='paused'){
          const code=e?.code||'WORKER_FAILED'
          state(j,['REVISION_CONFLICT','INPUT_CHANGED','STALE_HANDLE'].includes(code)?'stale':'failed',code)
        }
      }).finally(()=>{running.delete(j.jobId);schedule()})
    }
  }
  function complete(j,receipt){
    j.resultRevision=receipt.revision;j.receiptId=receipt.receiptId;j.output=receipt.output;j.progress=1
    state(j,'succeeded');notify(j,'receipt.committed',{receiptId:j.receiptId,deliveryClass:'proof',productionReady:false})
  }
  async function execute(j,signal){
    const b=active(j.bundleId,j.bundleVersion,j.generation),tool=b.tools.find(t=>t.id===j.command)
    check(tool&&usable(b,tool),'PERMISSION_DENIED')
    j.attempt++;j.progress=0;state(j,'running')
    await fresh(j,b);signal.throwIfAborted()
    const stages=new Map()
    for(const row of db.prepare('SELECT * FROM stages WHERE job=?').all(j.jobId))stages.set(row.id,{...JSON.parse(row.meta),buffer:Buffer.from(row.data)})
    const saveCheckpoint=()=>{
      db.exec('BEGIN IMMEDIATE')
      try{
        db.prepare('DELETE FROM stages WHERE job=?').run(j.jobId)
        for(const ref of j.checkpoint.sealedRefs){
          const {buffer,...meta}=stages.get(ref)
          db.prepare('INSERT INTO stages VALUES(?,?,?,?)').run(j.jobId,ref,JSON.stringify(meta),buffer)
        }
        persist(j);db.exec('COMMIT')
      }catch(e){db.exec('ROLLBACK');throw e}
    }
    const bridge=createWorkBridge({job:j,pkg:b,ledger,signal,stages,saveCheckpoint,notify:(type,data)=>notify(j,type,data)})
    const ctx={apiVersion:'1.0'}
    for(const k of ['bundleId','bundleVersion','jobId','command','attempt','projectId','nodeId','revision','nodeRevision','input','options','checkpoint','decision'])ctx[k]=j[k]
    let result
    try{
      result=await runWorker({source:b.files.get(tool.entry).toString('utf8'),ctx,call:bridge.call,signal,workerPath,...b.manifest.runtime})
      bridge.noLease(result)
    }finally{
      const usage=bridge.close();j.leases.closed+=usage.closed;j.leases.reclaimed+=usage.reclaimed
      persist(j)
    }
    signal.throwIfAborted();await fresh(j,b);signal.throwIfAborted()
    if(result.kind==='wait'){
      check(j.review?.state==='pending'&&j.review.reviewId===result.reviewId&&j.checkpointRef===result.checkpointRef,'REVIEW_STALE')
      state(j,'needs_review');notify(j,'review.requested',{reviewId:j.review.reviewId,state:'pending'});return
    }
    check(result.kind==='complete'&&Array.isArray(result.stageRefs)&&Array.isArray(result.reviewIds)&&new Set(result.stageRefs).size===result.stageRefs.length,'SCHEMA_INVALID')
    validate(tool.outputSchema,result.output)
    check(result.output?.productionReady!==true,'PERMISSION_DENIED')
    const approved=j.decision?.decision==='approve' && j.review?.state==='approved' && Date.parse(j.review.expiresAt)>Date.now()
    if(j.review||result.stageRefs.length||result.reviewIds.length)check(approved&&result.reviewIds.length===1&&result.reviewIds[0]===j.review.reviewId,'REVIEW_STALE')
    if(tool.outputSchema.properties?.localAnalysis&&result.output?.localAnalysis===true){
      check(!stages.size&&!j.review&&!j.decision&&!j.checkpoint&&!result.reviewIds.length&&!result.stageRefs.length&&result.output.productionReady===false&&!result.output.resume,'INVALID_ARGUMENT')
      check(j.analysisOwner===await account(),'SCOPE_DENIED')
      if(renderProof&&result.output.artwork){
        allowed(b,'artifacts.createInProject')
        const packet=JSON.parse(result.output.artwork)
        check(packet.sourceSha256===j.assets[0].sha256&&packet.productionReady===false,'INPUT_CHANGED')
        const files=await renderProof({packet,sourceSha256:j.assets[0].sha256,signal,bundleId:j.bundleId,bundleDigest:b.digest})
        if(files?.length){
          check(files.length<=2&&files.every(f=>Buffer.isBuffer(f.buffer)&&['image/png','image/vnd.adobe.photoshop'].includes(f.mime)),'CONTENT_MISMATCH')
          await fresh(j,b);signal.throwIfAborted();check(j.analysisOwner===await account(),'SCOPE_DENIED')
          state(j,'committing');const refs=[]
          for(const file of files){
            const item=await studio.call({apiVersion:'1.0',requestId:uid(),projectId:j.projectId,nodeId:j.nodeId,revision:j.revision,bundleId:j.bundleId,bundleVersion:j.bundleVersion,method:'attachments.import',params:{}},{file})
            check(item.sha256===hash(file.buffer),'CONTENT_MISMATCH');refs.push({ref:item.ref,kind:item.kind,sha256:item.sha256})
          }
          j.proofFiles=refs;result.output.summary=refs.some(r=>r.kind==='psd')?'已生成透明预览和分层 PSD 校样。':'已生成透明预览，等待核对。'
        }
      }
      j.output=result.output;j.progress=1;j.resultRevision=j.revision;state(j,'succeeded');return
    }
    const ordered=result.stageRefs.map(ref=>{check(stages.has(ref),'NOT_FOUND');return stages.get(ref)})
    const objectVersion=await workspace.fromWorker(j,result,ordered)
    signal.throwIfAborted()
    const bindingDigest=digest({jobId:j.jobId,request:j.requestHash,checkpoint:j.checkpoint,review:j.review?.bindingDigest,
      config:j.config,subjects:j.assets,outputs:ordered.map(a=>[a.sha256,a.role,a.parentRefs])})
    state(j,'committing')
    const {receipt}=await ledger.commit({...j,stages:ordered,bindingDigest,reviewIds:result.reviewIds,output:result.output,objectVersion})
    complete(j,receipt)
  }
  function sessionFor(r,b){
    const s=sessions.get(r.params.contextRef)
    check(s&&s.projectId===r.projectId&&s.bundleId===r.bundleId&&s.generation===b.generation&&(!s.nodeId||s.nodeId===r.nodeId),'STALE_HANDLE')
    return s
  }
  async function start(r,b,requestHash){
    const p=r.params,{node,nodeRevision}=await nodeFor(r,true),def=definition(b,node)
    check(node.plugin.bundleVersion===r.bundleVersion,'STATE_INCOMPATIBLE','请先用当前版本保存节点')
    check(p.generation===b.generation,'STALE_HANDLE')
    const tool=b.tools.find(t=>t.id===p.command)
    check(tool && usable(b,tool)&&def.toolIds.includes(tool.id)&&tool.nodeTypes.includes(def.id),'SCOPE_DENIED')
    if (r.method==='tools.invoke'){
      const {agent}=sessionFor(r,b);check(agent.toolIds.includes(tool.id)&&agent.nodeTypes.includes(def.id),'SCOPE_DENIED')
    }
    check(bundleJobs(r.bundleId).length<32,'QUEUE_FULL')
    const schema=tool.inputSchema.properties?.options?.properties
    if(node.plugin.objectVersion&&schema?.spec&&tool.outputSchema.properties?.resume){
      check(!p.options?.command&&!p.options?.targets,'USE_OBJECT_PROPOSAL')
      p.options={...p.options,spec:await workspace.resume(r,node)}
    }
    const {input,options}=await mapPrevious(ledger,r,node,tool,p)
    if(p.previousReceiptId){
      const previous=await ledger.receipt(r.projectId,{receiptId:p.previousReceiptId})
      check(previous.bundleDigest===b.digest&&previous.configRevision===config(b).configRevision,'INPUT_CHANGED')
    }
    const {assetRefs,stateVersion,state:nodeState,sourceRefs,previewRef,previewStale}=node.plugin
    const refs=[...(sourceRefs||assetRefs.slice(0,1))]
    const masters=node.plugin.masters||[]
    if(p.masterKey){
      const master=masters.find(m=>m.key===p.masterKey)
      check(master&&master.ref===input.assetRef,'SCOPE_DENIED')
      refs.splice(0,refs.length,master.ref)
    }
    if(previewRef && !previewStale && Object.values(input).includes(previewRef))refs.push(previewRef)
    if(refs.length)allowed(b,'assets.readSelected')
    const bound=[]
    for(const ref of new Set(refs))bound.push(await ledger.resolve(r.projectId,ref))
    const j={jobId:uid(),requestId:r.requestId,requestHash,bundleId:r.bundleId,bundleVersion:r.bundleVersion,generation:b.generation,digest:b.digest,
      nodeId:r.nodeId,nodeRevision,projectId:r.projectId,revision:r.revision,command:tool.id,input,options,assets:bound,config:config(b),
      snapshot:{state:nodeState,stateVersion,nodeRevision,assetRefs:refs,masters,bindings:p.masterKey?[{assetRef:refs[0],role:'source'}]:node.plugin.bindings||[],stateDigest:digest(nodeState)},attempt:0,progress:0,leases:{closed:0,reclaimed:0}}
    if(tool.outputSchema.properties?.localAnalysis){
      j.analysisOwner=await account()
      // Same node, current input, owner and signed worker only. Never persist a model-supplied cache key.
      if(tool.outputSchema.properties?.artwork&&r.method==='tools.invoke'&&!options.spec&&!options.art?.length){
        const prior=[...jobs.values()].reverse().find(v=>scoped(r,v)&&v.command===j.command)
        if(prior?.state==='succeeded'&&prior.output?.artwork&&prior.analysisOwner===j.analysisOwner&&prior.digest===j.digest&&prior.generation===j.generation&&prior.nodeRevision===j.nodeRevision&&prior.snapshot.stateDigest===j.snapshot.stateDigest&&digest(prior.config)===digest(j.config)&&digest(prior.assets)===digest(j.assets)){
          const packet=JSON.parse(prior.output.artwork)
          if(typeof packet.replay==='string'&&packet.replay.length<=40000&&packet.sourceSha256===bound[0]?.sha256)j.snapshot.previousProof=packet.replay
        }
      }
    }
    return j
  }
  function getJob(r){
    const j=r.params.jobId?jobs.get(r.params.jobId):[...jobs.values()].find(j=>j.review?.reviewId===r.params.reviewId)
    check(scoped(r,j),'NOT_FOUND');return j
  }
  async function control(r,b){
    const j=getJob(r),p=r.params
    if(r.method==='jobs.cancel'){interrupt(j,'cancelled');return jobView(j)}
    if(r.method==='jobs.pause'){
      if(j.state==='paused')return jobView(j)
      check(j.checkpoint && ['running','needs_review'].includes(j.state),'CHECKPOINT_MISSING')
      interrupt(j,'paused');return jobView(j)
    }
    if(r.method==='jobs.resume'){
      check(j.state==='paused'&&j.checkpointRef===p.checkpointRef&&j.checkpoint,'STALE_HANDLE')
      if(r.revision!=null)sameRevision(r.revision,j.revision)
      try{await fresh(j,b)}catch(e){state(j,'stale',e.code);throw e}
      j.generation=b.generation;j.progress=0;state(j,'queued');setImmediate(schedule);return jobView(j)
    }
    const review=j.review
    check(review&&review.reviewId===p.reviewId,'REVIEW_STALE')
    if(r.method==='reviews.get')return {...review,assets:j.assets,options:j.options,annotations:j.snapshot.state}
    check(review.bindingDigest===p.bindingDigest&&['approve','reject'].includes(p.decision)&&object(p.selection)&&Object.keys(p.selection).length===0,'REVIEW_STALE')
    if(review.state!=='pending'){
      check(review.state===(p.decision==='approve'?'approved':'rejected'),'REVIEW_STALE')
      return {reviewId:review.reviewId,state:review.state,job:jobView(j)}
    }
    check(j.state==='needs_review'&&j.generation===b.generation,'REVIEW_STALE')
    if(Date.parse(review.expiresAt)<=Date.now()){state(j,'stale','REVIEW_EXPIRED');check(false,'REVIEW_EXPIRED')}
    if(r.revision!==j.revision){
      const current=await nodeFor(r)
      if(current.revision!==j.revision)state(j,'stale','REVISION_CONFLICT')
      sameRevision(r.revision,j.revision)
    }
    try{await fresh(j,b)}catch(e){state(j,'stale',e.code);throw e}
    review.state=p.decision==='approve'?'approved':'rejected'
    j.decision={reviewId:review.reviewId,decision:p.decision,selection:{}}
    notify(j,'review.resolved',{reviewId:review.reviewId,state:review.state})
    state(j,p.decision==='approve'?'queued':'cancelled');setImmediate(schedule)
    return {reviewId:review.reviewId,state:review.state,job:jobView(j)}
  }

  function events(r){
    const p=r.params
    if(r.method==='events.unsubscribe'){subscriptions.delete(p.subscriptionId);return {closed:true}}
    const subscriptionId=r.method==='events.subscribe'?uid():p.subscriptionId
    const sub=r.method==='events.subscribe'?{scope:p.scope,id:p.id,projectId:r.projectId}:subscriptions.get(subscriptionId)
    check(sub&&sub.projectId===r.projectId,'STALE_HANDLE')
    const {scope,id}=sub
    check((scope==='catalog'&&id==='host')||(scope==='project'&&id===r.projectId)||(scope==='job'&&scoped(r,jobs.get(id))),'SCOPE_DENIED')
    const cursor=p.afterSeq??0;check(Number.isSafeInteger(cursor)&&cursor>=0)
    const {head}=db.prepare('SELECT COALESCE(max(seq),0) AS head FROM events').get()
    if(cursor&&cursor<head-10000)check(false,'CURSOR_EXPIRED')
    const items=db.prepare('SELECT seq,body FROM events WHERE scope=? AND target=? AND seq>? ORDER BY seq LIMIT 100').all(scope,id,cursor).map(row=>({...JSON.parse(row.body),seq:row.seq}))
    check(subscriptions.size<512||subscriptions.has(subscriptionId),'LIMIT_EXCEEDED');subscriptions.set(subscriptionId,sub)
    return {subscriptionId,headSeq:head,items,nextSeq:items.length===100?items.at(-1).seq:head}
  }
  async function dispatch(r){
    const {method,bundleId:id,params:p}=r
    if(method==='host.capabilities')return {hostApi:'1.3.0',appVersion,platform:process.platform,capabilities:['objects.propose','project.commitPatch','memory.propose','quickjs-worker-v1','image.warpPerspective','image.detectBounds','image.compare','image.composeLayers','image.instances','assets.readPixels','artifacts.layered'].map(id=>({id,version:'1.0.0',available:true})).concat({id:'vision.prepare',version:'1.0.0',available:!!vision},{id:'media.prepare',version:'1.0.0',available:!!media},{id:'connector.photoshop',version:'1.0.0',available:process.platform==='win32',reason:'requires-local-photoshop'}),limits:{concurrency:2,chunkBytes:1048576,maxPixels:32000000,maxAxis:8192,maxBindings:64}}
    if(method==='nodes.list')return {items:nodeCatalog()}
    if(method==='agents.list')return {items:enabled().flatMap(b=>b.agents.map(a=>({bundleId:b.manifest.bundleId,agentId:a.id,title:a.title,version:b.manifest.version,generation:b.generation})))}
    if(method.startsWith('events.'))return events(r)
    check(shortId(r.projectId),'INVALID_ARGUMENT')
    if(['objects.selection','objects.propose','objects.preview','project.readSnapshot','project.history'].includes(method))return workspace.call(r)
    if(method==='artifacts.receipt'){
      const receipt=await ledger.receipt(r.projectId,p)
      check(receipt&&receipt.bundleId===id&&(!r.nodeId||receipt.nodeId===r.nodeId),'NOT_FOUND');return receipt
    }
    if(method==='nodes.openEditor'||method==='nodes.restore'){
      const data=await nodeFor(r),b=packages.get(id)
      try{
        check(b?.state==='enabled'&&!draining.has(id),'BUNDLE_DISABLED')
        const def=definition(b,data.node)
        return {...data,editor:def.editor,mode:'editable',lastJob:[...jobs.values()].reverse().filter(j=>scoped(r,j)).map(jobView)[0]}
      }catch(e){return {...data,mode:'readonly-preview',reason:e.code}}
    }
    if(method==='jobs.get'){
      const j=getJob(r),view=jobView(j)
      if(j.proofFiles&&j.state==='succeeded'&&j.analysisOwner===await account())view.proofFiles=j.proofFiles
      if(j.receiptId)view.node=(await nodeFor(r)).node
      return view
    }
    if(method==='jobs.list')return {items:[...jobs.values()].reverse().filter(j=>scoped(r,j)).slice(0,100).map(jobView)}
    const b=active(id,r.bundleVersion)
    if(method==='config.get')return config(b)
    if(method==='agents.open'){
      const agent=b.agents.find(a=>a.id===p.agentId);check(agent&&shortId(p.conversationId),'NOT_FOUND')
      await ledger.project(r.projectId)
      if(r.nodeId){const {node}=await nodeFor(r);check(agent.nodeTypes.includes(node.plugin.type),'SCOPE_DENIED')}
      check(sessions.size<512,'LIMIT_EXCEEDED')
      const contextRef=uid();sessions.set(contextRef,{bundleId:id,agent,generation:b.generation,projectId:r.projectId,nodeId:r.nodeId,conversationId:p.conversationId})
      return {contextRef,generation:b.generation}
    }
    if(method==='agents.close'){
      if(sessions.has(p.contextRef))sessionFor(r,b)
      sessions.delete(p.contextRef);return {closed:true}
    }
    if(method==='tools.list'){
      const {agent}=sessionFor(r,b)
      const type=r.nodeId?(await nodeFor(r)).node.plugin.type:null
      return {generation:b.generation,items:b.tools.filter(t=>agent.toolIds.includes(t.id)&&usable(b,t)&&(!type||agent.nodeTypes.includes(type)&&t.nodeTypes.includes(type))).map(t=>publicTool(b,t))}
    }
    if(method==='assets.bindSelection'){
      allowed(b,'assets.readSelected')
      const rows=p.bindings??p.assetIds?.map((assetId,i)=>({assetId,role:i?'reference':'source'}))
      check(Array.isArray(rows)&&rows.length>0&&rows.length<=64&&rows.every(a=>shortId(a?.assetId)&&!a.assetId.startsWith('pa_')&&/^[a-z][a-z0-9_-]{0,47}$/.test(a.role)))
      const bindings=rows.map(({assetId,role})=>({role,assetRef:assetId}))
      for(const [key,s] of selections)if(s.expires<=Date.now())selections.delete(key)
      check(selections.size<512,'LIMIT_EXCEEDED')
      const assets=[]
      for(const ref of new Set(bindings.map(b=>b.assetRef)))assets.push(await ledger.resolve(r.projectId,ref))
      const selectionRef=uid();selections.set(selectionRef,{assets,bindings,bundleId:id,projectId:r.projectId,generation:b.generation,expires:Date.now()+300000})
      return {selectionRef,assets,bindings}
    }
    if(method==='assets.resolve'){
      allowed(b,'assets.readSelected')
      const selected=[...selections.values()].some(s=>s.projectId===r.projectId&&s.bundleId===id&&s.generation===b.generation&&s.expires>Date.now()&&s.assets.some(a=>a.assetRef===p.assetRef))
      if(!selected)check(r.nodeId&&(await nodeFor(r)).node.plugin.assetRefs.includes(p.assetRef),'NOT_FOUND')
      return ledger.resolve(r.projectId,p.assetRef)
    }
    if(method==='jobs.probe')return {available:b.tools.some(t=>t.id===p.command&&usable(b,t)),missing:[],limits:b.manifest.runtime}
    if(['jobs.cancel','jobs.pause','jobs.resume','reviews.get','reviews.resolve'].includes(method))return control(r,b)
    check(method==='nodes.create'||shortId(r.nodeId))
    const key=digest([userId,r.projectId,id,r.nodeId||'',method,r.requestId]),requestHash=digest(r)
    if(method==='tools.invoke')sessionFor(r,b)
    if(method==='tools.invoke'||method==='jobs.start')check(p.generation===b.generation,'STALE_HANDLE')
    const previous=db.prepare('SELECT * FROM requests WHERE key=?').get(key)
    if(previous){
      check(previous.digest===requestHash,'REQUEST_ID_CONFLICT',undefined,{jobId:JSON.parse(previous.result).jobId})
      return {replayed:true,result:JSON.parse(previous.result)}
    }
    let result
    if(method==='nodes.create'||method==='nodes.saveState')result=await saveNode(r,b,method==='nodes.create')
    else if(method==='tools.invoke'||method==='jobs.start'){
      const j=await start(r,b,requestHash)
      // The replay record and initial queued row must survive a crash together.
      db.exec('BEGIN IMMEDIATE')
      try{
        state(j,'queued');result=jobView(j)
        db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key,requestHash,JSON.stringify(result))
        db.exec('COMMIT')
      }catch(e){db.exec('ROLLBACK');jobs.delete(j.jobId);throw e}
      setImmediate(schedule);return result
    }
    else check(false,'PERMISSION_DENIED')
    db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key,requestHash,JSON.stringify(result))
    return result
  }

  const publicMethods=new Set(['host.capabilities','agents.list','agents.open','agents.close','nodes.list','nodes.create','nodes.openEditor','nodes.restore','nodes.saveState','config.get','tools.list','tools.invoke','assets.bindSelection','assets.resolve','jobs.start','jobs.probe','jobs.get','jobs.list','jobs.pause','jobs.cancel','jobs.resume','reviews.get','reviews.resolve','artifacts.receipt','events.subscribe','events.poll','events.unsubscribe'])
  async function rpc(raw,{human=false}={}){
    const requestId=raw?.requestId
    try{
      check(!closing,'HOST_BUSY');check(raw?.apiVersion==='1.0'&&shortId(raw.bundleId)&&typeof requestId==='string'&&/^[\w.:-]{1,96}$/.test(requestId)&&object(raw.params))
      check((publicMethods.has(raw.method)||['objects.selection','objects.propose','objects.preview','project.readSnapshot','project.history'].includes(raw.method))&&(human||raw.method!=='reviews.resolve'),'PERMISSION_DENIED')
      const r=JSON.parse(safeJson(raw))
      const reply=await serial(()=>dispatch(r))
      return reply.replayed?{ok:true,requestId,data:reply.result,replayed:true}:{ok:true,requestId,data:structuredClone(reply)}
    }catch(e){return failure(requestId,e)}
  }
  function agentRole({bundleId,bundleVersion,generation,agentId}){
    const b=active(bundleId,bundleVersion,generation)
    const agent=b.agents.find(a=>a.id===agentId);check(agent,'STALE_HANDLE')
    return agent.promptIds.map(id=>b.files.get(b.prompts.find(p=>p.id===id).path).toString('utf8')).join('\n').slice(0,12000)
  }
  async function agentContext(contextRef,conversationId){
    const s=sessions.get(contextRef);check(s&&s.conversationId===conversationId&&s.nodeId,'STALE_HANDLE')
    const b=packages.get(s.bundleId);check(b,'STALE_HANDLE');active(s.bundleId,b.manifest.version,s.generation)
    const {node}=await nodeFor(s)
    const def=definition(b,node)
    check(s.agent.nodeTypes.includes(def.id),'SCOPE_DENIED')
    const tools=b.tools.filter(t=>s.agent.toolIds.includes(t.id)&&def.toolIds.includes(t.id)&&t.nodeTypes.includes(def.id)&&usable(b,t)).map(t=>publicTool(b,t))
    const prompt=s.agent.promptIds.map(id=>b.files.get(b.prompts.find(p=>p.id===id).path).toString('utf8')).join('\n').slice(0,12000)
    const snapshot=node.plugin.objectVersion?await workspace.snapshot({...s,bundleVersion:b.manifest.version}):null
    const recent=[...jobs.values()].reverse().filter(j=>scoped(s,j)&&j.digest===b.digest).slice(0,4)
    const activity=recent.map(j=>({command:j.command,state:j.state,step:j.step,errorCode:j.errorCode,summary:String(j.output?.summary||'').slice(0,400),receipt:!!j.receiptId,deliveryClass:j.receiptId?'proof':undefined}))
    const candidates=media?.context({...s,bundleVersion:b.manifest.version})||[]
    return {tools,prompt,projectId:s.projectId,nodeId:s.nodeId,bundleId:s.bundleId,agentId:s.agent.id,bundleVersion:b.manifest.version,generation:b.generation,snapshot,activity,candidates}
  }
  for(const row of db.prepare('SELECT body FROM jobs WHERE owner=? ORDER BY rowid').all(userId)){
    const j=JSON.parse(row.body);jobs.set(j.jobId,j)
    if(j.state==='committing'){
      const receipt=await ledger.receipt(j.projectId,{jobId:j.jobId}).catch(()=>null)
      if(receipt)complete(j,receipt);else state(j,'failed','COMMIT_FAILED')
    }else if(['running','queued'].includes(j.state)){
      delete j.review;delete j.decision;state(j,j.checkpoint?'paused':'failed','INTERRUPTED')
    }
  }
  async function close(){
    closing=true;await tail;await media?.close();await studio.close();knowledge.close();vision?.close()
    for(const j of jobs.values())if(['running','queued'].includes(j.state))interrupt(j,j.checkpoint?'paused':'cancelled','INTERRUPTED')
    await Promise.allSettled([...running.values()].map(t=>t.task));db.close()
  }
  const preview=(projectId,ref)=>ref.startsWith('pmout_')&&media?media.preview(projectId,ref):ledger.preview(projectId,ref)
  return {rpc,manage,ledger,agentContext,agentRole,close,attachMedia,preview,studio:(r,local)=>{
    check(!closing,'HOST_BUSY')
    if(['project.commitPatch','project.restore'].includes(r?.method))return serial(()=>{
      check(r.apiVersion==='1.0'&&shortId(r.projectId)&&shortId(r.nodeId),'INVALID_ARGUMENT')
      return workspace.call(JSON.parse(safeJson(r)))
    })
    if(r?.method?.startsWith('vision.')||r?.method?.startsWith('memory.'))return serial(async()=>{
      check(r.apiVersion==='1.0'&&shortId(r.projectId)&&shortId(r.nodeId),'INVALID_ARGUMENT')
      const ctx={...JSON.parse(safeJson(r)),accountId:await account()}
      const b=active(ctx.bundleId,ctx.bundleVersion),{node}=await nodeFor(ctx)
      definition(b,node);check(node.plugin.bundleVersion===ctx.bundleVersion,'STATE_INCOMPATIBLE')
      if(ctx.method.startsWith('memory.'))return knowledge.call(ctx,local)
      check(vision,'DEPENDENCY_MISSING');allowed(b,'assets.readSelected')
      return vision.call(ctx,local)
    })
    if(r?.method?.startsWith('media.')){check(media&&r.apiVersion==='1.0','DEPENDENCY_MISSING');return serial(()=>media.call(r,local))}
    return serial(()=>studio.call(r,local))
  },busy:()=>vision?.busy()||media?.busy()||studio.busy()||activeWrites>0||running.size>0||[...jobs.values()].some(j=>j.state==='queued')}
}
