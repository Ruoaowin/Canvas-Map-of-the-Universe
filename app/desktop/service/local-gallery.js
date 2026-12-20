import sharp from 'sharp';

const kind = `coalesce(json_extract(data,'$.kind'), case when json_extract(data,'$.mime') like 'video/%' then 'video' else 'image' end)`;
const created = `coalesce(json_extract(data,'$.createdAt'),updated_at)`;
const size = `coalesce(json_extract(data,'$.size'),0)`;
const clamp = (value, fallback, max) => Number.isSafeInteger(Number(value)) ? Math.min(max, Math.max(0, Number(value))) : fallback;

// Only the bounded metadata page crosses the desktop bridge. Never select entire project layouts.
export function openGalleryIndex(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS gallery_created ON records(${created},id) WHERE category='asset'`);
  const usage = db.prepare(`SELECT kind, sum(n) AS count, sum(bytes) AS bytes FROM (
    SELECT ${kind} AS kind, count(*) AS n, max(${size}) AS bytes FROM records WHERE category='asset'
    GROUP BY kind, coalesce(json_extract(data,'$.storageKey'),''), coalesce(json_extract(data,'$.sha256'),id)
  ) GROUP BY kind`);
  const statements = new Map();
  function page(query={}) {
    const filter = ['image','video'].includes(query.kind) ? query.kind : '';
    const search = String(query.q || '').trim().slice(0,128);
    const limit = Math.max(1,clamp(query.limit,60,96));
    const offset = clamp(query.offset,0,Number.MAX_SAFE_INTEGER);
    const order = query.order==='oldest' ? `${created}, id` : query.order==='size' ? `${size} DESC, ${created} DESC, id DESC` : `${created} DESC, id DESC`;
    const args = [];
    let where = `FROM records WHERE category='asset'`;
    if (filter) { where += ` AND ${kind}=?`; args.push(filter); }
    if (search) { where += ` AND instr(lower(coalesce(json_extract(data,'$.name'),'')),lower(?))>0`; args.push(search); }
    const key = where+order;
    if (!statements.has(key)) statements.set(key, {
      count: db.prepare(`SELECT count(*) AS total ${where}`),
      rows: db.prepare(`SELECT id, ${kind} AS kind, ${created} AS createdAt, ${size} AS size,
        json_extract(data,'$.number') AS number,
        json_extract(data,'$.name') AS name, json_extract(data,'$.mime') AS mime,
        json_extract(data,'$.source') AS source, json_extract(data,'$.layout._duration') AS duration,
        json_extract(data,'$.layout._originalDuration') AS originalDuration,
        json_extract(data,'$.layout._sourceStart') AS sourceStart, json_extract(data,'$.layout._sourceEnd') AS sourceEnd,
        json_extract(data,'$.layout.r') AS ratio, json_extract(data,'$.previewMime') AS previewMime,
        json_extract(data,'$.svgInfo.layerCount') AS layerCount, json_extract(data,'$.previewSha256') IS NOT NULL AS hasPreview
        ${where} ORDER BY ${order} LIMIT ? OFFSET ?`),
    });
    const {count,rows} = statements.get(key);
    return { offset, total:count.get(...args).total, items:rows.all(...args,limit,offset) };
  }
  return { page, totals:()=>Object.fromEntries(usage.all().map(row=>[row.kind,{count:row.count,bytes:row.bytes}])) };
}

// Two worker slots even if several views request images. A disconnected client drops its queued job.
export function createThumbnailQueue(render = async path => sharp(path,{pages:1,limitInputPixels:100_000_000})
  .rotate().resize(360,320,{fit:'inside',withoutEnlargement:true}).webp({quality:79,effort:2}).toBuffer()) {
  const pending=[];
  let active=0;
  function drain() {
    while (active<2 && pending.length) {
      const job=pending.shift();
      if (job.res.destroyed) continue;
      active++;
      Promise.resolve().then(job.locate).then(render).then(buffer=>{
        if (!job.res.destroyed) job.res.set('Cache-Control','private, max-age=300').type('image/webp').send(buffer);
      }).catch(error=>{
        if (!job.res.destroyed) job.res.status(error?.status || 422).json({error:'缩略图不可用，请检查原文件。'});
      }).finally(()=>{active--;drain();});
    }
  }
  return (res, locate)=>{
    if(pending.length>=12) return res.status(503).json({ error:'缩略图队列繁忙。' });
    const job={res,locate};
    res.once('close',()=>{ const i=pending.indexOf(job); if(i>=0) pending.splice(i,1); });
    pending.push(job); drain();
  };
}
