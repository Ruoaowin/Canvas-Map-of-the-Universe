import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createProduction } from './production.mjs';

const s = {projectId:'p',nodeId:'n',bundleId:'b',bundleVersion:'1',revision:7,nodeRevision:2};
const sha = b => createHash('sha256').update(b).digest('hex');
const json = data => ({filename:'verify.json',mime:'application/json',buffer:Buffer.from(JSON.stringify(data))});
async function setup(t) {
  const base = await mkdtemp(join(tmpdir(),'production-test-'));
  t.after(() => rm(base,{recursive:true,force:true}));
  const dir = join(base,'vault');
  return {dir,out:join(base,'out'),api:createProduction({dir})};
}
test('stream survives reopen; enforce offset, scope, hash, content and idempotency', async t => {
  const {dir,api} = await setup(t);
  const item = json({passed:true}), {buffer} = item;
  const args = {...item,bytes:buffer.length,sha256:sha(buffer)};
  const {handle} = await api.begin(s,args);
  const chunk = {handle,offset:0,bytes:buffer.subarray(0,3)};
  await assert.rejects(api.write({...s,revision:8},chunk));
  assert.equal((await api.write(s,chunk)).offset,3);
  await assert.rejects(api.write(s,chunk));
  await assert.rejects(api.seal(s,{handle}));
  const next = createProduction({dir});
  await next.write(s,{handle,offset:3,bytes:buffer.subarray(3)});
  const file = await next.seal(s,{handle});
  await assert.rejects(api.seal(s,{handle}));
  assert.deepEqual(await api.put(s,item),file);
  const bad = await api.begin(s,{...args,sha256:'0'.repeat(64)});
  await api.write(s,{...bad,bytes:buffer});
  await assert.rejects(api.seal(s,bad),{code:'INPUT_CHANGED'});
  for (const input of [json([]),{...item,filename:'../x.json'},{...item,filename:'CON.json'},
    {...item,mime:'image/png',filename:'a.png'},{...item,mime:'image/psd',filename:'a.psd'},
    {...item,mime:'image/tiff',filename:'a.tif'}]) await assert.rejects(api.put(s,input));
  assert.deepEqual(await api.list({...s,nodeId:'other'}),[]);
  assert.equal((await api.request(s,{refs:[file.ref],approved:true})).status,'proof');
});
test('exclusive historical export, rollback, tamper detection', async t => {
  const {dir,out,api} = await setup(t);
  const a = await api.put(s,json({a:1}));
  const b = await api.put(s,{...json({b:2}),filename:'other.json'});
  await api.revoke(s,a);
  await assert.rejects(api.request(s,{refs:[a.ref]}));
  await api.exportFiles({...s,revision:9},{refs:[a.ref]},out);
  await assert.rejects(api.exportFiles(s,{refs:[b.ref,a.ref]},out),{code:'EEXIST'});
  assert.deepEqual(await readdir(out),[a.filename]);
  assert.equal(sha(await readFile(join(out,a.filename))),a.sha256);
  await writeFile(join(dir,(await readdir(dir))[0],b.ref),'{}');
  await assert.rejects(api.request(s,{refs:[b.ref]}),{code:'INPUT_CHANGED'});
});
test('read-only samples: layer records vs groups, trusted evidence, one-time confirmation',async t => {
  const source = new URL('../../../../交付/图壳-v1.1/',import.meta.url);
  const sample = async (filename,mime) => ({filename,mime,buffer:await readFile(new URL(filename,source))});
  let psd,tif;
  try {
    psd = await sample('图壳-圣诞印花-62层设计稿.psd','image/vnd.adobe.photoshop');
    tif = await sample('图壳-圣诞印花-六层工艺校样.tif','image/tiff');
  } catch (e) { if (e.code === 'ENOENT') return t.skip('external samples absent'); throw e; }
  const {dir,api} = await setup(t);
  const png = {filename:'test.png',mime:'image/png',buffer:await sharp({create:{width:1000,height:2000,channels:4,background:'#fff'}}).png().toBuffer()};
  const images = await Promise.all([psd,tif,png].map(input => api.put(s,input)));
  assert.deepEqual(images.map(x => [x.width,x.height,x.layers]),[[1000,2000,62],[1000,2000,6],[1000,2000,0]]);
  assert.equal(images[0].groups,5);
  assert.equal(images[0].layerRecords,72);
  for (const input of [psd,tif]) await assert.rejects(api.put(s,{...input,buffer:input.buffer.subarray(0,100000)}));
  const report = await api.put(s,json({passed:true,processVersion:'v1',sha256:images.map(x => x.sha256)}));
  const req = {refs:[...images,report].map(x => x.ref),policyId:'p',processVersion:'v1',approved:true};
  const policy = {policyId:'p',processVersion:'v1',factoryId:'mock',mappingVersion:'v2',width:1001,height:2000,tolerancePx:1,verificationSha256:report.sha256};
  const host = options => createProduction({dir,policies:[{...policy,...options}]});
  for (const service of [api,host({tolerancePx:0}),host({mappingVersion:''}),host({verificationSha256:'0'.repeat(64)})]) {
    const r = await service.request(s,{...req,policy});
    assert.equal(r.status,'proof');
    await assert.rejects(service.resolve(s,{...r,decision:'approve'}));
  }
  const r = await host().request(s,req);
  assert.equal(r.mode,'proof');
  assert.equal(r.status,'pending');
  const reply = {...r,decision:'approve'};
  await assert.rejects(host().resolve({...s,nodeRevision:3},reply));
  await assert.rejects(host().resolve(s,{...reply,bindingDigest:'fake'}));
  await assert.rejects(host({mappingVersion:'v3'}).resolve(s,reply));
  const results = await Promise.allSettled([host().resolve(s,reply),host().resolve(s,reply)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length,1);
  assert.equal((await host().receipt(s,r)).mode,'production');
  assert.equal((await api.receipt(s,r)).mode,'proof');
  assert.equal((await host().receipt({...s,revision:9},r)).mode,'proof');
  const again = await host().request(s,req);
  assert.equal((await host().resolve(s,{...again,decision:'reject'})).mode,'proof');
  await assert.rejects(host().resolve(s,{...again,decision:'approve'}));
  await host().revoke(s,report);
  assert.equal((await host().receipt(s,r)).mode,'proof');
});
