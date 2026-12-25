import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, unlink, writeFile, statfs } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { disposeResponse, routeDiagnostics } from './update-network.mjs'
import { downloadSpeedPolicy, throughputWindow, worthwhileSwitch } from './update-throughput.mjs'

export const repository = 'Ruoaowin/Canvas-Map-of-the-Universe'
const repositoryId = 1482268028
const api = `https://api.github.com/repositories/${repositoryId}/releases`
const site = 'https://walangx.cn'
export const latestEndpoint = `${site}/api/desktop-studio/update/latest`
export const manualDownload = `${site}/downloads/studio/windows-x64`
export const githubEndpoint = `${api}/latest`
const versionPattern = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/
const allowedCdn = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const headers = { 'User-Agent': 'walangx-studio-updater', Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' }
const maximumSize = 1024 * 1024 * 1024

export function newer(version, current) {
  if (!versionPattern.test(version) || !versionPattern.test(current)) return false
  const before = current.split('.').map(Number)
  const result = version.split('.').map((v, index) => Number(v) - before[index]).find(n => n !== 0)
  return result > 0
}

// Only project-controlled metadata supplies asset identity. IPC carries a version, never a URL or filename.
export function releaseInfo(release, current, installed) {
  const version = String(release?.tag_name || '').replace(/^v/, '')
  if (release?.draft || release?.prerelease || !versionPattern.test(version)) throw new Error('未取得有效的正式版本')
  const url = `https://github.com/${repository}/releases/tag/v${version}`
  const name = `WalangxStudio-Setup-${version}-x64.exe`
  const matches = Array.isArray(release.assets) ? release.assets.filter(a => a?.name === name) : []
  const asset = matches.length === 1 ? matches[0] : null
  const browserUrl = `https://github.com/${repository}/releases/download/v${version}/${name}`
  const valid = installed && newer(version, current) && release.tag_name === `v${version}` &&
    release.draft === false && release.prerelease === false && release.html_url === url &&
    asset?.state === 'uploaded' && Number.isSafeInteger(asset.id) && asset.id > 0 &&
    asset.browser_download_url === browserUrl && Number.isSafeInteger(asset.size) && asset.size > 0 &&
    asset.size <= maximumSize && /^sha256:[a-f0-9]{64}$/.test(asset.digest)
  const installer = valid ? { version, name, assetId: asset.id, size: asset.size, hash: asset.digest.slice(7), url: `${api}/assets/${asset.id}`, browserUrl } : null
  return { installer, notice: {
    ok: true, version, url, title: String(release.name || `浪浪创意工作台 ${version}`).slice(0, 200),
    publishedAt: String(release.published_at || ''), notes: String(release.body || '').slice(0, 4000),
    installed: !!installed, size: installer?.size || 0,
  } }
}

// The web manifest describes a single stable Win64 release. Rebuild both
// destinations locally instead of following download URLs from arbitrary metadata.
export function websiteReleaseInfo(manifest, current, installed) {
  const { version, size, sha256, assetId, publishedAt } = manifest || {}
  const name = `WalangxStudio-Setup-${version}-x64.exe`
  const url = `${site}/downloads/studio/${name}`
  if (manifest?.schema !== 1 || manifest.repositoryId !== repositoryId || manifest.platform !== 'win32' || manifest.arch !== 'x64' ||
      manifest.draft !== false || manifest.prerelease !== false || typeof version !== 'string' || !versionPattern.test(version) ||
      manifest.fileName !== name || manifest.downloadUrl !== url || !Number.isSafeInteger(assetId) || assetId <= 0 ||
      !Number.isSafeInteger(size) || size < 1 || size > maximumSize || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) throw new Error('官网更新信息校验失败')
  const installer = installed && newer(version, current)
    ? { version, name, assetId, size, hash: sha256, url, browserUrl: `${api}/assets/${assetId}` } : null
  return { installer, notice: {
    ok: true, version, url: manualDownload, title: String(manifest.title || `浪浪创意工作台 ${version}`).slice(0, 200),
    notes: String(manifest.notes || '').slice(0, 4000), publishedAt, installed: !!installed, size: installer?.size || 0,
  } }
}

class UpdateError extends Error {}
class RouteError extends Error {
  constructor(reason, options = {}) { super(reason); this.reason = reason; Object.assign(this, options) }
}
const makeRoute = (source, mode, url, kind) => ({ source, mode, url, kind })
const mirrorRoute = (url, mode) => makeRoute('mirror', mode, url, 'mirror')
const githubRoutes = (asset, mode, browserFirst = false) => {
  const apiAsset = makeRoute('github', mode, `${api}/assets/${asset.assetId}`, 'api')
  const browser = makeRoute('github', mode, `https://github.com/${repository}/releases/download/v${asset.version}/${asset.name}`, 'browser')
  if (!asset.assetId) return [browser]
  return browserFirst ? [browser, apiAsset] : [apiAsset, browser]
}
const routeId = route => `${route.mode} ${route.url}`
const modesAfter = mode => mode === 'direct' ? ['direct', 'system'] : ['system', 'direct']
const plainRequest = (url, { mode: _route, ...options }) => fetch(url, options)

async function readMetadata(route, fetchImpl, signal, timeout) {
  const deadline = AbortSignal.timeout(timeout)
  const combined = AbortSignal.any([signal, deadline])
  let reply
  try {
    reply = await fetchImpl(route.url, { headers: { Accept: 'application/json', 'User-Agent': 'walangx-studio-update-check' },
      mode: route.mode, redirect: 'error', signal: combined })
    if (!reply.ok) throw httpError(reply.status)
    const chunks = []
    let size = 0
    for await (const chunk of reply.body) {
      combined.throwIfAborted()
      size += chunk.length
      if (size > 512 * 1024) throw new RouteError('metadata-invalid')
      chunks.push(chunk)
    }
    combined.throwIfAborted()
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw new RouteError('metadata-invalid') }
  } catch (error) {
    signal.throwIfAborted()
    throw deadline.aborted ? new RouteError('response-timeout') : error
  } finally { await disposeResponse(reply) }
}

export async function checkRelease(current, installed, { endpoint = latestEndpoint, fetchImpl = plainRequest,
  signal = new AbortController().signal, metadataTimeoutMs = 4500 } = {}) {
  // A developer fixture may display a notice; it never authorizes an executable.
  if (endpoint !== latestEndpoint) return releaseInfo(await readMetadata(makeRoute('fixture', 'system', endpoint), fetchImpl, signal, metadataTimeoutMs), current, false)
  async function discover(source, url, modes, parse) {
    const failures = []
    for (const mode of modes) {
      const route = makeRoute(source, mode, url)
      try {
        const metadata = await readMetadata(route, fetchImpl, signal, metadataTimeoutMs)
        try {
          const result = parse(metadata, '0.0.0', true)
          if (!result.installer) throw new RouteError('metadata-invalid')
          return { ...result, route, failures }
        } catch { throw new RouteError('metadata-invalid') }
      } catch (error) {
        signal.throwIfAborted()
        failures.push({ ...routeDiagnostics(route), reason: error.reason ?? 'network' })
        // The authoritative origin already replied. A proxy is not a cure for invalid/absent metadata.
        if (error.reason === 'metadata-invalid' || error.reason === 'http-missing') break
      }
    }
    return { failures }
  }
  const [web, github] = await Promise.all([
    discover('mirror', latestEndpoint, ['direct', 'system'], websiteReleaseInfo),
    discover('github', githubEndpoint, ['system', 'direct'], releaseInfo),
  ])
  signal.throwIfAborted()
  const w = web.installer, g = github.installer
  if (!w && !g) throw Object.assign(new UpdateError('官网和备用更新源暂时不可用，请稍后重试。'),
    { routeFailures: [...web.failures, ...github.failures] })
  if (w && g && w.version === g.version && (w.assetId !== g.assetId || w.hash !== g.hash || w.size !== g.size)) {
    throw new UpdateError('官网与 GitHub 的同版本安装包身份不一致，本次检查未通过。')
  }
  const selected = !w || (g && newer(g.version, w.version)) ? github : web
  const coverage = w && g ? 'both' : w ? 'mirror-only' : 'github-only'
  // Avoid advertising a stale mirror or an unproven exact-version path.
  const routes = []
  if (selected === web) routes.push(...modesAfter(web.route.mode).map(mode => mirrorRoute(w.url, mode)))
  else {
    // GitHub may win discovery because the domestic metadata endpoint was
    // briefly unavailable or its cached manifest was older. The official
    // exact-version package URL is still a valid measured fallback: its bytes
    // are checked against the GitHub release identity before handoff.
    const official = `${site}/downloads/studio/${selected.installer.name}`
    routes.push(mirrorRoute(official, 'direct'))
  }
  for (const mode of modesAfter(github.route?.mode ?? 'system')) routes.push(...githubRoutes(selected.installer, mode))
  const offer = installed && newer(selected.notice.version, current)
  return { installer: offer ? { ...selected.installer, routes } : null, notice: {
    ...selected.notice, installed: !!installed, size: offer ? selected.installer.size : 0,
    coverage, mirrorAvailable: selected === web, ...routeDiagnostics(selected.route),
    decision: coverage !== 'both' ? coverage : w.version === g.version ? 'mirror-matches' : selected === github ? 'mirror-older' : 'mirror-newer',
    routeFailures: [...web.failures, ...github.failures],
  } }
}

async function inspect(path, directory = false) {
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return null
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      (await realpath(path)).toLowerCase() !== resolve(path).toLowerCase()) throw new UpdateError('更新目录异常，请检查本机存储。')
  return info
}

async function verified(path, asset, signal) {
  signal?.throwIfAborted()
  if ((await inspect(path))?.size !== asset.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  signal?.throwIfAborted()
  return hash.digest('hex') === asset.hash
}

const diskError = error => ['ENOSPC', 'EACCES', 'EPERM', 'EIO', 'EROFS'].includes(error?.code)
const httpError = status => new RouteError(status === 404 || status === 410 ? 'http-missing' :
  status === 408 || status === 429 || status >= 500 ? 'http-temporary' : 'http-rejected')
const strongEtag = text => typeof text === 'string' && /^"[!#-~]{1,200}"$/.test(text) ? text : null
const redirection = status => [301, 302, 303, 307, 308].includes(status)
const byteRange = (start, end, size) => `bytes ${start}-${end}/${size}`
const identityEncoding = response => [null, 'identity'].includes(response.headers.get('content-encoding')?.toLowerCase() ?? null)
const matchesLength = (response, bytes) => {
  const value = response.headers.get('content-length')
  return value === null || (/^\d+$/.test(value) && Number(value) === bytes)
}

// CDN query strings are transient credentials. Keep only the scoped object key,
// never a CDN URL usable as an entry point or its signed query.
function cdnObject(url) {
  if (!allowedCdn.has(url.hostname)) return null
  const match = /^\/(github-production-release-asset(?:-[a-f0-9]+)?)\/(\d+)\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname)
  return match && match[2] === String(repositoryId) ? `${url.hostname}${url.pathname}` : null
}

async function countExact(response, expected, signal) {
  let bytes = 0
  for await (const data of response.body ?? []) {
    signal.throwIfAborted()
    bytes += data.length
    if (bytes > expected) return false
  }
  signal.throwIfAborted()
  return bytes === expected
}

async function requestAsset(fetchImpl, route, asset, signal, { resume, sample = 0, method = 'GET' } = {}) {
  const send = (url, extra) => {
    signal.throwIfAborted()
    return fetchImpl(url, { method, mode: route.mode, redirect: 'manual', signal, headers: { ...headers, ...extra } })
  }
  const restart = () => new RouteError('resume-identity', { reset: true })
  const sampleHeaders = sample ? { Range: `bytes=0-${sample - 1}` } : undefined
  let url = route.url, object = 'entry'
  for (let hop = 0; hop <= 3; hop++) {
    let response
    if (resume && object !== 'entry') {
      if (object !== resume.object) throw restart()
      // Resolve the fixed official entry without any old Range. A one-byte GET
      // proves the refreshed CDN URL still names our exact strong representation
      // before sending its actual offset; do not assume HEAD works on signed URLs.
      const proof = await send(url, { Range: 'bytes=0-0' })
      try {
        if (proof.status === 416 || proof.status === 200) throw restart()
        if (redirection(proof.status)) throw restart()
        if (proof.status !== 206) throw httpError(proof.status)
        if (strongEtag(proof.headers.get('etag')) !== resume.tag || !identityEncoding(proof) || !matchesLength(proof, 1) ||
            proof.headers.get('content-range') !== byteRange(0, 0, asset.size) || !await countExact(proof, 1, signal)) throw restart()
      } finally { await disposeResponse(proof) }
      response = await send(url, { Range: `bytes=${resume.bytes}-`, 'If-Range': resume.tag })
      if (redirection(response.status)) {
        await disposeResponse(response)
        throw restart() // Never forward the offset to another redirect target.
      }
    } else {
      response = await send(url, sampleHeaders ?? (resume?.object === 'entry'
        ? { Range: `bytes=${resume.bytes}-`, 'If-Range': resume.tag } : undefined))
    }
    if (!redirection(response.status)) {
      if (resume && object !== resume.object) {
        if (response.status === 200 || response.status === 206 || response.status === 416) {
          await disposeResponse(response)
          throw restart()
        }
      }
      return { response, object }
    }
    await disposeResponse(response)
    let next
    try { next = new URL(response.headers.get('location')) } catch { throw new UpdateError('下载重定向地址无效。') }
    const browser = githubRoutes(asset, route.mode, true)[0].url
    const stable = cdnObject(next)
    if (next.protocol !== 'https:' || next.port || next.username || next.password || next.hash || route.source !== 'github' ||
        (next.href !== browser && !stable)) throw new UpdateError('下载来源异常，已停止更新。')
    if (resume && resume.object === 'entry') throw restart()
    object = stable ?? 'entry'
    url = next.href
  }
  throw new UpdateError('下载地址重定向过多，请稍后重试。')
}

async function removePartial(part) {
  for (const path of [part, `${part}.resume`]) if (await inspect(path)) await unlink(path)
}

async function smallJson(path) {
  const info = await inspect(path)
  if (!info || info.size > 1024) return null
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(1025)
    const { bytesRead } = await file.read(buffer)
    return bytesRead > 1024 ? null : JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
  } catch (error) { if (!(error instanceof SyntaxError)) throw error; return null }
  finally { await file.close() }
}

async function resumeInfo(part, route, asset) {
  const bytes = (await inspect(part))?.size || 0
  if (!bytes || bytes >= asset.size) return null
  const value = await smallJson(`${part}.resume`)
  if (value?.route !== routeId(route) || value.assetId !== (asset.assetId ?? null) || value.size !== asset.size || !strongEtag(value.tag)) return null
  // The pre-revision format only marked a response at the fixed entry. Its
  // filename already scopes the record to version, x64 and expected SHA-256.
  if (value.object === undefined) return { bytes, tag: value.tag, object: 'entry' }
  if (value.version === asset.version && value.hash === asset.hash && value.name === asset.name && value.platform === 'win32' && value.arch === 'x64' &&
      (value.object === 'entry' || (route.source === 'github' && asset.assetId && [...allowedCdn].some(host => {
        if (typeof value.object !== 'string' || !value.object.startsWith(`${host}/`)) return false
        try { return cdnObject(new URL(`https://${value.object}`)) === value.object } catch { return false }
      })))) {
    return { bytes, tag: value.tag, object: value.object }
  }
  return null
}

async function preferPartial(routes, part, preferred) {
  const remembered = preferred ?? await smallJson(`${part}.resume`).then(value => routes.find(route => routeId(route) === value?.route))
  return [...new Map([...(remembered ? [remembered] : []), ...routes].map(route => [routeId(route), route])).values()]
}

async function transfer(fetchImpl, route, asset, part, signal, report, { responseMs, timeoutMs }, slowPolicy) {
  const resume = await resumeInfo(part, route, asset)
  if (!resume) await removePartial(part)
  let offset = resume?.bytes || 0
  report(offset, true, 'connecting')
  const deadline = new AbortController()
  const combined = AbortSignal.any([deadline.signal, signal])
  let reason = 'response-timeout'
  let timer = setTimeout(() => deadline.abort(), responseMs)
  let response, file, watchTimer, probeJob, sampling, appendBase = 0, readComplete = false
  const stopped = new AbortController()
  const monitorSignal = AbortSignal.any([stopped.signal, combined])
  try {
    const result = await requestAsset(fetchImpl, route, asset, combined, { resume })
    response = result.response
    clearTimeout(timer)
    const etag = strongEtag(response.headers.get('etag'))
    const resumed = response.status === 206
    if (response.status === 416 && offset) throw new RouteError('range-rejected', { reset: true })
    if (response.status !== 200 && !resumed) throw httpError(response.status)
    if (resumed && (!resume || etag !== resume.tag || response.headers.get('content-range') !== byteRange(offset, asset.size - 1, asset.size))) {
      throw new RouteError('range-invalid', { reset: !!offset, discard: true })
    }
    if (!resumed && offset) {
      // A 200 in response to Range is a complete replacement, never an append.
      await removePartial(part)
      offset = 0
    }
    if (!response.body || !identityEncoding(response) || !matchesLength(response, asset.size - offset)) {
      throw new RouteError('size-mismatch', { reset: resumed, discard: true })
    }
    combined.throwIfAborted()
    file = await open(part, resumed ? 'r+' : 'wx', 0o600)
    if ((await file.stat()).size !== offset) throw new UpdateError('下载缓存已变化，请重试。')
    if (resumed) appendBase = offset
    if (!resumed && etag && (result.object === 'entry' || (route.source === 'github' && asset.assetId))) {
      await writeFile(`${part}.resume`, JSON.stringify({ route: routeId(route), object: result.object, tag: etag,
        assetId: asset.assetId ?? null, size: asset.size, version: asset.version, hash: asset.hash, name: asset.name,
        platform: 'win32', arch: 'x64' }), { flag: 'wx', mode: 0o600 })
    }
    const tracker = slowPolicy && throughputWindow(slowPolicy.policy, offset)
    if (tracker) {
      watchTimer = setInterval(() => {
        if (monitorSignal.aborted || offset >= asset.size) return
        const point = tracker.measure(asset.size)
        slowPolicy.measure(point, sampling === true)
        if (point.slow && !point.writing && !probeJob && slowPolicy.canProbe()) {
          sampling = true
          probeJob = slowPolicy.sample(point, monitorSignal, () => tracker.measure(asset.size)).then(async next => {
            if (!next || monitorSignal.aborted) return
            // Respect the same switch backoff, with the original stream still
            // writing. Recheck the economics after the delay and any progress.
            await delay(slowPolicy.retryMs, undefined, { signal: monitorSignal })
            const current = tracker.measure(asset.size)
            const enable = worthwhileSwitch(slowPolicy.policy, current, next, asset.size)
            slowPolicy.decision(enable, current, next)
            if (enable) {
              reason = new RouteError('slow-transfer', { next: next.route, throughput: current.bps })
              deadline.abort(reason)
            }
          }).catch(error => {
            if (!monitorSignal.aborted) { reason = error; deadline.abort(error) }
          }).finally(() => { sampling = false; probeJob = null })
        }
      }, slowPolicy.policy.tickMs)
    }
    combined.throwIfAborted()
    report(offset, true)
    reason = 'no-progress'
    const armIdle = () => { timer = setTimeout(() => deadline.abort(), timeoutMs) }
    armIdle()
    for await (const chunk of response.body) {
      combined.throwIfAborted()
      if (!chunk.length) continue
      clearTimeout(timer) // Local filesystem backpressure is not a network stall.
      tracker?.writing()
      if (offset + chunk.length > asset.size) throw new RouteError('size-mismatch', { discard: true })
      let written = 0
      while (written < chunk.length) {
        combined.throwIfAborted()
        const { bytesWritten } = await file.write(chunk, written, chunk.length - written, offset)
        if (!bytesWritten) throw new UpdateError('写入更新缓存失败，请检查磁盘。')
        offset += bytesWritten
        written += bytesWritten
      }
      tracker?.committed(offset)
      armIdle()
      report(offset, false)
    }
    combined.throwIfAborted()
    if (offset !== asset.size) throw new RouteError('truncated')
    clearTimeout(timer)
    await file.sync()
    readComplete = true
  } catch (error) {
    signal.throwIfAborted()
    if (!deadline.signal.aborted && appendBase && (error.reason === 'truncated' ||
        (!diskError(error) && !(error instanceof UpdateError || error instanceof RouteError)))) {
      throw new RouteError('truncated', { reset: true })
    }
    throw deadline.signal.aborted ? (typeof reason === 'string' ? new RouteError(reason) : reason) : error
  } finally {
    stopped.abort()
    clearInterval(watchTimer)
    clearTimeout(timer)
    try {
      // A 206 that did not complete its promised body never leaves newly
      // appended bytes as the next resume point. Keep its prior checkpoint.
      if (file && appendBase && !readComplete) await file.truncate(appendBase)
    } finally {
      await file?.close()
      await disposeResponse(response)
      await probeJob
    }
  }
}

// The hash recorded by NSIS when this version was installed is the trust anchor.
// Never infer the rollback version from the latest release or replace the NSIS cache.
async function rollbackFile(installation, directory, fetchImpl, signal, report, timing) {
  const { version, hash, previous } = installation
  if (!versionPattern.test(version) || !/^[a-f0-9]{64}$/.test(hash)) throw new UpdateError('当前安装记录异常，请手动覆盖安装。')
  const name = `WalangxStudio-Setup-${version}-x64.exe`
  const cached = join(directory, name)
  for (const path of [previous, cached]) {
    signal.throwIfAborted()
    const size = (await inspect(path).catch(() => null))?.size
    if (size && size <= maximumSize && await verified(path, { size, hash }, signal).catch(() => false)) return path
  }
  const url = `${site}/downloads/studio/${name}`
  const identity = { hash, name, version }
  const part = `${cached}.${hash}.part`
  const routes = await preferPartial([mirrorRoute(url, 'direct'), mirrorRoute(url, 'system'),
    ...githubRoutes(identity, 'system'), ...githubRoutes(identity, 'direct')], part)
  const missing = new Set()
  for (const route of routes) {
    if (missing.has(route.url)) continue
    signal.throwIfAborted()
    const details = routeDiagnostics(route)
    report('connecting', { ...details, received: 0, total: 0 })
    try {
      const { response: head } = await requestAsset(fetchImpl, route, identity,
        AbortSignal.any([signal, AbortSignal.timeout(timing.responseMs)]), { method: 'HEAD' })
      await disposeResponse(head)
      const size = Number(head.headers.get('content-length'))
      if (head.status === 404 || head.status === 410) missing.add(route.url)
      if (head.status !== 200 || !Number.isSafeInteger(size) || size <= 0 || size > maximumSize) continue
      const asset = { ...identity, size }
      await transferWithReset(fetchImpl, route, asset, part, signal,
        (received, _reset, phase = 'downloading') => report(phase, { ...details, received, total: size }), timing)
      report('verifying', { ...details, received: size, total: size })
      if (!await verified(part, asset, signal)) {
        await removePartial(part)
        continue
      }
      signal.throwIfAborted()
      await inspect(cached)
      await rename(part, cached)
      await removePartial(part)
      return cached
    } catch (error) {
      signal.throwIfAborted()
      if (diskError(error) || error instanceof UpdateError) throw error
    }
  }
  throw new UpdateError(`未能取得与 v${version} 安装记录一致的回滚包。已保留当前版本和新版下载，请重试或手动安装。`)
}

async function transferWithReset(fetchImpl, route, asset, part, signal, report, timing, slowPolicy) {
  for (let n = 0; n < 2; n++) {
    try { return await transfer(fetchImpl, route, asset, part, signal, report, timing, slowPolicy) }
    catch (error) {
      if (error.reset || error.discard || error instanceof UpdateError) await removePartial(part)
      signal.throwIfAborted()
      if (n || !error.reset) throw error
      report(0, true, 'connecting')
    }
  }
}

async function measureRoute(fetchImpl, route, asset, policy, signal) {
  const expected = Math.min(policy.probeBytes, asset.size - 1)
  const started = performance.now()
  const deadline = AbortSignal.timeout(policy.probeMs)
  const combined = AbortSignal.any([signal, deadline])
  let response
  try {
    const result = await requestAsset(fetchImpl, route, asset, combined, { sample: expected })
    response = result.response
    if (response.status !== 206) throw (response.status === 200 ? new RouteError('probe-no-range') : httpError(response.status))
    if (response.headers.get('content-range') !== byteRange(0, expected - 1, asset.size) || !identityEncoding(response) ||
        !matchesLength(response, expected) || !strongEtag(response.headers.get('etag')) || !await countExact(response, expected, combined)) {
      throw new RouteError('probe-identity')
    }
    const ms = Math.max(1, Math.round(performance.now() - started))
    return { route, ms, bytes: expected, bps: Math.round(expected * 1000 / ms) }
  } catch (error) {
    signal.throwIfAborted()
    return { route, ms: Math.round(performance.now() - started), bytes: 0, bps: 0,
      reason: deadline.aborted ? 'probe-timeout' : error.reason ?? (error instanceof UpdateError ? 'probe-untrusted' : 'network') }
  } finally { await disposeResponse(response) }
}

const routeMessage = {
  'response-timeout': '等待服务器响应超时', 'no-progress': '下载一段时间没有收到数据',
  'http-missing': '服务器没有此版本安装包', 'http-temporary': '服务器暂时不能提供安装包',
  'http-rejected': '服务器拒绝了下载请求', 'size-mismatch': '下载体积与正式发布不一致',
  'range-invalid': '服务器返回的续传范围不正确', 'truncated': '下载未达到正式发布的体积',
  'slow-transfer': '原线路持续低速，已测得更快的备用线路',
  network: '网络请求未完成',
}
const controlReason = { pause: new Error('paused'), cancel: new Error('cancelled') }

export async function checkUpdateSpace(directory,size,inspectDisk=statfs){
  // The feed exposes compressed bytes only. Reserve above the current 536 MiB
  // footprint; NSIS checks its exact expanded payload again before replacement.
  const required=2*Math.max(size,640*1024**2)
  let available
  try{const disk=await inspectDisk(directory);available=disk.bavail*disk.bsize}catch{}
  if(!Number.isFinite(available)||!Number.isSafeInteger(required)||available<required){
    const free=Number.isFinite(available)?`${Math.floor(available/1048576)} MB`:'无法读取'
    throw Object.assign(new Error(`已暂停更新：${directory} 可用 ${free}，需保留双倍空间（至少 ${Math.ceil(required/1048576)} MB）。清理后继续。`),{code:'UPDATE_SPACE'})
  }
}

export function createInstallerUpdate({ directory, notify, installation = null, fetchImpl = plainRequest,
  retryMs = 700, responseMs = 8000, timeoutMs = 15000, speedPolicy = {}, trace = () => {} }) {
  const timing = { responseMs, timeoutMs }
  const policy = { ...downloadSpeedPolicy, ...speedPolicy }
  let state = { phase: 'idle', version: '' }
  let candidate = null
  let active = null
  let controller = null
  function publish(phase, metrics = {}) {
    state = { ...state, phase, speed: 0, eta: null, error: '', ...metrics }
    notify(state)
  }
  const pathFor = asset => join(directory, asset.name)
  let rollbackPath
  async function ready(asset,signal) {
    signal.throwIfAborted()
    if (installation) {
      if (!newer(asset.version, installation.version)) throw new UpdateError('目标版本必须高于当前安装版本。')
      rollbackPath = await rollbackFile(installation,directory,fetchImpl,signal,
        (phase, metrics) => publish(phase, { ...metrics, rollback: installation.version }), timing)
    }
    signal.throwIfAborted()
    candidate = asset
    publish('ready', { received: asset.size, total: asset.size, rollback: '', reason: '',
      ...(state.targetSource ?? {}) })
  }
  let resumeRoute
  let activeAsset
  async function download(asset, signal) {
    const target = pathFor(asset)
    const part = `${target}.${asset.hash}.part`
    const spare = `${part}.switch`
    const taskStart = performance.now()
    const record = (event, fields) => trace({ event, ms: Math.round(performance.now() - taskStart), ...fields })
    let last = 0, lastBytes = 0, speed = 0, currentRoute, activePart = part
    const provisional = asset.url.startsWith(`${site}/`) ? [mirrorRoute(asset.url, 'direct'), ...githubRoutes(asset, 'system')] : githubRoutes(asset, 'system')
    const skipped = new Set()
    const failures = []
    function nextFailure(error, route) {
      const reason = error.reason ?? 'network'
      failures.push({ ...routeDiagnostics(route), reason })
      // A definitive missing asset or a content mismatch is not cured by a proxy.
      if (['http-missing', 'size-mismatch', 'range-invalid'].includes(reason)) skipped.add(route.url)
      return reason
    }
    function progress(received, reset, phase = 'downloading') {
      const now = performance.now()
      if (!reset && now - last < 320 && received < asset.size) return
      const rate = (received - lastBytes) * 1000 / Math.max(1, now - last)
      speed = reset ? 0 : speed ? speed * .7 + rate * .3 : rate
      last = now
      lastBytes = received
      publish(phase, { received, speed: Math.round(speed), eta: speed > 0 ? Math.ceil((asset.size - received) / speed) : null })
    }
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await inspect(directory, true)
      await checkUpdateSpace(directory,asset.size)
      if(installation&&process.env.LOCALAPPDATA)await checkUpdateSpace(process.env.LOCALAPPDATA,asset.size)
      if (await inspect(target)) {
        publish('verifying')
        if (await verified(target, asset, signal)) {
          await ready(asset, signal)
          return
        }
        await unlink(target)
      }
      const paths = asset.routes ?? provisional
      const checkpoint = await smallJson(`${part}.resume`)
      const checkpointRoute = paths.find(route => routeId(route) === checkpoint?.route)
      const spareMarker = await smallJson(`${spare}.resume`)
      const spareRoute = paths.find(route => routeId(route) === spareMarker?.route)
      const checkpointBytes = checkpointRoute && (await resumeInfo(part, checkpointRoute, asset))?.bytes || 0
      const spareBytes = spareRoute && (await resumeInfo(spare, spareRoute, asset))?.bytes || 0
      const preferred = resumeRoute ?? (spareBytes > checkpointBytes ? spareRoute : checkpointBytes ? checkpointRoute : undefined)
      const routes = await preferPartial(paths, part, preferred)
      const attempted = new Set(), sampled = new Set()
      // A prior slow switch keeps an independent original checkpoint. Never
      // choose its file for a different route merely because of a paused task.
      const switchedBefore = !!(await inspect(spare) || spareMarker)
      let attempts = 0, probes = 0, switched = switchedBefore, preDelayed = false
      let switchedFrom = switchedBefore && checkpointBytes ? routeId(checkpointRoute) : null
      while (attempts < 6 && routes.length) {
        const route = routes.shift()
        if (skipped.has(route.url) || attempted.has(routeId(route))) continue
        signal.throwIfAborted()
        const details = routeDiagnostics(route)
        if (attempts) {
          publish('retrying', { attempt: attempts, fromSource: currentRoute?.source, ...details,
            reason: failures.at(-1)?.reason, routeFailures: failures.slice() })
          if (!preDelayed) await delay(retryMs * 2 ** Math.min(2, attempts - 1), undefined, { signal })
        }
        preDelayed = false
        currentRoute = route
        resumeRoute = route
        attempts++
        attempted.add(routeId(route))
        const transferPart = switched && routeId(route) !== switchedFrom ? spare : part
        activePart = transferPart
        const probePath = next => `${next.source}/${next.mode}`
        const nextProbes = () => routes.filter(next => next.source !== route.source && !attempted.has(routeId(next)) &&
          !sampled.has(probePath(next)) && !skipped.has(next.url))
        let health = ''
        const slowPolicy = {
          policy, retryMs: retryMs * 2 ** Math.min(2, attempts - 1),
          canProbe: () => !switched && attempts < 6 && probes < policy.probeLimit && nextProbes().length > 0,
          decision(switchRoute, point, next) {
            record('decision', { ...details, ...point, alternate: routeDiagnostics(next.route),
              alternateBps: next.bps, decision: switchRoute ? 'switch' : 'keep-source-after-backoff' })
          },
          measure(point, probing) {
            record('throughput', { ...details, ...point, probing })
            const nextHealth = probing ? 'probing' : point.slow ? 'slow' : ''
            if (nextHealth === health) return
            health = nextHealth
            publish('downloading', { ...details, received: point.received, speed: point.bps,
              reason: '', linkHealth: health })
          },
          async sample(point, probeSignal, currentPoint) {
            for (const next of nextProbes()) {
              probeSignal.throwIfAborted()
              const lastPoint = currentPoint()
              if (probes >= policy.probeLimit || !lastPoint.slow || lastPoint.writing) return null
              if (sampled.has(probePath(next))) continue
              probes++
              sampled.add(probePath(next))
              record('probe-start', { active: details, candidate: routeDiagnostics(next), throughput: point.bps })
              const result = await measureRoute(fetchImpl, next, asset, policy, probeSignal)
              probeSignal.throwIfAborted()
              const current = currentPoint()
              const acceptable = worthwhileSwitch(policy, current, result, asset.size)
              record('probe-result', { ...routeDiagnostics(next), currentBps: current.bps,
                bps: result.bps, bytes: result.bytes, durationMs: result.ms, decision: acceptable ? 'candidate' : result.reason ?? 'keep-source' })
              if (acceptable) return result
            }
            return null
          },
        }
        record('attempt', { ...details, attempt: attempts })
        publish('connecting', { ...details, linkHealth: '' })
        let complete = false
        try {
          await transferWithReset(fetchImpl, route, asset, transferPart, signal, progress, timing, slowPolicy)
          complete = true
        } catch (error) {
          signal.throwIfAborted()
          if (diskError(error) || error instanceof UpdateError) throw error
          nextFailure(error, route)
          if (error.reason === 'slow-transfer') {
            switched = true
            switchedFrom = routeId(route)
            preDelayed = true
            record('switch', { from: details, to: routeDiagnostics(error.next), throughput: error.throughput,
              retainedBytes: (await inspect(part))?.size || 0 })
            routes.unshift(error.next)
          }
        }
        if (!complete) continue
        publish('verifying', { reason: '', linkHealth: '' })
        if (!await verified(transferPart, asset, signal)) {
          await removePartial(transferPart)
          throw new UpdateError('安装包 SHA-256 校验失败，已清除损坏的下载。')
        }
        signal.throwIfAborted()
        await rename(transferPart, target)
        await removePartial(spare)
        await removePartial(part)
        publish('verifying', { targetSource: details })
        await ready(asset, signal)
        return
      }
      const reasons = [...new Set(failures.map(({ reason }) => routeMessage[reason] ?? routeMessage.network))]
      throw new UpdateError(`无法完成下载：${reasons.join('；') || '无可用来源'}。请重试或使用官方手动下载。`)
    } catch (error) {
      let received = state.rollback ? state.received : 0, retainedDetails
      if (!state.rollback && signal.reason !== controlReason.cancel) {
        for (const path of [part, spare]) {
          const marker = await smallJson(`${path}.resume`).catch(() => null)
          const route = (asset.routes ?? provisional).find(r => routeId(r) === marker?.route)
          const checkpoint = route && await resumeInfo(path, route, asset).catch(() => null)
          if (!checkpoint || checkpoint.bytes < received) continue
          received = checkpoint.bytes
          resumeRoute = route
          retainedDetails = routeDiagnostics(route)
        }
      }
      if (!state.rollback && !received && signal.reason === controlReason.pause) {
        received = (await inspect(activePart).catch(() => null))?.size || 0 // actual bytes; next attempt may need a clean restart
      }
      record('settling', { received, reason: signal.aborted ? signal.reason.message : failures.at(-1)?.reason, ...(retainedDetails || {}) })
      if (signal.reason === controlReason.cancel) {
        try {
          if (state.rollback) {
            const oldPart = join(directory, `WalangxStudio-Setup-${installation.version}-x64.exe.${installation.hash}.part`)
            await removePartial(oldPart)
          }
          await removePartial(part)
          await removePartial(`${part}.switch`)
          resumeRoute = undefined
          publish('cancelled', { received: 0, rollback: '', reason: '', linkHealth: '' })
        } catch { publish('failed', { received, error: '未能清理此更新任务的下载缓存。' }) }
      } else if(error.code==='UPDATE_SPACE'||error.code==='ENOSPC'){
        publish('paused',{...retainedDetails,received,reason:'disk-space',linkHealth:'',error:error.code==='UPDATE_SPACE'?error.message:'空间不足，已暂停更新，请清理后继续。'})
      } else if (signal.reason === controlReason.pause) {
        if (!state.rollback && !received && state.targetSource) received = asset.size
        publish('paused', { ...retainedDetails, received, reason: '', linkHealth: '' })
      } else publish('failed', { ...retainedDetails, received, linkHealth: '', reason: failures.at(-1)?.reason, routeFailures: failures,
        error: error instanceof UpdateError ? error.message : error.code === 'ENOSPC' ? '磁盘空间不足，请清理后继续。' :
          diskError(error) ? '请检查更新目录和磁盘空间后重试。' : '下载中断，请检查网络后重试。' })
    }
  }
  return {
    get state() { return state },
    get rollbackPath() { return rollbackPath },
    start(asset) {
      if (active || state.phase === 'installing') return false
      if (!versionPattern.test(asset?.version) || asset.name !== `WalangxStudio-Setup-${asset.version}-x64.exe` ||
          !/^[a-f0-9]{64}$/.test(asset.hash) || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > maximumSize ||
          (installation && !newer(asset.version, installation.version))) return false
      const same = activeAsset?.version === asset.version && activeAsset.hash === asset.hash && activeAsset.assetId === asset.assetId && activeAsset.size === asset.size
      const resume = same && state.phase === 'paused'
      if (!resume) resumeRoute = undefined
      const received = resume && !state.rollback ? state.received : 0
      activeAsset = asset
      candidate = null
      rollbackPath = undefined
      controller = new AbortController()
      const { signal } = controller
      state = { version: asset.version, total: asset.size, received }
      active = Promise.resolve().then(() => download(asset, signal)).finally(() => { active = null; controller = null })
      publish('connecting')
      return true
    },
    pause() {
      controller?.abort(controlReason.pause)
      return active
    },
    cancel() {
      if (controller) controller.abort(controlReason.cancel)
      else if (!active && activeAsset && ['paused', 'failed'].includes(state.phase)) {
        const target = `${pathFor(activeAsset)}.${activeAsset.hash}.part`
        active = (async () => {
          try {
            await removePartial(target)
            await removePartial(`${target}.switch`)
            if (state.rollback) {
              await removePartial(join(directory, `WalangxStudio-Setup-${installation.version}-x64.exe.${installation.hash}.part`))
            }
            resumeRoute = undefined
            publish('cancelled', { received: 0, rollback: '', reason: '' })
          } catch { publish('failed', { error: '未能清理此更新任务的下载缓存。' }) }
        })().finally(() => { active = null })
      }
      return active
    },
    async settled() { await active; return state },
    async prepare(asset) {
      if (state.phase !== 'ready' || !candidate || candidate.hash !== asset?.hash || candidate.version !== asset.version) return null
      publish('installing')
      try {
        const path = pathFor(candidate)
        if (await verified(path, candidate)) {
          if (installation) {
            const size=(await inspect(rollbackPath).catch(()=>null))?.size
            if (!size || size>maximumSize || !await verified(rollbackPath,{size,hash:installation.hash}).catch(()=>false)) {
              // Leave the restart flow before re-downloading so the UI remains usable.
              candidate=null
              state = { phase:'idle', version:asset.version }
              this.start(asset)
              return null
            }
          }
          return path
        }
      } catch { /* Re-download on any read error. */ }
      candidate = null
      publish('failed', { error: '安装前校验失败，请重新下载。', received: 0 })
      return null
    },
    restore() { if (state.phase === 'installing') publish('ready') },
  }
}
