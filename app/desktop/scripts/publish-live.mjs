import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, normalize, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const script = fileURLToPath(import.meta.url)
const workspace = resolve(desktop, '../..')
const buildPattern = /^[a-f0-9]{64}$/
const request = createRequire(import.meta.url)

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
export async function plain(path, directory = false) {
  const info = await lstat(path)
  if ((directory ? !info.isDirectory() : !info.isFile()) || info.isSymbolicLink() || !samePath(await realpath(path), resolve(path))) {
    throw new Error(`不是预期的本机${directory ? '目录' : '文件'}：${path}`)
  }
  return info
}

async function makeDirectory(path) {
  await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error })
  await plain(path, true)
}

async function exists(path) {
  try { await lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

export async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function verifyTree(root) {
  await plain(root, true)
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory() && !entry.isSymbolicLink()) await verifyTree(path)
    else await plain(path)
  }
}

export async function inspectBuild(source) {
  await plain(source, true)
  const binary = join(source, 'Walangx Studio.exe')
  const archive = join(source, 'resources', 'app.asar')
  if ((await plain(binary)).size < 1024 * 1024 || (await plain(archive)).size < 1024 * 1024) throw new Error('构建文件不完整')
  await plain(join(source, 'resources', 'app.asar.unpacked'), true)
  await plain(join(source, 'icudtl.dat'))
  const { extractFile, listPackage } = request('@electron/asar')
  const json = path => JSON.parse(extractFile(archive, normalize(path)).toString('utf8'))
  const text = path => extractFile(archive, normalize(path)).toString('utf8')
  const metadata = json('package.json')
  const config = json('runtime/release-config.json')
  if (metadata.name !== 'walangx-studio' || metadata.main !== 'main.mjs' || config.release !== true ||
      config.usageEndpoint !== 'https://walangx.cn/api/desktop-studio/usage') throw new Error('只发布原正式渠道的浪浪工作台构建')
  if (!text('main.mjs').includes('liveReleaseFor(') || !text('preload.cjs').includes('markWorkbenchReady') ||
      !text('live-release.mjs').includes('nextBuild(') || !text('runtime/service.mjs').includes('holdForLiveRestart')) {
    throw new Error('当前构建缺少实时更新接口，不会替换原入口')
  }
  const html = text('runtime/workbench/index.html')
  if (!/\/assets\/index-[\w-]+\.js/.test(html)) throw new Error('桌面工作台入口资源缺失')
  for (const match of html.matchAll(/(?:src|href)="\/?(assets\/[\w.-]+)"/g)) text(`runtime/workbench/${match[1]}`)
  const chunks = listPackage(archive).map(entry => entry.replaceAll('\\', '/'))
  const workbench = chunks.find(entry => /^\/runtime\/workbench\/assets\/ArchPreview-[\w-]+\.js$/.test(entry))
  if (!workbench || !text(workbench.slice(1)).includes('markWorkbenchReady')) throw new Error('桌面构建没有完成就绪回执集成')
  return { id: await sha256(archive), exeSha256: await sha256(binary), version: metadata.version }
}

function run(file, args, env, timeout) {
  const child = spawnSync(file, args, { cwd: desktop, env, stdio: 'inherit', windowsHide: true, timeout })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`${basename(file)} 构建失败 (${child.status ?? child.signal})`)
}

async function writeAtomic(file, value) {
  if (await exists(file)) await plain(file)
  const scratch = join(dirname(file), `.${basename(file)}-${randomUUID()}.tmp`)
  try {
    await writeFile(scratch, value, { flag: 'wx' })
    for (let n = 0;; n++) {
      try { await rename(scratch, file); break } catch (error) {
        if (n >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error
        await delay(60 * (n + 1))
      }
    }
  } finally {
    if (await exists(scratch)) { await plain(scratch); await rm(scratch) }
  }
}

export async function readCurrent(root) {
  const file = join(root, 'current')
  if (!await exists(file)) return ''
  if ((await plain(file)).size !== 65) throw new Error('已有的发布索引无效，请保留旧包并核对 current 文件')
  const bytes = await readFile(file)
  const id = bytes.subarray(0, 64).toString('latin1')
  if (!buildPattern.test(id) || bytes.length !== 65 || bytes[64] !== 10) throw new Error('已有的发布索引无效，请核对 current 文件')
  return id
}

async function ensureLauncher(root, scratch, env) {
  const source = join(desktop, 'scripts', 'StudioLauncher.cs')
  const icon = join(desktop, 'build', 'icon.ico')
  const stamp = join(root, 'launcher.json')
  const launcher = join(root, 'Launcher.exe')
  const progress = join(desktop, 'scripts', 'LaunchProgress.cs')
  const glass = join(desktop,'scripts','VelGlass.frames')
  const fingerprint = `${await sha256(source)}:${await sha256(icon)}:${await sha256(progress)}:${await sha256(glass)}`
  if (await exists(launcher)) await plain(launcher)
  if (await exists(stamp)) {
    await plain(stamp)
    const prior = JSON.parse(await readFile(stamp, 'utf8'))
    if (prior.fingerprint === fingerprint && await exists(launcher) && prior.digest === await sha256(launcher)) return
  }
  const compiler = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const output = join(scratch, 'Launcher.exe')
  run(compiler, ['/nologo', '/target:winexe', '/platform:anycpu', '/codepage:65001', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', `/resource:${glass},VelGlass.frames`, `/win32icon:${icon}`, `/out:${output}`, source, progress], env)
  const payload = await readFile(output)
  if (payload.subarray(0, 2).toString() !== 'MZ') throw new Error('无法验证启动器')
  await writeAtomic(launcher, payload)
  await writeAtomic(stamp, JSON.stringify({ fingerprint, digest: await sha256(launcher) }) + '\n')
}

async function createReleaseStage(dir, env) {
  run(process.execPath, ['--test', 'scripts/shell.test.mjs', 'scripts/live-release.test.mjs', 'scripts/installer-update.test.mjs', 'scripts/release-guard.test.mjs', 'scripts/context-budget.test.mjs', 'service/service.test.mjs', 'service/call-scripts.test.mjs'], env)
  run(process.execPath, [join(desktop, 'scripts', 'prepare.mjs')], env)
  run(process.execPath, [join(desktop, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'dir', '--x64', '--publish', 'never', `-c.directories.output=${dir}`], env)
  return join(dir, 'win-unpacked')
}

function verifyServiceImport(candidate, env) {
  // Import the staged service without opening a window or accessing user data.
  // Source-side tests alone can resolve modules omitted from the release package.
  const probeEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' }
  delete probeEnv.NODE_PATH
  delete probeEnv.NODE_OPTIONS
  const probe = `import { pathToFileURL } from 'node:url';
    const service = await import(pathToFileURL(process.argv[1]));
    if (typeof service.startDesktopService !== 'function') throw new Error('桌面服务入口不可用');
    console.log('已验证正式包的桌面服务可加载');`
  run(join(desktop, 'node_modules', 'electron', 'dist', 'electron.exe'), ['--input-type=module', '-e', probe, '--', join(candidate, 'resources', 'app.asar', 'runtime', 'service.mjs')], probeEnv, 30000)
}

export async function runningStatus(root) {
  const file = join(root, 'running.json')
  try {
    if ((await plain(file)).size > 2048) return null
    const record = JSON.parse(await readFile(file, 'utf8'))
    if (record.pid <= 0 || !Number.isInteger(record.pid) || !buildPattern.test(record.buildId || '') ||
        !['starting', 'waiting', 'ready'].includes(record.state)) return null
    process.kill(record.pid, 0)
    return record
  } catch { return null }
}

function hasExpectedExecutable(root, record) {
  if (!record?.pid || !Number.isInteger(record.pid) || record.pid <= 0 || record.pid > 0xffffffff) return false
  const powershell = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Process -Id ${record.pid} -ErrorAction Stop).Path`],
  { cwd: desktop, encoding: 'utf8', windowsHide: true, timeout: 5000 })
  return result.status === 0 && samePath(result.stdout.trim(), join(root, 'versions', record.buildId, 'Walangx Studio.exe'))
}

export async function publishLive({ from, root = join(workspace, '.studio-live'), wait = 15 } = {}) {
  if (process.platform !== 'win32') throw new Error('本机发布只适用于 Windows')
  root = resolve(root)
  await plain(dirname(root), true)
  await makeDirectory(root)
  const lockfile = join(root, 'publishing.lock')
  const lock = await open(lockfile, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('另一次本机发布正在进行，未修改当前版本')
    throw error
  })
  let scratch
  let result
  try {
    await lock.writeFile(`${process.pid}\n`)
    const previous = await readCurrent(root)
    const versions = join(root, 'versions')
    await makeDirectory(versions)
    scratch = await mkdtemp(join(root, 'stage-'))
    await plain(scratch, true)
    const env = { ...process.env, TEMP: scratch, TMP: scratch, WALANGX_DESKTOP_RELEASE: '1',
      WALANGX_DESKTOP_TERMS_VERSION: process.env.WALANGX_DESKTOP_TERMS_VERSION || '1.0',
      WALANGX_DESKTOP_TERMS_EFFECTIVE_DATE: process.env.WALANGX_DESKTOP_TERMS_EFFECTIVE_DATE || '2026-12-04' }
    delete env.WALANGX_DESKTOP_USAGE_ENDPOINT
    delete env.ELECTRON_RUN_AS_NODE
    const source = from ? resolve(from) : await createReleaseStage(scratch, env)
    await verifyTree(source)
    const artifact = await inspectBuild(source)
    verifyServiceImport(source, env)
    const destination = join(versions, artifact.id)
    if (await exists(destination)) {
      const installed = await inspectBuild(destination)
      if (installed.id !== artifact.id || installed.exeSha256 !== artifact.exeSha256) throw new Error('已存构建和发布文件不一致，未切换指针')
    } else {
      const staged = from ? join(scratch, 'verified') : source
      if (from) await cp(source, staged, { recursive: true, force: false, errorOnExist: true })
      const copied = await inspectBuild(staged)
      if (copied.id !== artifact.id || copied.exeSha256 !== artifact.exeSha256) throw new Error('暂存构建校验失败')
      await rename(staged, destination)
    }
    await ensureLauncher(root, scratch, env)
    // Announcement content belongs to the target build, so even an older
    // renderer never has to predict future release notes.
    const { desktopUpdateHistory } = await import(pathToFileURL(join(workspace,'app','src','data','desktopUpdateHistory.js')).href+'?release='+Date.now())
    await writeAtomic(join(destination,'update-notes.json'),JSON.stringify({version:artifact.version,entries:desktopUpdateHistory.map(({version,title,summary})=>({version,title,summary}))},null,2)+'\n')
    if (previous !== artifact.id) await writeAtomic(join(root, 'current'), `${artifact.id}\n`)
    if (await readCurrent(root) !== artifact.id) throw new Error('发布索引未通过回读')
    result = { ...artifact, root, previous, changed: previous !== artifact.id }
  } finally {
    if (scratch) {
      if (samePath(dirname(scratch), root) && /^stage-[\w-]+$/.test(basename(scratch))) {
        try { await plain(scratch, true); await rm(scratch, { recursive: true, force: true }) }
        catch { console.warn(`暂存目录未能清理：${scratch}`) }
      }
    }
    await lock.close()
    await plain(lockfile)
    await rm(lockfile)
  }
  const deadline = Date.now() + wait * 1000
  let status = await runningStatus(root)
  while (status && !(status.buildId === result.id && status.state === 'ready') && Date.now() < deadline) {
    if (await readCurrent(root) !== result.id) throw new Error('等待验收期间有另一个版本发布，请核对最新回执')
    await delay(250)
    status = await runningStatus(root) || status
  }
  if (await readCurrent(root) !== result.id) throw new Error('等待验收期间已有其他版本发布，请核对最新回执')
  return { ...result, status: status || null,
    active: status?.buildId === result.id && status.state === 'ready' && hasExpectedExecutable(root, status) }
}

if (process.argv[1] && samePath(resolve(process.argv[1]), script)) {
  try {
    const { values } = parseArgs({ options: { from: { type: 'string' }, root: { type: 'string' }, wait: { type: 'string' } } })
    const wait = Number(values.wait ?? 15)
    if (!Number.isInteger(wait) || wait < 0 || wait > 120) throw new Error('--wait 必须为 0–120 秒的整数')
    const result = await publishLive({ ...values, wait })
    console.log(`${result.changed ? '已发布' : '构建未变'} ${result.version} · ${result.id.slice(0, 12)}`)
    console.log(`固定入口：${join(result.root, 'Launcher.exe')}`)
    if (result.active) console.log(`已生效：新版窗口就绪（PID ${result.status.pid}）`)
    else if (!result.status) console.log('仅已发布：尚未收到工作台回执；下次用固定入口打开此版。')
    else {
      const reasons = { confirmation: '等待用户确认立即更新', editing: '正在编辑', draft: '有未发送的对话草稿', 'canvas-save': '等待画布保存', 'chat-save': '等待对话保存', 'unsaved-media': '等待未保存素材', 'apply-error': '等待重试切换', restarting: '正在重开新版', busy: '正在操作项目', generation: '生成进行中', 'not-ready': '等待工作台就绪', invalid: '新构建校验失败' }
      console.log(`已发布，待生效：${reasons[result.status.reason] || '尚未确认新版窗口和进程'}。`)
    }
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
