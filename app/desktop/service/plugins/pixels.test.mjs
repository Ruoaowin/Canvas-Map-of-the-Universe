import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readPixels, runImageOperator } from './pixels.mjs';

const red = [255,0,0,255], blue = [0,0,255,128], blank = [0,0,0,0];
const image = (...pixels) => sharp(Buffer.from(pixels.flat()), { raw: { width: pixels.length, height: 1, channels: 4 } });
const png = (...pixels) => image(...pixels).png().toBuffer();
const raw = async file => [...await sharp(file.buffer).raw().toBuffer()];
const read = async ref => ({ a: png(red,blank,blank), b: png(blue,red,blank), c: png(blank,blank,red) })[ref];
const region = { x:0,y:1,width:1,height:1 };

test('orient EXIF before extract; RGBA stride and strict region limits', async () => {
  const buffer = await image(red,blue).withMetadata({ orientation:6 }).png().toBuffer();
  assert.deepEqual([...(await readPixels(buffer,{assetRef:'selected',...region})).bytes],blue);
  assert.deepEqual(await readPixels(buffer,region), { bytes: Uint8Array.from(blue), width:1,height:1,stride:4,format:'rgba8' });
  for (const x of [1,-1,0.5,'0']) await assert.rejects(readPixels(buffer,{ ...region,x }), { code:'INVALID_ARGUMENT' });
  const big = await sharp({create:{width:513,height:512,channels:3,background:'white'}}).png().toBuffer();
  await assert.rejects(readPixels(big,{x:0,y:0,width:513,height:512}), { code:'LIMIT_EXCEEDED' });
  assert.equal((await readPixels(big,{x:0,y:0,width:512,height:512})).bytes.length,1048576);
});

test('bounds mask and empty intersection', async () => {
  const {output,files} = await runImageOperator('image.detectBounds',{assetRef:'b',maskRef:'a'},read);
  assert.equal(output.confidence,1);
  assert.deepEqual(output.points,[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]);
  assert.deepEqual(files[0].parentRefs,['b','a']);
  assert.deepEqual((await runImageOperator('image.detectBounds',{assetRef:'c'},read)).output.matrix,[1,0,-2,0,1,0,0,0,1]);
  assert.equal((await runImageOperator('image.detectBounds',{assetRef:'c',maskRef:'a'},read)).output.bounds,null);
});

test('compare alpha and overlapping ignore regions', async () => {
  const args = {beforeRef:'a',afterRef:'b',ignoreRef:'a',ignoreRects:[{...region,y:0}]};
  const {output,files} = await runImageOperator('image.compare',args,read);
  assert.deepEqual([output.changedPixels,output.alphaChangedPixels,output.ignoredPixels],[1,1,1]);
  assert.deepEqual(await raw(files[0]),[...blank,255,0,255,255,...blank]);
});

test('composite only moves approved unlocked layers and preserves alpha', async () => {
  const layers = [{id:'one',assetRef:'a',dx:1},{id:'two',assetRef:'b',locked:true,dx:2},{id:'three',assetRef:'c',dx:-1}];
  const {output,files} = await runImageOperator('image.composeLayers',{layers,approvedIds:['one','two']},read);
  assert.deepEqual(output.changes.map(c => c.dx),[1,0,0]);
  assert.deepEqual(await raw(files[0]),[127,0,128,255,...red,...red]);
  assert.deepEqual(await raw(files[1]),[...blue,...red,...red]);
  assert.equal(output.changedPixels,1);
  assert.deepEqual(await raw(files[3]),[...blank,...red,...blank]);
  assert.deepEqual(await raw(files[4]),[...blue,...red,...blank]);
  assert.deepEqual(await raw(files[5]),[...blank,...blank,...red]);
  assert.deepEqual(JSON.parse(files[6].buffer),output);
  assert.deepEqual(files.map(f=>f.role),['reference','preview','reference','reference','reference','reference','metadata']);
});

test('reject paths, code, unknown versions, duplicate ids, oversize arrays and mismatches', async () => {
  const layer = {id:'a',assetRef:'a'};
  for (const args of [{layers:[layer,layer]},{layers:Array(65).fill(layer)},{layers:[layer],approvedIds:['x']},{layers:[{...layer,script:'x'}]}]) {
    await assert.rejects(runImageOperator('image.composeLayers',args,assert.fail),{code:'INVALID_ARGUMENT'});
  }
  for (const args of [{assetRef:'../a'},{assetRef:'file:///a'},{assetRef:'a',jsx:'x'},{assetRef:'a',version:2}]) {
    await assert.rejects(runImageOperator('image.detectBounds',args,assert.fail),{code:'INVALID_ARGUMENT'});
  }
  await assert.rejects(runImageOperator('image.compare',{beforeRef:'a',afterRef:'d'},ref=>ref==='a'?read(ref):png(red)),{code:'INVALID_ARGUMENT'});
  await assert.rejects(runImageOperator('image.composeLayers',{layers:[layer]},()=>image(red).jpeg().toBuffer()),{code:'CONTENT_MISMATCH'});
  await assert.rejects(runImageOperator('image.detectBounds',{assetRef:'a'},()=>sharp({create:{width:8193,height:1,channels:3,background:'red'}}).png().toBuffer()),{code:'LIMIT_EXCEEDED'});
});

test('cancel during read stops before next asset', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(runImageOperator('image.compare',{beforeRef:'a',afterRef:'b'},async ref=>{
    calls++; controller.abort(); return read(ref);
  },controller.signal),{name:'AbortError'});
  assert.equal(calls,1);
});
