import { AGENT_IMAGE_LIMIT, supportedAgentImage } from '../../shared/agent-image-context.js'
import { desktopError } from './store.js'

const unavailable = () => desktopError('该引用已移除、已失效或不在本轮范围内。', 'ASSET_REF_UNAVAILABLE', 409)
const changed = () => desktopError('参考原件已变化，请重新选择素材。', 'ASSET_CHANGED', 409)

// Only the scoped chat service creates this resolver. No bytes go to the model
// here: resolve() validates inputs; read_images controls the visual transport.
export function createTurnAssetResolver({ catalog, collectionId, scope, assets, book, verifyOriginal, assertCurrent, signal }) {
  const allowed = id => book.canAccess(id)
  function snapshot() {
    signal?.throwIfAborted()
    assertCurrent?.()
    const collection = catalog.get(collectionId,scope)
    book.syncCollection(collection)
    const entries = collection.entries.filter(e=>allowed(e.assetId))
    const active = new Map(entries.filter(e=>e.active).map(e=>[e.refId,e]))
    const members = new Map([...active.values()].map(e=>[e.assetId,e]))
    const removed = new Set(entries.filter(e=>!e.active && !members.has(e.assetId)).map(e=>e.assetId))
    return {active,members,removed,revision:collection.revision}
  }
  function validImage(assetId) {
    const asset = assets.get(assetId)
    return Boolean(asset?.sha256 && supportedAgentImage(asset.mime))
  }
  function candidates({active,removed}) {
    for (const row of active.values()) if (validImage(row.assetId)) return true
    for (const {assetId} of book.inputRefs.values()) {
      if (allowed(assetId) && !removed.has(assetId) && validImage(assetId)) return true
    }
    return false
  }
  function query(args) {
    const state = snapshot()
    const page = catalog.query(collectionId,scope,args,allowed)
    return {...page,canResolve:candidates(state),items:page.items.map(({refId,displayNumber,active,state:status,assetId,asset})=>{
      const sourceNumber = active ? book.numberFor(assetId) ?? null : null
      const info = asset && {name:asset.name,mime:asset.mime,size:asset.size,kind:asset.kind}
      return {refId,displayNumber,state:status,active,asset:info,sourceNumber,canResolve:active && !sourceNumber && validImage(assetId)}
    })}
  }
  function assertVisible(refs, state=snapshot()) {
    if (refs.some(ref=>!state.active.has(ref))) throw unavailable()
  }
  // An old task's digest is evidence, not a value to refresh from today's file.
  async function verify(rows,state) {
    const unique = new Map()
    for (const row of rows) {
      const {assetId} = row
      if (!allowed(assetId) || state.removed.has(assetId) || !validImage(assetId)) throw unavailable()
      const asset = assets.get(assetId)
      const expected = row.expectedOriginalSha256 || book.expectedFor(assetId) || asset.sha256
      if (expected !== asset.sha256 || (unique.has(assetId) && unique.get(assetId).expectedOriginalSha256 !== expected)) throw changed()
      unique.set(assetId,{assetId,expectedOriginalSha256:expected,label:row.label || asset.name || '历史素材'})
    }
    for (const row of unique.values()) {
      signal?.throwIfAborted()
      assertCurrent?.()
      await verifyOriginal(row)
    }
    if (snapshot().revision !== state.revision) throw desktopError('素材集合已变化，请刷新当前目录','ASSET_SCOPE_STALE',409)
    for (const row of unique.values()) if (assets.get(row.assetId)?.sha256 !== row.expectedOriginalSha256) throw changed()
    return rows.map(row=>unique.get(row.assetId))
  }
  async function resolve(refs, {limit=AGENT_IMAGE_LIMIT}={}) {
    if (!Array.isArray(refs) || !refs.length || refs.length > Math.min(limit,AGENT_IMAGE_LIMIT) ||
        refs.some(ref=>typeof ref!=='string' || !ref.trim())) {
      throw desktopError('请提供非空且未超出容量的引用列表。','ASSET_REFS_INVALID')
    }
    const state = snapshot(), wanted = [...new Set(refs)]
    const rows = wanted.map(ref=>{
      const temporary = book.inputRefs.get(ref)
      if (temporary) return temporary
      const member = state.active.get(ref)
      if (!member) throw unavailable()
      const inputDigest = book.expectedFor(member.assetId)
      if (inputDigest && member.originalSha256 && inputDigest!==member.originalSha256) throw changed()
      return {assetId:member.assetId,expectedOriginalSha256:inputDigest || member.originalSha256}
    })
    // Do not grow the directory until every distinct file has passed inspection.
    const verified = await verify(rows,state)
    const numbers = book.bindVerified(verified)
    return wanted.map((ref,index)=>({ref,sourceNumber:numbers[index]}))
  }
  async function verifyNumbers(numbers) {
    if (!numbers.length) return
    const state = snapshot()
    const chosen = book.picked([...new Set(numbers)],AGENT_IMAGE_LIMIT)
    await verify(chosen.map(entry=>entry.input),state)
  }
  // Omitting refs means all *visible* images, never an empty filter handed to
  // the underlying catalogue (where [] means every member of the collection).
  function analysisRefs(refs) {
    const state=snapshot()
    const selected=refs.length ? [...new Set(refs)] : [...state.active.values()].filter(e=>validImage(e.assetId)).map(e=>e.refId)
    if (!selected.length) throw unavailable()
    assertVisible(selected,state)
    for (const ref of selected) {
      const {assetId}=state.active.get(ref)
      if (!validImage(assetId)) throw unavailable()
      const sha=book.expectedFor(assetId)
      if (sha && sha!==assets.get(assetId).sha256) throw changed()
    }
    return selected
  }
  function visibleJobs(jobs) {
    const {active}=snapshot()
    return jobs.filter(job=>job.collectionId===collectionId && job.shards.every(shard=>shard.items.every(item=>active.get(item.refId)?.assetId===item.assetId)))
  }
  return {
    get hasCandidates(){return candidates(snapshot())},
    query, resolve, verifyNumbers, assertVisible, analysisRefs, visibleJobs,
    read:({refs},options)=>resolve(refs,options),
  }
}
