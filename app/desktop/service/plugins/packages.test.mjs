import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { crc32 } from 'node:zlib'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPackages, packDirectory } from './packages.mjs'

const example = fileURLToPath(new URL('../../../../docs/plugin-sdk-v1/example/',import.meta.url))
const tuke = fileURLToPath(new URL('../../../../plugins/tuke/payload/',import.meta.url))
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'wl-h1-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const {privateKey,publicKey} = generateKeyPairSync('ed25519')
  const payload = join(root,'payload'), dir = join(root,'store')
  cpSync(example,payload,{recursive:true})
  const file = join(payload,'manifest.json'), manifest = JSON.parse(readFileSync(file))
  const trust = [manifest.publisherId,'org.other',JSON.parse(readFileSync(join(tuke,'manifest.json'))).publisherId].map(publisherId => ({publisherId,keyId:'k1',publicKey:publicKey.export({type:'spki',format:'pem'})}))
  const opts = {trust,dir,canChange:()=>true}
  const pack = (changes={}) => {
    writeFileSync(file,JSON.stringify({...manifest,...changes}))
    return packDirectory(payload,privateKey,'k1')
  }
  return {opts,pack,payload,id:manifest.bundleId,grants:manifest.permissions,privateKey}
}

test('signed index is byte-identical to the review payload; inspection never executes a worker',async t => {
  const {opts,privateKey} = fixture(t)
  const buf = packDirectory(tuke,privateKey,'k1'), packages = createPackages(opts)
  const index = readFileSync(join(tuke,'META-INF/index.json'))
  assert.ok(buf.includes(index))
  const info = await packages.inspect(buf)
  assert.equal(info.digest,createHash('sha256').update(index).digest('hex'))
  assert.ok(info.signatureValid && info.compatible)
  assert.deepEqual(packages.list(),[])
  const untrusted = createPackages({...opts,trust:[]})
  assert.equal((await untrusted.inspect(buf)).signatureValid,false)
  await assert.rejects(untrusted.install(buf,info.permissions),{code:'SIGNATURE_INVALID'})
})

test('atomic registry generations, grants, active job gate, upgrade and rollback survive restart',async t => {
  const {opts,pack,id,grants} = fixture(t)
  let busy = false
  opts.canChange = () => !busy
  const p = createPackages(opts), buf = pack()
  await assert.rejects(p.install(buf,[]),{code:'PERMISSION_DENIED'})
  const first = await p.install(buf,grants)
  assert.equal(first.state,'disabled')
  const enabled = await p.enable(id,first.digest)
  assert.deepEqual(await p.enable(id,first.digest),enabled)
  busy = true
  await assert.rejects(p.disable(id),{code:'BUNDLE_BUSY'})
  busy = false
  await assert.rejects(p.uninstall(id,first.digest),{code:'BUNDLE_BUSY'})
  const version = '1.1.0'
  await assert.rejects(p.upgrade(pack({version,stateVersion:2}),first.version,grants),{code:'STATE_INCOMPATIBLE'})
  await assert.rejects(p.upgrade(pack({version,publisherId:'org.other'}),first.version,grants),{code:'ID_COLLISION'})
  await assert.rejects(p.upgrade(pack({name:'different'}),first.version,grants),{code:'ID_COLLISION'})
  assert.deepEqual(p.list(),[enabled])
  const upgraded = await p.upgrade(pack({version}),first.version,grants)
  assert.equal(upgraded.state,'enabled')
  const q = createPackages(opts)
  assert.deepEqual(q.list(),[upgraded])
  const restored = await q.rollback(id,upgraded.digest)
  assert.equal(restored.digest,first.digest)
  assert.ok(restored.generation > upgraded.generation)
  const disabled = await q.disable(id)
  await q.uninstall(id,disabled.digest)
  assert.equal(q.get(id),null)
  assert.deepEqual(readdirSync(join(opts.dir,'packages')),[])
  const fresh = createPackages(opts)
  await assert.rejects(fresh.install(pack({publisherId:'org.other'}),grants),{code:'ID_COLLISION'})
  assert.ok((await fresh.install(buf,grants)).generation > disabled.generation)
})

test('ZIP framing, metadata, descriptor and dependency failures are fail-closed',async t => {
  const {opts,pack,payload,grants} = fixture(t), p = createPackages(opts)
  const buf = pack()
  for (const index of [0,6,buf.indexOf('manifest.json'),buf.indexOf('proof.preview'),buf.length-1]) {
    const bad = Buffer.from(buf)
    bad[index] ^= 1
    await assert.rejects(p.install(bad,grants),{code:'PACKAGE_INVALID'})
  }
  await assert.rejects(p.install(pack({dependencies:[{id:'other',range:'^1.0.0',optional:false}]}),grants),{code:'DEPENDENCY_MISSING'})
  assert.throws(()=>pack({optionalPermissions:grants}),{code:'SCHEMA_INVALID'})
  const node = join(payload,'nodes','sheet.json'), desc = JSON.parse(readFileSync(node))
  writeFileSync(node,JSON.stringify({...desc,toolIds:['missing']}))
  assert.throws(()=>pack(),{code:'SCHEMA_INVALID'})
  writeFileSync(node,'{"title":"one","ti\\u0074le":"two"}')
  assert.throws(()=>pack(),{code:'PACKAGE_INVALID'})
  assert.deepEqual(p.list(),[])
})

test('same local IDs in separate bundles and quarantined archives never share contributions',async t => {
  const {opts,pack,id,grants} = fixture(t), p = createPackages(opts)
  const first = await p.install(pack(),grants)
  const second = await p.install(pack({bundleId:'org.example.second'}),grants)
  await p.enable(second.bundleId,second.digest)
  writeFileSync(join(opts.dir,'packages',first.digest+'.wlplugin'),'invalid')
  const reopened = createPackages(opts)
  assert.equal(reopened.get(id).state,'quarantined')
  assert.deepEqual(reopened.get(id).tools,[])
  assert.equal(reopened.get(second.bundleId).state,'enabled')
  await reopened.uninstall(id,first.digest)
  assert.equal(reopened.list().length,1)
})

test('CLI enrolls a public key only; wrong signature fails even with correct ZIP CRCs',async t => {
  const {opts,privateKey,payload,grants} = fixture(t)
  const cli = fileURLToPath(new URL('../../scripts/plugin-pack.mjs',import.meta.url))
  const key = join(opts.dir,'public.pem'), list = join(opts.dir,'trust.json'), output = join(opts.dir,'sample.wlplugin')
  createPackages(opts)
  writeFileSync(key,opts.trust[0].publicKey)
  writeFileSync(list,'[]')
  execFileSync(process.execPath,[cli,'enroll',opts.trust[0].publisherId,'k1',key,list])
  execFileSync(process.execPath,[cli,'pack',payload,'k1','-',list,output],{input:privateKey.export({type:'pkcs8',format:'pem'})})
  const p = createPackages({...opts,trust:JSON.parse(readFileSync(list))}), buf = readFileSync(output)
  assert.equal((await p.inspect(buf)).signatureValid,true)
  const name = 'META-INF/signature.json', header = buf.indexOf(name)-30, central = buf.lastIndexOf(name)-46
  const start = header+30+name.length, bytes = buf.subarray(start,start+buf.readUInt32LE(header+18))
  const pos = bytes.indexOf('"signatureBase64":"')+'"signatureBase64":"'.length
  bytes[pos] = bytes[pos] === 65 ? 66 : 65
  buf.writeUInt32LE(crc32(bytes),header+14)
  buf.writeUInt32LE(crc32(bytes),central+16)
  await assert.rejects(p.install(buf,grants),{code:'SIGNATURE_INVALID'})
})
