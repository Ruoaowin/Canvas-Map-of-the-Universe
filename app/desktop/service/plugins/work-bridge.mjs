import {check,uid,digest,hash,MiB,safeJson,allowed,object} from './contracts.mjs'
import {warpPerspective} from './perspective.mjs'
import {readPixels,runImageOperator} from './pixels.mjs'

// Leases cannot cross a worker attempt. Stage bytes live only in the host.
export function createWorkBridge({job,pkg,ledger,signal,notify,stages,saveCheckpoint}){
  const handles=new Map(), closed=new Set()
  let calls=0, reserved=[...stages.values()].reduce((sum,s)=>sum+s.bytes,0), pending=false
  const active=()=>check(!signal.aborted && job.state==='running','CANCELLED')
  const bind=(value)=>{
    check(handles.size<24,'LIMIT_EXCEEDED')
    const handle=uid(),expires=Date.now()+300000
    handles.set(handle,{...value,expires});return {handle,expiresAt:new Date(expires).toISOString()}
  }
  const lease=(id,kind)=>{
    const row=handles.get(id);check(row && row.expires>Date.now() && (!kind||row.kind===kind),'STALE_HANDLE')
    row.expires=Date.now()+300000;return row
  }
  const bound=ref=>{
    allowed(pkg,'assets.readSelected')
    const asset=job.assets.find(a=>a.assetRef===ref);check(asset,'NOT_FOUND');return asset
  }
  const reserve=n=>{check(Number.isSafeInteger(n)&&n>0&&reserved+n<=64*MiB,'LIMIT_EXCEEDED');reserved+=n}
  const seal=(buffer,{stageRef=uid(),mime,parentRefs,role,preview})=>{
    active();check(!stages.has(stageRef)&&stages.size<72,'LIMIT_EXCEEDED')
    const out={stageRef,mime,bytes:buffer.length,sha256:hash(buffer)}
    stages.set(stageRef,{...out,parentRefs,role,preview,buffer});return out
  }
  function noLease(value){
    const serialized=safeJson(value,65536)
    for(const key of [...handles.keys(),...closed])check(!serialized.includes(key),'STALE_HANDLE')
  }
  async function dispatch(method,p,bytes){
    active();check(++calls<=512,'LIMIT_EXCEEDED');safeJson(p)
    switch(method){
      case 'nodes.read':allowed(pkg,'canvas.ownNode');return job.snapshot
      case 'config.get':return job.config
      case 'resources.resolve':{
        const row=pkg.resources.find(x=>x.id===p.resourceId);check(row,'NOT_FOUND')
        const buffer=pkg.files.get(row.path)
        return {...bind({kind:'resource',buffer}),mime:row.path.endsWith('.json')?'application/json':'application/octet-stream',bytes:buffer.length,sha256:hash(buffer)}
      }
      case 'assets.resolve':return bound(p.assetRef)
      case 'assets.readPixels':{
        bound(p.assetRef)
        const tile=await readPixels(await ledger.read(job.projectId,p.assetRef),p)
        active();return tile
      }
      case 'assets.openOriginal':{
        const asset=bound(p.assetRef);check(asset.sha256===p.expectedSha256,'INPUT_CHANGED')
        check(asset.bytes<=48*MiB && [...handles.values()].filter(h=>h.kind==='asset').length<2,'LIMIT_EXCEEDED')
        const buffer=await ledger.read(job.projectId,p.assetRef);active();check(hash(buffer)===asset.sha256,'INPUT_CHANGED')
        return {asset,...bind({kind:'asset',asset,buffer})}
      }
      case 'streams.read':{
        const row=lease(p.handle);check(row.kind!=='write','SCOPE_DENIED')
        check(Number.isSafeInteger(p.offset)&&p.offset>=0&&p.offset<=row.buffer.length&&Number.isSafeInteger(p.length)&&p.length>0&&p.length<=MiB)
        const result=row.buffer.subarray(p.offset,p.offset+p.length)
        return {offset:p.offset,length:result.length,eof:p.offset+result.length===row.buffer.length,bytes:result}
      }
      case 'assets.putDerived':{
        allowed(pkg,'artifacts.createInProject');check(Array.isArray(p.parentRefs)&&p.parentRefs.length>0);p.parentRefs.forEach(bound)
        check((p.mime==='image/png'&&p.role==='preview'&&p.preview===true&&p.bytes<=48*MiB)||(p.mime==='application/json'&&p.role==='metadata'&&p.preview===false&&p.bytes<=8*MiB),'CONTENT_MISMATCH')
        reserve(p.bytes)
        const stageRef=uid(),{handle,expiresAt}=bind({...p,stageRef,kind:'write',buffer:Buffer.alloc(p.bytes),offset:0,sealed:false})
        return {writeHandle:handle,stageRef,expiresAt}
      }
      case 'streams.write':{
        const row=lease(p.writeHandle,'write')
        check(!row.sealed && bytes?.length>0 && bytes.length<=MiB && bytes.length===p.length && p.sha256===hash(bytes),'CONTENT_MISMATCH')
        const end=p.offset+p.length
        check(Number.isSafeInteger(p.offset)&&p.offset>=0&&end<=row.buffer.length)
        if(p.offset===row.offset){row.buffer.set(bytes,p.offset);row.offset=end}
        else check(end<=row.offset&&row.buffer.subarray(p.offset,end).equals(bytes),'CONTENT_MISMATCH')
        return {nextOffset:row.offset}
      }
      case 'streams.seal':{
        const row=lease(p.writeHandle,'write')
        check(row.offset===row.bytes&&row.bytes===p.bytes&&hash(row.buffer)===p.sha256,'CONTENT_MISMATCH')
        if(!row.sealed)row.sealed=seal(row.buffer,row)
        return row.sealed
      }
      case 'streams.close':{
        check(handles.has(p.handle)||closed.has(p.handle),'STALE_HANDLE');closed.add(p.handle);handles.delete(p.handle);return {closed:true}
      }
      case 'jobs.progress':{
        check(Number.isFinite(p.progress)&&p.progress>=job.progress&&p.progress<1 && typeof p.step==='string')
        job.progress=p.progress;job.step=p.step.slice(0,96);job.message=String(p.message||'').slice(0,256)
        return {seq:notify('job.progress',{step:job.step,progress:job.progress,attempt:job.attempt})}
      }
      case 'jobs.checkpoint':{
        noLease(p);check(typeof p.step==='string'&&object(p.state)&&Array.isArray(p.sealedRefs)&&p.sealedRefs.every(ref=>stages.has(ref)))
        job.checkpoint={step:p.step,state:p.state,sealedRefs:p.sealedRefs};job.checkpointRef=uid()
        saveCheckpoint();return {checkpointRef:job.checkpointRef,seq:notify('job.checkpoint',{step:p.step})}
      }
      case 'reviews.request':{
        check(!job.review&&!job.decision&&job.checkpointRef&&p.checkpointRef===job.checkpointRef,'REVIEW_STALE')
        check(Array.isArray(p.subjectRefs)&&typeof p.action==='string'&&typeof p.reason==='string');p.subjectRefs.forEach(bound)
        check(p.selectionSchema?.type==='object'&&p.selectionSchema.additionalProperties===false&&object(p.selectionSchema.properties)&&!Object.keys(p.selectionSchema.properties).length,'SCHEMA_INVALID')
        noLease(p)
        const reviewId=uid(),expiresAt=new Date(Date.now()+86400000).toISOString()
        const bindingDigest=digest({reviewId,job:job.jobId,request:job.requestHash,config:job.config,assets:job.assets,state:job.snapshot.stateDigest,digest:pkg.digest,checkpoint:job.checkpoint,subject:p})
        job.review={...p,jobId:job.jobId,reviewId,bindingDigest,expiresAt,state:'pending'}
        return job.review
      }
      case 'jobs.operator':{
        allowed(pkg,'artifacts.createInProject');allowed(pkg,'assets.readSelected')
        check(p.version==='1.0.0'&&pkg.manifest.dependencies.some(d=>d.id===p.id&&d.range==='^1.0.0'),'DEPENDENCY_MISSING')
        if(p.id!=='image.warpPerspective'){
          check(['image.detectBounds','image.compare','image.composeLayers'].includes(p.id),'DEPENDENCY_MISSING')
          const {output,files}=await runImageOperator(p.id,p.args,ref=>{active();bound(ref);return ledger.read(job.projectId,ref)},signal)
          reserve(files.reduce((n,f)=>n+f.buffer.length,0))
          return {output,outputs:files.map(f=>({...seal(f.buffer,{...f,preview:f.role==='preview'}),name:f.name,role:f.role}))}
        }
        const row=lease(p.args?.sourceHandle,'asset');check(row.asset.mime.startsWith('image/'),'CONTENT_MISMATCH')
        const {png,metadata}=await warpPerspective(row.buffer,p.args)
        active();const matrix=Buffer.from(JSON.stringify(metadata));reserve(png.length+matrix.length)
        const parentRefs=[row.asset.assetRef]
        return {outputs:[seal(png,{mime:'image/png',role:'preview',preview:true,parentRefs}),seal(matrix,{mime:'application/json',role:'metadata',preview:false,parentRefs})]}
      }
      default:check(false,'PERMISSION_DENIED')
    }
  }
  return {
    async call(...args){check(!pending,'HOST_BUSY');pending=true;try{return await dispatch(...args)}finally{pending=false}},
    noLease,close(){const leaked=handles.size;handles.clear();return {closed:closed.size,reclaimed:leaked}},
  }
}
