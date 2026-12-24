import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, open, stat, unlink } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import sharp from 'sharp';

const hash = b => createHash('sha256').update(b).digest('hex');
const digest = x => hash(JSON.stringify(x));
const text = x => typeof x === 'string' && x.trim() && x.length <= 256;
const validHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const positive = n => Number.isSafeInteger(n) && n > 0;
const check = (ok, code = 'INVALID_ATTACHMENT') => {
  if (!ok) throw Object.assign(new Error(code), { code });
};
const formats = {
  psd: ['image/vnd.adobe.photoshop', 'image/psd', 'application/x-photoshop'],
  tif: ['image/tiff'], png: ['image/png'], json: ['application/json']
};
function header({ filename, mime, bytes, sha256 }) {
  check(text(filename) && Buffer.byteLength(filename) <= 220 && !/[\\/:*?"<>|\x00-\x1f]/.test(filename)
    && !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i.test(filename));
  const ext = /\.(psd|tiff?|png|json)$/i.exec(filename)?.[1].toLowerCase();
  const kind = ext === 'tiff' ? 'tif' : ext;
  check(formats[kind]?.includes(mime) && validHash(sha256));
  check(positive(bytes) && bytes <= (kind === 'json' ? 256 * 1024 : 128 * 1024 ** 2), 'SIZE_LIMIT');
  return { filename, mime, bytes, sha256, kind };
}
function dimensions(width, height, layers = 0) {
  check(positive(width) && positive(height) && width * height <= 64_000_000);
  return { width, height, layers };
}
function reader(b, little) {
  const u16 = i => little ? b.readUInt16LE(i) : b.readUInt16BE(i);
  const u32 = i => little ? b.readUInt32LE(i) : b.readUInt32BE(i);
  const tag = i => (little ? Buffer.from(b.subarray(i,i+4)).reverse() : b.subarray(i,i+4)).toString('latin1');
  return { u16, u32, tag };
}
// A count alone is not evidence of layers. Walk the records, extra fields and channel spans.
function layerCount(b, little) {
  const { u16, u32, tag } = reader(b, little);
  const count = Math.abs(little ? b.readInt16LE(0) : b.readInt16BE(0));
  check(count >= 2 && count <= 4096);
  const lengths = [];
  let p = 2, groups = 0, dividers = 0;
  for (let i = 0; i < count; i++) {
    const channels = u16(p+16);
    check(channels && channels <= 56);
    p += 18;
    for (let j = 0; j < channels; j++, p += 6) lengths.push(u32(p+2));
    check(tag(p) === '8BIM');
    const end = p + 16 + u32(p+12);
    p += 16;
    p += 4 + u32(p); // mask
    p += 4 + u32(p); // blending ranges
    check(end <= b.length && p + 1 + b[p] <= end);
    p += 4 * Math.ceil((1+b[p])/4);
    while (p+12 <= end) {
      const n = u32(p+8);
      check(tag(p) === '8BIM' && p+12+n <= end);
      if (['lsct','lsdk'].includes(tag(p+4))) {
        check(n >= 4);
        const type = u32(p+12);
        if (type === 1 || type === 2) groups++;
        if (type === 3) dividers++;
      }
      p += 12 + n + n%2;
    }
    p = end;
  }
  for (const n of lengths) {
    check(n >= 2 && p+n <= b.length && u16(p) <= 3);
    p += n;
  }
  check(b.length - p <= 3 && lengths.some(n => n > 2));
  const layers = count - groups - dividers;
  check(groups === dividers && layers >= 2);
  return { layers,groups,layerRecords:count };
}
function psd(b) {
  const { tag, u16, u32 } = reader(b, false);
  check(tag(0) === '8BPS' && u16(4) === 1 && b.subarray(6,12).every(x => !x));
  check(u16(12) >= 1 && u16(12) <= 56 && u16(22) === 8 && [1,3,4,9].includes(u16(24)));
  let p = 26;
  p += 4 + u32(p);
  p += 4 + u32(p);
  const end = p + 4 + u32(p), layersEnd = p + 8 + u32(p+4);
  check(layersEnd <= end && end+2 < b.length && u16(end) <= 3);
  const meta = { ...dimensions(u32(18), u32(14)), ...layerCount(b.subarray(p+8, layersEnd), false) };
  const samples = meta.width * meta.height * u16(12);
  if (!u16(end)) check(end + 2 + samples === b.length);
  if (u16(end) === 1) {
    const rows = meta.height * u16(12);
    let total = end + 2 + rows * 2;
    check(total < b.length && rows <= 4_000_000);
    for (let j = 0; j < rows; j++) total += u16(end + 2 + j*2);
    check(total === b.length);
  }
  return meta;
}
function tif(b) {
  const order = b.toString('latin1',0,2), little = order === 'II';
  const { u16, u32, tag } = reader(b, little);
  check((little || order === 'MM') && u16(2) === 42);
  const ifd = u32(4), count = u16(ifd), fields = new Map();
  check(ifd >= 8 && ifd + 6 + count * 12 <= b.length);
  for (let i = 0; i < count; i++) {
    const p = ifd + 2 + i*12, id = u16(p);
    check(!fields.has(id));
    fields.set(id,p);
  }
  function scalar(id) {
    const p = fields.get(id);
    check(p && u32(p+4) === 1 && [3,4].includes(u16(p+2)));
    return u16(p+2) === 3 ? u16(p+8) : u32(p+8);
  }
  const f = fields.get(37724);
  check(f && [1,7].includes(u16(f+2)));
  let p = u32(f+8);
  const end = p + u32(f+4);
  check(end <= b.length && b.toString('latin1',p,p+36) === 'Adobe Photoshop Document Data Block\0');
  p += 36;
  while (p+12 <= end) {
    const n = u32(p+8);
    check(tag(p) === '8BIM' && p+12+n <= end);
    if (tag(p+4) === 'Layr') return { ...dimensions(scalar(256),scalar(257)), ...layerCount(b.subarray(p+12,p+12+n), little) };
    p += 12 + Math.ceil(n/4)*4;
  }
  check(false);
}
async function inspect(kind, b) {
  try {
    if (kind === 'psd') return psd(b);
    if (kind === 'json') {
      const data = JSON.parse(new TextDecoder('utf-8',{ fatal:true }).decode(b));
      check(data && typeof data === 'object' && !Array.isArray(data));
      return {};
    }
    const meta = kind === 'tif' ? tif(b) : null;
    const image = sharp(b,{ limitInputPixels:64_000_000, failOn:'warning' });
    const { width, height, format, pages } = await image.metadata();
    check(format === (meta ? 'tiff' : 'png') && (!pages || pages === 1));
    if (meta) check(meta.width === width && meta.height === height);
    await image.resize(1,1).raw().toBuffer();
    return meta || dimensions(width,height);
  } catch { check(false); }
}
function scopeOf({ projectId,nodeId,bundleId,bundleVersion,revision,nodeRevision }) {
  check([projectId,nodeId,bundleId,bundleVersion].every(text) && [revision,nodeRevision].every(x => text(x) || (Number.isSafeInteger(x) && x >= 0)), 'INVALID_SCOPE');
  return { projectId,nodeId,bundleId,bundleVersion,revision,nodeRevision };
}
function eligible(policy, version, files, report) {
  const reasons = [];
  if (!policy || !text(version) || policy.processVersion !== version || !text(policy.factoryId) || !text(policy.mappingVersion)) reasons.push('FACTORY_MAPPING');
  if (!validHash(policy?.verificationSha256) || files.find(x => x.kind === 'json')?.sha256 !== policy.verificationSha256) reasons.push('UNTRUSTED_REPORT');
  const images = files.filter(x => x.kind !== 'json');
  if (files.length !== 4 || new Set(files.map(x => x.kind)).size !== 4) reasons.push('INCOMPLETE');
  if (!positive(policy?.width) || !positive(policy.height) || !Number.isFinite(policy.tolerancePx) || policy.tolerancePx < 0 ||
    images.some(x => Math.abs(x.width-policy.width) > policy.tolerancePx || Math.abs(x.height-policy.height) > policy.tolerancePx)) reasons.push('TOLERANCE');
  if (report?.passed !== true || report.processVersion !== version || !Array.isArray(report.sha256) || report.sha256.length !== 3 ||
    !images.every(x => report.sha256.includes(x.sha256))) reasons.push('VERIFICATION');
  return reasons;
}
function bindingOf(scope,files,policyId,processVersion,policy,receiptId) {
  return { scope,refs:files.map(x => x.ref),sha256:files.map(x => x.sha256),policyId:text(policyId)?policyId:null,
    processVersion:text(processVersion)?processVersion:null,policyDigest:digest(policy ?? null),receiptId };
}

// One desktop service owns the private root. Serialize read/modify/rename across instances in this process.
const queues = new Map();
export function createProduction({ dir, policies = [] }) {
  const root = resolve(dir);
  const trusted = new Map();
  for (const p of policies) {
    check(text(p.policyId) && !trusted.has(p.policyId), 'INVALID_POLICY');
    trusted.set(p.policyId, structuredClone(p));
  }
  async function transaction(input, fn) {
    const scope = scopeOf(input);
    const folder = join(root,digest([scope.projectId,scope.nodeId,scope.bundleId]));
    const index = join(folder,'history.json');
    const run = (queues.get(folder) || Promise.resolve()).then(async () => {
      await mkdir(folder,{ recursive:true,mode:0o700 });
      const state = await readFile(index,'utf8').then(JSON.parse, e => {
        if (e.code !== 'ENOENT') throw e;
        return { uploads:[],files:[],receipts:[] };
      });
      const path = id => {
        check(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id));
        return join(folder,id);
      };
      function upload(handle) {
        const u = state.uploads.find(x => x.handle === handle);
        check(u && digest(scope) === digest(u.scope),'INVALID_UPLOAD');
        return u;
      }
      function select(refs, historical = false) {
        check(Array.isArray(refs) && refs.length && refs.length <= 32 && new Set(refs).size === refs.length,'INVALID_REFS');
        return refs.map(ref => {
          const item = state.files.find(x => x.ref === ref);
          check(item && (historical || !item.revoked),'NOT_FOUND');
          return item;
        });
      }
      async function checked(item) {
        const b = await readFile(path(item.ref));
        check(b.length === item.bytes && hash(b) === item.sha256,'INPUT_CHANGED');
        return b;
      }
      async function save(value) {
        const temp = index + '.' + randomUUID();
        await writeFile(temp,JSON.stringify(state),{flag:'wx',mode:0o600,flush:true});
        await rename(temp,index);
        return value;
      }
      return fn({ state,scope,path,save,upload,select,checked });
    });
    const done = run.catch(() => {});
    queues.set(folder,done);
    try { return await run; } finally { if (queues.get(folder) === done) queues.delete(folder); }
  }
  async function validateReview(ctx,r) {
    const policy = trusted.get(r.policyId);
    check(policy && r.policyDigest === digest(policy),'POLICY_CHANGED');
    const files = ctx.select(r.refs);
    const expected = bindingOf(ctx.scope,files,r.policyId,r.processVersion,policy,r.receiptId);
    check(digest(expected) === r.bindingDigest && digest(expected.sha256) === digest(r.sha256),'INPUT_CHANGED');
    let report;
    for (const f of files) {
      const b = await ctx.checked(f);
      check(digest(f.scope) === digest(ctx.scope),'INPUT_CHANGED');
      const meta = await inspect(header(f).kind,b);
      if (f.kind === 'json') report = JSON.parse(new TextDecoder().decode(b));
      else check(meta.width === f.width && meta.height === f.height && meta.layers === f.layers,'INPUT_CHANGED');
    }
    check(!eligible(policy,r.processVersion,files,report).length,'INVALID_REVIEW');
  }
  async function store(ctx, meta, b, source) {
    const { state,scope,path,save } = ctx;
    check(b.length === meta.bytes && hash(b) === meta.sha256,'INPUT_CHANGED');
    let file = state.files.find(f => !f.revoked && f.filename === meta.filename && f.sha256 === meta.sha256 && digest(f.scope) === digest(scope));
    if (file) {
      await ctx.checked(file);
      if (!source) return file;
    } else {
      file = { ...meta,...await inspect(meta.kind,b),ref:randomUUID(),scope,revoked:false,createdAt:Date.now() };
      await writeFile(path(file.ref),b,{ flag:'wx',mode:0o600,flush:true });
      state.files.push(file);
    }
    if (source) state.uploads.splice(state.uploads.indexOf(source),1);
    await save(file);
    if (source) await unlink(path(source.handle)).catch(() => {});
    return file;
  }
  return {
    async put(scope,{ buffer,filename,mime }) {
      check(Buffer.isBuffer(buffer));
      const meta = header({ filename,mime,bytes:buffer.length,sha256:hash(buffer) });
      const copy = Buffer.from(buffer);
      return transaction(scope,ctx => store(ctx,meta,copy));
    },
    async begin(scope,args) {
      const meta = header(args);
      return transaction(scope,async ctx => {
        const handle = randomUUID();
        await writeFile(ctx.path(handle),'',{flag:'wx',mode:0o600});
        ctx.state.uploads.push({ handle,scope:ctx.scope,meta });
        return ctx.save({ handle,offset:0 });
      });
    },
    async write(scope,{ handle,offset,bytes }) {
      check(Buffer.isBuffer(bytes) && bytes.length && bytes.length <= 8*1024**2,'SIZE_LIMIT');
      const copy = Buffer.from(bytes);
      return transaction(scope,async ({ upload,path }) => {
        const u = upload(handle);
        const f = await open(path(handle),'r+');
        try {
          check(offset === (await f.stat()).size && offset + copy.length <= u.meta.bytes,'INVALID_OFFSET');
          let written = 0;
          while (written < copy.length) {
            const { bytesWritten } = await f.write(copy,written,copy.length-written,offset+written);
            check(bytesWritten,'WRITE_FAILED');
            written += bytesWritten;
          }
          return { handle,offset:offset+copy.length };
        } finally { await f.close(); }
      });
    },
    async seal(scope,{ handle }) {
      return transaction(scope,async ctx => {
        const u = ctx.upload(handle);
        check((await stat(ctx.path(handle))).size === u.meta.bytes,'INCOMPLETE');
        return store(ctx,u.meta,await readFile(ctx.path(handle)),u);
      });
    },
    async list(scope) { return transaction(scope,({state}) => state.files); },
    async revoke(scope,{ ref }) {
      return transaction(scope,({ select,state,save }) => {
        const [item] = select([ref]);
        item.revoked = true;
        item.revokedAt = Date.now();
        for (const r of state.receipts) if (r.refs.includes(ref)) {
          r.revoked = true;
          if (r.status === 'pending') r.status = 'revoked';
          r.mode = 'proof';
        }
        return save(item);
      });
    },
    async exportFiles(scope,{ refs },directory) {
      const target = resolve(directory), rel = relative(root,target);
      check(isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\'),'INVALID_DIRECTORY');
      return transaction(scope,async ({ select,checked }) => {
        const files = select(refs,true), created = [];
        await mkdir(target,{recursive:true});
        try {
          for (const file of files) {
            const b = await checked(file);
            const dest = join(target,header(file).filename);
            const out = await open(dest,'wx');
            created.push(dest);
            try { await out.writeFile(b); } finally { await out.close(); }
          }
          return { files };
        } catch (e) {
          await Promise.allSettled(created.map(x => unlink(x)));
          throw e;
        }
      });
    },
    async request(scope,{ refs,policyId,processVersion }) {
      const ids = Array.isArray(refs) ? [...refs] : null;
      return transaction(scope,async ctx => {
        const files = ctx.select(ids);
        let report;
        for (const file of files) {
          const b = await ctx.checked(file);
          if (file.kind === 'json') report = JSON.parse(new TextDecoder().decode(b));
        }
        const policy = trusted.get(policyId);
        const reasons = eligible(policy,processVersion,files,report);
        if (files.some(f => digest(f.scope) !== digest(ctx.scope))) reasons.push('STALE_SCOPE');
        const binding = bindingOf(ctx.scope,files,policyId,processVersion,policy,randomUUID());
        const receipt = { ...binding,bindingDigest:digest(binding),reasons,mode:'proof',createdAt:Date.now(),
          ...(reasons.length ? {status:'proof'} : {status:'pending',reviewId:randomUUID(),factoryId:policy.factoryId}) };
        ctx.state.receipts.push(receipt);
        return ctx.save(receipt);
      });
    },
    // Only the host's trusted confirmation surface may invoke resolve.
    async resolve(scope,{ reviewId,bindingDigest,decision }) {
      return transaction(scope,async ctx => {
        const r = ctx.state.receipts.find(x => x.reviewId === reviewId);
        check(r?.status === 'pending' && r.bindingDigest === bindingDigest && digest(ctx.scope) === digest(r.scope)
          && ['approve','reject'].includes(decision),'INVALID_REVIEW');
        await validateReview(ctx,r);
        r.status = decision === 'approve' ? 'approved' : 'rejected';
        r.mode = decision === 'approve' ? 'production' : 'proof';
        r.decidedAt = Date.now();
        return ctx.save(r);
      });
    },
    async receipt(scope,{ receiptId }) {
      return transaction(scope,async ctx => {
        const r = ctx.state.receipts.find(x => x.receiptId === receiptId);
        check(r,'NOT_FOUND');
        if (r.mode === 'production') {
          try {
            check(r.status === 'approved' && !r.revoked && digest(ctx.scope) === digest(r.scope),'STALE_SCOPE');
            await validateReview(ctx,r);
          } catch (e) { return { ...r,mode:'proof',reasons:[e.code || 'INVALID_REVIEW'] }; }
        }
        return r;
      });
    }
  };
}
