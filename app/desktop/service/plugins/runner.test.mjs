import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { runWorker } from './runner.mjs';
import { describeImage, warpPerspective } from './perspective.mjs';

const run = (body, options) => runWorker({ source: `async function main(ctx,sdk){${body}}`, ctx: { input: {} }, ...options });

test('QuickJS isolates globals and exposes only W methods; frozen context and masked errors', async () => {
  const calls = [];
  const result = await run(`
    const denied = await sdk.call('jobs.commit');
    const failed = await sdk.call('nodes.read');
    return [typeof process, typeof require, typeof fetch, typeof rpc, Object.isFrozen(ctx.input),
      sdk.cancelled(), denied.error.code, failed.error.code, !!failed.requestId];
  `, { call: async method => { calls.push(method); throw Object.assign(Error('hidden'), {code:'NOT_FOUND'}); } });
  assert.deepEqual(calls, ['nodes.read']);
  assert.deepEqual(result, ['undefined','undefined','undefined','undefined',true,false,'PERMISSION_DENIED','NOT_FOUND',true]);
  await assert.rejects(run('throw Error("hidden")'), { code: 'WORKER_FAILED', message: 'WORKER_FAILED' });
});

test('stream frames remain independent from JSON, preserve binary offsets and numeric bytes', async () => {
  const bytes = Buffer.from([5, 0, 255, 2, 9]);
  let written;
  const value = await run(`
    const [read, asset] = await Promise.all([sdk.call('streams.read'), sdk.call('assets.resolve')]);
    const response = await sdk.call('streams.write', {length:3}, read.bytes.subarray(1,4));
    return [read.bytes instanceof Uint8Array, 'bytes' in read.data, asset.data.bytes, response.data.nextOffset];
  `, { call: async (method, params, frame) => {
    if (method === 'streams.read') return { bytes, length: 5 };
    if (method === 'assets.resolve') return { bytes: 5 };
    written = frame;
    return { nextOffset: frame.length };
  } });
  assert.deepEqual(value, [true,false,5,3]);
  assert.deepEqual([...written], [0,255,2]);
});

test('deadline, memory limit, abort while awaiting RPC', async () => {
  await assert.rejects(run('while(true){}', { timeoutMs: 500 }), { code:'TIMEOUT' });
  await assert.rejects(run('return new Uint8Array(64*1024*1024).length', { memoryMiB:16 }), { code:'WORKER_FAILED' });
  const controller = new AbortController();
  await assert.rejects(run('return sdk.call("nodes.read")', {
    signal: controller.signal, call() { controller.abort(); return {}; },
  }), { code:'CANCELLED' });
});

test('one MiB frames round-trip at minimum memory; errors never reach the host as writes', async () => {
  const bytes = Buffer.alloc(1024 ** 2, 219);
  const result = await run(`
    const read = await sdk.call('streams.read');
    const write = await sdk.call('streams.write',{length:read.bytes.length},read.bytes);
    const invalid = await sdk.call('streams.write',{length:7});
    return [write.data.same, invalid.error.code];
  `, { memoryMiB:16, call: async (m,p,b) => m === 'streams.read' ? {bytes} : {same:bytes.equals(b)} });
  assert.deepEqual(result,[true,'INVALID_ARGUMENT']);
  await assert.rejects(run('return { bad: Infinity }'), {code:'WORKER_FAILED'});
});

const raw = Buffer.from([255,0,0, 0,255,0, 0,0,255, 255,255,0, 0,255,255, 255,0,255]);
const grid = () => sharp(raw, { raw: { width:3, height:2, channels:3 } });
const args = { width:2, height:3, interpolation:'linear', background:'transparent',
  sourceQuad: [{x:0,y:0},{x:2,y:0},{x:2,y:3},{x:0,y:3}] };

test('EXIF 6 normalizes dimensions and actual pixels before half-center sampling', async () => {
  const buffer = await grid().withMetadata({orientation:6}).png().toBuffer();
  assert.deepEqual(await describeImage(buffer), {width:2,height:3,orientation:6,mime:'image/png'});
  const { png, metadata } = await warpPerspective(buffer, args);
  assert.equal(metadata.orientation, 6);
  assert.deepEqual(await sharp(png).removeAlpha().raw().toBuffer(), await grid().rotate(90).raw().toBuffer());
});

test('linear interpolation weights alpha before compositing on white', async () => {
  const input = await sharp(Buffer.from([255,0,0,255, 0,0,255,0]), {raw:{width:2,height:1,channels:4}}).png().toBuffer();
  const sourceQuad = [{x:0,y:0},{x:2,y:0},{x:2,y:1},{x:0,y:1}];
  for (const [background, expected] of [['transparent',[255,0,0,128]], ['white',[255,128,128,255]]]) {
    const {png} = await warpPerspective(input,{...args,sourceQuad,width:1,height:1,background});
    assert.deepEqual([...await sharp(png).raw().toBuffer()],expected);
  }
});

test('projective matrices map all four boundary corners both ways; reject invalid quads and budgets', async () => {
  const buffer = await grid().png().toBuffer();
  const sourceQuad = [{x:0.5,y:0},{x:3,y:0.2},{x:2.6,y:2},{x:0,y:1.5}];
  const { metadata } = await warpPerspective(buffer, {...args, sourceQuad, interpolation:'nearest'});
  function check([a,b,c,d,e,f,g,h,i], {x,y}, expected) {
    const z = g*x+h*y+i;
    assert.ok(Math.abs((a*x+b*y+c)/z-expected.x)<1e-8);
    assert.ok(Math.abs((d*x+e*y+f)/z-expected.y)<1e-8);
  }
  sourceQuad.forEach((p,k) => {
    check(metadata.forward,p,args.sourceQuad[k]);
    check(metadata.inverse,args.sourceQuad[k],p);
  });
  for (const invalid of [{sourceQuad:sourceQuad.toReversed()},{sourceQuad:Array(4).fill(sourceQuad[0])},
    {width:8192,height:8192},{width:8193},{interpolation:'other'}]) {
    await assert.rejects(warpPerspective(buffer,{...args,sourceQuad,...invalid}), {code:'INVALID_ARGUMENT'});
  }
});
