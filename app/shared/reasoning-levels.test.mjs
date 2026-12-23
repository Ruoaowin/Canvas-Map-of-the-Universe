import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeReasoningLevels, reasoningLevelLabel } from './reasoning-levels.js'
test('reasoning levels adapt to explicit vendor declarations and protocol defaults',()=>{
  assert.deepEqual(normalizeReasoningLevels(['low','high','bogus','low'],'responses'),['low','high'])
  assert.deepEqual(normalizeReasoningLevels(false,'responses'),[])
  assert.deepEqual(normalizeReasoningLevels(undefined,'generate_content'),['low','medium','high'])
  assert.deepEqual(normalizeReasoningLevels(undefined,'unknown'),[])
  assert.equal(reasoningLevelLabel('xhigh'),'极高')
})
