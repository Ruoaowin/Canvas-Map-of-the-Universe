import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { builtInCallTemplates, makeCallScriptDocument } from '../../shared/desktop-call-templates.js';
import { desktopAdapters } from '../../shared/desktop-model-config.js';
import { selectAgentImageTask } from '../../shared/agent-image-context.js';
import { runCallScript, validateCallSource } from './call-script-runtime.js';
import { scriptMediaResult } from './call-script-broker.js';
import { startDesktopService } from './index.mjs';

const defaultIds = ['openai-images', 'openai-chat', 'openai-responses-image', 'gemini-image', 'agnes-image', 'grok-image'];
const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'skyblue' } }).png().toBuffer();
const base64 = png.toString('base64');
const image = `data:image/png;base64,${base64}`;
const sample = Buffer.alloc(44 + 8000 * 2);
sample.write('RIFF', 0);
sample.writeUInt32LE(sample.length - 8, 4);
sample.write('WAVEfmt ', 8);
sample.writeUInt32LE(16, 16);
sample.writeUInt16LE(1, 20);
sample.writeUInt16LE(1, 22);
sample.writeUInt32LE(8000, 24);
sample.writeUInt32LE(16000, 28);
sample.writeUInt16LE(2, 32);
sample.writeUInt16LE(16, 34);
sample.write('data', 36);
sample.writeUInt32LE(sample.length - 44, 40);
const secret = 'fixture-owned-group-key';
const token = 'local-call-scripts-integration-session';
const platform = { status: async () => ({ connected: false }) };
const scriptId = 'script_images_test';
const savedEntry = builtInCallTemplates[0];

async function setup(t, handleResponse, platformAdapter = platform) {
  const dirs = [];
  const instances = [];
  const calls = [];
  const provider = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const raw = Buffer.concat(parts).toString();
    const multipart = String(req.headers['content-type']).startsWith('multipart/');
    const body = multipart ? Object.fromEntries(await new Response(Buffer.concat(parts), { headers: { 'Content-Type': req.headers['content-type'] } }).formData()) : raw ? JSON.parse(raw) : {};
    calls.push({ url: req.url, authorization: req.headers.authorization, googleKey: req.headers['x-goog-api-key'], body });
    if (handleResponse?.(res, req)) return;
    if (req.url === '/v1/audio/speech' || req.url === '/sample.wav') {
      res.setHeader('content-type', 'audio/x-wav');
      return res.end(sample);
    }
    if (req.url === '/v1/chat/completions' && body.audio) {
      const content = body.model === 'chat-audio-link' ? '[试听](/sample.wav)' : '普通文字回复';
      const message = body.model === 'chat-audio-base64' ? { audio: { data: sample.toString('base64') } }
        : body.model === 'chat-audio-image' ? { audio: { data: base64 } } : { content };
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ choices: [{ message }] }));
    }
    const result = req.url === '/v1/responses' ? { output: [{ type: 'image_generation_call', result: base64 }] }
      : req.url === '/v1/chat/completions' ? { choices: [{ message: { content: body.model === 'chat-test' ? '文本结果' : image } }] }
      : req.url.startsWith('/v1beta/models/') ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: base64 } }] } }] }
      : { data: [{ b64_json: base64 }] };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(result));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(async () => {
    await Promise.all(instances.map(service => service.close()));
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  async function start(existing) {
    const dir = existing || await mkdtemp(join(tmpdir(), 'walangx-call-script-'));
    if (!existing) dirs.push(dir);
    const service = await startDesktopService({ dataDir: dir, sessionToken: token, platform:platformAdapter, sealSecret: value => Buffer.from(value).toString('base64'), openSecret: value => Buffer.from(value, 'base64').toString() });
    instances.push(service);
    async function request(path, payload, method = payload === undefined ? 'GET' : 'POST', status) {
      const r = await fetch(service.origin + path, { method, headers: { 'x-walangx-desktop-session': token, 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
      const data = await r.json();
      if (status !== undefined) assert.equal(r.status, status, JSON.stringify(data));
      else assert.ok(r.ok, JSON.stringify(data));
      return data;
    }
    return { service, request, dir };
  }
  const baseUrl = `http://127.0.0.1:${provider.address().port}`;
  const { service, request, dir } = await start();
  async function saveModels(models, api = request) {
    await api('/api/desktop/channels/test-channel', { name: '本机服务', baseUrl }, 'PUT');
    return api('/api/desktop/connections/test-group', { channelId: 'test-channel', name: '测试组', protocol: 'openai', key: secret, models }, 'PUT');
  }
  async function generate(id, modelId, options = {}, expected = 'completed', api = request) {
    await api('/api/generate/image2', { prompt: '生成测试图片', _taskId: id, modelId: `desktop:${modelId}`, ...options });
    for (let i = 0; i < 120; i++) {
      const result = await api('/api/generate/result/' + id);
      if (result.status === expected) return result;
      assert.notEqual(result.status, 'failed', JSON.stringify(result));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Task did not reach the expected status');
  }
  return { calls, service, request, saveModels, generate, start, dir, baseUrl };
}

test('Gemini Banana masked edit sends aligned grayscale mask after source and rejects empty selection',async t=>{
  const {calls,request,saveModels}=await setup(t);
  const ids=['Nano-Banana-Pro','nano-banana-2.1','nano-banana-3'];
  const {connection}=await saveModels(ids.map((model,i)=>({id:'banana'+i,model,adapter:'gemini-image'})));
  assert.ok(connection.models.every(m=>m.capabilities.includes('masked-edit')));
  const candidates=ids.map((_,i)=>({source:'custom',modelId:'banana'+i}));
  await request('/api/desktop/routes/masked-edit',{candidates,default:candidates[1]},'PUT');
  const route=(await request('/api/function-routes')).routes['image-local-edit'];
  assert.equal(route.modelId,'desktop:banana1');assert.equal(route.options.length,3);
  const mask=await sharp(Buffer.from([0,255,0,255]),{raw:{width:2,height:2,channels:1}}).png().toBuffer();
  const edit={prompt:'改为蓝色',modelId:'desktop:banana0',editMode:'brush',referenceImages:[image],mask:{base64:mask.toString('base64')}};
  await request('/api/ai-edit',edit);
  const parts=calls.at(-1).body.contents[0].parts;
  assert.equal(parts.length,3);assert.match(parts[0].text,/白色区域/);assert.equal(parts[1].inlineData.data,base64);
  const {data,info}=await sharp(Buffer.from(parts[2].inlineData.data,'base64')).greyscale().raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,16);assert.equal(info.height,16);assert.equal(data[0],0);assert.equal(data[15],255);
  await request('/api/ai-edit',{...edit,mask:null},'POST',400);assert.equal(calls.length,1);
});

test('route fallback retries missing default once, not auth errors or manual alternatives',async t=>{
  let status=404;
  const {calls,request,saveModels}=await setup(t,res=>{
    if(calls.at(-1).body.model!=='missing')return false;
    res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'model_not_found',message:'The model missing does not exist'}}));return true;
  });
  await saveModels(['missing','backup'].map(id=>({id,model:id,adapter:'chat_completions',capabilities:['agent','vision']})));
  const [first,second]=['missing','backup'].map(modelId=>({source:'custom',modelId}));
  const ask=(data={},code)=>request('/api/chat',{stream:false,messages:[{role:'user',content:'你好'}],...data},'POST',code);
  for(const feature of ['agent','vision'])await request('/api/desktop/routes/'+feature,{candidates:[first,second],default:first,fallback:second},'PUT');
  await ask();await ask({messages:[{role:'user',content:'看图',images:[image]}]});await ask({modelId:'desktop:backup'});
  assert.deepEqual(calls.map(c=>c.body.model),['missing','backup','missing','backup','backup']);
  status=401;const error=await ask({},502);assert.ok(error.error);assert.equal(calls.length,6);
});

test('multiple fallbacks follow selection order, stop on success and clear on save',async t=>{
  const {calls,request,saveModels}=await setup(t,res=>{
    if(calls.at(-1).body.model==='ok')return false;
    res.writeHead(404,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:'model_not_found',message:'The model does not exist'}}));return true;
  });
  const ids=['first','ok','missing','unused'];
  await saveModels(ids.map(id=>({id,model:id,adapter:'chat_completions',capabilities:['agent','vision']})));
  const candidates=ids.map(modelId=>({source:'custom',modelId}));
  const put=(fallbacks,status)=>request('/api/desktop/routes/agent',{candidates,default:candidates[0],fallbacks},'PUT',status);
  const ask=status=>request('/api/chat',{stream:false,messages:[{role:'user',content:'你好'}]},'POST',status);
  await put([candidates[2],candidates[1],candidates[3]]);await ask();
  assert.deepEqual(calls.map(c=>c.body.model),['first','missing','ok']);
  await put([candidates[1],candidates[1]],400);await put([candidates[0]],400);
  await put([]);await ask(502);assert.equal(calls.length,4);
});

test('502 failover reaches the third backup in order on both routes and reports the actual chain', async t => {
  let statuses = [];
  const {calls,service,request,saveModels} = await setup(t,res=>{
    const status = statuses.shift() || 200;
    res.writeHead(status,{'content-type':'application/json'});
    res.end(JSON.stringify(status === 200 ? {choices:[{message:{content:'第三个备用已回复'}}]} :
      {error:{message:'Upstream service temporarily unavailable',type:'upstream_error',param:'',code:null}}));
    return true;
  });
  const ids=['main','a','b','c','unused'];
  await saveModels(ids.map(id=>({id,model:id,adapter:id==='b'?'responses':'chat_completions'})));
  const candidates=ids.map(modelId=>({source:'custom',modelId}));
  for (const feature of ['agent','vision']) await request('/api/desktop/routes/'+feature,
    {candidates,default:candidates[0],fallbacks:[candidates[3],candidates[2],candidates[1],candidates[4]]},'PUT');
  const ask=async(vision=false)=>{
    const result=await fetch(service.origin+'/api/chat',{method:'POST',headers:{'content-type':'application/json','x-walangx-desktop-session':token},
      body:JSON.stringify({assistantContext:{canvasWorkflow:true},messages:[{role:'user',content:'给我画布工作流',...(vision?{images:[image]}:{})}]})});
    return (await result.text()).split('\n').filter(s=>s.startsWith('data: {')).map(s=>JSON.parse(s.slice(6)));
  };
  statuses=[502,503,502,200];
  const events=await ask();
  assert.deepEqual(calls.map(c=>c.body.model),['main','c','b','a']);
  assert.deepEqual(events.filter(e=>e.content).map(e=>e.content),['第三个备用已回复']);
  const step=events.map(e=>e._execution).findLast(e=>e?.id==='textModel');
  assert.equal(step.status,'completed');assert.match(step.detail,/main.*502.*c.*503.*b.*502.*a/);
  assert.ok(!JSON.stringify(events).includes(secret));
  statuses=[502,502,502,502];
  const failed=await ask(true);
  assert.deepEqual(calls.slice(4).map(c=>c.body.model),['main','c','b','a']);
  assert.ok(calls.slice(4).every(c=>JSON.stringify(c.body).includes(image)));
  assert.equal(failed.at(-1).code,'CUSTOM_API_UPSTREAM_502');
  assert.match(failed.at(-1).error,/3 个备用/);
  assert.equal(failed.map(e=>e._execution).findLast(e=>e?.id==='textModel').status,'failed');
  statuses=[502,200];await ask();assert.deepEqual(calls.slice(8).map(c=>c.body.model),['main','c']);
  assert.equal((await request('/api/desktop/settings')).routes.agent.default.modelId,'main');
});

test('failover after a tool read keeps observations without leaking provider-specific call IDs or resetting the budget', async t => {
  const {calls,request,saveModels}=await setup(t,res=>{
    const n=calls.length;
    if (n===2 || n===4) {
      const message=n===2 ? {content:'',tool_calls:[{id:'first-provider-private-id',type:'function',function:{name:'read_tools',arguments:'{}'}}]}
        : {content:JSON.stringify({walangx:1,calls:[{name:'read_context',args:{}}]})};
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message}]}));
    } else {
      res.writeHead(502,{'content-type':'application/json'});res.end('{}');
    }
    return true;
  });
  const ids=['main','native','json','last','unused'];
  await saveModels(ids.map(id=>({id,model:id,adapter:'chat_completions',tools:id==='native'})));
  const candidates=ids.map(modelId=>({source:'custom',modelId}));
  await request('/api/desktop/routes/agent',{candidates,default:candidates[0],fallbacks:candidates.slice(1)},'PUT');
  const result=await request('/api/chat',{stream:false,messages:[{role:'user',content:'读取并整理'}],assistantContext:{canvasWorkflow:true},turnContext:{nodes:[{kind:'info',title:'独立测试节点'}]}},'POST',502);
  assert.equal(result.code,'CUSTOM_API_UPSTREAM_502');
  assert.deepEqual(calls.map(c=>c.body.model),['main','native','native','json','json','last']);
  assert.match(JSON.stringify(calls[2].body),/first-provider-private-id/);
  const history=JSON.stringify(calls.at(-1).body.messages.slice(1));
  assert.doesNotMatch(history,/first-provider-private-id/);
  assert.match(history,/read_tools/);assert.match(history,/独立测试节点/);
});

test('fallback ignores permanent errors, manual alternatives, and a stream that has emitted text', async t=>{
  let status=400;
  const {calls,request,saveModels}=await setup(t,res=>{
    if (status===200) {
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end('data: {"choices":[{"delta":{"content":"部分回复"}}]}\n\n');
    } else { res.writeHead(status,{'content-type':'application/json'});res.end('{}'); }
    return true;
  });
  await saveModels(['main','backup'].map(id=>({id,model:id,adapter:'chat_completions'})));
  const candidates=['main','backup'].map(modelId=>({source:'custom',modelId}));
  await request('/api/desktop/routes/agent',{candidates,default:candidates[0],fallbacks:[candidates[1]]},'PUT');
  const ask=modelId=>request('/api/chat',{stream:false,modelId,messages:[{role:'user',content:'你好'}]},'POST',502);
  for (status of [400,401,402,403,404,413,422,200]) await ask();
  status=502;await ask('desktop:backup');
  assert.deepEqual(calls.map(c=>c.body.model),[...Array(8).fill('main'),'backup']);
});

test('500 candidates and long backup order survive import; missing defaults make only three fallback requests', async t => {
  const {calls,service,request,saveModels,start} = await setup(t,res => {
    res.writeHead(404,{'content-type':'application/json'});
    res.end(JSON.stringify({error:{code:'model_not_found',message:'Model does not exist'}}));
    return true;
  });
  const models = Array.from({length:500}, (_,i) => ({id:`r${i}`,model:`pick-${i}`,adapter:'chat_completions',capabilities:['agent','vision']}));
  await saveModels(models);
  const candidates = models.map(({id}) => ({source:'custom',modelId:id}));
  const fallbacks = candidates.slice(1).reverse();
  const payload = {candidates, default:candidates[0], fallbacks};
  const save = (body,code) => request('/api/desktop/routes/agent',body,'PUT',code);
  assert.deepEqual((await save(payload)).route.fallbacks, fallbacks);
  await request('/api/desktop/routes/vision',{candidates:[],default:null,fallbacks:[]},'PUT');
  await save({...payload,candidates:[...candidates,candidates[0]]},400);
  await request('/api/desktop/connections/test-group',{models:[...models,{...models[0],id:'r500'}]},'PUT',400);
  await request('/api/desktop/routes/text-to-image',{candidates},'PUT',400);
  await save({candidates:[{source:'platform',modelId:'not-available'}]},400);
  await save({candidates:[null]},400);
  const preserved = (await request('/api/desktop/settings')).routes.agent;
  assert.deepEqual(preserved.candidates,candidates);
  assert.equal(preserved.fallbacks.length,499);
  await request('/api/chat',{stream:false,messages:[{role:'user',content:'Check retry budget'}]},'POST',502);
  assert.deepEqual(calls.map(call => call.body.model),['pick-0','pick-499','pick-498','pick-497']);
  const doc = await service.channelSettings.export();
  assert.ok(!JSON.stringify(doc).includes(secret));
  const restored = await start();
  const oversized = structuredClone(doc);
  oversized.routes.agent.candidates.push(candidates[0]);
  await assert.rejects(restored.service.channelSettings.import(oversized),/500/);
  assert.equal((await restored.request('/api/desktop/settings')).connections.length,0);
  assert.equal(await restored.service.channelSettings.import(doc),1);
  const {connections,routes} = await restored.request('/api/desktop/settings');
  const names = new Map(connections[0].models.map(m => [m.id,m.model]));
  assert.equal(routes.agent.candidates.length,500);
  assert.equal(names.get(routes.agent.default.modelId),'pick-0');
  assert.deepEqual(routes.agent.fallbacks.map(r=>names.get(r.modelId)),models.slice(1).reverse().map(m=>m.model));
  assert.deepEqual(routes.vision.candidates,[]);
  assert.equal(routes.vision.default,null);
});

test('chat task changes only its own generation model and rejects incompatible choices',async t=>{
  const {calls,request,saveModels}=await setup(t,(res,req)=>{
    if(req.url!=='/v1/chat/completions')return false;
    const content=JSON.stringify({walangx:1,calls:[{name:'generate_image',args:{prompt:'草地上的猫咪',sources:[]}}]});
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content}}]}));return true;
  });
  await saveModels(['first','second','hidden','text'].map(id=>({id,model:id,adapter:id==='text'?'chat_completions':'openai-images'})));
  const candidates=['first','second'].map(modelId=>({source:'custom',modelId}));
  await request('/api/desktop/routes/text-to-image',{candidates,default:candidates[0]},'PUT');
  const create=async()=> (await request('/api/chat',{stream:false,assistantContext:{mode:'image'},messages:[{role:'user',content:'生成一张草地上的猫咪图片'}]})).tasks[0];
  const task=await create();const path='/api/me/custom-api/tasks/'+task.id;
  assert.equal(task.modelId,'first');assert.deepEqual((await request('/api/desktop/tasks/'+task.id+'/models')).options.map(m=>m.value),['desktop:first','desktop:second']);
  for(const id of ['text','hidden']) await request(path,{modelId:'desktop:'+id},'PUT',409);
  const edited=await request(path,{modelId:'desktop:second',prompt:'测试新提示词',parameters:task.parameters},'PUT');assert.equal(edited.task.modelId,'second');assert.deepEqual(calls.map(c=>c.url),['/v1/chat/completions']);
  await request(path+'/confirm',{});for(let i=0;i<50&&calls.length<2;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(calls.length,2);assert.equal(calls[1].body.model,'second');assert.match(calls[1].body.prompt,/测试新提示词/);
  assert.equal((await create()).modelId,'first');await request(path,{modelId:'desktop:first'},'PUT',409);
});

test('visual planner receives the attachment and builds separate branches without generating media', async t => {
  let answer;
  const {calls,request,saveModels}=await setup(t,res=>{
    const content=answer.question || JSON.stringify({walangx:1,calls:[{name:'plan_canvas_workflow',args:answer}]});
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content}}]}));return true;
  });
  await saveModels([{id:'planner',model:'qa-vision',adapter:'chat_completions',capabilities:['agent','vision'],tools:false}]);
  const ask=content=>request('/api/chat',{stream:false,modelId:'desktop:planner',messages:[{role:'user',content,images:[image]}],assistantContext:{canvasWorkflow:true}});
  answer={title:'图稿',count:10,items:Array.from({length:10},(_,i)=>({title:`图案${i}`,sources:[1],target:`第${1+Math.floor(i/5)}行第${1+i%5}列`,prompt:'仅提取该目标，排除相邻图案'}))};
  const result=await ask('做一个工作流，并将十个手机的图案提取出来生成');
  assert.equal(calls[0].body.messages.at(-1).content[1].image_url.url,image);
  assert.equal(result.workflow.nodes.length,21);assert.deepEqual(result.tasks,[]);
  answer={question:'请选择要处理的区域'};assert.equal((await ask('做个工作流')).workflow,undefined);
  assert.equal(calls.length,2);
});

test('agent uses the real tool catalog, can just answer, inspect and then plan without trigger words',async t=>{
  const replies=[];
  const {calls,request,saveModels}=await setup(t,res=>{
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:replies.shift()}]}));return true;
  });
  const call=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  await saveModels([{id:'llm',model:'test',adapter:'chat_completions',capabilities:['agent'],tools:true}]);
  const ask=(content,idempotencyKey)=>request('/api/chat',{stream:false,assistantContext:{canvasWorkflow:true},idempotencyKey,
    turnContext:{nodes:[{kind:'info',title:'配色要求',text:'只做灰阶',key:'not-api-key'}]},messages:[{role:'user',content}]});
  replies.push({content:'先讨论，不调用工具。'});
  const answer=await ask('用户说“做一张图，给我工作流”，解释这句话，不要动手。','discuss');
  assert.deepEqual(answer.tasks,[]);assert.equal(answer.workflow,undefined);
  const graph={goal:'细化展览文案',title:'小展览',nodes:['资料','审核'].map((v,i)=>({id:i?'review':'brief',kind:'info',title:v,action:v,goal:v,output:v,dependsOn:i?['brief']:[]}))};
  replies.push({content:'',tool_calls:[call('read_tools',{},'inventory'),call('read_context',{},'context')]},
    {content:'已生成两张图片',tool_calls:[call('plan_canvas_workflow',graph,'write')]});
  const result=await ask('把墙上这段拆成两步，放右边。','exhibit');
  assert.equal(result.workflow.nodes.length,2);assert.equal(result.workflow.nodes[1].dependsOn[0],'brief');
  assert.ok(!result.content.includes('已生成'));assert.equal(calls.length,3);
  const read=calls[2].body.messages.filter(m=>m.role==='tool');
  assert.deepEqual(read.map(m=>m.tool_call_id),['inventory','context']);
  assert.match(read[1].content,/只做灰阶/);assert.ok(!read[1].content.includes('not-api-key'));
  assert.ok(!calls[1].body.tools.some(t=>t.function.name==='generate_image'));
  await assert.rejects(ask('再次执行','exhibit'),/已提交/);assert.equal(calls.length,3);
});

test('non-native assistant can repair invalid sources, declines loops, cannot use credentials or trigger generation',async t=>{
  const replies=[];
  const {calls,request,saveModels}=await setup(t,res=>{
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:replies.shift()}}]}));return true;
  });
  await saveModels([{id:'llm',model:'text',adapter:'chat_completions',capabilities:['agent']},{id:'paint',model:'image',adapter:'openai-images'}]);
  const action=(name,args)=>JSON.stringify({walangx:1,calls:[{name,args}]});
  const ask=()=>request('/api/chat',{stream:false,sessionId:'a',messages:[{role:'user',content:'Use the same layout in another season.'}]});
  replies.push(action('generate_image',{prompt:'出图',sources:[9]}),action('ask_user',{question:'你指的是哪一张图？'}));
  const clarification=await ask();assert.equal(clarification.tasks.length,0);assert.match(clarification.content,/哪一张/);
  assert.match(calls[1].body.messages.at(-1).content,/"ok":false/);assert.match(calls[1].body.messages.at(-1).content,/编号/);
  replies.push(action('generate_image',{prompt:'x',modelId:'override'}),action('confirm',{taskId:'q'}),action('generate_image',{prompt:'x',path:'C:\\outside'}),action('generate_image',{prompt:'x',modelId:'again'}));
  const beforeForbidden=calls.length;
  const blocked=await ask();assert.deepEqual(blocked.tasks,[]);assert.match(blocked.content,/还没有整理出可执行/);
  assert.doesNotMatch(blocked.content,/DESKTOP_AGENT|modelId|taskId/);
  assert.equal(calls.length,beforeForbidden+4);
  replies.push(...Array(10).fill(action('read_tools',{})));
  const beforeLoop=calls.length,exhausted=await ask();assert.match(exhausted.content,/还没有整理出可执行/);assert.equal(calls.length,beforeLoop+10);
  assert.equal(calls.filter(c=>c.url.startsWith('/v1/images/')).length,0);
  assert.ok(calls.every(c=>c.url==='/v1/chat/completions' && !JSON.stringify(c.body).includes(secret)));
});

test('read_images is opt-in, rebinds by scope, and can combine prior outputs without resubmitting them',async t=>{
  const answers=[];
  const {request,calls,saveModels}=await setup(t,(res,req)=>{
    if(req.url!=='/v1/chat/completions')return false;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:answers.shift()}}]}));return true;
  });
  await saveModels([{id:'llm',model:'llm',adapter:'chat_completions',capabilities:['agent','vision']},{id:'brush',model:'brush',adapter:'openai-images'}]);
  const ask=(sessionId,ctx)=>request('/api/chat',{stream:false,sessionId,turnContext:ctx,assistantContext:{canvasWorkflow:true},messages:[{role:'user',content:'retain the outline'}]});
  const reply=(name,args)=>JSON.stringify({walangx:1,calls:[{name,args}]});
  const {task}=await request('/api/desktop/tasks',{kind:'image',chatSession:'alpha',prompt:'original illustration'});
  const path='/api/desktop/tasks/'+task.id;
  await request(path+'/confirm',{});
  for(let i=0;i<100 && (await request(path)).task.status!=='completed';i++)await new Promise(r=>setTimeout(r,15));
  const scope={tasks:[task.id],earlier:[{role:'user',text:'earlier scope'}]};
  answers.push('no previous result','no history');
  await ask('beta',{tasks:scope.tasks});await ask('alpha',{...scope,history:false});
  for(const c of calls.slice(-2))assert.doesNotMatch(JSON.stringify(c.body),/历史任务 1 的成图|earlier scope|original illustration/);
  answers.push(reply('read_context',{}),reply('read_images',{sources:[1]}),reply('generate_image',{sources:[1],prompt:'色温调整',count:1}));
  const result=await ask('alpha',scope);
  assert.equal(result.tasks[0].feature,'image-to-image');assert.equal(result.tasks[0].status,'confirmation_required');
  const turns=calls.slice(-3).map(c=>c.body.messages);
  assert.doesNotMatch(JSON.stringify(turns[0]),/data:image/);
  assert.match(turns[0][0].content,/当前会话的可核验工作状态/);
  assert.match(JSON.stringify(turns[1]),/original illustration/);assert.match(JSON.stringify(turns[1]),/earlier scope/);
  assert.equal(turns[2].at(-1).content[1].image_url.url,image);
  assert.equal(calls.filter(c=>c.url.startsWith('/v1/images/')).length,1);
});

test('Responses requests a public summary only on main turns and does not repeat a successful empty-summary reply',async t=>{
  let withSummary=true;
  const {request,saveModels,calls}=await setup(t,res=>{
    const {instructions}=calls.at(-1).body;
    const review=instructions.startsWith('[EXECUTION_FACT_AUDIT]');
    const output=[];
    if (review || withSummary) output.push({type:'reasoning',summary:[{type:'summary_text',text:review?'复核标记':'模型公开说明'}]});
    output.push({type:'message',content:[{type:'output_text',text:review?'{"verdict":"accept"}':'正常答复'}]});
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({output}));return true;
  },{...platform,captureAttachmentAccount:async()=>({account:'fixture',assertCurrent(){}})});
  await saveModels([{id:'response-main',model:'example',adapter:'responses',capabilities:['agent']}]);
  const {project}=await request('/api/canvas/projects',{name:'公开摘要'});
  const scope={project:project.id,owner:'desktop',thread:'demo',session:'demo',account:'fixture'};
  const message={id:'query',role:'user',ownerUserId:'desktop',c:'你好',studioCreationThreadId:'demo',agentImageScope:scope,agentImageTask:{id:'query',keys:[]}};
  await request(`/api/desktop/projects/${project.id}/chat`,{messages:[message],sessionId:'canvas'},'PUT');
  const body={stream:false,sessionId:'demo',messages:[{role:'user',content:'你好'}],turnContext:{projectId:project.id,taskAttachments:{projectId:project.id,messageId:'query',thread:'demo'}}};
  const first=await request('/api/chat',body);
  assert.equal(first.thinking,'模型公开说明');assert.equal(first.content,'正常答复');
  withSummary=false;
  const second=await request('/api/chat',body);
  assert.equal(second.thinking,undefined);assert.equal(second.content,'正常答复');
  assert.deepEqual(calls.map(row=>row.body.reasoning),[{summary:'auto'},undefined,{summary:'auto'},undefined]);
});

test('unsupported summary parameter falls back once on the same route, without changing other models',async t=>{
  const {request,saveModels,calls}=await setup(t,res=>{
    const {body,url}=calls.at(-1);
    const gemini=url.includes('streamGenerateContent');
    if(body.model==='first' && body.reasoning || gemini && body.generationConfig?.thinkingConfig){
      res.writeHead(gemini?422:400,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:gemini?'Unknown name "includeThoughts"':'Unsupported parameter: reasoning.summary'}}));return true;
    }
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify(gemini?{candidates:[{content:{parts:[{text:'正常答复'}]},finishReason:'STOP'}]}:{output:[{type:'message',content:[{type:'output_text',text:'正常答复'}]}]}));return true;
  });
  await saveModels(['first','second','gem'].map(id=>({id,model:id,adapter:id==='gem'?'generate_content':'responses',capabilities:['agent']})));
  const candidates=['first','second','gem'].map(modelId=>({source:'custom',modelId}));
  await request('/api/desktop/routes/agent',{candidates,default:candidates[0]},'PUT');
  for (const id of ['first','first','second','gem','gem']) {
    const reply=await request('/api/chat',{modelId:`desktop:${id}`,stream:false,messages:[{role:'user',content:'你好'}]});
    assert.equal(reply.content,'正常答复');assert.equal(reply.thinking,undefined);
  }
  assert.deepEqual(calls.slice(0,4).map(row=>[row.url,row.body.model,row.body.reasoning?.summary]),[
    ['/v1/responses','first','auto'],['/v1/responses','first',undefined],['/v1/responses','first',undefined],['/v1/responses','second','auto'],
  ]);
  assert.deepEqual(calls.slice(4).map(row=>row.body.generationConfig.thinkingConfig?.includeThoughts),[true,undefined,undefined]);
});

test('desktop streams public summaries across tool rounds, never audit messages or duplicate snapshots',async t=>{
  let round=0;
  const {service,request,saveModels,calls}=await setup(t,res=>{
    const review=calls.at(-1).body.messages[0].content.startsWith('[EXECUTION_FACT_AUDIT]');
    if (!review) round++;
    const summary=review?'审核专用标记':round===1?'查看可用工具':'整理回答';
    const message={reasoning_summary:summary,content:review?'{"verdict":"accept"}':round===1?'':'最终答复'};
    if (round===1&&!review) message.tool_calls=[{id:'fixture-read',type:'function',function:{name:'read_tools',arguments:'{}'}}];
    res.writeHead(200,{'content-type':'text/event-stream'});
    for (const choice of [{delta:{reasoning_summary:summary}},{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]) {
      res.write('data: '+JSON.stringify({choices:[choice]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');return true;
  },{...platform,captureAttachmentAccount:async()=>({account:'test',assertCurrent(){}})});
  await saveModels([{id:'text',model:'text',adapter:'chat_completions',capabilities:['agent'],tools:true}]);
  const {project}=await request('/api/canvas/projects',{name:'摘要测试'});
  const scope={project:project.id,owner:'desktop',thread:'demo',session:'demo',account:'test'};
  const message={id:'query',role:'user',ownerUserId:'desktop',c:'查看工具',studioCreationThreadId:'demo',agentImageScope:scope,agentImageTask:{id:'query',keys:[]}};
  await request(`/api/desktop/projects/${project.id}/chat`,{messages:[message],sessionId:'canvas'},'PUT');
  const body={sessionId:'demo',messages:[{role:'user',content:'查看工具'}],turnContext:{projectId:project.id,taskAttachments:{projectId:project.id,messageId:'query',thread:'demo'}}};
  const reply=await fetch(service.origin+'/api/chat',{method:'POST',headers:{'x-walangx-desktop-session':token,'content-type':'application/json'},body:JSON.stringify(body)});
  const raw=await reply.text();
  const events=raw.split('\n').filter(line=>line.startsWith('data: {')).map(line=>JSON.parse(line.slice(6)));
  assert.equal(events.map(e=>e._thinking?.text).join(''),'查看可用工具\n\n整理回答',raw);
  assert.equal(events.map(e=>e.content).join(''),'最终答复');
  assert.equal(events.filter(e=>e._toolTrace).length,1);
  assert.doesNotMatch(raw,/审核专用标记/);
  assert.equal(calls.length,3);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages.slice(1)),/查看可用工具/);
  round=0;
  const json=await request('/api/chat',{...body,stream:false});
  assert.equal(json.thinking,'查看可用工具\n\n整理回答');
  assert.equal(json.content,'最终答复');
});

test('home chat: natural reply after five library originals reaches the model and prepares seven targets without executing',async t=>{
  const question='看到了！这 5 张原图目前能确认 7 个款色。第 8 款是哪件？如果在这几张图里，告诉我第几张、哪个位置；如果没拍到，补一张原图就行。';
  const sources=[1,1,2,3,3,4,5];
  const plan={goal:'逐款输出纯白底图',tasks:sources.map((source,i)=>({id:`look_${i+1}`,tool:'generate_image',title:`第 ${i+1} 款`,description:`提取并处理第 ${i+1} 个交付目标`,prompt:`保留第 ${i+1} 个对象的外观，生成纯白底图`,references:[source],count:1,region:`位置${i+1}`}))};
  const answers=[JSON.stringify({walangx:1,calls:[{name:'ask_user',args:{question}}]}),JSON.stringify({walangx:1,calls:[{name:'plan_media_tasks',args:plan}]})];
  const {service,start,dir,request,saveModels,calls}=await setup(t,res=>{
    if(/^\[(PLAN_COMPLETENESS_AUDIT|EXECUTION_FACT_AUDIT)\]/.test(calls.at(-1)?.body?.messages?.[0]?.content||'')){calls.pop();res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{"verdict":"accept","reason":"grounded"}'}}]}));return true;}
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:answers.shift()}}]}));return true;
  },{...platform,captureAttachmentAccount:async()=>({account:'home-account',assertCurrent(){}})});
  await saveModels([{id:'text',model:'text',adapter:'chat_completions',capabilities:['agent']},
    {id:'vision',model:'vision',adapter:'chat_completions',capabilities:['vision','agent']},{id:'paint',model:'paint',adapter:'openai-images'}]);
  const {project}=await request('/api/canvas/projects',{name:'多轮参考图'});
  const images=await Promise.all([1,2,3,4,5].map(async i=>({mime:'image/png',base64:(await sharp({create:{width:8,height:8,channels:3,background:{r:i*25,g:40,b:90}}}).png().toBuffer()).toString('base64')})));
  const {items}=await request('/api/canvas/images',{images});
  const scope={owner:'desktop',account:'home-account',project:project.id,thread:'home-thread',session:'home-thread'};
  const common={ownerUserId:scope.owner,studioCreationThreadId:scope.thread,agentImageScope:scope};
  const path=`/api/desktop/projects/${project.id}/chat`;
  const save=(api,messages)=>api(path,{sessionId:'canvas-session',messages},'PUT');
  const send=async(api,history,row)=>{
    const messages=[...history,row];
    const task=selectAgentImageTask({messages,scope,current:row});
    row.agentImageTask={id:task.id,keys:task.entries.map(entry=>entry.key)};
    await save(api,messages);
    return api('/api/chat',{stream:false,sessionId:scope.session,messages:messages.map(({role,c})=>({role,content:c})),
      turnContext:{history:true,projectId:project.id,taskAttachments:{projectId:project.id,thread:scope.thread,messageId:row.id}}});
  };
  const first={...common,id:'upload',role:'user',c:'这啊',files:items.map((item,i)=>({kind:'image',assetId:item.id,name:`original-${i+1}.png`,
    url:`https://outside.invalid/${i}.png`,previewUrl:`file:///C:/outside/${i}.png`}))};
  const answer=await send(request,[],first);
  assert.equal(answer.content,question);
  assert.equal(answer.imageClarification,true);
  await save(request,[first,{...common,id:'clarify',role:'assistant',status:'completed',parentMessageId:first.id,c:answer.content,agentImageClarification:answer.imageClarification}]);
  await service.close();
  const reopened=await start(dir);
  const {messages}=await reopened.request(path);
  const follow={...common,id:'follow-up',role:'user',c:'不用，7款就7款吧',files:[],agentImageChoice:{mode:'',taskId:first.id,omit:[]}};
  const task=selectAgentImageTask({messages:[...messages,follow],scope,current:follow});
  assert.equal(task.continued,true);
  assert.deepEqual(task.entries.map(entry=>entry.assetId),items.map(item=>item.id));
  const result=await send(reopened.request,messages,follow);
  assert.deepEqual(calls.map(c=>[c.url,c.body.model]),Array(2).fill(['/v1/chat/completions','vision']));
  const wire=calls[1].body.messages;
  assert.equal(wire.at(-2).content,question);
  assert.equal(wire.at(-1).content[0].text,'不用，7款就7款吧');
  assert.match(calls[1].body.messages[0].content,/不用，7款就7款吧/);
  assert.match(calls[1].body.messages[0].content,/plan_media_tasks/);
  assert.deepEqual(wire.at(-1).content.slice(1).map(p=>p.image_url.url),images.map(i=>`data:image/png;base64,${i.base64}`));
  assert.equal(result.batch?.status,'confirmation_required',result.content);
  assert.equal(result.batch.goal,plan.goal);
  assert.deepEqual(result.batch.items.map(row=>row.bindings[0].assetId),sources.map(source=>items[source-1].id));
  assert.ok(result.batch.items.every(row=>row.count===1 && row.prompt.startsWith('保留第') && row.prompt.includes('纯白底图')));
  assert.ok(result.batch.items.every(row=>!row.prompt.includes('对话背景') && !row.prompt.includes('本轮要求')));
  assert.equal(calls.filter(c=>c.url.startsWith('/v1/images/')).length,0);
});

test('an upstream 404 leaves library originals in context for the next natural follow-up',async t=>{
  const observed=[];
  const {service,request,saveModels,calls}=await setup(t,(res,req)=>{
    if(calls.at(-1).body.messages?.[0]?.content?.startsWith('[EXECUTION_FACT_AUDIT]')) {
      calls.pop();
      res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{"verdict":"accept","reason":"grounded"}'}}]}));return true;
    }
    if(calls.at(-1).body.model==='missing-vision') {
      res.writeHead(404,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'The model does not exist or you do not have access to it.',type:'invalid_request_error',code:'model_not_found'}}));
      return true;
    }
    observed.push(calls.at(-1));
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'我正在结合刚才的原图理解你的意思。'}}]}));return true;
  },{...platform,captureAttachmentAccount:async()=>({account:'home-account',assertCurrent(){}})});
  const models=[{id:'missing-vision',model:'missing-vision',adapter:'chat_completions',capabilities:['vision']}, {id:'working-vision',model:'working-vision',adapter:'chat_completions',capabilities:['vision','agent']}];
  await saveModels(models);
  const {project}=await request('/api/canvas/projects',{name:'失败后继续'});
  const images=await Promise.all([1,2,3].map(async i=>({mime:'image/png',base64:(await sharp({create:{width:8,height:8,channels:3,background:{r:i*65,g:20,b:80}}}).png().toBuffer()).toString('base64')})));
  const {items}=await request('/api/canvas/images',{images});
  const scope={owner:'desktop',account:'home-account',project:project.id,thread:'failure-thread',session:'failure-thread'};
  const common={ownerUserId:scope.owner,studioCreationThreadId:scope.thread,agentImageScope:scope};
  const path=`/api/desktop/projects/${project.id}/chat`;
  const first={...common,id:'first',role:'user',c:'给我八款衣服的白底图',files:items.map(item=>({kind:'image',assetId:item.id})),agentImageTask:{id:'first',keys:items.map(item=>`first:${item.id}`)}};
  await request(path,{sessionId:'canvas',messages:[first]},'PUT');
  const failed=await fetch(service.origin+'/api/chat',{method:'POST',headers:{'x-walangx-desktop-session':token,'content-type':'application/json'},body:JSON.stringify({
    stream:false,modelId:'desktop:missing-vision',sessionId:scope.session,messages:[{role:'user',content:first.c}],
    turnContext:{projectId:project.id,history:true,taskAttachments:{projectId:project.id,thread:scope.thread,messageId:first.id}},
  })});
  const failure=await failed.json();
  assert.equal(failed.ok,false);
  assert.equal(failure.code,'CUSTOM_API_UPSTREAM_404');
  assert.equal(calls.length,1); assert.equal(calls[0].body.model,'missing-vision');
  const errorRow={...common,id:'error-reply',role:'assistant',parentMessageId:first.id,status:'error',c:'',error:failure.error,errorCode:failure.code};
  await request(path,{sessionId:'canvas',messages:[first,errorRow]},'PUT');
  const {messages}=await request(path);
  const follow={...common,id:'why',role:'user',c:'？',files:[],agentImageChoice:{mode:'',taskId:'',omit:[]}};
  const task=selectAgentImageTask({messages:[...messages,follow],scope,current:follow});
  assert.equal(task.continued,true);
  assert.deepEqual(task.entries.map(entry=>entry.assetId),items.map(item=>item.id));
  follow.agentImageTask={id:task.id,keys:task.entries.map(entry=>entry.key)};
  await request(path,{sessionId:'canvas',messages:[...messages,follow]},'PUT');
  const next=await request('/api/chat',{stream:false,modelId:'desktop:working-vision',sessionId:scope.session,messages:[{role:'user',content:'？'},{role:'assistant',content:''},{role:'user',content:'？'}],
    turnContext:{projectId:project.id,history:true,taskAttachments:{projectId:project.id,thread:scope.thread,messageId:follow.id}}});
  assert.match(next.content,/结合刚才的原图/);
  assert.equal(calls.length,2); assert.equal(calls[1].body.model,'working-vision');
  const sent=observed.at(-1).body.messages.at(-1);
  assert.equal(sent.content[0].text,'？');
  assert.deepEqual(sent.content.slice(1).map(p=>p.image_url.url),images.map(i=>`data:image/png;base64,${i.base64}`));
});

test('picker keeps six image templates in reference order; every starter parses without executing', () => {
  assert.deepEqual(builtInCallTemplates.filter(row => row.kind === 'image').map(row => row.id), defaultIds);
  for (const template of builtInCallTemplates) {
    assert.equal(template.kind, desktopAdapters[template.baseAdapter].kind);
    assert.equal(validateCallSource(template.code), template.code);
  }
  const source = 'throw new Error("not executed on import"); async function main() { return "ready"; }';
  assert.equal(validateCallSource(source), source);
  assert.throws(() => validateCallSource('function main('), { code: 'DESKTOP_CALL_SCRIPT_INVALID' });
});

test('isolated script waits on the request bridge and bounds calls, CPU time, and abort', async () => {
  const result = await runCallScript(`async function main({ utils, prompt }) {
    const reply = await utils.request({ method: 'POST', path: '/v1/example', body: { prompt } });
    return { reply, globals: [typeof process, typeof fetch, typeof require, typeof document] };
  }`, { prompt: '你好' }, { request: async input => ({ phrase: input.body.prompt }) });
  assert.deepEqual(result, { reply: { phrase: '你好' }, globals: ['undefined', 'undefined', 'undefined', 'undefined'] });
  let count = 0;
  await assert.rejects(runCallScript(`async function main({ utils }) { for (let n = 0; n < 7; n++) await utils.request({ path: '/demo' }); }`, {}, { request: () => ++count }), { code: 'DESKTOP_CALL_SCRIPT_FAILED' });
  assert.equal(count, 6);
  await assert.rejects(runCallScript('async function main() { while (true) {} }', {}), { code: 'DESKTOP_CALL_SCRIPT_FAILED' });
  const controller = new AbortController();
  const waiting = runCallScript('async function main({ utils }) { return await utils.request({ path: "/demo" }); }', {}, { signal: controller.signal, request: () => new Promise(() => {}) });
  setTimeout(() => controller.abort(), 40);
  await assert.rejects(waiting, { code: 'DESKTOP_CALL_SCRIPT_FAILED' });
  await assert.rejects(runCallScript('async function main() { await new Promise(() => {}); }', {}), { code: 'DESKTOP_CALL_SCRIPT_FAILED' });
});

test('script media must come from its channel or the exact URL supplied by the provider', () => {
  const selection = { connection: { baseUrl: 'https://provider.invalid/v1' } };
  const cdnUrl = 'https://cdn.invalid/asset.jpg?token=fixture';
  const received = new Set([cdnUrl]);
  assert.deepEqual(scriptMediaResult([cdnUrl], 'image', null, selection, received), { status: 'completed', urls: [cdnUrl], authorize: false });
  assert.deepEqual(scriptMediaResult([image], 'image', null, selection, received).urls, [image]);
  assert.throws(() => scriptMediaResult([`${cdnUrl}2`], 'image', null, selection, received), { code: 'DESKTOP_CALL_SCRIPT_RESULT' });
});

test('all new image template capabilities are enabled and the extra adapters use their proper endpoints', async t => {
  const { calls, saveModels, generate } = await setup(t);
  const models = defaultIds.map((adapter, i) => ({ id: `image-${i}`, model: `image-${i}`, adapter }));
  const { connection } = await saveModels(models);
  for (const row of connection.models) assert.deepEqual(row.capabilities, desktopAdapters[row.adapter].capabilities);
  for (let i = 0; i < models.length; i++) {
    const result = await generate(`builtin-${i}`, models[i].id, i >= 2 ? { referenceImages: i === 5 ? [image, image] : [image] } : {});
    assert.equal(result.data.length, 1);
  }
  assert.deepEqual(calls.map(row => row.url), ['/v1/images/generations', '/v1/chat/completions', '/v1/responses', '/v1beta/models/image-3:generateContent', '/v1/images/generations', '/v1/images/edits']);
  assert.equal(calls[2].body.tools[0].type, 'image_generation');
  assert.equal(calls[2].body.input[0].content[1].image_url, image);
  assert.equal(calls[3].googleKey, secret);
  assert.equal(calls[3].authorization, undefined);
  assert.deepEqual(calls[4].body.extra_body.image, [image]);
  assert.deepEqual(calls[5].body.images, [{ type: 'image_url', url: image }, { type: 'image_url', url: image }]);
});

test('reference settings survive restart, URL-capable models fetch links, multipart keeps file bytes', async t => {
  const { calls, saveModels, generate, request, service, start, dir, baseUrl } = await setup(t);
  const settings = '/api/desktop/settings/reference-images';
  const original = await request('/api/desktop/settings');
  const config = original.referenceImages;
  assert.equal(config.compress,true); assert.equal(config.hostEnabled,false);
  const set = (input,status) => request(settings,input,'PUT',status);
  await set({...config,compress:1},400);
  await set({...config,hostEnabled:true,port:Number(new URL(baseUrl).port)},409);
  assert.deepEqual((await request('/api/desktop/settings')).referenceImages,config);
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
  const prefs = {...config,compress:false,targetMB:4,hostEnabled:true,port};
  const state = await set(prefs);
  assert.ok(state.referenceHost.running);assert.deepEqual(state.referenceImages,prefs);
  const local = `http://127.0.0.1:${port}`;
  assert.equal((await request('/api/desktop/reference-host/check',{})).base,local);
  const [item]=(await request('/api/canvas/images',{images:[{base64,mime:'image/png'}]})).items;
  const temp=await request('/api/desktop/reference-host/link',{assetId:item.id});
  assert.equal(new URL(temp.url).origin,local);
  await request('/api/desktop/reference-host/link',{assetId:'unknown-image'},'POST',404);
  const models=['openai-images','gemini-image','openai-chat','openai-responses-image','grok-image'].map((adapter,i)=>({id:`source-${i}`,model:`source-${i}`,adapter}));
  await saveModels(models);
  for (const m of models) await generate(`link-${m.id}`,m.id,{imageIds:[item.id]});
  assert.deepEqual(Buffer.from(await calls[0].body['image[]'].arrayBuffer()),png);
  const part=calls[1].body.contents[0].parts[1];
  assert.equal(part.inlineData,undefined);assert.equal(part.fileData.mimeType,'image/png');
  for(const url of [temp.url,part.fileData.fileUri,calls[2].body.messages[0].content[1].image_url.url,calls[3].body.input[0].content[1].image_url,calls[4].body.image.url]) {
    assert.equal(new URL(url).origin,local);assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),png);
  }
  await service.close();const reopened=await start(dir);
  const restored=await reopened.request('/api/desktop/settings');assert.deepEqual(restored.referenceImages,prefs);
  assert.deepEqual(restored.canvasResults,original.canvasResults);
  assert.equal((await fetch(temp.url)).status,404);
  await reopened.request(settings,config,'PUT');
  await generate('after-off','source-1',{imageIds:[item.id]},'completed',reopened.request);
  assert.equal(calls.at(-1).body.contents[0].parts[1].inlineData.data,base64);
});

test('large reference compression is opt-out, preserves requested 4K and never retries an upstream 413', async t => {
  let tooLarge=false;
  const {calls,saveModels,generate,request}=await setup(t,res=>{
    if(!tooLarge)return false;
    res.writeHead(413);res.end('bad_response_status_code');return true;
  });
  await saveModels([{id:'large-ref',model:'Nano-Banana-Pro',adapter:'gemini-image'}]);
  const src=await sharp({create:{width:1100,height:700,channels:4,background:'#56aed780'}}).png({compressionLevel:0}).toBuffer();
  const [a]=(await request('/api/canvas/images',{images:[{base64:src.toString('base64'),mime:'image/png'}]})).items;
  const options={resolution:'4K',imageIds:[a.id]};
  const prefs=(await request('/api/desktop/settings')).referenceImages;
  const set=compress=>request('/api/desktop/settings/reference-images',{...prefs,compress,targetMB:2},'PUT');
  await set(true);await generate('compressed','large-ref',options);
  assert.equal(calls[0].body.generationConfig.imageConfig.imageSize,'4K');
  assert.equal(calls[0].body.contents[0].parts[1].inlineData.mimeType,'image/webp');
  assert.ok(Buffer.byteLength(JSON.stringify(calls[0].body))<2_000_000);
  await set(false);tooLarge=true;
  const failed=await generate('large-off','large-ref',options,'failed');
  assert.match(failed.error,/HTTP 413.*自动压缩参考图/);assert.doesNotMatch(failed.error,/模型和接口模板/);
  assert.equal(calls[1].body.contents[0].parts[1].inlineData.data,src.toString('base64'));
  assert.equal(calls.length,2);
});

test('transparent backgrounds follow the image model and adapter, and switch off without leaking to other requests', async t => {
  const { calls, saveModels, generate, request } = await setup(t);
  const definitions = [
    ['banana', 'nano-banana-3', 'gemini-image'], ['banana-alt', 'gemini-nano-banana-3-c', 'gemini-image'],
    ['previous', 'nano-banana-2', 'gemini-image'], ['near', 'nano-banana-30', 'gemini-image'],
    ['gpt', 'gpt-image-2.5-c', 'openai-images'], ['short', 'gpt2.5-c', 'openai-images'],
    ['images', 'banana3-cn', 'openai-images'], ['chat', 'nano-banana-3', 'openai-chat'],
    ['responses', 'gpt-image-2.5-c', 'openai-responses-image'], ['agnes', 'nano-banana-3', 'agnes-image'],
  ];
  await saveModels(definitions.map(([id, model, adapter]) => ({ id, model, adapter, label: `Display ${id}` })));
  const catalog = (await request('/api/models')).models;
  for (const [id] of definitions) {
    const entry = catalog.find(item => item.id === `desktop:${id}`);
    assert.equal(entry.capabilities.controls.background.values.includes('transparent'), !['previous', 'near'].includes(id), id);
  }
  for (const [id, model, adapter] of definitions) {
    await generate(`alpha-${id}`, id, { background: 'transparent', ...(adapter === 'gemini-image' ? { resolution: '4K', referenceImages: [image] } : {}) });
    const { body, url } = calls.at(-1);
    if (adapter === 'gemini-image') {
      assert.equal(url, `/v1beta/models/${model}:generateContent`);
      assert.equal(body.generationConfig.imageConfig.background, id.startsWith('banana') ? 'TRANSPARENT' : undefined);
      assert.equal(body.generationConfig.imageConfig.imageSize, '4K');
      assert.equal(body.contents[0].parts[1].inlineData.data, base64);
      assert.equal(body.background, undefined);
    } else {
      assert.equal(body.model, model);
      if (id === 'chat') assert.match(body.messages[0].content[0].text, /透明背景 PNG/);
      else {
        const fields = id === 'responses' ? body.tools[0] : body;
        assert.equal(fields.background, 'transparent');
        assert.equal(fields.output_format, 'png');
      }
    }
    if (['previous', 'near'].includes(id)) continue;
    await generate(`normal-${id}`, id, { background: 'auto' });
    assert.doesNotMatch(JSON.stringify(calls.at(-1).body), /transparent|透明背景|output_format/i);
  }
});

test('Gemini 4K waits for the full image and distinguishes timeouts from interrupted transfers without retrying', async t => {
  let scenario = 'normal';
  let deadline;
  const { calls, saveModels, generate, request } = await setup(t, res => {
    if (scenario === 'normal') return false;
    if (scenario !== 'waiting') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"candidates":[');
    }
    const current = deadline;
    const action = scenario;
    setTimeout(() => {
      if (action === 'reset') res.destroy();
      else current.abort(new DOMException('time limit', 'TimeoutError'));
    }, 40);
    return true;
  });
  await saveModels([{ id: 'slow', model: 'nano-banana-3', adapter: 'gemini-image' }]);
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (![180_000, 360_000, 485_000].includes(ms)) return nativeTimeout(ms);
    limits.push(ms);
    deadline = new AbortController();
    return deadline.signal;
  });
  await generate('normal-gemini', 'slow', { resolution: '1K' });
  assert.deepEqual(limits, [360_000]);
  const { canvasResults } = await request('/api/desktop/settings');
  await request('/api/desktop/settings/canvas-results', { ...canvasResults, timeoutSeconds: 485 }, 'PUT');
  const params = { resolution: '4K', ratio: 'auto', referenceImages: [image], background: 'transparent', acceptSvg: true };
  for (scenario of ['waiting', 'streaming', 'reset']) {
    const id = `gemini-${scenario}`;
    const result = await generate(id, 'slow', params, 'failed');
    assert.equal(limits.at(-1), 485_000);
    const expected = { waiting: /等待渠道响应超时.*485 秒/, streaming: /接收图片超时.*485 秒/, reset: /传输中断/ };
    assert.match(result.error, expected[scenario]);
    assert.doesNotMatch(result.error, /检查模型和参数/);
    const { task } = await request(`/api/desktop/tasks/${id}`);
    assert.equal(task.error.code, scenario === 'reset' ? 'DESKTOP_IMAGE_INTERRUPTED' : 'DESKTOP_IMAGE_TIMEOUT');
  }
  scenario = 'normal';
  const result = await generate('gemini-after-timeout', 'slow', params);
  assert.equal(result.data[0].mime, 'image/png');
  assert.equal(calls.length, 5);
  assert.deepEqual(limits, [360_000, 485_000, 485_000, 485_000, 485_000]);
  assert.deepEqual(calls.at(-1).body.generationConfig.imageConfig, { imageSize: '4K', task: 'SVG_LAYERING' });
  assert.match(result.data[0].resultNotice, /未返回分层 SVG/);
});

test('canvas result preferences persist and apply to real SVG and GIF bytes, not the file name', async t => {
  let reply;
  const { service, dir, start, request, generate, saveModels, calls } = await setup(t, res => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(reply));
    return true;
  });
  const settings = '/api/desktop/settings';
  const set = (body, status = 200) => request(`${settings}/canvas-results`, body, 'PUT', status);
  const defaults = (await request(settings)).canvasResults;
  assert.equal(defaults.timeoutSeconds, 360);
  assert.equal(defaults.transport, 'auto');
  assert.equal(defaults.autoExpandSvgLayers, false);
  await set({ ...defaults, transport: 'text' }, 400);
  for (const bad of [null, 0, 'true']) await set({ ...defaults, autoExpandSvgLayers: bad }, 400);
  assert.ok(defaults.formats.includes('gif') && defaults.formats.includes('svg'));
  for (const bad of [0, 3601, -1, 1.1, null, '120']) await set({ ...defaults, timeoutSeconds: bad }, 400);
  for (const formats of [[], ['none'], ['png','text']]) await set({ ...defaults, formats }, 400);
  assert.deepEqual((await request(settings)).canvasResults, defaults);
  await saveModels([{ id: 'vector', model: 'nano-banana-3', adapter: 'gemini-image' }]);
  const config = { formats: ['svg'], timeoutSeconds: 485, autoExpandSvgLayers: true };
  await set(config);
  assert.equal((await set({ formats: ['svg'], timeoutSeconds: 485 })).canvasResults.autoExpandSvgLayers, true);
  const jpeg = (await sharp(png).jpeg().toBuffer()).toString('base64');
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="32"><defs><filter id="print"><feImage href="data:image/jpeg;base64,${jpeg}" result="texture"/><feBlend in="SourceGraphic" in2="texture" mode="multiply"/></filter></defs><g transform="translate(1 0)"><g id="底层"><image width="40" height="32" href="${image}"/></g><g id="图案" filter="url(#print)"><path fill="red" d="M0 0h20v10H0Z"/></g></g></svg>`;
  const gemini = parts => ({ candidates: [{ content: { parts } }] });
  const raster = { inlineData: { data: base64, mimeType: 'image/png' } };
  reply = gemini([{ thought: true, ...raster }, raster, { inline_data: { mime_type: 'image/svg+xml', data: Buffer.from(source).toString('base64') } }]);
  const result = await generate('mixed', 'vector', { background: 'transparent' });
  assert.match(calls.at(-1).body.contents[0].parts[0].text, /SVG/);
  assert.match(calls.at(-1).body.contents[0].parts[0].text, /镂空/);
  assert.deepEqual(calls.at(-1).body.generationConfig, {
    responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1', imageSize: '1K', task: 'SVG_LAYERING' },
    thinkingConfig: { thinkingLevel: 'HIGH' },
  });
  assert.equal(result.data.length, 1);
  const vector = result.data[0];
  assert.equal(vector.mime, 'image/svg+xml');
  assert.equal(vector.previewMime, 'image/png');
  assert.equal(vector.previewUrl, vector.url + '/preview');
  assert.deepEqual(vector.svgInfo, { layered: true, layerCount: 2, embeddedImages: 2 });
  const headers = { 'x-walangx-desktop-session': token };
  const preview = await fetch(service.origin + vector.previewUrl, { headers });
  assert.equal(preview.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  assert.equal((await request(vector.url + '/preview-format')).mime, 'image/png');
  assert.deepEqual((await request(vector.url + '/svg-layers')).layers, ['底层', '图案']);
  const layer = await fetch(service.origin + vector.url + '/svg-layers/1', { headers });
  assert.equal(layer.headers.get('Content-Type')?.split(';', 1)[0], 'image/svg+xml');
  const layerText = await layer.text();
  assert.match(layerText, /translate\(1 0\).*id="图案"/);
  assert.doesNotMatch(layerText, /<image/);
  const path = await service.storage.prepareImageFile(vector.id, join(dir, 'pictures'));
  assert.match(path, /\.svg$/);
  assert.equal(await readFile(path, 'utf8'), source);
  const { image: info } = await request(vector.url + '/info');
  assert.equal(info.width, 40);
  assert.equal(info.mime, 'image/svg+xml');
  reply = gemini([raster]);
  const excluded = await generate('excluded', 'vector', {}, 'failed');
  assert.match(excluded.error, /PNG.*资产库/);
  assert.equal((await request('/api/canvas/images/mine')).items.some(item => item.id === 'excluded-output-1'), true);
  reply = gemini([{ text: source.replace('<g ', '<g onload="test" ') }]);
  assert.match((await generate('bad-svg', 'vector', {}, 'failed')).error, /静态矢量图/);
  reply = gemini([{ text: source.replace(image, 'https://fixture.invalid/plate.png') }]);
  assert.match((await generate('external-svg', 'vector', {}, 'failed')).error, /外链/);
  const frames = Buffer.from([255,0,0,0,0,255]);
  const gif = await sharp(frames, { raw: { width: 1, height: 2, channels: 3, pageHeight: 1 } }).gif({ delay: [150,150], loop: 0 }).toBuffer();
  reply = { data: [{ b64_json: gif.toString('base64') }] };
  const next = { formats: ['gif'], timeoutSeconds: 125, transport: 'base64', autoExpandSvgLayers: true };
  await set(next);
  const movie = (await generate('animated', 'vector', { acceptSvg: true })).data[0];
  assert.doesNotMatch(calls.at(-1).body.contents[0].parts[0].text, /SVG/);
  assert.equal(movie.mime, 'image/gif');
  const gifPath = await service.storage.prepareImageFile(movie.id, join(dir, 'pictures'));
  assert.match(gifPath, /\.gif$/);
  assert.deepEqual(await readFile(gifPath), gif);
  assert.equal((await sharp(gifPath).metadata()).pages, 2);
  await service.close();
  const reopened = await start(dir);
  assert.deepEqual((await reopened.request(settings)).canvasResults, next);
  assert.deepEqual((await reopened.request(`${settings}/canvas-results`, defaults, 'PUT')).canvasResults, defaults);
  assert.equal(calls.length, 5);
});

test('canvas transport chooses one representation per result and falls back without regenerating', async t => {
  const linked = await sharp(png).webp().toBuffer();
  let variant = 'both';
  const { calls, saveModels, generate, request, baseUrl } = await setup(t, (res, req) => {
    if (req.url === '/generated.webp') {
      res.writeHead(200, { 'Content-Type': 'image/webp' });
      res.end(linked);
      return true;
    }
    const url = baseUrl + '/generated.webp';
    const fields = variant === 'url' ? { url } : variant === 'base64' ? { base64 } : { url, b64_json: base64 };
    const reply = req.url.includes('generateContent')
      ? { candidates: [{ content: { parts: [{ inlineData: { data: base64, mimeType: 'image/png' }, fileData: { fileUri: url } }] } }] }
      : { data: [fields] };
    res.end(JSON.stringify(reply));
    return true;
  });
  await saveModels([{ id: 'wire', model: 'gpt-image-2.5-c', adapter: 'openai-images' }, { id: 'gem', model: 'nano-banana-3', adapter: 'gemini-image' }]);
  const { canvasResults } = await request('/api/desktop/settings');
  const set = transport => request('/api/desktop/settings/canvas-results', { ...canvasResults, transport }, 'PUT');
  const posts = () => calls.filter(row => row.url !== '/generated.webp');
  await set('base64');
  assert.equal((await generate('wire-b64', 'wire')).data[0].mime, 'image/png');
  assert.equal(posts().at(-1).body.response_format, 'b64_json');
  assert.equal((await generate('gem-b64', 'gem')).data[0].mime, 'image/png');
  assert.equal(posts().at(-1).body.response_format, undefined);
  assert.equal(calls.length, 2);
  await set('url');
  assert.equal((await generate('wire-url', 'wire', { referenceImages: [image] })).data[0].mime, 'image/webp');
  assert.equal(posts().at(-1).body.response_format, 'url');
  assert.equal((await generate('gem-url', 'gem')).data[0].mime, 'image/webp');
  variant = 'base64';
  assert.equal((await generate('wire-url-only-base64', 'wire')).data[0].mime, 'image/png');
  await set('base64');
  variant = 'url';
  assert.equal((await generate('wire-base64-only-url', 'wire')).data[0].mime, 'image/webp');
  await set('auto');
  assert.equal((await generate('wire-auto', 'wire')).data[0].mime, 'image/webp');
  assert.equal(posts().at(-1).body.response_format, undefined);
  assert.equal(posts().length, 7);
  assert.equal(calls.length, 11);
});

test('a running image keeps its timeout and formats; the next call uses the saved seconds', async t => {
  const pending = Promise.withResolvers();
  const { request, saveModels, generate, calls } = await setup(t, res => {
    pending.resolve(res);
    return true;
  });
  await saveModels([{ id: 'images', model: 'gpt-image-2.5-c', adapter: 'openai-images' }]);
  const set = (formats, timeoutSeconds) => request('/api/desktop/settings/canvas-results', { formats, timeoutSeconds }, 'PUT');
  await set(['png'], 120);
  const running = generate('before-settings', 'images');
  const res = await pending.promise;
  await set(['gif'], 1);
  res.end(JSON.stringify({ data: [{ b64_json: base64 }] }));
  assert.equal((await running).data[0].mime, 'image/png');
  const start = performance.now();
  const timed = await generate('after-settings', 'images', {}, 'failed');
  assert.match(timed.error, /超时（1 秒）/);
  assert.ok(performance.now() - start >= 900);
  assert.equal(calls.length, 2);
});

test('Gemini 4K preserves user cancellation and provider rate limits', async t => {
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const { calls, saveModels, generate, request } = await setup(t, res => {
    if (calls.length === 1) {
      res.once('close', closed.resolve);
      started.resolve();
    } else {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'busy' } }));
    }
    return true;
  });
  await saveModels([{ id: 'cancel-test', model: 'nano-banana-3', adapter: 'gemini-image' }]);
  const params = { resolution: '4K', referenceImages: [image] };
  const wait = promise => Promise.race([promise, once(AbortSignal.timeout(3000), 'abort').then(() => assert.fail('Provider did not change state'))]);
  const taskPath = '/api/desktop/tasks/stop-gemini';
  await request('/api/generate/image2', { ...params, modelId: 'desktop:cancel-test', prompt: 'test', _taskId: 'stop-gemini' });
  await wait(started.promise);
  await request(`${taskPath}/cancel`, {});
  await wait(closed.promise);
  assert.equal((await request(taskPath)).task.status, 'cancelled');
  const limited = await generate('limited-gemini', 'cancel-test', params, 'failed');
  assert.match(limited.error, /HTTP 429/);
  assert.equal(calls.length, 2);
});

test('call script clones persist and execute with the chosen channel; backups remap references and never copy its key by default', async t => {
  const { request, calls, saveModels, generate, service, start, dir } = await setup(t);
  const path = '/api/desktop/call-scripts';
  const content = { ...savedEntry, name: '图片定制脚本', code: 'async function main(p) { return await p.utils.runBuiltin({prompt: p.prompt + " | 定制"}); }' };
  assert.equal((await request(`${path}/${scriptId}`, content, 'PUT')).script.id, scriptId);
  const model = { id: 'custom-test-image', model: 'upstream-image', adapter: 'openai-images', callScriptId: scriptId, capabilities: ['text-to-image'] };
  await saveModels([model]);
  assert.equal((await request('/api/desktop/settings')).callScriptNames[scriptId], content.name);
  await generate('custom-first', model.id);
  assert.equal(calls.at(-1).body.prompt, '生成测试图片 | 定制');
  assert.equal(calls.at(-1).authorization, `Bearer ${secret}`);
  assert.equal((await request(`${path}/${scriptId}`, undefined, 'DELETE', 409)).code, 'DESKTOP_CALL_SCRIPT_IN_USE');
  await request(`${path}/${scriptId}`, { ...content, code: 'async main(' }, 'PUT', 400);
  assert.equal((await request(path)).scripts[0].code, content.code);
  const doc = await request(path + '/export');
  assert.equal(doc.scripts.length, builtInCallTemplates.length + 1);
  assert.ok(!JSON.stringify(doc).includes(secret));
  const imported = await request(path + '/import', doc);
  assert.equal(imported.imported, 1);
  assert.notEqual(imported.scripts.find(row => row.id !== scriptId).id, scriptId);
  const invalid = makeCallScriptDocument([{ ...content, id: 'second-script' }, { ...content, id: 'invalid-script', code: 'function main(' }]);
  await request(path + '/import', invalid, 'POST', 400);
  assert.equal((await request(path)).scripts.length, 2);

  const backup = await service.channelSettings.export();
  assert.ok(!JSON.stringify(backup).includes(secret));
  assert.equal(backup.callScripts.length, 1);
  const restored = await start();
  assert.equal(await restored.service.channelSettings.import(backup), 1);
  const reloaded = (await restored.request('/api/desktop/settings')).connections[0].models[0];
  assert.notEqual(reloaded.callScriptId, scriptId);
  assert.deepEqual(reloaded.capabilities, ['text-to-image']);

  const direct = { ...content, code: 'async function main(p) { const data = await p.utils.request({ method:"POST", path:"/v1/custom-image", body:{model:p.model,prompt:p.prompt,hasKey:!!p.apiKey} }); return data; }' };
  await request(`${path}/${scriptId}`, direct, 'PUT');
  await generate('custom-direct', model.id);
  assert.equal(calls.at(-1).url, '/v1/custom-image');
  assert.equal(calls.at(-1).body.hasKey, false);
  assert.equal(calls.at(-1).authorization, `Bearer ${secret}`);
  await request(`${path}/${scriptId}`, { ...content, code: 'async function main(p) { return p.utils.request({path:"https://example.invalid/wrong",method:"GET"}); }' }, 'PUT');
  const before = calls.length;
  await generate('custom-disallowed', model.id, {}, 'failed');
  assert.equal(calls.length, before);
  await request(`${path}/${scriptId}`, direct, 'PUT');
  await service.close();
  const restarted = await start(dir);
  await generate('custom-after-restart', model.id, {}, 'completed', restarted.request);
  assert.equal(calls.at(-1).body.prompt, '生成测试图片');
});

test('audio templates synthesize playable bytes through the configured Key group and survive script export and import', async t => {
  const { calls, request, saveModels, service } = await setup(t);
  const [speech, chat] = builtInCallTemplates.filter(row => row.kind === 'audio');
  assert.deepEqual([speech.name, chat.name], ['Speech 协议音频', 'Chat Completions 协议音频']);
  const script = {
    ...speech, name: '音频自定义',
    code: 'async function main(p) { return p.utils.runBuiltin({ prompt: p.prompt + "。", options: { voice: "nova" } }); }',
  };
  await request('/api/desktop/call-scripts/script_speech', script, 'PUT');
  const exportDoc = await request('/api/desktop/call-scripts/export?id=script_speech');
  const imported = await request('/api/desktop/call-scripts/import', exportDoc);
  const importedId = imported.scripts.find(row => row.id !== 'script_speech').id;
  const models = [
    { id: 'speech', model: 'tts-fixture', adapter: speech.id },
    { id: 'audio-script', model: 'tts-script-fixture', adapter: speech.id, callScriptId: importedId },
    ...['base64', 'link', 'empty', 'image'].map(mode => ({ id: mode, model: `chat-audio-${mode}`, adapter: chat.id })),
    { id: 'chat-text', model: 'chat-test', adapter: 'chat_completions' },
  ];
  const { connection } = await saveModels(models);
  assert.deepEqual(connection.models[0].capabilities, ['text-to-audio']);
  assert.deepEqual((await request('/api/models')).models.map(row => row.id), ['desktop:chat-text']);
  function preview(modelId, overrides = {}, group = 'test-group') {
    return fetch(`${service.origin}/api/desktop/connections/${group}/audio-preview`, {
      method: 'POST', headers: { 'x-walangx-desktop-session': token, 'content-type': 'application/json' },
      body: JSON.stringify({ modelId, text: '请朗读这句话', voice: 'alloy', ...overrides }),
    });
  }
  for (const modelId of ['speech', 'audio-script', 'base64', 'link']) {
    const result = await preview(modelId);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'audio/wav');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), sample);
  }
  assert.deepEqual(calls.map(row => row.url), ['/v1/audio/speech', '/v1/audio/speech', '/v1/chat/completions', '/v1/chat/completions', '/sample.wav']);
  assert.ok(calls.every(row => row.authorization === `Bearer ${secret}`));
  assert.deepEqual(calls[0].body, { model: 'tts-fixture', input: '请朗读这句话', voice: 'alloy', response_format: 'wav' });
  assert.equal(calls[1].body.input, '请朗读这句话。');
  assert.equal(calls[1].body.voice, 'nova');
  assert.deepEqual(calls[2].body.audio, { voice: 'alloy', format: 'wav' });
  assert.deepEqual(calls[2].body.modalities, ['text', 'audio']);
  assert.equal(calls[2].body.messages[0].content, '请朗读这句话');

  for (const result of [await preview('speech', { text: '  ' }), await preview('speech', {}, 'other-group'), await preview('chat-text')]) {
    assert.equal(result.status, 400);
    await result.json();
  }
  assert.equal(calls.length, 5);
  const missing = await preview('empty');
  assert.equal(missing.status, 502);
  assert.equal((await missing.json()).code, 'DESKTOP_AUDIO_MISSING');
  const wrongFormat = await preview('image');
  assert.equal(wrongFormat.status, 415);
  assert.equal((await wrongFormat.json()).code, 'DESKTOP_MEDIA_TYPE');
});
