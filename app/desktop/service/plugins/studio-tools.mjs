import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {allowed,check,digest,uid,safeJson,hash} from './contracts.mjs'
import {createPhotoshop} from './photoshop.mjs'
import {createProduction} from './production.mjs'
import {readPixels,runImageOperator} from './pixels.mjs'
import {renderInstances} from './instances.mjs'

// Only invoked from fixed workbench IPC. No filesystem paths in envelopes.
export function createStudioTools({dir,ledger,policies,psAdapter,nodeFor,definition,active,saveNode}){
  const db=new DatabaseSync(join(dir,'studio-tools.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, binding TEXT);')
  const production=createProduction({dir:join(dir,'attachments'),policies})
  const ps=createPhotoshop({dir:join(dir,'photoshop'),adapter:psAdapter,read:ledger.read})
  const pending=new Map()
  const getPending=(scope,id)=>{
    const job=pending.get(id)
    check(job&&job.key===digest(scope)&&job.expires>Date.now(),'REVIEW_STALE')
    return job
  }
  async function call(r,local={}){
    check(r?.apiVersion==='1.0'&&typeof r.method==='string'&&typeof r.requestId==='string'&&/^[\w.:-]{1,96}$/.test(r.requestId))
    const {method,params:p={},projectId,nodeId,bundleId}=r
    const historical=['attachments.list','attachments.export','delivery.receipt','documents.get'].includes(method)
    const {node,revision,nodeRevision}=await nodeFor(r,!historical)
    const scope={projectId,nodeId,bundleId,bundleVersion:node.plugin.bundleVersion,revision,nodeRevision}
    if(method==='attachments.list')return {items:await production.list(scope)}
    if(method==='attachments.export'){check(local.directory,'PERMISSION_DENIED');return production.exportFiles(scope,p,local.directory)}
    if(method==='delivery.receipt')return production.receipt(scope,p)
    const key={projectId,nodeId,requestId:p.requestId||r.requestId}
    if(method==='documents.get')return ps.get(key)
    const b=active(bundleId,r.bundleVersion),def=definition(b,node)
    check(scope.bundleVersion===r.bundleVersion,'STATE_INCOMPATIBLE')
    const bind=digest({...scope,generation:b.generation})
    const refs=new Set(node.plugin.sourceRefs??node.plugin.assetRefs.slice(0,1))
    if(method==='assets.candidates'){
      allowed(b,'assets.readSelected')
      const project=await ledger.project(projectId)
      return {items:project.document.nodes.filter(x=>x.kind==='image').map(x=>({assetId:x.assetId||x._imageId||x.imageId,title:String(x.title||x.name||x.id).slice(0,60)})).filter(x=>x.assetId)}
    }
    for(const receiptId of node.plugin.receiptIds){
      const rec=await ledger.receipt(projectId,{receiptId})
      if(rec?.nodeId===nodeId)for(const a of rec.artifacts)if(a.mime.startsWith('image/'))refs.add(a.ref)
    }
    const read=async ref=>{allowed(b,'assets.readSelected');check(refs.has(ref),'SCOPE_DENIED');return ledger.read(projectId,ref)}
    if(method==='assets.readPixels')return readPixels(await read(p.assetRef),p)
    if(method==='images.prepare'){
      allowed(b,'jobs.local');safeJson(p,65536)
      for(const [k,v] of pending)if(v.expires<=Date.now())pending.delete(k)
      check(pending.size<4,'QUEUE_FULL');check(p.version==='1.0.0','DEPENDENCY_MISSING')
      let prepared
      if(p.id==='image.instances'){
        const {width,height,instances,previousReceiptId}=p.args
        check(Array.isArray(instances)&&instances.length<=64,'INVALID_ARGUMENT')
        let previous
        if(previousReceiptId){
          const receipt=await ledger.receipt(projectId,{receiptId:previousReceiptId})
          check(receipt?.nodeId===nodeId&&receipt.bundleId===bundleId&&receipt.output?.operator==='image.instances','SCOPE_DENIED')
          const {operator,files,...layout}=receipt.output;previous=layout
        }
        const masters=(node.plugin.masters||[]).filter(m=>instances.some(i=>i.key===m.key)).map(m=>({key:m.key,assetRef:m.ref}))
        prepared=await renderInstances({width,height,instances,masters,...(previous?{previous}:{})},read,AbortSignal.timeout(30000))
      }else prepared=await runImageOperator(p.id,p.args,read,AbortSignal.timeout(30000))
      const {output,files}=prepared
      const reviewId=uid(),bindingDigest=digest({bind,reviewId,p,files:files.map(f=>hash(f.buffer))})
      pending.set(reviewId,{key:digest(scope),bind,reviewId,bindingDigest,output,files,id:p.id,source:p.args.assetRef,expires:Date.now()+300000})
      return {reviewId,bindingDigest,output,files:files.map(({name,role,mime,buffer})=>({name,role,mime,bytes:buffer.length,sha256:hash(buffer)}))}
    }
    if(method==='images.preview'||method==='images.resolve'){
      const j=getPending(scope,p.reviewId);check(j.bind===bind,'REVIEW_STALE')
      if(method==='images.preview'){
        const f=j.files.find(f=>f.name===p.name&&f.mime==='image/png');check(f,'NOT_FOUND');return {bytes:new Uint8Array(f.buffer)}
      }
      check(p.bindingDigest===j.bindingDigest&&['approve','reject'].includes(p.decision),'REVIEW_STALE')
      if(p.decision==='reject'){pending.delete(j.reviewId);return {discarded:true}}
      if(p.layerKey){
        const layer=def.editor.layers?.find(l=>l.key===p.layerKey&&l.space==='source')
        check(layer&&j.id==='image.detectBounds'&&j.source===node.plugin.assetRefs[0]&&j.output.points.length===4&&j.output.points.length<=layer.max,'SCHEMA_INVALID')
        const state={...node.plugin.state,[layer.key]:j.output.points}
        for(const l of def.editor.layers)if(l.space==='derived')state[l.key]=[]
        const result=await saveNode({...r,params:{state,expectedNodeRevision:nodeRevision,stateVersion:node.plugin.stateVersion}},b,false)
        pending.delete(j.reviewId);return result
      }
      allowed(b,'artifacts.createInProject')
      // Diagnostic previews are references; never replace the plugin's own preview.
      const stages=j.files.map(f=>({...f,role:f.role==='metadata'?'metadata':'reference',preview:false,stageRef:uid(),sha256:hash(f.buffer)}))
      const result=await ledger.commit({...scope,requestId:r.requestId,jobId:uid(),reviewIds:[j.reviewId],stages,output:{...j.output,operator:j.id,files:j.files.map(f=>f.name)}})
      pending.delete(j.reviewId);return result
    }
    allowed(b,'artifacts.createInProject')
    if(method.startsWith('documents.')){
      allowed(b,'connector.photoshop');allowed(b,'assets.readSelected')
      const identity=digest(key),row=db.prepare('SELECT binding FROM documents WHERE id=?').get(identity)
      if(method==='documents.cancel')return ps.cancel(key)
      if(method==='documents.start'){
        check(Array.isArray(p.layers)&&p.layers.every(l=>refs.has(l.assetRef)),'SCOPE_DENIED')
        check(!row||row.binding===bind,'REQUEST_ID_CONFLICT')
        db.prepare('INSERT OR IGNORE INTO documents VALUES(?,?)').run(identity,bind)
        return ps.start({...p,...key})
      }
      if(method==='documents.collect'){
        check(row?.binding===bind,'REVIEW_STALE')
        const items=[]
        for(const f of await ps.files(key))items.push(await production.put(scope,{...f,filename:digest(key).slice(0,12)+'-'+f.filename}))
        return {items}
      }
    }
    if(method==='attachments.import'){check(local.file,'SCOPE_DENIED');return production.put(scope,local.file)}
    if(method==='attachments.begin')return production.begin(scope,p)
    if(method==='attachments.write'){
      check(p.bytes instanceof Uint8Array&&p.bytes.byteLength<=8388608,'SIZE_LIMIT')
      return production.write(scope,{...p,bytes:Buffer.from(p.bytes)})
    }
    if(method==='attachments.seal')return production.seal(scope,p)
    if(method==='attachments.revoke')return production.revoke(scope,p)
    if(method==='delivery.request')return production.request(scope,p)
    if(method==='delivery.resolve')return production.resolve(scope,p)
    check(false,'PERMISSION_DENIED')
  }
  return {call,busy:()=>ps.busy(),close(){pending.clear();db.close()}}
}
