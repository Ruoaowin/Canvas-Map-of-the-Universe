import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { crc32 } from 'node:zlib'
import { rename, unlink, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import yazl from 'yazl'
import yauzl from 'yauzl'
import { desktopError, assetMime, MAX_IMAGE_BYTES, MAX_ASSET_BYTES } from './store.js'
import { validateSvg } from './svg-result.js'
import { normalizeCanvasProjectDocument, collectCanvasProjectAssetIds } from '../../server/services/canvas-project-service.js'

const MB = 1024 ** 2, MAX = 4 * 1024 * MB, MANIFEST = 'project.json'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const check = (ok, msg = '压缩包内容不完整或格式不正确。') => { if (!ok) throw desktopError(msg,'PROJECT_ARCHIVE_INVALID') }
const mediaUrl = /^\/api\/(?:canvas\/images|desktop\/local-materials)\/([\w-]+)(?:\/(?:preview|content))?(?:\?.*)?$/
const refKeys = /^(?:_?imageId|assetId|originalAssetId|sourceAssetId|videoAssetId|assetRefs|imageIds|originalRefIds|assetIds|mediaId|_assetId)$/i
const omit = /^(?:__proto__|constructor|prototype|_?localPath|path|filePath|_?storage(?:Path|Key)?|_?previewPath|_?taskId|_?jobId|_?requestId|job|jobs|_?token|authorization|apiKey|keySecret|password|credentials|headers|cookies?|_?base64|b64_json|_?loading|_?uploading|_?uploadError|desktopConversations|projectMemory|_?accountId|ownerUserId|_?localFile|_?fileHandle|_?accessToken|_?refreshToken|_?signedUrl|_?sessionId)$/i
const directId = n => n.assetId || n._imageId || n.imageId || mediaUrl.exec(n.url || n.originalUrl || '')?.[1]
function optionsOf(o){
  const opts = Object.fromEntries(['images','videos','nodes','positions'].map(k=>[k,o?.[k]===true]))
  check(Object.values(opts).some(Boolean),'请至少勾选一项内容。')
  return opts
}

// Rebuild references from the package map, not from paths or IDs on the receiving machine.
function convert(value, resolve, key='', depth=0){
  check(depth<64,'项目嵌套过深。')
  if(typeof value==='string'){
    if(refKeys.test(key))return resolve(value)||undefined
    const m=mediaUrl.exec(value)
    if(m){const id=resolve(m[1]);return id?`/api/canvas/images/${id}${value.includes('/preview')?'/preview':''}`:undefined}
    if(/^(?:file:|blob:|data:|[a-z]:[\\/]|\\\\)/i.test(value)||/url$|^src$|^preview$|^href$/i.test(key))return undefined
    return value
  }
  if(!value||typeof value!=='object')return value
  if(Array.isArray(value))return value.map(v=>convert(v,resolve,key,depth+1)).filter(v=>v!==undefined)
  const obj={}
  for(const [k,v] of Object.entries(value)){
    if(omit.test(k)||k==='editVersion')continue
    const next=convert(v,resolve,k,depth+1)
    if(next!==undefined)obj[k]=next
  }
  if(obj.execution&&['running','queued','processing','pending'].includes(obj.execution.status))obj.execution.status='idle'
  if(['running','queued','processing','pending'].includes(obj.status))obj.status='idle'
  return obj
}

function selectDocument(doc,opts,assets){
  const nodes=[],ids=new Set(),files=new Map()
  const resolve=id=>{
    if(!id)return
    if(!opts.images&&!opts.videos)return
    if(files.has(id))return files.get(id).id
    const asset=assets.get(id)
    if(!asset){if(opts.images&&opts.videos)check(false,'项目有缺失的素材，请先恢复原件。');return}
    if(!(asset.kind==='video'?opts.videos:opts.images))return
    const entry={id:`m${files.size+1}`,asset};files.set(id,entry);return entry.id
  }
  for(const node of doc.nodes){
    const id=directId(node), video=[node.kind,node.type,node.mediaType].includes('video')
    const media=!!id||video||['media','image'].includes(node.kind)||!!node._blankUpload
    const include=media?(id?!!resolve(id):false):opts.nodes
    if(!id&&media&&node.url&&(video?opts.videos:opts.images))check(false,'部分媒体尚未保存到本机素材库，请保存后再导出。')
    if(!include&&!opts.nodes&&(!opts.positions||opts.images||opts.videos))continue
    const geometry={id:node.id,cx:node.cx,cy:node.cy,cw:node.cw,ch:node.ch,o:node.o,groupId:node.groupId,frameId:node.frameId}
    let next
    if(!include||node.kind==='plugin')next={...geometry,kind:'media',mediaType:video?'video':'image',_blankUpload:true,title:node.kind==='plugin'?'插件节点（占位）':'未导出内容'}
    else if(!opts.nodes)next={...geometry,kind:video?'video':'media',mediaType:video?'video':'image',assetId:resolve(id)}
    else next=convert(node,resolve)
    if(include&&id&&node.kind!=='plugin')next.assetId=resolve(id)
    if(!opts.positions)for(const k of ['x','y','cx','cy','cw','ch','width','height','o','_manualSize','rotation','z','zIndex','frameId','groupId','_groupId','_frameId'])delete next[k]
    if(!opts.nodes){delete next.groupId;delete next.frameId}
    nodes.push(next);ids.add(String(next.id))
  }
  const links=opts.nodes?doc.links.filter(l=>ids.has(String(l.from))&&ids.has(String(l.to))):[]
  const layout=opts.nodes&&opts.positions
  const document={nodes,links:convert(links,resolve),groups:layout?convert(doc.groups,resolve):[],frames:layout?convert(doc.frames,resolve):[],camera:opts.positions?doc.camera:undefined,settings:{gridSnapEnabled:doc.settings?.gridSnapEnabled}}
  check(nodes.length>0||document.frames.length,'所选项目没有可导出的对应内容。')
  return {document,files:[...files.values()]}
}

async function readZip(path){
  const zip=await promisify(yauzl.open)(path,{lazyEntries:true,autoClose:false,strictFileNames:true})
  const entries=new Map()
  try{
    check(zip.entryCount>0&&zip.entryCount<=4097)
    await new Promise((resolve,reject)=>{
      let total=0
      zip.on('error',reject).once('end',resolve).on('entry',e=>{
        try{
          const name=e.fileName
          check(name===MANIFEST||/^media\/m[1-9]\d{0,3}\.[a-z0-9]+$/.test(name))
          check(!entries.has(name)&&!e.isEncrypted()&&[0,8].includes(e.compressionMethod))
          check(e.uncompressedSize<=(name===MANIFEST?6*MB:MAX_ASSET_BYTES)&&(total+=e.uncompressedSize)<=MAX)
          entries.set(name,e);zip.readEntry()
        }catch(err){reject(err)}
      });zip.readEntry()
    })
    const get=async name=>{
      const entry=entries.get(name);check(entry)
      const stream=await promisify(zip.openReadStream.bind(zip))(entry)
      const parts=[];let size=0
      await pipeline(stream,new Writable({write(chunk,_encoding,done){
        size+=chunk.length
        if(size>entry.uncompressedSize)return done(desktopError('压缩包尺寸校验失败。'))
        parts.push(chunk);done()
      }}))
      const bytes=Buffer.concat(parts)
      check(size===entry.uncompressedSize&&crc32(bytes)===(entry.crc32>>>0),'压缩包文件校验失败，未导入。')
      return bytes
    }
    const manifest=JSON.parse((await get(MANIFEST)).toString('utf8'))
    check(manifest.format==='walangx-canvas'&&manifest.version===1&&Array.isArray(manifest.media)&&manifest.media.length===entries.size-1)
    return {get,manifest,close:()=>zip.close()}
  }catch(e){zip.close();throw e}
}

const counts=(document,media)=>({nodes:document.nodes.length,images:media.filter(x=>x.mime.startsWith('image/')).length,videos:media.filter(x=>x.mime.startsWith('video/')).length})
export function createProjectArchive({projects,assets,userId}){
  return {
    async export(projectId,options,path){
      const project=await projects.get(userId,projectId);check(project,'未找到该项目。')
      const opts=optionsOf(options),{document,files}=selectDocument(project.document,opts,assets)
      const zip=new yazl.ZipFile(),media=[],temp=path+'.'+randomUUID()+'.tmp'
      let total=0
      for(const {id,asset} of files){
        const source=assets.locate(asset).path
        const ext=asset.mime.split('/')[1].split('+')[0].replace('x-','')
        const file=`media/${id}.${ext}`
        const size=(await stat(source)).size
        check(size===asset.size&&size>0&&asset.sha256,'原素材已变更，请重新导入素材后再导出。')
        check((total+=size)<MAX&&media.length<4096,'项目包超过 4 GiB 或 4096 份素材，请分批导出。')
        media.push({id,file,name:basename(asset.name||file),mime:asset.mime,size,sha256:asset.sha256})
        zip.addReadStreamLazy(file,{compress:false,size},done=>{
          // Verify the actual stream, including external library files changed in place.
          const input=createReadStream(source),digest=createHash('sha256')
          input.on('error',e=>zip.outputStream.destroy(e))
          input.on('data',chunk=>digest.update(chunk))
          input.once('end',()=>{if(digest.digest('hex')!==asset.sha256)zip.outputStream.destroy(desktopError('原文件已变更，已取消导出。'))})
          done(null,input)
        })
      }
      const manifest=Buffer.from(JSON.stringify({format:'walangx-canvas',version:1,name:project.name,options:opts,document,media}))
      check(manifest.length<=6*MB&&manifest.length+total<=MAX)
      zip.addBuffer(manifest,MANIFEST)
      zip.on('error',e=>zip.outputStream.destroy(e))
      try{
        const written=pipeline(zip.outputStream,createWriteStream(temp,{flags:'wx'}));zip.end();await written
        await rename(temp,path);return counts(document,media)
      }finally{await unlink(temp).catch(()=>{})}
    },
    async import(path){
      const created=[];let zip
      try{
        zip=await readZip(path)
        const {name,document,media,options}=zip.manifest,opts=optionsOf(options)
        check(typeof name==='string'&&Array.isArray(document.nodes)&&Array.isArray(document.links)&&Array.isArray(document.groups)&&Array.isArray(document.frames))
        const map=new Map(),nodeIds=new Set()
        for(const m of media){
          const mime=assetMime(m.mime,true)
          check(/^m[1-9]\d{0,3}$/.test(m.id)&&!map.has(m.id)&&m.file.startsWith(`media/${m.id}.`)&&m.mime===mime)
          check(Number.isSafeInteger(m.size)&&m.size>0&&m.size<=(mime.startsWith('image/')?MAX_IMAGE_BYTES:MAX_ASSET_BYTES))
          map.set(m.id,randomUUID())
        }
        const resolve=id=>{if(!id)return;check(map.has(id),'素材引用不完整。');return map.get(id)}
        const clean=convert({nodes:document.nodes,links:document.links,groups:document.groups,frames:document.frames,camera:document.camera,settings:typeof document.settings?.gridSnapEnabled==='boolean'?{gridSnapEnabled:document.settings.gridSnapEnabled}:{}},resolve)
        for(const [i,n] of clean.nodes.entries()){
          check(n&&['string','number'].includes(typeof n.id)&&!nodeIds.has(String(n.id))&&n.kind!=='plugin'&&!n.plugin)
          nodeIds.add(String(n.id))
          if(!opts.positions)Object.assign(n,{cx:80+(i%4)*420,cy:80+Math.floor(i/4)*440,cw:340,ch:320,o:i+1})
        }
        for(const l of clean.links)check(nodeIds.has(String(l.from))&&nodeIds.has(String(l.to)),'项目连线指向不存在的节点。')
        const normalized=normalizeCanvasProjectDocument(clean),allowed=new Set(map.values())
        check(collectCanvasProjectAssetIds(normalized).every(id=>allowed.has(id)))
        for(const m of media){
          const bytes=await zip.get(m.file);check(bytes.length===m.size&&hash(bytes)===m.sha256,'项目素材校验失败，未导入。')
          const svg=m.mime==='image/svg+xml'?validateSvg(bytes):null
          const asset=await assets.save({id:map.get(m.id),name:basename(m.name),bytes,mime:m.mime,source:svg?'generated':'import',...(svg?{svgInfo:{layerCount:svg.layers?.length||0}}:{})})
          created.push(asset.id)
        }
        const project=await projects.create(userId,{name:name.slice(0,54)+'（导入）',document:normalized})
        return {project,...counts(normalized,media)}
      }catch(err){
        for(const id of created)await assets.remove(id).catch(()=>{})
        throw err.status?err:desktopError('项目导入失败，请检查 ZIP 完整性及可用磁盘空间。','PROJECT_IMPORT_FAILED')
      }finally{zip?.close()}
    }
  }
}
