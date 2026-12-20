import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createDesktopPlatform } from '../platform/platform.mjs';
import { startDesktopService } from './index.mjs';
import { createMemoryService } from './memory.js';
import { openStore } from './store.js';

const root=process.env.CREATION_MEMORY_TEST_ROOT;
assert.ok(root,'Set CREATION_MEMORY_TEST_ROOT to a disposable private directory');
await mkdir(root,{recursive:true});
const A={id:'synthetic-qa-A',realm:'http://127.0.0.1:39823'};
const B={id:'synthetic-qa-B',realm:A.realm};
const token='synthetic-electron-loopback-session';
const manual={category:'image',kind:'preference',label:'海报配色',value:'海盐蓝'};
const first='以后写文案时，语气采用简洁温和。';
const corrected='更正文案语气：以后改为克制清楚，不再用简洁温和。';
const noEmotion='今天心情很糟糕，这轮写文案先保持冷淡。';
const later='以后文案语气采用有条理。';
const slower='以后文案语气采用轻盈。';
const requestText='写一段文案宣传语，测试新对话。';
const suggestion=(value,target='')=>JSON.stringify({suggestions:[{category:'writing',kind:'preference',topic:'writing-tone',label:'文案语气',value,target,evidence:value}]});
const scopes=({scope,revision})=>({scope,revision});

async function workspace(name,run) {
  const dir=await mkdtemp(join(root,`${name}-`));
  try { await run(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}

await test('transactional memory: owner, selected backup, complete validation, exact replacement and durable barriers', async()=>workspace('store',async dir=>{
  let store=openStore(dir);
  try {
    let memory=createMemoryService(store);
    assert.throws(()=>memory.list(null),{code:'CREATION_MEMORY_LOGIN_REQUIRED'});
    assert.notEqual(memory.list(A).scope,memory.list(B).scope);
    const base=memory.list(A);
    const saved=memory.create(A,{...scopes(base),...manual});
    assert.throws(()=>memory.create(B,{...scopes(saved),...manual}),{code:'CREATION_MEMORY_STALE'});
    assert.throws(()=>memory.create(A,{...scopes(saved),...manual,owner:B.id}),{code:'CREATION_MEMORY_INVALID'});
    assert.throws(()=>memory.create(A,{...scopes(saved),...manual,value:'密码：仅合成'}),{code:'CREATION_MEMORY_SENSITIVE'});
    const add=memory.create(A,{...scopes(saved),category:'audio',kind:'constraint',label:'口播速度',value:'每分钟 150 字'});
    const backup=memory.export(A,{...scopes(add),ids:[saved.entries[0].id]});
    assert.equal(backup.entries.length,1);
    assert(!JSON.stringify(backup).includes('口播速度'));
    assert.throws(()=>memory.preview(B,{...scopes(memory.list(B)),backup}),{code:'CREATION_MEMORY_BACKUP_OWNER'});
    for(const bad of [{...backup,version:2},{...backup,entries:[...backup.entries,{...backup.entries[0],value:'口令：仅合成'}]},{...backup,entries:[...backup.entries,...backup.entries]}]) {
      assert.throws(()=>memory.restore(A,{...scopes(add),backup:bad}));
      assert.deepEqual(memory.list(A),add);
    }
    const delayedArrival=memory.markArrival();
    const queued=memory.begin(A,first);
    const extracted=memory.extraction(A,queued);
    const preview=memory.preview(A,{...scopes(add),backup});
    assert.deepEqual(preview,{existing:2,incoming:1});
    assert.deepEqual(memory.list(A),add);
    const restored=memory.restore(A,{...scopes(add),backup});
    assert.deepEqual(restored.entries.map(row=>row.value),[manual.value]);
    assert.notEqual(restored.entries[0].id,add.entries[0].id);
    assert.equal(memory.begin(A,first,delayedArrival).turn,0);
    assert(memory.begin(B,first,delayedArrival).turn>0);
    store.close();
    store=openStore(dir);
    memory=createMemoryService(store);
    assert.equal(memory.complete(A,queued,suggestion('简洁温和'),extracted.candidates),false);
    assert.deepEqual(memory.list(A),restored);
    assert.deepEqual(memory.list(B).entries,[]);
  } finally { store.close(); }
}));

await test('classifier requires bounded relevant evidence and a newer correction wins over a late older turn',async()=>workspace('classifier',async dir=>{
  const store=openStore(dir);
  try {
    const memory=createMemoryService(store);
    assert.equal(memory.begin(A,noEmotion).turn,0);
    assert.equal(memory.begin(A,'以后文案的密码是 synth-hidden').turn,0);
    assert.equal(memory.begin(A,'我一直在上海，最近几天没上班').turn,0);
    const turn=memory.begin(A,first);
    const query=memory.extraction(A,turn);
    assert.equal(memory.complete(A,turn,suggestion('未表达偏好'),query.candidates),false);
    const valid=memory.begin(A,first);
    assert.equal(memory.complete(A,valid,suggestion('简洁温和'),memory.extraction(A,valid).candidates),true);
    const slow=memory.begin(A,slower);
    const slowQuery=memory.extraction(A,slow);
    const fix=memory.begin(A,corrected);
    const fixQuery=memory.extraction(A,fix);
    assert(!JSON.stringify(fixQuery.messages).includes('"value"'));
    const prior=fixQuery.candidates[0].id;
    assert(!memory.complete(B,fix,suggestion('克制清楚',prior),fixQuery.candidates));
    assert(memory.complete(A,fix,suggestion('克制清楚',prior),fixQuery.candidates));
    assert(!memory.complete(A,slow,suggestion('轻盈',prior),slowQuery.candidates));
    assert.deepEqual(memory.context(A,fix,'文案标题').map(row=>row.value),['克制清楚']);
    assert.deepEqual(memory.context(A,fix,'给我一杯水'),[]);
    assert.deepEqual(memory.context(B,fix,'文案标题'),[]);
    const wrong=memory.begin(A,corrected);
    assert(!memory.complete(A,wrong,suggestion('简洁温和',prior),memory.extraction(A,wrong).candidates));
    assert.deepEqual(memory.list(A).entries.map(row=>row.value),['克制清楚']);
  } finally { store.close(); }
}));

await test('desktop service → provider: cross-thread, restart, live auth, cancel-by-no-write, delete/reset delay, restore',async()=>workspace('service',async dir=>{
  const calls=[];
  const holds=new Map();
  const model=createServer(async(req,res)=>{
    if(req.method!=='POST' || req.url!=='/v1/chat/completions') return res.writeHead(404).end();
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    let content='合成模型：已收到请求。';
    if(body.messages[0].content.includes('创作记忆候选提取器')) {
      const { currentUserText,topics }=JSON.parse(body.messages[1].content);
      const value=({[first.normalize('NFKC')]:'简洁温和',[corrected.normalize('NFKC')]:'克制清楚',[later]:'有条理',[slower]:'轻盈'})[currentUserText];
      if(holds.has(currentUserText)) await holds.get(currentUserText).promise;
      content=value?suggestion(value,topics.find(row=>row.topic==='writing-tone')?.id):'{"suggestions":[]}';
    }
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  model.listen(0,'127.0.0.1'); await once(model,'listening');
  const saved=new Map();
  let selected=A.id, denyIdentity=false;
  const callsToIdentity=[];
  const realm=A.realm;
  function makePlatform(){return createDesktopPlatform({
    vault:{ get:key=>saved.get(key),set:(key,value)=>saved.set(key,value),delete:key=>saved.delete(key) },
    cloudOrigin:realm,
    fetchImpl:async(url,init)=>{
      assert.equal(url.origin,realm);
      if(url.pathname==='/api/desktop-auth/device/start') return Response.json({deviceCode:`code-${selected}`,userCode:'ABCDEF',verificationUriComplete:`https://desktop.walangx.cn/connect?user_code=ABCDEF`});
      if(url.pathname==='/api/desktop-auth/device/token') {
        const { deviceCode }=JSON.parse(init.body); const user=deviceCode.slice(5);return Response.json({accessToken:`access-${user}`,refreshToken:`refresh-${user}`});
      }
      if(url.pathname==='/auth/me') {
        const header=new Headers(init.headers).get('Authorization'); callsToIdentity.push(header);
        if(denyIdentity) return Response.json({}, {status:403});
        return Response.json({id:header.slice('Bearer access-'.length)});
      }
      if(url.pathname==='/auth/refresh') {
        const {refreshToken}=JSON.parse(init.body);return Response.json({accessToken:`access-${refreshToken.slice(8)}`,refreshToken});
      }
      if(url.pathname==='/api/models') return Response.json({models:[]});
      if(url.pathname==='/api/function-routes') return Response.json({routes:{}});
      if(url.pathname==='/auth/logout') return Response.json({ok:true});
      throw Error(`unexpected request ${url.pathname}`);
    },
  });}
  let service, platform;
  async function launch(){platform=makePlatform();service=await startDesktopService({dataDir:dir,sessionToken:token,platform,sealSecret:x=>Buffer.from(x).toString('base64'),openSecret:x=>Buffer.from(x,'base64').toString()});}
  async function req(path,body,method=body?'POST':'GET',session=token){
    const res=await fetch(service.origin+path,{method,headers:{'x-walangx-desktop-session':session,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const response=await res.json(); return { status:res.status, body:response };
  }
  const mem=(path='',body)=>req('/api/desktop/memory'+path,body);
  const chat=(content,options={})=>req('/api/chat',{idempotencyKey:randomUUID(),sessionId:randomUUID(),creationMemory:true,stream:false,turnContext:{history:true},...options,messages:[{role:'user',content}]});
  const waitFor=async sample=>{ for(let i=0;i<100;i++){const got=await sample();if(got)return got;await new Promise(r=>setTimeout(r,20));}throw new Error('Fixture condition timed out'); };
  const findCall=text=>calls.findLast(row=>!row.messages[0].content.includes('候选提取器') && JSON.stringify(row).includes(text));
  async function logIn(){assert.equal((await req('/api/desktop/platform/start',{})).status,200);assert.equal((await req('/api/desktop/platform/poll',{})).body.account.id,selected);}
  async function list(){const response=await mem();assert.equal(response.status,200);return response.body;}
  async function setHold(text){const {promise,resolve}=Promise.withResolvers();holds.set(text,{promise,resolve});}
  const release=text=>{holds.get(text)?.resolve();holds.delete(text);};
  const assertReply=async(text,expected,notExpected)=>{
    const result=await chat(text);assert.equal(result.status,200);const captured=findCall(text);assert(captured);
    const user=captured.messages.findLast(m=>m.role==='user').content;
    if(expected) assert(user.includes(expected));
    if(notExpected) assert(!user.includes(notExpected));
    assert(!captured.messages[0].content.includes('"value"'));
    return captured;
  };
  try {
    const db=openStore(dir);
    db.write('connection','synthetic-model',{id:'synthetic-model',name:'Fixture',protocol:'openai',baseUrl:`http://127.0.0.1:${model.address().port}`,models:[{id:'stub-text',model:'stub-text',label:'Synthetic',adapter:'chat_completions',capabilities:['agent']}]});
    db.write('route','agent',{feature:'agent',candidates:[{source:'custom',modelId:'stub-text'}],default:{source:'custom',modelId:'stub-text'}});
    db.close();
    await launch();
    assert.equal((await req('/api/desktop/memory',null,'GET','wrong-synthetic')).status,403);
    assert.equal((await mem()).status,401);
    await logIn();
    denyIdentity=true;assert.equal((await mem()).status,401);denyIdentity=false;
    const initialReply = await chat(first);
    assert.equal(initialReply.status,200);
    assert.equal(initialReply.body.content,'合成模型：已收到请求。');
    const initial=await waitFor(async()=>{const state=await list();return state.entries[0]?.value==='简洁温和' && state;}).catch(error=>{
      throw new Error(`${error.message}: ${JSON.stringify(calls.map(call=>call.messages.map(message=>message.content?.slice?.(0,90))))}`);
    });
    await assertReply(requestText,'简洁温和');
    const extraction=calls.find(row=>row.messages[0].content.includes('候选提取器'));
    assert.equal(extraction.max_tokens,768);
    assert.equal(extraction.messages.length,2);
    assert.equal(extraction.tools,undefined);
    await service.close();await launch();
    assert.deepEqual(await list(),initial);
    await assertReply('写一段文案，重启后全新对话。','简洁温和');
    assert.equal((await chat(corrected)).status,200);
    const updated=await waitFor(async()=>{const state=await list();return state.entries[0]?.value==='克制清楚' && state;});
    await assertReply('写一段文案，验证纠错。','克制清楚','简洁温和');
    const extractedBefore=calls.filter(row=>row.messages[0].content.includes('候选提取器')).length;
    const emotionCall=await assertReply(noEmotion,'克制清楚');assert(JSON.stringify(emotionCall).includes('心情很糟糕'));
    assert.equal(calls.filter(row=>row.messages[0].content.includes('候选提取器')).length,extractedBefore);
    assert.deepEqual(await list(),updated);
    assert.equal((await chat('写一段文案，不连续对话。',{turnContext:{history:false}})).status,200);
    assert(!JSON.stringify(findCall('不连续对话')).includes('克制清楚'));
    assert.equal((await chat('请看合成附件。\n--- synthetic.txt ---\n'+first)).status,200);
    assert.equal(calls.filter(row=>row.messages[0].content.includes('候选提取器')).length,extractedBefore);
    const backup=(await mem('/backup',{...scopes(updated),ids:[updated.entries[0].id]})).body;
    assert.deepEqual(backup.entries.map(row=>row.value),['克制清楚']);
    await setHold(later);
    await chat(later);
    await waitFor(()=>calls.some(row=>row.messages[0].content.includes('候选提取器')&&row.messages[1].content.includes(later)));
    const deleted=(await mem('/delete',{...scopes(updated),id:updated.entries[0].id})).body;
    assert.deepEqual(deleted.entries,[]);release(later);
    await assertReply('写一段文案，删除后的新对话。',null,'克制清楚');
    assert.deepEqual((await mem('/restore-preview',{...scopes(deleted),backup})).body,{existing:0,incoming:1});
    assert.deepEqual(await list(),deleted);
    const restored=(await mem('/restore',{...scopes(deleted),backup})).body;
    await assertReply('写一段文案，恢复之后。','克制清楚','有条理');
    await setHold(slower);await chat(slower);
    await waitFor(()=>calls.some(row=>row.messages[0].content.includes('候选提取器')&&row.messages[1].content.includes(slower)));
    const reset=(await mem('/reset',scopes(restored))).body;
    release(slower);
    assert.deepEqual(reset.entries,[]);
    await assertReply('写一段文案，重置后的新对话。',null,'克制清楚');
    assert.deepEqual((await list()).entries,[]);
    const outgoingSession=platform.captureMemorySession();
    await req('/api/desktop/platform/logout',{});
    selected=B.id;await logIn();
    assert.equal(await platform.memoryAccount(outgoingSession),null);
    const other=await list();assert.deepEqual(other.entries,[]);
    assert.notEqual(other.scope,reset.scope);
    assert.equal((await mem('/restore',{...scopes(other),backup})).status,403);
    assert.equal((await mem('/reset',scopes(reset))).status,409);
    await assertReply('写一段文案，账号乙。',null,'克制清楚');
    assert.equal((await mem('/create',{...scopes(other),...manual})).status,200);
    await req('/api/desktop/platform/logout',{});selected=A.id;await logIn();
    assert.deepEqual((await list()).entries,[]);
    assert(callsToIdentity.every(header=>header===`Bearer access-${A.id}`||header===`Bearer access-${B.id}`));
  } finally {
    for(const text of [...holds.keys()]) release(text);
    if(service) await service.close();
    model.closeAllConnections();model.close();
  }
}));
