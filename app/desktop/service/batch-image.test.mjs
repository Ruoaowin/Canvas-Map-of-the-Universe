import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';
import { sourceBook } from './chat-agent.js';
import { compileMediaPlan, mediaTasksTool } from './batch-image-plan.js';
import { openStore } from './store.js';
import { programAcceptanceFacts } from './batch-acceptance.js';
import { createMediaSelectionService } from './media-selection.js';

const SHA = bytes => createHash('sha256').update(bytes).digest('hex');
const token = 'fixture-session-for-autonomous-task-orchestrator';
const mockOrigin = 'http://127.0.0.1:17351';
const postpone = ms => new Promise(resolve => setTimeout(resolve, ms));
const png = (r,g,b) => sharp({ create:{width:8,height:8,channels:3,background:{r,g,b}} }).png().toBuffer();
const call = (name,args) => ({name,args});
const scope = { project:'orchestrator-project', session:'orchestrator-session', thread:'' };

function authority() {
  let current = '', generation = 0, unavailable = false;
  function change(account, unhealthy = false) { current = account; unavailable = unhealthy; generation++; }
  async function resolveAgentAccount() {
    if (unavailable) throw desktopErrorFixture('当前账号暂时无法核验','DESKTOP_AGENT_ACCOUNT_UNAVAILABLE',503);
    const account = current, epoch = generation;
    return { account, assertCurrent() {
      if (current !== account || generation !== epoch || unavailable) throw desktopErrorFixture('账号已切换','DESKTOP_AGENT_ACCOUNT_CHANGED',409);
    } };
  }
  return { change, resolveAgentAccount };
}
function desktopErrorFixture(message,code,status) { return Object.assign(new Error(message),{code,status}); }

function catalog(count) {
  const entries = Array.from({length:count},(_,i)=>({ input:{assetId:`asset_${i+1}`,expectedOriginalSha256:SHA(Buffer.from(`source-${i+1}`))},label:`原图 ${i+1}`,attached:true,usable:true }));
  return { book:{ scoped:true,attachedCount:count,continued:true,input:entries.map((entry,i)=>({number:i+1,label:entry.label})),picked:numbers=>numbers.map(number=>{if(!Number.isInteger(number)||number<1||number>count||new Set(numbers).size!==numbers.length)throw desktopErrorFixture('请只选择工具目录中存在的图片编号，不能重复。','DESKTOP_AGENT_PROPOSAL',400);return entries[number-1];}) } };
}

test('generic plan: same asset may serve several tasks, several assets may serve one task, counts and tools are independent', () => {
  const {book} = catalog(4);
  const tasks = [
    { id:'extract_1', tool:'generate_image', title:'对象一', prompt:'提取第一个对象并保持外观', references:[1], count:1, region:'左侧' },
    { id:'extract_2', tool:'generate_image', title:'对象二', prompt:'提取第二个对象并保持外观', references:[1], count:3, region:'右侧' },
    { id:'merge', tool:'generate_image', title:'多图主图', prompt:'融合四个来源形成主视觉', references:[1,2,3,4], count:2, operation:'compose' },
    { id:'scene_a', tool:'generate_image', title:'场景 A', prompt:'把主体放入场景 A', references:[2], count:1 },
    { id:'scene_b', tool:'generate_image', title:'场景 B', prompt:'把主体放入场景 B', references:[2], count:1 },
    { id:'video', tool:'generate_video', title:'动态展示', prompt:'生成主体缓慢旋转的展示视频', references:[2,3], count:1, duration:5 },
  ];
  // Deliberately identical prompts/references are still separate model decisions.
  tasks.push({ id:'repeat_scene', tool:'generate_image', title:'再做一次场景 A', prompt:'把主体放入场景 A', references:[2], count:1 });
  const plan = compileMediaPlan({goal:'把素材组织成多个可独立交付的结果',tasks},book,{sessionId:'s'},{brief:'先理解素材',choice:'按你的方案执行'});
  assert.equal(plan.rows.length,7);
  assert.deepEqual(plan.rows.map(row=>row.tool),['generate_image','generate_image','generate_image','generate_image','generate_image','generate_video','generate_image']);
  assert.deepEqual(plan.rows.map(row=>row.count),[1,3,2,1,1,1,1]);
  assert.deepEqual(plan.rows[0].bindings.map(row=>row.number),[1]);
  assert.deepEqual(plan.rows[1].bindings.map(row=>row.number),[1]);
  assert.deepEqual(plan.rows[2].bindings.map(row=>row.number),[1,2,3,4]);
  assert.equal(plan.rows[5].draft.kind,'video');
  assert.equal(plan.rows[1].prompt,'提取第二个对象并保持外观');
  assert.equal(plan.rows[1].region,'右侧');
  assert.equal(plan.rows[0].draft.body.referenceImages[0].assetId,'asset_1');
  assert.equal(mediaTasksTool.name,'plan_media_tasks');
  assert.ok(!JSON.stringify(mediaTasksTool).match(/styleKey|colorKey|requestedProductCount|白底|服装/));
  const textOnly=compileMediaPlan({goal:'纯文本生成',tasks:[{tool:'generate_image',title:'海报',prompt:'设计一张原创海报',references:[]}]},catalog(0).book,{sessionId:'s'});
  assert.equal(textOnly.rows[0].draft.kind,'image');assert.deepEqual(textOnly.rows[0].bindings,[]);
});

test('generic plan rejects only invalid resources, parameters and dependency graphs', () => {
  const {book} = catalog(2);
  const compile = tasks => compileMediaPlan({goal:'测试',tasks},book,{sessionId:'s'});
  const base = {tool:'generate_image',title:'任务',prompt:'执行',references:[1]};
  assert.throws(()=>compile([{...base,references:[3]}]),/图片编号/);
  assert.throws(()=>compile([{...base,references:Array.from({length:9},()=>1)}]),/最多 8/);
  assert.throws(()=>compile([{...base,id:'a'},{...base,id:'a'}]),/唯一的短标识/);
  assert.throws(()=>compile([{...base,tool:'shell'}]),/仅支持/);
  assert.throws(()=>compile([{...base,count:0}]),/count/);
  assert.throws(()=>compile([{...base,tool:'generate_video',count:2}]),/count/);
  assert.throws(()=>compile([{...base,dependsOn:['missing']}]),/不存在/);
  assert.throws(()=>compile([{...base,id:'self',dependsOn:['self']}]),/不存在/);
  assert.throws(()=>compile([{...base,id:'a',dependsOn:['b']},{...base,id:'b',dependsOn:['a']}]),/循环/);
  const dependent = compile([{...base,id:'base'},{...base,id:'poster',references:[],dependsOn:['base']}]);
  assert.equal(dependent.rows[1].draft.kind,'edit');
  assert.deepEqual(dependent.rows[1].draft.body.referenceImages,[{dependencyPlanId:'base'}]);
  assert.equal(dependent.rows[1].title,'任务');
});

async function makeFiles() {
  return Promise.all([['a.png',[235,60,45]],['b.png',[15,55,154]],['c.png',[242,87,64]],['d.png',[206,34,24]],['e.png',[210,199,148]]]
    .map(async ([name,rgb]) => { const bytes = await png(...rgb); return { name,rgb,bytes,sha256:SHA(bytes) }; }));
}

function mockOutbound(t,{decision,failure=()=>false,pause=()=>0,review,acceptanceReview,returnedCount,hangAfterAccept}={}) {
  const realFetch = globalThis.fetch, wires = [], finishes = [], chats = [], reviews = [], acceptanceReviews = [], output = new Map();
  let appOrigin, generationCount = 0, peak = 0, inFlight = 0;
  const handler = async (url, init) => {
    const address = new URL(url);
    if (address.origin === appOrigin) return realFetch(url,init);
    assert.equal(address.origin, mockOrigin, `Blocked non-fixture network: ${address.origin}`);
    if (address.pathname === '/v1/chat/completions') {
      const chat = JSON.parse(init.body); chats.push(chat);
      const auditSystem=String(chat.messages?.[0]?.content||'');
      if (auditSystem.startsWith('[BATCH_ACCEPTANCE_REVIEW]')) {
        chats.pop();
        const evidence=JSON.parse(chat.messages[1].content);
        const result=acceptanceReview ? await acceptanceReview(evidence) : {analysis:`回执分析：${evidence.facts.counts.failedTasks?'仍有失败项，需要处理。':'所有预期结果均已足额交付。'}`,retryTaskIds:evidence.facts.tasks.filter(item=>item.status==='failed').map(item=>item.taskId)};
        acceptanceReviews.push({evidence,result});
        return Response.json({choices:[{message:{content:JSON.stringify(result)},finish_reason:'stop'}]});
      }
      if (auditSystem.startsWith('[EXECUTION_FACT_AUDIT]') || auditSystem.startsWith('[PLAN_COMPLETENESS_AUDIT]')) {
        chats.pop();
        const verdict=review?.(chat) || {verdict:'accept',reason:'grounded'};
        reviews.push({chat,verdict});
        return Response.json({choices:[{message:{content:JSON.stringify(verdict)},finish_reason:'stop'}]});
      }
      const answer = decision(chat);
      if (typeof answer === 'string') return Response.json({choices:[{message:{content:answer},finish_reason:'stop'}]});
      if (answer == null) return Response.json({choices:[{message:{content:'好的。'},finish_reason:'stop'}]});
      const tool = { id:`fixture-call-${generationCount}-${chats.length}`,type:'function',function:{name:answer.name,arguments:JSON.stringify(answer.args)} };
      return Response.json({choices:[{message:{content:'',tool_calls:[tool]},finish_reason:'tool_calls'}]});
    }
    assert.ok(['/v1/images/edits','/v1/images/generations'].includes(address.pathname),address.pathname);
    const request = new Request(address, init), refs = [];
    const body = address.pathname.endsWith('/edits') ? await request.formData() : await request.json();
    const fields = body instanceof FormData ? Object.fromEntries([...body].filter(([name])=>name !== 'image[]')) : body;
    if (body instanceof FormData) for (const [index,file] of body.getAll('image[]').entries()) refs.push({order:index+1,filename:file.name,mime:file.type,sha256:SHA(Buffer.from(await file.arrayBuffer()))});
    const sequence = ++generationCount;
    const row = {sequence,requestId:request.headers.get('idempotency-key'),path:address.pathname,prompt:fields.prompt,modelName:fields.model,candidateCount:Number(fields.n ?? fields.count ?? 1),refs,startedAt:Date.now()};
    wires.push(row); inFlight++; peak=Math.max(peak,inFlight);
    try {
      const delay = pause(row);
      if (delay) await postpone(delay);
      if (hangAfterAccept?.(row)) return await new Promise((resolve,reject)=>{
        if (init.signal?.aborted) return reject(init.signal.reason);
        init.signal?.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
      });
      const rejected=failure(row);
      if (rejected) return Response.json({error:{message:'fixture provider rejected item'}},{status:typeof rejected==='number'?rejected:422});
      const result=[];
      for(let i=0;i<(returnedCount?.(row) ?? row.candidateCount);i++) { const bytes=await png((sequence*17+i)%256,(sequence*29+i)%256,115); result.push({b64_json:bytes.toString('base64')}); output.set(`${row.requestId}/${i+1}`,SHA(bytes)); }
      return Response.json({data:result});
    } finally { row.finishedAt=Date.now(); finishes.push(sequence); inFlight--; }
  };
  globalThis.fetch=handler;
  const restore=()=>{if(globalThis.fetch===handler)globalThis.fetch=realFetch;};
  t.after(restore);
  return {wires,finishes,chats,reviews,acceptanceReviews,output,restore,install:()=>{globalThis.fetch=handler;},setAppOrigin:value=>{appOrigin=value;},peak:()=>peak,resetPeak:()=>{peak=0;},inFlight:()=>inFlight};
}

async function serviceFixture(t,{mock,assets=[],account=authority(),dataDir:existingDir}={}) {
  const base=process.env.BATCH_TEST_TMP || join(import.meta.dirname,'..','..','node_modules','.cache');
  await mkdir(base,{recursive:true});
  const dataDir=existingDir || await mkdtemp(join(base,'.orchestrator-fixture-'));
  const binding={references:[],root:'verified-root',continued:false};
  const service=await startDesktopService({dataDir,sessionToken:token,sealSecret:String,openSecret:String,
    platform:{status:async()=>({connected:false,account:null}),captureAttachmentAccount:account.resolveAgentAccount,request(){assert.fail('External platform calls are forbidden');}},
    agentImageContracts:{resolveAgentAccount:account.resolveAgentAccount,async resolveAgentTurnImages(){
      return {references:binding.references,continued:binding.continued,taskId:binding.root,scope:{project:scope.project,session:scope.session,thread:scope.thread,account:''}};
    }},
  });
  mock.setAppOrigin(service.origin);
  t.after(async()=>{await service.close();if(!existingDir)await rm(dataDir,{recursive:true,force:true});});
  const req=async(path,body,method=body===undefined?'GET':'POST',expected=200)=>{
    const response=await fetch(service.origin+path,{method,headers:{'x-walangx-desktop-session':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    const payload=await response.json();assert.equal(response.status,expected,JSON.stringify(payload));return payload;
  };
  await req('/api/desktop/connections/orchestrator-fixture',{baseUrl:mockOrigin,protocol:'openai',models:[
    {id:'fixture-vision',model:'fixture-vision',adapter:'chat_completions',capabilities:['agent','vision'],tools:true},
    {id:'fixture-image',model:'fixture-image',adapter:'openai-images',capabilities:['text-to-image','image-to-image','image-compose']},
  ]},'PUT');
  for(const feature of ['vision','agent','text-to-image','image-to-image','image-compose']){const candidate={source:'custom',modelId:['vision','agent'].includes(feature)?'fixture-vision':'fixture-image'};await req(`/api/desktop/routes/${feature}`,{candidates:[candidate],default:candidate},'PUT');}
  const entries=[];
  for(const file of assets){const uploaded=(await req('/api/canvas/images',{images:[{name:file.name,mime:'image/png',base64:file.bytes.toString('base64')}]})).items[0];entries.push({...file,...uploaded});}
  binding.references=entries.map(file=>({assetId:file.id,expectedOriginalSha256:file.sha256}));
  const chat=async(expected=200,options={})=>req('/api/chat',{stream:false,sessionId:scope.session,idempotencyKey:randomUUID(),turnContext:{projectId:scope.project,taskAttachments:{projectId:scope.project,thread:'',messageId:'server-verified-turn'}},messages:[{role:'user',content:'按我的要求完成'}],...options},'POST',expected);
  const basePath=id=>`/api/desktop/image-batches/${id}`;
  const status=async batch=>(await req(`${basePath(batch.batchProposalId)}?${new URLSearchParams(scope)}`)).batch;
  const wait=async(batch,until=value=>value.status!=='running')=>{for(let count=0;count<240;count++){const current=await status(batch);if(until(current))return current;await postpone(12);}assert.fail('task plan did not settle');};
  const mutate=(batch,action,body={},expected=200)=>req(`${basePath(batch.batchProposalId)}/${action}`,{scope,...body},'POST',expected);
  return {service,req,chat,entries,binding,status,wait,mutate,dataDir};
}

test('confirmed independent tasks use the configured real concurrency (8/4/2), queue overflow automatically and never double-submit',async t=>{
  const files=(await makeFiles()).slice(0,2), mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',{goal:'七项独立交付',tasks:Array.from({length:7},(_,i)=>({id:`job_${i+1}`,tool:'generate_image',title:`交付 ${i+1}`,prompt:`独立任务 ${i+1}`,references:[i%2+1],count:1}))}),pause:row=>30+(row.sequence%3)*8});
  const fixture=await serviceFixture(t,{mock,assets:files});
  let generated=0;
  for(const limit of [8,4,2]){
    mock.resetPeak();
    const settings=await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:limit},'PUT');
    assert.equal(settings.maxConcurrentTasks,limit);
    const result=await fixture.chat();assert.ok(result.batch,`${JSON.stringify(result)} ${JSON.stringify(mock.chats.at(-1)?.messages?.at(-1)?.content)}`);
    const batch=result.batch;assert.equal(batch.status,'confirmation_required');assert.equal(batch.items.length,7);assert.equal(mock.wires.length,generated);
    const started=await fixture.mutate(batch,'confirm');
    assert.equal(started.batch.concurrency.maxConcurrentTasks,limit);
    const before=mock.wires.length;
    const done=await fixture.wait(batch);
    assert.equal(done.status,'completed');assert.equal(done.completed,7);assert.equal(mock.peak(),Math.min(limit,7),`limit ${limit} must be the observed peak`);
    assert.equal(mock.wires.length,before+7);
    generated+=7;
    await fixture.mutate(batch,'confirm');
    await postpone(40);
    assert.equal(mock.wires.length,before+7,'confirm replay is a read and never resubmits');
  }
  assert.equal(mock.wires.length,21);
});

test('partial failures preserve completed outputs, retry only the failed task, and dependency results feed successors',async t=>{
  const files=await makeFiles();
  const plan={goal:'先生成独立成图，再基于结果制作海报',tasks:[
    {id:'source',tool:'generate_image',title:'原始成图',prompt:'步骤A 原始成图',references:[1],count:1},
    {id:'poster',tool:'generate_image',title:'依赖海报',prompt:'步骤B 海报',references:[],dependsOn:['source'],count:1},
    {id:'independent',tool:'generate_image',title:'独立图',prompt:'步骤C 独立图',references:[2],count:1},
    {id:'flaky',tool:'generate_image',title:'会失败的图',prompt:'步骤D 待恢复',references:[3],count:1},
    {id:'afterFlaky',tool:'generate_image',title:'恢复后的依赖项',prompt:'步骤E 恢复后',references:[4],dependsOn:['flaky'],count:1},
  ]};
  let flakyAttempts=0;
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),pause:row=>row.prompt.includes('步骤A')?70:15,failure:row=>{if(row.prompt.includes('步骤D')){flakyAttempts++;return flakyAttempts===1;}return false;}});
  const fixture=await serviceFixture(t,{mock,assets:files});
  await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:2},'PUT');
  const created=await fixture.chat();const batch=created.batch;assert.equal(batch.items.length,5);
  await fixture.mutate(batch,'confirm');
  const first=await fixture.wait(batch);
  assert.equal(first.status,'partial');assert.equal(first.completed,3);assert.equal(first.failed,2);
  assert.equal(first.acceptance.status,'ready');assert.equal(first.acceptance.source,'program+agent');assert.match(first.acceptance.summary,/计划 5 项，预期 5 个结果；3 项任务结束，实际取得 3 个结果/);assert.match(first.acceptance.summary,/2 项失败/);
  assert.deepEqual(first.acceptance.failedTaskIds.sort(),first.items.filter(item=>item.status==='failed').map(item=>item.taskId).sort());
  assert.ok(first.acceptance.retryTaskIds.every(id=>first.items.find(item=>item.taskId===id)?.status==='failed'));
  const byTitle=title=>first.items.find(item=>item.title===title);
  const a=byTitle('原始成图'), b=byTitle('依赖海报'), c=byTitle('独立图'), flaky=byTitle('会失败的图'), child=byTitle('恢复后的依赖项');
  assert.equal(a.status,'completed');assert.equal(b.status,'completed');assert.equal(c.status,'completed');assert.equal(flaky.status,'failed');assert.equal(child.status,'failed');
  const wireOf=prompt=>mock.wires.find(row=>row.prompt.startsWith(prompt));
  const wireA=wireOf('步骤A'),wireB=wireOf('步骤B'),wireC=wireOf('步骤C'),wireD=mock.wires.find(row=>row.prompt.startsWith('步骤D'));
  assert.ok(wireB.startedAt>=wireA.finishedAt,'dependent task starts only after prerequisite completed');
  assert.deepEqual(wireB.refs.map(row=>row.sha256),[a.outputs[0].sha256]);
  assert.equal(wireC.refs[0].sha256,files[1].sha256);
  assert.equal(mock.wires.filter(row=>row.prompt.startsWith('步骤E')).length,0,'blocked dependent task has no upstream request');
  assert.match(child.error.message,/会失败的图.*未能完成/);
  const completedBefore=Object.fromEntries(first.items.filter(item=>item.status==='completed').map(item=>[item.taskId,item]));
  const failsBefore=mock.wires.length;
  await Promise.all([fixture.mutate(batch,'retry',{targetId:flaky.targetId,attempt:flaky.attempt}),fixture.mutate(batch,'retry',{targetId:flaky.targetId,attempt:flaky.attempt})]);
  const afterRetry=await fixture.wait(batch);
  assert.equal(afterRetry.status,'partial');assert.equal(afterRetry.completed,4);assert.equal(afterRetry.failed,1);
  assert.equal(mock.wires.length,failsBefore+1);assert.equal(flakyAttempts,2);
  for(const [id,item] of Object.entries(completedBefore))assert.deepEqual(afterRetry.items.find(row=>row.taskId===id),item);
  assert.equal(afterRetry.items.find(item=>item.taskId===flaky.taskId).status,'completed');
  assert.equal(afterRetry.items.find(item=>item.taskId===child.taskId).status,'failed');
  const flakyResult=afterRetry.items.find(item=>item.taskId===flaky.taskId);
  await fixture.mutate(batch,'retry',{targetId:child.targetId,attempt:child.attempt});
  const complete=await fixture.wait(batch);
  assert.equal(complete.status,'completed',JSON.stringify(complete.items.map(item=>({title:item.title,status:item.status,attempt:item.attempt,error:item.error}))));assert.equal(complete.completed,5);assert.equal(mock.wires.length,failsBefore+2);
  assert.equal(complete.acceptance.verdict,'complete');assert.match(complete.acceptance.summary,/计划 5 项，预期 5 个结果；5 项任务完成并足额交付，实际取得 5 个结果/);assert.deepEqual(complete.acceptance.retryTaskIds,[]);
  assert.ok(mock.acceptanceReviews.length>=3,'review reruns after a retry changes the receipts');
  const wireChild=mock.wires.at(-1);assert.ok(wireChild.prompt.startsWith('步骤E'));assert.deepEqual(wireChild.refs.map(row=>row.sha256),[files[3].sha256,flakyResult.outputs[0].sha256]);
  assert.equal(new Set(complete.items.map(item=>item.outputs[0].sha256)).size,5);
});

test('next turn receives verified plan items, failures and reusable result assets instead of only chat text',async t=>{
  const files=await makeFiles();
  const plan={goal:'先完成基础成图',tasks:[{id:'base',tool:'generate_image',title:'基础图',prompt:'生成基础图',references:[1],count:2}]};
  let phase=0;
  const mock=mockOutbound(t,{decision:()=>phase++===0?call('plan_media_tasks',plan):call('generate_image',{prompt:'基于上一轮成图再创作',sources:[2],count:1})});
  const fixture=await serviceFixture(t,{mock,assets:files.slice(0,1)});
  const first=await fixture.chat();await fixture.mutate(first.batch,'confirm');const done=await fixture.wait(first.batch);assert.equal(done.status,'completed');assert.equal(done.items[0].outputs.length,2);
  const next=await fixture.chat();
  assert.equal(next.tasks[0].status,'confirmation_required');assert.equal(next.tasks[0].feature,'image-to-image');
  const prompt=mock.chats.at(-1).messages[0].content;
  assert.match(prompt,/当前会话的可核验工作状态/);assert.match(prompt,/先完成基础成图/);assert.match(prompt,/基础图/);assert.match(prompt,/"status":"completed"/);assert.match(prompt,/"outputs":\[\{"number":2/);assert.match(prompt,/任务「基础图」的结果 1/);assert.match(prompt,/本次附件 1/);
  assert.ok(!prompt.includes('styleKey'));
});

test('native tool validation errors go back to the model as structured tool receipts and it repairs the plan before any task exists',async t=>{
  const files=(await makeFiles()).slice(0,1);
  let proposal=0;
  const validTask={id:'scenes',tool:'generate_image',title:'五个不同场景',prompt:'为同一主体生成五个独立场景',references:[1],count:1};
  const mock=mockOutbound(t,{decision:()=>proposal++===0
    ? call('plan_media_tasks',{goal:'修复引用',tasks:[{...validTask,references:[99]}]})
    : call('plan_media_tasks',{goal:'同主体五个场景',tasks:Array.from({length:5},(_,i)=>({...validTask,id:`scene_${i+1}`,title:`场景 ${i+1}`,prompt:`保持主体一致，生成场景 ${i+1}`}))})});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const result=await fixture.chat();
  assert.ok(result.batch,JSON.stringify(result));
  assert.equal(result.batch.items.length,5);
  assert.equal(mock.chats.length,2);
  const correction=mock.chats[1].messages.at(-1);
  assert.equal(correction.role,'tool');
  const receipt=JSON.parse(correction.content);
  assert.equal(receipt.ok,false);
  assert.equal(receipt.error.code,'DESKTOP_AGENT_PROPOSAL');
  assert.match(receipt.error.message,/图片编号/);
  assert.deepEqual(receipt.recovery,{attempt:1,maxAttempts:3,remaining:2,instruction:'根据错误修正参数后重试；读取已有上下文能补齐的信息，不要假设任务已创建或已提交。若确实无法从上下文修正，再向用户询问关键缺口。'});
  assert.equal(mock.wires.length,0,'no generation side effects before confirmation');
  assert.equal(result.batch.items.filter(item=>item.draft).length,0);
  const done=await fixture.wait((await fixture.mutate(result.batch,'confirm')).batch);
  assert.equal(done.status,'completed');assert.equal(done.completed,5);
  assert.equal(new Set(done.items.map(item=>item.outputs[0].sha256)).size,5);
});

test('a claim of completed generation without any tool receipt is semantically revised before it can reach the user',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const mock=mockOutbound(t,{decision:()=> '已生成 7 张白底图。',review:({messages})=>{
    const evidence=JSON.parse(messages[1].content);
    assert.match(evidence.draft,/已生成/);
    assert.deepEqual(evidence.receipts.createdTasks,[]);assert.deepEqual(evidence.receipts.createdPlans,[]);
    return {verdict:'revise',reason:'没有任何写入工具或产物回执',correction:'目前还没有创建或提交生成任务，所以尚未生成图片。请确认可用素材与需求，我先为你准备待确认方案。'};
  }});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const answer=await fixture.chat();
  assert.match(answer.content,/尚未生成图片/);assert.doesNotMatch(answer.content,/已生成 7/);
  assert.equal(answer.tasks.length,0);assert.equal(answer.batch,undefined);assert.equal(mock.wires.length,0);assert.equal(mock.reviews.length,1);
});

test('independent semantic plan review catches omitted deliverables and reference omissions, then accepts the repaired plan',async t=>{
  const files=await makeFiles();
  let proposal=0,audits=0;
  const seven=Array.from({length:7},(_,i)=>({id:`item_${i+1}`,tool:'generate_image',title:`交付 ${i+1}`,prompt:`完成交付 ${i+1} 并保留参考对象`,references:[1],count:1}));
  const mock=mockOutbound(t,{decision:()=>{
    proposal++;
    return call('plan_media_tasks',{goal:'逐项完成用户要求的七个成品',tasks:proposal===1?seven.slice(0,3):seven});
  },review:({messages})=>{
    const evidence=JSON.parse(messages[1].content);audits++;
    if(proposal===1){assert.equal(evidence.tasks.length,3);return {verdict:'revise',reason:'用户明确需要七个独立成品，计划只有三项，遗漏四项'};}
    assert.equal(evidence.tasks.length,7);assert.ok(evidence.tasks.every(task=>task.references.includes(1)));return {verdict:'accept',reason:'七项均已覆盖且引用匹配'};
  }});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const answer=await fixture.chat();
  assert.equal(proposal,2);assert.equal(audits,2);assert.equal(answer.batch.items.length,7);
  assert.equal(mock.wires.length,0);
  const feedback=mock.chats[1].messages.at(-1);
  assert.match(feedback.content,/计划复核未通过/);assert.match(feedback.content,/遗漏四项/);
  const done=await fixture.wait((await fixture.mutate(answer.batch,'confirm')).batch);
  assert.equal(done.status,'completed');assert.equal(done.completed,7);
  assert.ok(mock.wires.every(row=>row.refs.length===1&&row.refs[0].sha256===files[0].sha256));
});

test('a single plan can contain thirty independent deliverables without asking the user to split them',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'连续完成三十个独立交付',tasks:Array.from({length:30},(_,i)=>({id:`delivery_${i+1}`,tool:'generate_image',title:`交付 ${i+1}`,prompt:`为第 ${i+1} 个目标生成独立图片`,references:[1],count:1}))};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan)});
  const fixture=await serviceFixture(t,{mock,assets:files});
  await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:4},'PUT');
  const answer=await fixture.chat();
  assert.equal(answer.batch.items.length,30);assert.equal(answer.batch.status,'confirmation_required');
  const done=await fixture.wait((await fixture.mutate(answer.batch,'confirm')).batch);
  assert.equal(done.status,'completed',JSON.stringify(done.items.filter(item=>item.status!=='completed').map(item=>({title:item.title,status:item.status,error:item.error}))));assert.equal(done.completed,30);assert.equal(mock.wires.length,30);assert.equal(mock.peak(),4);
  assert.equal(done.acceptance.verdict,'complete');assert.match(done.acceptance.summary,/计划 30 项，预期 30 个结果；30 项任务完成并足额交付/);assert.deepEqual(done.acceptance.retryTaskIds,[]);
});

test('post-execution acceptance automatically retries one transient failed item only, preserves successes and re-reviews the new receipts',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'自动恢复一次暂时故障',tasks:[
    {id:'stable',tool:'generate_image',title:'稳定成功项',prompt:'稳定成功',references:[1],count:1},
    {id:'transient',tool:'generate_image',title:'暂时失败项',prompt:'暂时失败一次',references:[1],count:1},
  ]};
  let transientAttempts=0;
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),failure:row=>{if(row.prompt.startsWith('暂时失败一次')){transientAttempts++;if(transientAttempts===1)return 429;}return false;}});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');
  const done=await fixture.wait(created.batch);
  assert.equal(done.status,'completed');assert.equal(done.completed,2);assert.equal(transientAttempts,2);
  assert.equal(mock.wires.filter(row=>row.prompt.startsWith('稳定成功')).length,1,'successful item is never executed again');
  assert.equal(mock.wires.filter(row=>row.prompt.startsWith('暂时失败一次')).length,2);
  assert.equal(done.autoRetries.length,1);assert.equal(done.autoRetries[0].fromAttempt,1);
  assert.equal(done.items.find(item=>item.title==='暂时失败项').attempt,2);
  assert.equal(done.acceptance.verdict,'complete');assert.match(done.acceptance.summary,/计划 2 项，预期 2 个结果；2 项任务完成并足额交付，实际取得 2 个结果/);
  assert.equal(mock.acceptanceReviews.length,2,'fresh receipts are reviewed after automatic recovery');
});

test('program-owned acceptance ignores a model claiming all succeeded when every real task failed',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'两项都必须交付',tasks:[{id:'a',tool:'generate_image',title:'交付 A',prompt:'失败项 A',references:[1],count:1},{id:'b',tool:'generate_image',title:'交付 B',prompt:'失败项 B',references:[1],count:1}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),failure:()=>422,acceptanceReview:()=>({verdict:'partial',summary:'全部成功，已经交付 2 张图片。',analysis:'模型分析：建议查看结果。',retryTaskIds:[]})});
  const fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);
  assert.equal(done.status,'failed');assert.equal(done.completed,0);assert.equal(done.returnedOutputs,0);assert.equal(done.failed,2);
  assert.equal(done.acceptance.verdict,'failed');assert.deepEqual(done.acceptance.counts,{plannedTasks:2,expectedOutputs:2,completedTasks:0,failedTasks:2,returnedOutputs:0,deliveredOutputs:0,fulfilledTasks:0,shortfallTasks:0,shortfallOutputs:0});
  assert.match(done.acceptance.summary,/实际没有取得可交付结果，2 项失败/);assert.doesNotMatch(done.acceptance.summary,/全部成功|已经交付/);assert.ok(!JSON.stringify(done.acceptance).includes('全部成功'));
  assert.equal(mock.wires.length,2);
});

test('program-owned partial acceptance does not adopt a model summary that hides one failed task',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'两项中允许部分失败但必须如实报告',tasks:[{id:'ok',tool:'generate_image',title:'成功项',prompt:'成功项',references:[1],count:1},{id:'bad',tool:'generate_image',title:'失败项',prompt:'失败项',references:[1],count:1}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),failure:row=>row.prompt.startsWith('失败项')?422:false,acceptanceReview:()=>({verdict:'complete',summary:'两项全部完成，已全部交付。',analysis:'另有 1 项失败，可稍后重试。',retryTaskIds:[]})});
  const fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);
  assert.equal(done.status,'partial');assert.equal(done.completed,1);assert.equal(done.failed,1);assert.equal(done.fulfilled,1);
  assert.equal(done.acceptance.verdict,'partial');assert.equal(done.acceptance.counts.returnedOutputs,1);assert.equal(done.acceptance.counts.deliveredOutputs,1);assert.equal(done.acceptance.counts.failedTasks,1);
  assert.match(done.acceptance.summary,/实际取得 1 个结果。1 项足额交付，0 项数量不足，1 项失败；尚缺 1 个结果/);assert.doesNotMatch(done.acceptance.summary,/全部完成|全部交付/);
  assert.equal(done.acceptance.analysis,'另有 1 项失败，可稍后重试。');
});

test('a completed task with only one of four requested results is partial, preserves that output and reports the shortfall',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'同一目标生成四个候选',tasks:[{id:'four',tool:'generate_image',title:'四候选',prompt:'生成四个候选',references:[1],count:4}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),returnedCount:()=>1});
  const fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);
  assert.equal(done.status,'partial');assert.equal(done.completed,1);assert.equal(done.fulfilled,0);assert.equal(done.expectedOutputs,4);assert.equal(done.returnedOutputs,1);assert.equal(done.shortfallOutputs,3);assert.equal(done.items[0].status,'completed');assert.equal(done.items[0].outputs.length,1);
  assert.equal(done.acceptance.verdict,'partial');assert.deepEqual({expected:done.acceptance.counts.expectedOutputs,returned:done.acceptance.counts.returnedOutputs,delivered:done.acceptance.counts.deliveredOutputs,short:done.acceptance.counts.shortfallOutputs},{expected:4,returned:1,delivered:1,short:3});
  assert.match(done.acceptance.summary,/预期 4 个结果；1 项任务结束，实际取得 1 个结果。0 项足额交付，1 项数量不足，0 项失败；尚缺 3 个结果/);
  assert.equal(mock.wires.length,1);assert.equal(done.items[0].attempt,1);assert.equal(done.autoRetries,undefined);
  assert.equal(done.items[0].outputs[0].sha256,mock.wires[0]?done.items[0].outputs[0].sha256:undefined);
});

test('an accepted-but-timed-out request is unknown, is not auto-retried, and manual reconciliation keeps the same logical operation id',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'超时先核对不自动重发',tasks:[{id:'slow',tool:'generate_image',title:'慢响应',prompt:'上游已接受但本地超时',references:[1],count:1}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),hangAfterAccept:row=>row.sequence===1});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const settings=await fixture.req('/api/desktop/settings');await fixture.req('/api/desktop/settings/canvas-results',{...settings.canvasResults,timeoutSeconds:1},'PUT');
  const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const failed=await fixture.wait(created.batch);
  assert.equal(failed.status,'failed');assert.equal(mock.wires.length,1);assert.equal(failed.autoRetries,undefined);assert.equal(failed.items[0].attempt,1);
  assert.equal(failed.items[0].submission.outcome,'unknown');assert.equal(failed.items[0].submission.state,'unknown');assert.equal(failed.items[0].submission.reason,'DESKTOP_IMAGE_TIMEOUT');assert.match(failed.items[0].error.message,/超时/);assert.equal(failed.acceptance.verdict,'failed');
  await fixture.req('/api/desktop/settings/canvas-results',{...settings.canvasResults,timeoutSeconds:360},'PUT');
  await fixture.mutate(created.batch,'retry',{targetId:failed.items[0].targetId,attempt:1});const recovered=await fixture.wait(created.batch);
  assert.equal(recovered.status,'completed');assert.equal(mock.wires.length,2);assert.equal(mock.wires[0].requestId,mock.wires[1].requestId);assert.equal(recovered.items[0].attempt,1);assert.equal(recovered.items[0].submission.operationId,mock.wires[0].requestId);
});

test('an uncertain gateway 503 is classified unknown and never automatically resent like an explicit 429 rejection',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'区分不确定网关错误和明确拒绝',tasks:[{id:'gateway',tool:'generate_image',title:'网关错误',prompt:'网关 503',references:[1],count:1},{id:'limited',tool:'generate_image',title:'限流拒绝',prompt:'明确限流 429',references:[1],count:1}]};
  let limitedRejected=0;
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),failure:row=>row.prompt.startsWith('网关 503')?503:row.prompt.startsWith('明确限流')&&++limitedRejected===1?429:false});
  const fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);
  const gateway=done.items.find(item=>item.title==='网关错误'),limited=done.items.find(item=>item.title==='限流拒绝');
  assert.equal(gateway.status,'failed');assert.equal(gateway.submission.outcome,'unknown');assert.equal(gateway.attempt,1);assert.equal(mock.wires.filter(row=>row.prompt.startsWith('网关 503')).length,1);
  assert.equal(limited.status,'completed');assert.equal(limited.attempt,2);assert.equal(mock.wires.filter(row=>row.prompt.startsWith('明确限流')).length,2);assert.equal(done.autoRetries.length,1);assert.equal(done.autoRetries[0].taskId,limited.taskId);
  assert.equal(done.status,'partial');assert.equal(done.acceptance.counts.returnedOutputs,1);assert.equal(done.acceptance.counts.failedTasks,1);
});

test('a persisted reviewing acceptance from a dead instance is reviewed again after restart without regenerating any task',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'验收阶段中断后恢复',tasks:[{id:'only',tool:'generate_image',title:'唯一任务',prompt:'只生成一次',references:[1],count:1}]};
  let releaseFirst,firstStartedResolve;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve});
  const firstStarted=new Promise(resolve=>{firstStartedResolve=resolve});
  let calls=0;
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),acceptanceReview:async evidence=>{
    calls++;
    if(calls===1){firstStartedResolve();return await firstGate;}
    return {analysis:'新的实例根据原回执重新验收完成。',retryTaskIds:[]};
  }});
  const first=await serviceFixture(t,{mock,assets:files});const created=await first.chat();await first.mutate(created.batch,'confirm');
  await Promise.race([firstStarted,postpone(3000).then(()=>assert.fail('first acceptance never started'))]);
  const reader=openStore(first.dataDir);assert.equal(reader.read('imageBatch',created.batch.batchProposalId).acceptance.status,'reviewing');
  const second=await serviceFixture(t,{mock,dataDir:first.dataDir,account:first.binding?undefined:authority()});
  let recovered;
  for(let i=0;i<160;i++){recovered=reader.read('imageBatch',created.batch.batchProposalId);if(recovered.acceptance?.status==='ready')break;await postpone(25);}
  assert.equal(recovered.acceptance.status,'ready',JSON.stringify(recovered.acceptance));assert.equal(recovered.acceptance.verdict,'complete');assert.match(recovered.acceptance.summary,/计划 1 项，预期 1 个结果；1 项任务完成并足额交付/);assert.equal(calls,2);
  assert.equal(mock.wires.length,1,'restart re-reviews evidence and does not regenerate the finished task');assert.equal(mock.autoRetries,undefined);assert.equal(recovered.autoRetries,undefined);assert.equal(recovered.items.length,1);
  releaseFirst();await first.service.close();await second.service.close();reader.close();
});

test('a durable reserved auto-retry survives a crash in the gap before batchAttempt updates, executes once on restart and never repeats',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'重试登记后中断仍能恢复',tasks:[{id:'one',tool:'generate_image',title:'一次恢复',prompt:'只可自动重发一次',references:[1],count:1}]};
  let firstPoolAttempts=0;
  const firstMock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),failure:row=>{
    if(!row.prompt.startsWith('只可自动重发一次'))return false;
    firstPoolAttempts++;
    return firstPoolAttempts===1?429:false;
  }});
  const first=await serviceFixture(t,{mock:firstMock,assets:files});const created=await first.chat();await first.mutate(created.batch,'confirm');const done=await first.wait(created.batch);
  assert.equal(done.status,'completed');assert.equal(done.autoRetries.length,1);assert.equal(firstMock.wires.length,2);await first.service.close();
  const store=openStore(first.dataDir);const taskId=done.items[0].taskId;const task=store.read('task',taskId);const batch=store.read('imageBatch',created.batch.batchProposalId);
  assert.equal(task.batchAttempt,2);assert.equal(batch.autoRetries[0].state,'started');
  // Reconstruct the exact interrupted gap: durable recovery reservation exists,
  // but the task row still has its original attempt and explicit 429 rejection.
  store.write('task',taskId,{...task,batchAttempt:1,status:'failed',outputs:undefined,upstreamTaskId:undefined,error:{code:'CUSTOM_API_UPSTREAM_429',message:'限流明确拒绝'},submission:{operationId:task.id,state:'rejected',outcome:'rejected',attempt:1,reason:'CUSTOM_API_UPSTREAM_429'}});
  store.write('imageBatch',batch.id,{...batch,acceptance:undefined,autoRetries:batch.autoRetries.map(entry=>({...entry,state:'reserved',fromAttempt:1,operationId:task.id}))});store.close();
  firstMock.restore();
  const secondMock=mockOutbound(t,{decision:()=>{throw Error('unexpected new planning');}});
  const second=await serviceFixture(t,{mock:secondMock,dataDir:first.dataDir});
  let recovered;
  for(let i=0;i<160;i++){const rd=openStore(first.dataDir);recovered=rd.read('task',taskId);rd.close();if(recovered.status==='completed')break;await postpone(25);}
  assert.equal(recovered.status,'completed');assert.equal(recovered.batchAttempt,2);assert.equal(secondMock.wires.length,1,'only the durable reservation is consumed after restart');
  assert.equal(secondMock.wires[0].requestId,`${taskId}-attempt-2`);
  const rd=openStore(first.dataDir);const finalBatch=rd.read('imageBatch',batch.id);rd.close();
  assert.equal(finalBatch.autoRetries.length,1);assert.notEqual(finalBatch.autoRetries[0].state,'reserved');
  await postpone(180);assert.equal(secondMock.wires.length,1,'restart recovery is idempotent and cannot resend again');await second.service.close();
});

test('background monitor completes polling, acceptance and safe recovery with no frontend status poll',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'用户离开后后台也能验收',tasks:[{id:'bg',tool:'generate_image',title:'后台任务',prompt:'后台限流恢复',references:[1],count:1}]};
  let attempts=0;
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),pause:()=>25,failure:()=>++attempts===1?429:false});
  const fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();const started=await fixture.mutate(created.batch,'confirm');
  assert.match(started.batch.status,/running|partial|queued/);
  // Deliberately never call status/wait from this point until the raw durable record has converged.
  let raw;
  for(let i=0;i<200;i++){const rd=openStore(fixture.dataDir);raw=rd.read('imageBatch',created.batch.batchProposalId);rd.close();if(raw.acceptance?.status==='ready'&&raw.autoRetries?.length)break;await postpone(25);}
  assert.equal(raw.acceptance.status,'ready');assert.equal(raw.acceptance.verdict,'complete');assert.equal(raw.autoRetries.length,1);assert.equal(mock.wires.length,2);assert.equal(raw.acceptance.counts.returnedOutputs,1);
  const final=await fixture.status(created.batch);assert.equal(final.status,'completed');assert.equal(final.fulfilled,1);
});

test('pure receipt facts classify zero delivery as failed and underfilled completions as partial',()=>{
  const item=(status,count,returned)=>({taskId:`${status}-${returned}`,title:'t',status,count,outputs:Array.from({length:returned},()=> ({}))});
  assert.equal(programAcceptanceFacts({items:[item('failed',1,0),item('failed',2,0)]}).verdict,'failed');
  assert.equal(programAcceptanceFacts({items:[item('completed',1,1),item('failed',1,0)]}).verdict,'partial');
  const short=programAcceptanceFacts({items:[item('completed',4,1)]});assert.equal(short.verdict,'partial');assert.deepEqual(short.counts,{plannedTasks:1,expectedOutputs:4,completedTasks:1,failedTasks:0,returnedOutputs:1,deliveredOutputs:1,fulfilledTasks:0,shortfallTasks:1,shortfallOutputs:3});
  assert.equal(programAcceptanceFacts({items:[item('completed',4,4)]}).verdict,'complete');
});

test('model tools are read-only on query, and natural-language selection updates the pending plan monotonically without changing deliverables',async t=>{
  const files=(await makeFiles()).slice(0,2);
  const plan={goal:'四张参考的同款模型选择',tasks:[
    {id:'a',tool:'generate_image',title:'目标一',prompt:'仅生成目标一',references:[1],count:1},
    {id:'b',tool:'generate_image',title:'目标二',prompt:'仅生成目标二',references:[2],count:1},
  ]};
  let decisions=0,choiceCall=null;
  const mock=mockOutbound(t,{decision:()=>{
    decisions++;
    if(decisions===1)return call('list_media_models',{feature:'image-to-image',parameters:{ratio:'1:1',resolution:'1K',count:1}});
    if(decisions===2)return '当前默认为第一个候选，价格未知。';
    if(choiceCall&&decisions===4)return call('choose_media_model',choiceCall);
    if(decisions<=4)return call('plan_media_tasks',plan);
    return call('plan_media_tasks',plan);
  }});
  const fixture=await serviceFixture(t,{mock,assets:files});
  await fixture.req('/api/desktop/connections/provider-second',{baseUrl:mockOrigin,protocol:'openai',name:'第二供应商',models:[{id:'fixture-image-b',model:'same-real-model-name',label:'同名展示模型',adapter:'openai-images',capabilities:['text-to-image','image-to-image']}]},'PUT');
  const candidates=[{source:'custom',modelId:'fixture-image'},{source:'custom',modelId:'fixture-image-b'}];
  for(const feature of ['image-to-image','text-to-image'])await fixture.req('/api/desktop/routes/'+feature,{candidates,default:candidates[0]},'PUT');
  const listing=await fixture.chat();
  assert.equal(listing.tasks.length,0);assert.equal(listing.batch,undefined);assert.equal(mock.wires.length,0);
  const receipt=JSON.parse(mock.chats.at(-1).messages.at(-1).content);
  if(!receipt.currentDefault)throw Error(JSON.stringify(receipt).slice(0,1800));assert.equal(receipt.planId??null,null);assert.equal(receipt.currentDefault.billing.display,'价格未知');assert.equal(receipt.currentDefault.billing.price,null);assert.equal(receipt.groups[0].candidates.length,2);assert.ok(receipt.groups[0].candidates.every(c=>c.ref&&c.provider&&c.modelName));assert.ok(!JSON.stringify(receipt).match(/baseUrl|apiKey|credential|127\.0\.0\.1/),JSON.stringify(receipt));
  const created=await fixture.chat(),batch=created.batch;assert.equal(batch.items.length,2);assert.equal(batch.revision,0);assert.equal(mock.wires.length,0);
  const catalog=await fixture.req(`/api/desktop/generation-plans/${batch.batchProposalId}/models`);assert.equal(catalog.groups.length,1);assert.equal(catalog.groups[0].taskCount,2);assert.equal(catalog.groups[0].candidates.length,2);assert.equal(catalog.priceNotice,'价格未知；不按零元计算');
  const second=catalog.groups[0].candidates.find(c=>c.modelName==='same-real-model-name');assert.ok(second);assert.notEqual(second.provider,catalog.groups[0].candidates.find(c=>c.modelName!==second.modelName).provider);
  // “换第二个” is understood by the model, which calls the same atomic service
  // as the dropdown; there is no natural-language keyword router on the server.
  const ref=second.ref,staleRevision=catalog.revision;choiceCall={planId:batch.batchProposalId,revision:staleRevision,snapshotId:catalog.snapshotId,candidateRef:ref,groupKey:catalog.groups[0].key};
  const chosen=await fixture.chat();assert.match(chosen.content,/已切换 2 项任务/);assert.match(chosen.content,/价格未知/);assert.equal(mock.wires.length,0);
  const updated=chosen.modelSelection;assert.ok(updated);
  assert.equal(updated.revision,1);assert.equal(updated.groups[0].selectedRef,ref);assert.equal(updated.pricePreview.display,'价格未知');assert.equal(updated.pricePreview.affectedTasks,2);
  const reader=openStore(fixture.dataDir);const stored=reader.read('imageBatch',batch.batchProposalId);const tasks=stored.items.map(item=>reader.read('task',item.taskId));assert.ok(tasks.every(task=>task.selection.modelId==='fixture-image-b'));assert.ok(tasks.every(task=>task.prompt===plan.tasks.find(row=>row.title===task.title).prompt));assert.ok(tasks.every(task=>task.parameters.count===1&&task.references.length===1));assert.equal(stored.modelSelection.g1.ref,ref);reader.close();
  await fixture.req(`/api/desktop/image-batches/${batch.batchProposalId}/confirm`,{scope,revision:staleRevision},'POST',409);
  await fixture.mutate(batch,'confirm',{revision:1});const done=await fixture.wait(batch);assert.equal(done.status,'completed');assert.equal(done.acceptance.verdict,'complete');assert.equal(mock.wires.length,2);assert.ok(mock.wires.every(row=>row.modelName==='same-real-model-name'));
  await fixture.req(`/api/desktop/generation-plans/${batch.batchProposalId}/model-selection`,{revision:1,snapshotId:catalog.snapshotId,candidateRef:catalog.groups[0].candidates.find(c=>c.ref!==ref).ref,groupKey:'g1'},'PUT',409);
  choiceCall=null;decisions=5;const next=await fixture.chat();assert.equal(next.batch.items.length,2);const reader2=openStore(fixture.dataDir);assert.ok(next.batch.items.every(item=>reader2.read('task',item.taskId).selection.modelId==='fixture-image'),'a new plan still uses the original default, not the previous plan override');reader2.close();
});

test('model selection splits groups by real compatibility, persists revision, and rejects offline candidates or changed prices at confirmation',async t=>{
  const base=process.env.BATCH_TEST_TMP||join(import.meta.dirname,'..','node_modules','.cache');const dir=await mkdtemp(join(base,'.media-groups-'));const store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})});
  const option=(value,modelName,limits,billing={unit:'次',price:null})=>({value,source:'custom',provider:'供应商甲',modelName,label:modelName,limits,billing});
  let price=10,offline=false;
  const models={async generationOptions(feature){if(feature.includes('video'))return [option('desktop:v1','视频一',{ratios:['16:9'],resolutions:['720p'],counts:{min:1,max:4}})];return [option('desktop:m1','方形一',{ratios:['1:1'],resolutions:['1K'],counts:{min:1,max:1}},{unit:'张',price}),option('desktop:m2','宽屏二',{ratios:['16:9'],resolutions:['2K'],counts:{min:1,max:4}},{unit:'张',price:null})].filter(()=>!offline);},async select(feature,value){return {source:'custom',modelId:String(value).replace(/^desktop:/,''),model:{}};}};
  const selection=createMediaSelectionService({store,models});
  const mk=(id,feature,parameters,extra={})=>({id,feature,parameters,status:'confirmation_required',kind:feature.includes('video')?'video':'image',selection:{source:'custom',modelId:'m1'},...extra});
  const tasks=[mk('a','text-to-image',{ratio:'1:1',resolution:'1K',count:1}),mk('b','text-to-image',{ratio:'16:9',resolution:'2K',count:3}),mk('v','text-to-video',{ratio:'16:9',resolution:'720p',count:1})];for(const task of tasks)store.write('task',task.id,task);
  const batch={id:'plan-groups',confirmed:false,revision:0,modelSelection:{},items:tasks.map(task=>({taskId:task.id})),scope:{project:'p',session:'s',thread:''}};store.write('imageBatch',batch.id,batch);
  const {result:first,snapshot}=await selection.discover({planId:batch.id});assert.equal(first.groups.length,3);assert.deepEqual(first.groups.map(g=>[g.features[0],g.taskCount]),[['text-to-image',1],['text-to-image',1],['text-to-video',1]]);
  const wide=first.groups[1],wideModel=wide.candidates.find(c=>c.modelName==='宽屏二');assert.ok(wideModel);assert.equal(wideModel.billing.display,'价格未知');assert.ok(wide.candidates.every(c=>c.billing.display==='未知'||c.billing.display==='价格未知'));
  const updated=await selection.update({planId:batch.id,revision:0,snapshotId:first.snapshotId,candidateRef:wideModel.ref,groupKey:wide.key});assert.equal(updated.revision,1);assert.equal(store.read('task','b').selection.modelId,'m2');assert.equal(store.read('task','a').selection.modelId,'m1');assert.equal(store.read('task','v').selection.modelId,'m1');assert.equal(store.read('task','b').prompt,undefined);assert.equal(store.read('task','b').parameters.ratio,'16:9');
  await assert.rejects(()=>selection.update({planId:batch.id,revision:0,snapshotId:first.snapshotId,candidateRef:wideModel.ref,groupKey:wide.key}),e=>e.code==='DESKTOP_PLAN_REVISION_CONFLICT');
  // A later snapshot marks the selected candidate offline.
  await selection.discover({planId:batch.id});offline=true;
  // Simulate the stored selection pointing at a candidate the provider removed.
  const stored=store.read('imageBatch',batch.id);store.write('imageBatch',batch.id,{...stored,modelSelection:{...stored.modelSelection,[wide.key]:{...stored.modelSelection[wide.key],optionId:'desktop:removed'}}});store.write('task','b',{...store.read('task','b'),selection:{source:'custom',modelId:'removed'}});
  await assert.rejects(()=>selection.validateForConfirm(batch.id,1),e=>e.code==='DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
  // Restore candidate existence but change a known platform price; confirmation refuses silently using the old quote.
  offline=false;price=11;store.write('imageBatch',batch.id,{...store.read('imageBatch',batch.id),modelSelection:{g1:{optionId:'desktop:m1',billing:{unit:'张',price:10}}}});
  await assert.rejects(()=>selection.validateForConfirm(batch.id,1),e=>e.code==='DESKTOP_PLAN_PRICE_CHANGED');
  store.close();
});

test('a pending plan keeps its selected model across service restart, and failed execution retries with that same plan selection',async t=>{
  const files=(await makeFiles()).slice(0,1);
  const plan={goal:'重启与重试保持模型选择',tasks:[{id:'one',tool:'generate_image',title:'重试目标',prompt:'重启后失败再重试',references:[1],count:1}]};
  const firstMock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan)});
  const first=await serviceFixture(t,{mock:firstMock,assets:files});
  await first.req('/api/desktop/connections/restart-provider-b',{baseUrl:mockOrigin,protocol:'openai',name:'重启供应商乙',models:[{id:'fixture-image-restart-b',model:'restart-real-model-b',label:'重启候选乙',adapter:'openai-images',capabilities:['text-to-image','image-to-image']}]},'PUT');
  const candidates=[{source:'custom',modelId:'fixture-image'},{source:'custom',modelId:'fixture-image-restart-b'}];for(const feature of ['image-to-image','text-to-image'])await first.req('/api/desktop/routes/'+feature,{candidates,default:candidates[0]},'PUT');
  const created=await first.chat(),planId=created.batch.batchProposalId;const listing=await first.req(`/api/desktop/generation-plans/${planId}/models`);const selected=listing.groups[0].candidates.find(row=>row.modelName==='restart-real-model-b');assert.ok(selected);assert.deepEqual(selected.billing,{unit:'上游供应商计量单位（以实际账单为准）',price:null,display:'价格未知'});
  const updated=await first.req(`/api/desktop/generation-plans/${planId}/model-selection`,{revision:0,snapshotId:listing.snapshotId,candidateRef:selected.ref,groupKey:listing.groups[0].key},'PUT');assert.equal(updated.revision,1);assert.equal(firstMock.wires.length,0);await first.service.close();firstMock.restore();
  let attempts=0;const secondMock=mockOutbound(t,{decision:()=>{throw Error('planning must not run during execution recovery');},failure:row=>row.prompt.startsWith('重启后失败再重试')&&++attempts===1?422:false});
  const second=await serviceFixture(t,{mock:secondMock,dataDir:first.dataDir});
  for(const feature of ['image-to-image','text-to-image'])await second.req('/api/desktop/routes/'+feature,{candidates,default:candidates[0]},'PUT');
  const reopened=await second.status(created.batch);assert.equal(reopened.revision,1);assert.equal(reopened.items[0].modelId,'fixture-image-restart-b');assert.equal(reopened.items[0].submission,null);
  await second.mutate(created.batch,'confirm',{revision:1});const failed=await second.wait(created.batch);assert.equal(failed.status,'failed');assert.equal(failed.items[0].attempt,1);assert.equal(secondMock.wires.length,1);assert.equal(secondMock.wires[0].modelName,'restart-real-model-b');
  await second.mutate(created.batch,'retry',{targetId:failed.items[0].targetId,attempt:1});const done=await second.wait(created.batch);assert.equal(done.status,'completed');assert.equal(done.items[0].attempt,2);assert.equal(secondMock.wires.length,2);assert.deepEqual(secondMock.wires.map(row=>row.modelName),['restart-real-model-b','restart-real-model-b']);
  const reader=openStore(first.dataDir);const task=reader.read('task',done.items[0].taskId);reader.close();assert.equal(task.selection.modelId,'fixture-image-restart-b');assert.equal(task.modelSelection.optionId,'desktop:fixture-image-restart-b');assert.equal(task.parameters.count,1);
  await second.service.close();
});
