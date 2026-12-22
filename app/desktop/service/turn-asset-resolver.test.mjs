import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from './store.js'
import { createAssetCatalog } from './asset-catalog.js'
import { sourceBook, availableTools, runAgent } from './chat-agent.js'
import { createTurnAssetResolver } from './turn-asset-resolver.js'
import { turnAssetWindow } from './agent-image-context.js'

test('request resolver binds verified refs in requested order, deduplicates slots, and respects removal', async t => {
  const dir=await mkdtemp(join(tmpdir(),'turn-assets-')),store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})})
  const assets=new Map([['a',{id:'a',name:'原图 A',mime:'image/png',sha256:'sha-a'}],['b',{id:'b',name:'原图 B',mime:'image/png',sha256:'sha-b'}]]),assetReader={get:id=>assets.get(id)}
  const catalog=createAssetCatalog({store,assets:assetReader}),scope={project:'p',session:'s',thread:'t',account:'acct'},collection=catalog.ensure(scope),added=catalog.append(collection.id,scope,['a','b'])
  const book=sourceBook({turnContext:{},sessionId:''},[],{tasks:{get:()=>null},assets:assetReader,store:{chat:()=>null,list:()=>[]},scopedImages:null,collection:catalog.get(collection.id,scope)})
  const resolver=createTurnAssetResolver({catalog,collectionId:collection.id,scope,assets:assetReader,book,verifyOriginal:row=>row})
  await assert.rejects(()=>resolver.resolve([]),e=>e.code==='ASSET_REFS_INVALID')
  await assert.rejects(()=>resolver.resolve(['missing']),e=>e.code==='ASSET_REF_UNAVAILABLE')
  const ordered=await resolver.resolve([added.added[1],added.added[0],added.added[1]])
  assert.deepEqual(ordered,[{ref:added.added[1],sourceNumber:1},{ref:added.added[0],sourceNumber:2}])
  assert.equal(book.input.length,2);assert.equal(book.input[0].attached,false);assert.equal(book.input[0].origin,'history')
  assert.deepEqual(await resolver.resolve([added.added[0]]),[{ref:added.added[0],sourceNumber:2}])
  assert.equal(book.input.length,2)
  catalog.remove(collection.id,scope,added.added[0])
  await assert.rejects(()=>resolver.resolve([added.added[0]]),e=>e.code==='ASSET_REF_UNAVAILABLE')
})

test('transient verified task inputs resolve only inside this turn and cannot revive removed assets', async t => {
  const dir=await mkdtemp(join(tmpdir(),'turn-inputs-')),store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})})
  const assets=new Map([['old',{id:'old',name:'历史原图',mime:'image/png',sha256:'sha-old'}]]),assetReader={get:id=>assets.get(id)}
  const catalog=createAssetCatalog({store,assets:assetReader}),scope={project:'p',session:'chat',thread:''},collection=catalog.ensure(scope)
  const task={id:'task-old',kind:'image',status:'confirmation_required',title:'历史待确认',prompt:'原任务',parameters:{},outputs:[],references:[{assetId:'old',role:'base'}],chatSession:'chat'}
  const make=()=>{
    const book=sourceBook({turnContext:{tasks:[task.id]},sessionId:'chat'},[],{tasks:{get:()=>task},assets:assetReader,store,scopedImages:{scope},collection})
    const resolver=createTurnAssetResolver({catalog,collectionId:collection.id,scope,assets:assetReader,book,verifyOriginal:row=>row})
    return {book,resolver}
  }
  const {book,resolver}=make(),ref=book.results[0].inputs[0].inputRef
  assert.ok(ref);assert.equal(resolver.hasCandidates,true)
  for (const vision of [false,true]) {
    const tools=availableTools({book,vision,material:{resolver},capabilities:{}}).map(t=>t.name)
    assert.ok(tools.includes('resolve_assets'));assert.equal(tools.includes('read_images'),vision)
  }
  assert.deepEqual(await resolver.resolve([ref]),[{ref,sourceNumber:1}])
  assert.equal(book.results[0].inputs[0].sourceNumber,1)
  assert.equal(book.stateSummary.recentTasks[0].inputs[0].canResolve,false)
  await assert.rejects(()=>make().resolver.resolve([ref]),e=>e.code==='ASSET_REF_UNAVAILABLE')
  const [member]=catalog.append(collection.id,scope,['old']).added
  catalog.remove(collection.id,scope,member)
  assert.equal(resolver.hasCandidates,false)
  await assert.rejects(()=>resolver.resolve([ref]),e=>e.code==='ASSET_REF_UNAVAILABLE')
})

const scope={project:'project',session:'s',thread:'',owner:'desktop',account:'local'}
const common={ownerUserId:scope.owner,agentImageScope:scope}
const message=(id,files=[],choice={})=>({...common,id,role:'user',files:files.map(assetId=>({assetId,kind:'image'})),agentImageChoice:choice})
function fixture(t,{history=true,choice={},verifyOriginal=async()=>{},task=null}={}) {
  const table=new Map(),store={read:(c,id)=>table.get(c+id),write:(c,id,v)=>(table.set(c+id,v),v),list:c=>[...table].filter(([k])=>k.startsWith(c)).map(([,v])=>v)}
  const assets=new Map(['blue','red','future','foreign'].map(id=>[id,{id,kind:'image',mime:'image/png',name:id+'.png',sha256:'hash-'+id}]))
  const catalog=createAssetCatalog({store,assets}),collectionId=catalog.ensure(scope).id
  const [blue,red,future,foreign]=catalog.append(collectionId,scope,[...assets.keys()]).added
  const current=message('now',[],choice)
  const saved={messages:[message('before',['blue','red']),{...common,id:'reply',role:'assistant',parentMessageId:'before',customApiTasks:task?[{id:task.id}]:[]},
    {...message('another',['foreign']),agentImageScope:{...scope,account:'other'}},current,message('later',['future'])]}
  const window=turnAssetWindow(saved,current,scope,history)
  const body={sessionId:scope.session,turnContext:{projectId:scope.project,history,taskAttachments:{}},messages:[{role:'user',content:'继续上面的图'}]}
  const book=sourceBook(body,[],{assets,store,tasks:{get:()=>task},scopedImages:{scope,message:current,window},collection:catalog.get(collectionId,scope)})
  const resolver=createTurnAssetResolver({catalog,collectionId,scope,assets,book,verifyOriginal})
  return {book,body,assets,store,catalog,collectionId,refs:{blue,red,future,foreign},resolver,material:{resolver,catalog,collectionId,scope}}
}

test('one turn window filters search, pagination, analysis and resolution before any bytes are read',async t=>{
  for(const options of [{history:false},{choice:{mode:'new'}},{choice:{taskId:'before',omit:['before:blue']}}]){
    const {resolver,refs,catalog,collectionId}=fixture(t,options),onlyRed=Boolean(options.choice?.omit)
    assert.equal(resolver.hasCandidates,onlyRed)
    assert.deepEqual(resolver.query({limit:1}).items.map(e=>e.refId),onlyRed?[refs.red]:[])
    assert.equal(resolver.query({text:'blue'}).total,0)
    for(const ref of [refs.blue,refs.future,refs.foreign]) {
      await assert.rejects(resolver.resolve([ref]),{code:'ASSET_REF_UNAVAILABLE'})
      assert.throws(()=>resolver.analysisRefs([ref]),{code:'ASSET_REF_UNAVAILABLE'})
    }
    if(onlyRed)assert.deepEqual(resolver.analysisRefs([]),[refs.red]);else assert.throws(()=>resolver.analysisRefs([]))
    for(const patch of [{account:'other'},{session:'other'},{owner:'other'},{project:'other'},{thread:'other'}]) {
      assert.equal(catalog.list({...scope,...patch}).length,0)
      assert.throws(()=>catalog.get(collectionId,{...scope,...patch}),{code:'DESKTOP_COLLECTION_SCOPE'})
    }
  }
  const now=message('last',['red']),saved={messages:[message('old',['blue']),message('new',[],{mode:'new'}),now]}
  const window=turnAssetWindow(saved,now,scope)
  assert.ok(!window.allows('blue') && window.allows('red'))
})

test('legacy catalogues import only chat-proven slots, including tombstones',t=>{
  const {store,assets}=fixture(t),catalog=createAssetCatalog({store,assets})
  const s={...scope,session:'legacy'}
  const old={id:'old',scope:{project:s.project,session:s.session,thread:s.thread},revision:1,entries:[
    {refId:'one',assetId:'red',displayNumber:1,active:true}, {refId:'two',assetId:'blue',displayNumber:2,active:false},
    {refId:'three',assetId:'foreign',displayNumber:3,active:true}]}
  store.write('assetCollection',old.id,old)
  const collection=catalog.ensure(s,'工作素材',id=>id!=='foreign')
  assert.notEqual(collection.id,old.id)
  assert.deepEqual(collection.entries.map(e=>[e.refId,e.active]),[['one',true],['two',false]])
  assert.deepEqual(catalog.sync(collection.id,s,['blue']).added,[])
  assert.equal(catalog.list({...s,account:'other'}).length,0)
})

test('a promoted fork can use inherited finished results, never unrelated parent inputs or another account',t=>{
  const {assets,store}=fixture(t),current=message('fork-turn')
  const saved={tree:{current:{at:'origin'}},messages:[{id:'snapshot',role:'assistant',ownerUserId:scope.owner,workflowProjectId:scope.project,
    customApiTasks:['one','two'].map(id=>({id,status:'completed'}))},current]}
  const window=turnAssetWindow(saved,current,scope)
  const tasks={get:id=>({id,chatSession:'parent',attachmentAccount:id==='one'?scope.account:'another',kind:'image',status:'completed',
    parameters:{},references:[{assetId:'foreign'}],outputs:[{id:id==='one'?'blue':'red'}]})}
  const book=sourceBook({sessionId:scope.session,turnContext:{projectId:scope.project}},[],{assets,store,tasks,scopedImages:{scope,window}})
  assert.deepEqual(book.results.map(r=>r.taskId),['one']);assert.deepEqual(book.results[0].inputs,[])
  assert.equal(book.numberFor('blue'),1);assert.equal(book.canAccess('red'),false);assert.equal(book.canAccess('foreign'),false)
})

test('a stale digest, failure on the second file, or concurrent removal never partially allocates numbers',async t=>{
  let f=fixture(t,{verifyOriginal:async row=>{if(row.assetId==='red')throw Error('missing')}})
  await assert.rejects(f.resolver.resolve([f.refs.blue,f.refs.red]),/missing/);assert.deepEqual(f.book.input,[])
  f=fixture(t,{verifyOriginal:async()=>{f.catalog.remove(f.collectionId,scope,f.refs.red)}})
  await assert.rejects(f.resolver.resolve([f.refs.blue]),{code:'ASSET_SCOPE_STALE'});assert.deepEqual(f.book.input,[])
  f=fixture(t,{task:{id:'pending',kind:'image',parameters:{},chatSession:scope.session,attachmentAccount:scope.account,references:[{assetId:'red',expectedOriginalSha256:'old-version'}]}})
  assert.equal(f.book.results[0].inputs[0].state,'changed')
  await assert.rejects(f.resolver.resolve([f.refs.red]),{code:'ASSET_CHANGED'});assert.deepEqual(f.book.input,[])
  f=fixture(t);f.assets.get('red').sha256='updated'
  await assert.rejects(f.resolver.resolve([f.refs.red]),{code:'ASSET_CHANGED'})
})

async function scenario(f,calls,review={verdict:'accept'}) {
  const observations=[],audits=[]
  const options={...f,vision:true,canvas:true,signal:new AbortController().signal,capabilities:{},stage(){}}
  const result=await runAgent({...options,feedback:async(_,c,values)=>observations.push(...values),ask:async input=>{
    if(input.review){audits.push(input.review.evidence);return {content:JSON.stringify(review)}}
    const op=calls.shift() || ['ask_user',{question:'请说明用途'}]
    return {native:true,tools:availableTools(options),toolCalls:[{id:'call',function:{name:op[0],arguments:JSON.stringify(op[1])}}]}
  }})
  return {result,observations,audits}
}
test('visual result pairs follow the deduplicated rows, not the original arguments',async t=>{
  const f=fixture(t),{red,blue}=f.refs
  const {observations:[read]}=await scenario(f,[['read_images',{refs:[red,red,blue]}]])
  assert.deepEqual(read.resolved,[{ref:red,sourceNumber:1},{ref:blue,sourceNumber:2}])
  assert.deepEqual(read.images.map(i=>i.assetId),['red','blue']);assert.deepEqual(read.numbers,[1,2])
  await assert.rejects(f.resolver.resolve(Array(9).fill(red),{limit:8}),{code:'ASSET_REFS_INVALID'})
})

test('a visual transport failure emits a single failed tool event, not a successful read',async t=>{
  const f=fixture(t),events=[],feedbacks=[]
  const options={...f,vision:true,canvas:true,signal:new AbortController().signal,capabilities:{},stage(){},trace:e=>events.push(e)}
  const steps=[['read_images',{refs:[f.refs.red]}],['ask_user',{question:'图片过大，请重新选择'}]]
  await runAgent({...options,ask:async()=>{
    const [name,args]=steps.shift()
    return {native:true,tools:availableTools(options),toolCalls:[{id:'call',function:{name,arguments:JSON.stringify(args)}}]}
  },feedback:async(_,calls,values)=>{
    if(values[0].images)throw Object.assign(Error('图片超过容量'),{code:'DESKTOP_ASSET_SIZE'})
    feedbacks.push(...values)
  }})
  assert.deepEqual(events.filter(e=>e.name==='read_images').map(e=>[e.status,e.errorCode]),[['failed','DESKTOP_ASSET_SIZE']])
  assert.equal(feedbacks.length,1);assert.equal(feedbacks[0].ok,false)
})

test('canvas checks per-target direct edges, reviews both encodings, accepts pure text and explicit pending slots',async t=>{
  const f=fixture(t);await f.resolver.resolve([f.refs.blue,f.refs.red])
  const node=(id,kind,dependsOn=[],extra={})=>({id,kind,title:id,goal:id,action:id,output:id,dependsOn,...extra})
  const info=node('brief','info',[],{title:'参考图待绑定'}), prompt=node('paint','image_prompt',['brief']),out=node('result','image_output',['paint'])
  const plan=(body,review)=>scenario(f,[['plan_canvas_workflow',{title:'示例',...body}]],review)
  const item={title:'目标',prompt:'目标描述',sources:[]}
  for(const arg of [{nodes:[info,prompt,out]},{count:1,items:[item]}]){
    const blocked=await plan(arg);assert.equal(blocked.result.workflow,undefined)
    assert.equal(blocked.observations[0].error.code,'WORKFLOW_SOURCE_MISSING');assert.equal(blocked.audits.length,1)
    const pure=await plan(arg,{verdict:'accept',textOnlyTargets:['paint','task1']});assert.ok(pure.result.workflow)
  }
  const missing=await plan({count:1,items:[{...item,requiredSources:[2]}]},{verdict:'accept',textOnlyTargets:['task1']})
  assert.equal(missing.observations[0].error.code,'WORKFLOW_SOURCE_MISSING');assert.equal(missing.audits.length,0)
  const direct=node('input','image_input',[],{source:2})
  const bad=await plan({nodes:[direct,{...prompt,dependsOn:['input'],requiredSources:[1]},out]})
  assert.equal(bad.observations[0].error.code,'WORKFLOW_SOURCE_MISSING')
  const ok=await plan({nodes:[direct,{...prompt,dependsOn:['input'],requiredSources:[2]},out]})
  assert.equal(ok.result.sources[0].assetId,'red');assert.equal(ok.result.workflow.nodes[0].sourceIndex,0)
  assert.deepEqual(ok.audits[0].tasks[0].references,[2])
  const draft={count:1,items:[{...item,pendingInput:true}]}
  assert.equal((await plan(draft)).result.workflow,undefined)
  const approved=await plan(draft,{verdict:'accept',allowPending:true})
  assert.equal(approved.result.workflow.nodes[0].pendingInput,true);assert.match(approved.result.content,/待绑定/)
})
