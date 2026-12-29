import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createPackages,inspectArchive,packDirectory} from './packages.mjs'

const payload=fileURLToPath(new URL('../../../../plugins/tuke-1.4.2/payload/',import.meta.url))
const manifest=JSON.parse(readFileSync(join(payload,'manifest.json')))

test('unsigned development packages are an explicit local mode, not a default',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wl-unsigned-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const buffer=packDirectory(payload,null,null)
  assert.throws(()=>inspectArchive(buffer,[],true,false),{code:'SIGNATURE_INVALID'})
  const checked=inspectArchive(buffer,[],true,true)
  assert.equal(checked.signatureValid,false);assert.equal(checked.signatureBypassed,true)
  assert.equal(checked.manifest.version,'1.4.2')
  const inspected=inspectArchive(buffer,[],false,true);assert.equal(inspected.compatible,true);assert.equal(inspected.signatureBypassed,true)
  assert.equal(checked.digest,(await createPackages({dir,allowUnsigned:true}).inspect(buffer)).digest)
  const off=createPackages({dir:join(dir,'off'),allowUnsigned:false})
  await assert.rejects(off.install(buffer,manifest.permissions),{code:'SIGNATURE_INVALID'})
  const dev=createPackages({dir,allowUnsigned:true})
  await dev.install(buffer,manifest.permissions)
  await dev.enable(manifest.bundleId,checked.digest)
  const reopened=createPackages({dir,allowUnsigned:true}).get(manifest.bundleId)
  assert.equal(reopened.state,'enabled');assert.equal(reopened.digest,checked.digest);assert.equal(reopened.manifest.version,'1.4.2')
})
