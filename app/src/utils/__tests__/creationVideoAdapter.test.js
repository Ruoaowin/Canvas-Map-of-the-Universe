import { describe, expect, it } from 'vitest'
import { videoFrameFileName, videoFrameTimes, videoInputStrategy } from '../creationVideoAdapter.js'

describe('创作台视频输入自动适配', () => {
  it('优先原生视频参考，否则在有图像参考能力时提取代表帧', () => {
    expect(videoInputStrategy({ desktopFeatures: ['reference-to-video'], videoCapabilities: { maxReferenceVideos: 1 } }).mode).toBe('native')
    const frames = videoInputStrategy({ desktopFeatures: ['image-to-video'], videoCapabilities: { maxReferenceVideos: 0, maxReferenceImages: 2 } })
    expect(frames).toMatchObject({ mode: 'frames', frameLimit: 2, maxVideos: 1 })
    expect(videoInputStrategy({ desktopFeatures: ['image-to-video'] }).mode).toBe('frames')
    expect(videoInputStrategy({ desktopFeatures: ['text-to-video'], videoCapabilities: { maxReferenceVideos: 0, maxReferenceImages: 0 } }).mode).toBe('none')
  })
  it('公开链接限定模型在支持图像参考时自动降级为帧图', () => {
    const strategy = videoInputStrategy({ desktopFeatures: ['image-to-video'], publicVideoReferences: ['video'], videoCapabilities: { maxReferenceVideos: 1, maxReferenceImages: 1 } })
    expect(strategy.mode).toBe('frames')
  })
  it('代表帧时间位于视频时长内且均匀分布', () => {
    expect(videoFrameTimes(32, 1)).toEqual([0.15])
    expect(videoFrameTimes(32, 2)).toEqual([8, 24])
    expect(videoFrameTimes(32, 3)).toEqual([5.333333333333333, 16, 26.666666666666668])
    expect(videoFrameTimes(0, 2)).toEqual([0])
    expect(videoFrameFileName('demo.final.mp4', 1)).toBe('demo.final-frame-02.jpg')
  })
})
