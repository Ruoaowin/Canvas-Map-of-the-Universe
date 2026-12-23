#!/usr/bin/env node
/**
 * 用户确认后，将已在本机验收的版本发布到 GitHub；此脚本不修改版本号。
 *
 * 用法：
 *   node app/desktop/scripts/release-version.mjs                  # 发布本机版本
 *   node app/desktop/scripts/release-version.mjs --version 2.1.33 # 核对本机版本号
 *   node app/desktop/scripts/release-version.mjs --dry-run        # 只打印计划
 *   node app/desktop/scripts/release-version.mjs --with-local     # 同时更新本机 .studio-live
 *   node app/desktop/scripts/release-version.mjs --skip-build     # 只提交打标，不建安装包
 *   node app/desktop/scripts/release-version.mjs --notes <file>   # 指定发布说明
 * 常用选项：--mirror <dir> 源码镜像仓库，--out <dir> 产物目录，--skip-tests，--no-push
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { accessSync, constants, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const desktop = resolve(here, '..')
const workspace = resolve(desktop, '../..')
const repoSlug = process.env.GITHUB_REPOSITORY || 'Ruoaowin/Canvas-Map-of-the-Universe'
const repoUrl = `https://github.com/${repoSlug}.git`

const { values: options } = parseArgs({
  options: {
    version: { type: 'string' },
    mirror: { type: 'string' },
    out: { type: 'string' },
    notes: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'skip-tests': { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    'with-local': { type: 'boolean', default: false },
    'no-push': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})

const step = (index, total, title) => console.log(`\n[${index}/${total}] ${title}`)
const fail = message => { console.error(`\n发布中止：${message}`); process.exit(1) }
const note = message => console.log(`      ${message}`)

if (options.help) {
  console.log([
    'GitHub 发布器：用户确认后发布当前本机版本，不另外进位。',
    '',
    '  node app/desktop/scripts/release-version.mjs                  发布本机版本',
    '  node app/desktop/scripts/release-version.mjs --version 2.1.33  核对本机版本号',
    '  node app/desktop/scripts/release-version.mjs --dry-run         只打印计划，不改动任何文件',
    '  node app/desktop/scripts/release-version.mjs --with-local      同时更新本机 .studio-live',
    '  node app/desktop/scripts/release-version.mjs --skip-build      只提交并打标，不建安装包',
    '  node app/desktop/scripts/release-version.mjs --notes <file>    指定发布说明文件',
    '',
    '选项：--mirror <dir> 源码镜像仓库（默认 .release-mirror）',
    '      --out <dir>    产物目录（默认 .release-out/<版本>，需 ≥2500 MB 空闲）',
    '      --skip-tests   跳过桌面回归；--no-push 只提交到本地镜像',
    '',
    '本机只需通过离线守卫；GitHub 发布完成后复核同名 Release。',
  ].join('\n'))
  process.exit(0)
}

// ── 0. 版本号 ────────────────────────────────────────────────
const readVersion = file => JSON.parse(readFileSync(file, 'utf8')).version
const versionPattern = /^\d+\.\d+\.\d+$/
const nextVersion = readVersion(join(desktop, 'package.json'))
if (!versionPattern.test(nextVersion)) fail(`本机版本号无效：${nextVersion}`)
if (options.version !== undefined && options.version !== nextVersion) {
  fail(`确认版本 ${options.version} 与本机版本 ${nextVersion} 不一致`)
}
const tag = `v${nextVersion}`
const mirror = resolve(options.mirror || process.env.RELEASE_MIRROR || join(workspace, '.release-mirror'))
const out = resolve(options.out || process.env.RELEASE_OUT || join(workspace, '.release-out', nextVersion))
const total = 9

console.log(`GitHub 发布目标：本机 ${nextVersion}（${tag}，不进位）`)
if (options['dry-run']) console.log('DRY RUN：只打印计划，不写文件、不推送、不发布。')

const run = (file, args, cwd, { quiet = false } = {}) => {
  const result = spawnSync(file, args, { cwd, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8', windowsHide: true })
  if (result.error) fail(`${file} 无法执行：${result.error.message}`)
  if (result.status !== 0) fail(`${file} ${args.slice(0, 3).join(' ')} 退出码 ${result.status}${quiet && result.stderr ? `\n${result.stderr.slice(-800)}` : ''}`)
  return result.stdout || ''
}
const git = (args, cwd, opts) => run('git', args, cwd, opts)
const gh = (args, opts) => run(process.env.GH_BIN || 'gh', args, workspace, opts)
// Keep credentials out of process arguments, remote URLs and push diagnostics.
const push = ref => git(['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '--quiet', repoUrl, ref], mirror)

// ── 1. 预检 ──────────────────────────────────────────────────
step(1, total, '预检')
if (!options['no-push'] && !options['dry-run']) {
  gh(['auth', 'status'], { quiet: true })
  note('GitHub 凭据可用（gh）')
}
if (existsSync(join(workspace, 'app/desktop/package-lock.json'))) {
  const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'))
  if (lock.version !== nextVersion || lock.packages?.['']?.version !== nextVersion) fail('package-lock.json 与 package.json 版本不一致，先修正再发布')
}
if (!options['skip-build']) {
  const probe = existsSync(out) ? out : dirname(out)
  try { accessSync(probe, constants.W_OK) } catch { fail(`产物目录不可写：${probe}`) }
  const free = (() => { try { return statSync(probe).isDirectory() ? probeDriveFree(probe) : null } catch { return null } })()
  if (free !== null && free < 2_500) fail(`产物目录所在磁盘仅剩 ${Math.round(free)} MB，至少需要 2500 MB；用 --out 指到更大的磁盘`)
  note(`产物目录 ${out}${free !== null ? `（剩余 ${Math.round(free)} MB）` : ''}`)
}

function probeDriveFree(path) {
  const { execFileSync: exec } = { execFileSync }
  const drive = resolve(path).slice(0, 2)
  try {
    const out = exec('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-PSDrive -Name '${drive.slice(0, 1)}').Free`], { encoding: 'utf8', windowsHide: true })
    return Math.round(Number(out.trim()) / 1e6)
  } catch { return null }
}

// 源码同步的排除规则：构建产物、依赖、本机数据、编码损坏的名字都不进仓库。
const skipDirs = new Set(['node_modules', 'dist', 'runtime', 'out', '.cache', 'logs', '.git', 'coverage', '.vite',
  'web-sync-final-dist', 'web-sync-qa-dist', 'test-results', '.release-mirror', '.release-out', '.prompt-card-work', '.codex-work', '.tmp', '.studio-live'])
const skipFile = name => /\.(?:log|sqlite3?|db|pem|pfx|p12|key)$/i.test(name) || /^\.env/i.test(name)
  || /^test_sam3_/.test(name) || /[^\u0000-\u007F]/.test(name)

// ── 2. 源码镜像 ──────────────────────────────────────────────
step(2, total, '准备源码镜像')
let previousVersion = ''
if (!options['dry-run']) {
  if (!existsSync(join(mirror, '.git'))) {
    note(`克隆 ${repoUrl} → ${mirror}`)
    mkdirSync(dirname(mirror), { recursive: true })
    run('git', ['-c', 'core.longpaths=true', 'clone', '--quiet', repoUrl, mirror], workspace)
  } else {
    const dirty = git(['status', '--porcelain'], mirror, { quiet: true }).trim()
    if (dirty) fail(`镜像仓库有未提交改动：${mirror}`)
    git(['-c', 'core.longpaths=true', 'fetch', '--quiet', '--tags', 'origin'], mirror)
    git(['reset', '--hard', '--quiet', 'origin/main'], mirror)
  }
  previousVersion = JSON.parse(git(['show', 'origin/main:app/desktop/package.json'], mirror, { quiet: true })).version
  if (!options['no-push']) {
    if (!versionPattern.test(previousVersion) || nextVersion.localeCompare(previousVersion, 'en', { numeric: true }) <= 0) {
      fail(`本机版本 ${nextVersion} 必须高于 GitHub 源码版本 ${previousVersion}`)
    }
    if (git(['tag', '--list', tag], mirror, { quiet: true }).trim()) fail(`${tag} 已存在，未提交或推送`)
  }
  note(git(['log', '-1', '--format=%h %s'], mirror, { quiet: true }).trim())
  // 本机通常没有全局提交身份，镜像仓库单独固定一个，避免 commit 因缺身份失败。
  git(['config', 'user.name', process.env.GIT_AUTHOR_NAME || '2357678297'], mirror)
  git(['config', 'user.email', process.env.GIT_AUTHOR_EMAIL || '136740338+2357678297@users.noreply.github.com'], mirror)
} else {
  note(`将使用镜像 ${mirror}（dry run 不克隆）`)
}
const branch = 'main'

// ── 3. 同步源码 + 版本进位 ──────────────────────────────────
step(3, total, '同步已验收的本机源码和版本')
const copyFilter = source => {
  const name = source.split(/[\\/]/).pop()
  if (skipDirs.has(name)) return false
  if (source.includes(`${sep}app${sep}server${sep}data`) && name !== 'data' && name !== 'prompt-library.json') return false
  if (skipFile(name)) return false
  return true
}
if (!options['dry-run']) {
  cpSync(join(workspace, 'app'), join(mirror, 'app'), { recursive: true, filter: copyFilter })
  mkdirSync(join(mirror, 'app', 'server', 'data'), { recursive: true })
  cpSync(join(workspace, 'app', 'server', 'data', 'prompt-library.json'), join(mirror, 'app', 'server', 'data', 'prompt-library.json'))
  for (const name of ['README.md', '版本发布.md', '交接-版本发布.md', '.gitignore', '.gitattributes']) {
    if (existsSync(join(workspace, name))) cpSync(join(workspace, name), join(mirror, name))
  }
  if (existsSync(join(workspace, '.github'))) cpSync(join(workspace, '.github'), join(mirror, '.github'), { recursive: true })
}

note(`沿用本机版本 ${nextVersion}`)

if (!options['dry-run']) {
  git(['add', '-A'], mirror)
  const status = git(['-c', 'core.safecrlf=false', 'status', '--porcelain'], mirror, { quiet: true })
  const counts = status.split(/\r?\n/).filter(Boolean).reduce((acc, line) => {
    const key = line.slice(0, 2).trim() || '?'
    acc[key] = (acc[key] || 0) + 1
    return acc
  }, {})
  note(`变更 ${Object.entries(counts).map(([key, value]) => `${key}:${value}`).join(' ') || '无'}`)
  if (!Object.keys(counts).length) fail('没有可发布的改动：源码与远端一致，版本号也没变')
}

// ── 4. 回归测试 ─────────────────────────────────────────────
step(4, total, options['skip-tests'] ? '回归测试（已跳过）' : '回归测试')
if (!options['skip-tests'] && !options['dry-run']) {
  run(process.execPath, ['--test', 'scripts/shell.test.mjs', 'scripts/live-release.test.mjs', 'scripts/installer-update.test.mjs', 'scripts/updater-route.integration.test.mjs', 'scripts/updater-revision.test.mjs', 'scripts/update-feed.test.mjs', 'scripts/release-guard.test.mjs', 'scripts/context-budget.test.mjs', 'service/service.test.mjs',
    'service/reference-images.test.mjs', 'service/call-scripts.test.mjs', 'service/compat-video-adapters.test.mjs', 'service/vendor-video-adapters.test.mjs'], desktop)
  note('桌面回归全部通过')
}

// ── 5. 提交与推送 ───────────────────────────────────────────
step(5, total, '提交并推送源码')
const commitMessage = `Release Walangx Studio ${nextVersion}`
if (options['dry-run']) {
  note(`将提交「${commitMessage}」并推送到 ${branch}`)
} else if (!options['no-push']) {
  git(['-c', 'core.safecrlf=false', 'commit', '--quiet', '-m', commitMessage], mirror)
  const head = git(['rev-parse', 'HEAD'], mirror, { quiet: true }).trim()
  note(`提交 ${head.slice(0, 8)}`)
  push(`HEAD:${branch}`)
  note(`已推送 ${branch}`)
} else {
  note('--no-push：只提交到本地镜像')
}

// ── 6. 构建产物 ─────────────────────────────────────────────
step(6, total, options['skip-build'] ? '构建（已跳过）' : '构建安装包')
const artifacts = []
if (!options['skip-build'] && !options['dry-run']) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(join(out, 'temp'), { recursive: true })
  const env = { ...process.env, TEMP: join(out, 'temp'), TMP: join(out, 'temp'), WALANGX_DESKTOP_RELEASE: '1',
    WALANGX_DESKTOP_TERMS_VERSION: process.env.WALANGX_DESKTOP_TERMS_VERSION || '1.0',
    WALANGX_DESKTOP_TERMS_EFFECTIVE_DATE: process.env.WALANGX_DESKTOP_TERMS_EFFECTIVE_DATE || '2026-12-04' }
  delete env.WALANGX_DESKTOP_USAGE_ENDPOINT
  delete env.ELECTRON_RUN_AS_NODE
  const exec = (file, args) => {
    const result = spawnSync(file, args, { cwd: desktop, env, stdio: 'inherit', windowsHide: true })
    if (result.status !== 0) fail(`${file} 构建失败`)
  }
  exec(process.execPath, [join(desktop, 'scripts', 'prepare.mjs')])
  exec(process.execPath, [join(desktop, 'node_modules', 'electron-builder', 'cli.js'),
    '--win', 'nsis', '--x64', '--publish', 'never', `-c.directories.output=${out}`])
  const installer = `WalangxStudio-Setup-${nextVersion}-x64.exe`
  if (!existsSync(join(out, installer)) || !statSync(join(out, installer)).size) fail(`构建产物缺失：${installer}`)
  artifacts.push(installer)
  note(artifacts.map(name => `${name} ${Math.round(statSync(join(out, name)).size / 1048576)} MB`).join('　'))
}

// ── 7. 源码包 + 校验和 + 打标 + Release ────────────────────
step(7, total, '生成源码包、校验和并发布')
if (!options['skip-build'] && !options['dry-run']) {
  const zipName = `WalangxStudio-Source-${nextVersion}.zip`
  git(['archive', '--format=zip', `--prefix=WalangxStudio-${nextVersion}/`, '-o', join(out, zipName), 'HEAD'], mirror)
  artifacts.push(zipName)
  const sums = artifacts.map(name => `${createHash('sha256').update(readFileSync(join(out, name))).digest('hex')}  ${name}`)
  writeFileSync(join(out, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
  artifacts.push('SHA256SUMS.txt')
  note(sums.map(line => line.slice(0, 74)).join('\n      '))

  if (!options['no-push']) {
    const notesFile = options.notes ? resolve(options.notes) : join(workspace, '版本发布说明.md')
    let notesArgs
    if (existsSync(notesFile)) notesArgs = ['--notes-file', notesFile]
    else {
      const { desktopUpdateHistory } = await import(pathToFileURL(join(workspace,'app','src','data','desktopUpdateHistory.js')).href+'?release='+Date.now())
      const currentNotes = desktopUpdateHistory.find(row => row.version === nextVersion)
      if (!currentNotes?.title || !currentNotes?.summary) fail(`缺少 v${nextVersion} 的真实更新记录，不能使用默认占位公告发布`)
      // Installer updates can skip versions. Include every recent recorded
      // release through this one so skipping 188→191 never drops 189/190.
      const cumulativeIndex = desktopUpdateHistory.findIndex(row => row.version === nextVersion)
      const cumulative = desktopUpdateHistory.slice(0, cumulativeIndex + 12)
      notesArgs = ['--notes', `# 浪浪创意工作台 v${nextVersion} 更新内容\n\n${cumulative.map(row => `## ${row.title}${row.version === nextVersion ? '' : `（v${row.version}）`}\n\n${row.summary}`).join('\n\n')}\n`]
    }
    git(['tag', '-a', tag, '-m', `Walangx Studio ${nextVersion}`], mirror)
    push(`refs/tags/${tag}`)
    const existing = spawnSync(process.env.GH_BIN || 'gh', ['release', 'view', tag, '--repo', repoSlug], { stdio: 'ignore', windowsHide: true })
    if (existing.status === 0) fail(`${tag} 的 Release 已存在，先删除或改用新版本号`)
    gh(['release', 'create', tag, ...artifacts.map(name => join(out, name)), '--repo', repoSlug,
      '--target', branch, '--title', `浪浪创意工作台 ${nextVersion} · Windows x64`, ...notesArgs])
    note(`已发布 https://github.com/${repoSlug}/releases/tag/${tag}`)
  }
}

// ── 8. 守卫复核 ─────────────────────────────────────────────
step(8, total, '守卫复核')
if (options['dry-run']) {
  note('dry run 跳过')
} else if (options['skip-build'] || options['no-push']) {
  note('未发布，跳过远端校验（离线守卫）')
  run(process.execPath, [join(desktop, 'scripts', 'release-guard.mjs'), '--offline'], workspace)
} else {
  run(process.execPath, [join(desktop, 'scripts', 'release-guard.mjs')], workspace)
}

// ── 9. 本机入口（可选） ────────────────────────────────────
step(9, total, options['with-local'] ? '更新本机 .studio-live' : '本机入口（未要求，跳过）')
if (options['with-local'] && !options['skip-build'] && !options['dry-run']) {
  run(process.execPath, [join(desktop, 'scripts', 'publish-live.mjs'), '--from', join(out, 'win-unpacked'), '--wait', '30'], workspace)
}

console.log(`\n完成：${nextVersion}${options['dry-run'] ? '（dry run，未改动任何文件）' : ''}`)
