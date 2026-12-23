import test from 'node:test'
import assert from 'node:assert/strict'
import { nextDesktopVersion } from './version-policy.mjs'
test('desktop versions carry from patch 199 to 2.20.200 and continue normally',()=>{
  assert.equal(nextDesktopVersion('2.1.198'),'2.1.199')
  assert.equal(nextDesktopVersion('2.1.199'),'2.20.200')
  assert.equal(nextDesktopVersion('2.20.200'),'2.20.201')
  assert.equal(nextDesktopVersion('2.20.299'),'2.20.300')
  assert.throws(()=>nextDesktopVersion('bad'))
})
