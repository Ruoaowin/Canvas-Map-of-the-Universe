import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';
import { selectAgentImageTask } from '../../shared/agent-image-context.js';

const base = process.env.BATCH_TEST_TMP || new URL('../../../..',import.meta.url).pathname;
const token = 'fixture-scoped-no-account-creds';
const modelOrigin='http://127.0.0.1:17351';
const observation = (source,role,variant) => ({source,role,styleKey:`style${variant}`,colorKey:`color${variant}`,label:`variant ${variant}`,evidence:'synthetic visual observation'});
const targets = [[1,'hero',[1]],[1,'detail',[2,1]],[1,'back',[1]],[3,'hero',[3]],[3,'back',[3]],[4,'hero',[4]],[4,'back',[4]]].map(([source,targetKey,sources])=>({source,targetKey,sources,title:targetKey,prompt:`fixture ${source} ${targetKey}`,count:1,ratio:'1:1',resolution:'1K'}));
const plan = {requestedProductCount:3,requestedCount:8,observations:[observation(1,'subject',1),observation(2,'detail',1),observation(3,'subject',2),observation(4,'subject',3),observation(5,'detail',3)],targets};

test('real scoped upload → clarification → seven known targets → independent total-card confirm', async t=>{
  assert.ok(process.env.BATCH_TEST_TMP,'set an isolated evidence tmp directory');
  const dataDir=await mkdtemp(join(base,'joint-profile-'));
  let account='accountA', generation=0, appOrigin, asked=0, override;
  const sent=[], inbound=[], steps=[];
  const realFetch=globalThis.fetch;
  const sharpBytes=await sharp({create:{width:8,height:8,channels:3,background:'indigo'}}).png().toBuffer();
  globalThis.fetch=async (url,options)=>{
    const address=new URL(url);
    if (address.origin===appOrigin) return realFetch(url,options);
    assert.equal(address.origin,modelOrigin,'external traffic must not leave fixture');
    if (address.pathname==='/v1/chat/completions') {
      const body=JSON.parse(options.body); asked++;
      const choice = await (override?.(body) ?? (body.messages.at(-1).role==='tool'
        ? ['generate_image_batch',plan] : ['ask_image_details',{question:'请确认第八件',recognizedCount:7,unanswered:[{key:'style',label:'第八件款式'}]}]));
      const [name,args]=choice;
      return Response.json({choices:[{message:{content:'',tool_calls:[{id:`call-${asked}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]});
    }
    assert.equal(address.pathname,'/v1/images/edits');
    const request=new Request(address,options), form=await request.formData();
    sent.push({requestId:request.headers.get('idempotency-key'),prompt:form.get('prompt'),count:Number(form.get('n')),size:form.get('size'),images:form.getAll('image[]').map(x=>x.name)});
    return Response.json({data:[{b64_json:sharpBytes.toString('base64')}]});
  };
  t.after(()=>{globalThis.fetch=realFetch;});
  const service=await startDesktopService({dataDir,sessionToken:token,sealSecret:String,openSecret:String,platform:{
    async status(){return {connected:false,account:null};},
    async captureAttachmentAccount(){const epoch=generation,id=account;return {account:id,assertCurrent(){if(epoch!==generation)throw Object.assign(Error('mock account changed'),{code:'DESKTOP_AGENT_ACCOUNT_CHANGED',status:409});}};},
    request(){assert.fail('real platform requests forbidden');},
  }});
  appOrigin=service.origin;
  t.after(()=>service.close());
  const ask=async (path,payload,method=payload===undefined?'GET':'POST')=>{
    const res=await fetch(appOrigin+path,{method,headers:{'Content-Type':'application/json','x-walangx-desktop-session':token},body:payload===undefined?undefined:JSON.stringify(payload)});
    const data=res.headers.get('content-type')?.startsWith('text/event-stream')
      ? (await res.text()).split('\n').filter(x=>x.startsWith('data: {')).map(x=>JSON.parse(x.slice(6))) : await res.json();
    return {status:res.status,data};
  };
  const request=async (...args)=>{const {status,data}=await ask(...args);assert.ok(status===200 || status===201,JSON.stringify(data));return data;};
  await request('/api/desktop/connections/test',{baseUrl:modelOrigin,protocol:'openai',models:[
    {id:'joint-vision',model:'joint-vision',adapter:'chat_completions',capabilities:['agent','vision'],tools:true},
    {id:'joint-image',model:'joint-image',adapter:'openai-images',capabilities:['image-to-image','text-to-image']},
  ]},'PUT');
  for(const f of ['agent','vision','image-to-image','text-to-image']) {
    const x={source:'custom',modelId:['agent','vision'].includes(f)?'joint-vision':'joint-image'};
    await request(`/api/desktop/routes/${f}`,{default:x,candidates:[x]},'PUT');
  }
  const {project}=await request('/api/canvas/projects',{name:'Synthetic clarity'});
  const files=await Promise.all(Array.from({length:5},async(_,i)=>{
    const bytes=await sharp({create:{width:7,height:7,channels:3,background:{r:45+i*31,g:20+i,b:100}}}).png().toBuffer();
    const uploaded=await request('/api/canvas/images',{images:[{name:`synthetic-${i+1}.png`,mime:'image/png',base64:bytes.toString('base64')}]});
    return {kind:'image',assetId:uploaded.items[0].id,name:`synthetic-${i+1}.png`};
  }));
  const scope={owner:'desktop',project:project.id,session:'canvas-joint',thread:'',account};
  const history=[];
  const persist=()=>request(`/api/desktop/projects/${project.id}/chat`,{messages:history,sessionId:scope.session},'PUT');
  async function turn(id,c,opts={}){
    const row={id,c,role:'user',ownerUserId:'desktop',agentImageScope:{...scope,account:opts.account || account},files:opts.files||[],agentImageChoice:opts.choice};
    const binding=selectAgentImageTask({messages:[...history,row],scope:row.agentImageScope,current:row});
    row.agentImageTask={id:binding.id,keys:binding.entries.map(x=>x.key)};
    history.push(row); await persist();
    const payload={messages:[{role:'user',content:c}],idempotencyKey:randomUUID(),sessionId:scope.session,turnContext:{projectId:project.id,
      taskAttachments:{projectId:project.id,thread:'',messageId:id},...(opts.action?{clarificationAction:opts.action}:{})}};
    inbound.push({id,binding:row.agentImageTask,payload});
    const response=await ask('/api/chat',payload);
    if(response.status!==200 || !Array.isArray(response.data) || response.data.some(x=>x.error))return response;
    const frames=response.data;
    const clarification=frames.find(x=>x._agentClarification)?._agentClarification;
    const batch=frames.find(x=>x._agentBatch)?._agentBatch;
    const content=frames.map(x=>x.content||'').join('');
    history.push({id:`reply-${id}`,role:'assistant',parentMessageId:id,status:'completed',c:content,ownerUserId:'desktop',agentImageScope:row.agentImageScope,
      agentImageClarification:frames.some(x=>x._agentImageState==='clarification'),agentImageTerminal:frames.some(x=>x._agentImageState==='terminal'),agentClarification:clarification});
    await persist();
    steps.push({id,clarification,batch:batch?.batchProposalId,frames});
    return {frames,clarification,batch,content};
  }
  const first=await turn('root-A','一共 5 图 3 款，目标 8 件',{files});
  assert.equal(first.clarification?.recognizedCount,7,JSON.stringify(first));
  assert.equal(first.clarification.requestedCount,8);
  assert.equal(first.clarification.taskId,'root-A');
  assert.ok(first.clarification.actions.some(a=>a.id==='accept-recognized'));
  const once=asked;
  const afterContinue=await turn('continue-A','继续生成');
  assert.equal(asked,once);
  assert.deepEqual(afterContinue.clarification,first.clarification);
  assert.equal(afterContinue.frames.filter(x=>x._agentBatch).length,0);
  assert.equal(sent.length,0);
  const action = {taskId:'root-A',proposalId:first.clarification.proposalId,action:'accept-recognized'};
  const choose = {taskId:'root-A',mode:'continue',omit:[]};
  const approved=await turn('approve-A','先做已确认 7 件',{choice:choose,action});
  assert.ok(approved.batch,JSON.stringify(approved));
  assert.equal(approved.frames.filter(x=>x._agentBatch).length,1);
  assert.equal(approved.frames.filter(x=>x._agentClarification).length,0);
  assert.equal(approved.batch.items.length,7);
  assert.equal(approved.batch.recognizedCount,3,'variant count is not inventory or delivery count');
  assert.notEqual(approved.batch.batchProposalId,action.proposalId);
  assert.equal(sent.length,0);
  const id=approved.batch.batchProposalId;
  const stale=await turn('dup-A','先做已确认 7 件',{choice:choose,action});
  assert.equal(stale.data.code,'DESKTOP_AGENT_CLARIFICATION_STALE');
  const route=`/api/desktop/image-batches/${id}`;
  await Promise.all([request(`${route}/confirm`,{scope}),request(`${route}/confirm`,{scope})]);
  let final;
  for(let i=0;i<150;i++) {
    final=(await request(`${route}?${new URLSearchParams({project:scope.project,session:scope.session,thread:''})}`)).batch;
    if(final.status!=='running')break;
    await new Promise(res=>setTimeout(res,15));
  }
  assert.equal(final.status,'completed',JSON.stringify(final));
  assert.equal(final.completed,7);
  assert.equal(sent.length,7);
  assert.equal(new Set(sent.map(x=>x.requestId)).size,7);
  assert.ok(sent.every(x=>x.count===1 && x.size==='1024x1024'));
  await request(`${route}/confirm`,{scope});
  assert.equal(sent.length,7);
  generation++;account='accountB';
  assert.equal((await ask(`${route}/confirm`,{scope})).data.code,'DESKTOP_AGENT_ACCOUNT_CHANGED');
  assert.equal((await turn('forged-other-account','先做已确认 7 件',{choice:choose,action,account:'accountA'})).data.code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  assert.equal(sent.length,7);
  await writeFile(join(process.env.BATCH_EVIDENCE_DIR || dataDir,'joint-seven-wire.json'),JSON.stringify({inbound,steps,sent,final},null,2));
});
