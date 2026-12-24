import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { setImmediate as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

const MP = 32_000_000, MiB = 1048576;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const token = s => typeof s === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,191}$/u.test(s);
function check(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Object.assign(new Error(code), { code });
}
function fields(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => names.includes(k)));
}
function size(w, h) {
  check(Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0);
  check(w <= 8192 && h <= 8192 && w*h <= MP, 'LIMIT_EXCEEDED');
}

// Inspect the actual stream, not a decoder's synthesized alpha or first APNG frame.
function inspectPng(b, report) {
  if (!b.subarray(0,8).equals(signature)) return 'NOT_PNG';
  let data = false;
  for (let p = 8; p+12 <= b.length;) {
    const n = b.readUInt32BE(p), end = p+8+n;
    if (end+4 > b.length || crc32(b.subarray(p+4,end)) !== b.readUInt32BE(end)) return 'INVALID_PNG';
    const type = b.toString('latin1', p+4, p+8);
    if (p === 8) {
      if (type !== 'IHDR' || n !== 13) return 'INVALID_PNG';
      report.width = b.readUInt32BE(16); report.height = b.readUInt32BE(20);
      if (!report.width || !report.height) return 'INVALID_PNG';
      size(report.width, report.height);
      if (b[25] !== 6 || ![8,16].includes(b[24])) return 'NOT_RGBA';
    } else if (type === 'IHDR') return 'INVALID_PNG';
    if (['acTL','fcTL','fdAT'].includes(type)) return 'ANIMATED_PNG';
    if (type === 'IDAT') data = true;
    if (type === 'IEND') return data && !n && end+4 === b.length ? null : 'INVALID_PNG';
    p = end+4;
  }
  return 'INVALID_PNG';
}

async function inspectMaster(buffer, margin, signal) {
  check(Buffer.isBuffer(buffer), 'CONTENT_MISMATCH');
  check(buffer.length <= 64*MiB, 'LIMIT_EXCEEDED');
  check(Number.isFinite(margin) && margin >= 0 && margin < 0.5);
  const report = { alphaPass:false, width:0, height:0, sha256:createHash('sha256').update(buffer).digest('hex'),
    margin, marginPx:null, reasons:[], visualReview:'pending' };
  const reason = inspectPng(buffer, report);
  if (reason) { report.reasons.push(reason); return report; }
  const { width, height, reasons } = report;
  const wide = buffer[24] === 16;
  let pixels;
  try {
    const source = sharp(buffer, { limitInputPixels:MP, failOn:'warning', ignoreIcc:true });
    const raw = wide ? await source.toColourspace('rgb16').raw({depth:'ushort'}).toBuffer() : await source.raw().toBuffer();
    pixels = wide ? new Uint16Array(raw.buffer, raw.byteOffset, raw.length/2) : raw;
    if (pixels.length !== width*height*4) throw new Error('channels');
  } catch { reasons.push('INVALID_PNG'); return report; }
  let left = width, right = width, top = height, bottom = height;
  for (let y=0; y<height; y++) {
    if (!(y%128)) { await pause(); signal?.throwIfAborted(); }
    for (let x=0, i=y*width*4+3; x<width; x++, i+=4) {
      if (!pixels[i]) continue;
      left = Math.min(left,x); right = Math.min(right,width-1-x);
      top = Math.min(top,y); bottom = height-1-y;
    }
  }
  if (top === height) reasons.push('EMPTY');
  else {
    report.marginPx = { left, right, top, bottom };
    if (!Math.min(left,right,top,bottom)) reasons.push('EDGE');
    if (Math.min(left,right)/width < margin || Math.min(top,bottom)/height < margin) reasons.push('MARGIN');
  }
  report.alphaPass = !reasons.length;
  return report;
}
export async function verifyMaster(buffer, { margin=0.08 }={}) {
  return inspectMaster(buffer, margin);
}

function layout(input, snapshot=false) {
  fields(input, ['version','width','height','masters','instances',snapshot?'changedIds':'previous']);
  const { version=1, width,height,masters,instances } = input;
  check(version === 1); size(width,height);
  check(Array.isArray(masters) && masters.length && Array.isArray(instances) && instances.length);
  check(masters.length <= 64 && instances.length <= 64, 'LIMIT_EXCEEDED');
  const refs = new Map(), ids = new Set();
  for (const m of masters) {
    fields(m,['key','assetRef']);
    check(token(m.key) && token(m.assetRef) && !refs.has(m.key));
    refs.set(m.key,m.assetRef);
  }
  const rows = instances.map(row => {
    const names = ['id','key','cx','cy','scale','rotation','z','crop','locked'];
    fields(row,snapshot ? [...names,'assetRef','sha256','name'] : names);
    const { id,key,cx,cy,scale,rotation,z,crop,locked=false } = row;
    check(token(id) && !ids.has(id) && refs.has(key) && typeof locked === 'boolean');
    ids.add(id);
    check([cx,cy,scale,rotation,z].every(Number.isFinite) && scale > 0 && Math.abs(cx)<=16384 && Math.abs(cy)<=16384);
    if (crop !== undefined) {
      fields(crop,['x','y','width','height']); size(crop.width,crop.height);
      check([crop.x,crop.y].every(n=>Number.isSafeInteger(n) && n>=0));
    }
    if (snapshot) check(token(row.assetRef) && typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256) && (locked || row.assetRef === refs.get(key)));
    return { id,key,cx,cy,scale,rotation,z,...(crop ? {crop:{...crop}} : {}),locked };
  });
  return { refs, rows };
}

async function layer(source, row, canvas, signal) {
  const { x=0,y=0,width,height } = row.crop ?? source;
  check(x+width <= source.width && y+height <= source.height);
  const w = Math.max(1,Math.round(width*row.scale)), h = Math.max(1,Math.round(height*row.scale));
  const angle = ((row.rotation%360)+360)%360, radians = angle*Math.PI/180;
  const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
  check(w*h <= MP && w<=8192 && h<=8192 && Math.round(w*cos+h*sin)*Math.round(h*cos+w*sin)<=MP,'LIMIT_EXCEEDED');
  // Materialize the crop before rotation so the pivot is the cropped image's centre.
  const scaled = await sharp(source.buffer,{limitInputPixels:MP,ignoreIcc:true})
    .extract({left:x,top:y,width,height}).resize(w,h,{fit:'fill'}).raw().toBuffer();
  signal?.throwIfAborted();
  const { data,info } = await sharp(scaled,{raw:{width:w,height:h,channels:4}})
    .rotate(angle,{background:'#00000000'}).raw().toBuffer({resolveWithObject:true});
  check(info.width*info.height<=MP,'LIMIT_EXCEEDED');
  const left = Math.round(row.cx-info.width/2), top = Math.round(row.cy-info.height/2);
  const startX = Math.max(0,left), endX = Math.min(canvas.width,left+info.width);
  canvas.layer.fill(0);
  for (let v=Math.max(0,top); v<Math.min(canvas.height,top+info.height); v++) {
    if (!(v%64)) { await pause(); signal?.throwIfAborted(); }
    let s = ((v-top)*info.width+startX-left)*4, d = (v*canvas.width+startX)*4;
    if (startX<endX) data.copy(canvas.layer,d,s,s+(endX-startX)*4);
    for (let u=startX; u<endX; u++,s+=4,d+=4) {
      const a = data[s+3];
      if (!a) continue;
      const dst = canvas.data, under = dst[d+3]*(1-a/255), sum = a+under;
      for (let c=0;c<3;c++) dst[d+c] = Math.round((data[s+c]*a+dst[d+c]*under)/sum);
      dst[d+3] = Math.round(sum);
    }
  }
}

export async function renderInstances(args, read, signal) {
  signal?.throwIfAborted();
  const {refs,rows} = layout(args);
  const { width,height,masters,previous } = args;
  if (previous !== undefined) {
    const old = layout(previous,true);
    check(width===previous.width && height===previous.height && isDeepStrictEqual(rows,old.rows));
    check(refs.size===old.refs.size && masters.every(m=>old.refs.has(m.key)) && masters.filter(m=>old.refs.get(m.key)!==m.assetRef).length<=1);
  }
  const changedIds = [], sources = new Map();
  let bytes = 0;
  const instances = [];
  for (const [index,row] of rows.entries()) {
    const prior = previous?.instances[index];
    const assetRef = prior && row.locked ? prior.assetRef : refs.get(row.key);
    if (!sources.has(assetRef)) {
      signal?.throwIfAborted();
      const buffer = await read(assetRef);
      signal?.throwIfAborted();
      check(Buffer.isBuffer(buffer),'CONTENT_MISMATCH');
      bytes += buffer.length; check(bytes<=64*MiB,'LIMIT_EXCEEDED');
      const report = await inspectMaster(buffer,0.08,signal);
      check(report.alphaPass,'CONTENT_MISMATCH');
      sources.set(assetRef,{buffer,...report});
    }
    const {sha256} = sources.get(assetRef);
    if (prior && prior.assetRef===assetRef) check(prior.sha256===sha256,'CONTENT_MISMATCH');
    if (prior && prior.assetRef!==assetRef) changedIds.push(row.id);
    instances.push({...row,assetRef,sha256,name:`layer-${index+1}.png`});
  }
  const output = {version:1,width,height,masters:Array.from(refs,([key,assetRef])=>({key,assetRef})),instances,changedIds};
  const files = [], parentRefs = [...sources.keys()];
  const metadata = Buffer.from(JSON.stringify(output));
  let total = metadata.length;
  function add(name,role,buffer,parents=parentRefs) {
    signal?.throwIfAborted();
    total += buffer.length;
    check(total<=64*MiB && buffer.length<=(role==='metadata'?8:48)*MiB,'LIMIT_EXCEEDED');
    files.push({name,role,buffer,parentRefs:parents,mime:role==='metadata'?'application/json':'image/png'});
  }
  const canvas = {width,height,data:Buffer.alloc(width*height*4),layer:Buffer.alloc(width*height*4)};
  for (const row of [...instances].sort((a,b)=>a.z-b.z)) {
    signal?.throwIfAborted();
    await layer(sources.get(row.assetRef),row,canvas,signal);
    signal?.throwIfAborted();
    add(row.name,'reference',await sharp(canvas.layer,{raw:{width,height,channels:4}}).png().toBuffer(),[row.assetRef]);
  }
  signal?.throwIfAborted();
  const image = sharp(canvas.data,{raw:{width,height,channels:4}});
  add('instances.png','reference',await image.png().toBuffer());
  add('instances.json','metadata',metadata);
  add('preview.png','preview',await image.resize(1024,1024,{fit:'inside',withoutEnlargement:true}).png().toBuffer());
  files.unshift(...files.splice(-3));
  return {output,files};
}
