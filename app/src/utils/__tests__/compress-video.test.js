import { describe, expect, it } from 'vitest'
import { videoCompressionBitrate } from '../compress-video.js'
describe('视频自动压缩码率', () => {
  it('随目标字节数与时长变化并限制在合理范围', () => {
    const short = videoCompressionBitrate(5, 8 * 1024 * 1024)
    const long = videoCompressionBitrate(15, 8 * 1024 * 1024)
    const tight = videoCompressionBitrate(15, 4 * 1024 * 1024)
    expect(short).toBeGreaterThan(long)
    expect(long).toBeGreaterThan(tight)
    expect(tight).toBeGreaterThanOrEqual(320000)
    expect(short).toBeLessThanOrEqual(8000000)
  })
})
