import { describe, expect, it } from 'vitest'
import {
  VIDEO_UPLOAD_MAX_SECONDS,
  normalizeVideoTrimSelection,
  shouldTrimVideoDuration,
  trimmedVideoFileName,
  videoCompressionBitrate,
} from '../video-trim.js'

describe('三分钟视频裁剪', () => {
  it('允许180秒并自动限制选段在剩余时长内', () => {
    expect(VIDEO_UPLOAD_MAX_SECONDS).toBe(180)
    expect(shouldTrimVideoDuration(180)).toBe(false)
    expect(shouldTrimVideoDuration(181)).toBe(true)
    expect(normalizeVideoTrimSelection({ duration: 300, start: 60, length: 999 })).toEqual({ start: 60, length: 180, end: 240 })
    expect(normalizeVideoTrimSelection({ duration: 32, start: 0, length: 180 })).toEqual({ start: 0, length: 32, end: 32 })
  })
  it('长片段录制码率降低而短片段保持清晰', () => {
    expect(videoCompressionBitrate(180, 24 * 1024 * 1024)).toBeLessThan(videoCompressionBitrate(15, 24 * 1024 * 1024))
    expect(videoCompressionBitrate(180, 24 * 1024 * 1024)).toBeGreaterThanOrEqual(320_000)
  })
  it('输出名不再误标15秒', () => {
    expect(trimmedVideoFileName('demo.mp4')).toBe('demo-clip.webm')
    expect(trimmedVideoFileName('demo.mp4', 'video/mp4;codecs=avc1')).toBe('demo-clip.mp4')
  })
})
