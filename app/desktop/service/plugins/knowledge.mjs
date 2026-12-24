import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check } from './contracts.mjs'

const valid = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256
const revision = value => Number.isSafeInteger(value) || valid(value)
const stale = (card, source) => card.inputDigest !== source.inputDigest ||
  card.baseRevision !== source.baseRevision || card.nodeRevision !== source.nodeRevision

export function createKnowledge({ dir, getSnapshot }) {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'knowledge.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS memories (scope TEXT NOT NULL, id TEXT NOT NULL, card TEXT NOT NULL, PRIMARY KEY(scope,id))')
  const list = db.prepare('SELECT card FROM memories WHERE scope=? ORDER BY rowid DESC')
  const insert = db.prepare('INSERT INTO memories(scope,id,card) VALUES(?,?,?)')
  const remove = db.prepare('DELETE FROM memories WHERE scope=? AND id=?')
  // Only human-confirmed cards reach disk. Pending drafts are never model context.
  const pending = new Map()
  let closed = false

  async function call(r, local) {
    check(!closed, 'STALE_HANDLE')
    const { accountId, projectId, nodeId, bundleId, bundleVersion, method, params } = r
    const context = { projectId, nodeId, bundleId, bundleVersion }
    check([accountId, ...Object.values(context)].every(valid), 'SCOPE_DENIED')
    const scope = JSON.stringify([accountId, ...Object.values(context)])
    const id = params?.id
    const draft = () => pending.get(id)?.scope === scope ? pending.get(id).card : undefined
    async function source() {
      const { inputDigest, baseRevision, nodeRevision } = await getSnapshot(r)
      check(!closed, 'STALE_HANDLE')
      check(valid(inputDigest) && revision(baseRevision) && revision(nodeRevision), 'INPUT_CHANGED')
      return { inputDigest, baseRevision, nodeRevision }
    }

    if (method === 'memory.remove') {
      check(valid(id))
      check(draft() ? pending.delete(id) : remove.run(scope, id).changes, 'NOT_FOUND')
      return { removed: true }
    }
    const snapshot = await source()
    if (method === 'memory.list' || method === 'memory.export') {
      const cards = list.all(scope).map(row => JSON.parse(row.card))
      if (method === 'memory.list') {
        for (const item of pending.values()) if (item.scope === scope) cards.unshift(item.card)
      }
      return { cards: cards.map(card => ({ ...card, stale: stale(card, snapshot) })) }
    }
    if (method === 'memory.propose') {
      const { kind, text } = params ?? {}
      check(['convention', 'preference', 'case'].includes(kind) && typeof text === 'string' &&
        text.trim() && text.length <= 2000 && !/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/.test(text))
      check(pending.size < 256, 'QUEUE_FULL')
      const card = { ...context, ...snapshot, id: randomUUID(), kind, text: text.trim(),
        status: 'pending', stale: false, createdAt: new Date().toISOString() }
      pending.set(card.id, { scope, card })
      return { card: { ...card } }
    }
    check(method === 'memory.confirm' && valid(id))
    const card = draft()
    check(card, 'NOT_FOUND')
    check(!stale(card, snapshot), 'REVIEW_STALE')
    check(typeof local?.confirmMemory === 'function' && await local.confirmMemory({ ...card }) === true, 'PERMISSION_DENIED')
    check(!stale(card, await source()), 'REVIEW_STALE')
    check(draft() === card, 'STALE_HANDLE')
    const saved = { ...card, status: 'confirmed', confirmedBy: accountId, confirmedAt: new Date().toISOString() }
    insert.run(scope, id, JSON.stringify(saved))
    pending.delete(id)
    return { card: saved }
  }

  return { call, close() {
    if (closed) return
    closed = true
    pending.clear()
    db.close()
  } }
}
