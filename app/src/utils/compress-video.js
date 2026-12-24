import { preferredVideoRecorderMime, readVideoFileMetadata } from './video-trim.js'

/** Pick a conservative MediaRecorder bitrate for the duration and byte budget. */
export function videoCompressionBitrate(duration, targetBytes) {
  const seconds=Math.max(0.25,Number(duration)||0)
  const budget=Math.max(256*1024,Number(targetBytes)||0)
  const audio=96_000
  const total=Math.floor(budget*8/seconds*0.86)
  return Math.max(320_000,Math.min(8_000_000,total-audio))
}

/**
 * Transcode a local video in Chromium to a size-bounded WebM using its native
 * decoder and MediaRecorder. The source file is never modified. This is real
 * time for playback; callers should show compression progress to the user.
 */
export async function compressVideo(file,{targetBytes=24*1024*1024,onProgress}={}) {
  if(!file) throw new Error('未选择视频')
  if(typeof MediaRecorder==='undefined') throw new Error('当前环境不支持视频自动压缩，请换用较小的 MP4/WebM 视频')
  const meta=await readVideoFileMetadata(file)
  const duration=Number(meta.duration)||0
  if(!(duration>0)) throw new Error('无法读取视频时长，无法自动压缩')
  if(duration>15.5) throw new Error('视频最长 15 秒，请先裁剪片段')
  const mimeType=preferredVideoRecorderMime()
  if(!mimeType) throw new Error('当前环境不支持 WebM 视频压缩')
  const video=document.createElement('video')
  const objectUrl=URL.createObjectURL(file)
  video.src=objectUrl;video.muted=true;video.playsInline=true;video.preload='auto'
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('视频加载超时，无法自动压缩')),10000)
      video.onloadedmetadata=()=>{clearTimeout(timer);resolve()}
      video.onerror=()=>{clearTimeout(timer);reject(new Error('视频无法解码，无法自动压缩'))}
    })
    const capture=video.captureStream||video.mozCaptureStream
    if(typeof capture!=='function') throw new Error('当前环境不支持读取视频流，无法自动压缩')
    const stream=capture.call(video)
    const chunks=[]
    let recorder
    let ticker=0
    let settled=false
    const cleanup=()=>{clearInterval(ticker);video.pause();stream.getTracks().forEach(track=>track.stop())}
    const result=await new Promise((resolve,reject)=>{
      const finish=(error)=>{
        if(settled)return;settled=true;cleanup()
        if(error)reject(error)
        else {
          const type=recorder.mimeType||mimeType
          const blob=new Blob(chunks,{type})
          if(!blob.size)reject(new Error('自动压缩未生成有效视频'))
          else resolve({blob,type})
        }
      }
      try {
        recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:videoCompressionBitrate(duration,targetBytes),audioBitsPerSecond:96000})
        recorder.ondataavailable=event=>{if(event.data?.size)chunks.push(event.data)}
        recorder.onerror=event=>finish(event.error||new Error('视频自动压缩失败'))
        recorder.onstop=()=>finish()
        recorder.start(250)
        ticker=setInterval(()=>{
          const elapsed=Math.max(0,Math.min(duration,Number(video.currentTime)||0))
          onProgress?.(Math.min(1,elapsed/duration))
          if(video.ended||elapsed>=duration-0.03){if(recorder.state!=='inactive')recorder.stop()}
        },100)
        video.onended=()=>{if(recorder.state!=='inactive')recorder.stop()}
        setTimeout(()=>{if(!settled&&recorder.state!=='inactive')recorder.stop()},Math.ceil((duration+2)*1000))
        video.playbackRate=1
        const playing=video.play()
        if(playing?.catch)playing.catch(error=>finish(error))
      }catch(error){finish(error)}
    })
    const base=String(file.name||'video').replace(/\.[^.]+$/,'')
    return new File([result.blob],`${base}-compressed.webm`,{type:result.type,lastModified:Date.now()})
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
