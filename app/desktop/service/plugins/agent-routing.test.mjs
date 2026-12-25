import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import sharp from 'sharp'
import {createCanvasProjectService} from '../../../server/services/canvas-project-service.js'
import {createPluginHost} from './host.mjs'
import {chatExtension,professionalTurn} from './chat-context.mjs'
import {agentProjectPlan} from '../../../src/utils/agentProject.js'
import {openStore,openAssets} from '../store.js'
const generic=['ask_user','generate_image','show_delivery','plan_media_tasks'].map(name=>({name}))
test('unbound role cannot quietly fall back to generation or replay',async()=>{
 const e=chatExtension({agentRole:()=> 'specialist'},{pluginContext:{roleOnly:true,shareDescription:true}},'id')
 for(const native of [true,false])assert.deepEqual(professionalTurn(await e.catalog(),native,generic).tools.map(x=>x.name),['ask_user'])
 assert.equal(chatExtension(null,{},'id'),null)
})
test('installed project role: routed attachment, clarification, feedback and scoped job without model billing',async t=>{
 const buffer=await readFile(new URL('../../../../交付/图壳-v1.4/图壳-1.4.0.wlplugin',import.meta.url)).catch(()=>null)
 if(!buffer)return t.skip('external acceptance package absent')
 const trust=JSON.parse(await readFile(new URL('../../plugin-trust.json',import.meta.url)))
 const dir=await mkdtemp(join(tmpdir(),'host-session-')),store=openStore(dir),assets=openAssets(dir,store)
 const projects=createCanvasProjectService({dataDir:dir,ownsAsset:(_,id)=>!!assets.get(id)})
 const host=await createPluginHost({dir,projects,assets,trust})
 t.after(async()=>{await host.close();await assets.wait();store.close();await rm(dir,{recursive:true,force:true})})
 const {bundleId,version:bundleVersion,permissions:grants,digest}=await host.manage('bundles.inspect',{buffer})
 await host.manage('bundles.install',{bundleId,buffer,grants,digest})
 const {generation}=await host.manage('bundles.enable',{bundleId,digest})
 const bytes=await sharp({create:{width:512,height:512,channels:3,background:'#eee'}}).png().toBuffer()
 const {id:assetId}=await assets.save({bytes,mime:'image/png',name:'input.png'})
 const {id:projectId}=await projects.create('desktop',{document:{nodes:[{kind:'image',assetId,id:'picture'}]}})
 const ctx={bundleId,bundleVersion,projectId,revision:1},thread='room',sessionId=randomUUID()
 async function call(method,params={},human=false){const reply=await host.rpc({...ctx,apiVersion:'1.0',requestId:randomUUID(),method,params},{human});assert(reply.ok,JSON.stringify(reply));return reply.data}
 const entries=(await call('nodes.list')).items.map(definition=>({definition}))
 const agent={bundleId,bundleVersion,generation,agentId:entries[0].definition.agents[0].id}
 const plan=agentProjectPlan({agent,entries,cards:[],thread,images:[{assetId}]})
 assert(plan.definition.tools[0].outputSchema.properties.resume)
 const {selectionRef}=await call('assets.bindSelection',{assetIds:[assetId]})
 const created=await call('nodes.create',{selectionRef,type:plan.definition.type,state:plan.definition.initialState,chatThread:thread,chatAgent:agent.agentId})
 Object.assign(ctx,{revision:created.revision,nodeId:created.nodeId})
 const args={agent,entries,cards:[created.node],thread,images:[]}
 assert.equal(agentProjectPlan(args).nodeId,created.nodeId)
 assert.equal(agentProjectPlan({...args,thread:'other'}).roleOnly,true)
 assert.equal(agentProjectPlan({...args,history:false}).roleOnly,true)
 const {contextRef}=await call('agents.open',{agentId:agent.agentId,conversationId:sessionId})
 const open=userRequest=>chatExtension(host,{sessionId,pluginContext:{...ctx,contextRef,shareDescription:true,userRequest}},randomUUID())
 for(const text of ['提取出来','底部是什么东西，我要纯图']){
  const ext=open(text),catalog=await ext.catalog(),{tools}=professionalTurn(catalog,true,generic)
  assert.deepEqual(tools.map(t=>t.name),['ask_user',...(text==='提取出来'?[]:['wp_propose_edit']),plan.definition.tools[0].alias])
  const action={name:plan.definition.tools[0].alias,args:{options:{operation:'自动提取计划',request:'ignored'}}}
  const {jobId}=await ext.invoke(action)
  const wait=async state=>{for(let i=0;i<100;i++){const j=await call('jobs.get',{jobId});if(j.state===state)return j;assert(!['failed','stale'].includes(j.state),JSON.stringify(j));await delay(40)}assert.fail(state)}
  const {reviewId}=await wait('needs_review');const review=await call('reviews.get',{reviewId});assert.equal(review.options.request,text)
  await assert.rejects(open('重试').invoke(action),{code:'BUNDLE_BUSY'})
  await call('reviews.resolve',{reviewId,bindingDigest:review.bindingDigest,decision:'approve',selection:{}},true)
  const done=await wait('succeeded');ctx.revision=done.revision
  const receipt=await call('artifacts.receipt',{jobId});assert.equal(receipt.productionReady,false);assert.equal(receipt.deliveryClass,'proof')
  assert((await open('2').catalog()).prompt.includes('proof'))
 }
 assert.equal(store.list('task').length,0)
})
