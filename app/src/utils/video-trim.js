export const VIDEO_UPLOAD_MAX_SECONDS = 180
export const VIDEO_UPLOAD_DURATION_TOLERANCE_SECONDS = 0.5

/** Pick a MediaRecorder video bitrate that keeps the trimmed clip near the upload budget. */
export function videoCompressionBitrate(duration, targetBytes) {
  const seconds = Math.max(0.25, Number(duration) || 0)
  const budget = Math.max(256 * 1024, Number(targetBytes) || 0)
  const audio = 96_000
  const total = Math.floor(budget * 8 / seconds * 0.86)
  return Math.max(320_000, Math.min(8_000_000, total - audio))
}

export function finiteVideoDuration(value, fallback = 0) {
  const duration = Number(value)
  if (Number.isFinite(duration) && duration > 0) return duration
  const fallbackDuration = Number(fallback)
  return Number.isFinite(fallbackDuration) && fallbackDuration > 0 ? fallbackDuration : 0
}

export function clampNumber(value, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return min
  return Math.min(max, Math.max(min, numeric))
}

export function shouldTrimVideoDuration(
  duration,
  maxSeconds = VIDEO_UPLOAD_MAX_SECONDS,
  toleranceSeconds = VIDEO_UPLOAD_DURATION_TOLERANCE_SECONDS,
) {
  return Number.isFinite(Number(duration)) && Number(duration) > Number(maxSeconds) + Number(toleranceSeconds)
}

export function normalizeVideoTrimSelection({ duration, start = 0, length = VIDEO_UPLOAD_MAX_SECONDS } = {}) {
  const total = finiteVideoDuration(duration)
  const maxLength = Math.min(VIDEO_UPLOAD_MAX_SECONDS, total || VIDEO_UPLOAD_MAX_SECONDS)
  const safeStart = clampNumber(start, 0, Math.max(0, total - Math.min(1, maxLength)))
  const remaining = Math.max(0, total - safeStart)
  const minimum = Math.min(1, remaining)
  const safeLength = clampNumber(length, minimum, Math.min(maxLength, remaining))
  return {
    start: Number(safeStart.toFixed(3)),
    length: Number(safeLength.toFixed(3)),
    end: Number((safeStart + safeLength).toFixed(3)),
  }
}

export function preferredVideoRecorderMime(MediaRecorderClass = globalThis.MediaRecorder) {
  if (!MediaRecorderClass) return ''
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]
  return candidates.find((mime) => MediaRecorderClass.isTypeSupported?.(mime)) || ''
}

export const VIDEO_DURATION_UNAVAILABLE = 'VIDEO_DURATION_UNAVAILABLE'

function durationUnavailableError() {
  const error = new Error('无法读取视频时长，请换一个视频')
  error.code = VIDEO_DURATION_UNAVAILABLE
  return error
}

export function recoverVideoElementDuration(video, { timeoutMs = 5000 } = {}) {
  const knownDuration = finiteVideoDuration(video?.duration)
  if (knownDuration) return Promise.resolve(knownDuration)

  return new Promise((resolve, reject) => {
    if (!video) {
      reject(durationUnavailableError())
      return
    }

    let settled = false
    const seekTarget = Number.MAX_SAFE_INTEGER
    const events = ['durationchange', 'timeupdate', 'seeked', 'progress']
    let timer = 0
    const cleanup = () => {
      globalThis.clearTimeout(timer)
      events.forEach((event) => video.removeEventListener?.(event, inspect))
    }
    const finish = (duration) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(duration)
    }
    const fail = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(durationUnavailableError())
    }
    const inspect = () => {
      const duration = finiteVideoDuration(video.duration)
      if (duration) {
        finish(duration)
        return
      }
      const seekedTo = finiteVideoDuration(video.currentTime)
      if (seekedTo && seekedTo < seekTarget) finish(seekedTo)
    }
    timer = globalThis.setTimeout(fail, timeoutMs)
    events.forEach((event) => video.addEventListener?.(event, inspect))

    try {
      video.currentTime = seekTarget
    } catch {
      fail()
    }
  })
}

export function readVideoFileMetadata(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('未选择视频'))
      return
    }
    const video = document.createElement('video')
    const objectUrl = URL.createObjectURL(file)
    let settled = false
    const cleanup = () => {
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(objectUrl)
    }
    const finish = (handler, value) => {
      if (settled) return
      settled = true
      cleanup()
      handler(value)
    }
    video.preload = 'metadata'
    video.muted = true
    video.onloadedmetadata = async () => {
      const dimensions = {
        width: Number(video.videoWidth) || 0,
        height: Number(video.videoHeight) || 0,
      }
      try {
        const duration = await recoverVideoElementDuration(video)
        finish(resolve, { duration, ...dimensions })
      } catch (error) {
        finish(reject, error)
      }
    }
    video.onerror = () => {
      finish(reject, new Error('视频无法读取，请使用 MP4、WebM 或 OGG 格式'))
    }
    video.src = objectUrl
  })
}

function waitForVideoSeek(video, target) {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('视频定位超时，请重试')), 10000)
    const done = () => {
      window.clearTimeout(timeout)
      video.removeEventListener('seeked', done)
      resolve()
    }
    video.addEventListener('seeked', done, { once: true })
    video.currentTime = target
    if (Math.abs(Number(video.currentTime) - target) < 0.02) done()
  })
}

export async function recordVideoElementSegment(video, selection, { onProgress } = {}) {
  const captureStream = video?.captureStream || video?.mozCaptureStream
  if (!video || typeof captureStream !== 'function' || !globalThis.MediaRecorder) {
    throw new Error('当前浏览器不支持视频选段，请使用最新版 Chrome')
  }
  const normalized = normalizeVideoTrimSelection({ duration: finiteVideoDuration(video.duration, selection?.duration), ...selection })
  await waitForVideoSeek(video, normalized.start)
  const stream = captureStream.call(video)
  const mimeType = preferredVideoRecorderMime()
  const chunks = []
  const recorder = new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: videoCompressionBitrate(normalized.length, 24 * 1024 * 1024),
    audioBitsPerSecond: 96_000,
  })

  return new Promise((resolve, reject) => {
    let timer = 0
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      window.clearInterval(timer)
      video.pause()
      stream.getTracks().forEach((track) => track.stop())
      if (error) reject(error)
    }
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data)
    }
    recorder.onerror = (event) => finish(event.error || new Error('视频剪辑失败'))
    recorder.onstop = () => {
      if (settled) return
      settled = true
      window.clearInterval(timer)
      video.pause()
      stream.getTracks().forEach((track) => track.stop())
      const type = recorder.mimeType || mimeType || 'video/webm'
      const blob = new Blob(chunks, { type })
      if (!blob.size) reject(new Error('未生成视频片段，请重试'))
      else resolve({ blob, mime: type, duration: normalized.length })
    }
    try {
      recorder.start(250)
      video.playbackRate = 1
      const playResult = video.play()
      if (playResult?.catch) playResult.catch((error) => finish(error))
      timer = window.setInterval(() => {
        const elapsed = Math.max(0, Math.min(normalized.length, Number(video.currentTime) - normalized.start))
        onProgress?.({ elapsed, total: normalized.length })
        if (video.currentTime >= normalized.end - 0.03 || video.ended) {
          if (recorder.state !== 'inactive') recorder.stop()
        }
      }, 80)
      window.setTimeout(() => {
        if (!settled && recorder.state !== 'inactive') recorder.stop()
      }, Math.ceil((normalized.length + 1.5) * 1000))
    } catch (error) {
      finish(error)
    }
  })
}

export function trimmedVideoFileName(name = 'video', mime = 'video/webm') {
  const base = String(name).replace(/\.[^.]+$/, '') || 'video'
  return `${base}-clip.${String(mime).includes('mp4') ? 'mp4' : 'webm'}`
}
