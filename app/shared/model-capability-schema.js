const IMAGE_RATIOS = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const NANO_RATIOS = [...IMAGE_RATIOS, '1:4', '4:1', '1:8', '8:1']
const IMAGE_RESOLUTIONS = ['1K', '2K', '4K']
const VIDEO_RATIOS = ['adaptive', '1:1', '4:3', '3:4', '9:16', '16:9', '21:9']
const VIDEO_RESOLUTIONS = ['480p', '720p', '1080p', '4K']
const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high']

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value))
}

function unique(values = []) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))]
}

function number(value, fallback) {
  if (value === '' || value === null || value === undefined) return fallback
  const result = Number(value)
  return Number.isFinite(result) ? result : fallback
}

function enumField(values, defaultValue = '') {
  return { enabled: true, type: 'enum', values: unique(values), ...(defaultValue ? { default: defaultValue } : {}) }
}

function booleanField(defaultValue = false) {
  return { enabled: true, type: 'boolean', default: Boolean(defaultValue) }
}

function mediaField(max = 0, roles = []) {
  return { enabled: max > 0, type: 'media-list', min: 0, max: Math.max(0, Math.round(Number(max) || 0)), roles: unique(roles) }
}

/** 文档（PDF 等）承载：与媒体同类，但用 mimeTypes 限定可接受的文档类型 */
function documentField(max = 0, roles = ['reference_document']) {
  return { enabled: max > 0, type: 'document-list', min: 0, max: Math.max(0, Math.round(Number(max) || 0)), roles: unique(roles), mimeTypes: ['application/pdf'] }
}

const BASE_IMAGE_INPUTS = {
  prompt: { enabled: true, type: 'text', required: true, maxLength: 32000 },
  referenceImages: mediaField(0, ['reference_image', 'edit-image']),
  mask: { enabled: false, type: 'media', mimeTypes: ['image/png'] },
  firstFrame: mediaField(0, ['first_frame']),
  lastFrame: mediaField(0, ['last_frame']),
  referenceVideos: mediaField(0, ['reference_video']),
  referenceAudios: mediaField(0, ['reference_audio']),
}

const BASE_IMAGE_OUTPUTS = {
  ratio: enumField(IMAGE_RATIOS, '1:1'),
  resolution: enumField(IMAGE_RESOLUTIONS, '1K'),
  count: { enabled: true, type: 'number', min: 1, max: 1, step: 1, default: 1 },
}

const BASE_IMAGE_CONTROLS = {
  quality: enumField(['low', 'medium', 'high'], 'low'),
  background: enumField(['auto', 'opaque'], 'auto'),
  outputFormat: enumField(['png', 'jpeg', 'webp'], 'png'),
  outputCompression: { enabled: false, type: 'number', min: 0, max: 100, step: 1, default: 100 },
  moderation: enumField(['auto'], 'auto'),
  seed: { enabled: false, type: 'number', min: 0, max: 2147483647, step: 1 },
  searchGrounding: booleanField(false),
  thinking: booleanField(false),
}

const BASE_VIDEO_INPUTS = {
  prompt: { enabled: true, type: 'text', required: true, maxLength: 32000 },
  firstFrame: mediaField(1, ['first_frame']),
  lastFrame: mediaField(1, ['last_frame']),
  referenceImages: mediaField(0, ['reference_image']),
  referenceVideos: mediaField(0, ['reference_video']),
  referenceAudios: mediaField(0, ['reference_audio']),
  mask: { enabled: false, type: 'media', mimeTypes: ['image/png'] },
}

const BASE_VIDEO_OUTPUTS = {
  count: { enabled: true, type: 'number', min: 1, max: 1, step: 1, default: 1 },
  ratio: enumField(VIDEO_RATIOS, '16:9'),
  resolution: enumField(VIDEO_RESOLUTIONS, '720p'),
  duration: { enabled: true, type: 'number', min: 1, max: 15, step: 1, options: [], default: 5 },
}

const BASE_VIDEO_CONTROLS = {
  generateAudio: booleanField(false),
  watermark: booleanField(false),
  seed: { enabled: false, type: 'number', min: 0, max: 2147483647, step: 1 },
  cameraFixed: booleanField(false),
  returnLastFrame: booleanField(false),
  outputFormat: enumField(['mp4'], 'mp4'),
}

export const MODEL_CAPABILITY_TEMPLATES = {
  'generic.text': {
    schemaVersion: 1,
    templateId: 'generic.text',
    label: '大语言模型',
    family: 'text',
    // 纯文本模型：对话与补全。图片/视频/PDF 属于「多模态模型」分类，不在语言模型上声明
    operations: ['chat', 'completion'],
    inputs: { prompt: { enabled: true, type: 'text', required: true, maxLength: 128000 } },
    outputs: { count: { enabled: true, type: 'number', min: 1, max: 1, step: 1, default: 1 } },
    controls: { stream: booleanField(true), thinking: booleanField(false) },
  },
  'generic.multimodal': {
    schemaVersion: 1,
    templateId: 'generic.multimodal',
    label: '多模态模型',
    family: 'multimodal',
    operations: ['chat', 'image-understanding', 'video-understanding', 'document-understanding', 'ocr'],
    inputs: { prompt: { enabled: true, type: 'text', required: true, maxLength: 128000 }, referenceImages: mediaField(8, ['reference_image']), referenceVideos: mediaField(1, ['reference_video']), referenceDocuments: documentField(4) },
    outputs: { count: { enabled: true, type: 'number', min: 1, max: 1, step: 1, default: 1 } },
    controls: { stream: booleanField(true), thinking: booleanField(false) },
  },
  'generic.image': {
    schemaVersion: 1,
    templateId: 'generic.image',
    label: '通用图片模型',
    family: 'image',
    operations: ['text-to-image', 'image-to-image'],
    inputs: { ...clone(BASE_IMAGE_INPUTS), referenceImages: mediaField(1, ['reference_image', 'edit-image']) },
    outputs: clone(BASE_IMAGE_OUTPUTS),
    controls: clone(BASE_IMAGE_CONTROLS),
  },
  'openai.gpt-image': {
    schemaVersion: 1,
    templateId: 'openai.gpt-image',
    label: 'OpenAI GPT Image',
    family: 'image',
    operations: ['text-to-image', 'image-to-image', 'masked-edit'],
    inputs: { ...clone(BASE_IMAGE_INPUTS), referenceImages: mediaField(4, ['edit-image']), mask: { enabled: true, type: 'media', mimeTypes: ['image/png'] } },
    outputs: {
      ...clone(BASE_IMAGE_OUTPUTS),
      ratio: enumField(['auto', '1:1', '16:9', '9:16', '3:2', '2:3'], 'auto'),
      resolution: enumField(['1K', '2K'], '1K'),
      count: { enabled: true, type: 'number', min: 1, max: 10, step: 1, default: 1 },
    },
    controls: {
      ...clone(BASE_IMAGE_CONTROLS),
      quality: enumField(IMAGE_QUALITIES, 'auto'),
      background: enumField(['auto', 'transparent', 'opaque'], 'auto'),
      outputCompression: {
        enabled: true,
        type: 'number',
        min: 0,
        max: 100,
        step: 1,
        default: 100,
        visibleWhen: { field: 'outputFormat', op: 'in', value: ['jpeg', 'webp'] },
      },
      moderation: enumField(['auto', 'low'], 'auto'),
      seed: { enabled: false, type: 'number', min: 0, max: 2147483647, step: 1 },
      searchGrounding: booleanField(false),
      thinking: booleanField(false),
    },
  },
  'google.nano-banana': {
    schemaVersion: 1,
    templateId: 'google.nano-banana',
    label: 'Google Nano Banana',
    family: 'image',
    operations: ['text-to-image', 'image-to-image'],
    inputs: { ...clone(BASE_IMAGE_INPUTS), referenceImages: mediaField(14, ['reference_image', 'edit-image']) },
    outputs: {
      ...clone(BASE_IMAGE_OUTPUTS),
      ratio: enumField(NANO_RATIOS, '1:1'),
      resolution: enumField(['1K', '2K', '4K'], '1K'),
      count: { enabled: true, type: 'number', min: 1, max: 1, step: 1, default: 1 },
    },
    controls: {
      quality: { enabled: false, type: 'enum', values: [] },
      background: { enabled: false, type: 'enum', values: [] },
      outputFormat: { enabled: false, type: 'enum', values: [] },
      outputCompression: { enabled: false, type: 'number', min: 0, max: 100, step: 1 },
      moderation: { enabled: false, type: 'enum', values: [] },
      seed: { enabled: false, type: 'number', min: 0, max: 2147483647, step: 1 },
      searchGrounding: booleanField(false),
      thinking: booleanField(false),
    },
  },
  'volcengine.seedream': {
    schemaVersion: 1,
    templateId: 'volcengine.seedream',
    label: '火山引擎 Seedream',
    family: 'image',
    operations: ['text-to-image', 'image-to-image'],
    inputs: { ...clone(BASE_IMAGE_INPUTS), referenceImages: mediaField(10, ['reference_image', 'edit-image']) },
    outputs: {
      ...clone(BASE_IMAGE_OUTPUTS),
      ratio: enumField(IMAGE_RATIOS.filter(value => value !== 'auto'), '1:1'),
      resolution: enumField(['2K', '3K', '4K'], '2K'),
      count: { enabled: true, type: 'number', min: 1, max: 4, step: 1, default: 1 },
    },
    controls: {
      quality: { enabled: false, type: 'enum', values: [] },
      background: { enabled: false, type: 'enum', values: [] },
      outputFormat: enumField(['png', 'jpeg', 'webp'], 'png'),
      outputCompression: { enabled: false, type: 'number', min: 0, max: 100, step: 1 },
      moderation: { enabled: false, type: 'enum', values: [] },
      seed: { enabled: false, type: 'number', min: 0, max: 2147483647, step: 1 },
      searchGrounding: booleanField(false),
      thinking: booleanField(false),
    },
  },
  'generic.video': {
    schemaVersion: 1,
    templateId: 'generic.video',
    label: '通用视频模型',
    family: 'video',
    operations: ['text-to-video', 'image-to-video', 'reference-to-video'],
    inputs: clone(BASE_VIDEO_INPUTS),
    outputs: clone(BASE_VIDEO_OUTPUTS),
    controls: clone(BASE_VIDEO_CONTROLS),
  },
  'volcengine.seedance': {
    schemaVersion: 1,
    templateId: 'volcengine.seedance',
    label: '火山引擎 Seedance',
    family: 'video',
    operations: ['text-to-video', 'image-to-video', 'reference-to-video', 'first-last-frame'],
    inputs: {
      ...clone(BASE_VIDEO_INPUTS),
      firstFrame: mediaField(1, ['first_frame']),
      lastFrame: mediaField(1, ['last_frame']),
      referenceImages: mediaField(9, ['reference_image']),
      referenceVideos: mediaField(3, ['reference_video']),
      referenceAudios: mediaField(3, ['reference_audio']),
    },
    outputs: {
      ...clone(BASE_VIDEO_OUTPUTS),
      ratio: enumField(VIDEO_RATIOS, '16:9'),
      resolution: enumField(VIDEO_RESOLUTIONS, '720p'),
      duration: { enabled: true, type: 'number', min: 4, max: 15, step: 1, options: [4, 5, 6, 8, 10, 12, 15], default: 5 },
    },
    controls: {
      ...clone(BASE_VIDEO_CONTROLS),
      generateAudio: booleanField(true),
      watermark: booleanField(false),
      seed: { enabled: true, type: 'number', min: 0, max: 2147483647, step: 1 },
      cameraFixed: booleanField(false),
      returnLastFrame: booleanField(false),
      outputFormat: enumField(['mp4'], 'mp4'),
    },
  },
  'velapi.image': {
    schemaVersion: 1,
    templateId: 'velapi.image',
    label: 'VelAPI 图片占位',
    family: 'image',
    operations: ['text-to-image', 'image-to-image'],
    inputs: { ...clone(BASE_IMAGE_INPUTS), referenceImages: mediaField(4, ['reference_image', 'edit-image']) },
    outputs: clone(BASE_IMAGE_OUTPUTS),
    controls: clone(BASE_IMAGE_CONTROLS),
  },
  'velapi.video': {
    schemaVersion: 1,
    templateId: 'velapi.video',
    label: 'VelAPI 视频占位',
    family: 'video',
    operations: ['text-to-video', 'image-to-video', 'reference-to-video'],
    inputs: clone(BASE_VIDEO_INPUTS),
    outputs: clone(BASE_VIDEO_OUTPUTS),
    controls: clone(BASE_VIDEO_CONTROLS),
  },
}

function merge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return clone(base)
  const output = { ...(base && typeof base === 'object' ? clone(base) : {}) }
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && output[key] && typeof output[key] === 'object' && !Array.isArray(output[key])) output[key] = merge(output[key], value)
    else output[key] = clone(value)
  }
  return output
}

function normalizeField(field = {}) {
  const output = { ...field, enabled: field.enabled !== false }
  if (Array.isArray(output.values)) output.values = unique(output.values)
  if (Array.isArray(output.options)) output.options = [...new Set(output.options.map(Number).filter(Number.isFinite))].sort((a, b) => a - b)
  for (const key of ['min', 'max', 'step', 'default', 'maxLength']) {
    if (output[key] !== undefined && typeof output[key] !== 'boolean' && key !== 'maxLength') output[key] = number(output[key], output[key])
  }
  if (output.min !== undefined && output.max !== undefined && output.max < output.min) output.max = output.min
  if (output.default !== undefined && Array.isArray(output.values) && !output.values.includes(String(output.default))) output.default = output.values[0] || ''
  if (output.default !== undefined && Array.isArray(output.options) && output.options.length && !output.options.includes(Number(output.default))) output.default = output.options[0]
  if (output.type === 'media-list' || output.type === 'document-list') {
    output.min = Math.max(0, Math.round(number(output.min, 0)))
    output.max = Math.max(output.min, Math.round(number(output.max, 0)))
    output.roles = unique(output.roles)
    if (Array.isArray(output.mimeTypes)) output.mimeTypes = unique(output.mimeTypes)
  }
  return output
}

function genericTemplateIdForFamily(family = '') {
  return ({
    image: 'generic.image',
    video: 'generic.video',
    text: 'generic.text',
    multimodal: 'generic.multimodal',
  })[family] || 'generic.image'
}

export function templateForCapability(templateId = '', family = '') {
  const requested = String(templateId || '').trim()
  const candidate = MODEL_CAPABILITY_TEMPLATES[requested]
  if (candidate && (!family || candidate.family === family)) return clone(candidate)
  return clone(MODEL_CAPABILITY_TEMPLATES[genericTemplateIdForFamily(family)])
}

export function inferCapabilityTemplateId({ modelId = '', upstreamModel = '', adapterId = '', protocol = '', role = '', family = '' } = {}) {
  const value = `${modelId} ${upstreamModel} ${adapterId} ${protocol}`.toLowerCase()
  if (/seedance/.test(value)) return 'volcengine.seedance'
  if (/seedream/.test(value)) return 'volcengine.seedream'
  if (/nano[-_ ]?banana|gemini[^ ]*image/.test(value)) return 'google.nano-banana'
  if (/gpt[-_ ]?image|image2/.test(value)) return 'openai.gpt-image'
  if (/velapi/.test(value) && String(role).includes('video')) return 'velapi.video'
  if (/velapi/.test(value)) return 'velapi.image'
  if (family === 'video' || role === 'video-generate') return 'generic.video'
  if (role === 'text' || role === 'completion' || role === 'selling-points') return 'generic.text'
  if (['multimodal', 'vision', 'ocr', 'video-understanding'].includes(role)) return 'generic.multimodal'
  return 'generic.image'
}

export function normalizeCapabilitySpec(input = {}, options = {}) {
  const source = input && typeof input === 'object' ? input : {}
  const profileFamily = options.profileId ? capabilityFamilyForProfile(options.profileId) : ''
  const family = profileFamily || options.family || source.family || ''
  const requestedTemplateId = options.templateId || source.templateId || inferCapabilityTemplateId({ ...options, family })
  const requestedTemplate = MODEL_CAPABILITY_TEMPLATES[requestedTemplateId]
  const hasFamilyMismatch = Boolean(family && (
    (source.family && source.family !== family)
    || (requestedTemplate && requestedTemplate.family !== family)
  ))
  const template = templateForCapability(requestedTemplateId, family)
  const preservedMetadata = hasFamilyMismatch
    ? Object.fromEntries(['capabilityStatus', 'capabilitySource', 'requiresReview'].filter(key => source[key] !== undefined).map(key => [key, source[key]]))
    : source
  const merged = merge(template, preservedMetadata)
  merged.schemaVersion = 1
  merged.templateId = template.templateId
  const families = new Set(['image', 'video', 'text', 'multimodal'])
  merged.family = families.has(family) ? family : (families.has(merged.family) ? merged.family : 'image')
  merged.operations = unique(merged.operations)
  merged.inputs = Object.fromEntries(Object.entries(merged.inputs || {}).map(([key, field]) => [key, normalizeField(field)]))
  merged.outputs = Object.fromEntries(Object.entries(merged.outputs || {}).map(([key, field]) => [key, normalizeField(field)]))
  merged.controls = Object.fromEntries(Object.entries(merged.controls || {}).map(([key, field]) => [key, normalizeField(field)]))
  if (merged.family === 'video' && !merged.operations.some(operation => operation.includes('video'))) merged.operations = clone(template.operations)
  if (merged.family === 'image') merged.operations = merged.operations.filter(operation => !operation.includes('video'))
  return merged
}

export function capabilityValidationErrors(specInput = {}) {
  const spec = normalizeCapabilitySpec(specInput)
  const errors = []
  const operationSet = new Set(spec.operations)
  if (!spec.operations.length) errors.push({ field: 'operations', code: 'EMPTY_OPERATIONS', message: '至少需要声明一个模型操作' })
  if (spec.family === 'image' && [...operationSet].some(operation => operation.includes('video'))) errors.push({ field: 'operations', code: 'IMAGE_VIDEO_MIXED', message: '图片模型不能声明视频操作' })
  if (spec.family === 'video' && ![...operationSet].some(operation => operation.includes('video'))) errors.push({ field: 'operations', code: 'VIDEO_OPERATION_MISSING', message: '视频模型必须声明视频操作' })
  for (const group of ['inputs', 'outputs', 'controls']) {
    for (const [key, field] of Object.entries(spec[group] || {})) {
      if (field.enabled === false) continue
      if (field.type === 'enum' && (!Array.isArray(field.values) || !field.values.length)) errors.push({ field: `${group}.${key}`, code: 'EMPTY_OPTIONS', message: `${key} 没有可用选项` })
      if (field.min !== undefined && field.max !== undefined && Number(field.min) > Number(field.max)) errors.push({ field: `${group}.${key}`, code: 'INVALID_RANGE', message: `${key} 的最小值不能大于最大值` })
      if (field.default !== undefined && Array.isArray(field.values) && !field.values.includes(String(field.default))) errors.push({ field: `${group}.${key}.default`, code: 'INVALID_DEFAULT', message: `${key} 默认值不在支持列表中` })
    }
  }
  return errors
}

export function capabilitySupportsOperation(specInput, operation) {
  const spec = normalizeCapabilitySpec(specInput)
  return spec.operations.includes(String(operation || '').trim())
}

export function capabilityField(specInput, group, key) {
  const spec = normalizeCapabilitySpec(specInput)
  return spec?.[group]?.[key] || { enabled: false, type: 'unknown', values: [] }
}

function requestValue(request, key) {
  const aliases = {
    ratio: ['ratio', 'aspectRatio', 'aspect_ratio'],
    resolution: ['resolution', 'size', 'imageSize', 'image_size'],
    count: ['count', 'n'],
    outputFormat: ['outputFormat', 'output_format'],
    outputCompression: ['outputCompression', 'output_compression'],
    generateAudio: ['generateAudio', 'generate_audio'],
    cameraFixed: ['cameraFixed', 'camera_fixed'],
    returnLastFrame: ['returnLastFrame', 'return_last_frame'],
    referenceImages: ['referenceImages', 'referenceImageUrls', 'reference_image_urls', 'imageUrls', 'image_urls'],
    referenceVideos: ['referenceVideos', 'referenceVideoUrls', 'reference_video_urls'],
    referenceDocuments: ['referenceDocuments', 'referenceDocumentUrls', 'reference_document_urls', 'documents', 'files', 'pdfUrls', 'pdf_urls'],
    referenceAudios: ['referenceAudios', 'referenceAudioUrls', 'reference_audio_urls'],
    firstFrame: ['firstFrame', 'imageUrls', 'image_urls'],
    lastFrame: ['lastFrame', 'lastFrameUrls', 'last_frame_urls'],
  }
  const keys = aliases[key] || [key]
  for (const candidate of keys) if (request[candidate] !== undefined) return request[candidate]
  return undefined
}

function requestArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean)
  return value ? [value] : []
}

function checkValue(errors, spec, group, key, value) {
  if (value === undefined || value === null || value === '') return
  const field = spec[group]?.[key]
  if (!field || field.enabled === false) {
    errors.push({ field: key, code: 'UNSUPPORTED_FIELD', message: `当前模型不支持 ${key}` })
    return
  }
  if (field.type === 'enum' && Array.isArray(field.values) && field.values.length && !field.values.includes(String(value))) errors.push({ field: key, code: 'UNSUPPORTED_VALUE', message: `${key} 不支持值 ${value}` })
  if (field.type === 'number') {
    const numeric = Number(value)
    if (!Number.isFinite(numeric)) errors.push({ field: key, code: 'INVALID_NUMBER', message: `${key} 必须是数字` })
    else if (field.min !== undefined && numeric < field.min || field.max !== undefined && numeric > field.max) errors.push({ field: key, code: 'OUT_OF_RANGE', message: `${key} 超出模型范围` })
  }
}

export function validateModelRequest(specInput, request = {}) {
  const spec = normalizeCapabilitySpec(specInput)
  const errors = []
  const operation = String(request.operation || (spec.family === 'video'
    ? (request.referenceVideoUrls?.length ? 'reference-to-video' : request.imageUrls?.length ? 'image-to-video' : 'text-to-video')
    : (spec.family === 'text' || spec.family === 'multimodal')
      ? (requestArray(requestValue(request, 'referenceDocuments')).length ? 'document-understanding'
        : requestArray(requestValue(request, 'referenceVideos')).length ? 'video-understanding'
          : requestArray(requestValue(request, 'referenceImages')).length ? 'image-understanding' : 'chat')
      : (request.referenceImages?.length ? 'image-to-image' : 'text-to-image')))
  if (!capabilitySupportsOperation(spec, operation)) errors.push({ field: 'operation', code: 'UNSUPPORTED_OPERATION', message: `当前模型不支持 ${operation}` })
  checkValue(errors, spec, 'outputs', 'ratio', requestValue(request, 'ratio'))
  checkValue(errors, spec, 'outputs', 'resolution', requestValue(request, 'resolution'))
  checkValue(errors, spec, 'controls', 'quality', request.quality)
  checkValue(errors, spec, 'controls', 'background', request.background)
  checkValue(errors, spec, 'controls', 'outputFormat', requestValue(request, 'outputFormat'))
  checkValue(errors, spec, 'controls', 'outputCompression', requestValue(request, 'outputCompression'))
  checkValue(errors, spec, 'outputs', 'count', requestValue(request, 'count'))
  checkValue(errors, spec, 'outputs', 'duration', request.duration)
  checkValue(errors, spec, 'controls', 'generateAudio', requestValue(request, 'generateAudio'))
  checkValue(errors, spec, 'controls', 'watermark', request.watermark)
  checkValue(errors, spec, 'controls', 'seed', request.seed)
  checkValue(errors, spec, 'controls', 'cameraFixed', requestValue(request, 'cameraFixed'))
  checkValue(errors, spec, 'controls', 'returnLastFrame', requestValue(request, 'returnLastFrame'))
  const media = [
    ['referenceImages', requestArray(requestValue(request, 'referenceImages'))],
    ['referenceVideos', requestArray(requestValue(request, 'referenceVideos'))],
    ['referenceDocuments', requestArray(requestValue(request, 'referenceDocuments'))],
    ['referenceAudios', requestArray(requestValue(request, 'referenceAudios'))],
    ['firstFrame', requestArray(requestValue(request, 'firstFrame'))],
    ['lastFrame', requestArray(requestValue(request, 'lastFrame'))],
  ]
  for (const [key, values] of media) {
    const field = spec.inputs?.[key]
    if (values.length && (!field || field.enabled === false)) errors.push({ field: key, code: 'UNSUPPORTED_MEDIA', message: `当前模型不支持 ${key}` })
    if (field?.max !== undefined && values.length > field.max) errors.push({ field: key, code: 'MEDIA_LIMIT', message: `${key} 最多支持 ${field.max} 个` })
    if (field?.min !== undefined && values.length < field.min) errors.push({ field: key, code: 'MEDIA_REQUIRED', message: `${key} 至少需要 ${field.min} 个` })
  }
  if (request.mask && (!spec.inputs?.mask || spec.inputs.mask.enabled === false)) errors.push({ field: 'mask', code: 'UNSUPPORTED_MEDIA', message: '当前模型不支持蒙版' })
  const prompt = String(request.prompt || '').trim()
  if (spec.inputs?.prompt?.required && !prompt) errors.push({ field: 'prompt', code: 'REQUIRED', message: '缺少提示词' })
  if (spec.inputs?.prompt?.maxLength && prompt.length > spec.inputs.prompt.maxLength) errors.push({ field: 'prompt', code: 'TOO_LONG', message: '提示词超过模型长度限制' })
  return { ok: errors.length === 0, errors, spec }
}

export function capabilitySummary(specInput) {
  const spec = normalizeCapabilitySpec(specInput)
  const result = []
  if (spec.family === 'image') result.push('图片生成')
  if (spec.family === 'video') result.push('视频生成')
  const operationLabels = {
    'image-understanding': '图片',
    'video-understanding': '视频',
    'document-understanding': 'PDF',
    'image-to-image': '图像编辑',
    'masked-edit': '蒙版编辑',
    'image-to-video': '首帧图生视频',
    'reference-to-video': '参考生视频',
    'first-last-frame': '首尾帧',
    'text-to-video': '文生视频',
  }
  for (const operation of spec.operations) if (operationLabels[operation]) result.push(operationLabels[operation])
  const refs = spec.inputs?.referenceImages
  if (refs?.enabled && refs.max > 0) result.push(`参考图 ${refs.max} 张`)
  const resolutions = spec.outputs?.resolution?.values || []
  if (resolutions.length) result.push(resolutions.at(-1))
  if (spec.family === 'video' && spec.outputs?.duration?.min !== undefined) result.push(`${spec.outputs.duration.min}-${spec.outputs.duration.max}s`)
  if (spec.controls?.generateAudio?.enabled) result.push('音频')
  if (spec.controls?.background?.values?.includes('transparent')) result.push('透明背景')
  return [...new Set(result)]
}

export function legacyParameterCapabilities(specInput) {
  const spec = normalizeCapabilitySpec(specInput)
  const output = {}
  for (const [key, field] of Object.entries(spec.outputs || {})) {
    if (field.enabled === false) continue
    if (field.type === 'enum' && field.values?.length) output[key] = { type: 'enum', values: [...field.values] }
    if (field.type === 'number') output[key] = { type: 'number', ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}), ...(field.step !== undefined ? { step: field.step } : {}), ...(field.options?.length ? { options: [...field.options] } : {}) }
  }
  for (const [key, field] of Object.entries(spec.inputs || {})) {
    if (!['media-list', 'document-list'].includes(field.type) || !field.enabled) continue
    const legacyKey = key === 'referenceImages' ? 'referenceImageCount' : key === 'referenceVideos' ? 'referenceVideoCount' : key === 'referenceAudios' ? 'referenceAudioCount' : key === 'referenceDocuments' ? 'referenceDocumentCount' : `${key}Count`
    output[legacyKey] = { type: 'number', min: field.min || 0, max: field.max || 0, ...(field.mimeTypes?.length ? { mimeTypes: [...field.mimeTypes] } : {}) }
  }
  if (spec.controls?.quality?.enabled && spec.controls.quality.values?.length) {
    output.quality = { type: 'enum', values: [...spec.controls.quality.values] }
  }
  if (spec.controls?.generateAudio?.enabled) output.supportsAudio = spec.controls.generateAudio.default !== false
  return output
}

export function fromLegacyCapabilities(model = {}) {
  const family = model.role === 'video-generate'
    ? 'video'
    : ['text', 'completion', 'selling-points'].includes(model.role) ? 'text' : ['multimodal', 'vision', 'ocr', 'video-understanding'].includes(model.role) ? 'multimodal' : 'image'
  const templateId = inferCapabilityTemplateId({ modelId: model.id, upstreamModel: model.upstreamModel || model.api?.model, adapterId: model.adapterId, protocol: model.protocol || model.api?.protocol, role: model.role, family })
  const spec = templateForCapability(templateId, family)
  const params = model.parameterCapabilities && typeof model.parameterCapabilities === 'object' ? model.parameterCapabilities : {}
  const supportedResolutions = model.supportedResolutions || params.resolution?.values
  const supportedQualities = model.supportedQualities || params.quality?.values
  if (Array.isArray(supportedResolutions) && supportedResolutions.length) spec.outputs.resolution = { ...spec.outputs.resolution, values: unique(supportedResolutions), default: model.defaultResolution || unique(supportedResolutions)[0] }
  if (Array.isArray(supportedQualities) && supportedQualities.length) spec.controls.quality = { ...spec.controls.quality, enabled: true, values: unique(supportedQualities), default: model.defaultQuality || unique(supportedQualities)[0] }
  if (params.ratio) spec.outputs.ratio = { ...spec.outputs.ratio, ...normalizeField(params.ratio) }
  if (params.duration) spec.outputs.duration = { ...spec.outputs.duration, ...normalizeField(params.duration) }
  if (params.referenceImageCount) spec.inputs.referenceImages = { ...spec.inputs.referenceImages, enabled: true, max: Number(params.referenceImageCount.max ?? params.referenceImageCount) || 0 }
  if (params.referenceVideoCount) spec.inputs.referenceVideos = { ...spec.inputs.referenceVideos, enabled: true, max: Number(params.referenceVideoCount.max ?? params.referenceVideoCount) || 0 }
  return normalizeCapabilitySpec(spec, { templateId, family })
}

export function effectiveCapabilities(model = {}) {
  const role = model.role || ''
  const family = role === 'video-generate'
    ? 'video'
    : ['text', 'completion', 'selling-points'].includes(role) ? 'text'
      : ['multimodal', 'vision', 'ocr', 'video-understanding'].includes(role) ? 'multimodal' : undefined
  return normalizeCapabilitySpec(model.capabilitySpec || model.capabilities || fromLegacyCapabilities(model), {
    modelId: model.id,
    upstreamModel: model.upstreamModel || model.api?.model || model.name,
    adapterId: model.adapterId,
    protocol: model.protocol || model.api?.protocol,
    role,
    family,
    profileId: model.capabilityProfileId,
  })
}

export { IMAGE_RATIOS, NANO_RATIOS, IMAGE_RESOLUTIONS, VIDEO_RATIOS, VIDEO_RESOLUTIONS, IMAGE_QUALITIES }

// 模型类型 → 能力 family 映射（前后端一致：语言大模型→text、生视频→video、媒体理解类→multimodal、其余→image）
export function capabilityFamilyForProfile(profileId = "") {
  if (profileId === "video-generation") return "video"
  if (profileId === "text-generation") return "text"
  // 多模态模型是现行分类；vision / video-understanding / ocr / media-understanding 为历史别名
  if (["multimodal", "vision", "video-understanding", "ocr", "media-understanding"].includes(profileId)) return "multimodal"
  return "image"
}

export function capabilityTemplatesForFamily(family = "") {
  return Object.values(MODEL_CAPABILITY_TEMPLATES).filter(template => template.family === family)
}
