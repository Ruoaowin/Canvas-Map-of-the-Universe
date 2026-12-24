import sharp from 'sharp'
import sax from 'sax'
import {normalizeScene,selectObjects,proposeObjects} from './objects.mjs'
import {allowed,check,digest,hash,uid,safeJson} from './contracts.mjs'

// Never pass user markup into Chromium. Only accept a closed set of geometry
// elements and numeric attributes, then rasterize the validated source locally.
export function vectorBytes(svg){
  check(typeof svg==='string'&&svg.length<65536&&!/[&!?]|url\s*\(/i.test(svg),'INVALID_VECTOR')
  const parser=sax.parser(true),tags=new Set(['svg','g','path','polygon','polyline','line','rect','circle','ellipse'])
  let count=0
  parser.onopentag=({name,attributes})=>{
    check(tags.has(name)&&++count<=256&&(count===1?name==='svg':name!=='svg'),'INVALID_VECTOR')
    for(const [k,v] of Object.entries(attributes)){
      const ok=k==='xmlns'?v==='http://www.w3.org/2000/svg':
        ['fill','stroke'].includes(k)?/^(none|#[A-Fa-f0-9]{3,8})$/.test(v):
        k==='transform'?/^(rotate|translate|scale|matrix)\([0-9., +\-]+\)$/.test(v):
        k==='d'?/^[MmZzLlHhVvCcSsQqTtAa0-9., +\-]+$/.test(v):
        /^(viewBox|width|height|stroke-width|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|points|opacity)$/.test(k)&&/^[0-9., +\-]+$/.test(v)
      check(ok,'INVALID_VECTOR')
    }
  }
  parser.ontext=s=>check(!s.trim(),'INVALID_VECTOR')
  parser.write(svg).close();check(count,'INVALID_VECTOR');return Buffer.from(svg)
}
const stage=(buffer,mime,parentRefs)=>({buffer,mime,parentRefs,stageRef:uid(),sha256:hash(buffer),preview:mime==='image/png',role:mime==='image/png'?'preview':'metadata'})
const selectionKey=(r,account)=>digest([account,r.projectId,r.nodeId,r.bundleId,r.bundleVersion])
const stamp=()=>new Date().toISOString()
function cleanScene(input){
  safeJson(input,512*1024)
  const scene=normalizeScene(input)
  check(scene.instances.length<=64&&scene.masters.length<=64&&Number.isSafeInteger(scene.width)&&Number.isSafeInteger(scene.height)&&scene.width<=8192&&scene.height<=8192&&scene.width*scene.height<=32000000,'LIMIT_EXCEEDED')
  for(const m of scene.masters||[])if(m.svg)vectorBytes(m.svg)
  scene.productionReady=false
  return scene
}
async function render(scene,read){
  const scale=Math.min(1,1600/Math.max(scene.width,scene.height))
  const width=Math.max(1,Math.round(scene.width*scale)),height=Math.max(1,Math.round(scene.height*scale))
  const layers=[],sources=[]
  let area=0
  for(const item of [...scene.instances].sort((a,b)=>a.z-b.z)){
    const m=scene.masters?.find(m=>m.key===item.key)||{}
    const w=Math.max(1,Math.round(item.w*scale)),h=Math.max(1,Math.round(item.h*scale))
    check((area+=w*h)<=32000000&&w<=4096&&h<=4096,'LIMIT_EXCEEDED')
    const type=m.svg?'vector':m.assetRef?'bound-raster':'placeholder'
    const source=m.svg?vectorBytes(m.svg):m.assetRef?await read(m.assetRef):Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="2" y="2" width="96" height="96" fill="#9aa6bb" opacity="0.3" stroke="#677990" stroke-width="3"/></svg>')
    sources.push({id:item.id,type,sha256:hash(source)})
    const resized=await sharp(source,{limitInputPixels:32000000}).resize(w,h,{fit:'fill'}).png().toBuffer()
    const {data,info}=await sharp(resized).rotate(item.rotation||0,{background:'#00000000'}).png().toBuffer({resolveWithObject:true})
    const x=Math.round(item.cx*scale-info.width/2),y=Math.round(item.cy*scale-info.height/2)
    const left=Math.max(0,x),top=Math.max(0,y),cw=Math.min(width,x+info.width)-left,ch=Math.min(height,y+info.height)-top
    if(cw>0&&ch>0)layers.push({left,top,input:await sharp(data).extract({left:left-x,top:top-y,width:cw,height:ch}).png().toBuffer()})
  }
  const buffer=await sharp({create:{width,height,channels:4,background:'#00000000'}}).composite(layers).png().toBuffer()
  return {buffer,sources}
}
export function createWorkspace({ledger,db,active,nodeFor,definition,account}){
  db.exec('CREATE TABLE IF NOT EXISTS object_state(scope TEXT PRIMARY KEY,body TEXT)')
  const load=k=>JSON.parse(db.prepare('SELECT body FROM object_state WHERE scope=?').get(k)?.body||'{}')
  const save=(k,v)=>db.prepare('INSERT OR REPLACE INTO object_state VALUES (?,?)').run(k,safeJson(v,2*1024**2))
  async function fromWorker(j,result,stages){
    if(typeof result.output?.resume!=='string'||!j.review||!j.snapshot.assetRefs.length)return
    const ref=j.snapshot.assetRefs[0]
    for(const file of stages){
      if(file.mime!=='application/json'||!file.parentRefs.includes(ref))continue
      const data=JSON.parse(file.buffer.toString())
      if(!data.project?.instances||data.resume!==result.output.resume)continue
      check(data.sourceSha256===j.assets[0].sha256&&data.productionReady===false,'INPUT_CHANGED')
      const scene=cleanScene(data.project)
      check(scene.width===j.assets[0].width&&scene.height===j.assets[0].height,'INPUT_CHANGED')
      const {node}=await nodeFor(j,true)
      // A later tool invocation may publish supporting metadata, not silently
      // replace existing editable objects or overwrite locks.
      if(node.plugin.objectVersion)return
      const preview=await render(scene,id=>{check(j.snapshot.assetRefs.includes(id),'SCOPE_DENIED');return ledger.read(j.projectId,id)})
      stages.push(stage(preview.buffer,'image/png',[ref]))
      return {versionId:uid(),summary:'初始工程',index:stages.indexOf(file),sourceRef:ref,sourceSha256:data.sourceSha256,sources:preview.sources,undo:[],redo:[]}
    }
  }
  async function versions(r,node){
    const out=[]
    for(const id of node.plugin.receiptIds){
      const receipt=await ledger.receipt(r.projectId,{receiptId:id})
      if(receipt?.nodeId===r.nodeId&&receipt.objectVersion)out.push({...receipt.objectVersion,createdAt:receipt.committedAt,receiptId:id,revision:receipt.revision})
    }
    return out
  }
  async function readVersion(r,v){
    check(v,'NOT_FOUND')
    const data=JSON.parse((await ledger.read(r.projectId,v.stateRef)).toString())
    return {scene:cleanScene(data.project),resume:data.resume}
  }
  async function snapshot(r){
    const {node,revision,nodeRevision}=await nodeFor(r)
    const b=active(r.bundleId,r.bundleVersion);definition(b,node)
    check(node.plugin.bundleVersion===r.bundleVersion,'STATE_INCOMPATIBLE')
    const v=node.plugin.objectVersion;check(v,'NOT_FOUND')
    check(node.plugin.assetRefs[0]===v.sourceRef&&(await ledger.resolve(r.projectId,v.sourceRef)).sha256===v.sourceSha256,'INPUT_CHANGED')
    const {scene}=await readVersion(r,v)
    const inputDigest=digest([r.projectId,r.nodeId,b.digest,v.sourceSha256,v.versionId,nodeRevision,scene])
    const key=selectionKey(r,await account()),s=load(key),current=s.digest===inputDigest
    return {node,revision,nodeRevision,scene,versionId:v.versionId,baseRevision:nodeRevision,inputDigest,sourceSha256:v.sourceSha256,
      selection:current?s.selection:v.selection||{selectedIds:[]},messages:s.messages||[],pending:current&&s.pending?.generation===b.generation?s.pending:null}
  }
  async function resume(r,node){
    const v=node.plugin.objectVersion
    if(!v)return null
    const {scene,resume}=await readVersion(r,v)
    if(resume)return resume
    // Export editable geometry as a new declarative base; never forge a plugin's signed replay string.
    const items=scene.instances.map(i=>{
      const m=scene.masters.find(m=>m.key===i.key)||{}
      const out={title:i.title||m.title}
      for(const key of ['shape','color','detail','variant','assetRef'])if(m[key])out[key]=m[key]
      for(const key of ['cx','cy','w','h','z','rotation','locked','occluded','confidence','intentionalCrop'])if(i[key]!=null)out[key]=i[key]
      return out
    })
    return JSON.stringify({width:scene.width,height:scene.height,items})
  }
  async function call(r){
    const p=r.params||{},method=r.method,b=active(r.bundleId,r.bundleVersion)
    allowed(b,'canvas.ownNode');allowed(b,'assets.readSelected')
    check(typeof r.requestId==='string'&&/^[\w.:-]{1,96}$/.test(r.requestId));safeJson(p,65536)
    const owner=await account(),key=selectionKey(r,owner),s=load(key)
    const snap=await snapshot(r),{node,scene,inputDigest,baseRevision,revision,nodeRevision}=snap
    const current=node.plugin.objectVersion
    if(method==='project.readSnapshot'){
      const thumbnails=[]
      for(const m of scene.masters){
        if(!m.svg&&!m.assetRef)continue
        if(m.assetRef)check(node.plugin.assetRefs.includes(m.assetRef),'SCOPE_DENIED')
        const bytes=m.svg?vectorBytes(m.svg):await ledger.read(r.projectId,m.assetRef)
        const thumbnail=await sharp(bytes,{limitInputPixels:32000000}).resize(144,144,{fit:'inside'}).png().toBuffer()
        thumbnails.push({key:m.key,kind:m.svg?'vector':'bound-raster',png:thumbnail.toString('base64')})
      }
      return {...snap,thumbnails}
    }
    if(method==='project.history')return {items:(await versions(r,node)).reverse()}
    const requestHash=digest([key,r.method,r.revision,p]),writing=['project.commitPatch','project.restore'].includes(method)
    if(writing){
      const existing=await ledger.receipt(r.projectId,{jobId:'obj_'+digest([key,r.requestId])})
      if(existing){check(existing.objectVersion?.requestHash===requestHash,'REQUEST_ID_CONFLICT');return {node,revision,nodeRevision,replayed:true,versionId:existing.objectVersion.versionId,stateRef:existing.objectVersion.stateRef}}
    }
    check(r.revision===revision&&p.baseRevision===baseRevision&&p.inputDigest===inputDigest,'REVISION_CONFLICT','请回读工程',{currentRevision:revision})
    if(p.sourceSha256)check(p.sourceSha256===current.sourceSha256,'INPUT_CHANGED')
    check(await account()===owner,'SCOPE_DENIED')
    const messages=snap.messages,selection=snap.selection
    if(method==='objects.selection'){
      const selected=Array.isArray(p.ids)&&!p.ids.length?{selectedIds:[]}:selectObjects(scene,p)
      save(key,{digest:inputDigest,selection:selected,messages});return selected
    }
    if(method==='objects.preview'){check(snap.pending&&snap.pending.proposalId===p.proposalId,'REVIEW_STALE');return snap.pending}
    if(method==='objects.propose'){
      const proposal=proposeObjects(scene,{text:p.text,operations:p.operations,...selection})
      const proposalId=uid(),pending={...proposal,proposalId,previewRef:'proposal:'+proposalId,generation:b.generation,baseRevision,inputDigest}
      const log=[...messages,{role:'user',content:p.text||'选区编辑'},{role:'assistant',content:proposal.summary}].slice(-80)
      save(key,{digest:inputDigest,messages:log,selection,pending});return pending
    }
    check(writing,'PERMISSION_DENIED');allowed(b,'artifacts.createInProject')
    let next,summary,selectionAfter=selection,undo=[...current.undo],redo=[...current.redo],credential
    if(method==='project.commitPatch'){
      const proposal=snap.pending
      check(proposal&&proposal.proposalId===p.proposalId,'REVIEW_STALE')
      next=cleanScene(proposal.scene);summary=proposal.summary
      undo.push(current.versionId);redo=[]
      selectionAfter={selectedIds:proposal.affectedIds.filter(id=>next.instances.some(i=>i.id===id)),...(selection.rect?{rect:selection.rect}:{})}
    }else{
      let target=p.versionId
      if(p.action==='undo'){target=undo.pop();redo.push(current.versionId)}
      else if(p.action==='redo'){target=redo.pop();undo.push(current.versionId)}
      else {undo.push(current.versionId);redo=[]}
      const version=(await versions(r,node)).find(v=>v.versionId===target)
      check(version&&version.sourceSha256===current.sourceSha256,'NOT_FOUND')
      const previous=await readVersion(r,version);next=previous.scene;credential=previous.resume
      summary=p.action==='undo'?'撤销':p.action==='redo'?'重做':'恢复历史版本'
      selectionAfter=version.selection||{selectedIds:[]}
      messages.push({role:'user',content:summary},{role:'assistant',content:'已恢复选定历史状态，保留全部版本。'})
    }
    const preview=await render(next,id=>{check(node.plugin.assetRefs.includes(id),'SCOPE_DENIED');return ledger.read(r.projectId,id)})
    const data=Buffer.from(JSON.stringify({schema:'studio.scene/1',project:next,resume:credential,productionReady:false,sourceSha256:current.sourceSha256,sources:preview.sources}))
    const versionId=uid(),objectVersion={versionId,index:0,sourceRef:current.sourceRef,sourceSha256:current.sourceSha256,requestHash,summary,selection:selectionAfter,undo:undo.slice(-128),redo:redo.slice(-128)}
    check(await account()===owner,'SCOPE_DENIED')
    const result=await ledger.commit({...r,nodeRevision,jobId:'obj_'+digest([key,r.requestId]),objectVersion,reviewIds:[],output:{versionId,summary,productionReady:false},
      stages:[stage(data,'application/json',[current.sourceRef]),stage(preview.buffer,'image/png',[current.sourceRef])]})
    save(key,{messages:messages.slice(-80)})
    return {...result,versionId,stateRef:result.node.plugin.objectVersion.stateRef,nodeRevision:result.node.plugin.nodeRevision}
  }
  return {call,snapshot,fromWorker,resume}
}
