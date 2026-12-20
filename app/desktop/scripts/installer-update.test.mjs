import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile, mkdir, stat, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createInstallerUpdate, releaseInfo, repository, newer, checkRelease, latestEndpoint, manualDownload, githubEndpoint, websiteReleaseInfo } from '../installer-update.mjs'
import { installedApp, prepareHandoff } from '../installer-handoff.mjs'

const data = Buffer.from('first-second')
const hash = createHash('sha256').update(data).digest('hex')
const name = 'WalangxStudio-Setup-2.1.31-x64.exe'
const url = `https://github.com/${repository}/releases`
const asset = { name, size: data.length, id: 17, state: 'uploaded', digest: `sha256:${hash}`, browser_download_url: `${url}/download/v2.1.31/${name}` }
const release = { tag_name: 'v2.1.31', html_url: `${url}/tag/v2.1.31`, draft: false, prerelease: false, assets: [asset] }
const candidate = releaseInfo(release, '2.1.30', true).installer
const part = `${name}.${hash}.part`
async function temp(t) {
  const parent = await realpath(tmpdir())
  const directory = await mkdtemp(join(parent, 'studio-update-test-'))
  assert.equal(dirname(directory), parent)
  assert.match(basename(directory), /^studio-update-test-[a-z0-9]+$/i)
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
function client(directory, fetchImpl, events = []) {
  return createInstallerUpdate({ directory, fetchImpl, retryMs: 1, timeoutMs: 1000, notify: s => events.push(s) })
}
const tag = '"test-v31"'
const tail = () => new Response(data.subarray(6), { status: 206, headers: { 'content-range': 'bytes 6-11/12', etag: tag } })

test('只接受同仓库、更新的正式 x64 Setup，排除歧义、降级、预发布及非安装版', () => {
  assert.equal(candidate.name, name)
  assert.equal(newer('2.10.1', '2.9.10'), true)
  for (const current of ['2.1.31', '2.1.32', 'invalid']) assert.equal(releaseInfo(release, current, true).installer, null)
  assert.equal(releaseInfo(release, '2.1.30', false).installer, null)
  for (const patch of [{ prerelease: true }, { draft: true }, { tag_name: 'v2.1.31-alpha' }]) {
    assert.throws(() => releaseInfo({ ...release, ...patch }, '2.1.30', true))
  }
  for (const assets of [[], [asset, asset], ...[{ digest: '' }, { id: 0 }, { state: 'new' }, { name: name.replace('Setup', 'Portable') },
    { name: name.replace('x64', 'arm64') }, { size: 0 }, { browser_download_url: 'https://example.test/setup.exe' }].map(p => [{...asset,...p}])]) {
    assert.equal(releaseInfo({ ...release, assets }, '2.1.30', true).installer, null)
  }
})

const manifest = { schema: 1, platform: 'win32', arch: 'x64', repositoryId: 1482268028,
  version: '2.1.31', fileName: name, sha256: hash, assetId: 17, size: data.length, draft: false, prerelease: false,
  downloadUrl: `https://walangx.cn/downloads/studio/${name}`, publishedAt: '2026-12-09T00:00:00Z', notes: '更新内容' }

test('官网只接受确定版本、平台、路径、长度和摘要的完整正式包', () => {
  assert.equal(latestEndpoint, 'https://walangx.cn/api/desktop-studio/update/latest')
  assert.equal(manualDownload, 'https://walangx.cn/downloads/studio/windows-x64')
  const value = websiteReleaseInfo(manifest, '2.1.30', true)
  assert.equal(value.installer.url, manifest.downloadUrl)
  assert.equal(value.notice.url, manualDownload)
  assert.equal(value.installer.hash, hash)
  for (const patch of [{schema:2}, {repositoryId:1}, {draft:true}, {prerelease:true}, {version:'2.1.31-beta'}, {arch:'arm64'},
    {platform:'darwin'}, {size: -1}, {size: 2**31}, {assetId:0}, {sha256:'123'}, {fileName:'other.exe'},
    {downloadUrl:manifest.downloadUrl+'?x=1'}, {downloadUrl:'https://example.org/other.exe'}, {publishedAt:''}]) {
    assert.throws(()=>websiteReleaseInfo({...manifest,...patch}, '2.1.30', true))
  }
  assert.equal(websiteReleaseInfo(manifest,'2.1.31',true).installer,null)
  assert.equal(websiteReleaseInfo(manifest,'2.1.32',true).installer,null)
  assert.equal(websiteReleaseInfo(manifest,'2.1.30',false).installer,null)
})

test('并行核对官网和 GitHub 正式版，官网异常时使用备用源', async () => {
  for (const mode of ['ok','timeout','bad','offline','too-large']) {
    const calls=[]
    const result=await checkRelease('2.1.30',true,{fetchImpl:async (target,options)=>{
      calls.push(target);assert.equal(options.redirect,'error');assert.ok(options.signal)
      if(target===githubEndpoint) return Response.json(release)
      if(mode==='timeout') throw new DOMException('time','TimeoutError')
      if(mode==='bad') return Response.json({...manifest,sha256:null})
      if(mode==='offline') return new Response(null,{status:503})
      if(mode==='too-large') return new Response('a'.repeat(524289))
      return Response.json(manifest)
    }})
    assert.deepEqual(calls,['timeout','offline'].includes(mode) ? [latestEndpoint,githubEndpoint,latestEndpoint] : [latestEndpoint,githubEndpoint])
    if(mode==='ok') assert.equal(result.installer.url,manifest.downloadUrl)
    assert.equal(result.installer.hash,hash)
  }
  const dev=await checkRelease('2.1.30',true,{endpoint:'http://localhost:2345',fetchImpl:async()=>Response.json(release)})
  assert.equal(dev.installer,null)
  await assert.rejects(checkRelease('2.1.30',true,{fetchImpl:async()=>new Response(null,{status:404})}),/官网和备用更新源/)
})

test('双源跨版本取高、忽略未完成发布、同版摘要冲突停止', async () => {
  const choose = (web, gh) => checkRelease('2.1.30',true,{fetchImpl:async url=>Response.json(url===latestEndpoint?web:gh)})
  const stale={...manifest,version:'2.1.30',fileName:name.replace('31','30'),downloadUrl:manifest.downloadUrl.replace('31','30')}
  assert.equal((await choose(stale,release)).installer.url,candidate.url)
  const major={...manifest,version:'3.0.0',fileName:name.replace('2.1.31','3.0.0'),downloadUrl:manifest.downloadUrl.replace('2.1.31','3.0.0')}
  assert.equal((await choose(major,release)).installer.version,'3.0.0')
  for(const patch of [{draft:true},{prerelease:true},{assets:[]}]) assert.equal((await choose(manifest,{...release,...patch})).installer.url,manifest.downloadUrl)
  await assert.rejects(choose({...manifest,sha256:'0'.repeat(64)},release),/不一致/)
  await assert.rejects(choose({...manifest,size:data.length+1},release),/不一致/)
})

async function repairFixture(t, responder) {
  const directory=await temp(t),previous=join(directory,'installer.exe')
  const old=Buffer.from('known-old-setup'),oldHash=createHash('sha256').update(old).digest('hex')
  const installation={previous,version:'2.1.30',hash:oldHash}
  const calls=[],events=[]
  const fetchImpl=async (url,options)=>{
    calls.push([url,options.method,options.headers.Range]);assert.match(url,/WalangxStudio-Setup-2\.1\.30-x64\.exe$/)
    if(responder)return responder(url,options,old)
    return new Response(options.method==='HEAD'?null:old,{headers:{'content-length':String(old.length)}})
  }
  await writeFile(join(directory,name),data)
  const update=createInstallerUpdate({directory,installation,fetchImpl,notify:s=>events.push(s),retryMs:1})
  return {directory,installation,old,update,calls,events}
}

test('旧缓存缺失时补回当前版本，复用已验文件，重启前检查二次损坏',async t=>{
  const {update,calls,old,events}=await repairFixture(t)
  update.start(candidate);assert.equal((await update.settled()).phase,'ready')
  assert.deepEqual(await readFile(update.rollbackPath),old);assert.equal(calls.length,2)
  assert.ok(events.some(s=>s.rollback==='2.1.30' && s.phase==='downloading'))
  await writeFile(update.rollbackPath,'corrupt');assert.equal(await update.prepare(candidate),null)
  assert.equal(update.state.phase,'connecting');assert.equal((await update.settled()).phase,'ready')
  assert.equal(calls.length,4);update.start(candidate);await update.settled();assert.equal(calls.length,4)
})

test('旧缓存损坏时从官网转至 GitHub，原文件不被覆盖',async t=>{
  const {installation,update,old,calls}=await repairFixture(t,(url,opt,bytes)=>url.startsWith('https://walangx.cn/')?new Response(null,{status:404}):new Response(opt.method==='HEAD'?null:bytes,{headers:{'content-length':String(bytes.length)}}))
  await writeFile(installation.previous,'damaged');update.start(candidate);assert.equal((await update.settled()).phase,'ready')
  assert.match(calls.at(-1)[0],/^https:\/\/github.com\//);assert.deepEqual(await readFile(update.rollbackPath),old)
  assert.equal(await readFile(installation.previous,'utf8'),'damaged')
})

test('有效原安装包无需联网；断网或下载散列不匹配时不交接',async t=>{
  const valid=await repairFixture(t);await writeFile(valid.installation.previous,valid.old)
  valid.update.start(candidate);assert.equal((await valid.update.settled()).phase,'ready');assert.equal(valid.calls.length,0)
  for(const response of [()=>{throw Error('offline')},(_url,opt,bytes)=>new Response(opt.method==='HEAD'?null:Buffer.alloc(bytes.length),{headers:{'content-length':String(bytes.length)}})]){
    const {update,directory}=await repairFixture(t,response);update.start(candidate);assert.equal((await update.settled()).phase,'failed');assert.equal(await update.prepare(candidate),null)
    assert.deepEqual(await readFile(join(directory,name)),data)
  }
})

test('官网安装包中断时，GitHub 官方资产从零下载并校验', async t => {
  const directory=await temp(t)
  const source=websiteReleaseInfo(manifest,'2.1.30',true).installer
  const requests=[]
  const update=client(directory,async (address, {headers})=>{
    requests.push([address,headers.Range]);return requests.length===1?new Response(data.subarray(0,6),{headers:{etag:tag}}):new Response(data)
  })
  update.start(source)
  assert.equal((await update.settled()).phase,'ready')
  assert.deepEqual(requests,[[manifest.downloadUrl,undefined],['https://api.github.com/repositories/1482268028/releases/assets/17',undefined]])
  assert.deepEqual(await readFile(join(directory,name)),data)
})

test('断线后备用官方端点重新下载，重复点击只产生一项任务', async t => {
  const directory = await temp(t), requests = [], events = []
  const update = client(directory, async (address, { headers }) => {
    requests.push([address, headers.Range])
    return requests.length === 1 ? new Response(data.subarray(0, 6)) : new Response(data)
  }, events)
  assert(update.start(candidate))
  assert.equal(update.start(candidate), false)
  assert.equal((await update.settled()).phase, 'ready')
  assert.deepEqual(requests, [[candidate.url, undefined], [candidate.browserUrl, undefined]])
  assert(events.some(s => s.phase === 'retrying'))
  assert(events.some(s => s.phase === 'verifying'))
  assert.deepEqual(await readFile(join(directory, name)), data)
  assert.equal(await update.prepare({ ...candidate, hash: '0'.repeat(64) }), null)
  assert.equal(await update.prepare(candidate), join(directory, name))
  update.restore()
  await writeFile(join(directory, name), Buffer.alloc(data.length))
  assert.equal(await update.prepare(candidate), null)
  assert.equal(update.state.phase, 'failed')
})

test('用户暂停，重开后继续；服务端忽略 Range 时从头写入', async t => {
  const directory = await temp(t)
  const update = client(directory, async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(data.subarray(0, 6))
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
    },
  }), { headers: { etag: tag } }))
  update.start(candidate)
  for (let i = 0; i < 100 && (await stat(join(directory, part)).catch(() => null))?.size !== 6; i++) await delay(5)
  await update.pause()
  assert.equal(update.state.phase, 'paused')
  assert.equal(update.state.received, 6)
  const second = client(directory, async (_, { headers }) => { assert.equal(headers.Range, 'bytes=6-'); return new Response(data) })
  second.start(candidate)
  assert.equal((await second.settled()).phase, 'ready')
  const third = client(directory, () => { throw new Error('不应重新下载') })
  third.start(candidate)
  assert.equal((await third.settled()).phase, 'ready')
})

test('损坏、续传错位、异常下载来源都不进入安装阶段', async t => {
  const directory = await temp(t)
  for (const response of [new Response(Buffer.alloc(data.length)), tail(), Response.redirect('https://example.org/setup.exe')]) {
    const update = client(directory, () => response)
    update.start(candidate)
    assert.equal((await update.settled()).phase, 'failed')
    assert.equal(await update.prepare(candidate), null)
    assert.deepEqual(await readdir(directory), [])
  }
})

test('网络持续中断时有界重试，之后可手动重试', async t => {
  let count = 0
  const update = client(await temp(t), async () => ++count < 3 ? Response.error() : new Response(data))
  update.start(candidate)
  assert.equal((await update.settled()).phase, 'failed')
  assert.equal(count, 2)
  update.start(candidate)
  assert.equal((await update.settled()).phase, 'ready')
})

test('安装回执与版本及渠道绑定，回退文件损坏不退出', async t => {
  const directory = await temp(t)
  const info = { executable: join(directory, 'Walangx Studio.exe'), version: '2.1.30', localAppData: directory, packaged: true, release: true }
  assert.equal(installedApp(info), null)
  await mkdir(join(directory, 'resources'))
  const marker = join(directory, 'resources', 'studio-install.txt')
  await writeFile(marker, `2.1.30|CurrentUser|walangx-studio-updater\\installer.exe|${hash}`)
  const installation = installedApp(info)
  assert.equal(installation.hash, hash)
  assert.equal(installedApp({ ...info, live: true }), null)
  assert.equal(installedApp({ ...info, version: '2.0.0' }), null)
  await mkdir(dirname(installation.previous), { recursive: true })
  await writeFile(installation.previous, 'broken')
  await assert.rejects(prepareHandoff({ directory, installation, asset: candidate }), /校验失败/)
})
