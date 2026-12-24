import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createInstallerUpdate, checkRelease, latestEndpoint, githubEndpoint, repository } from '../installer-update.mjs'
import { downloadSpeedPolicy, throughputWindow } from '../update-throughput.mjs'

const v = '66.0.1', repoId = 1482268028, id = 703791, prefix = 10240
const name = `WalangxStudio-Setup-${v}-x64.exe`
const bytes = Buffer.alloc(2 * 1024 * 1024, 0x27)
const hash = createHash('sha256').update(bytes).digest('hex')
const part = `${name}.${hash}.part`
const etag = '"synthetic-strong-representation"'
const web = `https://walangx.cn/downloads/studio/${name}`
const gh = `https://api.github.com/repositories/${repoId}/releases/assets/${id}`
const cdn = `https://release-assets.githubusercontent.com/github-production-release-asset/${repoId}/108891ed-bec3-49b2-991e-956fb40b3c11`
const github = { tag_name:`v${v}`, html_url:`https://github.com/${repository}/releases/tag/v${v}`, draft:false, prerelease:false,
  assets:[{ id, name, state:'uploaded', size:bytes.length, digest:`sha256:${hash}`, browser_download_url:`https://github.com/${repository}/releases/download/v${v}/${name}` }] }
const mirror = { schema:1, repositoryId:repoId, platform:'win32', arch:'x64', draft:false, prerelease:false, version:v, assetId:id,
  size:bytes.length, sha256:hash, fileName:name, publishedAt:'2026-01-01T00:00:00Z', downloadUrl:web }
const policy = { warmupMs:100, windowMs:180, sustainMs:140, tickMs:15, minimumBps:32768,
  nearEndBytes:4096, nearEndMs:50, probeBytes:32768, probeMs:250, probeLimit:2, savingMs:100 }
const rangeAt = offset => `bytes=${offset}-`
const end = bytes.length - 1
const size = bytes.length
const entries = (res, status, headers = {}) => res.writeHead(status, { 'Content-Type':'application/octet-stream', ETag:etag, ...headers })
const complete = res => entries(res, 200, { 'Content-Length':size }).end(bytes)
const prefixOnly = res => entries(res, 200, { 'Content-Length':size }).write(bytes.subarray(0, prefix))
const partial = (res, start, stop, headers={}) => entries(res, 206, { 'Content-Range':`bytes ${start}-${stop}/${size}`,
  'Content-Length':stop-start+1, ...headers }).end(bytes.subarray(start, stop+1))
const redirect = (res, url) => res.writeHead(302,{Location:url}).end()

async function until(fn, ms=4000) {
  const start=performance.now()
  while (performance.now()-start<ms) { if (await fn()) return; await wait(5) }
  assert.fail('fixture condition timed out')
}
async function fixture(t, {githubOnly=false, mirrorOnly=false, reply, policyOverride={}, label=t.name}={}) {
  const directory=await mkdtemp(join(tmpdir(),'vel-update-revision-'))
  const steps=[], calls=[], events=[]
  let origStart=performance.now()
  const record=(kind,row={})=>steps.push({kind, atMs:Math.round(performance.now()-origStart), ...row})
  const server = createServer((req,res)=>{
    const target=new URL(req.headers['x-fixture-destination'])
    const url=target.origin+target.pathname
    const call={ url, signedFixture:target.searchParams.get('fixture') || undefined, mode:req.headers['x-fixture-mode'], range:req.headers.range, ifRange:req.headers['if-range'] }
    calls.push(call); record('request',call)
    res.once('close',()=>record('socket-closed',{url,range:call.range,complete:res.writableFinished}))
    if (url===latestEndpoint || url===githubEndpoint) {
      if ((url===latestEndpoint && githubOnly) || (url===githubEndpoint && mirrorOnly)) return res.writeHead(404).end()
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(url===latestEndpoint ? mirror : github))
    }
    return reply({res,...call,record})
  })
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  const fetchImpl=(url,{ mode, ...opt })=>fetch(`http://127.0.0.1:${server.address().port}/`, { ...opt,
    headers:{ ...opt.headers,'X-Fixture-Destination':url,'X-Fixture-Mode':mode } })
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    await rm(directory,{recursive:true,force:true})
    if (process.env.VEL_REVISION_TRACE === '1') t.diagnostic(JSON.stringify({label,steps}))
  })
  const asset=(await checkRelease('66.0.0',true,{ fetchImpl,metadataTimeoutMs:700 })).installer
  const client=(extra={})=>createInstallerUpdate({directory,fetchImpl,responseMs:700,timeoutMs:520,retryMs:15,
    speedPolicy:{...policy,...policyOverride},notify:state=>{events.push(state);record('state',{phase:state.phase,received:state.received,source:state.source,reason:state.reason,linkHealth:state.linkHealth})},
    trace:row=>record('updater',row),...extra})
  return { directory, asset, steps, calls, events,client, file:join(directory,part),
    fileSize:async()=> (await stat(join(directory,part)).catch(()=>null))?.size || 0,
    transfer:()=>calls.filter(c=>c.url!==latestEndpoint&&c.url!==githubEndpoint), clearClock:()=>{origStart=performance.now()} }
}

function drip(res, record, { partSize=256, cadence=40, fastAfter=null }={}) {
  entries(res,200,{'Content-Length':size})
  let offset=0, tick=0
  const timer=setInterval(()=>{
    tick++
    if (fastAfter && tick>=fastAfter) { res.end(bytes.subarray(offset)); return }
    const take=Math.min(partSize,size-offset); res.write(bytes.subarray(offset,offset+take)); offset+=take
    record('fixture-write',{bytes:take,total:offset})
    if (offset===size) res.end()
  },cadence)
  res.once('close',()=>clearInterval(timer))
}
const rangeProbe = /^bytes=0-(\d+)$/

test('D1 monotonic sliding window excludes checkpoint, disk wait, and warmup; near completion cannot switch',()=>{
  let n=0
  const clock=()=>n
  const w=throughputWindow({...policy,nearEndBytes:2048},2048,clock)
  for (let i=0;i<14;i++) { n+=25; w.writing(); n+=25; w.committed(2048+(i+1)*10); w.measure(40000) }
  const m=w.measure(40000)
  assert.equal(m.elapsedMs,350);assert.equal(m.bytes,140);assert.equal(m.slow,false)
  for (let i=14;i<20;i++) { n+=25; w.writing(); n+=25; w.committed(2048+(i+1)*10); w.measure(40000) }
  assert.equal(w.measure(40000).slow,true)
  assert.equal(w.measure(2800).slow,false)
  const fresh=throughputWindow(policy,1000,clock)
  assert.equal(fresh.measure(40000).bytes,0)
})

for (const mode of ['healthy','system-blocked','slower','dead','only','brief','cancel-probe','pause-probe','both-fail','near-end','healthy-then-break','defaults']) {
  test(`D1 throughput ${mode}`, {timeout:mode==='defaults'?35000:8000}, async t=>{
    let recovered=false, starts=0
    const config = mode==='defaults' ? downloadSpeedPolicy : mode==='near-end' ? { nearEndBytes:size-8192 } :
      mode==='slower' ? {probeBytes:8192,probeMs:500} : {}
    const f=await fixture(t,{label:mode,mirrorOnly:mode==='only',policyOverride:config,reply:({res,url,range,mode:netMode,record})=>{
      if(url===web && netMode==='direct') {
        starts++
        if (mode==='both-fail') {prefixOnly(res);return}
        if (mode==='healthy-then-break' && recovered) return partial(res,Number(range.match(/\d+/)[0]),end)
        if (mode==='near-end') {
          entries(res,200,{'Content-Length':size});res.write(bytes.subarray(0,size-1024))
          const timer=setTimeout(()=>res.end(bytes.subarray(size-1024)),480);res.once('close',()=>clearTimeout(timer));return
        }
        return drip(res,record,mode==='brief'?{fastAfter:6}:mode==='defaults'?{partSize:5120,cadence:130}:{})
      }
      const probe=rangeProbe.exec(range || '')
      if (mode==='system-blocked'&&netMode==='system') return res.writeHead(403).end()
      if (mode==='dead'||mode==='only'||mode==='both-fail'||(mode==='healthy-then-break'&&!probe)) return res.writeHead(503).end()
      if (probe && mode==='slower') {
        const stop=Number(probe[1]); const timer=setTimeout(()=>partial(res,0,stop),300);res.once('close',()=>clearTimeout(timer));return
      }
      if (probe && ['cancel-probe','pause-probe'].includes(mode)) return
      if (probe) return partial(res,0,Number(probe[1]))
      complete(res)
    }})
    if (mode==='only') f.asset.routes=f.asset.routes.filter(r=>r.source==='mirror') // no eligible alternative in this scenario
    const u=f.client(mode==='defaults'?{timeoutMs:15000,responseMs:8000,retryMs:700}:{timeoutMs:600});u.start(f.asset)
    const switching=['healthy','system-blocked','defaults'].includes(mode)
    if (switching||mode==='brief'||mode==='near-end') {
      const state=await u.settled();assert.equal(state.phase,'ready');assert.equal(state.source,switching?'github':'mirror')
      assert.deepEqual(await readFile(join(f.directory,name)),bytes)
      const switches=f.steps.filter(s=>s.event==='switch')
      if (switching) {
        assert.equal(switches.length,1); assert.ok(switches[0].retainedBytes>0)
        if (mode==='system-blocked') {
          assert.equal(state.route,'direct');assert.deepEqual(f.steps.filter(s=>s.event==='probe-result').map(s=>[s.route,s.decision]),
            [['system','http-rejected'],['direct','candidate']])
        }
        assert.ok(f.events.some(s=>s.phase==='retrying'&&s.reason==='slow-transfer'))
        if (mode==='defaults') assert.ok(switches[0].ms>=17000 && switches[0].ms<32000)
        const sample=f.steps.find(s=>s.event==='probe-result'&&s.decision==='candidate'); assert.ok(sample.bps>sample.currentBps*2)
        const full=f.transfer().at(-1);assert.equal(new URL(full.url).hostname,switches[0].to.endpoint)
        assert.equal(full.range,undefined);assert.equal(full.ifRange,undefined)
      } else assert.ok(!f.steps.some(s=>s.event==='probe-start'))
      assert.ok(f.events.every(s=>s.phase!=='paused'))
    } else if (mode==='both-fail') {
      assert.equal((await u.settled()).phase,'failed');assert.ok(f.events.some(s=>s.reason==='no-progress'))
      assert.equal(new Set(f.transfer().map(c=>`${c.mode} ${c.url}`)).size,f.transfer().length)
    } else if (mode==='healthy-then-break') {
      assert.equal((await u.settled()).phase,'failed'); assert.equal(starts,1)
      const checkpoint=await f.fileSize();assert.ok(checkpoint>0);assert.equal(u.state.received,checkpoint)
      recovered=true;u.start(f.asset);assert.equal((await u.settled()).phase,'ready')
      assert.equal(f.transfer().at(-1).range,rangeAt(checkpoint))
    } else {
      if (mode==='only') await until(()=>f.steps.some(s=>s.slow))
      else if (mode==='cancel-probe'||mode==='pause-probe') await until(()=>f.transfer().some(c=>rangeProbe.test(c.range||'')))
      else await until(()=>f.steps.filter(s=>s.event==='probe-result').length===2)
      const before=await f.fileSize(), count=f.transfer().length, stopped=performance.now()
      if (mode==='cancel-probe') await u.cancel(); else await u.pause()
      assert.ok(performance.now()-stopped<450)
      await wait(310)
      assert.equal(f.transfer().length,count);assert.equal(starts,1)
      assert.ok(!f.steps.some(s=>s.event==='switch'))
      if(mode==='cancel-probe') {assert.equal(u.state.phase,'cancelled');assert.deepEqual(await readdir(f.directory),[])}
      else {assert.equal(u.state.phase,'paused');assert.ok(u.state.received>=before && before>0)}
      if (mode==='slower') assert.ok(f.steps.filter(s=>s.event==='probe-result').every(s=>s.decision==='keep-source'))
      if (mode==='dead') assert.ok(f.steps.filter(s=>s.event==='probe-result').every(s=>s.decision==='http-temporary'))
    }
  })
}

for (const mode of ['pause','reopened','different-cdn-object','changed-validator','weak','missing','unknown-cdn','short-206','network-206','wrong-end','wrong-total','length','200','416','cancel-proof']) {
  test(`D2 official entry and CDN ${mode}`, {timeout:5500}, async t=>{
    let calls=0, first=true
    const f=await fixture(t,{label:mode,githubOnly:true,reply:({res,url,range,signedFixture})=>{
      if(url===gh) {
        calls++
        const origin=mode==='unknown-cdn'&&calls===2?cdn.replace('release-assets.githubusercontent.com','unknown.test'):
          mode==='different-cdn-object'&&calls>=2?cdn+'-replacement':cdn
        return redirect(res,`${origin}?fixture=${calls===1?'one':'refreshed'}`)
      }
      if(!url.startsWith(cdn)) return res.writeHead(404).end()
      if(first) {
        first=false
        if(mode==='weak'||mode==='missing') {
          // Bypass entries() to omit its normal strong ETag.
          res.writeHead(200,{'Content-Length':size,...(mode==='weak'?{ETag:`W/${etag}`}:{})});res.write(bytes.subarray(0,prefix));return
        }
        if(mode==='reopened') {entries(res,200).end(bytes.subarray(0,prefix));return}
        prefixOnly(res);return
      }
      assert.equal(signedFixture,'refreshed')
      if(range==='bytes=0-0') {
        if(mode==='cancel-proof') return
        return partial(res,0,0,mode==='changed-validator'?{ETag:'"different"'}:{})
      }
      if(range===rangeAt(prefix)) {
        switch(mode) {
          case '200': return complete(res)
          case '416': return res.writeHead(416).end()
          case 'wrong-end': return partial(res,prefix,end-1)
          case 'wrong-total': return partial(res,prefix,end,{'Content-Range':`bytes ${prefix}-${end}/${size+1}`})
          case 'length': return partial(res,prefix,end,{'Content-Length':size-prefix-1})
          case 'short-206': entries(res,206,{'Content-Range':`bytes ${prefix}-${end}/${size}`});return res.end(bytes.subarray(prefix,prefix+31))
          case 'network-206': entries(res,206,{'Content-Range':`bytes ${prefix}-${end}/${size}`,'Content-Length':size-prefix});return res.end(bytes.subarray(prefix,prefix+31))
          default: return partial(res,prefix,end)
        }
      }
      return complete(res)
    }})
    // The updater now prepends the official mirror even on GitHub discovery.
    // This single-route fixture needs the GitHub redirect, not a mirror 404.
    if(mode==='reopened') f.asset.routes=f.asset.routes.filter(route=>route.url===gh).slice(0,1)
    const u=f.client(); u.start(f.asset)
    if(mode==='reopened') assert.equal((await u.settled()).phase,'failed')
    else {await until(async()=>await f.fileSize()===prefix);await u.pause();assert.equal(u.state.phase,'paused')}
    const record=await readFile(`${f.file}.resume`,'utf8').catch(()=>null)
    if(mode==='weak'||mode==='missing') assert.equal(record,null)
    else {
      assert.ok(record); const value=JSON.parse(record)
      assert.equal(value.object,'release-assets.githubusercontent.com'+new URL(cdn).pathname)
      assert.equal(value.hash,hash); assert.equal(value.assetId,id);assert.equal(value.arch,'x64')
      assert.ok(!record.includes('?')&&!record.includes('refreshed')&&!record.includes('https://release-assets'))
    }
    const next=f.client();next.start(f.asset)
    if(mode==='cancel-proof') {
      await until(()=>f.transfer().some(c=>c.range==='bytes=0-0'));await next.cancel();await wait(120)
      assert.equal(next.state.phase,'cancelled');assert.ok(!f.transfer().some(c=>c.range===rangeAt(prefix)))
      assert.deepEqual(await readdir(f.directory),[]);return
    }
    if(mode==='unknown-cdn') {
      assert.equal((await next.settled()).phase,'failed');assert.ok(!f.transfer().some(c=>c.url.includes('unknown.test')));return
    }
    assert.equal((await next.settled()).phase,'ready');assert.deepEqual(await readFile(join(f.directory,name)),bytes)
    assert.ok(f.transfer().filter(c=>c.url===gh).every(c=>!c.range && !c.ifRange))
    const actual=f.transfer().filter(c=>c.url.startsWith(cdn)).slice(1)
    if(['different-cdn-object','weak','missing'].includes(mode)) assert.ok(actual.every(c=>!c.range))
    else if(mode==='changed-validator') assert.deepEqual(actual.map(c=>c.range),['bytes=0-0',undefined])
    else {
      assert.equal(actual[0].range,'bytes=0-0');assert.equal(actual[1].range,rangeAt(prefix));assert.equal(actual[1].ifRange,etag)
      if(['short-206','network-206','wrong-end','wrong-total','length','416'].includes(mode)) { assert.ok(actual[2]); assert.equal(actual[2].range,undefined) }
      else assert.equal(actual.length,2)
    }
  })
}
