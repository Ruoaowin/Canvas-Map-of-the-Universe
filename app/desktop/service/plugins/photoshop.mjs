import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { describeImage } from './perspective.mjs';

const MiB = 1024 ** 2;
const hash = value => createHash('sha256').update(value).digest('hex');
function check(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Object.assign(new Error(code), { code });
}
function text(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 128 && !/[\x00-\x1f]/.test(value));
  return value;
}
function number(n, min, max) {
  check(Number.isInteger(n) && n >= min && n <= max);
  return n;
}
function identity({ projectId, nodeId, requestId }) {
  return { projectId: text(projectId), nodeId: text(nodeId), requestId: text(requestId) };
}
function normalize(input) {
  const { width, height, ppi, format, layers } = input;
  check(['psd', 'tif'].includes(format) && Array.isArray(layers) && layers.length && layers.length <= 32);
  check(number(width, 1, 16384) * number(height, 1, 16384) <= 32_000_000);
  number(ppi, 1, 1200);
  return { width, height, ppi, format, layers: layers.map(layer => {
    check(layer && typeof layer === 'object');
    const { assetRef, name, group = '', x = 0, y = 0 } = layer;
    check(/^[a-zA-Z0-9_-]+$/.test(text(assetRef)));
    return { assetRef, name: text(name), group: group === '' ? '' : text(group),
      x: number(x, -16384, width - 1), y: number(y, -16384, height - 1) };
  }) };
}

// Only ASCII escapes enter the ES3 literal, including for host paths and line separators.
function literal(data) {
  const quote = s => '"' + s.replace(/[\s\S]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '"';
  if (typeof data === 'string') return quote(data);
  if (typeof data === 'number') return String(data);
  if (Array.isArray(data)) return '[' + data.map(literal).join(',') + ']';
  return '{' + Object.entries(data).map(([k,v]) => quote(k) + ':' + literal(v)).join(',') + '}';
}
function jsx(plan) {
  return `(function(p){
    if(app.documents.length) return 'BUSY';
    var dialogs=app.displayDialogs, units=app.preferences.rulerUnits, doc=null, src=null;
    function close(d){ if(d) d.close(SaveOptions.DONOTSAVECHANGES); }
    function requireMatch(v){ if(!v) throw Error('VERIFY'); }
    function px(v){ return Math.round(v.as('px')); }
    function inspectLayers(parent,group,rows){
      for(var j=parent.layers.length-1;j>=0;j--){
        var l=parent.layers[j];
        if(l.typename=='LayerSet') inspectLayers(l,l.name,rows);
        else rows.push([encodeURIComponent(l.name),encodeURIComponent(group),px(l.bounds[0]),px(l.bounds[1])].join('|'));
      }
    }
    try {
      app.displayDialogs=DialogModes.NO; app.preferences.rulerUnits=Units.PIXELS;
      doc=app.documents.add(UnitValue(p.width,'px'),UnitValue(p.height,'px'),p.ppi,'Proof',NewDocumentMode.RGB,DocumentFill.TRANSPARENT);
      var blank=doc.activeLayer, group=null, previous='', expected=[];
      for(var i=0;i<p.layers.length;i++){
        var a=p.layers[i];
        src=app.open(new File(a.path));
        var original=src.activeLayer, bx=px(original.bounds[0])+a.x, by=px(original.bounds[1])+a.y;
        var copy=original.duplicate(doc,ElementPlacement.PLACEATBEGINNING);
        close(src); src=null; app.activeDocument=doc;
        copy.name=a.name;
        var dx=bx-px(copy.bounds[0]),dy=by-px(copy.bounds[1]);
        if(dx||dy) copy.translate(UnitValue(dx,'px'),UnitValue(dy,'px'));
        if(a.group){
          if(previous!=a.group){
            doc.activeLayer=copy; group=doc.layerSets.add(); group.name=a.group;
          }
          copy.move(group,ElementPlacement.PLACEATBEGINNING);
        }
        previous=a.group;
        expected.push([encodeURIComponent(a.name),encodeURIComponent(a.group),bx,by].join('|'));
      }
      blank.remove();
      var opts=p.format=='psd'?new PhotoshopSaveOptions():new TiffSaveOptions();
      opts.layers=true;
      if(p.format=='tif'){opts.transparency=true;opts.imageCompression=TIFFEncoding.TIFFZIP;}
      doc.saveAs(new File(p.output),opts,true,Extension.LOWERCASE);
      close(doc);doc=null;
      doc=app.open(new File(p.output));
      var rows=[];inspectLayers(doc,'',rows);
      requireMatch(rows.join(';')==expected.join(';'));
      var result=[px(doc.width),px(doc.height),Math.round(doc.resolution),rows.join(';')].join(':');
      doc.saveAs(new File(p.preview),new PNGSaveOptions(),true,Extension.LOWERCASE);
      return result;
    } catch(e){return 'FAILED';}
    finally {
      try {try {close(src);} finally {close(doc);}}
      finally {try {app.preferences.rulerUnits=units;} finally {app.displayDialogs=dialogs;}}
    }
  })(${literal(plan)});`;
}

// Run from a private job directory. A late COM reply survives host exit/timeout.
const bridge = Buffer.from(`$ErrorActionPreference='Stop'
$source=[Console]::In.ReadToEnd()
$folder=[Environment]::CurrentDirectory
try { $ps=New-Object -ComObject Photoshop.Application } catch { $result='UNAVAILABLE' }
if ($ps) { $result=$ps.DoJavaScript($source) }
[IO.File]::WriteAllText((Join-Path $folder 'reply.tmp'),[string]$result)
[IO.File]::Move((Join-Path $folder 'reply.tmp'),(Join-Path $folder 'reply'))`, 'utf16le').toString('base64');
function windows({ dir, script }) {
  check(process.platform === 'win32', 'UNAVAILABLE');
  return new Promise((done, fail) => {
    const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', bridge],
      { cwd: dir, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.stdin.end(script);
    child.once('close', code => code === 0 ? done() : fail(new Error('COM')));
  });
}

async function artifacts(dir, format) {
  const files = [];
  for (const [filename, mime, max] of [
    [`proof.${format}`, format === 'psd' ? 'image/vnd.adobe.photoshop' : 'image/tiff', 256],
    ['composite.png', 'image/png', 128], ['verification.json', 'application/json', 1],
  ]) {
    const path = join(dir, filename);
    if (files.length === 2 && !existsSync(path)) break;
    check((await stat(path)).size <= max * MiB, 'OUTPUT_LIMIT');
    const buffer = await readFile(path);
    check(buffer.length > 0, 'VERIFY_FAILED');
    files.push({ filename, mime, buffer });
  }
  return files;
}
async function verify(dir, plan, reply) {
  const [w, h, resolution, data] = reply.split(':');
  check(+w === plan.width && +h === plan.height && +resolution === plan.ppi, 'VERIFY_FAILED');
  const layers = data.split(';').map((row, i) => {
    const [n, g, x, y] = row.split('|'), name = decodeURIComponent(n), group = decodeURIComponent(g);
    check(name === plan.layers[i]?.name && group === plan.layers[i].group && Number.isInteger(+x) && Number.isInteger(+y), 'VERIFY_FAILED');
    return { name, group, left: +x, top: +y };
  });
  check(layers.length === plan.layers.length, 'VERIFY_FAILED');
  const [doc, png] = await artifacts(dir, plan.format);
  const magic = doc.buffer.toString('hex', 0, 4);
  check(plan.format === 'psd' ? magic === '38425053' : ['49492a00', '4d4d002a'].includes(magic), 'VERIFY_FAILED');
  const image = await describeImage(png.buffer);
  check(image.mime === 'image/png' && image.width === +w && image.height === +h, 'VERIFY_FAILED');
  await sharp(png.buffer).stats();
  const receipt = { proof: true, width: +w, height: +h, ppi: +resolution, format: plan.format, layers,
    documentSha256: hash(doc.buffer), compositeSha256: hash(png.buffer) };
  await writeFile(join(dir, 'verification.json'), JSON.stringify(receipt));
}

const active = new Map();
export function createPhotoshop({ dir, read, adapter = windows, timeoutMs = 180000 }) {
  const root = resolve(dir), lock = join(root, 'photoshop.lock');
  const folder = id => join(root, hash(JSON.stringify(identity(id))));
  const load = path => JSON.parse(readFileSync(join(path, 'state.json'), 'utf8'));
  function save(path, job) {
    const tmp = join(path, randomUUID());
    writeFileSync(tmp, JSON.stringify(job));
    renameSync(tmp, join(path, 'state.json'));
  }
  function release(path) {
    if (existsSync(lock) && readFileSync(lock, 'utf8') === path) unlinkSync(lock);
  }
  async function settle(path, job) {
    const reply = readFileSync(join(path, 'reply'), 'utf8');
    if (job.state.status !== 'cancelled') {
      try {
        check(!['FAILED', 'UNAVAILABLE', 'BUSY'].includes(reply), reply);
        await verify(path, job.plan, reply);
        if (job.state.status !== 'cancelled') {
          Object.assign(job.state, { status: 'completed', progress: 100 });
          delete job.state.error;
        }
      } catch (e) {
        if (job.state.status !== 'cancelled') Object.assign(job.state, { status: 'failed', error: ['FAILED','BUSY','UNAVAILABLE','OUTPUT_LIMIT'].includes(e.code) ? e.code : 'VERIFY_FAILED' });
      }
    }
    save(path, job);
    release(path);
  }
  async function run(path, job) {
    const { plan, state } = job;
    let sent = false;
    try {
      const layers = [];
      let pixels = 0, bytes = 0;
      for (const { assetRef, ...layer } of plan.layers) {
        const buffer = await read(state.projectId, assetRef);
        if (state.status !== 'running') return;
        check(Buffer.isBuffer(buffer) && buffer.length <= 32 * MiB && (bytes += buffer.length) <= 128 * MiB);
        const info = await describeImage(buffer);
        check((pixels += info.width * info.height) <= 64_000_000);
        const input = join(path, `input-${layers.length}.png`);
        await sharp(buffer, { limitInputPixels: 32_000_000 }).rotate().toColourspace('srgb').ensureAlpha().png().toFile(input);
        if (state.status !== 'running') return;
        layers.push({ ...layer, path: input });
        state.progress = Math.floor(50 * layers.length / plan.layers.length);
        save(path, job);
      }
      const output = join(path, `proof.${plan.format}`), preview = join(path, 'composite.png');
      const script = jsx({ ...plan, layers, output, preview });
      sent = true;
      const reply = await adapter({ dir: path, script, output, preview });
      if (typeof reply === 'string') await writeFile(join(path, 'reply'), reply);
      await settle(path, job);
    } catch (e) {
      if (state.status !== 'cancelled') {
        if (e.code === 'UNAVAILABLE') sent = false;
        state.status = sent ? 'unknown' : 'failed';
        state.error = sent ? 'COM_UNKNOWN' : e.code === 'UNAVAILABLE' ? e.code : 'INPUT_FAILED';
        save(path, job);
      }
    } finally {
      if (!sent) release(path);
    }
  }
  async function get(id) {
    const path = folder(id);
    check(existsSync(join(path, 'state.json')), 'NOT_FOUND');
    const job = load(path);
    if (!active.has(path) && existsSync(lock) && readFileSync(lock, 'utf8') === path) {
      if (existsSync(join(path, 'reply'))) {
        active.set(path, job);
        try { await settle(path, job); } finally { active.delete(path); }
      } else if (job.state.status === 'running') {
        Object.assign(job.state, { status: 'unknown', error: 'INTERRUPTED' });
        save(path, job);
      }
    }
    return { ...job.state };
  }
  async function start(input) {
    const id = identity(input), path = folder(id), plan = normalize(input);
    mkdirSync(root, { recursive: true });
    // A lock without an active job belongs to an interrupted previous process.
    // It must not block every later bundle upgrade or Photoshop job forever.
    if (existsSync(lock) && !active.has(readFileSync(lock, 'utf8'))) {
      try { unlinkSync(lock) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    if (existsSync(path)) {
      check(existsSync(join(path, 'state.json')) && JSON.stringify(load(path).plan) === JSON.stringify(plan), 'CONFLICT');
      return get(id);
    }
    try { writeFileSync(lock, path, { flag: 'wx' }); }
    catch (e) { check(e.code !== 'EEXIST', 'BUSY'); throw e; }
    const state = { ...id, format: plan.format, status: 'running', progress: 0 }, job = { plan, state };
    try { mkdirSync(path); save(path, job); } catch (e) { release(path); throw e; }
    active.set(path, job);
    const timer = setTimeout(() => {
      if (state.status === 'running') {
        Object.assign(state, { status: 'unknown', error: 'TIMEOUT' });
        try { save(path, job); } catch { /* Keep the lock on storage failure. */ }
      }
    }, timeoutMs);
    run(path, job).catch(() => {}).finally(() => { clearTimeout(timer); active.delete(path); });
    return { ...state };
  }
  async function cancel(id) {
    const path = folder(id);
    await get(id);
    const job = active.get(path) || load(path);
    if (['running', 'unknown'].includes(job.state.status)) {
      job.state.status = 'cancelled';
      save(path, job);
    }
    return { ...job.state };
  }
  async function files(id) {
    const state = await get(id);
    check(state.status === 'completed', 'NOT_READY');
    const files = await artifacts(folder(id), state.format);
    check(files.length === 3, 'VERIFY_FAILED');
    const receipt = JSON.parse(files[2].buffer);
    check(receipt.documentSha256 === hash(files[0].buffer) && receipt.compositeSha256 === hash(files[1].buffer), 'VERIFY_FAILED');
    return files;
  }
  return { start, get, cancel, files, busy: () => active.size > 0 };
}
