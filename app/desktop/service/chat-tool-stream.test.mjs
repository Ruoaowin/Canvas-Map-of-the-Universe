import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { setup } from './chat-tool-protocol.test.mjs';

const call=(name,args={})=>({name,args});
const raw=(...calls)=>JSON.stringify({walangx:1,calls});
const html=text=>text.replace(/[&"{}]/g,c=>({'&':'&amp;','"':'&quot;','{':'&lbrace;','}':'&rbrace;'}[c]));
const decimal=text=>text.replace(/[&"{}\[\]:,]/g,c=>`&#${c.charCodeAt(0)};`);
const withDelta=content=>({choices:[{delta:{content}}]});
const stop={choices:[{delta:{},finish_reason:'stop'}]};
const frame=e=>`data: ${typeof e==='string'?e:JSON.stringify(e)}\r\n\r\n`;
const deferred=()=>Promise.withResolvers();

async function write(res,events) {
  const bytes=Buffer.from(events.map(frame).join(''));
  for(let i=0;i<bytes.length && !res.destroyed;i+=11) {
    res.write(bytes.subarray(i,i+11));
    // Separate the bytes within a UTF-8 scalar across actual network writes.
    if(bytes[i+11]>=0x80 && bytes[i+11]<=0xbf) await delay(1);
  }
}
async function* receive(response) {
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let rest='';
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done) break;
      const lines=(rest+decoder.decode(value,{stream:true})).split('\n\n');
      rest=lines.pop();
      for(const line of lines) {
        assert.ok(line.startsWith('data: '));
        const data=line.slice(6);
        yield data==='[DONE]' ? data : JSON.parse(data);
      }
    }
    assert.equal(rest,'');
  } finally { await reader.cancel().catch(()=>{}); }
}
async function until(stream,check) {
  const timeout=AbortSignal.timeout(3500);
  const stop=deferred();
  timeout.addEventListener('abort',()=>stop.reject(Error('No safe text reached the consumer while the provider was gated')),{once:true});
  try {
    while(true) {
      const {value,done}=await Promise.race([stream.next(),stop.promise]);
      if(done) assert.fail('SSE ended before the expected event');
      if(check(value)) return value;
    }
  } finally { stop.resolve(); }
}

// Kept free of scanner imports so this gated fixture can also prove that the old
// candidate never emits the first safe sentence while the upstream is still open.
test('gated HTTP SSE delivers safe text before tool dispatch, then resumes and reconciles a terminal snapshot',async t=>{
  const {answers,modelCalls,mediaCalls,open,api,path,settled}=await setup(t);
  const releaseRead=deferred(), releaseWrite=deferred();
  let firstEnded=false, secondEnded=false;
  const firstText='先核对资料。🙂';
  const firstBlock=html(raw(call('read_context'),call('read_tools')));
  const firstSuffix='读前说明。';
  const secondText='准备图像。';
  const blockA=decimal(raw(call('generate_image',{prompt:'合成 A'})));
  const blockB=html(raw(call('generate_image',{prompt:'合成 B'})));
  const secondSuffix='请核对 &amp; 确认。';
  answers.push(async res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    await write(res,[withDelta('先核对'),withDelta('资料。'),withDelta('\ud83d'),withDelta('\ude42'),...firstBlock.split('').map(withDelta)]);
    await releaseRead.promise;
    firstEnded=true;
    await write(res,[{choices:[{message:{content:firstText+firstBlock+firstSuffix},finish_reason:'stop'}]},withDelta(firstBlock),'[DONE]',withDelta(firstBlock)]);
    res.end();
  },async res=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    await write(res,[withDelta(secondText),...blockA.split('').map(withDelta),...blockB.split('').map(withDelta)]);
    await releaseWrite.promise;
    secondEnded=true;
    await write(res,[withDelta(secondSuffix),stop,withDelta(blockB),'[DONE]','[DONE]']);
    res.end();
  });
  const seen=[];
  const stream=receive(await open({idempotencyKey:'gate-test',turnContext:{earlier:[{role:'user',text:'真实 dispatcher 的合成选区'}]}}));
  const body=()=>seen.map(e=>e?.content || '').join('');
  const record=e=>{
    seen.push(e);
    if(e?.content) assert.doesNotMatch(e.content,/walangx|read_context|read_tools|generate_image|&lbrace;|&quot;|&#123;/);
  };
  try {
    await until(stream,e=>{ record(e); return body()===firstText; });
    assert.equal(firstEnded,false);
    assert.equal(modelCalls.length,1);
    assert.equal(mediaCalls.length,0);
    releaseRead.resolve();
    await until(stream,e=>{ record(e); return body()===`${firstText}${firstSuffix}\n${secondText}`; });
    assert.equal(firstEnded,true);
    assert.equal(secondEnded,false);
    assert.equal(modelCalls.length,2);
    const observation=JSON.parse(modelCalls[1].messages.at(-1).content).observations;
    assert.deepEqual(observation.map(x=>x.name),['read_context','read_tools']);
    assert.equal(observation[0].result.earlier[0].text,'真实 dispatcher 的合成选区');
    assert.ok(!seen.some(e=>e?._customApiTask));
    releaseWrite.resolve();
    for await(const e of stream) record(e);
  } finally { releaseRead.resolve(); releaseWrite.resolve(); await stream.return(); }
  const cards=seen.flatMap(e=>e?._customApiTask?[e._customApiTask]:[]);
  assert.deepEqual(cards.map(c=>[c.prompt,c.status]),[['合成 A','confirmation_required'],['合成 B','confirmation_required']]);
  assert.notEqual(cards[0].id,cards[1].id);
  assert.match(body(),new RegExp(`^${firstText}${firstSuffix}\n${secondText}${secondSuffix}\n已准备 2 个任务`));
  assert.equal(seen.filter(e=>e==='[DONE]').length,1);
  assert.equal(mediaCalls.length,0);
  await Promise.all([api('POST',path(cards[1].id)+'/confirm'),api('POST',path(cards[1].id)+'/confirm')]);
  assert.equal((await settled(cards[1].id)).status,'completed');
  assert.deepEqual(mediaCalls.map(x=>x.body.prompt),['合成 B']);
  assert.equal((await api('GET',path(cards[0].id))).task.status,'confirmation_required');
});

test('gated cancellation does not dispatch a complete buffered escaped tool call',async t=>{
  const {answers,modelCalls,mediaCalls,open,ask}=await setup(t);
  const resume=deferred(), upstreamClosed=deferred();
  const abort=new AbortController();
  const idempotencyKey='cancel-gate';
  answers.push(async res=>{
    res.once('close',upstreamClosed.resolve);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    await write(res,[withDelta('取消前正文。'),...html(raw(call('read_tools'))).split('').map(withDelta)]);
    await resume.promise;
    if(!res.destroyed) { await write(res,[stop,'[DONE]']); res.end(); }
  });
  const stream=receive(await open({idempotencyKey},abort.signal));
  try {
    await until(stream,e=>e?.content==='取消前正文。');
    abort.abort();
    await Promise.race([upstreamClosed.promise,delay(3500).then(()=>{throw Error('upstream not cancelled');})]);
  } finally { resume.resolve(); await stream.return(); }
  await ask({idempotencyKey},409);
  assert.equal(modelCalls.length,1);
  assert.equal(mediaCalls.length,0);
});

test('provider max-length termination is not a completed turn, even before DONE',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  answers.push({events:[withDelta('截断前的正文。'+html(raw(call('read_tools')))),
    {choices:[{delta:{},finish_reason:'length'}]},'[DONE]']});
  const {events}=await ask({stream:true});
  assert.equal(events.map(e=>e.content || '').join(''),'截断前的正文。');
  assert.equal(events.at(-1).code,'CUSTOM_API_STREAM_INTERRUPTED');
  assert.equal(modelCalls.length,1);
  assert.equal(mediaCalls.length,0);
});

test('a rewritten terminal snapshot does not replay displayed text or dispatch its tentative tool call',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  answers.push({events:[withDelta('先发的正文。'),{choices:[{message:{content:'终止快照替换。'+html(raw(call('read_tools')))},finish_reason:'stop'}]},'[DONE]']});
  const {events}=await ask({stream:true});
  assert.equal(events.map(e=>e.content || '').join(''),'先发的正文。');
  assert.equal(events.at(-1).code,'CUSTOM_API_STREAM_INVALID');
  assert.equal(modelCalls.length,1);
  assert.equal(mediaCalls.length,0);
});

test('native read rounds keep IDs and never display their speculative tool preamble',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t,{native:true});
  const item=(id,name)=>({id,type:'function',function:{name,arguments:'{}'}});
  const nativeRead=item('native-read-first','read_context');
  const nativeTools=item('native-read-next','read_tools');
  answers.push({events:[withDelta('不能提前显示1'),{choices:[{delta:{tool_calls:[{index:0,...nativeRead}]}}]},
    {choices:[{message:{content:'不能提前显示1',tool_calls:[nativeRead]},finish_reason:'tool_calls'}]},'[DONE]']},
  {events:[withDelta('不能提前显示2'),{choices:[{message:{tool_calls:[nativeTools]},finish_reason:'tool_calls'}]},'[DONE]']},
  {events:[withDelta('最终原生'),{choices:[{message:{content:'最终原生答案。'},finish_reason:'stop'}]},'[DONE]']});
  const {events}=await ask({stream:true,turnContext:{earlier:[{role:'user',text:'原生回环资料'}]}});
  assert.equal(events.map(e=>e.content || '').join(''),'最终原生答案。');
  assert.equal(modelCalls.length,3);
  assert.deepEqual(modelCalls[2].messages.filter(x=>x.role==='tool').map(x=>x.tool_call_id),['native-read-first','native-read-next']);
  assert.equal(mediaCalls.length,0);
});

test('plain/code examples and deeper escapes split across SSE remain literal; standalone raw still dispatches only at completion',async t=>{
  const {answers,modelCalls,mediaCalls,ask}=await setup(t);
  const example=html(raw(call('generate_image',{prompt:'只作示例'})));
  const double=example.replaceAll('&','&amp;');
  const variants=['普通文字 &amp; &#x4e2d; 与 HTML &lt;b&gt;。',`“摘录 ${example}”`,`请看 \`${example}\`。`,
    `说明\r\n\`\`\`json\r\n${example}\r\n\`\`\`\r\n结束`, `&lt;pre&gt;${example}&lt;/pre&gt;`,
    `前${double}后`, `前${example.replace(/&rbrace;$/,'&amp;rbrace;')}后`, `普通示例 ${raw(call('read_tools'))}。`];
  for(const text of variants) {
    answers.push({events:[...text.split('').map(withDelta),stop,'[DONE]']});
    const {events}=await ask({stream:true});
    assert.equal(events.map(e=>e.content || '').join(''),text);
    assert.ok(events.every(e=>!e._customApiTask));
  }
  const rawBlock=raw(call('generate_image',{prompt:'仅待确认'}));
  answers.push({events:[...rawBlock.split('').map(withDelta),stop,'[DONE]',withDelta(rawBlock)]});
  const {events}=await ask({stream:true});
  assert.equal(events.filter(e=>e._customApiTask).length,1);
  assert.match(events.map(e=>e.content || '').join(''),/^已准备 1 个任务/);
  assert.equal(modelCalls.length,variants.length+1);
  assert.equal(mediaCalls.length,0);
});

test('all character boundaries yield the same safe prefix, final prose, and calls',async()=>{
  const { createTextToolScanner,parseTextToolReply }=await import('./chat-tool-protocol.js');
  const before='首段“引用跨片”🙂 &amp; ';
  const quoted='「示例 '+html(raw(call('read_tools')))+'」';
  const calls=[call('read_context'),call('read_tools')];
  const payload=before+html(raw(calls[0]))+'\n'+quoted+decimal(raw(calls[1]))+'尾。';
  const expected={content:before+'\n'+quoted+'尾。',calls};
  assert.deepEqual(parseTextToolReply(payload),expected);
  for(let split=0;split<=payload.length;split++) {
    const scanner=createTextToolScanner();
    const prefix=scanner.push(payload.slice(0,split));
    assert.ok(expected.content.startsWith(prefix),`split ${split}: ${prefix}`);
    const suffix=scanner.push(payload.slice(split));
    const end=scanner.finish();
    assert.deepEqual({content:prefix+suffix+end.content,calls:end.calls},expected,`split ${split}`);
  }
  const scanner=createTextToolScanner();
  assert.equal(scanner.push('正文 {普通括号里的说明'),'正文 {普通括号里的说明');
  const code='普通对象 '+JSON.stringify({example:JSON.parse(raw(call('read_tools')))});
  assert.deepEqual(parseTextToolReply(code),{content:code,calls:[]});
});
