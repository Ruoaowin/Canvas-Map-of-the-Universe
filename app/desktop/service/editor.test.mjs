import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import sharp from 'sharp'
import {openAssets,openStore} from './store.js'
import {createEditStore} from './editor.js'
import {createCanvasProjectService} from '../../server/services/canvas-project-service.js'

// Run after prepare:desktop. This test deliberately uses the compiled Rust add-on.
test('Rust editor: original bytes, layered save, conflict, invalid document and recovery',{skip:process.platform!=='win32'},async t=>{
  const native=createRequire(import.meta.url)('../runtime/vel_editor.node')
  const exec=(op,input=Buffer.alloc(0))=>{
    const reply=native.execute(Buffer.concat([Buffer.from([op]),input]))
    assert.equal(reply[0],1,reply[0]?'':reply.subarray(1).toString());const end=24+reply.readUInt32LE(20)
    return {png:reply.subarray(24,end),doc:reply.subarray(end),active:reply[1],count:reply[2]}
  }
  const dataDir=await mkdtemp(join(tmpdir(),'vel-editor-')),store=openStore(dataDir),assets=openAssets(dataDir,store)
  t.after(async()=>{store.close();await rm(dataDir,{recursive:true,force:true})})
  const projects=createCanvasProjectService({dataDir,ownsAsset:(_,id)=>!!assets.get(id)})
  let failAt=''
  const editor=createEditStore({dataDir,store,assets,projects,checkpoint:stage=>{if(stage===failAt)throw Error('simulate interrupted save')}})
  for(const format of ['png','jpeg','webp']){
    const original=await sharp({create:{width:257,height:129,channels:3,background:'#6172ad'}})[format]().toBuffer()
    const source=await assets.save({bytes:original,mime:'image/'+format,previewBytes:Buffer.from('not an original')})
    const project=await projects.create('desktop',{name:'测试',document:{nodes:[{kind:'image',assetId:source.id,id:1}]}})
    const target={projectId:project.id,revision:project.revision,assetId:source.id,nodeId:1}
    const {bytes,ctx}=await editor.load(target),other=await editor.load(target)
    assert.equal(exec(1,bytes).count,1);assert.equal(exec(8).count,2);exec(11)
    const {png,doc,active}=exec(10)
    failAt='document';await assert.rejects(editor.commit(ctx,png,doc,active),/simulate interrupted/)
    assert.equal(store.list('editPending').length,0);assert.equal((await projects.get('desktop',project.id)).revision,project.revision)
    failAt='cas';const saved=await editor.commit(ctx,png,doc,active);failAt=''
    assert.equal((await editor.commit(ctx,png,doc,active)).node.assetId,saved.node.assetId)
    await assert.rejects(editor.commit(other.ctx,png,doc,active),/版本冲突/)
    const updated={...target,assetId:saved.node.assetId,revision:saved.project.revision}
    const loaded=await editor.load(updated);assert.equal(exec(12,loaded.bytes).count,2)
    assert.deepEqual(await readFile(assets.locate(source).path),original)
    await writeFile(join(dataDir,'layer-documents',saved.version.id+'.pcraft'),Buffer.alloc(42))
    await assert.rejects(editor.load(updated),/损坏/)
  }
})
