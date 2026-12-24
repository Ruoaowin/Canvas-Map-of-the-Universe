import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import sharp from 'sharp'
import {createPluginHost} from './host.mjs'
import {packDirectory,trustedKey,inspectArchive} from './packages.mjs'
import {createCanvasProjectService} from '../../../server/services/canvas-project-service.js'
import {openStore,openAssets} from '../store.js'
import {createClient} from '../../plugin-sdk/client.mjs'

test('P0 → additive tools → rollback → restore with immutable node and independent alpha review',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'host-upgrade-'))
  const store=openStore(dir),assets=openAssets(dir,store)
  const projects=createCanvasProjectService({dataDir:dir,ownsAsset:(_,id)=>!!assets.get(id)})
  const root=fileURLToPath(new URL('../../../../plugins/',import.meta.url))
  const paths=['tuke','tuke-1.1'].map(d=>join(root,d,'payload'))
  const [old,next]=await Promise.all(paths.map(async d=>JSON.parse(await readFile(join(d,'manifest.json')))))
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'),keyId='upgrade-test'
  const {publisherId,bundleId,permissions:grants}=old
  const trust=[trustedKey({publisherId,keyId,publicKey:publicKey.export({type:'spki',format:'pem'}),bundleIds:[bundleId]})]
  const [one,two]=paths.map(path=>packDirectory(path,privateKey,keyId))
  assert.throws(()=>inspectArchive(two,[{...trust[0],bundleIds:['org.example.other']}]),{code:'SIGNATURE_INVALID'})
  assert.throws(()=>trustedKey({...trust[0],fingerprint:'1'.repeat(64)}),{code:'CONTENT_MISMATCH'})
  const host=await createPluginHost({dir,projects,assets,trust})
  t.after(async()=>{await host.close();await assets.wait();store.close();await rm(dir,{recursive:true,force:true})})
  const images=[]
  for(const background of ['red','blue']){
    const bytes=await sharp({create:{width:16,height:18,channels:4,background}}).png().toBuffer()
    images.push(await assets.save({bytes,mime:'image/png',name:background+'.png'}))
  }
  const {id:projectId}=await projects.create('desktop',{document:{nodes:images.map(x=>({kind:'image',id:randomUUID(),assetId:x.id}))}})
  const m=(method,params)=>host.manage('bundles.'+method,{bundleId,...params})
  const install=async(buffer,method)=>m(method,{buffer,digest:(await m('inspect',{buffer})).digest,fromVersion:old.version,grants})
  await m('enable',await install(one,'install'))
  const context={bundleId,projectId,bundleVersion:old.version,revision:1}
  const call=async(method,params={})=>{
    const reply=await host.rpc({apiVersion:'1.0',...context,method,params,requestId:randomUUID()});assert(reply.ok,JSON.stringify(reply));return reply.data
  }
  const bindings=images.map((x,i)=>({assetId:x.id,role:i?'layer':'source'}))
  const {selectionRef}=await call('assets.bindSelection',{bindings})
  const initial=await call('nodes.create',{type:old.contributes.nodes[0].id,selectionRef})
  const upgraded=await install(two,'upgrade')
  assert.equal((await call('nodes.list')).items.length,2)
  Object.assign(context,{bundleVersion:next.version,revision:initial.revision})
  const {selectionRef:ref}=await call('assets.bindSelection',{bindings})
  const created=await call('nodes.create',{type:next.contributes.nodes[1].id,selectionRef:ref})
  Object.assign(context,{nodeId:created.nodeId,revision:created.revision})
  const api=createClient({request:host.rpc,studio:async r=>({ok:true,data:await host.studio(r)})},context)
  const tile=await api.assets.readPixels({assetRef:images[0].id,x:0,y:0,width:1,height:1})
  assert.deepEqual([...tile.data.bytes],[255,0,0,255])
  await assert.rejects(api.assets.readPixels({assetRef:'unselected',x:0,y:0,width:1,height:1}),{code:'SCOPE_DENIED'})
  const {data:pending}=await api.images.prepare({id:'image.composeLayers',version:'1.0.0',args:{layers:images.map((x,i)=>({assetRef:x.id,id:'img'+i,dx:1})),approvedIds:['img1']}})
  assert.deepEqual(pending.output.changes.map(x=>x.dx),[0,1])
  assert.equal((await call('nodes.restore')).revision,context.revision)
  const {data:result}=await api.images.resolve({reviewId:pending.reviewId,bindingDigest:pending.bindingDigest,decision:'approve'})
  assert.equal(result.receipt.artifacts.length,6);assert(!result.node.plugin.previewRef)
  context.revision=result.revision
  const r={apiVersion:'1.0',...context,requestId:randomUUID(),method:'attachments.import'}
  const item=await host.studio(r,{file:{filename:'audit.json',mime:'application/json',buffer:Buffer.from('{}')}})
  assert.equal((await host.studio({...r,method:'delivery.request',params:{refs:[item.ref]}})).mode,'proof')
  await assert.rejects(host.studio({...r,method:'documents.start',params:{}}),{code:'PERMISSION_DENIED'})
  await m('rollback',{expectedDigest:upgraded.digest})
  assert.equal((await call('nodes.restore')).mode,'readonly-preview')
  assert.equal((await host.studio({...r,method:'attachments.list'})).items[0].ref,item.ref)
  context.nodeId=initial.nodeId
  assert.equal((await call('nodes.restore')).mode,'editable')
  await install(two,'upgrade');context.nodeId=created.nodeId
  assert.deepEqual((await call('nodes.restore')).node.plugin,result.node.plugin)
  context.nodeId=initial.nodeId
  const saved=await call('nodes.saveState',{state:initial.node.plugin.state,stateVersion:1,expectedNodeRevision:1})
  context.revision=saved.revision
  const studio=(method,params)=>host.studio({...context,apiVersion:'1.0',requestId:randomUUID(),method,params})
  const hint=await studio('images.prepare',{version:'1.0.0',id:'image.detectBounds',args:{assetRef:images[0].id}})
  const layerKey=(await call('nodes.openEditor')).editor.layers[0].key
  assert.equal((await call('nodes.restore')).node.plugin.state[layerKey].length,0)
  const imported=await studio('images.resolve',{reviewId:hint.reviewId,bindingDigest:hint.bindingDigest,decision:'approve',layerKey})
  assert.deepEqual(imported.node.plugin.state[layerKey],hint.output.points)
  assert.equal(imported.revision,context.revision+1)
})
