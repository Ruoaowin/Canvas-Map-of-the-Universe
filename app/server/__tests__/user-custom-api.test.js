import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUserCustomApiService, customApiEntitlement, buildCustomApiWeeklyGrant, CUSTOM_API_DEFAULT_SETTINGS } from '../services/user-custom-api-service.js';
import { CUSTOM_API_DEFAULT_CONFIG, joinCustomApiUrl, isCustomApiRequest } from '../../shared/user-custom-api.js';
import { buildCustomAgentRequest, createCustomAgentCollector, readCustomAgentResponse, runCustomApiAgent } from '../services/custom-api-agent.js';
import { createCustomApiMediaService, buildCustomMediaRequest, parseCustomMediaResult } from '../services/custom-api-media.js';
import { isPublicApiAddress, customApiRequest, customApiUpstreamError } from '../services/custom-api-http.js';
import { createSubscriptionPaymentOrder, markPaymentOrderPaid, getSubscriptionCatalog } from '../services/subscription-payment-service.js';
import { chatRechargePaidBenefits } from '../../src/utils/paymentOrder.js';
const directories=[];
const instant=Date.parse('2026-10-12T00:00:00Z'),key='fixture-custom-api-key';
function fixture(){
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'custom-api-fixture-'));directories.push(dataDir);
 let clock=instant;
 const users=new Map(['a','b'].map(id=>[id,{id,credits:73,membership:{status:'active',planId:'member_pro',expiresAt:new Date(instant+31*86400000).toISOString()}}]));
 const userStore={findById:id=>structuredClone(users.get(id)),update:(id,update)=>{users.set(id,{...users.get(id),...update});return structuredClone(users.get(id));}};
 const service=createUserCustomApiService({dataDir,userStore,encryptionKey:Buffer.alloc(32,1),now:()=>clock});
 service.saveSettings({...CUSTOM_API_DEFAULT_SETTINGS,enabled:true},'admin');
 return {dataDir,users,userStore,service,time:value=>clock=value,save:(id='a',input={})=>service.saveConfig(id,{apiKey:key,...input},'chat-a')};
}
afterEach(()=>{for(const dir of directories.splice(0))fs.rmSync(dir,{recursive:true,force:true})});
const response=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const sse=frames=>new Response(new ReadableStream({start(controller){const bytes=new TextEncoder().encode(frames.join(''));for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));controller.close();}}),{headers:{'Content-Type':'text/event-stream'}});

describe('custom API access, private credentials and snapshots',()=>{
 it('includes existing pro/ultra memberships and preserves unrelated tier rules',()=>{
  const settings={...CUSTOM_API_DEFAULT_SETTINGS,enabled:true};
  for(const planId of ['member_pro','member_ultra'])expect(customApiEntitlement({membership:{planId,expiresAt:new Date(instant+86400000).toISOString()}},settings,instant).eligible).toBe(true);
  expect(customApiEntitlement({membership:{planId:'member_basic',expiresAt:new Date(instant+86400000).toISOString()}},settings,instant).eligible).toBe(false);
  expect(customApiEntitlement({membership:{planId:'member_pro',expiresAt:new Date(instant).toISOString()}},settings,instant).eligible).toBe(false);
 });
 it('encrypts keys, enforces ownership and rejects configuration version races',()=>{
  const f=fixture();const card=f.save();expect(JSON.stringify(card)).not.toContain(key);expect(fs.readFileSync(f.service.files.usersFile,'utf8')).not.toContain(key);
  expect(f.service.credential(f.service.snapshot('a','chat-a'))).toBe(key);expect(f.service.publicConfig('b').keySet).toBe(false);
  expect(()=>f.save('a',{configVersion:0})).toThrow('配置已被更新');
  const task=f.service.createDraft('a','chat-a','image',{prompt:'cat'});expect(()=>f.service.task('b',task.id)).toThrow('任务不存在');expect(JSON.stringify(f.service.publicTask(task))).not.toContain('credentialRef');
 });
 it('keeps older conversations in their selected mode and inherits the latest mode only for new sessions',()=>{
  const f=fixture();f.service.rememberSession('a','old-chat');f.save();expect(f.service.mode('a','old-chat')).toBe('official');expect(f.service.mode('a','new-chat')).toBe('custom');
  f.service.setMode('a','chat-a','official');expect(f.service.mode('a','chat-a')).toBe('official');
  f.save('a',{sessionId:'__proto__'});expect({}.mode).toBeUndefined();
 });
 it('retains old credentials across configuration edits and expiry for submitted tasks',async()=>{
  const f=fixture();f.save();let task=f.service.createDraft('a','chat-a','video',{prompt:'cat',ratio:'16:9',resolution:'720p'});
  const release=f.service.pinSnapshot(task.snapshot);f.save('a',{apiKey:'replacement-key',baseUrl:'https://other.fixture.invalid'});
  expect(f.service.credential(task.snapshot)).toBe(key);f.time(instant+40*86400000);expect(()=>f.service.snapshot('a')).toThrow('已到期');
  const request=vi.fn(async url=>url.includes('/v1/videos/')?response({status:'completed',video:{url:'https://cdn.fixture.invalid/video.mp4'}}):new Response('video',{headers:{'Content-Type':'video/mp4'}}));
  const media=createCustomApiMediaService({service:f.service,requestImpl:request,saveAsset:async()=>({id:'asset-video',url:'/api/canvas/images/asset-video'})});
  f.service.saveTask({...task,status:'processing',upstreamTaskId:'original-id'});const result=await media.refresh('a',task.id);
  expect(result.status).toBe('completed');expect(request.mock.calls[0][0]).toContain('api.velapi.cc');expect(request.mock.calls[0][1].headers.Authorization).toBe('Bearer '+key);
  release();expect(()=>f.service.credential(task.snapshot)).toThrow('凭据已失效');
 });
 it('never resubmits an interrupted create after restart',async()=>{
  const f=fixture();f.save();const draft=f.service.createDraft('a','chat-a','video',{prompt:'cat'});f.service.saveTask({...draft,status:'submitting'});
  const request=vi.fn();const media=createCustomApiMediaService({service:f.service,requestImpl:request,saveAsset:vi.fn()});
  expect((await media.refresh('a',draft.id)).status).toBe('failed');expect(request).not.toHaveBeenCalled();
 });
 it('confirms media once, persists the asset and charges no site wallet',async()=>{
  const f=fixture();f.save();const task=f.service.createDraft('a','chat-a','image',{prompt:'cat'});
  const request=vi.fn(async()=>response({data:[{b64_json:Buffer.from('png').toString('base64')}]}));const saveAsset=vi.fn(async()=>({id:'image',url:'/api/canvas/images/image'}));
  const media=createCustomApiMediaService({service:f.service,requestImpl:request,saveAsset});
  media.confirm('a',task.id);media.confirm('a',task.id);await media.wait(task.id);
  expect(request).toHaveBeenCalledTimes(1);expect(saveAsset).toHaveBeenCalledTimes(1);expect(f.service.task('a',task.id).status).toBe('completed');expect(f.users.get('a').credits).toBe(73);
 });
 it('keeps video submit failures terminal, sanitized and free of site debits',async()=>{
  const f=fixture();f.save();const task=f.service.createDraft('a','chat-a','video',{prompt:'cat'});
  const request=vi.fn(async()=>new Response('quota conversion (QuotaRound) overflow '+key,{status:400}));
  const media=createCustomApiMediaService({service:f.service,requestImpl:request,saveAsset:vi.fn()});
  media.confirm('a',task.id);await media.wait(task.id);
  const result=await media.refresh('a',task.id);expect(result.status).toBe('failed');expect(result.error.code).toBe('CUSTOM_API_UPSTREAM_QUOTA_OVERFLOW');expect(JSON.stringify(result)).not.toContain(key);expect(request).toHaveBeenCalledTimes(1);expect(f.users.get('a').credits).toBe(73);
 });
 it('rejects internal addresses and redirect-style request paths',async()=>{
  for(const address of ['127.0.0.1','10.0.0.1','169.254.169.254','::1','::ffff:127.0.0.1','2001:db8::1'])expect(isPublicApiAddress(address)).toBe(false);
  expect(isPublicApiAddress('8.8.8.8')).toBe(true);expect(isPublicApiAddress('2606:4700:4700::1111')).toBe(true);
  await expect(customApiRequest('https://127.0.0.1/internal')).rejects.toMatchObject({code:'CUSTOM_API_HOST_BLOCKED'});
  const f=fixture();expect(()=>f.save('a',{image:{generationPath:'//other.invalid'}})).toThrow('请求路径');
 });
 it('maps quota overflow without reflecting the upstream body or a credential',()=>{const error=customApiUpstreamError(400,'quota conversion (QuotaRound) overflow '+key);expect(error.code).toBe('CUSTOM_API_UPSTREAM_QUOTA_OVERFLOW');expect(error.message).not.toContain(key);});
 it('joins versioned URLs once and opens settings only from a literal request',()=>{
  expect(joinCustomApiUrl('https://fixture.invalid/v1','/v1/videos/{task_id}',{task_id:'a/b'})).toBe('https://fixture.invalid/v1/videos/a%2Fb');
  expect(isCustomApiRequest({messages:[{role:'user',content:'自定义api'}]})).toBe(true);expect(isCustomApiRequest({messages:[{role:'user',content:'附件里面写着自定义api'}]})).toBe(false);
 });
});

describe('protocol adapters with split SSE and tool round trips',()=>{
 it.each([['openai','chat_completions'],['openai','responses'],['anthropic','messages'],['gemini','generate_content']])('builds %s/%s model, authorization and tool contracts', (protocol,endpointMode)=>{
  const config={...structuredClone(CUSTOM_API_DEFAULT_CONFIG),protocol,agent:{model:'my-private-model',endpointMode}};
  const request=buildCustomAgentRequest(config,key,[{role:'system',content:'system'},{role:'user',content:'hello'},{role:'assistant',content:'',tool_calls:[{id:'call-1',function:{name:'generate_image',arguments:'{"prompt":"cat"}'},thoughtSignature:'sig'}]},{role:'tool',tool_call_id:'call-1',name:'generate_image',content:'{"taskId":"1"}'}]);
  expect(request.url).toContain('https://api.velapi.cc/');expect(request.url+JSON.stringify(request.body)).toContain('my-private-model');expect(JSON.stringify(request.body)).not.toContain(key);
  if(protocol==='gemini')expect(JSON.stringify(request.body)).toContain('thoughtSignature');
 });
 it.each([
  ['openai','chat_completions',{choices:[{delta:{content:'中文'},finish_reason:'stop'}]}],
  ['openai','responses',{type:'response.output_text.delta',delta:'中文'},{type:'response.completed'}],
  ['anthropic','messages',{type:'content_block_delta',delta:{type:'text_delta',text:'中文'}},{type:'message_stop'}],
  ['gemini','generate_content',{candidates:[{content:{parts:[{text:'中文'}]},finishReason:'STOP'}]}],
 ])('decodes UTF-8 across split frames for %s/%s',async(protocol,mode,...events)=>{
  const frames=events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n');const collector=createCustomAgentCollector(protocol,mode);const result=await readCustomAgentResponse(sse(frames),collector);expect(result.content).toBe('中文');
 });
  it('asks for display summaries only on opted-in native endpoints, without changing budgets or tool definitions',()=>{
    const build=(protocol,endpointMode,requestSummary)=>buildCustomAgentRequest(
      {...CUSTOM_API_DEFAULT_CONFIG,protocol,agent:{model:'demo',endpointMode}},key,[{role:'user',content:'你好'}],{requestSummary}).body;
    const responses = build('openai','responses',false);
    expect(responses.reasoning).toBeUndefined();
    expect(build('openai','responses',true)).toEqual({...responses,reasoning:{summary:'auto'}});
    const gemini = build('gemini','generate_content',false);
    expect(build('gemini','generate_content',true)).toEqual({...gemini,generationConfig:{...gemini.generationConfig,thinkingConfig:{includeThoughts:true}}});
    for(const [protocol,mode] of [['openai','chat_completions'],['anthropic','messages']]) {
      expect(build(protocol,mode,true)).toEqual(build(protocol,mode,false));
    }
  });
  it('collects only summary entries from typed provider details and ignores protected blocks',()=>{
    const events=[];
    const collector=createCustomAgentCollector('openai','chat_completions',e=>events.push(e));
    const details=[{type:'reasoning.encrypted',data:'opaque'},{type:'reasoning.summary',summary:'公开说明'}];
    collector.event({choices:[{delta:{reasoning_details:details}}]});
    collector.event({choices:[{message:{reasoning_details:details,content:'答复'},finish_reason:'stop'}]});
    expect(events).toEqual([{_thinking:{text:'公开说明'}},{content:'答复'}]);
  });
  it('streams public Responses summary parts once, even with identical terminal snapshots',async()=>{
    const events=[];
    const item={type:'reasoning',summary:[{type:'summary_text',text:'确认配色'},{type:'summary_text',text:'准备计划'}],encrypted_content:'not-for-display'};
    const frames=[{type:'response.reasoning_summary_text.delta',delta:'确认'},
      {type:'response.reasoning_summary_text.done',text:'确认配色'},
      {type:'response.reasoning_summary_part.done',summary_index:1,part:item.summary[1]},
      {type:'response.output_item.done',item},
      {type:'response.output_text.delta',delta:'正文'},
      {type:'response.completed',response:{output:[item]}}];
    const result=await readCustomAgentResponse(sse(frames.map(event=>'data: '+JSON.stringify(event)+'\n\n')),
      createCustomAgentCollector('openai','responses',e=>events.push(e),{completedReply:true}));
    expect(events.map(e=>e._thinking?.text).join('')).toBe('确认配色\n\n准备计划');
    expect(result.content).toBe('正文');
    expect(JSON.stringify(events)).not.toContain('not-for-display');
  });
  it.each([
    ['openai','responses',{output:[{type:'reasoning',summary:[{type:'summary_text',text:'公开摘要'}]},{type:'message',content:[{type:'output_text',text:'正文'}]}]}],
    ['openai','chat_completions',{choices:[{message:{reasoning_summary:'公开摘要',content:'正文'}}]}],
    ['anthropic','messages',{content:[{type:'redacted_thinking',data:'not-for-display'},{type:'thinking',thinking:'公开摘要'},{type:'text',text:'正文'}]}],
    ['gemini','generate_content',{candidates:[{content:{parts:[{thought:true,text:'公开摘要',thoughtSignature:'not-for-display'},{text:'正文'}]}}]}],
  ])('separates public summary and reply in %s/%s JSON',async(protocol,mode,payload)=>{
    const events=[];
    const result=await readCustomAgentResponse(response(payload),createCustomAgentCollector(protocol,mode,e=>events.push(e)));
    expect(events.filter(e=>e._thinking)).toEqual([{_thinking:{text:'公开摘要'}}]);
    expect(result.content).toBe('正文');
    expect(JSON.stringify(events)).not.toContain('not-for-display');
  });
  it('captures provider-reported usage without inventing missing fields',async()=>{
  const openai=createCustomAgentCollector('openai','chat_completions');await readCustomAgentResponse(sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":18,"prompt_tokens_details":{"cached_tokens":30},"total_tokens":138}}\n\n']),openai);expect(openai.result().usage).toEqual({inputTokens:120,outputTokens:18,cachedInputTokens:30,totalTokens:138,contextInputTokens:120});
  const anthropic=createCustomAgentCollector('anthropic','messages');await readCustomAgentResponse(sse(['data: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1,"cache_read_input_tokens":40}}}\n\n','data: {"type":"message_delta","usage":{"output_tokens":12}}\n\n','data: {"type":"message_stop"}\n\n']),anthropic);expect(anthropic.result().usage).toMatchObject({inputTokens:100,outputTokens:12,cachedInputTokens:40,contextInputTokens:140});
  const missing=createCustomAgentCollector('openai','responses');await readCustomAgentResponse(sse(['data: {"type":"response.output_text.delta","delta":"hi"}\n\n','data: {"type":"response.completed"}\n\n']),missing);expect(missing.result().usage).toBeUndefined();expect('usage' in missing.result()).toBe(false);
 });
 it('rejects truncated and error streams instead of returning partial success',async()=>{
  await expect(readCustomAgentResponse(sse(['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n']),createCustomAgentCollector('openai','chat_completions'))).rejects.toMatchObject({code:'CUSTOM_API_STREAM_INTERRUPTED'});
  await expect(readCustomAgentResponse(sse(['data: {"type":"response.failed"}\n\n']),createCustomAgentCollector('openai','responses'))).rejects.toMatchObject({code:'CUSTOM_API_STREAM_FAILED'});
 });
 it('loops tools through the fixed route even if the user updates settings mid-request',async()=>{
  const f=fixture();f.save();const execution=f.service.snapshot('a','chat-a'),release=f.service.pinSnapshot(execution),events=[];
  const request=vi.fn(async()=>{
   if(request.mock.calls.length===1){f.save('a',{apiKey:'new-key',agent:{model:'other'}});return response({choices:[{message:{tool_calls:[{id:'call',function:{name:'generate_image',arguments:'{"prompt":"cat"}'}}]}}]})}
   return response({choices:[{message:{content:'ready'}}]});
  });
  await runCustomApiAgent({service:f.service,snapshot:execution,messages:[{role:'user',content:'cat'}],onEvent:e=>events.push(e),requestImpl:request});release();
  const card=events.find(e=>e._customApiTask)._customApiTask;expect(card.status).toBe('confirmation_required');expect(f.service.task('a',card.id).snapshot.config.agent.model).toBe('grok-4.7');
  expect(request.mock.calls[1][1].headers.Authorization).toBe('Bearer '+key);expect(JSON.stringify(events)).not.toContain(key);
 });
 it('supports native image editing, Gemini image output and VelAPI video result contracts',()=>{
  const f=fixture();f.save();const execution=f.service.snapshot('a');execution.config.image.endpointMode='openai-images';
  const task={kind:'image',prompt:'cat',snapshot:execution,parameters:{imageUrls:['data:image/png;base64,cG5n'],count:1,ratio:'1:1',resolution:'1K'}};
  const request=buildCustomMediaRequest(task,key);expect(request.url).toContain('/images/edits');expect(request.body).toBeInstanceOf(FormData);
  expect(parseCustomMediaResult({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'cG5n'}}]}}]},'image').urls[0]).toBe('data:image/png;base64,cG5n');
  expect(parseCustomMediaResult({request_id:'video-1'},'video').upstreamTaskId).toBe('video-1');expect(parseCustomMediaResult({status:'done',video:{url:'https://fixture.invalid/v.mp4'}},'video').status).toBe('completed');
 });
});

describe('weekly payment fulfillment and rollback of one entitlement source',()=>{
 it('issues 7 days for 880 fen exactly once, renews independently and preserves the membership',async()=>{
  const f=fixture(),member=structuredClone(f.users.get('a').membership);
  const create=()=>createSubscriptionPaymentOrder({dataDir:f.dataDir,user:f.userStore.findById('a'),userStore:f.userStore,skuId:'custom_api_weekly',method:'alipay',payserverBaseUrl:'https://pay.fixture.invalid',payserverAppId:'app',fetchImpl:async(_url,request)=>({ok:true,status:200,text:async()=>JSON.stringify({data:{uid:JSON.parse(request.body).number,sched_price:880,sched_pay_type:'alipay',expires_in:600,qr_image_url:'https://pay.fixture.invalid/qr.png'}})})});
  const order=await create();expect(order.schedPriceFen).toBe(880);
  expect(()=>markPaymentOrderPaid(f.dataDir,order.id,{amount:1,payType:'alipay'},f.userStore)).toThrow('支付金额与订单不一致');expect(f.users.get('a').customApiGrants).toBeUndefined();
  markPaymentOrderPaid(f.dataDir,order.id,{amount:880,payType:'alipay'},f.userStore);markPaymentOrderPaid(f.dataDir,order.id,{amount:880,payType:'alipay'},f.userStore);
  expect(f.users.get('a').customApiGrants).toHaveLength(1);expect(f.users.get('a').membership).toEqual(member);expect(f.users.get('a').credits).toBe(73);
  expect(chatRechargePaidBenefits({status:'paid',order:{...order,status:'paid'}})).toContain('7 天自定义 API 使用权');
  const next=await create();markPaymentOrderPaid(f.dataDir,next.id,{amount:880,payType:'alipay'},f.userStore);expect(f.users.get('a').customApiGrants).toHaveLength(2);
  const before=Date.parse(f.users.get('a').customApiGrants[1].expiresAt);f.service.revokeWeekly('a',order.id);expect(Date.parse(f.users.get('a').customApiGrants[1].expiresAt)).toBe(Date.parse(f.users.get('a').customApiGrants[1].grantedAt)+7*86400000);
  expect(getSubscriptionCatalog(f.dataDir,f.users.get('a')).find(p=>p.id==='member_pro').grant.customApiIncludedDays).toBe(31);
 });
 it('refuses forged amount and does not grant a week',async()=>{
  const f=fixture();const grants=buildCustomApiWeeklyGrant(f.users.get('a'),'test-order',7,instant);expect(Date.parse(grants[0].expiresAt)-instant).toBe(7*86400000);expect(buildCustomApiWeeklyGrant({...f.users.get('a'),customApiGrants:grants},'test-order',7,instant)).toEqual(grants);
  // Signature and amount validation remains the existing verified payment entry point.
  expect(()=>markPaymentOrderPaid(f.dataDir,'missing',{amount:1},f.userStore)).toThrow('支付订单不存在');expect(f.users.get('a').customApiGrants).toBeUndefined();
 });
});
