/* Local asset library helpers shared by the desktop service and workbench UI. */

const MAX_ASSET_NAME = 255
const MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.heic', '.heif', '.svg',
  '.mp4', '.webm', '.mov', '.m4v', '.mpeg', '.mpg', '.avi', '.mkv', '.ogv', '.ogg',
])

export function assetNumber(number) {
  const value = Number(number)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export function hasAssetNumber(number) {
  return assetNumber(number) !== null
}

export function assetNumberLabel(number) {
  const value = assetNumber(number)
  return value === null ? '#—' : '#' + String(value).padStart(4, '0')
}

/** Split the final file extension (for example "海报.v2.png" -> base "海报.v2", extension ".png"). */
export function splitAssetName(value) {
  const name = String(value ?? '').trim()
  const match = /^(.*?)(\.[A-Za-z0-9]{1,10})$/.exec(name)
  if (!match || !match[1]) return { base: name, extension: '' }
  return { base: match[1], extension: match[2] }
}

/**
 * Normalize a display name while keeping the original extension and never touching
 * the asset id or URL. Same names are allowed; numbering distinguishes duplicates.
 */
export function assetRenameName(input, originalName) {
  const { extension } = splitAssetName(originalName)
  let base = String(input ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .trim()
  if (!base) return { ok: false, error: '请输入有效的素材名称。' }
  if (extension) {
    let typed = base
    const typedExtension = splitAssetName(typed).extension
    if (typed.toLowerCase() === extension.toLowerCase()) {
      typed = ''
    } else if (typedExtension) {
      const lower = typedExtension.toLowerCase()
      const original = extension.toLowerCase()
      if (lower === original || MEDIA_EXTENSIONS.has(lower)) {
        typed = typed.slice(0, -typedExtension.length)
      }
    }
    base = typed
  }
  base = base.replace(/^[. ]+|[. ]+$/g, '').trim()
  if (!base) return { ok: false, error: '请输入有效的素材名称。' }
  const room = Math.max(1, MAX_ASSET_NAME - extension.length)
  base = Array.from(base).slice(0, room).join('')
  return { ok: true, base, extension, name: base + extension }
}
