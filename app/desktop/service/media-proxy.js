import { customApiRequest } from '../../server/services/custom-api-http.js';
import { LOOPBACK } from './models.js';
import { assetMime, desktopError, MAX_ASSET_BYTES, MAX_IMAGE_BYTES } from './store.js';

const redirects = new Set([301, 302, 303, 307, 308]);
const genericTypes = new Set(['', 'application/octet-stream', 'binary/octet-stream']);
export const MAX_AUDIO_PREVIEW_BYTES = 12 * 1024 * 1024;
const audioTypes = new Map([
  ['audio/mpeg', 'audio/mpeg'], ['audio/mp3', 'audio/mpeg'],
  ['audio/wav', 'audio/wav'], ['audio/wave', 'audio/wav'], ['audio/x-wav', 'audio/wav'],
  ['audio/ogg', 'audio/ogg'], ['application/ogg', 'audio/ogg'], ['audio/opus', 'audio/ogg'],
  ['audio/flac', 'audio/flac'], ['audio/x-flac', 'audio/flac'],
  ['audio/mp4', 'audio/mp4'], ['audio/x-m4a', 'audio/mp4'],
]);
const unavailable = () => desktopError('媒体下载失败，请检查链接或上游服务', 'DESKTOP_MEDIA_DOWNLOAD', 502);
const unsupported = kind => desktopError(kind === 'audio' ? '上游返回的文件不是受支持的音频' : '远程文件不是受支持的图片或视频', 'DESKTOP_MEDIA_TYPE', 415);
const tooLarge = () => desktopError('远程媒体文件超过大小限制', 'DESKTOP_ASSET_SIZE', 413);

export function resolveRemoteMediaUrl(value, baseUrl) {
  try {
    if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw new Error();
    return new URL(value, baseUrl ? `${baseUrl}/` : undefined);
  } catch {
    throw desktopError('媒体链接无效', 'DESKTOP_MEDIA_URL', 400);
  }
}

export function formatFromBytes(bytes) {
  const prefix = bytes.toString('hex', 0, 12);
  if (prefix.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (prefix.startsWith('ffd8ff')) return 'image/jpeg';
  if (prefix.startsWith('474946383761') || prefix.startsWith('474946383961')) return 'image/gif';
  if (prefix.startsWith('424d') && bytes.length >= 14) return 'image/bmp';
  if (prefix.startsWith('52494646')) {
    const format = bytes.toString('ascii', 8, 12);
    if (format === 'WEBP') return 'image/webp';
    if (format === 'AVI ') return 'video/x-msvideo';
  }
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && bytes.length >= 16) {
    const brand = bytes.toString('ascii', 8, 12);
    if (['avif', 'avis'].includes(brand)) return 'image/avif';
    if (['heic', 'heix', 'hevc', 'hevx'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  if (prefix.startsWith('1a45dfa3')) {
    const header = bytes.toString('ascii', 0, 1024);
    if (header.includes('webm')) return 'video/webm';
    if (header.includes('matroska')) return 'video/x-matroska';
  }
  if (prefix.startsWith('000001ba') || prefix.startsWith('000001b3')) return 'video/mpeg';
  if (/^\s*(?:<\?xml\s[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/.test(bytes.toString('utf8', 0, 4096))) return 'image/svg+xml';
  return '';
}

function audioFormatFromBytes(bytes) {
  if (bytes.length < 12) return '';
  const prefix = bytes.toString('ascii', 0, 4);
  if (prefix === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE' && bytes.length >= 44) return 'audio/wav';
  if (prefix === 'fLaC') return 'audio/flac';
  if (prefix === 'OggS') {
    const header = bytes.toString('latin1', 0, 1024);
    if (header.includes('OpusHead') || header.includes('\x01vorbis')) return 'audio/ogg';
  }
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && ['M4A ', 'M4B '].includes(bytes.toString('ascii', 8, 12))) return 'audio/mp4';
  if (prefix.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return 'audio/mpeg';
  return '';
}

export async function readRemoteMediaResponse(response, { kind, maxBytes, allowedMimes, imageResult = false } = {}) {
  try {
    if (response.status !== 200 || !response.body) throw unavailable();
    const declared = String(response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    function checkMime(value) {
      let mime;
      try { mime = kind === 'audio' ? audioTypes.get(value) : assetMime(value, imageResult); } catch { throw unsupported(kind); }
      if (!mime || (kind && !mime.startsWith(`${kind}/`))) throw unsupported(kind);
      if (allowedMimes && !allowedMimes.has(mime)) throw unsupported(kind);
      return mime;
    }
    const mime = genericTypes.has(declared) ? '' : checkMime(declared);
    const limit = maxBytes ?? (kind === 'audio' ? MAX_AUDIO_PREVIEW_BYTES : kind === 'image' || mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_ASSET_BYTES);
    if (Number(response.headers.get('content-length')) > limit) throw tooLarge();
    const chunks = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw tooLarge();
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!size) throw unavailable();
    const bytes = Buffer.concat(chunks, size);
    const detected = checkMime(kind === 'audio' ? audioFormatFromBytes(bytes) : formatFromBytes(bytes));
    const sameHeif = ['image/heic', 'image/heif'].includes(mime) && ['image/heic', 'image/heif'].includes(detected);
    if (mime && mime !== detected && !sameHeif && !(mime === 'video/x-m4v' && detected === 'video/mp4')) throw unsupported(kind);
    if (detected.startsWith('image/') && size > MAX_IMAGE_BYTES) throw tooLarge();
    return { bytes, mime: mime || detected };
  } finally {
    if (!response.body?.locked) await response.body?.cancel().catch(() => {});
  }
}

/** Download bytes for a service-owned action. The renderer receives only a local asset URL. */
export async function downloadRemoteMedia(value, {
  imageResult = false,
  baseUrl, headers, allowedHosts, signal, timeout = 90_000, kind, maxBytes, allowedMimes, assertCurrent,
  request = customApiRequest, requestLocal = fetch,
} = {}) {
  let url = resolveRemoteMediaUrl(value, baseUrl);
  const providerOrigin = baseUrl ? new URL(baseUrl).origin : '';
  // Once a download leaves its configured service, it cannot regain credentials or local access.
  let withinProvider = url.origin === providerOrigin;
  const deadline = AbortSignal.timeout(timeout);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  for (let hop = 0; hop <= 3; hop++) {
    const loopback = LOOPBACK.has(url.hostname);
    if (url.username || url.password || (loopback && !withinProvider)
        || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
      throw desktopError('远程素材仅支持公开 HTTPS 地址', 'DESKTOP_MEDIA_HOST', 400);
    }
    if (allowedHosts && (url.port || !allowedHosts.has(url.hostname))) {
      throw desktopError('封面域名不在允许列表', 'COVER_HOST_BLOCKED', 415);
    }
    requestSignal.throwIfAborted();
    const options = {
      redirect: 'manual', signal: requestSignal,
      headers: { Accept: kind ? `${kind}/*` : 'image/*, video/*', 'Accept-Encoding': 'identity', ...(withinProvider ? headers : {}) },
    };
    let response;
    try {
      assertCurrent?.();
      response = await (loopback ? requestLocal(url, options) : request(url, { ...options, assertCurrent }));
    }
    catch (error) { throw error?.status ? error : unavailable(); }
    if (!redirects.has(response.status)) return readRemoteMediaResponse(response, { kind, maxBytes, allowedMimes, imageResult });
    const target = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!target || hop === 3) throw unavailable();
    let next;
    try { next = new URL(target, url); } catch { throw unavailable(); }
    if (next.href.length > 8192) throw unavailable();
    withinProvider &&= next.origin === providerOrigin;
    url = next;
  }
}
