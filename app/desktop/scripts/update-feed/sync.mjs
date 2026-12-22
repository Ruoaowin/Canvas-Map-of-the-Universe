// Run on the website host as an unprivileged, dedicated user. No GitHub token needed.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, statfs, symlink, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'

const repoId = 1482268028
const api = `https://api.github.com/repositories/${repoId}/releases`
const host = 'https://walangx.cn'
const semver = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/
const hex = /^sha256:[a-f0-9]{64}$/
const maxSize = 1024 ** 3
const headers = { 'User-Agent': 'Walangx-Studio-Release-Sync/1', 'Accept-Encoding': 'identity' }
const check = (ok, message) => { if (!ok) throw Error(message) }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fileDigest = async path => {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  return hash.digest('hex')
}

export function selectRelease(data) {
  const version = String(data?.tag_name || '').slice(1)
  check(data?.tag_name === `v${version}` && semver.test(version) && data.draft === false && data.prerelease === false && Number.isFinite(Date.parse(data.published_at)), 'Expected a published stable version')
  const page = data.html_url
  check(typeof page === 'string' && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/tag\/v[\d.]+$/.test(page) && page.endsWith(`/v${version}`), 'Unexpected release page')
  const name = `WalangxStudio-Setup-${version}-x64.exe`
  function one(filename, max) {
    const rows = data.assets.filter(x => x.name === filename)
    const a = rows[0]
    check(rows.length === 1 && a.state === 'uploaded' && Number.isSafeInteger(a.id) && a.id > 0 && Number.isSafeInteger(a.size) && a.size > 0 && a.size <= max && hex.test(a.digest), `Invalid or missing asset ${filename}`)
    check(a.browser_download_url === page.replace('/tag/', '/download/') + '/' + filename, 'Release asset URL mismatch')
    return a
  }
  const setup = one(name, maxSize), sums = one('SHA256SUMS.txt', 16384)
  const manifest = {
    schema: 1, repositoryId: repoId, version, platform: 'win32', arch: 'x64', draft: false, prerelease: false,
    title: String(data.name || `浪浪创意工作台 ${version}`).slice(0, 200), notes: String(data.body || '').slice(0, 4000),
    publishedAt: data.published_at, releaseUrl: page, assetId: setup.id, fileName: name,
    size: setup.size, sha256: setup.digest.slice(7), downloadUrl: `${host}/downloads/studio/${name}`,
  }
  return { setup, sums, manifest }
}

async function bounded(response, max) {
  const parts = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    check(size <= max, 'Feed response too large')
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
async function assetResponse(a, request, range, location) {
  let target = location || `${api}/assets/${a.id}`
  for (let hop = 0; hop < 4; hop++) {
    const response = await request(target, { headers: { ...headers, Accept: 'application/octet-stream', ...(range ? {Range: range} : {}) }, redirect: 'manual', signal: AbortSignal.timeout(120000) })
    if (response.status === 200 || (range && response.status === 206)) return { response, target }
    await response.body?.cancel()
    check([301,302,303,307,308].includes(response.status), `GitHub returned HTTP ${response.status}`)
    const next = new URL(response.headers.get('location') || '', target)
    check(next.protocol === 'https:' && !next.port && !next.username && !next.password && ['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.hostname), 'Unexpected asset redirect')
    target = next.href
  }
  throw Error('Too many redirects')
}

// Keep a verified prefix across interrupted downloads. Concurrent range requests
// share a single GitHub CDN redirect. Only contiguous blocks reach disk.
async function downloadSetup(a, request, base, destination) {
  const hash = a.digest.slice(7)
  const partial = join(base, `${hash}.part`)
  const existing = await lstat(partial).catch(e => { if (e.code !== 'ENOENT') throw e })
  if (existing) check(existing.isFile() && existing.nlink === 1 && existing.size <= a.size, 'Unexpected partial file')
  const file = await open(partial, existing ? 'r+' : 'wx', 0o600)
  let offset = existing?.size || 0, cdn
  const block = 2 * 1024 * 1024
  async function get(start) {
    const end = Math.min(a.size, start + block) - 1
    for (let attempt=0; attempt<3; attempt++) {
      try {
        const { response, target } = await assetResponse(a, request, `bytes=${start}-${end}`, cdn)
        if (response.status === 206) {
          check(response.headers.get('content-range') === `bytes ${start}-${end}/${a.size}`, 'Unexpected byte range')
        } else if (start !== 0 || end !== a.size-1) {
          await response.body?.cancel()
          throw Error('Missing byte range support')
        }
        const bytes = await bounded(response, end-start+1)
        check(bytes.length === end-start+1, 'Incomplete range')
        cdn = target
        return bytes
      } catch (error) {
        if (attempt === 2) throw error
        await pause(450 * (attempt+1))
      }
    }
  }
  try {
    while (offset < a.size) {
      const group = []
      for (let i=offset; i<a.size && group.length<(cdn ? 5 : 1); i+=block) group.push(get(i))
      for (const part of await Promise.allSettled(group)) {
        if (part.status === 'rejected') throw part.reason
        const { bytesWritten } = await file.write(part.value, 0, part.value.length, offset)
        check(bytesWritten === part.value.length, 'Short write')
        offset += bytesWritten
      }
    }
    await file.sync()
  } finally { await file.close() }
  if (await fileDigest(partial) !== hash) {
    check(dirname(partial) === base && basename(partial) === hash+'.part' && /^[a-f0-9]{64}$/.test(hash), 'Unexpected partial path')
    await unlink(partial)
    throw Error('Installer SHA-256 mismatch')
  }
  await chmod(partial, 0o644)
  await rename(partial, destination)
}

export async function synchronize(root, request = fetch) {
  const base = await realpath(root)
  const releases = join(base, 'releases'), current = join(base, 'current')
  await mkdir(releases, { recursive: true, mode: 0o755 })
  check(await realpath(releases) === releases, 'Unexpected storage path')
  const response = await request(`${api}/latest`, { headers: { ...headers, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000), redirect: 'error' })
  check(response.status === 200, `GitHub metadata HTTP ${response.status}`)
  const { manifest, setup, sums } = selectRelease(JSON.parse((await bounded(response, 512 * 1024)).toString('utf8')))
  const { version, fileName, size, sha256 } = manifest
  const existing = await readFile(join(current, 'latest.json'), 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e })
  if (existing) {
    const prev = JSON.parse(existing)
    check(semver.test(prev.version) && version.localeCompare(prev.version, 'en', {numeric:true}) >= 0, 'A previous release cannot replace a newer release')
    if (prev.version === version) {
      check(prev.sha256 === sha256 && prev.size === size, 'An existing release changed its bytes')
      const file = join(current, fileName)
      check((await lstat(file)).size === size && await fileDigest(file) === sha256, 'Cached package did not verify')
      const next = JSON.stringify(manifest)+'\n', previous = existing.trimEnd()+'\n'
      if (previous !== next) {
        const metadata = join(current, `.latest-${randomUUID()}.tmp`)
        try {
          await writeFile(metadata, next, { flag:'wx', mode:0o644 })
          await rename(metadata, join(current, 'latest.json'))
        } finally { await unlink(metadata).catch(() => {}) }
        return { version, sha256, changed: true, metadata: true }
      }
      return { version, sha256, changed: false }
    }
  }
  const checkBytes = await bounded((await assetResponse(sums, request)).response, 16384)
  check(checkBytes.length === sums.size && digest(checkBytes) === sums.digest.slice(7), 'Checksum file mismatch')
  const lines = checkBytes.toString('utf8').split(/\r?\n/).filter(line => line.endsWith(fileName))
  check(lines.length === 1 && lines[0] === `${sha256}  ${fileName}`, 'Published setup checksum mismatch')
  const disk = await statfs(base)
  check(disk.bavail * disk.bsize > size + 1_500_000_000, 'Insufficient space for another release')
  const stage = await mkdtemp(join(releases, '.incoming-'))
  const final = join(releases, version)
  const pointer = join(base, `.next-${randomUUID()}`)
  try {
    const file = join(stage, fileName)
    await downloadSetup(setup, request, base, file)
    await writeFile(join(stage,'SHA256SUMS.txt'), `${sha256}  ${fileName}\n`, {flag:'wx',mode:0o644})
    await writeFile(join(stage,'latest.json'), JSON.stringify(manifest)+'\n', {flag:'wx',mode:0o644})
    await symlink(fileName, join(stage,'setup.exe'))
    await chmod(stage, 0o755)
    try { await rename(stage, final) } catch (error) {
      if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error
      check(await realpath(final) === final && await fileDigest(join(final,fileName)) === sha256 && (await readFile(join(final,'latest.json'),'utf8')).trim() === JSON.stringify(manifest), 'Conflicting cached release')
    }
    await symlink(`releases/${version}`, pointer)
    await rename(pointer, current)
    return { version, sha256, changed: true }
  } finally {
    if (dirname(stage) === releases && /^\.incoming-[a-zA-Z0-9]{6}$/.test(basename(stage))) await rm(stage,{recursive:true,force:true})
    if (dirname(pointer) === base && basename(pointer).startsWith('.next-')) await unlink(pointer).catch(e=>{if(e.code!=='ENOENT')throw e})
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await synchronize('/var/lib/walangx-desktop-updates'))) }
  catch (e) { console.error('Update sync failed:', e.message.slice(0, 180)); process.exitCode=1 }
}
