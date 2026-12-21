import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import express from 'express';
import { openStore } from './store.js';
import { registerChat } from './chat.js';
import { createTaskService } from './tasks.js';
import { mergeCreationAttachments } from '../../src/utils/creationAttachments.js';
import { validateModelRequest } from '../../shared/model-capability-schema.js';
import { resolveAgentTurnImages } from './agent-image-context.js';
import { selectAgentImageTask } from '../../shared/agent-image-context.js';
import { isBareAgentContinue, requestedProductCount } from '../../shared/agent-clarification.js';

const source = assetId => ({assetId,kind:'image',name:assetId+'.png'});
const five = [1,2,3,4,5].map(n=>source(`image${n}`));
const scopeA = {owner:'desktop',project:'project',session:'threadA',thread:'threadA',account:'AccountA'};
const scopeB = {...scopeA,session:'threadB',thread:'threadB'};
const tool = (name,args) => ({content:JSON.stringify({walangx:1,calls:[{name,args}]})});
const shortage = (recognizedCount=7, extra={}) => tool('ask_image_details',{question:'从 5 图 3 款中辨认的商品？',recognizedCount,...extra});
const generate = tool('generate_image',{sources:[1],prompt:'测试图',count:1});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'walangx-clarification-mock-'));
  const store = openStore(dir);
  const image = await sharp({create:{width:2,height:2,channels:3,background:'white'}}).png().toBuffer();
  const imagePath = join(dir,'fixture.png');
  await writeFile(imagePath,image);
  const blocked = new Set();
  const assets = {get:id => !blocked.has(id) && /^image[1-9]$/.test(id) ? {id,kind:'image',mime:'image/png',size:image.length,sha256:'fixture'} : null,
    locate:()=>({path:imagePath})};
  const projects = {get:async()=>true};
  const replies = [];
  const observations = [];
  const drafts = [];
  const dispatches = [];
  const scopes = [];
  let current = {account:'AccountA',generation:0};
  let accountReady=true;
  let allowGeneration=false;
  const selection = {source:'custom',modelId:'mock',model:{capabilities:['vision'],label:'Mock'}};
  const models = {select:async()=>selection,fallbackFor:()=>[],agentCapabilities:async()=>({'image-to-image':true})};
  const platform = {captureMemorySession:()=>current.generation};
  const upstream = {
    inputImages:async rows=>rows.map(input=>`mock:${input.assetId}`),
    agent:async (_selection,messages,_options)=>{
      observations.push(messages.map(row=>row.content));
      const reply=replies.shift();
      assert.ok(reply,'No local mock reply expected');
      return typeof reply === 'function' ? reply(_options) : reply;
    },
  };
  const tasks = {queueUsage(){}, async draftBatch(entries,signal,principal,assertCurrent){
    signal.throwIfAborted(); principal?.assertCurrent(); assertCurrent?.();
    drafts.push(entries);
    return entries.map((_,n)=>({id:`draft_${n}`,status:'confirmation_required'}));
  }};
  const app = express();
  app.use(express.json());
  app.use((req,_res,next)=>{ req.user={id:'desktop'}; next(); });
  registerChat(app,{store,models,upstream,platform,tasks,assets,projects,
    async resolveAccount(){
      if (!accountReady) throw Object.assign(new Error('unavailable'),{status:409,code:'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE'});
      const {account,generation}=current;
      const assertCurrent=()=>{
        if (current.generation!==generation) throw Object.assign(new Error('changed'),{status:409,code:'DESKTOP_AGENT_ACCOUNT_CHANGED'});
      };
      assertCurrent();
      return {account,assertCurrent};
    },
    async prepareClarifiedRange(state,{assertCurrent}){
      assertCurrent();
      scopes.push(state);
      // Stage-2 seam double: partial consent can prepare an exact-range proposal, not dispatch it.
      return {content:`mock proposal for ${state.recognizedCount}`,tasks:[],imageTerminal:true};
    },
  });
  app.use((e,_req,res,_next)=>res.status(e.status||500).json({error:e.message,code:e.code}));
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); store.close();
    await rm(dir,{recursive:true,force:true});
  });
  const url = `http://127.0.0.1:${server.address().port}/api/chat`;
  function update(messages) {store.saveChat('project',{messages,sessionId:'canvas',summary:''});}
  function enqueue(scope,id,c,{files=[],choice,action}={}) {
    const messages = store.chat('project').messages;
    const row = {id,role:'user',c,ownerUserId:'desktop',studioCreationThreadId:scope.thread,agentImageScope:scope,
      files,agentImageChoice:choice,...(action?.action==='add-images' ? {agentClarificationSupplement:action} : {})};
    const task=selectAgentImageTask({messages:[...messages,row],scope,current:row});
    row.agentImageTask={id:task.id,keys:task.entries.map(entry=>entry.key)};
    update([...messages,row]);
    return row;
  }
  function receipt(row,result) {
    const messages=store.chat('project').messages;
    update([...messages,{...row,id:`reply_${row.id}`,role:'assistant',parentMessageId:row.id,status:'completed',
      c:result.content,agentImageClarification:result.imageClarification,agentImageTerminal:result.imageTerminal,
      agentClarification:result.clarification}]);
  }
  const body=(row,action,stream=false)=>({sessionId:row.agentImageScope.session,
    messages:[{role:'user',content:row.c}],stream,idempotencyKey:`req_${row.id}`,turnContext:{projectId:'project',taskAttachments:{projectId:'project',thread:row.studioCreationThreadId,messageId:row.id},...(action?{clarificationAction:action}:{})}});
  async function send(row,action,{stream=false,save=true}={}) {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body(row,action,stream))});
    const data = stream && response.ok ? await response.text() : await response.json();
    if (response.ok && save && !stream) receipt(row,data);
    return {status:response.status,data};
  }
  function confirmBatch(proposal) {
    assert.ok(scopes.includes(proposal));
    if (!allowGeneration) {allowGeneration=true; dispatches.push(...Array.from({length:proposal.recognizedCount},(_,i)=>i+1));}
  }
  return {accountsReady:value=>{accountReady=value;}, switchAccount:account=>{current={account,generation:current.generation+1};},
    replies,observations,drafts,scopes,dispatches,enqueue,send,body,store,assets,projects,blocked,confirmBatch};
}

const choice = state => ({taskId:state.taskId,mode:'continue',omit:[]});
const action = (state,id,value) => ({taskId:state.taskId,proposalId:state.proposalId,action:id,...(value===undefined?{}:{value})});
async function seed(f,scope=scopeA,id='A', withFields={}) {
  f.replies.push(shortage(7,withFields));
  const row=f.enqueue(scope,id,'5 图、3 款，目标 8 件，不混淆件数',{files:five});
  const response=await f.send(row);
  assert.equal(response.status,200,JSON.stringify(response.data));
  assert.match(response.data.content,/已辨认 7 件商品，目标 8 件/);
  return response.data.clarification;
}

test('5 images, 3 styles, 7 items vs 8; passive repeats retain current proposal; scoped consent only prepares seven', async t=>{
  const f=await fixture(t);
  const initial=await seed(f,scopeA,'A',{unanswered:[{key:'style',label:'风格'}]});
  assert.deepEqual(initial.actions.map(row=>row.id),['accept-recognized','reidentify','add-images','change-count']);
  assert.deepEqual(initial.unanswered,[{key:'style',label:'风格'}]);
  for (const [i,text] of ['继续','继续生成','先做已确认 7 件','确定','好的'].entries()) {
    const next=await f.send(f.enqueue(scopeA,`passive${i}`,text));
    assert.deepEqual(next.data.clarification,initial);
  }
  assert.equal(f.observations.length,1);
  assert.deepEqual(f.drafts,[]);
  assert.deepEqual(f.dispatches,[]);
  const approve=action(initial,'accept-recognized');
  const result=await f.send(f.enqueue(scopeA,'approve','先做已确认 7 件',{choice:choice(initial)}),approve);
  assert.equal(result.data.content,'mock proposal for 7');
  assert.equal(f.scopes[0].recognizedCount,7);
  assert.equal(f.scopes[0].requestedCount,8);
  assert.deepEqual(f.dispatches,[]);
  const repeated=await f.send(f.enqueue(scopeA,'repeat','先做已确认 7 件',{choice:choice(initial)}),approve);
  assert.equal(repeated.data.code,'DESKTOP_AGENT_CLARIFICATION_STALE');
  f.confirmBatch(f.scopes[0]); f.confirmBatch(f.scopes[0]);
  assert.deepEqual(f.dispatches,[1,2,3,4,5,6,7]);
  assert.equal(f.scopes.length,1);
});

test('SSE resumes a broken 确定 exchange from saved references and blocks a missing original before the model',async t=>{
  const f=await fixture(t);
  const root=f.enqueue(scopeA,'styles','将图中八款分别生成白底图',{files:five});
  const reply=(row,c)=>({...row,id:`reply_${row.id}`,role:'assistant',parentMessageId:row.id,status:'completed',c,files:[]});
  const broken={...root,id:'old',c:'确定',files:[],agentImageTask:{id:'old',keys:[]},agentImageChoice:{taskId:root.id,mode:'',omit:[]}};
  const messages=[root,reply(root,'能区分出 7 款。请补传第 8 款，或确认按这 7 款做。'),broken,
    reply(broken,'好的，按 7 款做。当前工作台没有可引用的原图，请重新上传之前的 5 张参考图。')];
  const resume=id=>{
    f.store.saveChat(scopeA.project,{messages,sessionId:'canvas'});
    return f.enqueue(scopeA,id,'确定',{choice:broken.agentImageChoice});
  };
  f.blocked.add('image4');
  const blocked=await f.send(resume('missing'));
  assert.equal(blocked.data.code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  assert.equal(f.observations.length,0);
  f.blocked.clear();
  f.replies.push({content:'已重新核对款式。'});
  const result=await f.send(resume('resume'),undefined,{stream:true});
  assert.match(result.data,/5 张已核验原图/);
  assert.deepEqual(f.observations[0].at(-1).slice(1).map(p=>p.image_url.url),five.map(file=>`mock:${file.assetId}`));
  assert.match(f.observations[0][0],/将图中八款分别生成白底图/);
  assert.deepEqual(f.dispatches,[]);
});

test('normal sufficient request still creates only a normal confirmation card', async t=>{
  const f=await fixture(t);
  f.replies.push(shortage(8),generate);
  const result=await f.send(f.enqueue(scopeA,'normal','目标 8 件',{files:five}));
  assert.equal(result.status,200,JSON.stringify(result.data));
  assert.equal(result.data.tasks[0].status,'confirmation_required');
  assert.equal(result.data.clarification,undefined);
  assert.equal(f.drafts.length,1);
  assert.equal(f.observations.length,2);
  assert.deepEqual(f.dispatches,[]);
});

test('writes without quantity assessment cannot create drafts; SSE preserves structured counts', async t=>{
  const f=await fixture(t);
  f.replies.push(generate,generate);
  const blocked=await f.send(f.enqueue(scopeA,'blocked','目标 8 件',{files:five}));
  assert.match(blocked.data.content,/先使用 ask_image_details/);
  assert.equal(f.drafts.length,0);
  f.replies.push(shortage());
  const result=await f.send(f.enqueue(scopeA,'stream','目标 8 件',{files:five}),undefined,{stream:true});
  const events=result.data.split('\n\n').map(frame=>frame.slice(6)).filter(frame=>frame && frame!=='[DONE]').map(JSON.parse);
  assert.deepEqual(events.filter(event=>event._agentClarification).map(event=>{
    const {taskId,recognizedCount,requestedCount}=event._agentClarification;
    return {taskId,recognizedCount,requestedCount};
  }),[{taskId:'stream',recognizedCount:7,requestedCount:8}]);
  assert.equal(events.filter(event=>event._customApiTask).length,0);
});

test('changing quantity rotates proposal with no consent; answered fields disappear; reidentify rotates again', async t=>{
  const f=await fixture(t);
  const original=await seed(f,scopeA,'A',{unanswered:[{key:'style',label:'风格'},{key:'ratio',label:'比例'}]});
  f.replies.push(shortage(7,{answered:['ratio']}));
  const answer=await f.send(f.enqueue(scopeA,'ratio','1:1'));
  assert.deepEqual(answer.data.clarification.unanswered,[{key:'style',label:'风格'}]);
  const answered=answer.data.clarification;
  const changed=await f.send(f.enqueue(scopeA,'changed','改数量：9 件',{choice:choice(answered)}),action(answered,'change-count',9));
  assert.equal(changed.data.clarification.requestedCount,9);
  assert.notEqual(changed.data.clarification.proposalId,original.proposalId);
  assert.deepEqual(f.scopes,[]);
  const next=changed.data.clarification;
  f.replies.push(shortage(8,{unanswered:[{key:'ratio',label:'比例'}],answered:['style']}));
  const rechecked=await f.send(f.enqueue(scopeA,'rechecked','重新识别',{choice:choice(next)}),action(next,'reidentify'));
  assert.match(rechecked.data.content,/已辨认 8 件商品，目标 9 件/);
  assert.deepEqual(rechecked.data.clarification.unanswered,[{key:'style',label:'风格'}]);
  assert.notEqual(rechecked.data.clarification.proposalId,next.proposalId);
  const stale=await f.send(f.enqueue(scopeA,'stale','先做已确认 7 件',{choice:choice(next)}),action(next,'accept-recognized'));
  assert.equal(stale.data.code,'DESKTOP_AGENT_CLARIFICATION_STALE');
  assert.deepEqual(f.drafts,[]);
});

test('lowering the target to inventory is not an approval; continue retains the new target', async t=>{
  const f=await fixture(t);
  const old=await seed(f);
  const reduced=await f.send(f.enqueue(scopeA,'reduced','改数量：7 件',{choice:choice(old)}),action(old,'change-count',7));
  assert.match(reduced.data.content,/目标 7 件.*未提交生成/);
  assert.equal(reduced.data.clarification,undefined);
  const passive=await f.send(f.enqueue(scopeA,'continue','继续'));
  assert.match(passive.data.content,/沿用目标 7 件/);
  assert.equal(f.observations.length,1);
  assert.deepEqual(f.scopes,[]);
  assert.deepEqual(f.drafts,[]);
});

test('5 plus 3 cumulative is accepted and reassessed, 5 plus 4 is refused by scoped input', async t=>{
  const f=await fixture(t);
  const old=await seed(f);
  const add=action(old,'add-images');
  const tooMany=f.enqueue(scopeA,'nine','补图',{files:[6,7,8,9].map(n=>source(`image${n}`)),choice:choice(old),action:add});
  const direct=(row)=>resolveAgentTurnImages({user:{id:'desktop'}},f.body(row,add),{store:f.store,projects:f.projects,assets:f.assets,attachmentAccount:{account:scopeA.account,assertCurrent(){}}});
  await assert.rejects(direct(tooMany),/最多使用 8 张/);
  f.store.saveChat('project',{messages:f.store.chat('project').messages.slice(0,-1),sessionId:'canvas',summary:''});
  const okay=f.enqueue(scopeA,'eight','补图',{files:[6,7,8].map(n=>source(`image${n}`)),choice:choice(old),action:add});
  const verified=await direct(okay);
  assert.equal(verified.taskId,'A');
  assert.equal(verified.references.length,8);
  assert.equal(verified.continued,true);
  f.replies.push(shortage(6));
  const result=await f.send(okay,add);
  assert.equal(result.data.clarification.recognizedCount,6);
  assert.notEqual(result.data.clarification.proposalId,old.proposalId);
  assert.deepEqual(f.drafts,[]);
});

test('scoped roots are independent; late same-scope response cannot restore A over new task C', async t=>{
  const f=await fixture(t);
  const old=await seed(f);
  let unblock, ready;
  const arrived=new Promise(resolve=>{ready=resolve;});
  f.replies.push(()=>new Promise(resolve=>{unblock=resolve;ready();}));
  const late=f.send(f.enqueue(scopeA,'late','重新识别',{choice:choice(old)}),action(old,'reidentify'));
  await arrived;
  const other=await seed(f,scopeB,'B');
  const fresh=await seed(f,scopeA,'C');
  unblock(shortage(2));
  assert.equal((await late).data.code,'DESKTOP_AGENT_CLARIFICATION_STALE');
  assert.equal(fresh.taskId,'C');
  const approveB=await f.send(f.enqueue(scopeB,'approveB','先做已确认 7 件',{choice:choice(other)}),action(other,'accept-recognized'));
  assert.equal(approveB.status,200);
  assert.deepEqual(f.scopes.map(row=>row.taskId),['B']);
  assert.deepEqual(f.drafts,[]);
});

test('same desktop/session/task cannot redeem approval after account change or uncertain state', async t=>{
  const f=await fixture(t);
  const old=await seed(f);
  f.switchAccount('AccountB');
  const event=action(old,'accept-recognized');
  const wrong=f.enqueue(scopeA,'wrong','先做已确认 7 件',{choice:choice(old)});
  assert.equal((await f.send(wrong,{...event,account:'AccountA'})).data.code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  f.accountsReady(false);
  assert.equal((await f.send(wrong,event)).data.code,'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE');
  assert.deepEqual(f.scopes,[]);
  assert.deepEqual(f.drafts,[]);
});

test('A to B to A while waiting produces no stale task id and neither persists nor prepares', async t=>{
  const f=await fixture(t);
  let unblock, ready;
  const arrived=new Promise(resolve=>{ready=resolve;});
  f.replies.push(({onEvent})=>new Promise((resolve,reject)=>{unblock=()=>{
    try { onEvent({content:'STALE PROVISIONAL TEXT'}); resolve(shortage()); } catch(error) { reject(error); }
  };ready();}));
  const late=f.send(f.enqueue(scopeA,'A','目标 8 件',{files:five}),undefined,{stream:true});
  await arrived;
  f.switchAccount('AccountB'); f.switchAccount('AccountA');
  unblock();
  const error=await late;
  assert.match(error.data,/DESKTOP_AGENT_ACCOUNT_CHANGED/);
  assert.doesNotMatch(error.data,/STALE PROVISIONAL TEXT|_agentClarification|taskId/);
  assert.deepEqual(f.scopes,[]);
  assert.deepEqual(f.drafts,[]);
});

test('no new files can continue verified root; invalid originals and unknown root fail before approval',async t=>{
  const f=await fixture(t);
  const old=await seed(f);
  const row=f.enqueue(scopeA,'none','继续');
  const deps={store:f.store,projects:f.projects,assets:f.assets,attachmentAccount:{account:scopeA.account,assertCurrent(){}}};
  const resolved=await resolveAgentTurnImages({user:{id:'desktop'}},f.body(row),deps);
  assert.equal(resolved.taskId,'A');
  assert.equal(resolved.references.length,5);
  f.blocked.add('image1');
  const error=await f.send(row,action(old,'accept-recognized'));
  assert.equal(error.data.code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  assert.equal(error.data.taskId,undefined);
  const badBody=f.body(row); badBody.turnContext.taskAttachments.messageId='unknown';
  await assert.rejects(resolveAgentTurnImages({user:{id:'desktop'}},badBody,deps),{code:'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE'});
  f.blocked.clear();
  const chat=f.store.chat('project');
  chat.messages.find(row=>row.id==='A').agentImageTask.id='unverified_root';
  f.store.saveChat('project',chat);
  await assert.rejects(resolveAgentTurnImages({user:{id:'desktop'}},f.body(row),deps),{code:'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE'});
  assert.deepEqual(f.scopes,[]);
});

test('new task keeps its draft files but not old quantity or answers; quoted/negated continues do not inherit', async t=>{
  const f=await fixture(t);
  const old=await seed(f,scopeA,'A',{unanswered:[{key:'aspect',label:'比例'}]});
  for (const text of ['不要继续','他说“继续”','继续生成下一组图片','引用继续生成即可']) {
    assert.equal(isBareAgentContinue(text),false);
    const row={role:'user',id:'quote',agentImageScope:scopeA,ownerUserId:'desktop',studioCreationThreadId:'threadA',c:text,files:[]};
    const task=selectAgentImageTask({messages:[...f.store.chat('project').messages,row],scope:scopeA,current:row});
    assert.deepEqual(task,{id:'quote',entries:[],continued:false});
  }
  assert.equal(requestedProductCount('5 图、3 款、输出 8 张'),null);
  const row=f.enqueue(scopeA,'B','继续生成',{files:[source('image6')],choice:{...choice(old),mode:'new'}});
  assert.deepEqual(row.agentImageTask,{id:'B',keys:['B:image6']});
  const result=await f.send(row);
  assert.match(result.data.content,/没有可以继续/);
  assert.equal(result.data.clarification,undefined);
  assert.equal(f.observations.length,1);
});

test('home chooser caps draft at five; model declarations and legacy task service enforce distinct limits', async t=>{
  const f=await fixture(t);
  const sixth=source('image6');
  assert.equal(mergeCreationAttachments([],five).added.length,5);
  const chooser=mergeCreationAttachments([],[...five,sixth]);
  assert.deepEqual(chooser.added,five);
  assert.equal(chooser.limitReached,true);
  assert.equal(mergeCreationAttachments(five,[sixth]).limitReached,true);
  const check=(templateId,referenceImages)=>validateModelRequest({templateId},{prompt:'fixture',referenceImages}).errors;
  for (const [templateId,max] of [['generic.image',1],['openai.gpt-image',4],['generic.multimodal',8]]) {
    assert.equal(check(templateId,Array(max).fill('mock')).some(e=>e.code==='MEDIA_LIMIT'),false);
    const over=check(templateId,Array(max+1).fill('mock')).find(e=>e.code==='MEDIA_LIMIT');
    assert.match(over.message,new RegExp(`${max} 个`));
  }
  const tasks=createTaskService({store:f.store,assets:f.assets,models:{select:async()=>({source:'custom',modelId:'mock',model:{label:'fixture'}})}});
  t.after(()=>tasks.close());
  const entries=count=>Array.from({length:count},(_,i)=>({kind:'image',body:{prompt:`fixture ${i+1}`,count:4}}));
  const signal=new AbortController().signal;
  await assert.rejects(tasks.draftBatch(entries(5),signal),/任务明细无效/);
  await assert.rejects(tasks.draftBatch([{kind:'image',body:{prompt:'five outputs',count:5}}],signal),/生成数量无效/);
  await assert.rejects(tasks.draftBatch(entries(4),signal,undefined,()=>{throw Error('turn invalidated before storage');}),/turn invalidated/);
  assert.equal(f.store.list('task').length,0);
  const cards=await tasks.draftBatch(entries(4),signal);
  assert.equal(cards.length,4);
  assert.ok(cards.every(card=>card.parameters.count===4 && card.status==='confirmation_required'));
});
