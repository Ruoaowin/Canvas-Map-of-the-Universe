import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssetCatalog } from './asset-catalog.js';
import { createAssetAnalysisService } from './asset-analysis.js';
const memory=()=>{const m=new Map();return{read:(c,id)=>m.get(c+'/'+id)||null,write:(c,id,v)=>(m.set(c+'/'+id,structuredClone(v)),structuredClone(v)),list:c=>[...m].filter(([k])=>k.startsWith(c+'/')).map(([,v])=>structuredClone(v))}};
const setup=()=>{const store=memory(),assets=new Map(Array.from({length:10},(_,i)=>[`a${i+1}`,{id:`a${i+1}`,name:`图${i+1}.png`,kind:'image',mime:'image/png',sha256:`digest_${i+1}`}]));assets.set('doc',{id:'doc',kind:'file',mime:'text/plain',sha256:'text'});const catalog=createAssetCatalog({store,assets:{get:id=>assets.get(id)}}),scope={project:'p',session:'s',thread:''},collection=catalog.create({scope});catalog.append(collection.id,scope,[...assets.keys()]);return{store,assets,catalog,scope,collection}};
test('analysis jobs shard by model-sized chunks, cache completed shards and retry only failed shards',async()=>{
  const {store,assets,catalog,scope,collection}=setup();let calls=0,fail=true;
  const svc=createAssetAnalysisService({store,assets,catalog,chunkSize:4,analyze:async({items})=>{calls++;if(fail&&calls===1)throw Error('fixture failure');return{text:items.map(x=>x.assetId).join(',')};}});
  const first=svc.create({collectionId:collection.id,scope});assert.equal(first.total,3);assert.equal(first.shards.reduce((n,s)=>n+s.items.length,0),10);assert.ok(!first.shards.some(s=>'result' in s));await svc.wait(first.id);
  let job=svc.get(first.id,scope);assert.equal(job.status,'partial');assert.equal(job.completed,2);assert.equal(job.failed,1);assert.equal(calls,3);assert.deepEqual(job.shards[1].result,{text:'a5,a6,a7,a8'});
  fail=false;calls=0;const retried=svc.retry(first.id,scope,job.shards.find(s=>s.status==='failed').id);assert.ok(['running','completed'].includes(retried.status));await svc.wait(first.id);
  job=svc.get(first.id,scope);assert.equal(job.status,'completed');assert.equal(calls,1);assert.equal(job.completed,3);
  calls=0;const cached=svc.create({collectionId:collection.id,scope});await svc.wait(cached.id);const cachedJob=svc.get(cached.id,scope);assert.equal(cachedJob.status,'completed');assert.equal(cachedJob.cacheHits,3);assert.equal(calls,0);assert.ok(cachedJob.shards.every(s=>s.result.text));
  assert.throws(()=>svc.get(first.id,{...scope,session:'other'}),e=>e.code==='DESKTOP_ANALYSIS_SCOPE');await svc.close();
});
test('interrupted analysis is persisted as unknown outcome and is not automatically rerun or marked complete',async()=>{
  const {store,assets,catalog,scope,collection}=setup();let started;const running=new Promise(resolve=>{started=resolve});let calls=0;
  const svc=createAssetAnalysisService({store,assets,catalog,chunkSize:4,analyze:async({signal})=>{calls++;started();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{code:'ABORTED'})),{once:true}));}});
  const created=svc.create({collectionId:collection.id,scope});await running;await svc.close();assert.equal(calls,1);assert.equal(store.read('assetAnalysisJob',created.id).shards[0].status,'interrupted');
  let resumedCalls=0;const resumed=createAssetAnalysisService({store,assets,catalog,chunkSize:4,analyze:async({items})=>{resumedCalls++;return{text:items.map(x=>x.assetId).join(',')};}});await resumed.wait(created.id);
  const job=resumed.get(created.id,scope);assert.equal(job.status,'partial');assert.equal(job.completed,2);assert.equal(job.failed,1);assert.equal(job.shards[0].status,'interrupted');assert.equal(resumedCalls,2);assert.equal(calls,1);await resumed.close();
});
test('cross-shard summary runs only after every shard completes and is durable alongside shard evidence',async()=>{
  const {store,assets,catalog,scope,collection}=setup();let aggregateCalls=0;
  const svc=createAssetAnalysisService({store,assets,catalog,chunkSize:4,analyze:async({items})=>({text:items.map(x=>x.assetId).join('+')}),aggregate:async({shards})=>{aggregateCalls++;assert.equal(shards.length,3);assert.ok(shards.every(s=>s.result.text));return{text:shards.map(s=>`[${s.index}] ${s.result.text}`).join(' / ')};}});
  const created=svc.create({collectionId:collection.id,scope});await svc.wait(created.id);let job=svc.get(created.id,scope);
  assert.equal(job.status,'completed');assert.equal(job.aggregate.status,'completed');assert.match(job.aggregate.result.text,/a1\+a2\+a3\+a4/);assert.match(job.aggregate.result.text,/a9\+a10/);assert.equal(aggregateCalls,1);
  const again=svc.create({collectionId:collection.id,scope});await svc.wait(again.id);assert.equal(aggregateCalls,2,'new job reuses completed shards but still obtains its own summary');assert.equal(svc.get(again.id,scope).aggregate.status,'completed');
  const scaled=await svc.createWithBudget({collectionId:collection.id,scope},async()=>({itemsPerShard:8,source:'declared-vision-input-limit',limit:8}));assert.equal(scaled.total,2);assert.deepEqual(scaled.budget,{itemsPerShard:8,source:'declared-vision-input-limit',declaredInputLimit:8,analyzerKey:'unspecified-analyzer'});assert.equal(scaled.cacheHits,1,'the unchanged last-two-image shard is reused while the new first-eight group is recomputed');await svc.wait(scaled.id);assert.equal(svc.get(scaled.id,scope).status,'completed');
  const otherModel=await svc.createWithBudget({collectionId:collection.id,scope},async()=>({itemsPerShard:4,source:'declared-vision-input-limit',limit:4,analyzerKey:'another-vision-model'}));assert.equal(otherModel.cacheHits,0,'identical pixels analysed by a different model must not reuse cached observations');await svc.wait(otherModel.id);
  const listed=svc.list(scope);assert.equal(listed.length,4);assert.equal(listed[0].id,otherModel.id);assert.ok(listed.every(job=>job.id&&job.status&&!job.shards.some(s=>'result' in s)));assert.equal(svc.list({...scope,session:'other'}).length,0);await svc.close();
});
