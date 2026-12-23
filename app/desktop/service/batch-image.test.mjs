import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';
import { sourceBook, runAgent } from './chat-agent.js';
import { resolveAgentTurnImages } from './agent-image-context.js';
import { selectAgentImageTask } from '../../shared/agent-image-context.js';
import { compileMediaPlan, mediaTasksTool, expandBatchTransform, templateAuditEvidence } from './batch-image-plan.js';
import { estimateTokens } from '../../shared/context-budget.js';
import { openStore } from './store.js';
import { programAcceptanceFacts } from './batch-acceptance.js';
import { createMediaSelectionService } from './media-selection.js';
import { createModelAwareness } from './model-awareness.js';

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

async function serviceFixture(t,{mock,assets=[],account=authority(),dataDir:existingDir,storedChat=false}={}) {
  const base=process.env.BATCH_TEST_TMP || join(import.meta.dirname,'..','..','node_modules','.cache');
  await mkdir(base,{recursive:true});
  const dataDir=existingDir || await mkdtemp(join(base,'.orchestrator-fixture-'));
  const binding={references:[],root:'verified-root',continued:false};
  const service=await startDesktopService({dataDir,sessionToken:token,sealSecret:String,openSecret:String,
    platform:{status:async()=>({connected:false,account:null}),captureAttachmentAccount:account.resolveAgentAccount,request(){assert.fail('External platform calls are forbidden');}},
    agentImageContracts:{resolveAgentAccount:account.resolveAgentAccount,resolveAgentTurnImages:storedChat ? resolveAgentTurnImages : async () => {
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

test('fact audit continue verdict sends the actionable gap back to the main Agent instead of ending with excuse text',async t=>{
  const files=(await makeFiles()).slice(0,2),plan={goal:'按成图继续修改',tasks:[{id:'edit-a',tool:'generate_image',title:'修改第一张',prompt:'基于第一张成图提高清晰度',references:[1],count:1},{id:'edit-b',tool:'generate_image',title:'修改第二张',prompt:'基于第二张成图提高清晰度',references:[2],count:1}]};
  let decisions=0,continued=0;
  const mock=mockOutbound(t,{decision:()=>{decisions++;return decisions===1?'我已经完成了修改。':call('plan_media_tasks',plan)},review:({messages})=>{
    const system=String(messages[0].content||''),evidence=JSON.parse(messages[1].content);
    if(system.startsWith('[EXECUTION_FACT_AUDIT]')&&evidence.draft==='我已经完成了修改。'){
      continued++;return{verdict:'continue',reason:'用户要求修改已有成图，但尚无计划或产物回执。',remainingGoal:'准备两项修改计划',requiredEvidence:['pending_edit_plan']};
    }
    return{verdict:'accept',reason:'真实回执与描述一致'};
  }});
  const fixture=await serviceFixture(t,{mock,assets:files}),answer=await fixture.chat();
  assert.equal(continued,1);assert.equal(decisions,2);assert.equal(answer.batch.items.length,2);assert.equal(answer.batch.status,'confirmation_required');assert.equal(mock.wires.length,0);
  const factReview=JSON.parse(mock.reviews.find(row=>String(row.chat.messages[0].content).startsWith('[EXECUTION_FACT_AUDIT]')&&row.verdict.verdict==='continue').chat.messages[1].content);
  assert.match(factReview.request.originalRequest,/按我的要求完成/);assert.ok(factReview.request.availableTools.length>0);assert.ok(factReview.request.remainingDecisionBudget>=0);assert.equal(JSON.stringify(factReview).includes('localPath'),false);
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
    if(choiceCall&&decisions===5)return '已切换 2 项任务到所选模型，参数与素材关系保持不变。计费：价格未知；计划尚未确认，不会提交生成。';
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
  const chosen=await fixture.chat();assert.match(chosen.content,/已切换 2 项任务/);assert.match(chosen.content,/价格未知/);assert.equal(mock.wires.length,0);assert.equal(decisions,5);
  const updated=(await fixture.req(`/api/desktop/generation-plans/${batch.batchProposalId}/models`));
  assert.equal(updated.revision,1);assert.equal(updated.groups[0].selectedRef,ref);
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

test('pending plan ratios and resolutions are editable, atomic, compatible with the actual models and frozen at confirmation',async t=>{
  const base=process.env.BATCH_TEST_TMP||join(import.meta.dirname,'..','node_modules','.cache');const dir=await mkdtemp(join(base,'.plan-params-'));const store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})});
  const option=(modelName,limits)=>({value:`desktop:${modelName}`,source:'custom',provider:'规格测试供应商',modelName,label:modelName,limits,billing:{unit:'张',price:null}});
  let restricted=false;
  const models={
    async generationOptions(feature){
      const all=option('通用模型',{ratios:['auto','1:1','16:9','2:1'],resolutions:['1K','2K','4K'],counts:{min:1,max:4}});
      const limited=option('仅宽屏模型',{ratios:restricted?['2:1']:['auto','1:1','16:9','2:1'],resolutions:restricted?['2K']:['1K','2K','4K'],counts:{min:1,max:4}});
      return [all,limited];
    },
    async select(feature,value){return {source:'custom',modelId:String(value).replace(/^desktop:/,''),model:{}};}
  };
  const service=createMediaSelectionService({store,models});
  const mk=(id,parameters,extra={})=>({id,feature:'image-to-image',kind:'image',status:'confirmation_required',prompt:`保留提示词 ${id}`,parameters,references:[{assetId:'reference-'+id}],selection:{source:'custom',modelId:'通用模型',model:{}},...extra});
  const a=mk('pa',{ratio:'1:1',resolution:'1K',count:1,quality:'high'}),b=mk('pb',{ratio:'16:9',resolution:'2K',count:3,background:'opaque'});
  for(const task of [a,b])store.write('task',task.id,task);
  const batch={id:'editable-plan',confirmed:false,revision:0,modelSelection:{},items:[{taskId:'pa'},{taskId:'pb'}],scope:{project:'p',session:'s',thread:''}};store.write('imageBatch',batch.id,batch);
  const before=await service.discover({planId:batch.id});
  assert.equal(before.result.revision,0);assert.equal(before.result.parameters.taskCount,2);
  assert.deepEqual(before.result.parameters.ratio,{options:['auto','1:1','16:9','2:1'],value:'',mixed:true});
  assert.deepEqual(before.result.parameters.resolution,{options:['1K','2K','4K'],value:'',mixed:true});
  await assert.rejects(()=>service.updateParameters({planId:batch.id,revision:0,parameters:{count:2}}),e=>e.code==='DESKTOP_PLAN_PARAMETERS_INVALID'&&e.status===400);
  await assert.rejects(()=>service.updateParameters({planId:batch.id,revision:0,parameters:{ratio:'21:9'}}),e=>e.code==='DESKTOP_PLAN_PARAMETER_UNAVAILABLE');
  assert.equal(store.read('imageBatch',batch.id).revision,0);assert.equal(store.read('task','pa').parameters.ratio,'1:1');
  restricted=true;// The first task still uses the general model; the second model becoming restricted must not block it.
  const wider=await service.updateParameters({planId:batch.id,revision:0,parameters:{ratio:'2:1'}});
  assert.equal(wider.revision,1);assert.equal(wider.parameters.ratio.value,'2:1');assert.equal(wider.parameters.ratio.mixed,false);
  assert.equal(wider.parameters.resolution.value,''); // resolutions remain individually preserved until chosen
  const changedTasks=store.read('imageBatch',batch.id).items.map(item=>store.read('task',item.taskId));
  assert.deepEqual(changedTasks.map(task=>task.parameters.ratio),['2:1','2:1']);
  assert.deepEqual(changedTasks.map(task=>task.parameters.resolution),['1K','2K']);
  assert.deepEqual(changedTasks.map(task=>[task.parameters.count,task.parameters.quality,task.parameters.background]),[[1,'high',undefined],[3,undefined,'opaque']]);
  assert.ok(changedTasks.every(task=>task.revision===1&&task.prompt.startsWith('保留提示词')&&task.references.length===1));
  await assert.rejects(()=>service.updateParameters({planId:batch.id,revision:0,parameters:{resolution:'4K'}}),e=>e.code==='DESKTOP_PLAN_REVISION_CONFLICT');
  const next=await service.updateParameters({planId:batch.id,revision:1,parameters:{resolution:'4K'}});
  assert.equal(next.revision,2);assert.equal(next.parameters.resolution.value,'4K');assert.equal(next.parameters.ratio.value,'2:1');
  assert.ok(store.read('imageBatch',batch.id).items.every(item=>store.read('task',item.taskId).parameters.resolution==='4K'));
  // The new parameters immediately filter model candidates by real limits.
  restricted=true;const narrowed=await service.discover({planId:batch.id});
  assert.deepEqual(narrowed.result.groups[0].candidates.map(c=>c.modelName),['通用模型']);
  assert.equal(narrowed.result.revision,2);
  await assert.rejects(()=>service.update({planId:batch.id,revision:2,snapshotId:narrowed.result.snapshotId,candidateRef:'M2',groupKey:narrowed.result.groups[0].key}),e=>e.code==='DESKTOP_MODEL_SNAPSHOT_STALE'||e.code==='DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
  restricted=false;const again=await service.discover({planId:batch.id});assert.equal(again.result.groups[0].candidates.length,2);
  const other=await service.update({planId:batch.id,revision:2,snapshotId:again.result.snapshotId,candidateRef:again.result.groups[0].candidates.find(c=>c.modelName==='仅宽屏模型').ref,groupKey:again.result.groups[0].key});
  assert.equal(other.revision,3);assert.equal(other.parameters.ratio.value,'2:1');assert.equal(other.parameters.resolution.value,'4K');
  assert.equal(store.read('task','pa').selection.modelId,'仅宽屏模型');
  // A PUT on one selected model keeps parameters supported by the new binding.
  assert.equal(other.groups[0].candidates.find(c=>c.ref===other.groups[0].selectedRef).modelName,'仅宽屏模型');
  assert.equal((await service.validateForConfirm(batch.id,3)),true);
  await assert.rejects(()=>service.validateForConfirm(batch.id,2),e=>e.code==='DESKTOP_PLAN_REVISION_CONFLICT');
  store.write('imageBatch',batch.id,{...store.read('imageBatch',batch.id),confirmed:true});
  await assert.rejects(()=>service.updateParameters({planId:batch.id,revision:3,parameters:{ratio:'auto'}}),e=>e.code==='DESKTOP_PLAN_MODEL_LOCKED');
  assert.equal(store.read('task','pa').parameters.ratio,'2:1');
  store.close();
});

test('Agent inherited catalogue retains 200 verified references across 50-item messages while direct visual input stays bounded',()=>{
  const refs=Array.from({length:200},(_,i)=>({assetId:`bulk_${i+193}`,origin:i>=192?'current':'history',expectedOriginalSha256:`digest_${i}`}));
  const assets=new Map(refs.map(ref=>[ref.assetId,{id:ref.assetId,mime:'image/png',sha256:ref.expectedOriginalSha256}]));
  const direct=refs.filter(ref=>ref.origin==='current').slice(0,8);
  const overflow=refs.filter(ref=>!direct.includes(ref));
  assert.equal(direct.length,8);assert.equal(overflow.length,192);
  const book=sourceBook({},direct,{tasks:{get:()=>null},assets:{get:id=>assets.get(id)},store:{chat:()=>null},scopedImages:{continued:true,references:direct,overflow}});
  assert.equal(book.input.length,200);assert.equal(book.attachedCount,8);assert.equal(book.hasUnseen,true);
  const last=book.picked([200]);assert.equal(last.length,1);assert.equal(last[0].input.assetId,'bulk_384');
  const eighth=book.picked([1,2,3,4,5,6,7,8]);assert.deepEqual(eighth.map(x=>x.input.assetId),refs.slice(192).map(x=>x.assetId));
  assert.throws(()=>book.picked([1,2,3,4,5,6,7,8,9]),/只选择工具目录/);
});

test('model awareness is read-only, reports declared limits and never treats unknown capability or price as free',async()=>{
  const known={value:'desktop:known',source:'custom',provider:'规格渠道',modelName:'known-image',label:'已知图像',billing:{unit:'张',price:2,display:'2积分'},capabilities:{templateId:'openai.gpt-image',capabilitySource:'manual',operations:['text-to-image','image-to-image'],inputs:{prompt:{enabled:true,type:'text',maxLength:32000},referenceImages:{enabled:true,type:'media-list',min:0,max:4}},outputs:{ratio:{enabled:true,type:'enum',values:['1:1','16:9']},resolution:{enabled:true,type:'enum',values:['1K','2K']},count:{enabled:true,type:'number',min:1,max:4}},controls:{quality:{values:['auto','high']},generateAudio:{enabled:false}}}};
  const unknown={value:'desktop:unknown',source:'custom',provider:'未知渠道',modelName:'unverified-image',label:'未知图像',billing:{unit:'张',price:null,display:'价格未知'},capabilities:null,secretBaseUrl:'hidden',apiKey:'hidden'};
  const models={async generationOptions(feature){return feature==='text-to-video'?[]:[known,unknown]}};
  const a=createModelAwareness({models});
  const listed=await a.listModels({feature:'text-to-image'});assert.equal(listed.models.length,2);assert.ok(!JSON.stringify(listed).match(/secretBaseUrl|apiKey|hidden/));
  const detail=await a.getCapabilities({modelRef:'desktop:known',feature:'text-to-image'});assert.equal(detail.inputs.state,'known');assert.equal(detail.inputs.value.referenceImages.max,4);assert.equal(detail.runtime.state,'unknown');assert.equal((await a.getCapabilities({modelRef:'desktop:unknown',feature:'text-to-image'})).outputs.state,'unknown');assert.equal((await a.getCapabilities({modelRef:'not-listed',feature:'text-to-image'})).error.code,'MODEL_NOT_AVAILABLE');
  const ok=await a.check({modelRef:'desktop:known',feature:'text-to-image',parameters:{ratio:'16:9',resolution:'2K',quality:'high',count:4,referenceImageCount:4,promptLength:1200}});assert.equal(ok.ok,true);assert.equal(ok.status,'compatible');
  const bad=await a.check({modelRef:'desktop:known',feature:'text-to-image',parameters:{ratio:'21:9',resolution:'8K',count:5,referenceImageCount:5,generateAudio:true,promptLength:50000}});assert.equal(bad.ok,false);assert.deepEqual(bad.errors.map(x=>x.field).sort(),['count','generateAudio','promptLength','ratio','referenceImageCount','resolution']);
  const unsure=await a.check({modelRef:'desktop:unknown',feature:'text-to-image',parameters:{ratio:'1:1',count:2}});assert.equal(unsure.status,'unknown');assert.equal(unsure.ok,true);assert.ok(unsure.unknown.length>=2);
  const quote=await a.estimate({items:[{modelRef:'desktop:known',feature:'text-to-image',count:3,parameters:{ratio:'1:1',count:3}},{modelRef:'desktop:unknown',feature:'text-to-image',count:1}]});assert.equal(quote.status,'partiallyUnknown');assert.equal(quote.total,null);assert.equal(quote.lines[0].knownSubtotal,6);assert.equal(quote.lines[1].display,'价格未知');assert.ok(!JSON.stringify(quote).match(/"price":0|"total":0/));
});

test('batch transform expands one template into independent verified targets with shared references and per-target overrides',()=>{
  const entries=Array.from({length:520},(_,i)=>({number:i+1,origin:i<128?'current':'history',attached:i<8,usable:true,label:`素材 ${i+1}`,input:{assetId:`asset_${i+1}`,expectedOriginalSha256:`digest_${i+1}`}}));
  const book={scoped:true,input:entries,picked(numbers,max=8){assert.ok(numbers.length<=max);return numbers.map(n=>entries[n-1]);}};
  const plan=expandBatchTransform({goal:'统一处理全部本轮目标',targets:{source:'current_submission',selection:'all'},operation:'generate_image',mapping:'each',prompt:'保持主体细节并转换为所需成品',countPerTarget:1,ratio:'1:1',references:[1],overrides:[{number:2,title:'特别目标',count:2,ratio:'16:9'},{number:3,references:[1,128]}]},book,{sessionId:'batch-session'},{});
  assert.equal(plan.version,3);assert.equal(plan.rows.length,128);assert.deepEqual(plan.expansion.targets.slice(0,3),[1,2,3]);assert.equal(plan.confirmedTargetCount,128);
  assert.equal(new Set(plan.rows.map(row=>row.planId)).size,128);assert.ok(plan.rows.every(row=>row.tool==='generate_image'));assert.equal(plan.rows.filter(row=>row.count===1).length,127);assert.equal(plan.rows[1].count,2);
  const first=plan.rows[0],second=plan.rows[1],third=plan.rows[2],last=plan.rows[127];
  assert.deepEqual(first.bindings.map(b=>[b.number,b.assetId]),[[1,'asset_1']]);
  assert.deepEqual(second.bindings.map(b=>b.number),[2,1]);assert.equal(second.count,2);assert.equal(second.draft.body.ratio,'16:9');assert.equal(second.title,'特别目标');
  assert.deepEqual(third.bindings.map(b=>b.number),[3,1,128]);
  assert.deepEqual(last.bindings.map(b=>[b.number,b.assetId]),[[128,'asset_128'],[1,'asset_1']]);
  assert.ok(plan.rows.every(row=>row.draft.body.prompt==='保持主体细节并转换为所需成品'));assert.ok(plan.rows.every(row=>row.draft.body.count===undefined||row.count===row.draft.body.count));
  const listed=expandBatchTransform({goal:'只处理指定历史素材',targets:{source:'available',selection:'listed',numbers:[129,130]},operation:'generate_image',prompt:'独立处理此目标',overrides:[{number:130,ratio:'4:3',resolution:'2K'}]},book,{sessionId:'batch-session'},{});
  const onlyTwo=expandBatchTransform({goal:'多项目录只处理两项',targets:{source:'current_submission',selection:'listed',numbers:[1,2]},prompt:'只处理选中的素材，不扩展到其他项目'},book,{sessionId:'batch-session'},{});assert.deepEqual(onlyTwo.expansion.targets,[1,2]);assert.equal(onlyTwo.confirmedTargetCount,2);
  const bad=cases=>assert.throws(()=>expandBatchTransform({goal:'范围错误',prompt:'x',...cases},book,{sessionId:'batch-session'},{}),e=>/^DESKTOP_TEMPLATE_/.test(e.code));
  bad({targets:{source:'current_submission'}});bad({targets:{source:'current_submission',selection:'all',numbers:[]}});bad({targets:{source:'current_submission',selection:'listed',numbers:[]}});bad({targets:{source:'current_submission',selection:'listed',numbers:[1,1]}});bad({targets:{source:'current_submission',selection:'list',numbers:[1]}});bad({targets:{source:'current_submission',selection:'listed',numberz:[1]}});bad({targets:{source:'current_submission',selection:'listed',numbers:[999]}});bad({targets:{source:'current_submission',selection:'all'},overide:[]});
  assert.deepEqual(listed.rows.map(row=>row.planId),['target_129','target_130']);assert.equal(listed.rows[1].draft.body.resolution,'2K');
  assert.throws(()=>expandBatchTransform({goal:'错误映射',targets:{source:'current_submission',selection:'all'},mapping:'all_to_one',prompt:'x'},book,{sessionId:'batch-session'},{}),/mapping/);
  assert.throws(()=>expandBatchTransform({goal:'错误来源',targets:{source:'current_submission',selection:'listed',numbers:[129]},prompt:'x'},book,{sessionId:'batch-session'},{}),/目标|素材/);
  assert.throws(()=>expandBatchTransform({goal:'超载',targets:{source:'available',selection:'all'},prompt:'x'},book,{sessionId:'batch-session'},{}),/单份父计划最多/);
  const invalidTarget=()=>expandBatchTransform({goal:'覆盖目标越界',targets:{source:'available',selection:'listed',numbers:[1,2,3,4,5]},prompt:'独立处理',overrides:[{number:51,ratio:'16:9'}]},book,{sessionId:'batch-session'},{});assert.throws(invalidTarget,e=>e.code==='DESKTOP_TEMPLATE_OVERRIDE_TARGET'&&/51/.test(e.message));
  const merged=expandBatchTransform({goal:'重复覆盖无冲突合并',targets:{source:'available',selection:'listed',numbers:[1,2]},prompt:'独立处理',overrides:[{number:2,title:'合并标题',ratio:'16:9'},{number:2,count:2},{number:2,title:'合并标题'}]},book,{sessionId:'batch-session'},{});assert.equal(merged.rows[1].title,'合并标题');assert.equal(merged.rows[1].count,2);assert.equal(merged.rows[1].draft.body.ratio,'16:9');
  const conflicting=()=>expandBatchTransform({goal:'覆盖冲突',targets:{source:'available',selection:'listed',numbers:[1,2]},prompt:'独立处理',overrides:[{number:2,prompt:'要求甲'},{number:2,prompt:'要求乙'}]},book,{sessionId:'batch-session'},{});assert.throws(conflicting,e=>e.code==='DESKTOP_TEMPLATE_OVERRIDE_CONFLICT'&&/prompt/.test(e.message));
  const tooMany=()=>expandBatchTransform({goal:'最终容量超限',targets:{source:'available',selection:'listed',numbers:[8]},prompt:'独立处理',references:[1,2,3,4,5,6,7],overrides:[{number:8,references:[129]}]},book,{sessionId:'batch-session'},{});assert.throws(tooMany,e=>e.code==='DESKTOP_TEMPLATE_REFERENCE_LIMIT'&&/9 项/.test(e.message));
  const exactlyEight=expandBatchTransform({goal:'最终容量恰好八项',targets:{source:'available',selection:'listed',numbers:[1]},prompt:'独立处理',references:[2,3,4,5,6,7,8],overrides:[{number:1,references:[8]}]},book,{sessionId:'batch-session'},{});assert.deepEqual(exactlyEight.rows[0].bindings.map(b=>b.number),[1,2,3,4,5,6,7,8]);
});

test('template semantic review preserves original common defaults and all overrides without expanding repeated prompts',()=>{
  const entries=Array.from({length:512},(_,i)=>({number:i+1,origin:'current',usable:true,label:`目标${i+1}`,input:{assetId:`asset_${i+1}`,expectedOriginalSha256:`digest_${i+1}`}}));
  const book={scoped:true,input:entries,picked(numbers,max=8){assert.ok(numbers.length<=max);return numbers.map(n=>entries[n-1]);}},body={sessionId:'audit-session'},context={};
  for(const overrides of [[{number:1,count:3}],[{number:25,count:3}],[{number:50,count:3}]]){
    const args={goal:'核对五十二张产物',prompt:'保持主体并生成目标要求的成品',targets:{source:'available',selection:'listed',numbers:Array.from({length:50},(_,i)=>i+1)},operation:'generate_image',mapping:'each',countPerTarget:1,overrides};
    const plan=expandBatchTransform(args,book,body,context),evidence=templateAuditEvidence(args,plan);
    assert.equal(evidence.template.countPerTarget,1);assert.deepEqual(evidence.template.overrides,overrides);assert.equal(evidence.programFacts.expectedOutputs,52);assert.equal(plan.rows.reduce((n,row)=>n+row.count,0),52);
    const hit=overrides[0].number-1;assert.equal(plan.rows[hit].count,3);assert.equal(plan.rows.filter((row,i)=>i!==hit&&row.count===1).length,49);
  }
  const args={goal:'全参数覆盖核对',prompt:'公共提示词只出现一次',targets:{source:'available',selection:'all'},operation:'generate_video',mapping:'each',references:[1,2],countPerTarget:1,ratio:'16:9',resolution:'720p',duration:8,taskOperation:undefined,titleTemplate:'视频-{number}',
    overrides:[{number:7,references:[4],ratio:'9:16',resolution:'1080p',duration:12,title:'独立时长与画幅'},{number:300,duration:5,prompt:'仅该目标使用独立提示词'}]};
  delete args.taskOperation;
  const plan=expandBatchTransform(args,book,body,context),evidence=templateAuditEvidence(args,plan);
  assert.deepEqual(evidence.template,args);assert.equal(evidence.programFacts.expectedOutputs,512);
  assert.equal(plan.rows[6].draft.body.duration,12);assert.equal(plan.rows[6].draft.body.ratio,'9:16');assert.equal(plan.rows[6].draft.body.resolution,'1080p');assert.deepEqual(plan.rows[6].bindings.map(b=>b.number),[7,1,2,4]);
  assert.equal(plan.rows[299].count,1);assert.equal(plan.rows[299].prompt,'仅该目标使用独立提示词');assert.equal(plan.rows[299].title,'视频-300');assert.equal(plan.rows[298].draft.body.duration,8);assert.equal(plan.rows[298].draft.body.ratio,'16:9');assert.equal(plan.rows[298].draft.body.resolution,'720p');
  const old={tasks:plan.rows.map(row=>({tool:row.tool,title:row.title,prompt:row.prompt,count:row.count,references:row.bindings.map(b=>b.number),dependsOn:row.dependsOn}))};
  const oldText=JSON.stringify(old),newText=JSON.stringify(evidence);assert.ok(Buffer.byteLength(newText)<Buffer.byteLength(oldText));assert.ok(estimateTokens(newText)<estimateTokens(oldText));
  assert.equal((newText.match(/公共提示词只出现一次/g)||[]).length,1);
});

test('generated outputs persist editable lineage back to source task, original references and inherited revision',async t=>{
  const files=(await makeFiles()).slice(0,1),plan={goal:'建立可追溯成图关系',tasks:[{id:'v1',tool:'generate_image',title:'第一版',prompt:'生成第一版商品图',references:[1],roles:['color'],count:1}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan)}),fixture=await serviceFixture(t,{mock,assets:files});
  const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);assert.equal(done.status,'completed');
  const item=done.items[0],output=item.outputs[0];assert.equal(output.provenance.sourceTaskId,item.taskId);
  const reader=openStore(fixture.dataDir),stored=reader.read('asset',output.id),inputId=stored.provenance.originalRefIds[0];reader.close();
  assert.equal(stored.provenance.creativeTargetId,`target_${item.taskId}`);assert.equal(stored.provenance.revision,1);assert.equal(stored.provenance.outputId,output.id);assert.equal(stored.provenance.sourceBatchId,done.batchProposalId);assert.equal(stored.provenance.originalRefIds.length,1);assert.notEqual(inputId,output.id);
  assert.deepEqual(stored.provenance.originalReferences,[{assetId:inputId,role:'color'}]);
  const target=(await fixture.req(`/api/desktop/creative-targets/${stored.provenance.creativeTargetId}`)).target;assert.equal(target.currentOutputId,output.id);assert.deepEqual(target.versions[0].outputIds,[output.id]);assert.deepEqual(target.originalRefIds,stored.provenance.originalRefIds);
  const adopted=await fixture.req(`/api/desktop/creative-targets/${target.id}/adopt`,{outputId:output.id},'POST');assert.equal(adopted.target.currentOutputId,output.id);await fixture.req(`/api/desktop/creative-targets/${target.id}/adopt`,{outputId:inputId},'POST',404);
});

test('editing the current generated output creates revision two under the same target and preserves original references',async t=>{
  const files=(await makeFiles()).slice(0,1);let round=0,targetIdForCall='',outputIdForCall='';
  const mock=mockOutbound(t,{decision:(chat)=>{round++;if(round===3)return call('get_artifact_lineage',{targetId:targetIdForCall});if(round===4){const observation=JSON.parse([...chat.messages].findLast(row=>row.role==='tool').content);assert.equal(observation.ok,true);assert.equal(observation.target.currentOutputId,edited.id);assert.deepEqual(observation.target.versions.map(v=>v.revision),[1,2]);assert.equal(observation.target.versions[0].outputIds[0],original.id);assert.equal(JSON.stringify(observation).includes('localPath'),false);return call('adopt_artifact_version',{targetId:targetIdForCall,outputId:outputIdForCall});}if(round===5){const observation=JSON.parse([...chat.messages].findLast(row=>row.role==='tool').content);assert.equal(observation.creativeTargetId,targetIdForCall);assert.equal(observation.currentOutputId,outputIdForCall);return '已将当前采用版本切换到修订1。';}return call('plan_media_tasks',{goal:round===1?'生成初版':round===2?'基于成图提高清晰度':'从旧分支派生方案',tasks:[{id:round===1?'v1':round===2?'v2':'v3',tool:'generate_image',title:round===1?'初版':round===2?'清晰版':'分支版',prompt:round===1?'生成第一版商品图':round===2?'在现有成图上提高清晰度并保持构图':'基于第二修订分支继续调整',references:round===1?[1]:round===2?[2]:[3],...(round===1?{roles:['color']}:{}),count:1}]})}}),fixture=await serviceFixture(t,{mock,assets:files});
  const first=await fixture.chat();await fixture.mutate(first.batch,'confirm');const firstDone=await fixture.wait(first.batch);assert.equal(firstDone.status,'completed');const original=firstDone.items[0].outputs[0],targetId=original.provenance.creativeTargetId;
  assert.deepEqual(original.provenance.originalReferences,[{assetId:original.provenance.originalRefIds[0],role:'color'}]);
  const second=await fixture.chat();assert.equal(second.batch.items.length,1);await fixture.mutate(second.batch,'confirm');const secondDone=await fixture.wait(second.batch);assert.equal(secondDone.status,'completed');const edited=secondDone.items[0].outputs[0];assert.notEqual(edited.id,original.id);assert.equal(edited.provenance.creativeTargetId,targetId);assert.equal(edited.provenance.revision,2);assert.deepEqual(edited.provenance.parentOutputIds,[original.id]);assert.deepEqual(edited.provenance.originalRefIds,original.provenance.originalRefIds);assert.deepEqual(edited.provenance.originalReferences,[{assetId:original.provenance.originalRefIds[0],role:'color'}]);
  const target=(await fixture.req(`/api/desktop/creative-targets/${targetId}`)).target;assert.equal(target.currentOutputId,edited.id);assert.deepEqual(target.versions.map(v=>v.revision),[1,2]);assert.equal(target.versions[1].parentOutputIds[0],original.id);const reader=openStore(fixture.dataDir);assert.equal(reader.read('asset',edited.id).provenance.current,true);assert.equal(reader.read('asset',original.id).provenance.current,false);reader.close();const old=(await fixture.req(`/api/desktop/creative-targets/${targetId}/adopt`,{outputId:original.id},'POST')).target;assert.equal(old.currentOutputId,original.id);const reader2=openStore(fixture.dataDir);assert.equal(reader2.read('asset',original.id).provenance.current,true);assert.equal(reader2.read('asset',edited.id).provenance.current,false);reader2.close();
  // Switch back to revision two, then let the Agent explicitly adopt revision
  // one through its real tool. This changes only the pointer, not asset files.
  await fixture.req(`/api/desktop/creative-targets/${targetId}/adopt`,{outputId:edited.id},'POST');targetIdForCall=targetId;outputIdForCall=original.id;
  const adopted=await fixture.chat();assert.match(adopted.content,/修订 ?1/);assert.equal(adopted.tasks.length,0);const finalTarget=(await fixture.req(`/api/desktop/creative-targets/${targetId}`)).target;assert.equal(finalTarget.currentOutputId,original.id);const reader3=openStore(fixture.dataDir);assert.equal(reader3.read('asset',original.id).provenance.current,true);assert.equal(reader3.read('asset',edited.id).provenance.current,false);reader3.close();assert.equal(mock.wires.length,2);
  const branch=await fixture.chat();assert.equal(branch.batch.items.length,1);await fixture.mutate(branch.batch,'confirm');const branchDone=await fixture.wait(branch.batch);assert.equal(branchDone.status,'completed');const branchOutput=branchDone.items[0].outputs[0],afterBranch=(await fixture.req(`/api/desktop/creative-targets/${targetId}`)).target;
  assert.equal(branchOutput.provenance.creativeTargetId,targetId);assert.equal(branchOutput.provenance.revision,3);assert.deepEqual(branchOutput.provenance.parentOutputIds,[edited.id]);assert.equal(branchOutput.provenance.current,false);assert.equal(afterBranch.currentOutputId,original.id,'deriving from a non-current branch must not steal adoption');assert.deepEqual(afterBranch.versions.map(v=>v.revision),[1,2,3]);assert.equal(mock.wires.length,3);
});

test('multiple initial candidates are retained as versions without automatic adoption until explicitly selected',async t=>{
  const files=(await makeFiles()).slice(0,1),plan={goal:'生成两个候选',tasks:[{id:'pair',tool:'generate_image',title:'双候选',prompt:'生成两个可比较候选',references:[1],count:2}]};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan)}),fixture=await serviceFixture(t,{mock,assets:files});const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');const done=await fixture.wait(created.batch);assert.equal(done.status,'completed');assert.equal(done.items[0].outputs.length,2);
  const [a,b]=done.items[0].outputs,id=a.provenance.creativeTargetId;assert.equal(b.provenance.creativeTargetId,id);let target=(await fixture.req(`/api/desktop/creative-targets/${id}`)).target;assert.equal(target.currentOutputId,null);assert.deepEqual(target.versions[0].outputIds,[a.id,b.id]);assert.equal(a.provenance.current,false);assert.equal(b.provenance.current,false);target=(await fixture.req(`/api/desktop/creative-targets/${id}/adopt`,{outputId:b.id},'POST')).target;assert.equal(target.currentOutputId,b.id);const reader=openStore(fixture.dataDir);assert.equal(reader.read('asset',a.id).provenance.current,false);assert.equal(reader.read('asset',b.id).provenance.current,true);reader.close();
});

test('repeated audit gap with unchanged evidence stops after one correction instead of looping',async t=>{
  const files=(await makeFiles()).slice(0,1);let decisions=0,audits=0;
  const mock=mockOutbound(t,{decision:()=>{decisions++;return '你可以直接按刚才的要求修改，我没有创建新的任务。'},review:({messages})=>{const system=String(messages[0].content||'');if(system.startsWith('[EXECUTION_FACT_AUDIT]')){audits++;return{verdict:'continue',reason:'仍缺少本次修改计划或明确阻塞原因。',remainingGoal:'准备修改计划或说明真实阻塞',requiredEvidence:['pending_edit_plan']};}return{verdict:'accept',reason:'ok'};}}),fixture=await serviceFixture(t,{mock,assets:files});
  const answer=await fixture.chat();assert.equal(decisions,2);assert.equal(audits,2);assert.match(answer.content,/仍缺少本次修改计划/);assert.equal(answer.tasks.length,0);assert.equal(answer.batch,undefined);assert.equal(mock.wires.length,0);
});

test('await_confirmation returns the existing valid pending card without duplicate creation',async t=>{
  const files=(await makeFiles()).slice(0,1),plan={goal:'准备一次可确认任务',tasks:[{id:'one',tool:'generate_image',title:'待确认任务',prompt:'准备一张白底图',references:[1],count:1}]};let decisions=0;
  const mock=mockOutbound(t,{decision:()=>{decisions++;if(decisions===1)return call('plan_media_tasks',plan);return '请核对现有待确认计划。';},review:({messages})=>{const system=String(messages[0].content||''),evidence=JSON.parse(messages[1].content);if(system.startsWith('[EXECUTION_FACT_AUDIT]')&&evidence.draft==='请核对现有待确认计划。')return{verdict:'await_confirmation',reason:'已有真实有效的待确认计划'};return{verdict:'accept'};}}),fixture=await serviceFixture(t,{mock,assets:files});
  const first=await fixture.chat();assert.equal(first.batch.status,'confirmation_required');const reused=await fixture.chat();assert.equal(reused.batch.batchProposalId,first.batch.batchProposalId);assert.equal(reused.batch.items.length,1);assert.equal(reused.tasks.length,0);assert.equal(decisions,2);assert.equal(mock.wires.length,0);
  const reader=openStore(fixture.dataDir);assert.equal(reader.list('imageBatch').filter(batch=>!batch.confirmed).length,1);reader.close();
});

test('await_confirmation without a real pending plan re-enters Agent decision and can prepare one',async t=>{
  const files=(await makeFiles()).slice(0,1),plan={goal:'补建实际待确认计划',tasks:[{id:'actual',tool:'generate_image',title:'真实待确认任务',prompt:'准备白底图',references:[1],count:1}]};let decisions=0,phantom=0;
  const mock=mockOutbound(t,{decision:()=>{decisions++;return decisions===1?'请直接确认那张已经存在的计划。':call('plan_media_tasks',plan);},review:({messages})=>{const system=String(messages[0].content||''),evidence=JSON.parse(messages[1].content);if(system.startsWith('[EXECUTION_FACT_AUDIT]')&&evidence.draft==='请直接确认那张已经存在的计划。'){phantom++;return{verdict:'await_confirmation',reason:'声称已有计划但实际上没有'};}return{verdict:'accept'};}}),fixture=await serviceFixture(t,{mock,assets:files});
  const answer=await fixture.chat();assert.equal(phantom,1);assert.equal(decisions,2);assert.equal(answer.batch.status,'confirmation_required');assert.equal(answer.batch.items.length,1);assert.equal(mock.wires.length,0);
});

test('audit transport or invalid protocol response never passes an unverified action claim',async t=>{
  const files=(await makeFiles()).slice(0,1),mock=mockOutbound(t,{decision:()=> '我已经把三张图全部修改完成。',review:()=>{throw Error('audit fixture unavailable');}}),fixture=await serviceFixture(t,{mock,assets:files});
  const answer=await fixture.chat();assert.match(answer.content,/暂时无法完成执行事实核验/);assert.doesNotMatch(answer.content,/已经把三张图全部修改完成/);assert.equal(answer.tasks.length,0);assert.equal(answer.batch,undefined);assert.equal(mock.wires.length,0);
});

test('stored chat with 2 or 50 local images: both planners cover all current files while vision receives at most 8',async t=>{
  let decision;
  const mock=mockOutbound(t,{decision:()=>decision});
  const {req,chat,dataDir}=await serviceFixture(t,{mock,storedChat:true});
  const {project}=await req('/api/canvas/projects',{name:'离线素材登记'},'POST',201);
  const bound={owner:'desktop',account:'',project:project.id,session:'home',thread:'home'};
  const files=[];
  for(let i=0;i<50;i++) {
    const name=`ref-${i+1}.png`, path=join(dataDir,name);
    await writeFile(path,await png(15,i+1,23));
    const {material}=await req('/api/desktop/local-materials',{scope:bound,path,name},'POST',201);
    files.push({kind:'image',assetId:material.id,name});
  }
  for (const count of [2,50]) {
    const id=`turn-${count}`, selected=files.slice(0,count);
    const message={role:'user',c:'分别制作白底图',id,ownerUserId:bound.owner,studioCreationThreadId:bound.thread,agentImageScope:bound,
      files:selected,agentImageTask:{id,keys:selected.map(file=>`${id}:${file.assetId}`)}};
    await req(`/api/desktop/projects/${project.id}/chat`,{sessionId:'canvas',messages:[message]},'PUT');
    const options={sessionId:bound.session,turnContext:{projectId:project.id,taskAttachments:{projectId:project.id,thread:bound.thread,messageId:id}}};
    const targets={source:'current_submission',selection:'all'};
    for (decision of [call('plan_batch_transform',{targets,goal:message.c,prompt:'制作白底图'}),
      call('plan_media_tasks',{goal:message.c,tasks:selected.map((_,i)=>({tool:'generate_image',title:`图${i+1}`,prompt:'制作白底图',references:[i+1]}))})]) {
      const answer=await chat(200,options);
      assert.equal(answer.batch?.status,'confirmation_required',answer.content);
      assert.deepEqual(answer.batch.items.map(row=>row.bindings[0].assetId),selected.map(file=>file.assetId));
      const evidence=JSON.parse(mock.reviews.at(-1).chat.messages[1].content);
      assert.equal(evidence.availableSources.length,count);
      assert.ok(evidence.availableSources.every(row=>row.origin==='current' && row.usable));
      assert.equal(evidence.availableSources.filter(row=>row.attached).length,Math.min(count,8));
      assert.doesNotMatch(JSON.stringify(evidence.availableSources),/assetId|localPath|sha256|input/);
      assert.equal(mock.chats.at(-1).messages.at(-1).content.filter(part=>part.type==='image_url').length,Math.min(count,8));
    }
  }
  assert.equal(mock.wires.length,0);
});

test('stored pending card survives restart: text and organize can recover the exact original, but not hidden, changed or missing files',async t=>{
  const account=authority();account.change('fixture-account');
  let decisions=[],ref;
  const mock=mockOutbound(t,{decision:chat=>{
    const action=decisions.shift();assert.ok(action,'unexpected model round');
    return typeof action==='function' ? action(chat) : action;
  }});
  const first=await serviceFixture(t,{mock,account,storedChat:true});
  const {project}=await first.req('/api/canvas/projects',{name:'素材引用隔离'},'POST',201);
  const bound={owner:'desktop',account:'fixture-account',project:project.id,session:'canvas',thread:''};
  const common={ownerUserId:bound.owner,agentImageScope:bound,workflowProjectId:project.id};
  const original=await png(101,55,12),path=join(first.dataDir,'source.png');await writeFile(path,original);
  const {material}=await first.req('/api/desktop/local-materials',{scope:bound,path,name:'source.png'},'POST',201);
  const chatPath=`/api/desktop/projects/${project.id}/chat`,sessionId=bound.session;
  let saved=[];
  const turn=async (fixture,id,c,script,{files=[],history=true,organize=false,choice={}}={})=>{
    decisions=script.slice();
    const row={...common,role:'user',id,c,files,agentImageChoice:choice};
    const messages=[...saved,row],selected=selectAgentImageTask({messages,scope:bound,current:row,history});
    row.agentImageTask={id:selected.id,keys:selected.entries.map(e=>e.key)};
    await fixture.req(chatPath,{sessionId,messages},'PUT');
    const result=await fixture.chat(200,{sessionId,messages:[{role:'user',content:c}],assistantContext:{canvasWorkflow:true},
      turnContext:{projectId:project.id,taskAttachments:{projectId:project.id,thread:'',messageId:id},history,organize}});
    assert.equal(decisions.length,0,result.content);
    return {result,row};
  };
  const {result:card,row}=await turn(first,'m1','用原图提取十件物品的可见图案',[call('generate_image',{sources:[1],prompt:'整理成一张平面合集'})],{files:[{kind:'image',assetId:material.id}]});
  assert.equal(card.tasks[0].status,'confirmation_required');
  assert.equal(card.delivery.executionState,'pending');assert.equal(card.delivery.expected,1);
  await first.req(chatPath,{sessionId,messages:[row,{...common,id:'r1',role:'assistant',status:'completed',parentMessageId:'m1',customApiTasks:card.tasks}]},'PUT');
  await first.service.close();
  const second=await serviceFixture(t,{mock,account,storedChat:true,dataDir:first.dataDir});
  try {
    saved=(await second.req(chatPath)).messages;
    const shown=await turn(second,'check','查看上次任务',[call('show_delivery',{resultRef:card.tasks[0].id})]);
    assert.equal(shown.result.delivery.requestRef,card.delivery.requestRef);
    assert.equal(shown.result.delivery.executionState,'pending');assert.equal(shown.result.tasks[0].id,card.tasks[0].id);
    const claim='7 张图片任务实际已经生成完成，成图编号为 13–19。';
    const noProof=await turn(second,'no-proof','怎么只生成了文字，我需要图片',[claim,claim]);
    assert.equal(noProof.result.delivery.executionState,'no_verified_delivery');assert.doesNotMatch(noProof.result.content,/13|19|生成完成/);
    const receipt=(chat,name)=>JSON.parse(chat.messages.findLast(m=>m.role==='tool'&&m.name===name).content);
    const canvas=count=>call('plan_canvas_workflow',{title:'平面提取',count,items:Array.from({length:count},(_,i)=>({title:`图案${i+1}`,sources:[1],requiredSources:[1],prompt:`提取区域 ${i+1}`}))});
    const switched=await turn(second,'m2','直接输出画布工作流',[
      chat=>{assert.doesNotMatch(JSON.stringify(chat.messages),/data:image/);return call('read_context',{})},
      chat=>{const task=receipt(chat,'read_context').tasks[0];assert.equal(task.status,'confirmation_required');ref=task.inputs[0].refId;assert.ok(ref);return call('resolve_assets',{refs:[ref]})},
      chat=>{assert.equal(receipt(chat,'resolve_assets').items[0].sourceNumber,1);return canvas(1)}]);
    assert.equal(switched.result.sources[0].assetId,material.id);
    saved.push(switched.row,{...common,id:'r2',role:'assistant',status:'completed',parentMessageId:'m2',agentImageTerminal:true});
    const split=await turn(second,'m3','十个图案各一张',[
      call('search_assets',{text:'source'}),chat=>{const asset=receipt(chat,'search_assets').items[0];assert.equal(asset.refId,ref);assert.equal(asset.sourceNumber,null);return call('read_images',{refs:[ref]})},
      chat=>{assert.equal(chat.messages.at(-1).content[1].image_url.url,'data:image/png;base64,'+original.toString('base64'));return call('read_context',{})},
      chat=>{assert.equal(receipt(chat,'read_context').tasks[0].inputs[0].sourceNumber,1);return canvas(10)}]);
    const nodes=split.result.workflow.nodes;
    assert.equal(nodes.length,21);assert.equal(nodes.flatMap(n=>n.dependsOn).length,20);
    assert.equal(nodes.filter(n=>n.kind==='image_output').length,10);assert.equal(split.result.sources[0].assetId,material.id);
    assert.equal(JSON.parse(mock.reviews.at(-1).chat.messages[1].content).outputCount,10);
    const organized=await turn(second,'button','编排前面的原图',[
      chat=>{const names=chat.tools.map(t=>t.function.name);assert.ok(names.includes('resolve_assets'));assert.ok(!names.some(name=>['generate_image','plan_media_tasks','manage_assets','inspect_assets','choose_media_model'].includes(name)));return call('resolve_assets',{refs:[ref]})},canvas(1)],{organize:true});
    assert.equal(organized.result.sources[0].assetId,material.id);
    const scopedQuery='?'+new URLSearchParams({project:project.id,session:sessionId,thread:''});
    const list=()=>second.req('/api/desktop/asset-collections'+scopedQuery);
    assert.equal((await list()).collections.length,1);
    account.change('different');
    assert.deepEqual((await list()).collections,[]);
    assert.deepEqual((await second.req('/api/desktop/local-materials'+scopedQuery)).materials,[]);
    await second.req('/api/desktop/local-materials/'+material.id+scopedQuery,undefined,'GET',404);
    account.change('fixture-account');
    assert.equal((await second.req('/api/desktop/local-materials/'+material.id+scopedQuery)).state,'available');
    for (const opt of [{history:false},{choice:{mode:'new'}},{choice:{omit:['m1:'+material.id]}}]) {
      const hidden=await turn(second,'hide','查询当前可用图片',[call('list_assets',{}),chat=>{
        assert.equal(receipt(chat,'list_assets').total,0);assert.ok(!chat.tools.some(t=>['resolve_assets','read_images'].includes(t.function.name)));
        return '本轮没有图片';
      }],opt);assert.equal(hidden.result.workflow,undefined);
    }
    const ask=call('ask_user',{question:'请重新定位原件'});
    await rename(path,join(first.dataDir,'moved.png'));
    const missing=await turn(second,'missing','复用原图',[call('resolve_assets',{refs:[ref]}),chat=>{
      assert.match(chat.messages.at(-1).content,/DESKTOP_LOCAL_MATERIAL_MISSING/);return ask;
    }]);assert.equal(missing.result.workflow,undefined);
    await writeFile(path,await png(0,44,39));
    const changed=await turn(second,'changed','复用原图',[call('read_images',{refs:[ref]}),ask]);
    const failures=mock.chats.at(-1).messages.filter(m=>m.role==='tool'&&m.name==='read_images');
    assert.equal(failures.length,1);assert.equal(JSON.parse(failures[0].content).ok,false);
    assert.equal(JSON.parse(failures[0].content).error.code,'DESKTOP_LOCAL_MATERIAL_CHANGED');
    assert.doesNotMatch(JSON.stringify(mock.chats.at(-1).messages),/data:image/);
    assert.equal(changed.result.workflow,undefined);assert.equal(mock.wires.length,0);
    const refreshed=await second.req('/api/desktop/local-materials',{scope:bound,path,name:'source.png'},'POST',201);
    assert.notEqual(refreshed.material.id,material.id,'an explicit new version must not overwrite the old task locator');
  } finally { await second.service.close(); }
});

test('seven output delivery restores the original batch without another generation',async t=>{
  let action=call('plan_media_tasks',{goal:'七个独立目标',tasks:Array.from({length:7},(_,i)=>({id:`x${i}`,tool:'generate_image',title:`作品${i}`,prompt:`制作作品${i}`}))});
  const mock=mockOutbound(t,{decision:()=>action});
  const f=await serviceFixture(t,{mock,storedChat:true});
  const {project}=await f.req('/api/canvas/projects',{name:'交付'},'POST',201);
  const bound={owner:'desktop',account:'',project:project.id,session:'delivery',thread:''};
  const common={ownerUserId:'desktop',agentImageScope:bound,workflowProjectId:project.id};
  const messages=[];
  async function send(id,c){
    messages.push({...common,id,c,role:'user',agentImageTask:{id,keys:[]}});
    await f.req(`/api/desktop/projects/${project.id}/chat`,{sessionId:bound.session,messages},'PUT');
    return f.chat(200,{sessionId:bound.session,messages:[{role:'user',content:c}],turnContext:{projectId:project.id,taskAttachments:{projectId:project.id,messageId:id}}});
  }
  const created=await send('first','生成七张图');
  assert.equal(created.delivery.expected,7);assert.equal(created.delivery.executionState,'pending');
  const {batchProposalId,scope:batchScope}=created.batch;
  messages.push({...common,id:'reply',parentMessageId:'first',role:'assistant',status:'completed',agentBatch:{batchProposalId,scope:batchScope}});
  const path=`/api/desktop/image-batches/${batchProposalId}`;
  await f.req(path+'/confirm',{scope:batchScope});
  for(let i=0;i<100;i++){
    const {batch}=await f.req(path+'?'+new URLSearchParams(batchScope));
    if(batch.status==='completed')break;
    await postpone(15);
  }
  action=call('show_delivery',{resultRef:batchProposalId});
  const restored=await send('second','刚才只有文字，我要看图片');
  assert.equal(restored.delivery.requestRef,created.delivery.requestRef);
  assert.equal(restored.delivery.verifiedOutputs.length,7);assert.equal(restored.delivery.executionState,'completed');
  assert.equal(restored.delivery.displayState,'not_fully_displayed');assert.equal(mock.wires.length,7);
});

test('canvas model choice is bound to this request snapshot and the supplied workflow revision',async t=>{
  let step=0;
  const mock=mockOutbound(t,{decision:chat=>{
    if(++step===1)return call('list_media_models',{feature:'image-to-image'});
    if(step===2){const candidate=JSON.parse(chat.messages.at(-1).content).groups[0].candidates[0];return call('apply_canvas_model',{mode:'update',candidateRef:candidate.ref,revision:9,workflowRef:'wf'})}
    return '结束';
  }});
  const f=await serviceFixture(t,{mock});
  const result=await f.chat(200,{assistantContext:{canvasWorkflow:true},turnContext:{projectId:scope.project,canvasRevision:9,workflows:[{workflowRef:'wf',title:'工作流',prompts:[{id:'a',inputs:1}]}]}});
  assert.equal(result.canvasModelChange?.targetModel.id,'desktop:fixture-image',JSON.stringify(mock.chats.at(-1).messages.at(-1)).slice(0,500));
  assert.equal(result.canvasModelChange.workflowRef,'wf');assert.equal(step,2);assert.equal(mock.wires.length,0);
});

test('three edits restore the right originals, share one catalogue with visual reads and audits, and keep overrides local',async t=>{
  const files=(await makeFiles()).slice(0,3), colors=['黑色','银灰色','棕黑色'];
  const template={goal:'各做一张白底图',prompt:'制作白底图',targets:{source:'current_submission',selection:'all'}};
  const decisions=[call('plan_batch_transform',template),call('get_artifact_lineage',{sources:[1,2,3]}),
    call('read_images',{sources:[4,5,6]}),call('read_context',{}),call('plan_batch_transform',{
      goal:'三张提高清晰度，银灰色单独去闪点',prompt:'提高清晰度',targets:{source:'available',selection:'listed',numbers:[1,2,3]},
      overrides:colors.map((title,i)=>({number:i+1,title,references:[i+4],...(i===1?{prompt:'提高清晰度，去闪点'}:{})})),
    })];
  const mock=mockOutbound(t,{decision:()=>decisions.shift()});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const first=await fixture.chat();
  assert.equal(first.batch?.status,'confirmation_required',first.content);
  await fixture.mutate(first.batch,'confirm');
  const generated=await fixture.wait(first.batch);
  fixture.binding.references=[];
  const next=await fixture.chat();
  assert.equal(next.batch?.status,'confirmation_required',next.content);
  assert.equal(mock.wires.length,3,'the new plan must not generate before confirmation');
  const audit=JSON.parse(mock.reviews.at(-1).chat.messages[1].content);
  const turns=mock.chats.at(-1).messages;
  const read=name=>JSON.parse(turns.find(row=>row.role==='tool' && row.name===name).content);
  const restored=read('get_artifact_lineage');
  assert.deepEqual(restored.assets.map(row=>row.originalReferences[0].number),[4,5,6]);
  assert.equal(restored.sources.length,6);
  assert.deepEqual(read('read_context').sources,restored.sources);
  assert.deepEqual(audit.availableSources,restored.sources);
  assert.deepEqual(audit.workspaceState.latestPlan.items.map(item=>item.references),[[4],[5],[6]]);
  const visuals=turns.find(row=>row.role==='user' && Array.isArray(row.content) && row.content.some(p=>p.type==='image_url'));
  assert.deepEqual(visuals.content.filter(p=>p.type==='image_url').map(p=>p.image_url.url),files.map(f=>`data:image/png;base64,${f.bytes.toString('base64')}`));
  assert.deepEqual(next.batch.items.map(item=>item.prompt.includes('去闪点')),[false,true,false]);
  assert.deepEqual(next.batch.items.map(item=>item.bindings.map(b=>b.assetId)),files.map((_,i)=>[generated.items[i].outputs[0].id,fixture.entries[i].id]));
  await fixture.mutate(next.batch,'confirm');
  const done=await fixture.wait(next.batch);
  assert.equal(done.completed,3);
  for (const [i,title] of colors.entries()) {
    const item=done.items.find(row=>row.title===title),wire=mock.wires.find(row=>row.requestId===item.taskId);
    assert.deepEqual(wire.refs.map(ref=>ref.sha256),[generated.items[i].outputs[0].sha256,files[i].sha256]);
  }
});

test('restored originals and overflow keep their numbers without expanding current_submission to include history',()=>{
  const refs=Array.from({length:50},(_,i)=>({assetId:`new_${i}`,origin:'current'}));
  const book=sourceBook({},refs.slice(0,8),{tasks:{},store:{list:()=>[]},assets:{get:id=>({mime:'image/png',localPath:'hidden',
    ...(id==='new_0'?{provenance:{originalRefIds:['original']}}:{})})},scopedImages:{continued:true,overflow:[{assetId:'old',origin:'history'},...refs.slice(8)]}});
  const restored=book.lineage([1]).assets[0].originalReferences[0].number;
  assert.equal(restored,52);
  assert.equal(book.lineage([1]).assets[0].originalReferences[0].number,restored);
  const each=(source,numbers)=>expandBatchTransform({goal:'批处理',prompt:'编辑',targets:{source,...(numbers?{selection:'listed',numbers}:{selection:'all'})}},book);
  assert.deepEqual(each('current_submission').rows.map(row=>row.bindings[0].assetId),refs.map(r=>r.assetId));
  assert.equal(each('available',[restored]).rows[0].bindings[0].assetId,'original');
  assert.throws(()=>each('current_submission',[restored]),{code:'DESKTOP_TEMPLATE_SELECTION_INVALID'});
  book.syncCollection({entries:[{assetId:'new_0',active:false}]});
  assert.equal(each('current_submission').rows.length,49);
  assert.equal(book.picked([2])[0].input.assetId,'new_1');
  assert.throws(()=>book.picked([1]),/已移除/);
  assert.throws(()=>each('available',[1]),{code:'DESKTOP_TEMPLATE_SELECTION_INVALID'});
  book.syncCollection({entries:[{assetId:'new_0',active:false},{assetId:'new_0',active:true}]});
  assert.equal(book.picked([1])[0].input.assetId,'new_0');
  assert.equal(book.input.length,52);
});

test('structured but incomplete fact verdicts never release a false success or discard an existing card',async()=>{
  const claim='三张图已全部生成';
  const common={body:{turnContext:{taskAttachments:{}}},signal:new AbortController().signal,book:{input:[],scoped:true,picked:()=>[]},stage(){},feedback:async()=>{}};
  for(const bad of [{verdict:'revise'},{verdict:'revise',correction:'  '},{verdict:'revise',correction:1},
    {verdict:'continue'},{verdict:'continue',remainingGoal:'补齐',requiredEvidence:'not an array'},{verdict:'clarify'},{verdict:'blocked',reason:' '}]) {
    const answer=await runAgent({...common,ask:async({review})=>review?{content:JSON.stringify(bad)}:{native:true,tools:[],content:claim}});
    assert.match(answer.content,/暂时无法完成执行事实核验/);
    assert.ok(!answer.content.includes(claim));
  }
  const answer=await runAgent({...common,batchTurn:{taskId:'t'},imageBatches:{stage:async(_,p)=>({batch:{...p,items:p.rows}})},
    ask:async({turn})=>turn==='audit-facts'?{content:'{"verdict":"revise"}'}:turn==='audit-plan'?{content:'{"verdict":"accept"}'}:
      {native:false,tools:[mediaTasksTool],textDecision:{content:claim,calls:[call('plan_media_tasks',{goal:'起草',tasks:[{tool:'generate_image',prompt:'创作'}]})]}}});
  assert.equal(answer.batch.items.length,1);
  assert.match(answer.content,/尚未提交生成/);
  assert.ok(!answer.content.includes(claim));
});

test('repeated writes reuse one receipt then stop, without blocking another version, target or later plan',async()=>{
  const use=(targetId,outputId)=>call('adopt_artifact_version',{targetId,outputId});
  const a=use('target_a','v1'), b=use('target_b','v1'), change=use('target_a','v2');
  const next=call('plan_media_tasks',{goal:'修改',tasks:[{tool:'generate_image',prompt:'提升清晰度',references:[1]}]});
  const writes=[],events=[],receipts=[];
  async function run(sequence) {
    let count=0;
    const {book}=catalog(1);
    book.adopt=(id,currentOutputId)=>{writes.push([id,currentOutputId]);return {id,currentOutputId,versions:[{revision:1,outputIds:[currentOutputId]}]}};
    const answer=await runAgent({body:{},book,batchTurn:{taskId:'t'},signal:new AbortController().signal,stage(){},trace:e=>events.push(e),
      imageBatches:{stage:async(_,p)=>({batch:{...p,items:p.rows}})},feedback:async(_,calls,values)=>receipts.push(values[0]),
      ask:async({review})=>{if(review)return {content:'{"verdict":"accept"}'};const c=sequence[count++]||a;
        return {native:true,tools:[{name:c.name}],toolCalls:[{id:`call-${count}`,function:{name:c.name,arguments:JSON.stringify(c.args)}}]};}});
    return {count,answer};
  }
  const stopped=await run([a,a,a]);
  assert.equal(stopped.count,3);assert.match(stopped.answer.content,/停止重复调用/);
  assert.equal(writes.length,1);assert.equal(receipts[1].reused,true);
  const continued=await run([a,a,b,change,a,next]);
  assert.equal(continued.answer.batch.items.length,1);
  assert.deepEqual(writes.slice(1),[['target_a','v1'],['target_b','v1'],['target_a','v2'],['target_a','v1']]);
  assert.ok(events.every(row=>row.status==='success'));
  assert.equal(events.at(-1).expandedTasks,1);
});

test('remove, replay and restore flow through the real collection without renumbering template targets',async t=>{
  const files=(await makeFiles()).slice(0,3);
  const plan=call('plan_batch_transform',{goal:'仅处理活动素材',prompt:'校色',targets:{source:'current_submission',selection:'all'}});
  let remove,step=0;
  const mock=mockOutbound(t,{decision:({messages})=>{
    const last=()=>JSON.parse(messages.findLast(row=>row.role==='tool').content);
    switch (++step) {
      case 1: return call('list_assets',{});
      case 2: {
        const {items}=last();assert.deepEqual(items.map(item=>item.sourceNumber),[1,2,3]);
        remove=call('manage_assets',{action:'remove',refs:[items[1].refId]});return remove;
      }
      case 3: assert.equal(last().removed,1);return remove;
      case 4: assert.equal(last().reused,true);return plan;
      case 5: return call('manage_assets',{action:'add',numbers:[2]});
      case 6: assert.equal(last().added,1);return plan;
      default: throw Error('Unexpected additional turn');
    }
  }});
  const fixture=await serviceFixture(t,{mock,assets:files});
  const partial=await fixture.chat(), restored=await fixture.chat();
  assert.deepEqual(partial.batch.items.map(row=>row.bindings[0].number),[1,3]);
  assert.deepEqual(restored.batch.items.map(row=>row.bindings[0].assetId),fixture.entries.map(row=>row.id));
  assert.equal(mock.wires.length,0);
});

test('repeat selection with reordered task IDs does not increment the pending plan revision twice',async t=>{
  let phase=0,choice;
  const mock=mockOutbound(t,{decision:chat=>{
    if (++phase===1) return call('plan_media_tasks',{goal:'两个目标',tasks:['一','二'].map(title=>({tool:'generate_image',title,prompt:title}))});
    if (phase===2) return call('choose_media_model',choice);
    if (phase===3) return call('choose_media_model',{...choice,taskIds:choice.taskIds.slice().reverse(),revision:1});
    const receipt=JSON.parse(chat.messages.at(-1).content);
    assert.equal(receipt.reused,true);assert.equal(receipt.revision,1);return '已调整当前计划，等待确认。';
  }});
  const fixture=await serviceFixture(t,{mock});
  const {batch}=await fixture.chat(),planId=batch.batchProposalId;
  const menu=await fixture.req(`/api/desktop/generation-plans/${planId}/models`),group=menu.groups[0];
  choice={planId,revision:0,snapshotId:menu.snapshotId,groupKey:group.key,candidateRef:group.candidates[0].ref,taskIds:group.taskIds};
  const result=await fixture.chat();
  assert.match(result.content,/已调整当前计划/);
  assert.equal((await fixture.status(batch)).revision,1);assert.equal(mock.wires.length,0);
});

test('visual analysis jobs and retries are not resubmitted by a repeated decision',async()=>{
  const job={id:'j',status:'running',total:1,shards:[],collectionRevision:1};
  let creates=0,retries=0;
  const material={collectionId:'c',scope,analysis:{createWithBudget:async()=>{creates++;return job},retry:()=>{retries++;return job},get:()=>job}};
  const calls=[call('inspect_assets',{refs:['a','b']}),call('inspect_assets',{refs:['b','a']}),
    call('retry_asset_analysis',{jobId:'j',shardId:'s'}),call('retry_asset_analysis',{jobId:'j',shardId:'s'})];
  const replies=[];
  const result=await runAgent({body:{},book:{},material,signal:new AbortController().signal,stage(){},feedback:async(_,c,v)=>replies.push(v[0]),
    ask:async()=>{const op=calls.shift();return op?{native:false,tools:[{name:op.name}],textDecision:{calls:[op],content:''}}:{native:true,content:'正在分析。'}}});
  assert.equal(creates,1);assert.equal(retries,1);
  assert.deepEqual(replies.map(row=>Boolean(row.reused)),[false,true,false,true]);
  assert.equal(result.content,'正在分析。');
});

test('a 300-target parent plan creates three nonduplicating execution partitions for one confirmation',async t=>{
  const names=Array.from({length:300},(_,i)=>`目标 ${i+1}`);
  const plan={goal:'批量处理三百个独立目标',tasks:names.map((title,i)=>({id:`job_${i+1}`,tool:'generate_image',title,prompt:`只处理第 ${i+1} 个目标`,count:1}))};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan)});
  const fixture=await serviceFixture(t,{mock});
  const created=await fixture.chat(),batch=created.batch;
  assert.equal(batch.confirmedTargetCount,300);assert.equal(batch.expectedOutputs,300);assert.equal(batch.items.length,300);assert.equal(new Set(batch.items.map(item=>item.taskId)).size,300);assert.equal(new Set(batch.items.map(item=>item.targetId)).size,300);
  assert.deepEqual(batch.children.map(child=>child.itemCount),[128,128,44]);assert.deepEqual(batch.children.map(child=>child.index),[1,2,3]);assert.equal(batch.children.every(child=>child.status==='confirmation_required'),true);
  const partitions=batch.children.flatMap(child=>child.childId?[child.childId]:[]);assert.equal(new Set(partitions).size,3);
  const fromItems=new Map();for(const item of batch.items){assert.ok(item.childId);const row=fromItems.get(item.childId)||[];row.push(item.targetId);fromItems.set(item.childId,row)}
  assert.deepEqual(batch.children.map(child=>fromItems.get(child.childId).length),[128,128,44]);
  const stored=openStore(fixture.dataDir);const raw=stored.read('imageBatch',batch.batchProposalId);assert.equal(raw.generated===undefined,true);assert.equal(raw.items.length,300);assert.equal(raw.children.length,3);assert.equal(stored.read('task',raw.items[0].taskId).status,'confirmation_required');const storedCount=raw.items.filter(item=>stored.read('task',item.taskId)).length;assert.equal(storedCount,300);stored.close();
  const batchUrl=`/api/desktop/image-batches/${batch.batchProposalId}`;
  const full=(await fixture.req(`${batchUrl}?${new URLSearchParams(scope)}`)).batch;assert.equal(full.items.length,300);assert.equal(full.itemPage,undefined);assert.equal(full.children.length,3);
  for(const offset of [0,24,288]){
    const page=(await fixture.req(`${batchUrl}?${new URLSearchParams({...scope,pageSize:'24',offset:String(offset)})}`)).batch;
    assert.deepEqual(page.itemPage,{offset,limit:24,total:300,returned:Math.min(24,300-offset)});
    assert.equal(page.items.length,Math.min(24,300-offset));assert.deepEqual(page.items.map(item=>item.targetId),full.items.slice(offset,offset+24).map(item=>item.targetId));
    assert.equal(page.confirmedTargetCount,300);assert.equal(page.expectedOutputs,300);assert.equal(page.completed,0);assert.deepEqual(page.children.map(child=>child.itemCount),[128,128,44]);
    assert.equal(page.items.filter(item=>item.childId).length,page.items.length);
  }
  const clamped=(await fixture.req(`${batchUrl}?${new URLSearchParams({...scope,pageSize:'1000',offset:'9999'})}`)).batch;
  assert.equal(clamped.itemPage.limit,100);assert.equal(clamped.itemPage.offset,299);assert.equal(clamped.itemPage.returned,1);assert.equal(clamped.items[0].targetId,full.items[299].targetId);assert.equal(clamped.confirmedTargetCount,300);
  const manifest=(await fixture.req(`${batchUrl}/manifest?${new URLSearchParams(scope)}`)).manifest;assert.equal(manifest.schemaVersion,1);assert.equal(manifest.batchId,batch.batchProposalId);assert.equal(manifest.counts.plannedTasks,300);assert.equal(manifest.items.length,300);assert.equal(manifest.items.reduce((n,item)=>n+item.expectedOutputs,0),300);assert.ok(manifest.items.every(item=>['confirmation_required','queued'].includes(item.status)&&item.outputs.length===0));assert.equal(manifest.items.filter(item=>item.childId).length,300);assert.ok(!JSON.stringify(manifest).match(/apiKey|credential|baseUrl/));
  assert.equal(mock.wires.length,0);
});

test('plan pause stops new admissions, resume continues queued tasks, and cancel only cancels tasks not yet submitted',async t=>{
  const files=(await makeFiles()).slice(0,2);
  const plan={goal:'分阶段调度',tasks:Array.from({length:8},(_,i)=>({id:`pause_${i+1}`,tool:'generate_image',title:`调度项 ${i+1}`,prompt:`处理 ${i+1}`,references:[i%2+1],count:1}))};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),pause:row=>row.sequence<=2?180:0});
  const fixture=await serviceFixture(t,{mock,assets:files});
  await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:2},'PUT');
  const first=await fixture.chat();await fixture.mutate(first.batch,'confirm');
  await fixture.wait(first.batch,b=>b.items.some(item=>item.status==='processing')||mock.wires.length>=1);
  const paused=await fixture.mutate(first.batch,'control',{action:'pause'});assert.equal(paused.batch.paused,true);assert.equal(paused.batch.status,'paused');
  const baseline=mock.wires.length;assert.ok(baseline<=2);await postpone(140);const still=await fixture.status(first.batch);assert.equal(mock.wires.length,baseline);assert.equal(still.paused,true);assert.ok(still.items.filter(item=>item.status==='queued').length>=6);
  await postpone(220);const drained=await fixture.status(first.batch);assert.equal(mock.wires.length,baseline);assert.equal(drained.paused,true);assert.ok(drained.items.filter(item=>['completed','failed'].includes(item.status)).length>=1);assert.ok(drained.items.some(item=>item.status==='queued'));
  const resumed=await fixture.mutate(first.batch,'control',{action:'resume'});assert.equal(resumed.batch.paused,false);
  const done=await fixture.wait(first.batch);assert.equal(done.status,'completed');assert.equal(done.fulfilled,8);assert.equal(mock.wires.length,8);assert.equal(new Set(mock.wires.map(row=>row.requestId)).size,8);


});

test('plan cancel_queued keeps submitted receipts and cancels only waiting tasks',async t=>{
  const files=(await makeFiles()).slice(0,2);
  const plan2={goal:'取消排队项',tasks:Array.from({length:6},(_,i)=>({id:`cancel_${i+1}`,tool:'generate_image',title:`可取消项 ${i+1}`,prompt:`处理取消测试 ${i+1}`,references:[i%2+1],count:1}))};
  const mock2=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan2),pause:row=>row.sequence<=2?180:0});
  const second=await serviceFixture(t,{mock:mock2,assets:files});await second.req('/api/desktop/settings/runtime',{maxConcurrentTasks:2},'PUT');
  const created=await second.chat();await second.mutate(created.batch,'confirm');await second.wait(created.batch,b=>b.items.some(item=>item.status==='processing')||mock2.wires.length>=1);
  const held=await second.mutate(created.batch,'control',{action:'pause'});assert.equal(held.batch.paused,true);const admitted=mock2.wires.length;assert.ok(admitted<=2);
  const cancelled=await second.mutate(created.batch,'control',{action:'cancel_queued'});assert.equal(cancelled.batch.paused,false);assert.equal(cancelled.batch.items.filter(item=>item.status==='cancelled').length,6-admitted);
  const final=await second.wait(created.batch);assert.equal(mock2.wires.length,admitted);assert.equal(final.items.filter(item=>item.status==='completed').length,admitted);assert.equal(final.items.filter(item=>item.status==='cancelled').length,6-admitted);
  assert.equal(final.returnedOutputs,admitted);assert.equal(final.status,admitted>0?'partial':'failed');
});

test('task-level model assignments stay pending-plan scoped, validate per task, and group overrides replace them',async t=>{
  const base=process.env.BATCH_TEST_TMP||join(import.meta.dirname,'..','node_modules','.cache');const dir=await mkdtemp(join(base,'.task-models-'));const store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})});
  const limits={ratios:['1:1','16:9'],resolutions:['1K','2K'],counts:{min:1,max:4}},option=(id,name,price)=>({value:`desktop:${id}`,source:'custom',provider:'供应商',modelName:name,label:name,limits,billing:{unit:'张',price,display:String(price)}});
  const models={async generationOptions(){return[option('m1','模型一',10),option('m2','模型二',20)]},async select(feature,value){return{source:'custom',modelId:String(value).replace(/^desktop:/,''),model:{}}}};
  const service=createMediaSelectionService({store,models});
  const tasks=['a','b'].map(id=>({id,feature:'text-to-image',parameters:{ratio:'1:1',resolution:'1K',count:1},status:'confirmation_required',kind:'image',selection:{source:'custom',modelId:'m1'}}));for(const task of tasks)store.write('task',task.id,task);
  store.write('imageBatch','mixed-plan',{id:'mixed-plan',confirmed:false,revision:0,modelSelection:{},items:tasks.map(t=>({taskId:t.id})),scope:{project:'p',session:'s',thread:''}});
  const {snapshot}=await service.discover({planId:'mixed-plan'});const candidate=snapshot.candidates.find(c=>c.value==='desktop:m2'),group=snapshot.groups.find(g=>g.tasks.includes('a'));assert.ok(group.tasks.includes('b'));
  await assert.rejects(()=>service.update({planId:'mixed-plan',revision:0,snapshotId:snapshot.id,candidateRef:candidate.ref,groupKey:group.key,taskIds:['missing']}),e=>e.code==='DESKTOP_PLAN_MODEL_TARGET');
  assert.equal(store.read('task','a').selection.modelId,'m1');assert.equal(store.read('imageBatch','mixed-plan').revision,0);
  const updated=await service.update({planId:'mixed-plan',revision:0,snapshotId:snapshot.id,candidateRef:candidate.ref,groupKey:group.key,taskIds:['a']});
  assert.equal(updated.revision,1);assert.deepEqual(Object.keys(updated.assignments),['a']);assert.equal(updated.assignments.a.ref,candidate.ref);assert.equal(updated.pricePreview.affectedTasks,1);assert.equal(store.read('task','a').selection.modelId,'m2');assert.equal(store.read('task','b').selection.modelId,'m1');assert.equal(store.read('imageBatch','mixed-plan').modelSelection['task:a'].optionId,'desktop:m2');assert.equal(store.read('imageBatch','mixed-plan').modelSelection[group.key],undefined);assert.equal(store.read('imageBatch','mixed-plan').default,undefined);assert.equal(await service.validateForConfirm('mixed-plan',1),true);
  const restored=await service.update({planId:'mixed-plan',revision:1,snapshotId:snapshot.id,candidateRef:candidate.ref,groupKey:group.key});assert.equal(restored.assignments.a.label,'模型二');assert.equal(store.read('task','a').selection.modelId,'m2');assert.equal(store.read('task','b').selection.modelId,'m2');assert.equal(store.read('imageBatch','mixed-plan').modelSelection['task:a'],undefined);
});

test('confirmed task keeps a configured compatible model after it is removed from routing, but still rejects deleted or incompatible models',async t=>{
  const base=process.env.BATCH_TEST_TMP||join(import.meta.dirname,'..','node_modules','.cache'),dir=await mkdtemp(join(base,'.frozen-route-')),store=openStore(dir);t.after(async()=>{try{store.close()}catch{};await rm(dir,{recursive:true,force:true})});
  const selected={optionId:'desktop:nano',billing:{unit:'张',price:null},ref:'M1',snapshotId:'snap',label:'Nano'},task={id:'frozen-task',feature:'image-to-image',parameters:{ratio:'1:1',resolution:'1K',count:1},status:'confirmation_required',kind:'image',selection:{source:'custom',modelId:'old-default-model'},modelSelection:{g1:selected}};store.write('task',task.id,task);store.write('imageBatch','frozen-plan',{id:'frozen-plan',confirmed:false,revision:1,modelSelection:{'task:frozen-task':selected},modelSnapshotId:'snap',items:[{taskId:task.id}],scope:{project:'p',session:'s',thread:''}});store.write('mediaModelSnapshot','snap',{id:'snap',groups:[]});
  let configured={value:'desktop:nano',source:'custom',billing:{price:null},limits:{ratios:['1:1'],resolutions:['1K'],counts:{min:1,max:4}}};
  const models={async generationOptions(){return[];},async configuredGenerationOption(){return configured;}};const service=createMediaSelectionService({store,models});
  assert.equal(await service.validateForConfirm('frozen-plan',1),true);
  store.write('task','frozen-single',{...task,id:'frozen-single'});assert.equal(await service.validateForConfirm('frozen-single',undefined),true);
  configured=null;await assert.rejects(()=>service.validateForConfirm('frozen-plan',1),e=>e.code==='DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
  configured={value:'desktop:nano',source:'custom',billing:{price:null},limits:{ratios:['16:9'],resolutions:['1K'],counts:{min:1,max:4}}};await assert.rejects(()=>service.validateForConfirm('frozen-plan',1),e=>e.code==='DESKTOP_PLAN_MODEL_STALE');
});

test('runtime channel and model concurrency caps admit only available resources before global capacity is exhausted',async t=>{
  const files=(await makeFiles()).slice(0,2),plan={goal:'分层限流',tasks:Array.from({length:6},(_,i)=>({id:`limit_${i+1}`,tool:'generate_image',title:`限流项 ${i+1}`,prompt:`处理素材 ${i+1}`,references:[i%2+1],count:1}))};
  const mock=mockOutbound(t,{decision:()=>call('plan_media_tasks',plan),pause:row=>row.sequence<=2?120:0});const fixture=await serviceFixture(t,{mock,assets:files});
  const configured=await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:4,maxConcurrentPerModel:2,maxConcurrentPerChannel:3,requestsPerMinute:50,modelRequestsPerMinute:30},'PUT');
  assert.equal(configured.maxConcurrentTasks,4);assert.equal(configured.maxConcurrentPerModel,2);assert.equal(configured.maxConcurrentPerChannel,3);assert.equal(configured.requestsPerMinute,50);assert.equal(configured.modelRequestsPerMinute,30);
  await fixture.req('/api/desktop/settings/runtime',{maxConcurrentTasks:4,maxConcurrentPerModel:99},'PUT',400);
  const created=await fixture.chat();await fixture.mutate(created.batch,'confirm');await fixture.wait(created.batch,b=>mock.wires.length>=1);await postpone(70);assert.ok(mock.wires.length<=2,`model limit allowed ${mock.wires.length} requests`);
  const done=await fixture.wait(created.batch);assert.equal(done.status,'completed');assert.equal(done.fulfilled,6);assert.equal(mock.wires.length,6);assert.equal(new Set(mock.wires.map(row=>row.requestId)).size,6);
});
