import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,generateKeyPairSync} from 'node:crypto'
import {mkdtemp,readFile,writeFile,rm,cp} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {startDesktopService} from '../index.mjs'
import {packDirectory} from './packages.mjs'
import {chatExtension} from './chat-context.mjs'
import {createStudioClient} from '../../plugin-sdk/client.mjs'

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'studio-plugins-'))
  const token=randomUUID(),keyId='test-key',publisherId='org.example'
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const trust=[{publisherId,keyId,publicKey:publicKey.export({type:'spki',format:'pem'})}]
  const service=await startDesktopService({dataDir:dir,sessionToken:token,sealSecret:String,openSecret:String,pluginTrust:trust,platform:{status:async()=>({connected:false})}})
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true})})
  const post=(url,options)=>fetch(service.origin+url,{...options,headers:{...options.headers,'x-walangx-desktop-session':token}})
  const json=async(url,body)=>(await post(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json()
  const {project}=await json('/api/canvas/projects',{name:'host-contract'})
  const h=service.plugins
  const client=createStudioClient({fetch:post,desktop:{resolvePluginReview:r=>h.rpc(r,{human:true}),pluginManage:async(m,p)=>({ok:true,data:await h.manage(m,p)})}})
  const load=async(id,worker)=>{
    const folder=join(dir,id)
    await cp(new URL('../../../../docs/plugin-sdk-v1/example/',import.meta.url),folder,{recursive:true})
    const path=join(folder,'manifest.json'),m=JSON.parse(await readFile(path,'utf8'))
    m.bundleId=id
    await writeFile(path,JSON.stringify(m))
    if(worker)await writeFile(join(folder,'workers/preview.js'),worker)
    const buffer=packDirectory(folder,privateKey,keyId)
    const {digest}=await h.manage('bundles.inspect',{buffer})
    await h.manage('bundles.install',{bundleId:id,grants:m.permissions,buffer,digest})
    const {generation}=await h.manage('bundles.enable',{bundleId:id,digest})
    return {bundleId:id,bundleVersion:m.version,projectId:project.id,generation,digest}
  }
  return {client,load,h,service,json,project}
}
function ok(reply){assert(reply.ok,JSON.stringify(reply));return reply.data}
async function wait(client,jobId,state){
  for(let i=0;i<160;i++){
    const job=ok(await client.jobs.get({jobId}))
    if(job.state===state)return job
    assert(!['failed','cancelled','stale'].includes(job.state),JSON.stringify(job));await delay(40)
  }
  assert.fail(`job not ${state}`)
}
test('real desktop route and SDK: two same-name tools, context isolation, replays, delivery and idle revoke',async t=>{
  const {client,load,h,service,json,project}=await fixture(t)
  const endpoint='/api/desktop/plugins/v1/rpc'
  assert.equal((await fetch(service.origin+endpoint,{method:'POST'})).status,403)
  assert.equal((await json(endpoint,{apiVersion:'1.0',requestId:'no',bundleId:'host',method:'bundles.install',params:{}})).error.code,'PERMISSION_DENIED')
  const a=await load('org.example.first'),b=await load('org.example.second')
  assert.equal(ok(await client.nodes.list()).items.length,2)
  const body={type:'proof.sheet',state:{markers:[]}}
  const first=client.withContext({...a,revision:project.revision})
  const created=ok(await first.nodes.create(body))
  const bound=first.withContext({nodeId:created.node.id,revision:created.revision})
  const conversationId=randomUUID(),{contextRef}=ok(await bound.agents.open({agentId:'proof',conversationId}))
  const [tool]=ok(await bound.tools.list({contextRef})).items
  assert.match(tool.alias,/^wp_[a-f0-9]{32}$/)
  const other=client.withContext(b),session=ok(await other.agents.open({agentId:'proof',conversationId}))
  assert.notEqual(ok(await other.tools.list(session)).items[0].alias,tool.alias)
  await assert.rejects(h.agentContext(contextRef,'another'),{code:'STALE_HANDLE'})
  const extension=chatExtension(h,{sessionId:conversationId,pluginContext:{contextRef,projectId:a.projectId,nodeId:created.node.id,revision:created.revision,shareDescription:true}},'turn')
  assert.equal((await extension.catalog()).tools[0].name,tool.alias)
  const params={generation:a.generation,command:tool.id,input:{assetRef:'unused'},options:{width:400}}
  const retries=await Promise.all(Array.from({length:10},()=>bound.jobs.start(params,{requestId:'repeat'})))
  const ids=new Set(retries.map(r=>ok(r).jobId));assert.equal(ids.size,1)
  const [jobId]=ids
  assert.equal((await bound.jobs.start({...params,options:{width:300}},{requestId:'repeat'})).error.code,'REQUEST_ID_CONFLICT')
  const terminal=await wait(bound,jobId,'succeeded')
  assert.deepEqual(terminal.output,{markerCount:0})
  const receipt=ok(await bound.artifacts.receipt({jobId}))
  assert.equal(receipt.productionReady,false);assert.equal(receipt.verifiedCount,0)
  const events=ok(await bound.events.subscribe({scope:'job',id:jobId,afterSeq:0}))
  assert(events.items.some(e=>e.type==='receipt.committed'))
  assert.equal(ok(await bound.events.poll({subscriptionId:events.subscriptionId,afterSeq:events.nextSeq})).items.length,0)
  assert.equal((await bound.reviews.resolve({reviewId:'missing',decision:'approve'})).error.code,'NOT_FOUND')
  await h.manage('bundles.disable',{bundleId:a.bundleId})
  assert.equal(ok(await client.agents.list()).items.length,1)
  await assert.rejects(extension.catalog(),{code:'STALE_HANDLE'})
  assert.equal(ok(await bound.nodes.restore()).mode,'readonly-preview')
  await h.manage('bundles.enable',{bundleId:a.bundleId,digest:a.digest})
  assert.equal((await bound.tools.list({contextRef})).error.code,'STALE_HANDLE')
  assert.equal(ok(await other.tools.list(session)).items.length,1)
})

test('disable with checkpoint, re-enable, resume without fabricated approval, progress and new confirmation',async t=>{
  const {client,load,h,project}=await fixture(t)
  const a=await load('org.example.checkpoint',`async function main(ctx,sdk){
    if(!ctx.decision){
      await sdk.call('jobs.progress',{step:'prepare',progress:.1});
      const cp=(await sdk.call('jobs.checkpoint',{step:'verify',state:{n:1},sealedRefs:[]})).data;
      const review=(await sdk.call('reviews.request',{reason:'VERIFY',action:'检查',subjectRefs:[],checkpointRef:cp.checkpointRef,selectionSchema:{type:'object',properties:{},additionalProperties:false}})).data;
      return {kind:'wait',checkpointRef:cp.checkpointRef,reviewId:review.reviewId};
    }
    return {kind:'complete',output:{markerCount:ctx.checkpoint.state.n},stageRefs:[],reviewIds:[ctx.decision.reviewId]};
  }`)
  const created=ok(await client.withContext({...a,revision:project.revision}).nodes.create({type:'proof.sheet',state:{markers:[]}}))
  const bound=client.withContext({...a,nodeId:created.node.id,revision:created.revision})
  const {jobId}=ok(await bound.jobs.start({generation:a.generation,command:'proof.preview',input:{assetRef:'unused'},options:{width:3}}))
  const prior=await wait(bound,jobId,'needs_review')
  await h.manage('bundles.disable',{bundleId:a.bundleId,mode:'checkpoint'})
  assert.equal(ok(await bound.jobs.get({jobId})).state,'paused')
  await h.manage('bundles.enable',{bundleId:a.bundleId,digest:a.digest})
  ok(await bound.jobs.resume({jobId,checkpointRef:prior.checkpointRef}))
  const next=await wait(bound,jobId,'needs_review')
  assert.notEqual(prior.reviewId,next.reviewId)
  const {reviewId,bindingDigest}=ok(await bound.reviews.get({reviewId:next.reviewId}))
  const args={reviewId,bindingDigest,decision:'approve',selection:{}}
  ok(await bound.reviews.resolve(args));ok(await bound.reviews.resolve(args))
  const result=await wait(bound,jobId,'succeeded')
  assert.equal(result.attempt,3);assert.equal(result.output.markerCount,1)
  const events=ok(await bound.events.subscribe({scope:'job',id:jobId,afterSeq:0})).items
  assert.equal(events.filter(e=>e.type==='receipt.committed').length,1)
  assert.equal(events.filter(e=>e.type==='job.progress').length,2)
})
