import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { verifyMaster, renderInstances } from './instances.mjs';

const red = 0xff0000ff, blue = 0x0000ffff;
async function fixture(color, x=4, y=4) {
  const data = Buffer.alloc(10*10*4);
  data.writeUInt32BE(color,4*(10*y+x));
  return sharp(data,{raw:{width:10,height:10,channels:4}}).png().toBuffer();
}
async function pixel(file,x,y) {
  const {data,info} = await sharp(file.buffer).raw().toBuffer({resolveWithObject:true});
  return data.readUInt32BE((y*info.width+x)*4);
}
const row = {id:'a',key:'flower',cx:5,cy:5,rotation:0,scale:1,z:1};
const args = {width:32,height:16,masters:[{key:'flower',assetRef:'A'}],instances:[row]};

test('original alpha, strict margins, edge and empty; no repair',async()=>{
  const b = await fixture(red,1,1), copy = Buffer.from(b);
  const result = await verifyMaster(b);
  assert.equal(result.alphaPass,true);
  assert.equal(result.visualReview,'pending');
  assert.deepEqual(result.marginPx,{left:1,top:1,right:8,bottom:8});
  assert.deepEqual((await verifyMaster(b,{margin:0.11})).reasons,['MARGIN']);
  assert.deepEqual((await verifyMaster(await fixture(1,0),{margin:0})).reasons,['EDGE']);
  assert.deepEqual((await verifyMaster(await fixture(0))).reasons,['EMPTY']);
  assert.deepEqual(b,copy);
});

test('reject RGB, palette, malformed PNG, APNG and non PNG',async()=>{
  const b = await fixture(red);
  const actl = Buffer.alloc(20);
  actl.writeUInt32BE(8); actl.write('acTL',4); actl.writeUInt32BE(1,8);
  actl.writeUInt32BE(crc32(actl.subarray(4,16)),16);
  for (const [buffer,reason] of [[await sharp(b).removeAlpha().png().toBuffer(),'NOT_RGBA'],
    [await sharp(b).png({palette:true}).toBuffer(),'NOT_RGBA'], [b.subarray(0,-1),'INVALID_PNG'],
    [Buffer.concat([b.subarray(0,33),actl,b.subarray(33)]),'ANIMATED_PNG'],[Buffer.from('png'),'NOT_PNG']]) {
    assert.deepEqual((await verifyMaster(buffer)).reasons,[reason]);
  }
});

test('crop before clockwise rotation, scale, stacking and independent layers',async()=>{
  const assets = {A:await fixture(red),B:await fixture(blue)};
  const {output,files} = await renderInstances({...args,masters:[...args.masters,{key:'tree',assetRef:'B'}],
    instances:[{...row,rotation:90,crop:{x:3,y:3,width:4,height:4}},
      {...row,key:'tree',id:'b',cx:6,z:0}, {...row,id:'c',cx:20,cy:8,scale:2}]},ref=>assets[ref]);
  assert.deepEqual(files.map(f=>f.role),['reference','metadata','preview','reference','reference','reference']);
  assert.deepEqual(JSON.parse(files[1].buffer),output);
  assert.equal(await pixel(files[0],5,4),red);
  assert.equal(await pixel(files[2],5,4),red);
  assert.equal(await pixel(files.find(f=>f.name==='layer-2.png'),5,4),blue);
  assert.ok((await pixel(files[0],19,7)&255)>0);
});

test('two replacements retain locked layer and unrelated key, deduplicate reads',async()=>{
  const assets = {A:await fixture(red),B:await fixture(blue),C:await fixture(0x00ff00ff)};
  const reads = [], read = ref=>{ reads.push(ref); return assets[ref]; };
  const scene = {...args,instances:[row,{...row,id:'b',cx:15,locked:true},{...row,id:'c',cx:25,key:'tree'}]};
  const masters = assetRef=>[{key:'flower',assetRef},{key:'tree',assetRef:'A'}];
  const first = await renderInstances({...scene,masters:masters('A')},read);
  assert.deepEqual(reads,['A']);
  const second = await renderInstances({...scene,masters:masters('B'),previous:first.output},read);
  const third = await renderInstances({...scene,masters:masters('C'),previous:second.output},read);
  assert.deepEqual(third.output.changedIds,['a']);
  assert.equal(await pixel(second.files[0],4,4),blue);
  assert.equal(await pixel(third.files[0],14,4),red);
  assert.deepEqual(first.files[4],third.files[4]);
  assert.deepEqual(first.files[5],third.files[5]);
  await assert.rejects(renderInstances({...scene,masters:masters('C'),instances:[{...row,cx:6},...scene.instances.slice(1)],previous:third.output},read));
  assets.A = assets.B;
  await assert.rejects(renderInstances({...scene,masters:masters('C'),previous:third.output},read),{code:'CONTENT_MISMATCH'});
});

test('bounds, limits, cancellation and invalid source',async()=>{
  const read = ()=>fixture(red);
  for (const change of [{width:8000,height:4001},{instances:Array(65).fill(row)}, {instances:[row,row]},
    {instances:[{...row,scale:Infinity}]},{instances:[{...row,scale:1000}]},
    {instances:[{...row,crop:{x:9,y:0,width:2,height:2}}]}]) await assert.rejects(renderInstances({...args,...change},read));
  await assert.rejects(renderInstances(args,read,AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(renderInstances(args,()=>fixture(0)),{code:'CONTENT_MISMATCH'});
  await assert.rejects(verifyMaster(Buffer.alloc(64*1048576+1)),{code:'LIMIT_EXCEEDED'});
});
