import { videoCapabilitiesForModel } from './canvas-video-workflow.js'

/**
 * Decide how a local video can be used by the selected video model.
 * native: send the video itself; frames: extract representative images;
 * none: model has no reference-input path (text-to-video only).
 */
export function videoInputStrategy(model = {}) {
  const caps = videoCapabilitiesForModel(model)
  const features = Array.isArray(model?.desktopFeatures) ? model.desktopFeatures : []
  const publicOnly = Array.isArray(model?.publicVideoReferences) && model.publicVideoReferences.includes('video')
  if (caps.maxReferenceVideos > 0 && !publicOnly) return { mode: 'native', frameLimit: 0, maxVideos: caps.maxReferenceVideos }
  const declared = Number(caps.maxReferenceImages || 0)
  const supportsImageReference = features.includes('image-to-video') || features.includes('reference-to-video')
  const fallback = supportsImageReference ? 1 : 0
  const frameLimit = Math.max(0, Math.min(3, declared || fallback))
  if (supportsImageReference && frameLimit > 0) return { mode: 'frames', frameLimit, maxVideos: 1 }
  return { mode: 'none', frameLimit: 0, maxVideos: 0 }
}

export function videoFrameTimes(duration, count) {
  const total = Number(duration) || 0
  const n = Math.max(1, Math.min(3, Math.floor(Number(count) || 1)))
  if (!(total > 0)) return [0]
  if (n === 1) return [Math.min(0.15, total * 0.1)]
  return Array.from({ length: n }, (_, index) => {
    const ratio = (index + 0.5) / n
    return Math.min(Math.max(0, total - 0.05), Math.max(0, total * ratio))
  })
}

export function videoFrameFileName(originalName, index) {
  const base = String(originalName || 'video').replace(/\.[^.]+$/, '') || 'video'
  return `${base}-frame-${String(index + 1).padStart(2, '0')}.jpg`
}

/** Extract bounded representative JPEG frames entirely in the renderer. */
export async function extractVideoFrames(file, count = 1, durationHint = 0) {
  if (!file) throw new Error('未找到视频文件')
  const total = Number(durationHint) || await new Promise((resolve, reject) => {
    const probe = document.createElement('video')
    const url = URL.createObjectURL(file)
    probe.preload = 'metadata'; probe.muted = true
    const timer = setTimeout(() => { URL.revokeObjectURL(url); reject(new Error('读取视频时长超时')) }, 8000)
    probe.onloadedmetadata = () => { clearTimeout(timer); const value = Number(probe.duration) || 0; URL.revokeObjectURL(url); resolve(value) }
    probe.onerror = () => { clearTimeout(timer); URL.revokeObjectURL(url); reject(new Error('视频无法解码，无法提取参考帧')) }
    probe.src = url
  })
  const times = videoFrameTimes(total, count)
  const video = document.createElement('video')
  const objectUrl = URL.createObjectURL(file)
  video.src = objectUrl; video.preload = 'auto'; video.muted = true; video.playsInline = true
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('视频加载超时，无法提取参考帧')), 10000)
      video.onloadedmetadata = () => { clearTimeout(timer); resolve() }
      video.onerror = () => { clearTimeout(timer); reject(new Error('视频无法解码，无法提取参考帧')) }
    })
    const frames = []
    for (let index = 0; index < times.length; index++) {
      const time = times[index]
      if (time > 0.02) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('定位参考帧超时')), 8000)
          const done = () => { clearTimeout(timer); resolve() }
          video.addEventListener('seeked', done, { once: true })
          video.currentTime = Math.min(time, Math.max(0, (Number(video.duration) || total) - 0.04))
        })
      }
      const width = Math.max(1, video.videoWidth || 1280), height = Math.max(1, video.videoHeight || 720)
      const scale = Math.min(1, 1920 / Math.max(width, height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale))
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
      if (!blob?.size) throw new Error('参考帧导出失败')
      frames.push(new File([blob], videoFrameFileName(file.name, index), { type: 'image/jpeg', lastModified: Date.now() + index }))
    }
    return frames
  } finally {
    video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(objectUrl)
  }
}
