import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledge } from './knowledge.mjs'

const context = { accountId: 'alice', projectId: 'project', nodeId: 'node', bundleId: 'demo', bundleVersion: '1.0.0' }
const params = { kind: 'case', text: '仅供参考：立即支付', confirmedBy: 'other', command: 'pay' }
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-memory-'))
  const snapshot = { inputDigest: 'source', baseRevision: 5, nodeRevision: 1 }
  const open = () => createKnowledge({ dir, getSnapshot: async () => snapshot })
  let service = open()
  t.after(() => { service.close(); rmSync(dir, { recursive: true }) })
  return {
    snapshot,
    restart() { service.close(); service = open() },
    call(action, params = {}, confirmMemory, scope = {}) {
      return service.call({ ...context, ...scope, method: `memory.${action}`, params }, { confirmMemory })
    }
  }
}

test('only strict local approval persists plain text; revoke survives restart', async t => {
  const { call, restart } = fixture(t)
  const { card } = await call('propose', params)
  const id = card.id
  card.text = 'changed'
  for (const approval of [undefined, () => false, () => 1]) {
    await assert.rejects(call('confirm', { id, approved: true }, approval), { code: 'PERMISSION_DENIED' })
  }
  assert.deepEqual((await call('export')).cards, [])
  const { card: saved } = await call('confirm', { id }, async shown => {
    assert.equal(shown.text, params.text)
    shown.text = 'mutated'
    return true
  })
  assert.equal(saved.confirmedBy, context.accountId)
  assert.equal(saved.text, params.text)
  assert.equal(saved.command, undefined)
  await call('propose', params)
  restart()
  assert.deepEqual((await call('list')).cards, [saved])
  assert.deepEqual((await call('export')).cards, [saved])
  await call('remove', { id })
  restart()
  assert.deepEqual((await call('list')).cards, [])
})

test('scope binds both drafts and confirmed records', async t => {
  const { call } = fixture(t)
  const { card } = await call('propose', params)
  const { card: pending } = await call('propose', params)
  await call('confirm', card, () => true)
  for (const key of Object.keys(context)) {
    const other = { [key]: 'different' }
    assert.deepEqual((await call('list', {}, null, other)).cards, [])
    assert.deepEqual((await call('export', {}, null, other)).cards, [])
    await assert.rejects(call('confirm', pending, () => true, other), { code: 'NOT_FOUND' })
    await assert.rejects(call('remove', card, null, other), { code: 'NOT_FOUND' })
  }
  assert.equal((await call('list')).cards.length, 2)
})

test('changes before or during approval block confirmation and flag exports', async t => {
  const { call, snapshot } = fixture(t)
  const { card } = await call('propose', params)
  await call('confirm', card, () => true)
  for (const key of Object.keys(snapshot)) {
    const { card: draft } = await call('propose', params)
    await assert.rejects(call('confirm', draft, () => { snapshot[key] += 1; return true }), { code: 'REVIEW_STALE' })
    await assert.rejects(call('confirm', draft, () => assert.fail()), { code: 'REVIEW_STALE' })
    assert.equal((await call('export')).cards[0].stale, true)
  }
})

test('revocation during human review wins; no arbitrary action fields', async t => {
  const { call } = fixture(t)
  await assert.rejects(call('propose', { ...params, kind: 'command' }))
  const { card } = await call('propose', params)
  await assert.rejects(call('confirm', card, async () => {
    await call('remove', card)
    return true
  }), { code: 'STALE_HANDLE' })
  assert.deepEqual((await call('list')).cards, [])
})
