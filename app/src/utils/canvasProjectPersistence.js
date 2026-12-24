import {
  CANVAS_PROJECT_SCHEMA_VERSION,
  normalizeCanvasAgentScope,
  normalizeCanvasNodeMetadata,
  normalizeCanvasProjectMemory,
} from '../../shared/canvas-agent-schema.js'
import { normalizeLink } from './canvasLinks.js'
import { canvasMediaType } from './canvasMedia.js'
import { canvasImportCropUrl } from './canvasImportAdapter.js'

const DB_NAME = 'walangx-canvas'
const DB_VERSION = 2
const STORE_NAME = 'project-drafts'
const PENDING_MEDIA_STORE_NAME = 'pending-media'
const FALLBACK_PREFIX = 'walangx_project_draft:'
const CANVAS_IMAGE_RE = /\/api\/canvas\/images\/([a-zA-Z0-9_-]+)/i

function cleanValue(value) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (/^data:(?:image|video)\//i.test(value) || value.startsWith('blob:')) return ''
    return value
  }
  if (Array.isArray(value)) return value.map(cleanValue).filter(value => value !== undefined)
  if (typeof value !== 'object') return undefined
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (['base64', 'b64_json', '_objectUrl', '_uploadError', '_imageBroken', '_imageProxyRetried', '_mediaBroken'].includes(key)) continue
    if (key === 'loading') {
      out.loading = false
      continue
    }
    const cleaned = cleanValue(child)
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

function stableAssetId(node) {
  return String(
    node?.assetId ||
    node?._imageId ||
    String(node?.url || '').match(CANVAS_IMAGE_RE)?.[1] ||
    '',
  ).trim()
}

function sanitizeNode(node) {
  if (node?.kind === 'plugin' && node.plugin) {
    // The host validates plugin state. Its schema may have keys like `loading`.
    const { id, kind, cx, cy, cw, ch, groupId, frameId, z, plugin } = node
    return JSON.parse(JSON.stringify({ id, kind, cx, cy, cw, ch, groupId, frameId, z, plugin }))
  }
  const cleaned = cleanValue(node)
  if (!cleaned || typeof cleaned !== 'object') return null
  const assetId = stableAssetId(cleaned)
  // A running or failed workflow output is still part of the graph before it has bytes.
  if (cleaned.workflowKind === 'image_output' && !assetId && !cleaned.url) cleaned._blankUpload = true
  const pendingUploadNode = cleaned._blankUpload === true
  const detectedMediaType = canvasMediaType(cleaned)
  const legacyBlankMedia = pendingUploadNode && ['image', 'video'].includes(String(cleaned.kind || cleaned.type || '').toLowerCase())
  if (pendingUploadNode || String(cleaned.kind || cleaned.type || '').toLowerCase() === 'media' || legacyBlankMedia) {
    cleaned.kind = 'media'
    cleaned.mediaType = detectedMediaType
    if (!detectedMediaType) cleaned._mime = ''
  }
  const kind = String(cleaned.kind || cleaned.type || '').toLowerCase()
  const mediaNode = !pendingUploadNode && (['image', 'video', 'media'].includes(kind) || Boolean(node?.url))
  const originalUrl = [cleaned.originalUrl, cleaned._originalUrl, cleaned._publicUrl, cleaned.publicUrl, cleaned.url]
    .find(value => /^https?:\/\//i.test(String(value || '')))
  const previewUrl = [cleaned.previewUrl, cleaned._previewUrl, cleaned.url]
    .find(value => /^https?:\/\//i.test(String(value || '')))
  if (assetId) {
    const originalProxyUrl = `/api/canvas/images/${assetId}`
    const previewProxyUrl = (detectedMediaType || kind) === 'video' ? originalProxyUrl : `${originalProxyUrl}/preview`
    cleaned.assetId = assetId
    cleaned._imageId = assetId
    // source-rect / sprite-sheet slices address a rectangle inside the shared
    // atlas via an on-demand crop URL; keep that URL instead of the plain proxy
    // so refresh and AI-input cropping keep pointing at the exact region.
    const sourceRect = cleaned.sourceRect && typeof cleaned.sourceRect === 'object' ? cleaned.sourceRect : null
    if (sourceRect && (cleaned.importMode === 'source-rect' || String(cleaned._source || '') === 'canvas-import')) {
      const cropUrl = canvasImportCropUrl(assetId, sourceRect)
      cleaned.originalUrl = cropUrl
      cleaned.previewUrl = cropUrl
      cleaned._originalUrl = cropUrl
      cleaned._publicUrl = cropUrl
      cleaned._previewUrl = cropUrl
      cleaned.url = cropUrl
      if (cleaned.error === '图片加载失败，点击重试') cleaned.error = ''
    } else {
      // Stored canvas media is addressed by its asset id. Do not persist a
      // private OSS endpoint here: projects must remain valid after URL policy
      // changes and can be hydrated with a CDN URL by the server when available.
      cleaned.originalUrl = originalProxyUrl
      cleaned.previewUrl = previewProxyUrl
      cleaned._originalUrl = cleaned.originalUrl
      cleaned._publicUrl = cleaned.originalUrl
      cleaned._previewUrl = cleaned.previewUrl
      cleaned.url = cleaned.previewUrl
      if (cleaned.error === '图片加载失败，点击重试') cleaned.error = ''
    }
  } else if (mediaNode && !originalUrl && !previewUrl) {
    // Pending Blob/Base64 media is not a saved project asset.
    return null
  } else if (originalUrl || previewUrl) {
    cleaned.originalUrl = originalUrl || previewUrl
    cleaned.previewUrl = previewUrl || originalUrl
    cleaned.url = cleaned.previewUrl
  }
  return normalizeCanvasNodeMetadata(cleaned)
}

export function sanitizeCanvasProjectDocument(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  const nodes = (Array.isArray(source.nodes) ? source.nodes : Array.isArray(source.cards) ? source.cards : [])
    .map(sanitizeNode)
    .filter(Boolean)
  const camera = source.camera && typeof source.camera === 'object' ? source.camera : {}
  return {
    schemaVersion: CANVAS_PROJECT_SCHEMA_VERSION,
    camera: {
      x: Number.isFinite(Number(camera.x)) ? Number(camera.x) : 0,
      y: Number.isFinite(Number(camera.y)) ? Number(camera.y) : 0,
      scale: Math.min(4, Math.max(0.1, Number.isFinite(Number(camera.scale)) ? Number(camera.scale) : 1)),
    },
    nodes,
    links: (Array.isArray(source.links) ? source.links : []).map(normalizeLink).filter(Boolean),
    groups: cleanValue((Array.isArray(source.groups) ? source.groups : []).map(normalizeCanvasAgentScope)),
    frames: cleanValue((Array.isArray(source.frames) ? source.frames : []).map(normalizeCanvasAgentScope)),
    projectMemory: cleanValue(normalizeCanvasProjectMemory(source.projectMemory)),
    settings: cleanValue(source.settings && typeof source.settings === 'object' ? source.settings : {}),
  }
}

export function canvasProjectDraftKey(userId, projectId) {
  return `${String(userId || '')}:${String(projectId || '')}`
}

function openDraftDb(indexedDb = globalThis.indexedDB) {
  if (!indexedDb) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const request = indexedDb.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME)
      if (!request.result.objectStoreNames.contains(PENDING_MEDIA_STORE_NAME)) request.result.createObjectStore(PENDING_MEDIA_STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore(mode, action, storeName = STORE_NAME, onRead) {
  const db = await openDraftDb().catch(() => null)
  if (!db) return null
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      const store = tx.objectStore(storeName)
      const request = action(store)
      // A successful request can still be followed by a transaction abort.
      // Conditional removal must read and delete in this same transaction.
      request.onsuccess = () => onRead?.(store, request.result)
      tx.oncomplete = () => resolve(request.result ?? null)
      tx.onabort = () => reject(tx.error || request.error || new Error('草稿存储事务已中止'))
    })
  } finally {
    db.close()
  }
}

function pendingMediaKey(userId, projectId, cardId) {
  return `${canvasProjectDraftKey(userId, projectId)}:${String(cardId || '')}`
}

export async function saveCanvasPendingMedia(userId, projectId, cardId, value) {
  if (!userId || !projectId || !cardId || !value?.file) return false
  const payload = {
    ...value,
    userId: String(userId),
    projectId: String(projectId),
    cardId: String(cardId),
    updatedAt: Date.now(),
  }
  const stored = await withStore(
    'readwrite',
    store => store.put(payload, pendingMediaKey(userId, projectId, cardId)),
    PENDING_MEDIA_STORE_NAME,
  ).catch(() => null)
  return stored != null
}

export async function loadCanvasPendingMedia(userId, projectId) {
  const records = await withStore('readonly', store => store.getAll(), PENDING_MEDIA_STORE_NAME).catch(() => [])
  return (Array.isArray(records) ? records : []).filter(record => (
    String(record?.userId || '') === String(userId || '')
    && String(record?.projectId || '') === String(projectId || '')
    && record?.file
  ))
}

export async function deleteCanvasPendingMedia(userId, projectId, cardId) {
  await withStore(
    'readwrite',
    store => store.delete(pendingMediaKey(userId, projectId, cardId)),
    PENDING_MEDIA_STORE_NAME,
  ).catch(() => null)
}

export async function deleteCanvasProjectPendingMedia(userId, projectId) {
  const records = await loadCanvasPendingMedia(userId, projectId)
  await Promise.all(records.map(record => deleteCanvasPendingMedia(userId, projectId, record.cardId)))
}

export async function saveCanvasProjectDraft(userId, projectId, value) {
  const key = canvasProjectDraftKey(userId, projectId)
  const payload = { ...value, document: sanitizeCanvasProjectDocument(value?.document || {}) }
  const stored = await withStore('readwrite', store => store.put(payload, key)).catch(() => null)
  if (stored != null) return true
  try {
    localStorage.setItem(FALLBACK_PREFIX + key, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export async function loadCanvasProjectDraft(userId, projectId) {
  const key = canvasProjectDraftKey(userId, projectId)
  const stored = await withStore('readonly', store => store.get(key)).catch(() => null)
  let fallback = null
  try { fallback = JSON.parse(localStorage.getItem(FALLBACK_PREFIX + key) || 'null') } catch {}
  if (!stored) return fallback
  if (!fallback) return stored
  return Number(fallback.savedAt || 0) > Number(stored.savedAt || 0) ? fallback : stored
}

export function saveCanvasProjectEmergencyDraft(userId, projectId, value) {
  const key = canvasProjectDraftKey(userId, projectId)
  try {
    localStorage.setItem(FALLBACK_PREFIX + key, JSON.stringify({
      ...value,
      document: sanitizeCanvasProjectDocument(value?.document || {}),
    }))
    return true
  } catch {
    return false
  }
}

export async function deleteCanvasProjectDraft(userId, projectId, acknowledged) {
  const key = canvasProjectDraftKey(userId, projectId)
  const removable = entry => !acknowledged || (entry && (
    entry.writeId === acknowledged.writeId && !!entry.writeId ||
    (entry.savedAt < acknowledged.savedAt && entry.revision <= acknowledged.revision)
  ))
  await withStore('readwrite', store => store.get(key), STORE_NAME, (store, entry) => {
    if (removable(entry)) store.delete(key)
  }).catch(() => null)
  try {
    const fallbackKey = FALLBACK_PREFIX + key
    if (!acknowledged || removable(JSON.parse(localStorage.getItem(fallbackKey)))) localStorage.removeItem(fallbackKey)
  } catch {}
}
