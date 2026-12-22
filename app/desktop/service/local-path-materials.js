import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { materialScope as scopeOf, sameMaterialScope } from './asset-catalog.js';
import { agentMessageMatches } from '../../shared/agent-image-context.js';
const fail=(message,code,status=400)=>Object.assign(new Error(message),{code,status});
const MIME={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.avif':'image/avif','.heic':'image/heic','.heif':'image/heif','.bmp':'image/bmp','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.m4v':'video/x-m4v','.mkv':'video/x-matroska','.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.json':'application/json'};
const digestFile = filePath => new Promise((resolve,reject)=>{const hash=createHash('sha256');const input=createReadStream(filePath);input.on('error',reject);input.on('data',chunk=>hash.update(chunk));input.on('end',()=>resolve(hash.digest('hex')));});
// The record is only a locator. No bytes, base64, previews or extracted text
// live here. Consumers open the original path on demand and release it.
export function createLocalPathMaterials({store,inspect=realpath,statFile=stat}={}){
  const category='localPathMaterial';
  function belongs(row,scope,legacyIds){
    if (sameMaterialScope(row.scope,scope)) return true;
    if (Object.hasOwn(row.scope,'owner') || !scope.owner || row.scope.project!==scope.project ||
        row.scope.session!==scope.session || row.scope.thread!==scope.thread) return false;
    return legacyIds().has(row.id);
  }
  // Only migrate visibility when an old locator has a matching saved upload.
  function legacyUploads(scope){
    let ids;
    return ()=>ids ??= new Set((store.chat?.(scope.project)?.messages||[])
      .filter(m=>m.role==='user' && agentMessageMatches(m,scope))
      .flatMap(m=>Array.isArray(m.files)?m.files.map(file=>file.assetId):[]));
  }
  async function probe(input){const resolved=await inspect(path.resolve(String(input)));const info=await statFile(resolved);if(!info.isFile())throw fail('只能登记本地文件，不能登记目录','DESKTOP_LOCAL_PATH_NOT_FILE',422);return {path:resolved,size:info.size,mtimeMs:info.mtimeMs};}
  async function register({scope,path:input,name,mime='',id=randomUUID()}={}){
    if(typeof input!=='string'||!input.trim())throw fail('请选择本地素材文件','DESKTOP_LOCAL_PATH_REQUIRED',400);
    const now=Date.now(),file=await probe(input),safe=scopeOf(scope),detected=String(mime||MIME[path.extname(file.path).toLowerCase()]||'application/octet-stream'),kind=detected.startsWith('image/')?'image':detected.startsWith('video/')?'video':'file';
    if(kind==='file'&&!/^text\/(?:plain|markdown|csv)$|^application\/json$/.test(detected))throw fail('当前文档路径读取仅支持 UTF-8 文本、Markdown、CSV 和 JSON','DESKTOP_LOCAL_PATH_UNSUPPORTED_TYPE',415);
    const sha256=await digestFile(file.path),after=await probe(file.path);
    if(after.size!==file.size||after.mtimeMs!==file.mtimeMs)throw fail('文件在登记期间发生变化，请确认后重试','DESKTOP_LOCAL_PATH_CHANGED',409);
    const existing=list(safe).find(row=>row.path===file.path && (!safe.owner || row.sha256===sha256));
    if(existing&&existing.size===file.size&&existing.mtimeMs===file.mtimeMs&&existing.sha256===sha256&&existing.mime===detected)return existing;
    if(existing)return store.write(category,existing.id,{...existing,name:String(name||path.basename(file.path)).slice(0,240),mime:detected,kind,size:file.size,sha256,mtimeMs:file.mtimeMs,revision:existing.revision+1,updatedAt:now});
    return store.write(category,id,{id,scope:safe,path:file.path,name:String(name||path.basename(file.path)).slice(0,240),mime:detected,kind,size:file.size,sha256,mtimeMs:file.mtimeMs,registeredAt:now,updatedAt:now,revision:1});
  }
  async function status(id,scope){const row=get(id,scope);try{const now=await probe(row.path);return {row:{...row},state:now.path===row.path&&now.size===row.size&&now.mtimeMs===row.mtimeMs?'available':'changed',observed:now};}catch{return {row:{...row},state:'missing',observed:null};}}
  async function relink(id,scope,newPath){const row=get(id,scope),file=await probe(newPath),sha256=await digestFile(file.path);return store.write(category,id,{...row,path:file.path,name:path.basename(file.path),size:file.size,sha256,mtimeMs:file.mtimeMs,revision:row.revision+1,updatedAt:Date.now()});}
  function get(id,scope){const row=store.read(category,String(id)),safe=scopeOf(scope);if(!row||!belongs(row,safe,legacyUploads(safe)))throw fail('本地素材引用不存在','DESKTOP_LOCAL_MATERIAL_MISSING',404);return row;}
  function list(scope){const safe=scopeOf(scope),legacy=legacyUploads(safe);return store.list(category).filter(row=>belongs(row,safe,legacy)).sort((a,b)=>b.updatedAt-a.updatedAt);}
  async function resolveForRead(id,scope){const result=await status(id,scope);if(result.state!=='available')throw fail(result.state==='missing'?'素材原文件已移动或不存在':'素材原文件已变化，请确认后更新引用',`DESKTOP_LOCAL_MATERIAL_${result.state.toUpperCase()}`,409);return result.row.path;}
  async function readText(id,scope,{offset=0,limit=24576}={}){
    const filePath=await resolveForRead(id,scope),size=statSync(filePath).size,start=Math.min(Math.max(0,Number(offset)||0),size);
    const count=Math.min(32768,Math.max(1,Number(limit)||24576)),handle=await open(filePath,'r');
    try{
      const buffer=Buffer.alloc(count),{bytesRead}=await handle.read(buffer,0,count,start);
      let valid=bytesRead,text='';
      while(valid>0){try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,valid));break;}catch{valid--;}}
      const nextOffset=start+valid;
      return{text,offset:start,nextOffset,bytesRead:valid,returnedBytes:valid,eof:nextOffset>=size,size};
    }finally{await handle.close();}
  }
  return {register,get,list,status,relink,resolveForRead,readText};
}
