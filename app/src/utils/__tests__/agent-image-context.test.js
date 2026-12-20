import { describe, expect, test } from 'vitest'
import { agentImageId, agentMessageMatches, priorAgentImageTask, selectAgentImageTask } from '../../../shared/agent-image-context.js'

const scope = {owner:'desktop',project:'projectA',session:'homeA',thread:'homeA'}
const img = (assetId, extra={}) => ({assetId,kind:'image',type:'image/jpeg',name:'201.jpg',...extra})
const message = (id, files = [], c = '') => ({id,role:'user',c,ownerUserId:scope.owner,studioCreationThreadId:scope.thread,agentImageScope:scope,files})
const reply = (parentMessageId, changes={}) => ({...message(`reply_${parentMessageId}`),role:'assistant',parentMessageId,status:'completed',agentImageClarification:true,...changes})
const a=message('reqA',[img('A'),img('B')]), r=reply(a.id)
const next=message('reqB',[],'1:1')
function task(current, messages = [a,r,next], options = {}) {
  return selectAgentImageTask({current,messages,scope,...options})
}
const ids = result => result.entries.map(x=>x.assetId)

describe('Agent image task boundaries', () => {
  test('automatically inherits only the current pending exchange on a short clarification', () => {
    expect(ids(task(next))).toEqual(['A','B'])
    expect(task(next).id).toBe(a.id)
    expect(ids(task({...next,c:'换一个产品，做个蓝色背景'}))).toEqual([])
    expect(ids(task({...next,c:'请用我刚才说的方图规格',agentImageChoice:{mode:'continue',taskId:a.id}}))).toEqual(['A','B'])
    expect(ids(task({...next,c:'自选说明',agentImageChoice:{mode:'continue',taskId:'old-task'}}))).toEqual([])
    expect(ids(task({...next,agentImageChoice:{mode:'new'}}))).toEqual([])
    expect(ids(task(next,[a,r,next],{history:false}))).toEqual([])
    expect(ids(task(next,[a,{...r,customApiTasks:[{id:'done'}]},next]))).toEqual([])
    expect(ids(task(next,[a,{...r,agentImageTerminal:true},next]))).toEqual([])
  })
  test('omission persists across follow-ups, including remove-all; replacements never revive old photos', () => {
    const reduced=task({...next,agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:A']}})
    expect(ids(reduced)).toEqual(['B'])
    const after=message('reqC',[],'4:5')
    const committed=(entries,id=reduced.id)=>({...next,agentImageTask:{id,keys:entries.map(x=>x.key)}})
    expect(ids(task(after,[a,r,committed(reduced.entries),reply(next.id),after]))).toEqual(['B'])
    expect(ids(task(after,[a,r,committed([]),reply(next.id),after]))).toEqual([])
    const appended={...next,files:[img('C'),img('A'),img('C')]}
    expect(ids(task(appended))).toEqual(['A','B','C'])
    const replace={...appended,agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:B']}}
    const replaced=task(replace)
    expect(ids(replaced)).toEqual(['A','C'])
    expect(replaced.continued).toBe(true)
    expect(ids(task(after,[a,r,{...replace,agentImageTask:{id:replaced.id,keys:replaced.entries.map(x=>x.key)}},reply(next.id),after]))).toEqual(['A','C'])
  })
  test('strict scope excludes other projects, home threads, sessions, users, and explicitly disabled legacy recovery', () => {
    for (const changed of [{owner:'somebody'}, {session:'other'}, {project:'other'}, {thread:'other'}]) {
      expect(agentMessageMatches(a,{...scope,...changed},true)).toBe(false)
      expect(priorAgentImageTask([a,r],{...scope,...changed})).toBeNull()
    }
    const oldA={...a,agentImageScope:null,ownerUserId:undefined}
    const oldR={...r,agentImageScope:null,agentImageClarification:false,c:'您想要什么比例？'}
    expect(ids(task(next,[oldA,oldR,next]))).toEqual(['A','B'])
    expect(ids(task(next,[oldA,oldR,next],{allowLegacy:false}))).toEqual([])
  })
  test('adopts only unambiguous legacy original links and preserves missing as a blocking entry', () => {
    expect(agentImageId(img('',{url:'/api/canvas/images/legacy'}))).toBe('legacy')
    for(const url of ['blob:test','file:///sample','https://example.test/api/canvas/images/legacy','/api/canvas/images/legacy/thumbnail','/api/canvas/images/legacy/preview']) {
      expect(agentImageId(img('',{url}))).toBe('')
    }
    const missing=message(a.id,[img('',{previewUrl:'/api/canvas/images/shrunk/preview'})]);
    expect(ids(task(next,[missing,r,next]))).toEqual([''])
    expect(ids(task({...next,agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:missing_0']}},[missing,r,next]))).toEqual([])
  })
})
