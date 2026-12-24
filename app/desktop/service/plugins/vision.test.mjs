import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import sharp from 'sharp'
import {createModelService} from '../models.js'
import {createModelAwareness} from '../model-awareness.js'
import {createVision} from './vision.mjs'
import {hash} from './contracts.mjs'

const observed={id:'A',confidence:1,x:.4,y:.2,occluded:false,structure:'圆形',evidence:'左上区'}
const match={id:'A',confidence:1,decision:'match',evidence:'中心位置及颜色一致',checks:Object.fromEntries(['layout','contour','holes','lines','color','alpha','detail'].map(k=>[k,'match']))}
const yes={confirmVision:()=>true}
async function fixture(t,review=false){
  const dir=mkdtempSync(join(tmpdir(),'vision-'))
  const model={id:'v',model:'vision',label:'视觉',adapter:'chat_completions',capabilities:['vision']}
  const connection={id:'local',baseUrl:'https://private.invalid',models:[model],credential:'secret-ref'}
  const store={list:key=>key==='connection'?[connection]:[],read:()=>null}
  const models=createModelService({store,getPlatformCatalog:async()=>({models:[]})})
  const awareness=createModelAwareness({models})
  const names=['original','standard','candidate','detail'].slice(0,review?4:1)
  const files={},images=[]
  for(const [i,name] of names.entries()){
    const size=i===3?64:512
    const pixels=Buffer.alloc(size*size*4,255);pixels[3]=0
    const b=await sharp(pixels,{raw:{width:size,height:size,channels:4}}).png({compressionLevel:[1,4,9,3][i]}).toBuffer()
    files[name]={buffer:b,meta:{sha256:hash(b),width:size,height:size,bytes:b.length,mime:'image/png'}}
    images.push({kind:name,assetRef:name,sha256:hash(b)})
  }
  const ledger={resolve:(_,name)=>files[name].meta,read:(_,name)=>files[name].buffer}
  const snap={scene:{instances:[{id:'A'}]},node:{plugin:{assetRefs:names,sourceRefs:['original'],bundleVersion:'1'}},baseRevision:2,inputDigest:'source',revision:4,nodeRevision:3}
  const p={role:review?'reviewer':'observer',sourceType:'original',modelId:'desktop:v',images,objectIds:['A'],nodeRevision:3,baseRevision:2,inputDigest:'source'}
  const calls=[],upstream={agent:async(...args)=>{calls.push(args);return {content:JSON.stringify({items:[review?match:observed]})}}}
  const make=()=>createVision({dir,models,awareness,upstream,ledger,getSnapshot:async()=>snap})
  let service=make()
  t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true})})
  const call=(method,params={},local={},extra={})=>service.call({projectId:'proj',nodeId:'node',accountId:'me',bundleId:'bundle',bundleVersion:'1',requestId:'req',revision:4,method:'vision.'+method,params,...extra},local)
  return {call,p,calls,snap,model,connection,awareness,files,upstream,busy:()=>service.busy(),restart(){service.close();service=make()}}
}

test('real model catalogue, unknown price, trusted confirmation only and durable replay',async t=>{
  const {call,p,calls,restart,model}=await fixture(t)
  model.label='https://private.invalid/sk-secret'
  const cap=await call('capabilities');assert.equal(cap.available,true);assert.equal(cap.models[0].maxReferenceImages,8)
  const card=await call('prepare',p),key={id:card.id}
  assert.equal(card.status,'confirmation_required');assert.equal(card.estimate.max,null)
  assert.doesNotMatch(JSON.stringify([cap,card]),/private|credential|secret|baseUrl/)
  await assert.rejects(call('confirm',key),{code:'PERMISSION_DENIED'})
  await assert.rejects(call('get',key,{}, {accountId:'other'}),{code:'NOT_FOUND'})
  await assert.rejects(call('prepare',{...p,sourceType:'photo'}),{code:'REQUEST_ID_CONFLICT'})
  assert.equal(calls.length,0)
  const done=await call('confirm',key,{confirmVision:c=>{assert.deepEqual(c,card);return true}})
  assert.equal(done.status,'completed');assert.deepEqual(done.result.items,[observed]);assert.equal(done.result.productionReady,false)
  const [,turns,opts]=calls[0];assert.deepEqual(turns.map(t=>t.role),['system','user']);assert.deepEqual(opts.tools,[])
  assert.doesNotMatch(JSON.stringify(turns),/source|proj|bundle|secret/)
  restart();assert.deepEqual(await call('prepare',p),done);assert.deepEqual(await call('confirm',key,yes),done);assert.equal(calls.length,1)
})

test('scope, missing originals, digest, dimensions, stale approval, adapter restrictions',async t=>{
  const {call,p,snap,files,calls,model}=await fixture(t)
  for(const change of [{images:[]},{objectIds:['B']},{inputDigest:'other'},{nodeRevision:1},{baseRevision:1},{history:[]},{images:[{...p.images[0],sha256:'x'}]}])await assert.rejects(call('prepare',{...p,...change}))
  files.original.meta.height=160;await assert.rejects(call('prepare',p),{code:'LOW_RESOLUTION'});files.original.meta.height=512
  model.adapter='responses';assert.equal((await call('capabilities')).available,false);model.adapter='chat_completions'
  const {id}=await call('prepare',p)
  await assert.rejects(call('confirm',{id},{confirmVision(){snap.revision++;return true}}),{code:'REVISION_CONFLICT'})
  assert.equal((await call('reject',{id})).status,'rejected');assert.equal(calls.length,0)
})

test('route and quote changes invalidate consent; non-boolean approval rejects',async t=>{
  const {call,p,awareness,connection,calls}=await fixture(t)
  let price=3
  awareness.estimate=async()=>({status:'estimated',currency:'CNY',total:price,lines:[{modelRef:p.modelId,feature:'vision',quantity:1,knownSubtotal:price}]})
  const {id,estimate}=await call('prepare',p);assert.equal(estimate.max,3)
  price=4;await assert.rejects(call('confirm',{id},yes),{code:'QUOTE_CHANGED'})
  price=3;connection.credential='changed';await assert.rejects(call('confirm',{id},yes),{code:'QUOTE_CHANGED'})
  assert.equal((await call('confirm',{id},{confirmVision:()=>1})).status,'rejected');assert.equal(calls.length,0)
})

test('concurrent confirmation locked and interrupted delivery never re-dispatched',async t=>{
  const {call,p,upstream,restart,busy}=await fixture(t)
  const {id}=await call('prepare',p)
  const start=Promise.withResolvers(),end=Promise.withResolvers();let count=0
  upstream.agent=()=>{count++;start.resolve();return end.promise}
  const task=call('confirm',{id},yes);await start.promise
  assert.equal(busy(),true);assert.equal((await call('get',{id})).status,'running')
  await assert.rejects(call('confirm',{id},yes),{code:'HOST_BUSY'})
  end.reject(Error('timeout'));assert.equal((await task).status,'unknown');restart()
  assert.equal((await call('confirm',{id},yes)).status,'unknown');assert.equal(count,1)
})

test('independent review binds complete evidence; photos, pixel changes and missing checks never pass',async t=>{
  const {call,p,calls,files,upstream,snap}=await fixture(t,true)
  let n=0
  const run=async()=>{const {id}=await call('prepare',p,{}, {requestId:`r${++n}`});return call('confirm',{id},yes)}
  const done=await run();assert.equal(done.result.gate,'human_signoff_required');assert.equal(done.result.productionReady,false)
  assert.equal(calls[0][1][1].content.length,5)
  p.sourceType='photo';assert.equal((await run()).result.gate,'hold');p.sourceType='original'
  const f=files.candidate
  f.buffer=await sharp(f.buffer).composite([{input:{create:{width:1,height:50,channels:4,background:'red'}},left:30,top:30}]).png().toBuffer()
  f.meta.bytes=f.buffer.length;p.images[2].sha256=f.meta.sha256=hash(f.buffer)
  assert.equal((await run()).result.gate,'hold')
  upstream.agent=async()=>({content:JSON.stringify({items:[{...match,checks:{}}]})})
  assert.equal((await run()).code,'INVALID_EVIDENCE')
  snap.nodeRevision++
  const stale=await call('get',{id:done.id});assert.equal(stale.stale,true);assert.equal(stale.result.gate,'hold')
})
