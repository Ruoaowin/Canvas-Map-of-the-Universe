import { createHash, createPublicKey, randomUUID, sign, verify } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { isDeepStrictEqual } from 'node:util'
import Ajv from 'ajv/dist/2020.js'
import schema from './manifest.schema.json' with { type: 'json' }

const MiB = 1024 ** 2, maxArchive = 128 * MiB
const INDEX = 'META-INF/index.json', SIG = 'META-INF/signature.json'
const manifestValid = new Ajv({strict:true}).compile(schema)
const namePattern = new RegExp(schema.$defs.path.pattern)
const versionPattern = new RegExp(schema.properties.version.pattern)
const idPattern = new RegExp(schema.$defs.id.pattern)
const keyPattern = /^[A-Za-z0-9_.:-]{1,128}$/
const digestPattern = /^[a-f0-9]{64}$/
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const unique = list => Array.isArray(list) && new Set(list).size === list.length
const supported = new Set(['assets.readSelected','canvas.ownNode','jobs.local','artifacts.createInProject','connector.photoshop'])
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function check(ok, code = 'PACKAGE_INVALID') {
  if (!ok) throw Object.assign(new Error(code), {code})
}
function text(bytes) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0)
  try { return new TextDecoder('utf8', {fatal:true, ignoreBOM:true}).decode(bytes) }
  catch { check(false) }
}
function parse(bytes, limit = MiB) {
  check(bytes?.length <= limit)
  const source = text(bytes)
  let data
  try { data = JSON.parse(source) } catch { check(false) }
  // JSON.parse already checked the grammar. Scan the original tokens for duplicate
  // object members (including escaped aliases) before using the parsed result.
  const stack = []
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1)), keys = stack.at(-1)
      check(!keys.has(key) && !['__proto__','constructor','prototype'].includes(key))
      keys.add(key)
    }
    check(stack.length <= 40, 'LIMIT_EXCEEDED')
  }
  const finite = value => {
    if (typeof value === 'number') check(Number.isFinite(value))
    else if (typeof value === 'string') check(value.isWellFormed())
    else if (value && typeof value === 'object') Object.values(value).forEach(finite)
  }
  finite(data)
  return data
}
function pathCheck(path) {
  check(typeof path === 'string' && path.length <= 200 && namePattern.test(path))
  for (const part of path.split('/')) check(!part.endsWith('.') && !/^(con|nul|aux|prn|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))
  if (/^meta-inf(?:\/|$)/i.test(path)) check(path === INDEX || path === SIG)
}

// ZIP32 subset: contiguous local records, no extras/comments/descriptors or links.
// Validate central/local agreement and account every byte before decompressing.
function unzip(buf) {
  check(Buffer.isBuffer(buf) && buf.length >= 22 && buf.length <= maxArchive)
  const end = buf.length - 22, u16 = i => buf.readUInt16LE(i), u32 = i => buf.readUInt32LE(i)
  check(u32(end) === 0x06054b50 && !u32(end+4) && !u16(end+20))
  const count = u16(end+10), start = u32(end+16)
  check(count && count <= 2048 && count === u16(end+8) && start + u32(end+12) === end)
  let offset = start, cursor = 0, total = 0
  const entries = [], names = new Set()
  for (let i = 0; i < count; i++) {
    check(offset+46 <= end && u32(offset) === 0x02014b50 && u32(offset+42) === cursor)
    const flags = u16(offset+8), method = u16(offset+10), crc = u32(offset+16)
    const packed = u32(offset+20), size = u32(offset+24), length = u16(offset+28), attr = u32(offset+38)
    check(!(flags & ~0x800) && [0,8].includes(method) && u16(offset+6) <= 20)
    check(!u32(offset+30) && !u16(offset+34) && !(attr & 0x418) && [0,8].includes(attr >>> 28))
    check(offset + 46 + length <= end && cursor + 30 + length + packed <= start)
    check(u32(cursor) === 0x04034b50 && !u16(cursor+28))
    check(buf.subarray(cursor+4,cursor+28).equals(buf.subarray(offset+6,offset+30)))
    const raw = buf.subarray(offset+46,offset+46+length), path = text(raw)
    check(raw.equals(buf.subarray(cursor+30,cursor+30+length)))
    pathCheck(path)
    check(!names.has(path.toLowerCase()))
    names.add(path.toLowerCase())
    total += size
    check(size <= maxArchive && total <= 512*MiB && (path !== 'manifest.json' || size <= MiB/4), 'LIMIT_EXCEEDED')
    cursor += 30 + length
    entries.push({path,method,size,crc,bytes:buf.subarray(cursor,cursor+packed)})
    cursor += packed
    offset += 46 + length
  }
  check(offset === end && cursor === start)
  const files = new Map()
  for (const {path,method,size,crc,bytes} of entries) {
    let data = bytes
    if (method === 8) {
      try {
        const result = inflateRawSync(bytes, {maxOutputLength:Math.max(size,1), info:true})
        check(result.engine.bytesWritten === bytes.length)
        data = result.buffer
      } catch { check(false) }
    }
    check(data.length === size && crc32(data) === crc)
    files.set(path, data)
  }
  return files
}
function zip(files) {
  const locals = [], directory = []
  let offset = 0, size = 0
  for (const [path,data] of files) {
    const name = Buffer.from(path), header = Buffer.alloc(30), entry = Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20,4)
    header.writeUInt16LE(0x800,6)
    header.writeUInt16LE(33,12)
    header.writeUInt32LE(crc32(data),14)
    header.writeUInt32LE(data.length,18)
    header.writeUInt32LE(data.length,22)
    header.writeUInt16LE(name.length,26)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20,4)
    header.copy(entry,6,4,28)
    entry.writeUInt32LE(offset,42)
    locals.push(header,name,data)
    directory.push(entry,name)
    offset += 30 + name.length + data.length
    size += 46 + name.length
  }
  check(offset+size+22 <= maxArchive && files.size <= 2048, 'LIMIT_EXCEEDED')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.size,8)
  end.writeUInt16LE(files.size,10)
  end.writeUInt32LE(size,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...locals,...directory,end])
}
// Fixed member order is RFC 8785 for this closed schema (ASCII paths, safe sizes).
function indexBytes(files) {
  const paths = [...files.keys()].filter(path => path !== INDEX && path !== SIG).sort()
  return Buffer.from(JSON.stringify({files:paths.map(path => ({bytes:files.get(path).length,path,sha256:hash(files.get(path))})),format:1}))
}
export function packDirectory(dir, privateKey, keyId) {
  const unsigned = privateKey == null && keyId == null
  check(unsigned || privateKey?.type === 'private' && privateKey.asymmetricKeyType === 'ed25519' && typeof keyId === 'string' && keyPattern.test(keyId), 'INVALID_ARGUMENT')
  const files = new Map(), names = new Set()
  let total = 0
  function collect(root, prefix) {
    check(lstatSync(root).isDirectory())
    for (const item of readdirSync(root,{withFileTypes:true})) {
      const path = prefix + item.name, filename = join(root,item.name)
      if (path !== 'META-INF') pathCheck(path)
      check(!names.has(path.toLowerCase()))
      names.add(path.toLowerCase())
      if (item.isDirectory()) { collect(filename,path+'/'); continue }
      check(item.isFile())
      if (path === INDEX || path === SIG) continue
      total += lstatSync(filename).size
      check(files.size < 2046 && total <= maxArchive, 'LIMIT_EXCEEDED')
      files.set(path,readFileSync(filename))
    }
  }
  collect(dir,'')
  describe(files)
  const index = indexBytes(files)
  files.set(INDEX,index)
  if(!unsigned)files.set(SIG,Buffer.from(JSON.stringify({algorithm:'Ed25519',keyId,signatureBase64:sign(null,index,privateKey).toString('base64')})))
  return zip(files)
}

const valid = ok => check(ok,'SCHEMA_INVALID')
const label = (s,max=128) => typeof s === 'string' && s.trim().length > 0 && s.length <= max
function fields(value, keys) {
  valid(object(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k)))
}
function validateSchema(ajv, spec, initial) {
  valid(object(spec) && spec.type === 'object' && spec.additionalProperties === false && JSON.stringify(spec).length <= 65536)
  function visit(value,depth) {
    if (!value || typeof value !== 'object') return
    valid(depth <= 24)
    for (const [key,v] of Object.entries(value)) {
      valid(!key.startsWith('$') && !['patternProperties','format','contentSchema'].includes(key))
      // P0 supports bounded simple character classes only, never arbitrary regexes.
      if (key === 'pattern') valid(typeof v === 'string' && /^\^\[[a-zA-Z0-9_-]+\]\{[1-9]\d{0,3}\}\$$/.test(v))
      visit(v,depth+1)
    }
  }
  visit(spec,0)
  try {
    const validate = ajv.compile(spec)
    valid(initial === undefined || validate(initial))
  } catch { valid(false) }
}
function validateNode(node,ajv) {
  const {editor,ports,stateSchema,initialState} = node
  valid(Array.isArray(ports) && ports.length <= 128 && unique(ports.map(p => p?.id)))
  for (const port of ports) {
    fields(port,['id','direction','dataType','max'])
    valid(label(port.id,64) && idPattern.test(port.id) && ['in','out'].includes(port.direction) && ['image','document','json','artifact'].includes(port.dataType))
    valid(Number.isSafeInteger(port.max) && port.max > 0)
  }
  validateSchema(ajv,stateSchema,initialState)
  if (editor?.kind === 'form-v1') {
    fields(editor,['kind'])
    valid(Object.values(stateSchema.properties ?? {}).every(s => ['boolean','number','integer','string'].includes(s?.type)))
    return
  }
  fields(editor,['kind','layers'])
  const {layers} = editor
  valid(editor.kind === 'annotation-v1' && Array.isArray(layers) && layers.length > 0 && layers.length <= 64 && unique(layers.map(l => l?.key)))
  for (const layer of layers) {
    fields(layer,['key','kind','space','min','max',...(layer?.labels !== undefined ? ['labels'] : [])])
    const {key,kind,space,min,max,labels} = layer
    valid(label(key,64) && idPattern.test(key) && stateSchema.properties?.[key]?.type === 'array' && Array.isArray(initialState[key]))
    valid(['points','polygon','polyline','rect'].includes(kind) && ['source','derived'].includes(space))
    valid(Number.isInteger(min) && Number.isInteger(max) && min >= 0 && max >= Math.max(1,min) && max <= 4096 && (kind !== 'rect' || max === 2))
    valid(labels === undefined || (Array.isArray(labels) && labels.length <= max && labels.every(s => label(s))))
  }
}
function describe(files) {
  const manifest = parse(files.get('manifest.json'),MiB/4)
  check(manifest?.hostApi === '^1.0.0','HOST_INCOMPATIBLE')
  valid(manifestValid(manifest) && manifest.version.split('.').every(v => Number.isSafeInteger(Number(v))) && Number.isSafeInteger(manifest.stateVersion))
  const {permissions,optionalPermissions,dependencies,contributes:c} = manifest
  const declared = [...permissions,...optionalPermissions]
  valid(unique(declared) && unique(dependencies.map(d => d.id)))
  const used = new Set(['manifest.json',INDEX,SIG])
  function file(path,kind,suffix='') {
    valid(typeof path === 'string' && path.startsWith(kind+'/') && path.endsWith(suffix) && files.get(path)?.length > 0)
    used.add(path)
    return files.get(path)
  }
  for (const [kind,rows] of Object.entries(c)) if (kind !== 'config') valid(unique(rows.map(row => row.id)))
  function refs(ids,kind) { valid(unique(ids) && ids.every(id => c[kind].some(row => row.id === id))) }
  const ajv = new Ajv({strict:true,ownProperties:true})
  function descriptors(kind,keys,validate) {
    return c[kind].map(({id,path}) => {
      const desc = parse(file(path,kind,'.json'),MiB/4)
      fields(desc,['title',...keys])
      valid(label(desc.title))
      validate(desc)
      return {id,...desc}
    })
  }
  const agents = descriptors('agents',['promptIds','toolIds','nodeTypes','referenceSlots'],a => {
    refs(a.promptIds,'prompts'); refs(a.toolIds,'tools'); refs(a.nodeTypes,'nodes')
    valid(Number.isInteger(a.referenceSlots) && a.referenceSlots >= 0 && a.referenceSlots <= 5)
  })
  const tools = descriptors('tools',['description','capabilityVersion','nodeTypes','requires','entry','inputSchema','outputSchema'],t => {
    refs(t.nodeTypes,'nodes')
    valid(label(t.description,4096) && label(t.capabilityVersion) && versionPattern.test(t.capabilityVersion))
    valid(unique(t.requires) && t.requires.every(p => declared.includes(p)))
    text(file(t.entry,'workers','.js'))
    validateSchema(ajv,t.inputSchema); validateSchema(ajv,t.outputSchema)
  })
  const nodes = descriptors('nodes',['ports','editor','stateSchema','initialState','toolIds'],n => {
    refs(n.toolIds,'tools'); validateNode(n,ajv)
  })
  for (const {path} of c.prompts) text(file(path,'prompts','.md'))
  for (const {path} of c.resources) file(path,'resources')
  const config = parse(file(c.config,'config','.json'),MiB/4)
  fields(config,['schema','defaults'])
  validateSchema(ajv,config.schema,config.defaults)
  for (const path of files.keys()) check(used.has(path))
  return {manifest,agents,tools,nodes,prompts:c.prompts,resources:c.resources,config,files}
}

export function trustedKey({publisherId,keyId,publicKey,bundleIds,fingerprint,archiveSha256,version}) {
  check(label(publisherId) && new RegExp(schema.$defs.reverse.pattern).test(publisherId) && label(keyId) && keyPattern.test(keyId),'INVALID_ARGUMENT')
  check(typeof publicKey === 'string' && /^-----BEGIN PUBLIC KEY-----[a-zA-Z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(publicKey),'INVALID_ARGUMENT')
  const key = createPublicKey(publicKey)
  check(key.asymmetricKeyType === 'ed25519','INVALID_ARGUMENT')
  const actual=hash(key.export({type:'spki',format:'der'}))
  check(fingerprint===undefined||actual===fingerprint,'CONTENT_MISMATCH')
  if(bundleIds!==undefined)check(unique(bundleIds)&&bundleIds.length>0&&bundleIds.every(id=>typeof id==='string'&&new RegExp(schema.$defs.reverse.pattern).test(id)),'INVALID_ARGUMENT')
  if(archiveSha256!==undefined||version!==undefined)check(digestPattern.test(archiveSha256)&&versionPattern.test(version)&&bundleIds?.length===1,'INVALID_ARGUMENT')
  return {publisherId,keyId,publicKey:key.export({type:'spki',format:'pem'}),fingerprint:actual,...(bundleIds?{bundleIds}:{}),...(archiveSha256?{archiveSha256,version}:{})}
}
function verified(files,index,publisherId,trust,bundleId,version,archive) {
  try {
    const sig = parse(files.get(SIG),4096)
    fields(sig,['algorithm','keyId','signatureBase64'])
    const matches = trust.filter(k => k.publisherId === publisherId && k.keyId === sig.keyId)
    if (sig.algorithm !== 'Ed25519' || matches.length !== 1) return false
    if(matches[0].bundleIds&&!matches[0].bundleIds.includes(bundleId))return false
    if(matches[0].archiveSha256!==undefined&&(matches[0].version!==version||hash(archive)!==matches[0].archiveSha256))return false
    const bytes = Buffer.from(sig.signatureBase64,'base64')
    return bytes.length === 64 && bytes.toString('base64') === sig.signatureBase64 && verify(null,index,trustedKey(matches[0]).publicKey,bytes)
  } catch { return false }
}
const capabilities = new Set(['quickjs-worker-v1','image.warpPerspective','image.detectBounds','image.compare','image.composeLayers','assets.readPixels','artifacts.layered'])
export function inspectArchive(buffer,trust,requireValid=true,allowUnsigned=false) {
  const files = unzip(buffer), index = indexBytes(files)
  check(files.get(INDEX)?.equals(index),'CONTENT_MISMATCH')
  const manifest = parse(files.get('manifest.json'),MiB/4)
  const signatureValid = verified(files,index,manifest?.publisherId,trust,manifest?.bundleId,manifest?.version,buffer)
  const accepted = signatureValid || allowUnsigned === true
  if (requireValid) check(accepted,'SIGNATURE_INVALID')
  const {bundleId,version,publisherId,permissions,optionalPermissions,dependencies} = manifest ?? {}
  const digest = hash(index), issues = []
  if (!accepted) issues.push({code:'SIGNATURE_INVALID'})
  else {
    const record = describe(files)
    if (permissions.some(p => !supported.has(p))) issues.push({code:'PERMISSION_DENIED',field:'permissions'})
    for (const dep of dependencies) {
      if (!dep.optional && (!capabilities.has(dep.id) || dep.range !== '^1.0.0')) issues.push({code:'DEPENDENCY_MISSING',field:dep.id})
    }
    if (requireValid) {
      check(!issues.length,issues[0]?.code)
      return {...record,digest,signatureValid,signatureBypassed:!signatureValid}
    }
  }
  valid(manifestValid(manifest))
  return {bundleId,version,digest,publisherId,signatureValid,signatureBypassed:accepted&&!signatureValid,compatible:!issues.length,permissions,optionalPermissions,dependencies,issues}
}

function grantCheck({permissions,optionalPermissions},grants) {
  check(unique(grants) && permissions.every(p => grants.includes(p)) && grants.every(p => supported.has(p) && (permissions.includes(p) || optionalPermissions.includes(p))),'PERMISSION_DENIED')
  return grants.slice()
}
function bundle(record) {
  const {manifest:{bundleId,version},digest,state,generation,grants,tools} = record
  const unavailable = tools.filter(t => t.requires.some(p => !grants.includes(p))).map(({id}) => ({kind:'tool',id,reason:'PERMISSION_DENIED'}))
  return {bundleId,version,digest,state,generation,grants:grants.slice(),unavailable}
}
function compatible(old,next) {
  check(old.manifest.stateVersion === next.manifest.stateVersion,'STATE_INCOMPATIBLE')
  for (const node of old.nodes) {
    const match = next.nodes.find(n => n.id === node.id)
    check(match && isDeepStrictEqual(match.stateSchema,node.stateSchema) && isDeepStrictEqual(match.ports,node.ports),'STATE_INCOMPATIBLE')
  }
}
function newer(next,current) {
  const old = current.split('.').map(Number)
  for (const [i,n] of next.split('.').map(Number).entries()) if (n !== old[i]) return n > old[i]
  return false
}
function atomic(path,data) {
  const tmp = path+'.'+randomUUID()+'.tmp'
  try {
    writeFileSync(tmp,data,{flag:'wx',flush:true,mode:0o600})
    renameSync(tmp,path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

// One desktop service owns this directory. No await between canChange and rename:
// a job cannot start in the middle of a generation swap. The catalog pointer is
// the commit point, never a directory scan of staged packages.
export function createPackages({dir,trust=[],canChange=()=>true,allowUnsigned=false}) {
  const catalog = join(dir,'catalog'), packages = join(dir,'packages')
  mkdirSync(catalog,{recursive:true}); mkdirSync(packages,{recursive:true})
  const rows = new Map(), records = new Map()
  const rowPath = id => join(catalog,hash(id)+'.json')
  function archive(digest) {
    check(typeof digest === 'string' && digestPattern.test(digest))
    return join(packages,digest+'.wlplugin')
  }
  function load(row,ptr) {
    const path = archive(ptr.digest)
    check(lstatSync(path).isFile() && lstatSync(path).size <= maxArchive)
    const record = inspectArchive(readFileSync(path),trust,true,allowUnsigned)
    check(record.digest === ptr.digest && record.manifest.bundleId === row.bundleId && record.manifest.publisherId === row.publisherId && record.manifest.version === ptr.version,'CONTENT_MISMATCH')
    return {...record,state:ptr.state,generation:row.generation,grants:grantCheck(record.manifest,ptr.grants)}
  }
  for (const key of readdirSync(catalog)) {
    if (!/^[a-f0-9]{64}\.json$/.test(key)) continue
    const row = parse(readFileSync(join(catalog,key)),8*MiB)
    check(row.format === 1 && hash(row.bundleId)+'.json' === key && Number.isSafeInteger(row.generation) && row.generation > 0 && object(row.history))
    rows.set(row.bundleId,row)
    if (!row.current) continue
    const {version,digest,state} = row.current
    check(['enabled','disabled'].includes(state) && row.history[version] === digest)
    try { records.set(row.bundleId,load(row,row.current)) }
    catch {
      // A missing/revoked package cannot contribute anything, but can be removed.
      records.set(row.bundleId,{manifest:{bundleId:row.bundleId,publisherId:row.publisherId,version},digest,state:'quarantined',generation:row.generation,grants:[],agents:[],nodes:[],tools:[],resources:[],prompts:[],config:{},files:new Map()})
    }
  }
  // Crashes before or after the pointer swap may leave unreferenced blobs. Only
  // reap our own content-addressed files after the whole catalog parsed cleanly.
  const retained = new Set([...rows.values()].flatMap(row => [row.current?.digest,row.previous?.digest]))
  for (const name of readdirSync(packages)) {
    const match = /^([a-f0-9]{64})\.wlplugin$/.exec(name)
    if (match && !retained.has(match[1])) {
      try { unlinkSync(join(packages,name)) } catch { /* retry on next startup */ }
    }
  }
  function current(id) {
    check(records.has(id),'NOT_FOUND')
    return records.get(id)
  }
  function commit(id,record,previous,buffer) {
    check(canChange(id) === true,'BUNDLE_BUSY')
    const old = rows.get(id), generation = (old?.generation ?? 0)+1
    check(Number.isSafeInteger(generation),'LIMIT_EXCEEDED')
    const history = {...old?.history}
    const row = {format:1,bundleId:id,publisherId:old?.publisherId ?? record.manifest.publisherId,generation,history,previous,current:null}
    if (record) {
      const {digest,state,grants,manifest:{version}} = record
      history[version] = digest
      row.current = {digest,version,state,grants:grants.slice()}
      record = {...record,generation}
    }
    const data = JSON.stringify(row)
    check(Buffer.byteLength(data) <= 8*MiB,'LIMIT_EXCEEDED')
    if (buffer) atomic(archive(record.digest),buffer)
    atomic(rowPath(id),data)
    rows.set(id,row)
    if (record) records.set(id,record)
    else records.delete(id)
    for (const ptr of [old?.current,old?.previous]) {
      if (!ptr || ptr.digest === previous?.digest || ptr.digest === record?.digest) continue
      try { unlinkSync(archive(ptr.digest)) } catch { /* non-authoritative orphan */ }
    }
    return record ? bundle(record) : {bundleId:id,state:'absent',retained:true}
  }
  function put(buffer,grants,upgrade,fromVersion) {
    check(Buffer.isBuffer(buffer) && buffer.length <= maxArchive)
    buffer = Buffer.from(buffer)
    const record = inspectArchive(buffer,trust,true,allowUnsigned)
    const {bundleId:id,version,publisherId} = record.manifest
    const row = rows.get(id), old = records.get(id)
    check(!row || (publisherId === row.publisherId && (!row.history[version] || row.history[version] === record.digest)),'ID_COLLISION')
    if (upgrade) {
      check(old,'NOT_FOUND')
      check(old.manifest.version === fromVersion && newer(version,fromVersion),'REVISION_CONFLICT')
      check(old.state !== 'quarantined','BUNDLE_DISABLED')
      compatible(old,record)
    } else check(!old,'ID_COLLISION')
    record.grants = grantCheck(record.manifest,grants)
    record.state = old?.state ?? 'disabled'
    return commit(id,record,old ? row.current : null,buffer)
  }
  return {
    get: id => records.get(id) ?? null,
    list: () => Array.from(records.values(),bundle),
    async inspect(buffer) { return inspectArchive(buffer,trust,false,allowUnsigned) },
    async install(buffer,grants) { return put(buffer,grants,false) },
    async upgrade(buffer,fromVersion,grants) { return put(buffer,grants,true,fromVersion) },
    async enable(id,digest) {
      const record = current(id), row = rows.get(id)
      check(record.digest === digest,'CONTENT_MISMATCH')
      if (record.state === 'enabled') return bundle(record)
      check(record.state === 'disabled','BUNDLE_DISABLED')
      return commit(id,{...load(row,row.current),state:'enabled'},row.previous)
    },
    async disable(id) {
      const record = current(id)
      if (record.state !== 'enabled') return bundle(record)
      return commit(id,{...record,state:'disabled'},rows.get(id).previous)
    },
    async rollback(id,expectedDigest) {
      const row = rows.get(id), record = current(id)
      check(record.digest === expectedDigest,'CONTENT_MISMATCH')
      check(record.state !== 'quarantined','BUNDLE_DISABLED')
      check(row.previous,'NOT_FOUND')
      const backup = load(row,row.previous)
      // A downgrade may remove additive contributions. Shared schemas must
      // still agree; removed types resolve as readonly-preview in the host.
      compatible(backup,record)
      check(backup.grants.every(p => record.grants.includes(p)),'PERMISSION_DENIED')
      return commit(id,{...backup,state:record.state},null)
    },
    async uninstall(id,expectedDigest) {
      const record = current(id)
      check(record.digest === expectedDigest,'CONTENT_MISMATCH')
      check(record.state !== 'enabled','BUNDLE_BUSY')
      return commit(id,null,null)
    }
  }
}
