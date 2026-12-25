import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {desktopError} from './store.js'
import {limitedResponse} from '../../server/services/custom-api-media.js'

const MiB=1024**2
const fail=(message,code='VIDEO_READ_PROTOCOL')=>{throw desktopError(message,code,422)}
const check=(condition,message='视频工具返回了不完整或不匹配的调用。')=>{if(!condition)fail(message)}
const budget=()=>fail('视频读取已达到本次预算，请缩短片段或缩小分析范围。','VIDEO_READ_LIMIT')
const positive=n=>Number.isFinite(n)&&n>0
export const usesVideoRead=model=>/^(?:openai\/)?gpt-6\.3-astra$/i.test(model||'')

function binary(name){
  const file=name+(process.platform==='win32'?'.exe':'')
  const dirs=[process.resourcesPath&&join(process.resourcesPath,'video-tools'),fileURLToPath(new URL('../node_modules/@seydx/node-av-ffmpeg-lgpl-win32-x64/',import.meta.url))]
  for(const dir of dirs)if(dir&&existsSync(join(dir,file)))return join(dir,file)
  fail('工作台解码器缺失，请修复安装。','VIDEO_DECODER_MISSING')
}
function decode(name,args,signal,maxBuffer=MiB){
  return new Promise((resolve,reject)=>execFile(binary('ffmpeg'),['-hide_banner','-v',name==='metadata'?'info':'error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,ogg',...args],{encoding:'buffer',timeout:30000,windowsHide:true,signal,maxBuffer},(err,data,stderr)=>{
    if(err)reject(signal?.reason||desktopError('视频解码失败或超过读取限制，请检查本机解码器及视频格式。','VIDEO_DECODE_FAILED',422))
    else resolve(name==='metadata'?stderr.toString('utf8').split('Stream mapping:')[0]:data)
  }))
}
async function probe(file,signal){
  const info=await decode('metadata',['-nostdin','-threads','2','-i',file,'-map','0:v:0','-t','0','-f','null','-'],signal)
  const time=info.match(/^  Duration: (\d+):(\d+):([\d.]+)/m)
  const track=info.match(/^  Stream #0:\d+[^\n]*?Video:[^\n]*?,\s+([1-9]\d*)x([1-9]\d*)\b[^\n]*?([\d.]+) fps/m)
  check(track&&time,'视频轨道、时长或帧率不可读取。')
  const duration_seconds=Number(time[1])*3600+Number(time[2])*60+Number(time[3]),source_fps=Number(track[3])
  const rotate=Math.abs(Number(info.match(/rotation of (-?[\d.]+) degrees/)?.[1]||0))%180===90
  const width=Number(track[rotate?2:1]),height=Number(track[rotate?1:2])
  if(!positive(source_fps)||!positive(duration_seconds)||duration_seconds>181||!positive(width)||!positive(height)||width*height>34000000)budget()
  return {width,height,duration_seconds,source_fps,has_audio:/^  Stream #0:\d+[^\n]*Audio:/m.test(info)}
}
async function readRange(file,meta,c,signal,limits){
  const {start_seconds:start,end_seconds:end,modalities,frames}=c
  check(c.status==='completed'&&Number.isFinite(start)&&start>=0&&positive(end)&&start<end&&end<=meta.duration_seconds+.001)
  check(Array.isArray(modalities)&&modalities.length&&modalities.every(x=>['audio','frames'].includes(x)))
  const result={},args=['-nostdin','-threads','2','-ss',String(start),'-i',file,'-t',String(end-start)]
  if(modalities.includes('frames')){
    const fps=frames?.fps
    check(positive(fps));const count=Math.ceil((end-start)*fps-1e-8)
    if(fps>60||count<1||count>limits.frames)budget()
    const {x,y,width:w,height:h}=frames.crop||{x:0,y:0,width:meta.width,height:meta.height}
    check([x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=meta.width&&y+h<=meta.height)
    const {width,height}=frames.size||{width:w,height:h}
    if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4096)||width*height*count>100000000)budget()
    const jpeg=await decode('ffmpeg',[...args,'-map','0:v:0','-an','-vf',`fps=${fps}:start_time=0:round=up,crop=${w}:${h}:${x}:${y}:exact=1,scale=${width}:${height}`,'-frames:v',String(count),'-q:v','3','-f','image2pipe','-c:v','mjpeg','pipe:1'],signal,24*MiB)
    result.frames=[]
    for(let pos=0;pos<jpeg.length;){
      const stop=jpeg.indexOf(Buffer.from([255,217]),pos);check(stop>pos&&jpeg[pos]===255&&jpeg[pos+1]===216)
      const timestamp_seconds=start+result.frames.length/fps;check(timestamp_seconds<end)
      result.frames.push({timestamp_seconds,image_url:'data:image/jpeg;base64,'+jpeg.subarray(pos,stop+2).toString('base64')});pos=stop+2
    }
    check(result.frames.length>0,'请求时段没有可读画面。');limits.frames-=result.frames.length
  }
  if(modalities.includes('audio')&&meta.has_audio){
    const audio=await decode('ffmpeg',[...args,'-map','0:a:0','-vn','-ac','1','-ar','24000','-c:a','pcm_s16le','-f','wav','pipe:1'],signal,10*MiB)
    check(audio.length>44);result.audio={start_seconds:start,audio_url:'data:audio/wav;base64,'+audio.toString('base64')}
  }
  return Object.keys(result).length?result:'No audio track in this video.'
}

export async function runVideoRead({model,messages,send,signal,reasoningLevel,onEvent}){
  const current=messages.findLast(m=>m.role==='user'),parts=current?.content
  check(Array.isArray(parts)&&parts.filter(p=>p.type==='video_url').length===1)
  const url=parts.find(p=>p.type==='video_url').video_url.url
  check(/^data:video\/(mp4|webm|ogg);base64,/.test(url))
  const bytes=Buffer.from(url.slice(url.indexOf(',')+1),'base64');if(!bytes.length||bytes.length>24*MiB)budget()
  const dir=await mkdtemp(join(tmpdir(),'studio-read-')),file=join(dir,'source.video')
  const abort=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(180000)])
  try{
    await writeFile(file,bytes,{flag:'wx',mode:0o600});const meta=await probe(file,abort)
    const video_id='clip',limits={frames:180},seen=new Set(),usage={inputTokens:0,outputTokens:0}
    const input=[{role:'user',content:parts.map(p=>p.type==='video_url'?{type:'input_video_reference',execution:'client',video_id}:p.type==='image_url'?{type:'input_image',image_url:p.image_url.url}:{type:'input_text',text:p.text})}]
    const instructions=messages.filter(m=>m.role==='system').map(m=>m.content).join('\n')+'\nUse video_read for the attached video. Inspect the actual frames before answering. Do not guess from metadata.'
    for(let round=1;round<=8;round++){
      abort.throwIfAborted()
      const body={model,instructions,input,store:false,stream:true,parallel_tool_calls:false,include:['reasoning.encrypted_content'],tools:[{type:'video_read',execution:'client'}]}
      if(['low','medium','high','xhigh','max'].includes(reasoningLevel))body.reasoning={effort:reasoningLevel}
      const payload=JSON.stringify(body);if(Buffer.byteLength(payload)>36*MiB)budget()
      const response=await send(payload,abort)
      if([400,404,405,415,422,501].includes(response.status)){
        const diagnostic=await limitedResponse(response,65536).catch(e=>String(e.message))
        const fields=['input_video_reference','video_read','execution','stream','model','endpoint'].filter(k=>diagnostic.includes(k))
        fail(`所选渠道拒绝 Responses 视频工具请求（HTTP ${response.status}，第 ${round} 轮${fields.length?'，涉及 '+fields.join('、'):''}），请核对 video_read 和 input_video_reference 支持。未降级或重试。`,'VIDEO_READ_UNSUPPORTED')
      }
      const raw=(await limitedResponse(response,12*MiB)).toString('utf8')
      let data
      try{
        if(raw.trimStart().startsWith('{'))data=JSON.parse(raw)
        else for(const line of raw.split(/\r?\n/)){
          if(!line.startsWith('data:')||line.includes('[DONE]'))continue
          const event=JSON.parse(line.slice(5))
          if(event.type==='response.completed')data=event.response
          if(['response.failed','response.incomplete','error'].includes(event.type)){
            const error=event.response?.error||event.error||event
            if(error.code==='service_unavailable')throw desktopError(`视频工具第 ${round} 轮：上游服务暂不可用，未自动重试或切换模型。`,'VIDEO_READ_SERVICE_UNAVAILABLE',503)
            const hints=['video_read','input_video_reference','unknown','unsupported','invalid','tool','execution','model','stream','403','400'].filter(k=>JSON.stringify(error).toLowerCase().includes(k))
            fail(`视频工具第 ${round} 轮 ${event.type}：${hints.join(' / ')||'上游未完成'}，未重发。`)
          }
        }
      }catch(e){if(e.code?.startsWith('VIDEO_READ_'))throw e;fail(`视频工具第 ${round} 轮响应格式异常，未重发。`)}
      check(data,'没有收到完整的 Responses 结束事件。')
      check(data.status==='completed'&&Array.isArray(data.output),'视频工具响应未完成，已停止续发。')
      usage.inputTokens+=Number(data.usage?.input_tokens)||0;usage.outputTokens+=Number(data.usage?.output_tokens)||0
      const calls=data.output.filter(x=>['video_metadata_call','video_read_call'].includes(x.type))
      check(data.output.every(x=>['message','reasoning','video_metadata_call','video_read_call'].includes(x.type)))
      if(!calls.length){
        if(limits.frames===180)fail('渠道未请求任何视频画面，不能据此分析脚本。','DESKTOP_VIDEO_UNREADABLE')
        const content=data.output.filter(x=>x.type==='message').flatMap(m=>m.content||[]).filter(p=>p.type==='output_text').map(p=>p.text).join('\n').trim()
        check(content,'没有收到视频分析正文。');return {content,toolCalls:[],usage,videoRead:{rounds:round,calls:seen.size,frames:180-limits.frames}}
      }
      input.push(...data.output.map(x=>x.type==='video_read_call'?{...x,execution:'client'}:x))
      for(const c of calls){
        const read=c.type==='video_read_call'
        check((c.execution==='client'||(read&&c.execution==null))&&c.file_id==null&&c.video_id===video_id&&typeof c.call_id==='string'&&c.call_id.length>0&&c.call_id.length<=64&&!seen.has(c.call_id))
        if(seen.size>=12)budget();seen.add(c.call_id)
        onEvent?.({_videoRead:{round,kind:c.type,start:c.start_seconds,end:c.end_seconds}})
        const output=read?await readRange(file,meta,c,abort,limits):meta
        input.push({type:c.type+'_output',execution:'client',call_id:c.call_id,...(read?{status:'completed'}:{}),output})
      }
    }
    budget()
  }finally{await rm(dir,{recursive:true,force:true})}
}
