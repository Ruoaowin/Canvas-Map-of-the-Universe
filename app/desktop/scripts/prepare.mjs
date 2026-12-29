import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as bundleService } from 'esbuild'
import { build as buildRenderer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const appRoot = fileURLToPath(new URL('../../', import.meta.url))
const runtimeDir = join(root, 'runtime')
const isRelease = process.env.WALANGX_DESKTOP_RELEASE === '1'

function loadReleaseConfiguration() {
  const version = (process.env.WALANGX_DESKTOP_TERMS_VERSION || '1.0').trim()
  const effectiveDate = (process.env.WALANGX_DESKTOP_TERMS_EFFECTIVE_DATE || '').trim()
  const date = new Date(`${effectiveDate}T00:00:00Z`)
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) && Number.isFinite(date.valueOf())
    && date.toISOString().slice(0, 10) === effectiveDate
  if (isRelease && !validDate) {
    throw new Error('公开发行需要配置有效的条款生效日期（YYYY-MM-DD）。')
  }
  if (!version || version.length > 60) throw new Error('条款版本无效。')
  const endpoint = new URL(process.env.WALANGX_DESKTOP_USAGE_ENDPOINT || (isRelease
    ? 'https://walangx.cn/api/desktop-studio/usage' : 'http://127.0.0.1:39177/api/desktop-studio/usage'))
  const isLocal = !isRelease && endpoint.protocol === 'http:' && isIP(endpoint.hostname) === 4 && endpoint.hostname.startsWith('127.')
  if ((isRelease ? endpoint.protocol !== 'https:' : !isLocal) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('正式启用服务使用 HTTPS；开发版只连接本机回环启用服务。')
  }
  return {
    release: isRelease,
    usageEndpoint: endpoint.href,
    terms: {
      version: isRelease ? version : `dev-${version}`,
      effectiveDate: isRelease ? effectiveDate : '仅用于本机验收',
    },
  }
}

const config = loadReleaseConfiguration()
await mkdir(runtimeDir, { recursive: true })
if(process.platform==='win32') {
  const editor=join(root,'rust-editor')
  const target=join(root,'node_modules','.cache','rust-editor')
  const env={...process.env,CARGO_TARGET_DIR:target,RUSTFLAGS:'--cfg blake3_sse2_rust --cfg blake3_sse41_rust --cfg blake3_avx2_rust --cfg fast_arithmetic="64" -A unexpected_cfgs'}
  execFileSync('cargo',['build','--release','--locked','--offline','--manifest-path',join(editor,'Cargo.toml')],{cwd:editor,env,windowsHide:true,stdio:'inherit'})
  await copyFile(join(target,'release','vel_editor.dll'),join(runtimeDir,'vel_editor.node'))
}
const runtimePath = await realpath(runtimeDir)
const publicDir = await mkdtemp(join(runtimePath, 'public-'))
try {
  const source = join(appRoot, 'public')
  const assets = [
    'agent', 'model-icons', 'apple-touch-icon.svg', 'apple-touch-icon.png', 'app-loading.css', 'bg.css',
    'bg-dark.png', 'bg-light.png', 'favicon.ico', 'favicon_32.png', 'favicon_48.png', 'favicon.png', 'favicon.svg',
    'hero-bg.png', 'icon-192.png', 'icon-512.png', 'lockup.png', 'lockup-white.png', 'logo.png', 'manifest.json', 'group-qr-qq-200.png',
    'theme-default.webp', 'theme-glass.webp', 'frost-day.webp', 'frost-night.webp',
  ]
  for (const name of assets) await copyAsset(join(source, name), join(publicDir, name))
  for (const [name, fallback] of [['背景.png', 'bg-dark.png'], ['横标logo.png', 'logo.png']]) {
    const target = join(publicDir, name)
    try {
      await copyAsset(join(source, name), target)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await copyAsset(join(source, fallback), target)
    }
  }
  await buildRenderer({
    root: appRoot,
    mode: 'desktop',
    publicDir,
    define: { 'import.meta.env.VITE_DESKTOP': 'true' },
    plugins: [{
      name: 'desktop-local-fonts',
      enforce: 'pre',
      transform(source, id) {
        const file = id.split('?')[0]
        if (!file.endsWith('.css') && !file.endsWith('.vue')) return null
        const code = source.replace(/^[\t ]*@import url\(['"]https:\/\/fonts\.googleapis\.com\/[^\r\n]*?['"]\)[\t ]*;[\t ]*$/gm, '')
        return code === source ? null : { code, map: null }
      },
    }],
    build: { outDir: join(runtimeDir, 'workbench'), emptyOutDir: true },
  })
} finally {
  const resolvedPublic = await realpath(publicDir)
  if (dirname(resolvedPublic) === runtimePath) await rm(resolvedPublic, { recursive: true, force: true })
}

const serverRequire = createRequire(join(appRoot, 'server', 'package.json'))
const psdRequire = createRequire(serverRequire.resolve('ag-psd'))
const psdDependencies = ['pako', 'base64-js']
await bundleService({
  entryPoints: [join(root, 'service', 'index.mjs')],
  outfile: join(runtimeDir, 'service.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  // Bundle the proof writer's JS dependencies from the locked server install.
  // They are not available in the packaged desktop's external dependencies.
  alias: Object.fromEntries(psdDependencies.map(name => [name, psdRequire.resolve(name)])),
  logLevel: 'warning',
  banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
})
const psdLicenses = join(runtimeDir, 'psd-licenses')
await mkdir(psdLicenses, { recursive: true })
for (const [name, resolver] of [['ag-psd', serverRequire], ...psdDependencies.map(name => [name, psdRequire])]) {
  await copyFile(join(dirname(resolver.resolve(`${name}/package.json`)), 'LICENSE'), join(psdLicenses, `${name}.txt`))
}
await writeFile(join(runtimeDir, 'release-config.json'), JSON.stringify(config, null, 2), 'utf8')
await copyFile(join(root, 'service','plugins','worker.cjs'),join(runtimeDir,'worker.cjs'))
if (isRelease && process.platform === 'win32') {
  const compiler = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/codepage:65001', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', `/resource:${join(root,'scripts','VelGlass.frames')},VelGlass.frames`, `/out:${join(runtimeDir, 'StudioUpdate.exe')}`, join(root, 'scripts', 'StudioUpdate.cs'), join(root,'scripts','LaunchProgress.cs')], { stdio: 'inherit', windowsHide: true })
  execFileSync(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/codepage:65001', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:Microsoft.CSharp.dll',
    `/out:${join(runtimeDir, 'SetupCheck.exe')}`, `/win32icon:${join(root,'build','icon.ico')}`, `/resource:${join(root,'build','icon.png')},brand.png`, join(root, 'scripts', 'SetupCheck.cs'), join(root,'scripts','SetupViews.cs')], { stdio: 'inherit', windowsHide: true })
}
// 托盘图标：与 exe 图标同源，打包后从 asar 读取
await copyFile(join(root, 'build', 'icon.png'), join(runtimeDir, 'icon.png'))
await copyFile(join(appRoot,'src','assets','vel-focus.svg'),join(runtimeDir,'vel-focus.svg'))
await copyFile(join(appRoot,'src','styles','vel-launch.css'),join(runtimeDir,'vel-launch.css'))
// 提示词库：与站上同源的本机副本，随包分发，离线可用
await copyFile(join(appRoot, 'server', 'data', 'prompt-library.json'), join(runtimeDir, 'prompt-library.json'))

async function copyAsset(source, target) {
  const info = await lstat(source)
  if (info.isFile()) {
    await copyFile(source, target)
    return
  }
  if (!info.isDirectory()) throw new Error('不支持打包符号链接等未受审查资产。')
  await mkdir(target)
  for (const name of await readdir(source)) await copyAsset(join(source, name), join(target, name))
}
