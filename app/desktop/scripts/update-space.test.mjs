import test from 'node:test'
import assert from 'node:assert/strict'
import {checkUpdateSpace} from '../installer-update.mjs'
test('double disk reserve: boundary, short by one byte, unreadable and small archive',async()=>{
  const disk=bytes=>async()=>({bsize:1,bavail:bytes})
  const size=800*1024**2
  await checkUpdateSpace('test',size,disk(2*size))
  await assert.rejects(checkUpdateSpace('test',size,disk(2*size-1)),{code:'UPDATE_SPACE'})
  await assert.rejects(checkUpdateSpace('test',size,async()=>{throw Error()}),{code:'UPDATE_SPACE'})
  await assert.rejects(checkUpdateSpace('test',100,disk(1280*1024**2-1)),{code:'UPDATE_SPACE'})
})
