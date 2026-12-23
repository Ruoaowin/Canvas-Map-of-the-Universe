import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextDesktopVersion } from './version-policy.mjs'
const desktop=dirname(dirname(fileURLToPath(import.meta.url)))
const current=JSON.parse(readFileSync(join(desktop,'package.json'),'utf8')).version
const next=nextDesktopVersion(current)
const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['version',next,'--no-git-tag-version'],{cwd:desktop,stdio:'inherit',shell:process.platform==='win32'})
if(result.status!==0)process.exit(result.status||1)
console.log(`版本策略：${current} → ${next}`)
