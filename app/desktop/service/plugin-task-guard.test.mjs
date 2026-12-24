import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import sharp from 'sharp';
import { createTaskService } from './tasks.js';
import { createUpstream } from './upstream.js';
import { pluginRouteDigest } from './plugins/media-routes.mjs';

const scope = 'project/node';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const image = () => sharp({ create:{ width:4, height:3, channels:4, background:'#ffee9933' } });
const original = await image().jpeg().toBuffer();
const output = await image().png().toBuffer();
const complete = bytes => ({ status:'completed', urls:['data:image/png;base64,' + bytes.toString('base64')] });
const allowed = () => true;
function fixture(t) {
  const selection = { source:'custom', modelId:'chosen', model:{ id:'chosen', model:'gpt-image-1', adapter:'openai-images', capabilities:['image-to-image'] }, connection:{ id:'local', baseUrl:'http://127.0.0.1:1' } };
  const data = new Map(), saved = [], calls = [];
  const store = {
    read:(kind,id) => structuredClone(data.get(kind + id)),
    write:(kind,id,row) => { data.set(kind + id, structuredClone(row)); return row; },
    list:() => [], once:(_type,_key,id,fn) => ({id,value:fn()}),
  };
  const assets = { get:id => store.read('asset',id), save:async ({bytes,mime,id}) => {
    saved.push(bytes); return store.write('asset',id,{id,mime,sha256:sha(bytes)});
  } };
  store.write('asset','source',{id:'source',mime:'image/jpeg',sha256:sha(original)});
  const upstream = {
    readMedia:async ref => { assert.deepEqual(ref,{assetId:'source',expectedOriginalSha256:sha(original)}); return {bytes:original,mime:'image/jpeg'}; },
    generate:async task => { calls.push(task.id); return complete(output); },
  };
  const models = { select:async () => structuredClone(selection) };
  const tasks = createTaskService({ store, assets, upstream, models, runtimePreferences:()=>({maxConcurrentTasks:1}),
    referencePreferences:()=>({compress:true,hostEnabled:true}), resultPreferences:()=>({formats:['svg'],transport:'url',timeoutSeconds:30}) });
  t.after(()=>tasks.close());
  const pluginMedia = { scopeKey:scope, routeDigest:pluginRouteDigest(selection), modelId:'desktop:chosen', sourceSha256:sha(original) };
  const body = { referenceImages:[{assetId:'source',url:'ignored'}], modelId:pluginMedia.modelId, prompt:'a flower', count:4, acceptSvg:true };
  const draft = id => tasks.create('image',{...body,_taskId:id},{canvas:true,pluginMedia});
  const confirm = (id,check=allowed) => tasks.confirmPlugin(id,scope,check);
  return {tasks, draft, confirm, selection, upstream, saved, calls, body, pluginMedia};
}

test('generic APIs and cross-scope callers cannot mutate or submit plugin cards', async t => {
  const {tasks,draft,body,pluginMedia,calls} = fixture(t);
  await assert.rejects(tasks.create('image',{...body,pluginMedia}));
  const row = await draft('one');
  assert.equal(row.status,'confirmation_required');
  assert.equal(tasks.view(row).pluginMedia,undefined);
  await assert.rejects(tasks.create('image',{...body,_taskId:'one'}));
  await assert.rejects(tasks.edit('one',{prompt:'changed'}));
  await assert.rejects(tasks.confirm('one',true,{assertCurrent:allowed,scopeKey:scope}));
  await assert.rejects(tasks.confirmPlugin('one','elsewhere',allowed));
  await assert.rejects(tasks.confirmPlugin('one',scope));
  await assert.rejects(tasks.status('one'));
  await assert.rejects(tasks.statusPlugin('one','elsewhere'));
  assert.throws(()=>tasks.cancel('one'));
  assert.throws(()=>tasks.cancelQueued('one'));
  assert.throws(()=>tasks.cancelPlugin('one','elsewhere'));
  assert.equal(tasks.cancelPlugin('one',scope).status,'cancelled');
  assert.equal((await tasks.confirmPlugin('one',scope,allowed)).status,'cancelled');
  assert.deepEqual(calls,[]);
});

test('admission checks original, live route, quote and adapter before sending', async t => {
  const {draft,confirm,selection,upstream,calls} = fixture(t);
  await draft('one');
  await assert.rejects(confirm('one',async()=>false));
  const read = upstream.readMedia;
  upstream.readMedia = async()=>({bytes:output,mime:'image/png'});
  await assert.rejects(confirm('one'),{code:'DESKTOP_PLUGIN_MEDIA_SOURCE'});
  upstream.readMedia = read;
  selection.connection.baseUrl += '/changed';
  await assert.rejects(confirm('one'),{code:'DESKTOP_PLUGIN_MEDIA_ROUTE'});
  selection.model.adapter = 'openai-chat';
  await assert.rejects(draft('two'),{code:'DESKTOP_PLUGIN_MEDIA_ROUTE'});
  assert.deepEqual(calls,[]);
});

test('queue deduplicates confirmations, respects cancellation and checks after waiting', async t => {
  const {tasks,draft,confirm,upstream,calls} = fixture(t);
  const hold = Promise.withResolvers();
  upstream.generate = async task => { calls.push(task.id); await hold.promise; return complete(output); };
  await Promise.all(['first','second','third'].map(draft));
  await Promise.all([confirm('first'),confirm('first')]);
  assert.equal(tasks.cancelPlugin('first',scope).status,'submitting');
  let current = true;
  const second = confirm('second',()=>current), third = confirm('third');
  assert.equal(tasks.runtimeInfo().queued,2);
  tasks.cancelPlugin('third',scope);
  current = false;
  hold.resolve();
  await assert.rejects(second);
  assert.equal((await third).status,'cancelled');
  assert.deepEqual(calls,['first']);
  assert.equal((await confirm('second')).status,'submitting');
  assert.deepEqual(calls,['first','second']);
});

test('actual adapter sends single raw multipart attachment and stores untouched PNG', async t => {
  const {draft,confirm,upstream,saved,tasks} = fixture(t);
  let capture;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    capture = {url,init};
    return Response.json({data:[{b64_json:output.toString('base64')}]});
  });
  upstream.generate = createUpstream({}).generate;
  await draft('one');
  await confirm('one');
  await setImmediate();
  const row = await tasks.statusPlugin('one',scope);
  assert.equal(row.status,'completed',JSON.stringify(row.error));
  assert.equal(capture.url.pathname,'/v1/images/edits');
  const {body,headers} = capture.init;
  assert.equal(headers.get('Idempotency-Key'),'one');
  assert.deepEqual(['model','background','output_format','n','prompt'].map(k=>body.get(k)),['gpt-image-1','transparent','png','1','a flower']);
  assert.equal(body.getAll('image[]').length,1);
  assert.deepEqual(Buffer.from(await body.get('image[]').arrayBuffer()),original);
  assert.deepEqual(saved,[output]);
  assert.equal(row.pluginOriginal,undefined);
});

test('timeouts and non-PNG results never lead to a second submission', async t => {
  const {draft,confirm,tasks,calls,upstream,saved} = fixture(t);
  upstream.generate = async task => {
    calls.push(task.id);
    task.onSubmission({state:'sent'});
    if (task.id === 'timeout') throw Object.assign(new Error('timeout'),{code:'DESKTOP_IMAGE_TIMEOUT'});
    return complete(original);
  };
  for (const id of ['timeout','jpeg']) {
    await draft(id);
    await confirm(id);
    await setImmediate();
    const result = await confirm(id);
    assert.equal(result.status,'failed');
    if (id === 'timeout') assert.equal(result.submission.outcome,'unknown');
    else {
      assert.equal(result.error.code,'DESKTOP_PLUGIN_MEDIA_FORMAT');
      assert.equal(result.submission.outcome,'failed_after_accept');
    }
    await assert.rejects(tasks.retryBatchImage(id,undefined,undefined,allowed));
  }
  assert.deepEqual(saved,[]);
  assert.deepEqual(calls,['timeout','jpeg']);
});
