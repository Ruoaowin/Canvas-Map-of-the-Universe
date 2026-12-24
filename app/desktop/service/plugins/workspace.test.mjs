import test from 'node:test'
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
import {vectorBytes} from './workspace.mjs'
import {chatExtension} from './chat-context.mjs'

test('closed SVG geometry: no scripts, event handlers, links or external paint',()=>{
  for(const body of ['<image href="https://example.org"/>','<script/>','<path onclick="x"/>','<rect fill="url(#external)"/>'])assert.throws(()=>vectorBytes(`<svg>${body}</svg>`))
})
test('signed project, chat proposal, revision CAS, local undo/redo, reopen, export and reinstall',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-project-'))
  const store=openStore(dir),assets=openAssets(dir,store)
  const projects=createCanvasProjectService({dataDir:dir,ownsAsset:(_,id)=>!!assets.get(id)})
  const path=fileURLToPath(new URL('../../../../plugins/tuke-1.3/',import.meta.url))
  const garden=JSON.parse(await readFile(join(path,'test/garden.json')))
  const {publisherId,bundleId,permissions:grants,version:bundleVersion}=JSON.parse(await readFile(join(path,'payload/manifest.json')))
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'),keyId='test'
  const trust=[{publisherId,keyId,publicKey:publicKey.export({type:'spki',format:'pem'})}]
  const open=()=>createPluginHost({dir,projects,assets,trust})
  let h=await open()
  t.after(async()=>{await h.close();await assets.wait();store.close();await rm(dir,{recursive:true,force:true})})
  const buffer=packDirectory(join(path,'payload'),privateKey,keyId)
  const {digest}=await h.manage('bundles.inspect',{buffer})
  async function install(){await h.manage('bundles.install',{bundleId,buffer,digest,grants});return h.manage('bundles.enable',{bundleId,digest})}
  const {generation}=await install()
  const bytes=await sharp({create:{width:garden.width,height:garden.height,channels:4,background:'white'}}).png().toBuffer()
  const {id:assetRef}=await assets.save({bytes,mime:'image/png',name:'source.png'})
  const {id:projectId}=await projects.create('desktop',{document:{nodes:[{kind:'image',id:randomUUID(),assetId:assetRef}]}})
  const ctx={bundleId,bundleVersion,projectId,revision:1}
  const request=(method,params={})=>({...ctx,method,params,apiVersion:'1.0',requestId:randomUUID()})
  const call=async(method,params,human=false)=>{const reply=await h.rpc(request(method,params),{human});assert(reply.ok,JSON.stringify(reply));return reply.data}
  const {selectionRef}=await call('assets.bindSelection',{assetIds:[assetRef]})
  const card=await call('nodes.create',{type:'tuke.project',selectionRef})
  Object.assign(ctx,{revision:card.revision,nodeId:card.nodeId})
  const {jobId}=await call('jobs.start',{command:'tuke.project',generation,input:{assetRef},options:{operation:'工程编辑',spec:JSON.stringify(garden)}})
  async function wait(state){for(let i=0;i<100;i++){const j=await call('jobs.get',{jobId});if(j.state===state)return j;assert(!['failed','stale'].includes(j.state),JSON.stringify(j));await delay(45)}assert.fail('timeout')}
  const {reviewId}=await wait('needs_review'),{bindingDigest}=await call('reviews.get',{reviewId})
  await call('reviews.resolve',{reviewId,bindingDigest,decision:'approve',selection:{}},true)
  const done=await wait('succeeded');ctx.revision=done.revision
  const snap=()=>call('project.readSnapshot')
  const base=await snap(),params=({baseRevision,inputDigest})=>({baseRevision,inputDigest})
  assert.equal(base.scene.instances.length,5)
  const memory=await h.studio(request('memory.propose',{kind:'case',text:'已核对初始布局'}))
  await assert.rejects(h.studio(request('memory.confirm',{id:memory.card.id})),{code:'PERMISSION_DENIED'})
  await h.studio(request('memory.confirm',{id:memory.card.id}),{confirmMemory:async()=>true})
  assert.equal((await h.studio(request('memory.list'))).cards[0].stale,false)
  const sel=await call('objects.selection',{...params(base),rect:{x:90,y:1550,width:290,height:300}})
  assert.deepEqual(sel.selectedIds,['E-001'])
  const sessionId=randomUUID(),{contextRef}=await call('agents.open',{agentId:'tuke',conversationId:sessionId})
  const extension=chatExtension(h,{sessionId,pluginContext:{...ctx,contextRef,shareDescription:true}},'turn')
  const {proposalId}=await extension.invoke({name:'wp_propose_edit',args:{text:'框选区域内的星星下移 12 像素'}})
  const first=await call('objects.preview',{...params(base),proposalId})
  assert.equal(first.after[0].cy,1702);assert.equal((await snap()).scene.instances[0].cy,1690)
  const req=request('project.commitPatch',{...params(base),proposalId})
  assert.equal((await h.rpc(req)).error.code,'PERMISSION_DENIED')
  const result=await h.studio(req);ctx.revision=result.revision
  assert((await h.studio(req)).replayed)
  await assert.rejects(h.studio({...req,params:{...req.params,proposalId:'changed'}}),{code:'REQUEST_ID_CONFLICT'})
  await assert.rejects(h.studio({...req,requestId:randomUUID()}),{code:'REVISION_CONFLICT'})
  const next=await snap()
  const second=await call('objects.propose',{...params(next),text:'再右移 10 像素'})
  ctx.revision=(await h.studio(request('project.commitPatch',{...params(next),proposalId:second.proposalId}))).revision
  assert.equal((await snap()).scene.instances[0].cx,230)
  async function restore(action){ctx.revision=(await h.studio(request('project.restore',{...params(await snap()),action}))).revision}
  await restore('undo');await restore('redo');await restore('undo')
  await h.close();h=await open()
  const final=await snap(),[one]=final.scene.instances
  assert.equal((await h.studio(request('memory.export'))).cards[0].stale,true)
  await h.studio(request('memory.remove',{id:memory.card.id}))
  assert.equal((await h.studio(request('memory.list'))).cards.length,0)
  assert.deepEqual([one.cx,one.cy],[220,1702]);assert.deepEqual(final.scene.instances.slice(1),base.scene.instances.slice(1));assert(final.scene.instances[2].locked)
  assert.equal((await call('project.history')).items.length,6);assert(final.messages.length>=4)
  await call('objects.selection',{...params(final),ids:[]})
  assert.equal((await h.rpc(request('objects.propose',{...params(final),text:'删除星星'}))).error.code,'AMBIGUOUS_TARGET')
  await h.manage('bundles.disable',{bundleId});await h.manage('bundles.uninstall',{bundleId,expectedDigest:digest})
  const restored=await call('nodes.restore');assert.equal(restored.mode,'readonly-preview')
  assert((await h.ledger.exportFiles({projectId,nodeId:ctx.nodeId,refs:[restored.node.plugin.previewRef,restored.node.plugin.objectVersion.stateRef]},dir)).ok)
  await install();assert.equal((await snap()).inputDigest,final.inputDigest)
})
