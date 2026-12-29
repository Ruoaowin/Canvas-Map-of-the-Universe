export const VIDEO_GENERATE_ROLE = 'video-generate'
export const VIDEO_UNDERSTANDING_ROLE = 'video-understanding'

export const VIDEO_RATIO_OPTIONS = ['16:9', '9:16', '1:1', '4:3', '3:4']
export const VIDEO_RESOLUTION_OPTIONS = ['480p', '720p', '768p', '1080p', '2k', '4k']
export const VIDEO_DURATION_MIN = 1
export const VIDEO_DURATION_MAX = 15
export const VIDEO_DURATION_LIMIT = 60
const VIDEO_RESOLUTION_ALIASES = Object.freeze({
  '480': '480p',
  '720': '720p',
  '768': '768p',
  '1080': '1080p',
  '1440': '2k',
  '1440p': '2k',
  '2160': '4k',
  '2160p': '4k',
  '2K': '2k',
  '4K': '4k',
})

const VIDEO_TERMINAL_EXECUTION_STATUSES = new Set(['completed', 'failed', 'cancelled'])
const VIDEO_REFERENCE_DOWNLOAD_PATTERN = /image_download_(?:error|interrupted)|failed\s+to\s+download\s+(?:the\s+)?provided\s+image|connection\s+dropped\s+while\s+downloading/i
const VIDEO_UPSTREAM_CONNECTION_PATTERN = /unexpected\s+eof|econnreset|socket\s+hang\s+up|connection\s+(?:reset|closed|aborted)|network\s+error|fetch\s+failed|timeout|timed\s+out/i

const UNCONFIGURED_VIDEO_CAPABILITIES = Object.freeze({
  configured: false,
  mode: '',
  minReferenceImages: 0,
  maxReferenceImages: 0,
  maxReferenceVideos: 0,
  maxReferenceAudios: 0,
  supportsLastFrame: false,
  ratioMode: '',
  ratios: [],
  resolutions: [],
  durationMin: VIDEO_DURATION_MIN,
  durationMax: VIDEO_DURATION_MIN,
  durationStep: 1,
  supportsAudio: false,
})

export function isVideoPromptCard(card) {
  return !!(card && (card.kind === 'prompt' || card.type === 'prompt') && card.outputKind === 'video')
}

export function isRecoverableVideoGenerationCard(card) {
  if (!card || String(card._source || '') !== 'video-generate') return false
  const taskId = String(card._taskId || card.provenance?.taskId || '').trim()
  const executionStatus = String(card.execution?.status || '').toLowerCase()
  const resultUrl = String(card.url || '').trim()
  const hasDurableAsset = Boolean(
    card.assetId || card._imageId || card._userBound === true || /\/api\/canvas\/images\//.test(resultUrl),
  )
  const needsResultPersistence = Boolean(taskId && /^https?:\/\//i.test(resultUrl) && !hasDurableAsset)
  if (needsResultPersistence) return true
  return Boolean(taskId && !card.url && !card.error && !VIDEO_TERMINAL_EXECUTION_STATUSES.has(executionStatus))
}

export function videoGenerationFailureMessage(error, { refunded = false } = {}) {
  const text = String(error?.message || error || '').trim()
  const refundText = refunded ? '积分已退回，' : ''
  if (VIDEO_REFERENCE_DOWNLOAD_PATTERN.test(text)) return `供应商下载参考图时连接中断，${refundText}可重新生成。`
  if (VIDEO_UPSTREAM_CONNECTION_PATTERN.test(text)) return `供应商上游连接中断，${refundText}可重新生成。`
  if (/内容.*(?:安全|审核)|content.{0,20}(?:policy|moderation|safety)/i.test(text)) {
    return `内容被供应商安全审核拦截，${refundText}如确认内容无异常可重新生成。`
  }
  if (!text || /^[\u0000-\u007f\s\p{P}]+$/u.test(text)) return `视频生成失败，${refundText}可重新生成。`
  if (refunded && !/积分已退回/.test(text)) return `${text}（积分已退回）`
  return text
}

export function videoGenerationBusyLabel(card) {
  if (String(card?._source || '') !== 'video-generate') return '上传中'
  const progress = Math.max(0, Math.min(99, Math.round(Number(card?._progress) || 0)))
  return progress > 0 ? `生成中 ${progress}%` : '生成中'
}

export function videoPromptFollowsSourceRatio(card, model = {}) {
  return isVideoPromptCard(card) && videoCapabilitiesForModel(model).ratioMode === 'source'
}

export function modelsForPromptCard(card, models = []) {
  const wantedRole = isVideoPromptCard(card) ? VIDEO_GENERATE_ROLE : null
  return (models || []).filter((model) => {
    if (wantedRole) return model?.role === wantedRole
    return ['generate', 'cross-border', 'domestic'].includes(model?.role)
  })
}

export function availableVideoGenerateModels(models = [], route = {}) {
  const allowed = new Set((Array.isArray(route?.options) ? route.options : []).map(option => String(option?.id || '')).filter(Boolean))
  return (models || []).filter(model => model?.role === VIDEO_GENERATE_ROLE
    && model.active !== false
    && model.available !== false
    && allowed.has(String(model.id || '')))
}

export function videoCapabilitiesForModel(model = {}) {
  // 旧格式把 capabilities 写成 ["text-to-video", …] 这类字符串数组，
  // 数组不能当能力声明对象用，否则比例/时长会被读成空。
  const declaredSpec = model?.capabilities && typeof model.capabilities === 'object' && !Array.isArray(model.capabilities)
    ? model.capabilities
    : model?.capabilitySpec && typeof model.capabilitySpec === 'object' && !Array.isArray(model.capabilitySpec)
      ? model.capabilitySpec
      : null
  if (declaredSpec) {
    const outputs = declaredSpec.outputs || {}
    const inputs = declaredSpec.inputs || {}
    const controls = declaredSpec.controls || {}
    const ratio = outputs.ratio || {}
    const resolution = outputs.resolution || {}
    const duration = outputs.duration || {}
    const references = inputs.referenceImages || {}
    const videos = inputs.referenceVideos || {}
    const audios = inputs.referenceAudios || {}
    const configured = declaredSpec.configured !== false
      && model?.capabilityStatus !== 'unconfigured'
      && model?.requiresReview !== true
    return {
      ...UNCONFIGURED_VIDEO_CAPABILITIES,
      configured,
      mode: model.videoMode || model.api?.videoMode || '',
      minReferenceImages: Number(inputs.firstFrame?.min || 0),
      maxReferenceImages: references.enabled === false ? 0 : Math.max(0, Number(references.max || 0)),
      maxReferenceVideos: videos.enabled === false ? 0 : Math.max(0, Number(videos.max || 0)),
      maxReferenceAudios: audios.enabled === false ? 0 : Math.max(0, Number(audios.max || 0)),
      supportsLastFrame: inputs.lastFrame?.enabled === true && Number(inputs.lastFrame.max) > 0,
      ratioMode: ratio.ratioMode || '',
      ratios: Array.isArray(ratio.values) ? ratio.values : [],
      resolutions: Array.isArray(resolution.values)
        ? resolution.values.map((value) => VIDEO_RESOLUTION_ALIASES[value] || String(value).toLowerCase()).filter((value, index, values) => values.indexOf(value) === index)
        : [],
      durationMin: Number(duration.min || VIDEO_DURATION_MIN),
      durationDefault: Number(duration.default)||5,
      durationMax: Number(duration.max || VIDEO_DURATION_MAX),
      durationStep: Number(duration.step || 1),
      durationOptions: Array.isArray(duration.options) ? duration.options : [],
      supportsAudio: controls.generateAudio?.enabled === true && controls.generateAudio.default !== false,
      supportsSeed: controls.seed?.enabled === true,
      supportsWatermark: controls.watermark?.enabled === true,
      supportsCameraFixed: controls.cameraFixed?.enabled === true,
      supportsReturnLastFrame: controls.returnLastFrame?.enabled === true,
    }
  }
  const configured = model?.videoCapabilities
  if (!configured || typeof configured !== 'object') return UNCONFIGURED_VIDEO_CAPABILITIES
  return {
    ...UNCONFIGURED_VIDEO_CAPABILITIES,
    configured: true,
    ...configured,
    ratios: Array.isArray(configured.ratios) ? configured.ratios : [],
    resolutions: Array.isArray(configured.resolutions)
      ? configured.resolutions.map((value) => VIDEO_RESOLUTION_ALIASES[value] || String(value).toLowerCase()).filter((value, index, values) => values.indexOf(value) === index)
      : [],
  }
}

export function videoRatioOptionsForModel(model = {}) {
  return videoCapabilitiesForModel(model).ratios
}

export function videoResolutionOptionsForModel(model = {}) {
  return videoCapabilitiesForModel(model).resolutions
}

function integerDuration(value, fallback) {
  if (value === '' || value === null || value === undefined) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback
}

export function videoDurationRangeForModel(model = {}) {
  const capabilities = videoCapabilitiesForModel(model)
  const min = Math.min(VIDEO_DURATION_LIMIT, Math.max(1, integerDuration(capabilities.durationMin, VIDEO_DURATION_MIN)))
  const max = Math.max(min, Math.min(VIDEO_DURATION_LIMIT, integerDuration(capabilities.durationMax, VIDEO_DURATION_MAX)))
  const step = Math.max(1, integerDuration(capabilities.durationStep, 1))
  return { min, max, step }
}

export function videoDurationOptionsForModel(model = {}) {
  const capabilities = videoCapabilitiesForModel(model)
  const range = videoDurationRangeForModel(model)
  if (Array.isArray(capabilities.durationOptions) && capabilities.durationOptions.length) {
    return capabilities.durationOptions
      .map((value) => integerDuration(value, NaN))
      .filter((value) => Number.isFinite(value) && value >= range.min && value <= range.max)
      .filter((value, index, values) => values.indexOf(value) === index)
      .sort((a, b) => a - b)
  }
  const values = []
  for (let value = range.min; value <= range.max; value += range.step) values.push(value)
  return values
}

export function normalizeVideoDuration(value, model = {}) {
  const capabilities = videoCapabilitiesForModel(model)
  const range = videoDurationRangeForModel(model)
  const fallback = Math.min(range.max, Math.max(range.min, capabilities.durationDefault || 5))
  const n = integerDuration(value, fallback)
  const options = videoDurationOptionsForModel(model)
  if (Array.isArray(capabilities.durationOptions) && capabilities.durationOptions.length && options.length) {
    return options.reduce((closest, option) => Math.abs(option - n) < Math.abs(closest - n) ? option : closest, options[0])
  }
  const stepped = range.min + Math.round((n - range.min) / range.step) * range.step
  return Math.min(range.max, Math.max(range.min, stepped))
}

export function normalizeVideoResolution(value, model = {}) {
  const options = videoResolutionOptionsForModel(model)
  if (!options.length) return ''
  const rawValue = String(value || '720p').trim()
  const raw = VIDEO_RESOLUTION_ALIASES[rawValue] || rawValue.toLowerCase()
  return options.includes(raw) ? raw : (options.includes('720p') ? '720p' : options[0] || '720p')
}

export function normalizeVideoRatio(value, model = {}) {
  const options = videoRatioOptionsForModel(model)
  if (!options.length) return ''
  const raw = String(value || '16:9')
  return options.includes(raw) ? raw : (options[0] || '16:9')
}

function uniqueValues(values = []) {
  return [...new Set((values || []).filter(Boolean))]
}

export function validateVideoGenerationSources(model = {}, sources = {}) {
  const capabilities = videoCapabilitiesForModel(model)
  if (!capabilities.configured) return '当前模型未配置供应商视频能力'
  const images = uniqueValues([...(sources.imageUrls || []), ...(sources.referenceImageUrls || [])])
  const videos = uniqueValues(sources.referenceVideoUrls || [])
  const audios = uniqueValues(sources.referenceAudioUrls || [])
  if (sources.lastFrame && !capabilities.supportsLastFrame) return '当前模型不支持尾帧'
  if (audios.length > capabilities.maxReferenceAudios) {
    return !capabilities.maxReferenceAudios ? '当前模型不接受参考音频' : `当前模型最多使用 ${capabilities.maxReferenceAudios} 段参考音频`
  }
  if (videos.length > capabilities.maxReferenceVideos) {
    return capabilities.maxReferenceVideos === 0 ? '当前模型不接受参考视频' : `当前模型最多连接 ${capabilities.maxReferenceVideos} 个参考视频`
  }
  if (images.length < capabilities.minReferenceImages) {
    if (capabilities.mode === 'i2v') return '首帧图生视频必须连接 1 张图片'
    if (capabilities.mode === 'r2v') return '参考生视频至少需要连接 1 张图片'
    return `当前模型至少需要连接 ${capabilities.minReferenceImages} 张图片`
  }
  if (images.length > capabilities.maxReferenceImages) {
    if (capabilities.mode === 't2v') return '文生视频不接受参考图'
    if (capabilities.mode === 'i2v') return '首帧图生视频只能连接 1 张图片'
    return `当前模型最多连接 ${capabilities.maxReferenceImages} 张图片`
  }
  return ''
}

export function buildVideoGenerationPayload(card, sources = {}, requestId = '', model = {}) {
  return {
    modelId: String(card?.modelId || ''),
    prompt: String(card?.promptText || '').trim(),
    aspectRatio: normalizeVideoRatio(card?.ratio, model),
    resolution: normalizeVideoResolution(card?.resolution, model),
    duration: normalizeVideoDuration(card?.duration, model),
    generateAudio: videoCapabilitiesForModel(model).supportsAudio && card?.generateAudio !== false,
    imageUrls: (sources.imageUrls || []).filter(Boolean),
    referenceImageUrls: (sources.referenceImageUrls || []).filter(Boolean),
    referenceVideoUrls: (sources.referenceVideoUrls || []).filter(Boolean),
    referenceVideoAssetIds: (sources.referenceVideoAssetIds || []).map(value => String(value || '')),
    referenceVideoDurations: (sources.referenceVideoDurations || []).map((value) => Math.max(0, Number(value) || 0)),
    ...(sources.firstFrame ? { firstFrame: sources.firstFrame } : {}),
    ...(sources.lastFrame ? { lastFrame: sources.lastFrame } : {}),
    ...(sources.referenceAudioUrls?.length ? { referenceAudioUrls: sources.referenceAudioUrls } : {}),
    idempotencyKey: requestId || undefined,
  }
}
