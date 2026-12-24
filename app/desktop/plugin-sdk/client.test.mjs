import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, createStudioClient } from './client.mjs';

const context = { bundleId:'example', bundleVersion:'1.0.0', projectId:'p', nodeId:'n', revision:4 };
const ok = ({requestId}, data = {}) => ({ok:true, requestId, data});

test('bound scope is independent, create drops nodeId, only API fields cross transport', async () => {
  const requests = [];
  const root = createClient({request(e) { requests.push(e); return ok(e); }});
  const client = root.withContext({...context, actor:'S'});
  await client.nodes.create({type:'example'}, {method:'ignored',requestId:'create:1'});
  assert.deepEqual(requests[0], {apiVersion:'1.0',method:'nodes.create',requestId:'create:1',params:{type:'example'},
    bundleId:'example',bundleVersion:'1.0.0',projectId:'p',revision:4});
  await client.nodes.openEditor({}, {revision:6});
  await client.nodes.restore();
  await root.host.capabilities();
  assert.deepEqual(requests.slice(1).map(e => [e.revision,e.nodeId,e.bundleId]), [[6,'n','example'],[4,'n','example'],[undefined,undefined,'host']]);
  assert.notEqual(requests[1].requestId,requests[2].requestId);
  await assert.rejects(client.jobs.get({jobId:'j'},{requestId:'bad id'}),TypeError);
  assert.equal(requests.length,4);
  assert.equal(client.jobs.commit,undefined);
  assert.equal(client.streams,undefined);
});

test('jobs and tools preserve receipt references, replay ids and error replies', async () => {
  const params = {command:'run',generation:1,input:{},options:{},previousReceiptId:'receipt'};
  const client = createClient({request(e) {
    assert.equal(e.params.previousReceiptId,'receipt');
    if (e.method === 'tools.invoke') return {...ok(e,{jobId:'j'}),replayed:true};
    return {ok:false,requestId:e.requestId,error:{code:'STALE_REVISION',message:'refresh',retryable:false}};
  }},context);
  assert.equal((await client.jobs.start(params)).error.code,'STALE_REVISION');
  const reply = await client.tools.invoke({...params,contextRef:'a'},{requestId:'again'});
  assert.deepEqual(reply,{ok:true,requestId:'again',data:{jobId:'j'},replayed:true});
});

test('subscribe includes initial items and poll uses the caller cursor', async () => {
  const client = createClient({request(e) {
    if (e.method === 'events.subscribe') return ok(e,{subscriptionId:'s',headSeq:2,items:[{seq:1}]});
    if (e.method === 'events.poll') {
      assert.deepEqual(e.params,{subscriptionId:'s',afterSeq:1});
      return ok(e,{headSeq:2,items:[{seq:2}]});
    }
    assert.equal(e.method,'events.unsubscribe');
    return ok(e,{closed:true});
  }});
  const {subscriptionId,items} = (await client.events.subscribe({scope:'catalog',id:'host',afterSeq:0})).data;
  const page = await client.events.poll({subscriptionId,afterSeq:items[0].seq});
  assert.deepEqual(page.data,{headSeq:2,items:[{seq:2}]});
  assert.ok((await client.events.unsubscribe({subscriptionId})).data.closed);
});

test('studio adapter routes RPC, management, review and export separately', async () => {
  const calls = [];
  const client = createStudioClient({context, fetch: async (url,init) => {
    assert.equal(url,'/api/desktop/plugins/v1/rpc');
    assert.equal(init.method,'POST');
    const e = JSON.parse(init.body);
    calls.push(e.method);
    return {status:200,json:async () => ok(e)};
  },desktop:{
    pluginManage(method,params) { calls.push(method); assert.deepEqual(params,{}); return ok({requestId:'m'}); },
    resolvePluginReview(e) { calls.push(e.method); assert.equal(e.nodeId,'n'); return ok(e); },
    exportPluginFiles(params) { calls.push(params); return {ok:true,items:[]}; },
  }});
  await client.artifacts.receipt({jobId:'j'});
  await client.bundles.list();
  await client.reviews.resolve({reviewId:'r',bindingDigest:'d',decision:'reject',selection:{}});
  assert.deepEqual(await client.exportFiles({refs:['x']}),{ok:true,items:[]});
  assert.deepEqual(calls,['artifacts.receipt','bundles.list','reviews.resolve',{projectId:'p',nodeId:'n',refs:['x']}]);
});

test('configuration changes use management context and not ordinary RPC', async () => {
  const client = createClient({request:assert.fail,manage(method,params) {
    assert.equal(method,'config.update');
    assert.deepEqual(params,{bundleId:'example',values:{},expectedConfigRevision:3});
    return ok({requestId:'config'},{values:{},configRevision:4});
  }},context);
  assert.equal((await client.config.update({values:{},expectedConfigRevision:3})).data.configRevision,4);
});

test('no fallback to RPC for missing bridges; reject mismatched responses', async () => {
  let count = 0;
  const client = createStudioClient({desktop:{},fetch:async () => {
    count++;
    return {status:200,json:async () => ok({requestId:'mismatched'})};
  }});
  await assert.rejects(client.reviews.resolve({}),/resolvePluginReview/);
  await assert.rejects(client.bundles.pick(),/pluginManage/);
  await assert.rejects(client.exportFiles({refs:[]}),/exportPluginFiles/);
  await assert.rejects(client.jobs.get({jobId:'j'}),/Invalid plugin RPC/);
  assert.equal(count,1);
});
