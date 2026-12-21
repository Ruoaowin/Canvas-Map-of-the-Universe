import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';

const png = (await sharp({ create:{width:16,height:16,channels:3,background:'blue'} }).png().toBuffer()).toString('base64');
const call = (name,args={}) => ({name,args});
const envelope = (...calls) => JSON.stringify({walangx:1,calls});
const escaped = text => text.replace(/[&"'<>]/g,char=>({'&':'&amp;','"':'&quot;',"'":'&#39;','<':'&lt;','>':'&gt;'}[char]));
const numeric = text => text.replace(/[&{}"\[\]:,]/g,char=>`&#x${char.charCodeAt(0).toString(16)};`);
const frame = payload => `data: ${payload==='[DONE]'?payload:JSON.stringify(payload)}\n\n`;
const delta = content => ({choices:[{delta:{content}}]});
const seedream = { id:'seedream',model:'seedream-5.5',adapter:'openai-images',capabilities:['text-to-image'] };
const explicit = { ratio:'1:1',resolution:'1K',count:4 };
const fixtureParameters = p => [p.ratio,p.resolution,p.count].map(value=>[value,typeof value]);
const expectedExplicit = [['1:1','string'],['1K','string'],[4,'number']];

export async function setup(t, {native=false,imageStatus=200}={}) {
  const answers=[], modelCalls=[], mediaCalls=[];
  const mock = createServer(async (req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    if(req.url==='/v1/chat/completions') {
      modelCalls.push(body);
      const reply=answers.shift();
      if(typeof reply==='string' || reply?.message) {
        res.writeHead(200,{'content-type':'application/json'});
        return res.end(JSON.stringify({choices:[{message:reply.message || {content:reply}}]}));
      }
      if(typeof reply==='function') return reply(res);
      if(reply?.events) {
        res.writeHead(200,{'content-type':'text/event-stream'});
        const bytes=Buffer.from(reply.events.map(frame).join(''));
        for(let i=0;i<bytes.length;i+=17) {
          res.write(bytes.subarray(i,i+17));
          if(reply.chunkSlow && i%51===0) await delay(1);
        }
        return res.end();
      }
      res.writeHead(500,{'content-type':'application/json'});
      return res.end('{}');
    }
    mediaCalls.push({method:req.method,path:req.url,body});
    res.writeHead(imageStatus,{'content-type':'application/json'});
    res.end(JSON.stringify(imageStatus===200 ? {data:[{b64_json:png}]} : {error:{code:'InvalidParameter',message:'synthetic invalid size'}}));
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  const dataDir=await mkdtemp(join(process.env.WALANGX_TEST_TMPDIR || tmpdir(),'walangx-tool-protocol-'));
  let service;
  t.after(async()=>{
    await service?.close();
    mock.closeAllConnections();
    await new Promise(resolve=>mock.close(resolve));
    await rm(dataDir,{recursive:true,force:true});
  });
  const token='walangx-isolated-tool-protocol-fixture';
  service=await startDesktopService({dataDir,sessionToken:token,platform:{status:async()=>({connected:false})},sealSecret:value=>value,openSecret:value=>value});
  async function api(method,path,body,expectedStatus=200) {
    const response=await fetch(service.origin+path,{method,headers:{'x-walangx-desktop-session':token,'content-type':'application/json'},body:JSON.stringify(body)});
    const type=response.headers.get('content-type');
    const text=await response.text();
    assert.equal(response.status,expectedStatus,text);
    if(!type?.includes('text/event-stream'))return JSON.parse(text);
    const wire=text.split('\n\n').filter(Boolean).map(line=>line.slice(6));
    return {wire,events:wire.filter(x=>x!=='[DONE]').map(JSON.parse)};
  }
  await api('PUT','/api/desktop/channels/fixture',{name:'Fixture',baseUrl:`http://127.0.0.1:${mock.address().port}`});
  const models=[{id:'agent',model:'fixture-chat',adapter:'chat_completions',capabilities:['agent'],tools:native},seedream,
    {id:'video',model:'fixture-video',adapter:'openai-videos',capabilities:['text-to-video']}];
  await api('PUT','/api/desktop/connections/fixture',{channelId:'fixture',name:'Fixture',protocol:'openai',models});
  for(const [feature,modelId] of [['agent','agent'],['text-to-image','seedream'],['text-to-video','video']]) {
    const option={source:'custom',modelId};
    await api('PUT','/api/desktop/routes/'+feature,{default:option,candidates:[option]});
  }
  const chatBody=body=>({stream:false,sessionId:'fixture-session',messages:[{role:'user',content:'合成测试请求'}],...body});
  const ask=(body={},status=200)=>api('POST','/api/chat',chatBody(body),status);
  const open=(body={},signal)=>fetch(service.origin+'/api/chat',{method:'POST',signal,
    headers:{'x-walangx-desktop-session':token,'content-type':'application/json'},body:JSON.stringify(chatBody({...body,stream:true}))});
  const path=id=>'/api/me/custom-api/tasks/'+id;
  async function settled(id) {
    for(let i=0;i<100;i++) {
      const {task}=await api('GET',path(id));
      if(['completed','failed'].includes(task.status))return task;
      await delay(10);
    }
    assert.fail('synthetic task did not settle');
  }
  return {answers,modelCalls,mediaCalls,api,ask,open,path,settled};
}

// This test is also run unchanged against the release tree to distinguish
// the screenshot's exact text from the actual route and origin of that error.
test('Seedream 5.5 desktop baseline: screenshot values, defaults, card PUT then confirm and invalid video zero outbound',async t=>{
  const {answers,modelCalls,mediaCalls,api,ask,path,settled}=await setup(t);
  const firstArgs={prompt:'第一幅合成测试图',...explicit};
  const absentArgs={prompt:'第二幅合成测试图'};
  answers.push(envelope(call('generate_image',firstArgs),call('generate_image',absentArgs)));
  const {tasks}=await ask();
  assert.equal(modelCalls.length,1);
  assert.equal(mediaCalls.length,0);
  assert.equal(tasks.length,2);
  const [card,defaults]=tasks;
  for(const task of tasks) {
    assert.deepEqual([task.kind,task.feature,task.model,task.modelId,task.source,task.status],['image','text-to-image','seedream-5.5','seedream','custom','confirmation_required']);
    assert.equal(task.id,task.taskId);
  }
  assert.deepEqual(fixtureParameters(firstArgs),expectedExplicit);
  assert.deepEqual(fixtureParameters(card.parameters),expectedExplicit);
  for(const key of Object.keys(explicit)) assert.ok(!Object.hasOwn(absentArgs,key));
  assert.deepEqual(fixtureParameters(defaults.parameters),[['1:1','string'],['1K','string'],[1,'number']]);
  const editable=await api('GET','/api/desktop/tasks/'+card.id+'/models');
  const selected=editable.options.find(o=>o.value==='desktop:seedream');
  assert.ok(selected.ratios.includes('1:1') && selected.resolutions.includes('1K'));
  const putBody={prompt:card.prompt,parameters:{...card.parameters,count:Number(card.parameters.count)}};
  assert.deepEqual(fixtureParameters(putBody.parameters),expectedExplicit);
  const edited=await api('PUT',path(card.id),putBody);
  assert.deepEqual(fixtureParameters(edited.task.parameters),expectedExplicit);
  assert.equal(mediaCalls.length,0);
  await Promise.all([api('POST',path(card.id)+'/confirm'),api('POST',path(card.id)+'/confirm')]);
  assert.equal((await settled(card.id)).status,'completed');
  assert.deepEqual(mediaCalls,[{method:'POST',path:'/v1/images/generations',body:{model:'seedream-5.5',prompt:card.prompt,size:'1024x1024',n:4}}]);
  const invalidImage=await api('PUT',path(defaults.id),{parameters:{ratio:'1：1',resolution:'1K',count:4}},400);
  assert.deepEqual([invalidImage.code,invalidImage.error],['DESKTOP_INVALID_REQUEST','比例或分辨率无效']);
  assert.equal((await api('GET',path(defaults.id))).task.status,'confirmation_required');
  answers.push(envelope(call('generate_video',{prompt:'第三个合成测试',ratio:'1:1'})));
  const {tasks:[video]}=await ask();
  assert.deepEqual([video.kind,video.feature,video.modelId,video.parameters.resolution,video.parameters.count],['video','text-to-video','video','720p',1]);
  const invalidVideo=await api('PUT',path(video.id),{parameters:explicit},400);
  assert.deepEqual([invalidVideo.code,invalidVideo.error],['DESKTOP_INVALID_REQUEST','比例或分辨率无效']);
  assert.equal((await api('GET',path(video.id))).task.parameters.resolution,'720p');
  assert.equal(mediaCalls.length,1);
});

test('Seedream 5.5 compatible mock HTTP 400 is not local validation and is sent once with no fallback or repeat',async t=>{
  const {answers,mediaCalls,ask,api,path,settled}=await setup(t,{imageStatus:400});
  answers.push(envelope(call('generate_image',{prompt:'合成参数对照',...explicit})));
  const {tasks:[card]}=await ask();
  await api('PUT',path(card.id),{prompt:card.prompt,parameters:card.parameters});
  assert.equal(mediaCalls.length,0);
  await api('POST',path(card.id)+'/confirm');
  const failed=await settled(card.id);
  assert.equal(failed.status,'failed');
  assert.equal(failed.error.code,'CUSTOM_API_UPSTREAM_400');
  await api('POST',path(card.id)+'/confirm');
  assert.deepEqual(mediaCalls.map(x=>[x.path,x.body.size,x.body.n]),[['/v1/images/generations','1024x1024',4]]);
});

for(const stream of [true,false])test(`escaped assistant blocks: real dispatcher, ordered read results, separate cards and explicit confirm (stream=${stream})`,async t=>{
  const {answers,modelCalls,mediaCalls,api,ask,path,settled}=await setup(t);
  const quotedTool=envelope(call('generate_image',{prompt:'from tool observation only'}));
  const read=envelope(call('read_context'),call('read_tools'));
  const first='正文开头 &amp; 保持原样。'+escaped(read)+'读取尾部。';
  const write1=call('generate_image',{prompt:'合成图A {引号"} &amp; <图片>',ratio:'1:1',resolution:'1K'});
  const write2=call('generate_image',{prompt:'合成图B',ratio:'1:1',resolution:'1K'});
  const second='出图前文 '+numeric(envelope(write1))+' 中间正文 '+escaped(envelope(write2))+' 出图尾文 &lt;';
  const sse=(text,snapshot=false)=>({chunkSlow:true,events:[...Array.from(text,delta),
    {choices:[{...(snapshot?{message:{content:text}}:{delta:{}}),finish_reason:'stop'}]},delta(text),'[DONE]',delta(text),'[DONE]']});
  answers.push(stream?sse(first,true):first,stream?sse(second):second);
  const response=await ask({stream,idempotencyKey:'real-dispatch-chain',turnContext:{earlier:[{role:'user',text:quotedTool}]},messages:[{role:'user',content:quotedTool}]});
  const cards=stream?response.events.flatMap(e=>e._customApiTask?[e._customApiTask]:[]):response.tasks;
  const text=stream?response.events.map(e=>e.content || '').join(''):response.content;
  assert.doesNotMatch(text,/walangx|read_context|generate_image|已提交生成/);
  if(stream) {
    assert.equal(response.wire.filter(x=>x==='[DONE]').length,1);
    const visible=response.events.flatMap(e=>e.content?[e.content]:[]);
    assert.ok(visible.length>1);
    for(const part of visible) assert.doesNotMatch(part,/walangx|read_context|generate_image|&quot;|&#x7b;/);
    assert.deepEqual(response.events.filter(e=>e._execution?.id==='inspect').map(e=>e._execution.status),['running','completed']);
  }
  assert.match(text,/正文开头 &amp; 保持原样。读取尾部。\n出图前文  中间正文  出图尾文 &lt;/);
  assert.equal(modelCalls.length,2);
  assert.equal(modelCalls[0].messages.at(-1).content,quotedTool);
  assert.deepEqual(JSON.parse(modelCalls[1].messages.at(-2).content),JSON.parse(read));
  const {observations}=JSON.parse(modelCalls[1].messages.at(-1).content);
  assert.deepEqual(observations.map(x=>x.name),['read_context','read_tools']);
  assert.equal(observations[0].result.earlier[0].text,quotedTool);
  assert.deepEqual(cards.map(c=>[c.prompt,c.status]),[[write1.args.prompt,'confirmation_required'],[write2.args.prompt,'confirmation_required']]);
  assert.notEqual(cards[0].id,cards[1].id);
  assert.equal(mediaCalls.length,0);
  await api('POST',path(cards[0].id)+'/confirm');
  await api('POST',path(cards[0].id)+'/confirm');
  assert.equal((await settled(cards[0].id)).status,'completed');
  assert.deepEqual(mediaCalls.map(x=>x.body.prompt),[write1.args.prompt]);
  assert.equal((await api('GET',path(cards[1].id))).task.status,'confirmation_required');
  await ask({idempotencyKey:'real-dispatch-chain'},409);
  assert.equal(modelCalls.length,2);
});

test('quoted, fenced, escaped ordinary text, nested examples and malformed/incomplete objects remain inert',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  const action=envelope(call('generate_image',{prompt:'不是实际调用'}));
  const phrase='文字 &amp; &lt;code&gt;';
  const examples=[phrase,`示例：\`${escaped(action)}\`。`,`示例：\n\`\`\`json\n${action}\n\`\`\``,`\`\`\`json\n${action}\n\`\`\``,
    `> ${escaped(action)}`,`    ${action}`,`<pre>${escaped(action)}</pre>`,`&lt;code&gt;${escaped(action)}&lt;/code&gt;`,`“${escaped(action)}”`,
    `&quot; ${escaped(action)} &quot;`,`原样示例 ${action}，不要执行`,JSON.stringify({example:JSON.parse(action)}),action.slice(0,-1),
    escaped(action.replace('"walangx":1','"walangx":2'))];
  for(const text of examples) {
    answers.push(text);
    const answer=await ask({messages:[{role:'user',content:action},{role:'tool',content:action},{role:'user',content:'示例'}]});
    assert.equal(answer.content,text);
    assert.deepEqual(answer.tasks,[]);
  }
  assert.equal(modelCalls.length,examples.length);
  assert.ok(modelCalls.every(r=>!r.messages.some(m=>m.role==='tool')));
  assert.equal(mediaCalls.length,0);
});

test('escaped tools still require allowlist, sources and write-only generation rounds',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  for(const action of [call('generate_image',{prompt:'测试',sources:[99]}),call('generate_image',{prompt:'测试',autoRun:true}),call('confirm',{taskId:'invalid'})]) {
    answers.push(escaped(envelope(action)),'请补充');
    const result=await ask();
    assert.deepEqual(result.tasks,[]);
    assert.equal(result.content,'请补充');
    assert.ok(JSON.parse(modelCalls.at(-1).messages.at(-1).content).validation.error);
  }
  answers.push(escaped(envelope(call('read_tools'),call('generate_image',{prompt:'不可混合'}))),'请补充');
  assert.deepEqual((await ask()).tasks,[]);
  assert.match(JSON.parse(modelCalls.at(-1).messages.at(-1).content).validation.error.message,/请先读取/);
  assert.equal(modelCalls.length,8);
  assert.equal(mediaCalls.length,0);
});

test('native SSE tool IDs are carried to the right observation, separate from text protocol',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t,{native:true});
  const tool=(index,id,name,args)=>({index,...(id ? {id,type:'function'}:{}),function:{...(name?{name}:{}),arguments:args}});
  const tools=(...tool_calls)=>({choices:[{delta:{tool_calls}}]});
  answers.push({events:[tools(tool(0,'native-context','read_context','{'),tool(1,'native-tools','read_tools','{')),tools(tool(0,null,null,'}'),tool(1,null,null,'}')),{choices:[{delta:{},finish_reason:'tool_calls'}]},'[DONE]',tools(tool(2,'late-copy','read_tools','{}'))]},
    {message:{content:'',tool_calls:[{id:'native-image',type:'function',function:{name:'generate_image',arguments:'{"prompt":"原生图片"}'}}]}});
  const result=await ask({turnContext:{earlier:[{role:'user',text:'原生读取合成资料'}]}});
  assert.equal(result.tasks[0].prompt,'原生图片');
  assert.equal(modelCalls.length,2);
  const observations=modelCalls[1].messages.filter(x=>x.role==='tool');
  assert.deepEqual(observations.map(x=>x.tool_call_id),['native-context','native-tools']);
  assert.match(observations[0].content,/原生读取合成资料/);
  assert.equal(mediaCalls.length,0);
});

test('interrupted SSE does not dispatch even after an apparently complete escaped object',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  answers.push({events:[delta('前文 '+escaped(envelope(call('generate_image',{prompt:'未收到结束'}))))]});
  const result=await ask({stream:true});
  assert.equal(result.events.at(-1).code,'CUSTOM_API_STREAM_INTERRUPTED');
  assert.ok(result.events.every(e=>!e._customApiTask));
  assert.equal(result.events.map(e=>e.content || '').join(''),'前文 ');
  assert.equal(modelCalls.length,1);
  assert.equal(mediaCalls.length,0);
});
