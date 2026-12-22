import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, realpath, writeFile, readFile, rm, readdir, stat } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { checkRelease, createInstallerUpdate, latestEndpoint, githubEndpoint, repository } from '../installer-update.mjs'

const bytes = Buffer.from('a non-executable Windows x64 updater fixture')
const sha = createHash('sha256').update(bytes).digest('hex')
const host = 'https://walangx.cn'
const oldVersion = '66.0.0', version = '66.0.1'
const name = `WalangxStudio-Setup-${version}-x64.exe`
const tag = '"stable-a"', prefix = 9, repoId = 1482268028
const remote = `https://github.com/${repository}/releases`
const githubAsset = `https://api.github.com/repositories/${repoId}/releases/assets/175`
const cdn = `https://release-assets.githubusercontent.com/github-production-release-asset/${repoId}/fixture`
const mirrorAsset = `${host}/downloads/studio/${name}`
const setup = { id: 175, name, size: bytes.length, state: 'uploaded', digest: `sha256:${sha}`, browser_download_url: `${remote}/download/v${version}/${name}` }
const github = { tag_name: `v${version}`, html_url: `${remote}/tag/v${version}`, draft: false, prerelease: false, assets: [setup] }
const mirror = { schema: 1, repositoryId: repoId, platform: 'win32', arch: 'x64', draft: false, prerelease: false, version, assetId: setup.id,
  size: bytes.length, sha256: sha, fileName: name, downloadUrl: mirrorAsset, publishedAt: '2026-01-01T00:00:00Z' }
const oldMirror = { ...mirror, version: oldVersion, assetId: 174, fileName: name.replace(version, oldVersion), downloadUrl: mirrorAsset.replace(version, oldVersion) }
const part = `${name}.${sha}.part`

async function until(predicate, timeout = 2000) {
  for (let started = performance.now(); performance.now() - started < timeout;) {
    if (await predicate()) return
    await wait(4)
  }
  throw Error('fixture condition timed out')
}
function data(res, body = bytes, headers = {}) { res.writeHead(200, { 'Content-Length': body.length, ETag: tag, ...headers }); res.end(body) }
function status(res, code) { res.writeHead(code); res.end() }
function json(res, value) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
function stall(res) { res.writeHead(200, { ETag: tag }); res.write(bytes.subarray(0, prefix)) }
function tail(res, { start = prefix, end = bytes.length - 1, total = bytes.length, etag = tag } = {}) {
  res.writeHead(206, { ETag: etag, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': bytes.length - prefix })
  res.end(bytes.subarray(prefix))
}

async function fixture(t, scenario = {}) {
  const calls = [], events = []
  let closedRequests = 0
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'studio-route-fixture-'))
  const server = createServer((req, res) => {
    const url = new URL(req.headers['x-test-destination'])
    const mode = req.headers['x-test-route']
    const call = { url: url.href, mode, range: req.headers.range, ifRange: req.headers['if-range'] }
    calls.push(call)
    res.once('close', () => { if (!res.writableFinished) closedRequests++ })
    if (url.href === latestEndpoint) return scenario.mirrorMeta ? scenario.mirrorMeta(res, mode) : json(res, mirror)
    if (url.href === githubEndpoint) return scenario.githubMeta ? scenario.githubMeta(res, mode) : json(res, github)
    if (url.href === mirrorAsset) return scenario.mirrorGet ? scenario.mirrorGet(res, call) : data(res)
    if (url.href === githubAsset || url.hostname === 'github.com' || url.href === cdn) return scenario.githubGet ? scenario.githubGet(res, call) : data(res)
    status(res, 500)
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, {recursive:true, force:true}) })
  // Remap requests only in the fixture. No production host/proxy, trust, or credential changes.
  const fetchImpl = (url, { mode, ...options }) => fetch(`http://127.0.0.1:${server.address().port}/`,
    { ...options, headers: { ...options.headers, 'X-Test-Destination': url, 'X-Test-Route': mode } })
  const discover = (current = oldVersion, signal) => checkRelease(current, true, { fetchImpl, metadataTimeoutMs: 200, signal })
  const client = over => createInstallerUpdate({ directory: dir, fetchImpl, retryMs: 4, responseMs: 150,
    timeoutMs: 250, notify: state => events.push(state), ...over })
  return { dir, calls, events, get closedRequests() { return closedRequests }, discover, client }
}
const transfers = f => f.calls.filter(c => ![latestEndpoint, githubEndpoint].includes(c.url))
async function finish(f, asset) {
  const update = f.client(); assert.equal(update.start(asset), true)
  const state = await update.settled()
  if (state.phase === 'ready') assert.deepEqual(await readFile(join(f.dir, name)), bytes)
  return state
}

test('两源可达并且模拟系统代理存在：官网直连胜出，不探测备用安装包', async t => {
  const f = await fixture(t, { mirrorMeta: (res, mode) => mode === 'direct' ? json(res, mirror) : status(res, 502),
    githubMeta: (res, mode) => mode === 'system' ? json(res, github) : status(res, 502) })
  const offer = await f.discover()
  assert.equal(offer.notice.decision, 'mirror-matches')
  assert.equal((await finish(f, offer.installer)).route, 'direct')
  assert.deepEqual(transfers(f).map(c => [c.mode,c.url]), [['direct',mirrorAsset]])
})

test('镜像安装包 404 → GitHub 系统路径；系统路径断开 → GitHub 直连', async t => {
  for (const proxyWorks of [true, false]) {
    await t.test(`simulated system path ${proxyWorks ? 'reachable' : 'unreachable'}`, async t => {
      const f = await fixture(t, { mirrorGet: res => status(res, 404), githubGet: (res, c) => proxyWorks || c.mode === 'direct' ? data(res) : res.socket.destroy() })
      const offer = await f.discover(); const state = await finish(f, offer.installer)
      assert.equal(state.phase, 'ready'); assert.equal(state.source, 'github'); assert.equal(state.route, proxyWorks ? 'system' : 'direct')
      assert.equal(transfers(f).filter(c => c.url === mirrorAsset).length, 1)
      assert.ok(state.routeFailures.some(e => e.reason === 'http-missing'))
    })
  }
})

test('镜像元数据不可达时仍先验证官网直连候选，再回退 GitHub 可达路径', async t => {
  const f=await fixture(t,{mirrorMeta:res=>status(res,404),mirrorGet:res=>status(res,404),githubMeta:(res,mode)=>mode==='system'?status(res,503):json(res,github)})
  const offer=await f.discover();assert.equal(offer.notice.route,'direct')
  assert.ok(offer.notice.routeFailures.some(e=>e.source==='github'&&e.route==='system'&&e.reason==='http-temporary'))
  assert.equal(await finish(f,offer.installer).then(s=>s.phase),'ready')
  assert.deepEqual(transfers(f).map(c=>[c.mode,c.url]),[['direct',mirrorAsset],['direct',githubAsset]])
})

test('镜像等响应超时、无进度、503 都明确区分；切换后不带 Range 或 If-Range', async t => {
  for (const [handler, reason] of [[() => {},'response-timeout'],[stall,'no-progress'],[res=>status(res,503),'http-temporary']]) {
    await t.test(reason, async t => {
      const f = await fixture(t, { mirrorGet: handler })
      const state = await finish(f, (await f.discover()).installer)
      assert.equal(state.phase, 'ready'); assert.equal(state.source, 'github')
      assert.ok(f.events.some(e => e.phase === 'retrying' && e.reason === reason))
      assert.ok(f.events.every(e => e.phase !== 'paused'))
      assert.ok(transfers(f).every(e => !e.range && !e.ifRange))
    })
  }
})

test('镜像元数据落后不改变公告判断；慢源仍可切换经哈希校验的官网同版本包，其余异常不误判', async t => {
  const f = await fixture(t, { mirrorMeta: res => json(res, oldMirror) })
  const v = await f.discover(); assert.equal(v.notice.decision,'mirror-older'); assert.equal(v.notice.version,version)
  assert.equal(v.notice.mirrorAvailable,false)
  assert.equal(await finish(f, v.installer).then(s=>s.phase), 'ready')
  assert.ok(transfers(f).some(c => c.url === mirrorAsset))
  const single = await fixture(t, { mirrorMeta: res => json(res,oldMirror), githubMeta: res => status(res,503) })
  assert.equal((await single.discover()).notice.coverage,'mirror-only'); assert.equal((await single.discover()).installer,null)
  const conflict = await fixture(t,{ mirrorMeta: res=>json(res,{...mirror,assetId:200}) })
  await assert.rejects(conflict.discover(version),/身份不一致/)
  const dead = await fixture(t,{ mirrorMeta: res=>status(res,404), githubMeta: res=>status(res,503) })
  await assert.rejects(dead.discover(),/暂时不可用/)
  assert.equal(dead.calls.length,3)
})

test('两源安装包均无法完成：一轮不重复请求组合，失败有界而非暂停', async t => {
  const f = await fixture(t,{ mirrorGet: ()=>{}, githubGet: ()=>{} })
  const asset = (await f.discover()).installer
  const start = performance.now(); const state = await finish(f, asset)
  assert.ok(performance.now() - start < 3500)
  assert.equal(state.phase,'failed'); assert.match(state.error,/超时/)
  const tried = transfers(f).map(c=>c.mode+' '+c.url)
  assert.equal(tried.length,6); assert.equal(new Set(tried).size,tried.length)
})

test('明确暂停后不换源；从同一端点和强 ETag 幂等续传', async t => {
  const f = await fixture(t, { mirrorGet: (res,c)=> c.range ? tail(res) : stall(res) })
  const asset = (await f.discover()).installer, u = f.client()
  u.start(asset); assert.equal(u.start(asset),false)
  await until(async()=> (await stat(join(f.dir,part)).catch(()=>null))?.size === prefix)
  await u.pause(); await u.pause(); await wait(70)
  assert.equal(u.state.phase,'paused'); assert.equal(u.state.received,prefix); assert.equal(transfers(f).length,1)
  assert.equal(u.start(asset),true); assert.equal(u.start(asset),false)
  assert.equal((await u.settled()).phase,'ready')
  assert.deepEqual(transfers(f).map(c=>[c.url,c.range,c.ifRange]), [[mirrorAsset,undefined,undefined],[mirrorAsset,`bytes=${prefix}-`,tag]])
  assert.equal(u.start(asset),true); assert.equal((await u.settled()).phase,'ready'); assert.equal(transfers(f).length,2)
})

test('错误 206、变化的 ETag、416 和忽略 Range 的 200 安全重下', async t => {
  for (const [kind, handler] of [['wrong-start',res=>tail(res,{start:prefix+1})],['wrong-total',res=>tail(res,{total:bytes.length+1})],
    ['changed-etag',res=>tail(res,{etag:'"stable-b"'})],['416',res=>status(res,416)],['200',res=>data(res)]]) {
    await t.test(kind,async t=>{
      let count = 0
      const f = await fixture(t,{ mirrorGet: (res,c)=>{if (++count === 1) return stall(res); return c.range ? handler(res) : data(res) } })
      const asset=(await f.discover()).installer,u=f.client()
      u.start(asset); await until(async()=> (await stat(join(f.dir,part)).catch(()=>null))?.size === prefix); await u.pause()
      const reopened=f.client(); reopened.start(asset); assert.equal((await reopened.settled()).phase,'ready')
      assert.deepEqual(transfers(f).map(c=>c.range),kind==='200' ? [undefined,`bytes=${prefix}-`] : [undefined,`bytes=${prefix}-`,undefined])
      assert.deepEqual(await readFile(join(f.dir,name)),bytes); assert.deepEqual(await readdir(f.dir),[name])
    })
  }
})

test('受控重定向不携带旧片段，目标必须在项目 CDN 范围', async t => {
  for (const safe of [true,false]) {
    await t.test(`redirect allowed=${safe}`,async t=>{
      let first = true
      const f = await fixture(t,{mirrorMeta: res=>status(res,404),mirrorGet:res=>status(res,404),githubGet:(res,c)=>{
        if (c.url === cdn) return data(res)
        if (first) { first = false; return stall(res) }
        res.writeHead(302,{Location:safe?cdn:'https://release-assets.githubusercontent.com/github-production-release-asset/2/fixture'});res.end()
      }})
      const a=(await f.discover()).installer,u=f.client();u.start(a)
      await until(async()=> (await stat(join(f.dir,part)).catch(()=>null))?.size === prefix);await u.pause();u.start(a)
      assert.equal((await u.settled()).phase,safe?'ready':'failed')
      assert.deepEqual(transfers(f).map(c=>[c.url,c.range]), [[mirrorAsset,undefined],[githubAsset,undefined],[githubAsset,`bytes=${prefix}-`],...(safe?[[githubAsset,undefined],[cdn,undefined]]:[])])
    })
  }
})

test('错误体积、内容和架构均不交接；取消清理任务专用文件且不继续', async t => {
  for (const [kind,body] of [['size',Buffer.alloc(bytes.length-1)],['sha',Buffer.alloc(bytes.length)]]) {
    await t.test(kind,async t=>{
      const f=await fixture(t,{mirrorGet:res=>data(res,body),githubGet:res=>data(res,body)})
      const a=(await f.discover()).installer,u=f.client(); assert.equal(u.start({...a,name:a.name.replace('x64','arm64')}),false)
      u.start(a); const state=await u.settled(); assert.equal(state.phase,'failed'); assert.match(state.error,kind==='sha'?/SHA-256/:/体积/)
      assert.equal(await u.prepare(a),null); assert.deepEqual(await readdir(f.dir),[])
    })
  }
  const f=await fixture(t,{mirrorGet:stall});const a=(await f.discover()).installer,u=f.client()
  await writeFile(join(f.dir,'unrelated.txt'),'retain');u.start(a)
  await until(async()=> (await stat(join(f.dir,part)).catch(()=>null))?.size === prefix)
  await u.cancel(); await u.cancel();await wait(70)
  assert.equal(u.state.phase,'cancelled'); assert.deepEqual(await readdir(f.dir),['unrelated.txt']);assert.equal(transfers(f).length,1)
  await until(()=>f.closedRequests>0)
})

test('停止还在等待的元数据及换线退避：无新请求、无自动恢复', async t=>{
  const pending = await fixture(t,{mirrorMeta:()=>{},githubMeta:()=>{}})
  const ctrl = new AbortController(); const result=pending.discover(oldVersion,ctrl.signal)
  const rejected = assert.rejects(result,{name:'AbortError'})
  await until(()=>pending.calls.length === 2);ctrl.abort();await rejected;await wait(50);assert.equal(pending.calls.length,2)
  await until(()=>pending.closedRequests === 2)
  const f = await fixture(t,{mirrorGet:res=>status(res,503)})
  const a=(await f.discover()).installer,u=f.client({retryMs:1500});u.start(a)
  await until(()=>u.state.phase==='retrying');const start=performance.now();await u.pause();assert.ok(performance.now()-start<500)
  assert.equal(u.state.phase,'paused');assert.equal(transfers(f).length,1)
})
