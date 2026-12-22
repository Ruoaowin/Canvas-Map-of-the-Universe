import { createHash, randomUUID } from 'node:crypto';
const fail=(message,code,status=400)=>Object.assign(new Error(message),{code,status});
const same=(a,b)=>a.project===b.project&&a.session===b.session&&a.thread===b.thread;
const publicShard=({result,...shard})=>({...shard,...(result?{result}:{})});
// Durable, read-only analysis jobs. Each shard is frozen against the collection
// revision at creation. Results are cached by content digest and request, never
// by mutable display names or ref slots.
export function createAssetAnalysisService({store,assets,catalog,analyze,aggregate=null,resolveBudget=null,chunkSize=4,now=Date.now}){
  const jobs=new Map(),controllers=new Map();let stopping=false;
  const category='assetAnalysisJob',cacheCategory='assetAnalysisCache';
  const keyFor=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  function authorize(id,scope){const job=store.read(category,id);if(!job)throw fail('分析作业不存在','DESKTOP_ANALYSIS_MISSING',404);if(!same(job.scope,scope))throw fail('分析作业不属于当前会话','DESKTOP_ANALYSIS_SCOPE',403);return job;}
  const view=job=>{const shards=job.shards.map(publicShard),done=shards.filter(s=>s.status==='completed').length,failed=shards.filter(s=>['failed','interrupted'].includes(s.status)).length;
    return {id:job.id,collectionId:job.collectionId,collectionRevision:job.collectionRevision,revision:job.revision,createdAt:job.createdAt,updatedAt:job.updatedAt,budget:job.budget,status:shards.length&&done===shards.length?'completed':shards.some(s=>['queued','running'].includes(s.status))?'running':done?'partial':'failed',total:shards.length,completed:done,failed,cacheHits:shards.filter(s=>s.cacheHit).length,shards,...(job.aggregate?{aggregate:job.aggregate}: {})};};
  function save(job,patch){return store.write(category,job.id,{...job,...patch,revision:(job.revision||0)+1,updatedAt:now()});}
  function create({collectionId,scope,refIds=[],prompt='逐项描述画面中可确认的主体、场景、构图、颜色、文字及不确定之处；不要推断看不清的内容。',budget=null}={}){
    if(stopping)throw fail('分析服务正在停止','DESKTOP_ANALYSIS_STOPPING',503);
    const collection=catalog.get(collectionId,scope);const wanted=new Set(refIds||[]);
    if(wanted.size>200)throw fail('单次分析最多200项素材','DESKTOP_ANALYSIS_LIMIT',413);
    if(wanted.size&&[...wanted].some(ref=>!collection.entries.some(e=>e.refId===ref&&e.active)))throw fail('分析范围包含无效或已移除成员','DESKTOP_ANALYSIS_REF',409);
    const selected=collection.entries.filter(e=>e.active&&(!wanted.size||wanted.has(e.refId))).map(e=>({refId:e.refId,assetId:e.assetId}));
    const images=selected.flatMap(e=>{const a=assets.get(e.assetId);return a&&String(a.mime||'').startsWith('image/')&&a.sha256?[{...e,sha256:a.sha256}]:[];});
    if(!images.length)throw fail('集合中没有可用于视觉分析且具有摘要的图片','DESKTOP_ANALYSIS_EMPTY',422);
    const declared=Number(budget?.itemsPerShard),size=Math.max(1,Math.min(8,Number.isInteger(declared)&&declared>0?declared:Number(chunkSize)||4)),shards=[];
    const analyzerKey=String(budget?.analyzerKey||'unspecified-analyzer').slice(0,240);
    for(let i=0;i<images.length;i+=size){const group=images.slice(i,i+size),key=keyFor({version:2,digests:group.map(x=>x.sha256),prompt,analyzerKey});const cached=store.read(cacheCategory,key);
      shards.push({id:randomUUID(),index:shards.length+1,items:group.map(({refId,assetId})=>({refId,assetId})),digests:group.map(x=>x.sha256),cacheKey:key,status:cached?'completed':'queued',attempts:cached?0:0,...(cached?{result:cached.result,cacheHit:true,completedAt:cached.createdAt}:{})});}
    const id=randomUUID(),timestamp=now(),job=store.write(category,id,{id,scope:{project:collection.scope.project,session:collection.scope.session,thread:collection.scope.thread},collectionId,collectionRevision:collection.revision,prompt:String(prompt).slice(0,4000),budget:{itemsPerShard:size,source:budget?.source||'configured-chunk-size',analyzerKey,...(budget?.limit?{declaredInputLimit:budget.limit}:{})},revision:1,shards,...(aggregate?{aggregate:{status:'queued'}}:{}),createdAt:timestamp,updatedAt:timestamp});
    pump(job.id);return view(store.read(category,id));
  }
  function pump(id){
    if(jobs.has(id)||stopping)return jobs.get(id);
    const pending=(async()=>{let job=store.read(category,id);if(!job)return;
      for(;;){if(stopping)return;const shard=job.shards.find(s=>s.status==='queued');if(!shard)break;
        job=save(job,{shards:job.shards.map(s=>s.id===shard.id?{...s,status:'running',attempts:(s.attempts||0)+1,startedAt:now(),error:undefined}:s)});
        const controller=new AbortController();controllers.set(`${id}/${shard.id}`,controller);
        try{const result=await analyze({items:shard.items.map(({assetId})=>({assetId})),prompt:job.prompt,signal:controller.signal});if(stopping||controller.signal.aborted)throw Object.assign(new Error('分析已中断'),{code:'ABORTED'});
          store.write(cacheCategory,shard.cacheKey,{key:shard.cacheKey,result,createdAt:now()});
          job=save(job,{shards:job.shards.map(s=>s.id===shard.id?{...s,status:'completed',result,completedAt:now()}:s)});
        }catch(error){const interrupted=stopping||error?.code==='ABORTED';job=save(job,{shards:job.shards.map(s=>s.id===shard.id?{...s,status:interrupted?'interrupted':'failed',error:{code:error?.code||'DESKTOP_ANALYSIS_FAILED',message:String(error?.message||'视觉分析失败').slice(0,500)},finishedAt:now()}:s)});}
        finally{controllers.delete(`${id}/${shard.id}`);}
      }
      job=store.read(category,id);if(!job||stopping||!aggregate||job.aggregate?.status!=='queued'||!job.shards.every(s=>s.status==='completed'))return;
      job=save(job,{aggregate:{status:'running',startedAt:now()}});const controller=new AbortController();controllers.set(`${id}/aggregate`,controller);
      try{const result=await aggregate({prompt:job.prompt,shards:job.shards.map(s=>({index:s.index,items:s.items,result:s.result})),signal:controller.signal});if(stopping||controller.signal.aborted)throw Object.assign(new Error('汇总已中断'),{code:'ABORTED'});job=save(store.read(category,id),{aggregate:{status:'completed',result,completedAt:now()}});}
      catch(error){const interrupted=stopping||error?.code==='ABORTED';job=save(store.read(category,id),{aggregate:{status:interrupted?'interrupted':'failed',error:{code:error?.code||'DESKTOP_ANALYSIS_AGGREGATE_FAILED',message:String(error?.message||'跨片汇总失败').slice(0,500)},finishedAt:now()}});}
      finally{controllers.delete(`${id}/aggregate`);}
    })().finally(()=>{if(jobs.get(id)===pending)jobs.delete(id);});
    jobs.set(id,pending);return pending;
  }
  async function createWithBudget(args,resolver=resolveBudget){
    if(typeof resolver!=='function')return create(args);
    let budget;try{budget=await resolver(args);}catch(error){throw fail(error?.message||'无法核实视觉输入容量','DESKTOP_ANALYSIS_BUDGET',409);}
    return create({...args,budget});
  }
  function list(scope){const wanted={project:String(scope?.project||''),session:String(scope?.session||''),thread:String(scope?.thread||'')};return store.list(category).filter(job=>same(job.scope,wanted)).sort((a,b)=>b.createdAt-a.createdAt).map(job=>{const v=view(job);return {...v,shards:v.shards.map(({result,...shard})=>shard),aggregate:v.aggregate?{...v.aggregate,result:undefined}:undefined};});}
  function retry(id,scope,shardId=''){const job=authorize(id,scope);if(stopping)throw fail('分析服务正在停止','DESKTOP_ANALYSIS_STOPPING',503);const targets=job.shards.filter(s=>['failed','interrupted'].includes(s.status)&&(!shardId||s.id===shardId));if(!targets.length){if(!shardId&&aggregate&&['failed','interrupted'].includes(job.aggregate?.status)&&job.shards.every(s=>s.status==='completed')){const saved=save(job,{aggregate:{status:'queued'}});pump(id);return view(saved);}return view(job);}const ids=new Set(targets.map(s=>s.id));
    const saved=save(job,{shards:job.shards.map(s=>ids.has(s.id)?{...s,status:'queued',error:undefined}:s),...(aggregate?{aggregate:{status:'queued'}}:{})});pump(id);return view(saved);}
  // A process dying mid-request leaves an unknown charge. Never replay it
  // silently; only explicit retry moves it back to queued.
  for(const job of store.list(category)){let changed=false;const shards=job.shards.map(s=>{if(s.status!=='running')return s;changed=true;return {...s,status:'interrupted',error:{code:'DESKTOP_ANALYSIS_INTERRUPTED',message:'上次运行中断，结果未知；请核对渠道后决定是否重试。'}}});let aggregate=job.aggregate;if(aggregate?.status==='running'){aggregate={...aggregate,status:'interrupted',error:{code:'DESKTOP_ANALYSIS_AGGREGATE_INTERRUPTED',message:'跨片汇总中断，结果未知。'}};changed=true;}if(changed)store.write(category,job.id,{...job,shards,aggregate,revision:(job.revision||0)+1,updatedAt:now()});if(shards.some(s=>s.status==='queued')||aggregate?.status==='queued'&&shards.every(s=>s.status==='completed'))pump(job.id);}
  return {create,createWithBudget,list,get:(id,scope)=>view(authorize(id,scope)),retry,wait:(id)=>jobs.get(id)||Promise.resolve(),close:async()=>{stopping=true;for(const controller of controllers.values())controller.abort();await Promise.allSettled([...jobs.values()]);}};
}
