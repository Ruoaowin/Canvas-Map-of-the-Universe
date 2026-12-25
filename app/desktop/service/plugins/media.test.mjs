import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import sharp from 'sharp'
import {createPluginHost} from './host.mjs'
import {packDirectory} from './packages.mjs'
import {createCanvasProjectService} from '../../../server/services/canvas-project-service.js'
import {openStore,openAssets} from '../store.js'
import {createModelService} from '../models.js'
import {createModelAwareness} from '../model-awareness.js'
import {createTaskService} from '../tasks.js'
import {createClient} from '../../plugin-sdk/client.mjs'

test('real signed 1.2 draft → one independent fee decision → byte-identical reference → two instances; no network',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-media-'))
  const store=openStore(dir),assets=openAssets(dir,store)
  const projects=createCanvasProjectService({dataDir:dir,ownsAsset:(_,id)=>!!assets.get(id)})
  const path=fileURLToPath(new URL('../../../../plugins/tuke-1.2/payload/',import.meta.url))
  const {publisherId,bundleId,permissions:grants,version:bundleVersion}=JSON.parse(await readFile(join(path,'manifest.json')))
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'),keyId='lab'
  const trust=[{publisherId,keyId,publicKey:publicKey.export({type:'spki',format:'pem'})}]
  const host=await createPluginHost({dir,projects,assets,trust})
  const model={id:'art',model:'gpt-image-1',label:'Offline',adapter:'openai-images',capabilities:['image-to-image']}
  store.write('connection','local',{id:'local',baseUrl:'https://private.invalid',models:[model],credential:'test-ref'})
  const models=createModelService({store,getPlatformCatalog:async()=>({models:[]})}),awareness=createModelAwareness({models})
  // Opaque and transparent synthetic pixel fixtures exercise validation, not generation.
  const source=await sharp({create:{width:48,height:48,channels:3,background:'#abcdef'}}).jpeg().toBuffer()
  const rgba=Buffer.alloc(64*64*4)
  for(let y=18;y<45;y++)rgba.fill(255,4*(64*y+15),4*(64*y+42))
  const valid=await sharp(rgba,{raw:{width:64,height:64,channels:4}}).png().toBuffer()
  const invalid=await sharp({create:{width:64,height:64,channels:4,background:'white'}}).png().toBuffer()
  let calls=0,processing=0,peak=0
  const upstream={readMedia:async()=>({bytes:source,mime:'image/jpeg'}),generate:async task=>{
    assert.equal(task.parameters.background,'transparent');assert.equal(task.parameters.count,1)
    const n=++calls;peak=Math.max(peak,++processing);await delay(100);processing--
    return {status:'completed',urls:['data:image/png;base64,'+(n===2?invalid:valid).toString('base64')]}
  }}
  const tasks=createTaskService({store,assets,upstream,models,runtimePreferences:()=>({maxConcurrentTasks:2})})
  host.attachMedia({tasks,models,awareness,store})
  t.after(async()=>{await tasks.close();await host.close();await assets.wait();store.close();await rm(dir,{recursive:true,force:true})})
  const buffer=packDirectory(path,privateKey,keyId)
  const {digest}=await host.manage('bundles.inspect',{buffer})
  await host.manage('bundles.install',{bundleId,buffer,digest,grants});const {generation}=await host.manage('bundles.enable',{bundleId,digest})
  const {id:assetRef}=await assets.save({bytes:source,mime:'image/jpeg',name:'test.jpg'})
  const {id:projectId}=await projects.create('desktop',{document:{nodes:[{kind:'image',id:randomUUID(),assetId:assetRef}]}})
  const ctx={bundleId,bundleVersion,projectId,revision:1}
  const req=(method,params={})=>({...ctx,method,params,apiVersion:'1.0',requestId:randomUUID()})
  const rpc=async(method,params,human=false)=>{const reply=await host.rpc(req(method,params),{human});assert(reply.ok,JSON.stringify(reply));return reply.data}
  const studio=(method,params,yes=false)=>host.studio(req(method,params),{confirmFee:async()=>yes})
  const {selectionRef}=await rpc('assets.bindSelection',{assetIds:[assetRef]})
  const card=await rpc('nodes.create',{type:'tuke.studio',selectionRef})
  Object.assign(ctx,{revision:card.revision,nodeId:card.nodeId})
  async function wait(get,states){for(let i=0;i<150;i++){const r=await get();if(states.includes(r.state||r.status))return r;assert(!['failed','stale'].includes(r.state||r.status),JSON.stringify(r));await delay(35)}assert.fail('timeout')}
  async function run(options,masterKey){
    const {jobId}=await rpc('jobs.start',{command:'tuke.proof',generation,input:masterKey?{}:{assetRef},options,masterKey})
    const {reviewId}=await wait(()=>rpc('jobs.get',{jobId}),['needs_review'])
    const {bindingDigest}=await rpc('reviews.get',{reviewId})
    await rpc('reviews.resolve',{reviewId,bindingDigest,decision:'approve',selection:{}},true)
    const done=await wait(()=>rpc('jobs.get',{jobId}),['succeeded']);ctx.revision=done.revision
    return rpc('artifacts.receipt',{jobId})
  }
  const draft=await run({});const metadataRef=draft.artifacts[0].ref
  const api=createClient({request:host.rpc,studio:async r=>({ok:true,data:await host.studio(r)})},ctx)
  const {data:{items}}=await api.media.draft({metadataRef});assert.equal(items.length,6)
  const {data:{items:[route]}}=await api.media.capabilities();assert(route.eligible)
  const prepare=keys=>studio('media.prepare',{metadataRef,keys,modelId:route.modelId})
  const {items:[first]}=await prepare(['master-05']);assert.equal(first.status,'confirmation_required')
  assert.equal((await prepare(['master-05'])).items[0].id,first.id)
  const id=first.id
  await assert.rejects(studio('media.confirm',{id}),{code:'USER_CANCELLED'})
  assert.equal((await host.rpc(req('media.confirm',{id}))).error.code,'PERMISSION_DENIED')
  await assert.rejects(tasks.confirm(id));assert.equal(calls,0)
  await studio('media.confirm',{id},true)
  const get=async id=>(await studio('media.get',{id})).items[0]
  const ready=await wait(()=>get(id),['reviewing']);assert.deepEqual(await host.preview(projectId,ready.outputRef),valid)
  const result=await studio('media.bindOutput',{id});ctx.revision=result.revision
  const master=result.node.plugin.masters[0];assert.deepEqual(await host.ledger.read(projectId,master.ref),valid)
  const args={width:200,height:200,instances:[{key:master.key,id:'A',cx:40,cy:50,scale:1,rotation:0,z:1,locked:true},{key:master.key,id:'B',cx:90,cy:120,scale:.5,rotation:30,z:2}]}
  const proposal=await studio('images.prepare',{id:'image.instances',version:'1.0.0',args})
  assert.equal(proposal.output.instances.length,2);assert.equal(calls,1)
  const receipt=await run({operation:'透明母素材验收'},master.key);assert.equal(receipt.artifacts.length,1)
  const rest=(await prepare(items.filter(x=>x.key!==master.key).map(x=>x.key))).items
  assert.equal(rest.length,5);assert.equal(calls,1)
  for(const x of rest)await studio('media.confirm',{id:x.id},true)
  const outcomes=await Promise.all(rest.map(x=>wait(()=>get(x.id),['reviewing','regenerate'])))
  assert.equal(peak,2);assert.equal(calls,6)
  const rejected=outcomes.filter(x=>x.status==='regenerate');assert.equal(rejected.length,1)
  await assert.rejects(studio('media.bindOutput',{id:rejected[0].id}))
  const retry=await studio('media.retry',{id:rejected[0].id,correction:'仅保留主体，不要背景'});assert.equal(retry.status,'confirmation_required');assert.equal(calls,6)
  assert.match(tasks.get(retry.id).prompt,/仅保留主体，不要背景/)
  assert.equal(retry.attempt,2);assert.equal(retry.key,rejected[0].key)
  await studio('media.confirm',{id:retry.id},true);await wait(()=>get(retry.id),['reviewing']);assert.equal(calls,7)
})
