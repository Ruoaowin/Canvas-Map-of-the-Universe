import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import sharp from 'sharp'
import {openStore,openAssets} from './store.js'
import {createCanvasProjectService} from '../../server/services/canvas-project-service.js'
import {createProjectArchive} from './project-archive.mjs'

const userId='desktop'
async function library(dataDir){
  await mkdir(dataDir,{recursive:true});const store=openStore(dataDir),assets=openAssets(dataDir,store)
  const projects=createCanvasProjectService({dataDir,ownsAsset:(_,id)=>!!assets.get(id)})
  return {store,assets,projects,archive:createProjectArchive({projects,assets,userId})}
}
test('跨库 ZIP 迁移：39 节点、嵌套素材、分组、画框、原片、折损选项、损坏包回滚',async t=>{
 const root=await mkdtemp(join(tmpdir(),'canvas-zip-'));let a=await library(join(root,'left')),b=await library(join(root,'right'))
 t.after(async()=>{a.store.close();b.store.close();if(!process.env.KEEP_CANVAS_TEST)await rm(root,{recursive:true,force:true})})
 const images=[]
 for(let i=0;i<5;i++)images.push(await a.assets.save({bytes:await sharp({create:{width:i?230:1968,height:i?150:3840,channels:3,background:{r:i*40,g:100,b:60}}}).png().toBuffer(),mime:'image/png',name:`商品 ${i}.png`}))
 const clip=process.env.WALANGX_TEST_VIDEO?await readFile(process.env.WALANGX_TEST_VIDEO):Buffer.from('000000206674797069736f6d0000020069736f6d69736f32','hex')
 const video=await a.assets.save({bytes:clip,mime:'video/mp4',name:'三镜头.mp4'})
 const nodes=Array.from({length:39},(_,i)=>({id:i+1,cx:i*300-400,cy:500-i*50,cw:260,ch:200,groupId:'g',frameId:'f',...(i%3===0?{kind:'media',assetId:images[i%5].id,_localPath:'E:\\secret.png'}:i%3===1?{kind:'prompt',promptText:`镜头${i}｜中文🥝`,resolution:'4K',_req:{headers:{Authorization:'NOT_EXPORTED'},referenceImages:[{assetId:images[2].id,url:images[2].url}]}}:{kind:'video',assetId:video.id,_duration:6})}))
 const links=nodes.slice(1).map((n,i)=>({id:`l${i}`,from:i+1,to:i+2,kind:'ref'}))
 const camera={x:-200,y:341,scale:.75};const source=await a.projects.create(userId,{name:'复杂工程',document:{nodes,links,groups:[{id:'g',title:'分组',nodeIds:[1,2,3]}],frames:[{id:'f',title:'画框',x:-500,y:-1600,w:14000,h:3000}],camera}})
 const file=join(root,'全量.zip');const opts={images:true,videos:true,nodes:true,positions:true}
 const stats=await a.archive.export(source.id,opts,file);assert.deepEqual(stats,{nodes:39,images:5,videos:1})
 const restored=await b.archive.import(file);const again=await b.archive.import(file);assert.notEqual(again.project.id,restored.project.id)
 b.store.close();b=await library(join(root,'right'))
 const {document:d}=await b.projects.get(userId,restored.project.id);assert.equal(d.nodes.length,39);assert.equal(d.links.length,38);assert.equal(d.groups[0].title,'分组');assert.equal(d.frames[0].title,'画框');assert.deepEqual(d.camera,camera)
 assert(!/NOT_EXPORTED|secret.png/.test(JSON.stringify(d)))
 for(const [i,n] of d.nodes.entries()){
   assert.equal(n.cx,nodes[i].cx);assert.equal(n.cy,nodes[i].cy);assert.equal(n.cw,260);assert.equal(n.groupId,'g')
   if(n.kind==='prompt'){assert.equal(n.promptText,nodes[i].promptText);assert.equal(n.resolution,'4K');assert.equal(n._req.referenceImages[0].assetId,d.nodes[12].assetId);continue}
   assert.notEqual(n.assetId,nodes[i].assetId);assert.equal(b.assets.get(n.assetId).sha256,a.assets.get(nodes[i].assetId).sha256)
 }
 assert.deepEqual(await readFile(b.assets.locate(b.assets.get(d.nodes[2].assetId)).path),clip)
 assert.equal(d.nodes[0].assetId,d.nodes[15].assetId)
 const raw=await readFile(file),offset=raw.indexOf(clip);assert(offset>0);raw[offset+5]^=1;const broken=join(root,'损坏.zip');await writeFile(broken,raw)
 const initial=b.assets.list().length;await assert.rejects(b.archive.import(broken));assert.equal(b.assets.list().length,initial);assert.equal((await b.projects.list(userId)).length,2)
 for(let mask=1;mask<15;mask++){
   const choice={images:!!(mask&1),videos:!!(mask&2),nodes:!!(mask&4),positions:!!(mask&8)}
   const partial=join(root,`partial-${mask}.zip`);await a.archive.export(source.id,choice,partial);const r=await b.archive.import(partial);const {document:doc}=await b.projects.get(userId,r.project.id)
   assert.equal(r.images,choice.images?5:0);assert.equal(r.videos,choice.videos?1:0);assert.equal(doc.links.length,choice.nodes?38:0);assert.equal(doc.nodes.some(n=>n.kind==='prompt'),choice.nodes)
   if(!choice.positions){assert.equal(doc.nodes[0].cx,80);assert.equal(doc.camera.scale,1)}
   if(choice.nodes&& !choice.images)assert(doc.nodes[0]._blankUpload)
 }
 await assert.rejects(a.archive.export(source.id,{},file));console.log({root,stats,combinations:15,clipBytes:clip.length})
})
