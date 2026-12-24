import { createHash, randomUUID } from 'node:crypto'
import Ajv from 'ajv/dist/2020.js'

export const uid = () => randomUUID()
export const MiB = 1024 ** 2
export const hash = value => createHash('sha256').update(value).digest('hex')
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function check(test, code='INVALID_ARGUMENT', message=code, details) {
  if (!test) throw Object.assign(new Error(message),{code,details})
}
export function safeJson(data,limit=MiB) {
  const raw=JSON.stringify(data)
  check(raw && Buffer.byteLength(raw)<=limit,'LIMIT_EXCEEDED')
  function walk(value,depth) {
    check(depth<=40,'LIMIT_EXCEEDED')
    if (value && typeof value==='object') for(const key of Object.keys(value)) {
      check(!['__proto__','constructor','prototype'].includes(key),'SCHEMA_INVALID')
      walk(value[key],depth+1)
    } else if(typeof value==='number') check(Number.isFinite(value))
  }
  walk(data,0)
  return raw
}
export function digest(data) {
  return hash(JSON.stringify(data,(_,v)=>object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v))
}
const validators=new WeakMap()
export function validate(schema,data){
  check(object(schema),'SCHEMA_INVALID')
  if(!validators.has(schema))validators.set(schema,new Ajv({strict:true,ownProperties:true,addUsedSchema:false}).compile(schema))
  const fn=validators.get(schema)
  check(fn(data),'SCHEMA_INVALID','输入或输出不符合插件声明',{field:fn.errors?.[0]?.instancePath})
}
export function allowed(pkg,permission){check(pkg.grants.includes(permission),'PERMISSION_DENIED')}
export function usable(pkg,tool){return tool.requires.every(p=>pkg.grants.includes(p)) && pkg.grants.includes('jobs.local')}
export const alias=(pkg,t)=>'wp_'+hash(pkg.manifest.bundleId+':'+t.id).slice(0,32)
export function publicTool(pkg,t){
  const {id,title,description,inputSchema,outputSchema,requires,capabilityVersion,nodeTypes}=t
  return {id,command:id,title,description,inputSchema,outputSchema,requires,capabilityVersion,nodeTypes,alias:alias(pkg,t)}
}
export function stateSource(def,state){
  const derived=new Set((def.editor.layers||[]).filter(l=>l.space==='derived').map(l=>l.key))
  return Object.fromEntries(Object.entries(state).filter(([k])=>!derived.has(k)))
}
export function checkAnnotations(def,state,source,derived){
  validate(def.stateSchema,state);safeJson(state,65536)
  for(const layer of def.editor.layers||[]){
    const points=state[layer.key] || [], target=layer.space==='source'?source:derived
    check(Array.isArray(points)&&points.length<=layer.max,'SCHEMA_INVALID')
    if(!points.length)continue
    check(target?.width && target?.height,'INPUT_CHANGED','标注所依赖的图像未就绪')
    for(const point of points)check(Number.isFinite(point?.x)&&Number.isFinite(point?.y)&&point.x>=0&&point.y>=0&&point.x<=target.width&&point.y<=target.height,'SCHEMA_INVALID','点位超出归一图像边界')
  }
}
// RC.1 compatibility: forward same-name scalar keys and the preview chosen
// by the previous result index. Authority always comes from the host ledger.
export async function mapPrevious(ledger,req,node,tool,params){
  const input={...params.input},options={...params.options},p=node.plugin
  const fields=tool.inputSchema.properties?.input?.properties||{}
  if(params.previousReceiptId){
    const receipt=await ledger.receipt(req.projectId,{receiptId:params.previousReceiptId})
    check(receipt && receipt.nodeId===node.id && receipt.projectId===req.projectId && receipt.bundleId===p.bundleId && receipt.bundleVersion===req.bundleVersion && p.receiptIds.includes(receipt.receiptId),'SCOPE_DENIED')
    const preview=receipt.artifacts.find(a=>a.preview && a.role==='preview' && a.ref===p.previewRef)
    check(preview && !p.previewStale && p.assetRefs.includes(preview.ref) && preview.parentRefs.includes(p.assetRefs[0]),'INPUT_CHANGED')
    for(const key of Object.keys(fields)){
      if(!key.endsWith('Key')||!Object.hasOwn(receipt.output,key))continue
      const refKey=key.slice(0,-3)+'Ref'
      if(!Object.hasOwn(fields,refKey))continue
      for(const [k,value] of [[key,receipt.output[key]],[refKey,preview.ref]]){
        check(input[k]===undefined||input[k]===value,'INPUT_CHANGED');input[k]=value
      }
    }
    for(const key of Object.keys(tool.inputSchema.properties?.options?.properties||{})){
      if(key==='phase'||!Object.hasOwn(receipt.output,key)||typeof receipt.output[key]!=='number')continue
      check(options[key]===undefined||options[key]===receipt.output[key],'INPUT_CHANGED')
      options[key]=receipt.output[key]
    }
  }
  if(fields.assetRef && p.assetRefs.length){
    const chosen=params.masterKey?p.masters?.find(m=>m.key===params.masterKey)?.ref:p.assetRefs[0]
    check(chosen&&p.assetRefs.includes(chosen)&&(input.assetRef===undefined||input.assetRef===chosen),'SCOPE_DENIED')
    input.assetRef=chosen
  }
  for(const [k,value] of Object.entries(input)){
    if(k==='assetRef'||!k.endsWith('Ref')||typeof value!=='string')continue
    if(value.startsWith('pa_')||p.assetRefs.includes(value))check(params.previousReceiptId && value===p.previewRef,'SCOPE_DENIED')
  }
  validate(tool.inputSchema,{input,options})
  return {input,options}
}
