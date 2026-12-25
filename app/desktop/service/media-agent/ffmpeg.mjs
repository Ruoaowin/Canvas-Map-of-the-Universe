import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

export class MediaAgentError extends Error {
  constructor(message, code = 'DESKTOP_MEDIA_ANALYSIS_FAILED', status = 422, detail = '') {
    super(message)
    this.name = 'MediaAgentError'
    this.code = code
    this.status = status
    this.detail = String(detail || '')
  }
}

/** Resolve the decoder that already ships with the workbench; never depend on the development machine's PATH. */
export function ffmpegBinary({ required = true } = {}) {
  const file = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  // Source modules live at desktop/service/media-agent; the esbuild bundle lives at desktop/runtime/service.mjs.
  const packageRoots = [...new Set([resolve(here, '../..'), resolve(here, '..')])]
  const dirs = [
    process.env.WALANGX_MEDIA_AGENT_FFMPEG_DIR,
    process.env.WALANGX_MEDIA_AGENT_FFMPEG_BINARY ? dirname(process.env.WALANGX_MEDIA_AGENT_FFMPEG_BINARY) : null,
    process.resourcesPath ? join(process.resourcesPath, 'video-tools') : null,
    ...packageRoots.flatMap(root => [
      join(root, 'node_modules', '@seydx', 'node-av-ffmpeg-lgpl-win32-x64'),
      join(root, 'node_modules', '@seydx', 'node-av-ffmpeg-darwin-arm64'),
      join(root, 'node_modules', '@seydx', 'node-av-ffmpeg-linux-x64'),
    ]),
  ].filter(Boolean)
  for (const dir of dirs) {
    const candidate = process.env.WALANGX_MEDIA_AGENT_FFMPEG_BINARY && dir === dirname(process.env.WALANGX_MEDIA_AGENT_FFMPEG_BINARY)
      ? process.env.WALANGX_MEDIA_AGENT_FFMPEG_BINARY : join(dir, file)
    if (existsSync(candidate)) return candidate
  }
  if (required) throw new MediaAgentError('工作台内置解码器不可用，无法读取该媒体。', 'DESKTOP_MEDIA_DECODER_MISSING', 503)
  return null
}

export function runFfmpeg(args, { signal, timeout = 120_000, maxBuffer = 128 * 1024 * 1024 } = {}) {
  const binary = ffmpegBinary()
  return new Promise((resolvePromise, reject) => {
    try {
      const options = { encoding: 'buffer', timeout, windowsHide: true, maxBuffer }
      if (signal) options.signal = signal
      execFile(binary, args, options, (error, stdout, stderr) => {
        if (error) {
          const detail = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '')
          const aborted = signal?.aborted || error.name === 'AbortError'
          const timedOut = error.killed || error.code === 'ETIMEDOUT'
          reject(new MediaAgentError(
            aborted ? '媒体分析已取消。' : timedOut ? '媒体解码超时。' : '媒体解码失败，文件可能损坏、截断或格式不受支持。',
            aborted ? 'DESKTOP_MEDIA_ABORTED' : timedOut ? 'DESKTOP_MEDIA_TIMEOUT' : 'DESKTOP_MEDIA_DECODE_FAILED',
            422,
            detail.slice(-1600),
          ))
          return
        }
        resolvePromise({ stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || ''), stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '') })
      })
    } catch (error) {
      reject(error)
    }
  })
}

const protocolArgs = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,ogg,avi,flv,mp3,wav,aac,flac,aiff']

export async function ffmpegMetadata(file, signal) {
  const { stderr } = await runFfmpeg([
    '-hide_banner', '-nostats', '-nostdin', ...protocolArgs, '-v', 'info', '-i', file,
    '-map', '0:v:0?', '-map', '0:a:0?', '-t', '0', '-f', 'null', '-',
  ], { signal, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 })
  return stderr
}
