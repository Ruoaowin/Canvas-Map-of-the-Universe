import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';
import { openStore, openAssets, desktopError } from './store.js';
import { sourceBook } from './chat-agent.js';
import { compileImageBatch } from './batch-image-plan.js';
import { createImageBatchService } from './batch-image-service.js';
import { createTaskService } from './tasks.js';
import { createUpstream } from './upstream.js';

const SHA = bytes => createHash('sha256').update(bytes).digest('hex');
const signal = new AbortController().signal;
const scope = { project:'batch-project', session:'batch-session', thread:'' };
const token = 'fixture-session-for-isolated-desktop';
const mockOrigin = 'http://127.0.0.1:17351';
const postpone = ms => new Promise(resolve => setTimeout(resolve, ms));
const png = (r,g,b) => sharp({ create:{width:8,height:8,channels:3,background:{r,g,b}} }).png().toBuffer();
const makeEvidence = async (name, value) => {
  const dir = process.env.BATCH_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive:true });
  await writeFile(join(dir, name), JSON.stringify(value, null, 2) + '\n');
};
function authority() {
  let current = '', generation = 0, unavailable = false;
  function change(account, unhealthy = false) { current = account; unavailable = unhealthy; generation++; }
  async function resolveAgentAccount() {
    if (unavailable) throw desktopError('fixture: account verification unavailable','DESKTOP_AGENT_ACCOUNT_UNAVAILABLE',503);
    const account = current, epoch = generation;
    return { account, assertCurrent() {
      if (current !== account || generation !== epoch || unavailable) throw desktopError('fixture: account changed','DESKTOP_AGENT_ACCOUNT_CHANGED',409);
    } };
  }
  return { change, resolveAgentAccount };
}
const observation = (source, role, styleKey, colorKey, label) => ({source,role,styleKey,colorKey,label,evidence:`fixture sight observation for ${styleKey}/${colorKey}/${role}`});
const target = (source, targetKey, title, prompt, sources, count = 1) => ({source,targetKey,title,prompt,sources,count});
const twoColor = () => ({ requestedCount:8,
  observations:[observation(1,'subject','拼接衫','珊瑚红','珊瑚红'),observation(2,'subject','拼接衫','海军蓝','海军蓝')],
  targets:[1,2].flatMap((source, color) => [ ['hero','白底主图','正面整件平铺于纯白背景'], ['collar','领口','只拍领口和针线细节'],
    ['body-seam','衣身拼接','近拍衣身拼接的走线和面料交界'], ['cuff-hem','袖口下摆','聚焦袖口与下摆的收边'] ]
    .map(([key,title,direction]) => target(source,key,title,`${color ? '海军蓝' : '珊瑚红'}拼接衫：${direction}，保持原配色`,[source]))) });
const fiveAsset = () => ({ requestedProductCount:3, requestedCount:8,
  observations:[observation(1,'subject','罗纹衫','红','红色罗纹衫'), observation(2,'subject','罗纹衫','红','红色罗纹衫侧视'),
    observation(3,'detail','罗纹衫','红','红色针脚近照'),observation(4,'subject','罗纹衫','蓝','蓝色罗纹衫'),observation(5,'subject','缝线衫','米','米色缝线衫')],
  targets:[target(1,'hero','白底主图','红衣白底',[1],2),target(1,'seam','针脚近照','红衣针脚，[近照, 主体]',[3,1]),
    target(2,'hem','下摆','红衣下摆',[2]),target(4,'hero','白底主图','蓝衣白底',[4]),target(4,'hem','下摆','蓝衣下摆',[4]),
    target(5,'hero','白底主图','米衣白底',[5]),target(5,'collar','领口','米衣领口',[5])] });

async function makeFiles() {
  return Promise.all([['220.png', [235,60,45]], ['221.png', [15,55,154]], ['另一个视角.png',[242,87,64]], ['针脚近照.png',[206,34,24]], ['第三款.png',[210,199,148]]]
    .map(async ([name,rgb]) => { const bytes = await png(...rgb); return { name,rgb,bytes,sha256:SHA(bytes) }; }));
}
function mockOutbound(t, { decision, newFail = [], beforeGeneration, afterGeneration } = {}) {
  const realFetch = globalThis.fetch, wires = [], finishes = [], chats = [];
  let appOrigin, generationCount = 0, peak = 0, inFlight = 0;
  const output = new Map();
  globalThis.fetch = async (url, init) => {
    const address = new URL(url);
    if (address.origin === appOrigin) return realFetch(url,init);
    assert.equal(address.origin, mockOrigin, `Blocked any non-fixture network: ${address.origin}`);
    if (address.pathname === '/v1/chat/completions') {
      const chat = JSON.parse(init.body); chats.push(chat);
      const answer = decision(chat);
      const call = { id:'fixture-call',type:'function',function:{ name:answer.name, arguments:JSON.stringify(answer.args) } };
      return Response.json({choices:[{message:{content:'',tool_calls:[call]},finish_reason:'tool_calls'}]});
    }
    assert.ok(['/v1/images/edits','/v1/images/generations'].includes(address.pathname),address.pathname);
    const request = new Request(address, init);
    const refs = [], body = address.pathname.endsWith('/edits') ? await request.formData() : await request.json();
    const fields = body instanceof FormData ? Object.fromEntries([...body].filter(([name])=>name !== 'image[]')) : body;
    if (body instanceof FormData) for (const [index,file] of body.getAll('image[]').entries()) {
      refs.push({ order:index+1, wireField:'image[]', filename:file.name, mime:file.type, sha256:SHA(Buffer.from(await file.arrayBuffer())) });
    }
    const row = { sequence:++generationCount, requestId:request.headers.get('idempotency-key'), path:address.pathname, prompt:fields.prompt, candidateCount:Number(fields.n), refs };
    wires.push(row); inFlight++; peak=Math.max(peak,inFlight);
    try {
      await beforeGeneration?.(row);
      await postpone((5 - (row.sequence % 4)) * 9);
      if (newFail.includes(row.sequence)) { row.httpStatus=422; return Response.json({error:{message:'fixture provider rejected item'}},{status:422}); }
      const result=[];
      for (let i=0;i<row.candidateCount;i++) {
        const bytes = await png((row.sequence*17+i)%256,(row.sequence*29+i)%256,115);
        result.push({b64_json:bytes.toString('base64')});
        output.set(`${row.requestId}/${i+1}`,SHA(bytes));
      }
      row.httpStatus=200;
      return Response.json({data:result});
    } finally { finishes.push(row.sequence); inFlight--; await afterGeneration?.(row); }
  };
  t.after(() => { globalThis.fetch = realFetch; });
  return { wires, finishes, chats, output, setAppOrigin: value => { appOrigin=value; }, inFlight:()=>inFlight, peak:()=>peak };
}

async function serviceFixture(t, { account, mock, assets, root = 'verified-root', dataDir: existingDir } = {}) {
  const base = process.env.BATCH_TEST_TMP || join(import.meta.dirname, '..', '..', 'node_modules', '.cache');
  await mkdir(base,{recursive:true});
  const dataDir = existingDir || await mkdtemp(join(base, '.batch-fixture-'));
  const binding = { references:[], root, continued:false, error:null, beforeResolve:null };
  const registered = [];
  const service = await startDesktopService({dataDir, sessionToken:token, sealSecret:String, openSecret:String,
    platform:{ status:async()=>({connected:false,account:null}), captureAttachmentAccount:account.resolveAgentAccount,
      request(){assert.fail('Real platform request forbidden');} },
    recordCreativeTask: id => registered.push(id),
    agentImageContracts:{resolveAgentAccount:account.resolveAgentAccount, async resolveAgentTurnImages() {
      await binding.beforeResolve?.();
      if (binding.error) throw binding.error;
      return { references:binding.references, continued:binding.continued, ...(binding.root ? {taskId:binding.root} : {}) };
    }},
  });
  mock.setAppOrigin(service.origin);
  t.after(async () => { await service.close(); });
  const req = async (path, body, method = body === undefined ? 'GET' : 'POST', expected = 200) => {
    const response = await fetch(service.origin + path,{method, headers:{'x-walangx-desktop-session':token,'Content-Type':'application/json'},
      body:body === undefined ? undefined : JSON.stringify(body)});
    const payload = await response.json(); assert.equal(response.status,expected,JSON.stringify(payload)); return payload;
  };
  await req('/api/desktop/connections/batch-fixture', { baseUrl:mockOrigin, protocol:'openai', models:[
    {id:'fixture-vision', model:'fixture-vision', adapter:'chat_completions', capabilities:['agent','vision'], tools:true},
    {id:'fixture-image', model:'fixture-image', adapter:'openai-images', capabilities:['text-to-image','image-to-image']},
  ]}, 'PUT');
  for (const feature of ['vision','agent','text-to-image','image-to-image']) {
    const candidate={source:'custom',modelId:['vision','agent'].includes(feature)?'fixture-vision':'fixture-image'};
    await req(`/api/desktop/routes/${feature}`,{ candidates:[candidate], default:candidate },'PUT');
  }
  const upload = async file => (await req('/api/canvas/images',{images:[{name:file.name,mime:'image/png',base64:file.bytes.toString('base64')}]})).items[0];
  const entries = await Promise.all((assets || []).map(async file => ({...file, ...await upload(file)})));
  binding.references = entries.map(file => ({assetId:file.id,expectedOriginalSha256:file.sha256}));
  const chat = (expected=200, options={}) => req('/api/chat', {stream:false,sessionId:scope.session,idempotencyKey:randomUUID(),
    turnContext:{ projectId:scope.project, taskAttachments:{projectId:scope.project,thread:'',messageId:'server-verified-turn'} },
    messages:[{role:'user',content:'合成测试委托'}], ...options}, 'POST', expected);
  const basePath = id => `/api/desktop/image-batches/${id}`;
  const status = async batch => (await req(`${basePath(batch.batchProposalId)}?${new URLSearchParams(scope)}`)).batch;
  const wait = async (batch, until = value => value.status !== 'running') => {
    for (let count=0;count<150;count++) { const current=await status(batch); if (until(current)) return current; await postpone(15); }
    assert.fail('batch did not settle');
  };
  const mutate = (batch,action,body={},expected=200) => req(`${basePath(batch.batchProposalId)}/${action}`,{scope,...body},'POST',expected);
  return { service, req, chat, entries, binding, basePath, status, wait, mutate, registered, dataDir };
}

const call = (name,args) => ({name,args});

test('eight independent color/target requests: total card, out-of-order partial success and isolated retry at actual multipart boundary', async t => {
  const account = authority();
  const spec = twoColor();
  const mock = mockOutbound(t,{decision:()=>call('generate_image_batch',spec),newFail:[2,6]});
  const fixture = await serviceFixture(t,{account,mock,assets:(await makeFiles()).slice(0,2)});
  const response = await fetch(fixture.service.origin + '/api/chat', { method:'POST', headers:{'x-walangx-desktop-session':token,'Content-Type':'application/json'},
    body:JSON.stringify({sessionId:scope.session,idempotencyKey:randomUUID(),turnContext:{taskAttachments:{projectId:scope.project,messageId:'server-verified-turn'}},
      messages:[{role:'user',content:'两配色分别做四个目标'}]}) });
  const events = (await response.text()).split('\n').filter(line=>line.startsWith('data: {')).map(line=>JSON.parse(line.slice(6)));
  const batchEvents = events.filter(event=>event._agentBatch);
  assert.equal(batchEvents.length,1); assert.ok(!events.some(event=>event._customApiTask));
  const batch = batchEvents[0]._agentBatch;
  assert.equal(batch.recognizedCount,2); assert.equal(batch.confirmedTargetCount,8); assert.equal(batch.status,'confirmation_required');
  assert.equal(mock.wires.length,0);
  assert.equal(fixture.registered.filter(id=>!id.startsWith('agent-')).length,0); // The only callback is an isolated mocked chat receipt.
  const first = batch.items[0];
  assert.equal((await fixture.req(`/api/desktop/tasks/${first.taskId}/confirm`,{},'POST',409)).code,'DESKTOP_BATCH_REQUIRED');
  assert.equal((await fixture.req(`/api/desktop/tasks/${first.taskId}`,undefined,'GET',409)).code,'DESKTOP_BATCH_REQUIRED');
  assert.equal(mock.wires.length,0);
  await Promise.all(Array.from({length:4},()=>fixture.mutate(batch,'confirm')));
  const firstState = await fixture.wait(batch);
  await fixture.mutate(batch,'confirm');
  assert.equal(firstState.status,'partial'); assert.equal(firstState.completed,6); assert.equal(firstState.failed,2);
  assert.equal(mock.wires.length,8); assert.equal(mock.peak(),4);
  assert.notDeepEqual(mock.finishes, [1,2,3,4,5,6,7,8]);
  const firstOrder = mock.finishes.slice();
  const oldFailures = firstState.items.filter(item=>item.status==='failed');
  const [retry, untouched] = oldFailures;
  const retryCall = {targetId:retry.targetId,attempt:retry.attempt};
  await Promise.all([fixture.mutate(batch,'retry',retryCall),fixture.mutate(batch,'retry',retryCall)]);
  const afterRetry = await fixture.wait(batch);
  await fixture.mutate(batch,'retry',retryCall); // delayed replay of original action
  assert.equal(afterRetry.completed,7); assert.equal(afterRetry.failed,1);
  assert.equal(mock.wires.length,9);
  assert.deepEqual(afterRetry.items.find(item=>item.targetId===untouched.targetId),untouched);
  for (const item of firstState.items.filter(item=>item.status==='completed')) assert.deepEqual(afterRetry.items.find(row=>row.targetId===item.targetId),item);
  const retried = afterRetry.items.find(item=>item.targetId===retry.targetId);
  assert.equal(retried.taskId,retry.taskId); assert.equal(retried.attempt,2); assert.equal(retried.outputs[0].id,`${retried.taskId}-output-1`);
  const firstWire=mock.wires.find(row=>row.requestId===retry.requestId), secondWire=mock.wires.at(-1);
  for (const key of ['path','prompt','candidateCount','refs']) assert.deepEqual(secondWire[key],firstWire[key]);
  assert.notEqual(firstWire.requestId,secondWire.requestId);
  // Explicitly retry the other failed row only after the first snapshot; proves eight separate physical files.
  await fixture.mutate(batch,'retry',{targetId:untouched.targetId,attempt:untouched.attempt});
  const done = await fixture.wait(batch);
  assert.equal(done.status,'completed'); assert.equal(done.items.length,8); assert.equal(mock.wires.length,10);
  assert.equal(new Set(done.items.map(item=>item.outputs[0].id)).size,8);
  assert.equal(new Set(done.items.map(item=>item.outputs[0].sha256)).size,8);
  const last = [];
  for (const item of done.items) {
    const reqs = mock.wires.filter(wire=>wire.requestId===item.taskId || wire.requestId.startsWith(`${item.taskId}-attempt-`));
    const expected = spec.targets.find(row=>row.prompt===item.prompt);
    for (const wire of reqs) {
      assert.equal(wire.prompt,item.prompt); assert.equal(wire.candidateCount,1);
      assert.deepEqual(wire.refs.map(x=>x.sha256),expected.sources.map(n=>fixture.entries[n-1].sha256));
    }
    assert.equal(item.outputs[0].sha256,mock.output.get(`${item.requestId}/1`));
    const response = await fetch(fixture.service.origin + item.outputs[0].url,{headers:{'x-walangx-desktop-session':token}});
    assert.equal(response.status,200); assert.equal(SHA(Buffer.from(await response.arrayBuffer())),item.outputs[0].sha256);
    last.push({targetId:item.targetId,taskId:item.taskId,target:item.title,purpose:item.purpose,color:item.colorKey,prompt:item.prompt,candidateCount:item.count,
      binding:item.bindings, requests:reqs, output:{id:item.outputs[0].id, filename:item.outputs[0].name, physicalContentKey:item.outputs[0].sha256}});
  }
  await makeEvidence('two-color-eight-targets.json',{fixture:fixture.entries.map(({id,name,rgb,sha256})=>({id,name,rgb,sha256})),
    noExternalTraffic:true, zeroBeforeConfirm:true, initialCompletionOrder:firstOrder, concurrencyPeak:mock.peak(),
    afterFirstPass:{status:firstState.status,completed:6,failedTargetIds:oldFailures.map(x=>x.targetId)},
    afterSelectedRetry:{completed:7,retriedTargetId:retry.targetId,otherFailureUnchanged:untouched.targetId}, tasks:last});
});

test('three identities from five verified originals; missing eighth is a Task 4 range choice, never an execution credential', async t => {
  const spec = fiveAsset(), files = await makeFiles();
  const ordered = [files[0],files[2],files[3],files[1],files[4]];
  const base = process.env.BATCH_TEST_TMP || join(import.meta.dirname, '..', '..', 'node_modules', '.cache');
  await mkdir(base,{recursive:true});
  const dataDir = await mkdtemp(join(base,'.batch-plan-'));
  const store = openStore(dataDir), assets = openAssets(dataDir,store);
  t.after(async()=>{store.close(); await rm(dataDir,{recursive:true,force:true});});
  const account = authority();
  const mock = mockOutbound(t);
  const route = {source:'custom',modelId:'plan-image',model:{model:'plan-image',adapter:'openai-images'},connection:{baseUrl:mockOrigin,protocol:'openai'}};
  const upstream = createUpstream({assets,store,credentials:{get:async()=>''}});
  const tasks = createTaskService({store,assets,models:{select:async()=>route},upstream});
  t.after(()=>tasks.close());
  const batches = createImageBatchService({store,tasks,resolveAccount:account.resolveAgentAccount});
  const saved = await Promise.all(ordered.map(file=>assets.save({...file,mime:'image/png'})));
  const refs = saved.map(file=>({assetId:file.id,expectedOriginalSha256:file.sha256}));
  const body = {sessionId:scope.session};
  const book = sourceBook(body,refs,{tasks,assets,store,scopedImages:{}});
  const plan = compileImageBatch(spec,book,body);
  assert.equal(plan.recognizedCount,3); assert.equal(plan.requestedProductCount,3); assert.equal(plan.missingProductCount,0);
  assert.equal(plan.confirmedTargetCount,7); assert.equal(plan.missingCount,1); assert.deepEqual(plan.uncertain,[]);
  assert.deepEqual(plan.products[0].sourceNumbers,[1,2,3]);
  assert.deepEqual(plan.rows.find(row=>row.purpose==='seam').bindings.map(row=>row.role),['detail','subject']);
  assert.equal(plan.rows[0].count,2);
  const cross = structuredClone(spec);
  cross.targets[1].sources=[3,4];
  assert.ok(compileImageBatch(cross,book,body).uncertain.some(row=>row.key==='target-2'));
  const ambiguous = structuredClone(spec);
  ambiguous.observations[2].role='uncertain';
  assert.equal(compileImageBatch(ambiguous,book,body).confirmedTargetCount,6);
  assert.ok(compileImageBatch(ambiguous,book,body).uncertain.some(row=>row.key==='source-3'));
  const turn=batches.startTurn(scope,'five-root',await batches.authorize());
  const {pending,batch} = await batches.stage(turn,plan,signal);
  assert.ok(!batch); assert.equal(pending.missingCount,1); assert.equal(store.list('task').length,0);
  assert.equal(mock.wires.length,0);
  const choose={scope:{...scope,account:''}, taskId:'five-root',pendingPlanId:pending.pendingPlanId,clarificationProposalId:'fixture-explicit-choice'};
  await assert.rejects(batches.confirm(pending.pendingPlanId,scope),{code:'DESKTOP_BATCH_MISSING'});
  account.change('another-account');
  await assert.rejects(batches.prepareKnown(choose,signal),{code:'DESKTOP_AGENT_ACCOUNT_CHANGED'});
  account.change('');
  const proposal = await batches.prepareKnown(choose,signal); // Internal Task 4 seam; no public route.
  assert.notEqual(proposal.batchProposalId,pending.pendingPlanId); assert.equal(proposal.confirmedTargetCount,7);
  assert.equal(proposal.status,'confirmation_required'); assert.equal(mock.wires.length,0);
  await assert.rejects(batches.prepareKnown(choose,signal),{code:'DESKTOP_BATCH_STALE'});
  await Promise.all([batches.confirm(proposal.batchProposalId,scope),batches.confirm(proposal.batchProposalId,scope)]);
  await batches.close();
  const result = await batches.status(proposal.batchProposalId,scope);
  assert.equal(result.completed,7); assert.equal(mock.wires.length,7);
  const seam=result.items.find(item=>item.purpose==='seam');
  const seamWire=mock.wires.find(wire=>wire.requestId===seam.taskId);
  assert.deepEqual(seamWire.refs.map(row=>row.sha256),[ordered[2].sha256,ordered[0].sha256]);
  const candidates=result.items.find(row=>row.count===2);
  assert.equal(candidates.outputs.length,2); assert.equal(mock.wires.find(row=>row.requestId===candidates.requestId).candidateCount,2);
  assert.equal(new Set(candidates.outputs.map(out=>out.id)).size,2);
  await makeEvidence('five-assets-three-identities.json',{materials:ordered.map(({name,sha256,rgb})=>({name,sha256,rgb})),
    requested:pending.requestedCount, recognized:pending.recognizedCount, confirmed:proposal.confirmedTargetCount, missing:pending.missingCount,
    pendingPlanId:pending.pendingPlanId,batchProposalId:proposal.batchProposalId, fixtureExplicitRange:choose.clarificationProposalId,
    crossColorRejected:true, ambiguousDetailClarification:true, candidateOutputs:candidates.outputs.map(x=>x.id), sameColorOrderedReferences:seamWire.refs,
    capturedTargets:result.items.map(item=>({targetId:item.targetId,taskId:item.taskId,target:item.title,color:item.colorKey,bindings:item.bindings,
      request:mock.wires.find(row=>row.requestId===item.requestId),outputs:item.outputs.map(out=>({id:out.id,digest:out.sha256}))}))});
});

test('known attachment anchor, generation-scoped account fence, and legacy single or same-target candidate requests', async t => {
  const account=authority();
  let release, sent = 0;
  const gate = new Promise(resolve=>{release=resolve;});
  let outboundMode='batch';
  const spec = twoColor();
  const mock = mockOutbound(t, {decision:()=>outboundMode==='batch'?call('generate_image_batch',spec):call('generate_image',{prompt:`旧路径 ${outboundMode}`,sources:[1],count:outboundMode==='single'?1:3}),
    async beforeGeneration() { if (++sent<=4 && outboundMode==='batch') await gate; }});
  t.after(release);
  account.change('account-A');
  const fixture=await serviceFixture(t,{account,mock,assets:(await makeFiles()).slice(0,2)});
  const initial = (await fixture.chat()).batch;
  fixture.binding.beforeResolve=()=>{ account.change('account-B'); account.change('account-A'); };
  assert.equal((await fixture.chat(409)).code,'DESKTOP_AGENT_ACCOUNT_CHANGED');
  fixture.binding.beforeResolve=null;
  fixture.binding.continued=true; // No new attachment; trusted resolver provides only original scope root and its originals.
  const sustained = (await fixture.chat()).batch;
  assert.ok(sustained.batchProposalId!==initial.batchProposalId);
  assert.equal((await fixture.mutate(initial,'confirm',{},409)).code,'DESKTOP_BATCH_STALE');
  fixture.binding.root='explicit-new-root';
  const replacement = (await fixture.chat()).batch;
  assert.equal((await fixture.mutate(sustained,'confirm',{},409)).code,'DESKTOP_BATCH_STALE');
  account.change('account-B');
  assert.equal((await fixture.mutate(replacement,'confirm',{},409)).code,'DESKTOP_AGENT_ACCOUNT_CHANGED');
  assert.equal((await fixture.req(`${fixture.basePath(replacement.batchProposalId)}?${new URLSearchParams(scope)}`,undefined,'GET',409)).code,'DESKTOP_AGENT_ACCOUNT_CHANGED');
  assert.equal((await fixture.mutate(replacement,'retry',{targetId:replacement.items[0].targetId,attempt:1},409)).code,'DESKTOP_AGENT_ACCOUNT_CHANGED');
  account.change('account-A',true);
  assert.equal((await fixture.mutate(replacement,'confirm',{},503)).code,'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE');
  account.change('account-A');
  assert.equal((await fixture.mutate(replacement,'confirm',{scope:{...scope,project:'other-project'}},409)).code,'DESKTOP_BATCH_SCOPE');
  assert.equal(mock.wires.length,0);
  // Source removal after drafting must prevent any part of that batch from starting.
  const staleFile=fixture.entries[0];
  await fixture.req(`/api/canvas/images/${staleFile.id}`,undefined,'DELETE');
  assert.equal((await fixture.mutate(replacement,'confirm',{},409)).code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  assert.equal(mock.wires.length,0);
  const replacementFile = (await fixture.req('/api/canvas/images',{images:[{name:staleFile.name,base64:staleFile.bytes.toString('base64'),mime:'image/png'}]})).items[0];
  fixture.binding.references[0]={assetId:replacementFile.id,expectedOriginalSha256:staleFile.sha256};
  const next = (await fixture.chat()).batch;
  assert.equal((await fixture.mutate(next,'confirm')).batch.status,'running');
  while (mock.wires.length<4) await postpone(5);
  account.change('account-B'); account.change('account-A'); release();
  const changed=await fixture.wait(next);
  assert.equal(changed.failed,8); assert.equal(mock.wires.length,4); assert.equal(changed.completed,0);
  assert.ok(changed.items.every(row=>row.error.code==='DESKTOP_AGENT_ACCOUNT_CHANGED'));
  fixture.binding.error=desktopError('fixture: originals unresolved','DESKTOP_AGENT_ORIGINAL_UNAVAILABLE',409);
  assert.equal((await fixture.chat(409)).code,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE');
  fixture.binding.error=null;
  fixture.binding.root=null;
  const unbound = await fixture.chat(200,{previousImageTaskId:'verified-root',taskId:'explicit-new-root'});
  assert.ok(!unbound.batch);
  assert.equal(mock.wires.length,4);
  assert.ok(!mock.chats.at(-1).tools.some(row=>row.function.name==='generate_image_batch'));
  fixture.binding.root='explicit-new-root';
  for (const [mode,count] of [['single',1],['candidates',3]]) {
    outboundMode=mode;
    const result=await fixture.chat(); assert.ok(!result.batch); assert.equal(result.tasks.length,1); assert.equal(result.tasks[0].parameters.count,count);
    const id=result.tasks[0].id;
    await fixture.req(`/api/desktop/tasks/${id}/confirm`,{});
    let task;
    for (let i=0;i<60;i++) { task=(await fixture.req(`/api/desktop/tasks/${id}`)).task; if (task.status==='completed') break; await postpone(15); }
    assert.equal(task.status,'completed'); assert.equal(task.outputs.length,count); assert.equal(mock.wires.at(-1).candidateCount,count);
  }
  await makeEvidence('scope-and-legacy.json',{scopeGuardFixture:'same resolveAgentAccount contract; no production OAuth exercised',
    sameRootContinuation:true,newVerifiedRootInvalidatesOldCard:true,crossAccountStatusConfirmRetryRejected:true,unknownRejected:true,scopeMismatchRejected:true,
    deletedOriginalNoOutbound:true,unresolvedAndUntrustedAnchorNoBatch:true, A_to_B_to_A:{alreadyInFlight:4,queuedNotSent:4,failed:changed.failed,saved:changed.completed},
    legacy:mock.wires.slice(-2)});
});

test('same verified account can confirm a stored proposal after a cold service restart', async t => {
  const account=authority();
  account.change('persisted-account');
  const mock=mockOutbound(t,{decision:()=>call('generate_image_batch',twoColor())});
  const first=await serviceFixture(t,{account,mock,assets:(await makeFiles()).slice(0,2)});
  const batch=(await first.chat()).batch;
  await first.service.close();
  account.change('persisted-account');
  const second=await serviceFixture(t,{account,mock,dataDir:first.dataDir});
  assert.equal((await second.status(batch)).status,'confirmation_required');
  assert.equal(mock.wires.length,0);
  await second.mutate(batch,'confirm');
  const result=await second.wait(batch);
  assert.equal(result.completed,8); assert.equal(mock.wires.length,8);
  assert.deepEqual(result.items.map(row=>row.taskId),batch.items.map(row=>row.taskId));
  await makeEvidence('cold-restart.json',{sameVerifiedAccount:true,stableBatchProposalId:batch.batchProposalId,stableTaskIds:result.items.map(row=>row.taskId),completed:8});
});
