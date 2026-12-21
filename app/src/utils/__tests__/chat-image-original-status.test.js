import { describe, expect, it } from 'vitest'
import { agentImageDisplayLabel, agentMessageImageEntries, selectAgentImageTask } from '../../../shared/agent-image-context.js'
import { createImageOriginalStatus, imageStatusKey } from '../chat-image-original-status.js'

const scope = { owner:'desktop', project:'project1', session:'home1', thread:'home1' }
const image = assetId => ({kind:'image',assetId,name:'201.jpg'})
const files = [image('A'),{type:'text/plain',name:'notes.txt'},image('B')]

describe('same-name original status', () => {
  it('binds the display ordinal to the source attachment; an omission changes only the task, not the card', () => {
    const entries = agentMessageImageEntries(files,'m1')
    expect(entries.map(e=>[e.index,e.key,agentImageDisplayLabel(e)])).toEqual([[0,'m1:A','图 1 · 201.jpg'],[2,'m1:B','图 2 · 201.jpg']])
    const row = { studioCreationThreadId:scope.thread, agentImageScope:scope, ownerUserId:scope.owner }
    const parent = {...row,id:'m1',role:'user',files}
    const reply = {...row,id:'r1',role:'assistant',status:'completed',parentMessageId:'m1',agentImageClarification:true}
    const current = {...row,id:'m2',role:'user',c:'用剩下的图',agentImageChoice:{taskId:'m1',mode:'continue',omit:['m1:B']}}
    expect(selectAgentImageTask({messages:[parent,reply,current],current,scope}).entries).toEqual([{...entries[0],origin:'history'}])
    expect(agentMessageImageEntries(parent.files,'m1')).toEqual(entries)
  })

  it('does not apply a result to a same-name sibling or to another scope', () => {
    const unavailable = new Set()
    const state = createImageOriginalStatus(unavailable)
    const A = imageStatusKey(scope,'m1:A')
    const B = imageStatusKey(scope,'m1:B')
    const otherB = imageStatusKey({...scope,session:'home2',thread:'home2'},'m1:B')
    const checkA = state.begin(A)
    const checkB = state.begin(B)
    state.finish(B,checkB,'missing')
    state.finish(A,checkA,'available')
    expect([...unavailable]).toEqual([B])
    expect(unavailable.has(otherB)).toBe(false)
  })

  it('ignores a late success after a newer denial, a late denial after a fresh success, and a check from a departed scope', () => {
    const unavailable = new Set()
    const state = createImageOriginalStatus(unavailable)
    const key = imageStatusKey(scope,'m1:B')
    const oldSuccess = state.begin(key)
    state.markMissing(key)
    state.finish(key,oldSuccess,'available')
    expect(unavailable.has(key)).toBe(true)
    const oldDenial = state.begin(key)
    const fresh = state.begin(key)
    state.finish(key,fresh,'available')
    state.finish(key,oldDenial,'missing')
    expect(unavailable.has(key)).toBe(false)
    const departed = state.begin(key)
    state.cancelPending()
    state.finish(key,departed,'missing')
    expect(unavailable.has(key)).toBe(false)
  })
})
