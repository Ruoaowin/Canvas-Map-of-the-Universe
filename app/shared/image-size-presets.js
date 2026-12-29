// 主流图片比例：14 种（不含「自动」）。顺序按常用程度排，宽高都保留 16 的整数倍。
export const IMAGE_RATIO_CHOICES = Object.freeze([
  '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16',
  '5:4', '4:5', '21:9', '9:21', '2:1', '1:2', '3:1',
])

/**
 * 比例对应的线上尺寸。前三个是 OpenAI Images 的原生尺寸，保持原样；
 * 其余按约 150 万像素、长边 1536 计算，四舍五入到 16 的倍数。
 */
export const OPENAI_FIXED_IMAGE_SIZES = Object.freeze({
  '1:1': '1024x1024',
  '3:2': '1536x1024',
  '2:3': '1024x1536',
  '4:3': '1408x1056',
  '3:4': '1056x1408',
  '16:9': '1536x864',
  '9:16': '864x1536',
  '5:4': '1280x1024',
  '4:5': '1024x1280',
  '21:9': '1536x656',
  '9:21': '656x1536',
  '2:1': '1536x768',
  '1:2': '768x1536',
  '3:1': '1536x512',
})

export const STANDARD_IMAGE_QUALITIES = Object.freeze(['auto', 'low', 'medium', 'high'])
const extendedQualities = Object.freeze([...STANDARD_IMAGE_QUALITIES, 'xhigh', 'max'])
const nativeSizes = Object.freeze(['1K'])
const flexibleSizes = Object.freeze(['1K', '2K', '4K'])

// Official Images model families and their shared generation/edit parameters:
// https://github.com/openai/openai-node/blob/main/src/resources/images.ts
// This lookup is for capabilities only. Never replace the channel's model string.
const profiles = [
  ['gpt-image-2.6', STANDARD_IMAGE_QUALITIES, nativeSizes],
  ['gpt-image-2.5', extendedQualities, flexibleSizes],
  ['gpt-image-2', STANDARD_IMAGE_QUALITIES, flexibleSizes],
  ['gpt-image-1.5', STANDARD_IMAGE_QUALITIES, nativeSizes],
  ['gpt-image-1-mini', STANDARD_IMAGE_QUALITIES, nativeSizes],
  ['gpt-image-1', STANDARD_IMAGE_QUALITIES, nativeSizes],
  ['chatgpt-image-latest', STANDARD_IMAGE_QUALITIES, nativeSizes],
].map(([prefix, qualities, resolutions]) => Object.freeze({ prefix, qualities, resolutions }))

export function gptImageProfileForName(value) {
  // Channel aliases only affect lookup. The original name goes on the wire.
  const name = String(value || '').trim().toLowerCase()
    .replace(/^openai\//, '')
    .replace(/^gpt(?:[-_ ]?image)?[-_ ]?(?=2\.5(?:$|[-_:@/#\s]|\.(?!\d)))/, 'gpt-image-')
  // A delimiter starts a channel suffix, but .<digit> continues a version.
  return profiles.find(({ prefix }) => name.startsWith(prefix) && /^(?:$|[-_:@/#\s]|\.(?!\d))/.test(name.slice(prefix.length))) || null
}

export function desktopGptImageProfile(model) {
  return model?.adapter === 'openai-images' ? gptImageProfileForName(model.model) : null
}

export function supportsDesktopGptImageControls(model) {
  return Boolean(desktopGptImageProfile(model))
}

/** The Images API has a single size field, not independent ratio/resolution fields. */
export function imageSizeForRatio(ratio, resolution = '1K', reference = null) {
  const value = String(ratio || 'auto').trim()
  if (resolution === '1K') return Object.hasOwn(OPENAI_FIXED_IMAGE_SIZES, value) ? OPENAI_FIXED_IMAGE_SIZES[value] : 'auto'
  if (!flexibleSizes.includes(resolution)) return null
  if (value === 'auto' && reference && [reference.width, reference.height].every(n => Number.isFinite(n) && n > 0)) {
    const {width, height} = reference
    const aspect = Math.min(3, Math.max(width, height) / Math.min(width, height))
    const pixels = 3840 * 2160
    const long = Math.floor(Math.min(resolution === '2K' ? 2048 : 3840, Math.sqrt(pixels * aspect)) / 16) * 16
    const short = Math.min(Math.floor(pixels / long / 16), Math.round(long / aspect / 16)) * 16
    return width >= height ? `${long}x${short}` : `${short}x${long}`
  }
  const preset = value === 'auto' ? '1:1' : value
  if (!IMAGE_RATIO_CHOICES.includes(preset)) return null
  const [w, h] = preset.split(':').map(Number)
  // Keep the exact ratio on a 16 px grid, within both the long-edge and area caps.
  const gcd = (a, b) => b ? gcd(b, a % b) : a
  const unit = 16 / gcd(w, h)
  const edge = resolution === '2K' ? 2048 : 3840
  const scale = Math.floor(Math.min(edge / Math.max(w, h), Math.sqrt(3840 * 2160 / (w * h))) / unit)
  return `${Math.round(w * unit * scale)}x${Math.round(h * unit * scale)}`
}
