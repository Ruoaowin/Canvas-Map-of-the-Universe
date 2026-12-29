import {dialog,utilityProcess} from 'electron'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync} from 'node:fs'
const commands = new Map(Object.entries({invert:11,preview:3,apply:4,revert:5,undo:6,redo:7,duplicate:8,toggle:9,save:10,layer0:16,layer1:17,layer2:18,layer3:19}))
export function createEditorHost(root, storage) {
  let worker, ctx, pending
  function close() { const w=worker; worker=null;ctx=null;w?.kill() }
  async function request(op,payload=Buffer.alloc(0)) {
    const w=worker
    const result=await new Promise((resolve,reject)=>{
      const finish=(error,value)=>{clearTimeout(timer);w.off('message',onData);w.off('exit',onExit);error?reject(error):resolve(value)}
      const onData=value=>finish(null,value)
      const onExit=()=>finish(Error('Rust 编辑进程已经退出，请重新打开'))
      const timer=setTimeout(()=>{finish(Error('Rust 核心超时，未保存'));close()},20000)
      w.once('message',onData);w.once('exit',onExit)
      w.postMessage(Buffer.concat([Buffer.from([op]),payload]))
    })
    if(result.error)throw Error(result.error)
    const bytes=Buffer.from(result.bytes), end=24+bytes.readUInt32LE(20)
    if(worker!==w || !ctx)throw Error('会话已失效')
    const png=bytes.subarray(24,end)
    if(op===10){
      const saved=await storage().commit(ctx,png,bytes.subarray(end),bytes[1])
      close()
      return {saved}
    }
    return {...JSON.parse(bytes.subarray(end).toString()),format:ctx.format,imported:!!ctx.imported,session:ctx.session,version:ctx.depth,number:ctx.sourceNumber,active:bytes[1],count:bytes[2],preview:!!bytes[3],undo:bytes[4],redo:bytes[5],visible:bytes[6],width:bytes.readUInt32LE(8),height:bytes.readUInt32LE(12),revision:bytes.readUInt32LE(16),png:new Uint8Array(png)}
  }
  async function handle(q) {
    if(!q || typeof q!=='object')throw Error('无效请求')
    if(q.action==='open'){
      if(ctx) throw Error('已有编辑会话')
      if(Object.keys(q).some(k=>!['action','projectId','nodeId','assetId','revision'].includes(k))) throw Error('只接受项目节点标识')
      const {bytes,ctx:target}=await storage().load(q)
      ctx={...target,session:randomUUID()}
      try {
        worker=utilityProcess.fork(join(root,'editor-worker.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),[],{serviceName:'Vel Raster Engine',stdio:'pipe'})
        worker.stderr?.on('data',buf=>console.error('Editor:',buf.toString().slice(0,300)))
        worker.on('error',()=>{})
        const response=await request({png:1,velr:2,pcraft:12}[ctx.format],bytes)
        if(ctx.format==='pcraft' && Number.isInteger(ctx.active) && ctx.active!==response.active){
          if(ctx.active<0||ctx.active>=response.count)throw Error('活动层索引无效')
          return await request(16+ctx.active)
        }
        return response
      } catch(e) {close();throw e}
    }
    if(!ctx || q.session!==ctx.session)throw Error('编辑会话已过期')
    if(q.action==='cancel'){close();return {cancelled:true}}
    if(!worker)throw Error('编辑进程已退出，请关闭后重新打开。')
    if(q.action==='import'){
      const pick=await dialog.showOpenDialog({title:'打开分层文档作为新版本',properties:['openFile'],filters:[{name:'PCraft v1',extensions:['pcraft']}]})
      if(pick.canceled)return request(0)
      const [file]=pick.filePaths, st=lstatSync(file)
      if(!st.isFile()||st.isSymbolicLink()||st.size>72<<20||!file.toLowerCase().endsWith('.pcraft'))throw Error('请选择本机 pcraft 文档')
      const result=await request(12,readFileSync(file))
      ctx.imported=true;ctx.format='pcraft'
      return {...result,imported:true,format:'pcraft'}
    }
    if(q.action==='command'){
      if(!q.value||typeof q.value.id!=='string')throw Error('命令格式错误')
      const payload=Buffer.from(JSON.stringify(q.value))
      if(payload.length>65536)throw Error('命令参数超限')
      return request(13,payload)
    }
    if(q.action==='opacity'  && Number.isInteger(q.value)&&q.value>=0&&q.value<=100)return request(32+q.value)
    if(!commands.has(q.action))throw Error('未知编辑命令')
    return request(commands.get(q.action))
  }
  return {
    get active(){return !!ctx || !!pending},
    async call(q){
      if(pending)return {error:'上一个操作尚未完成'}
      try {pending=handle(q);return await pending}
      catch(e){return {error:e.message}}
      finally {pending=null}
    },
    async dispose(){await pending?.catch(()=>{});close()}
  }
}
