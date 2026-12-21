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
  test('a short yes answers a pending image question, not an arbitrary completed exchange', () => {
    const root = {...a, agentImageTask:{id:a.id,keys:['reqA:A','reqA:B']}}
    const confirm = c => ({...next,c,agentImageChoice:{mode:'',taskId:a.id,omit:[]}})
    for (const c of ['确定', '确认。', ' 好的！ ', '可以', '就按你说的做', 'OK']) {
      expect(ids(task(confirm(c),[root,r]))).toEqual(['A','B'])
    }
    for (const c of ['不确定','确定？','不要确认','他说“确定”','好，换一个产品','先别做','确定取消']) {
      expect(ids(task(confirm(c),[root,r]))).toEqual([])
    }
    const yes=confirm('确定')
    const done={...r,agentImageClarification:false,c:'这是两件外套。'}
    expect(ids(task(yes,[root,done]))).toEqual([])
    expect(ids(task(yes,[root,{...r,agentBatch:{}}]))).toEqual([])
    expect(ids(task(yes,[root,r],{history:false}))).toEqual([])
    expect(ids(task({...yes,agentImageChoice:{mode:'new',taskId:a.id}},[root,r]))).toEqual([])
    expect(ids(task({...yes,agentImageChoice:{mode:'',taskId:'stale'}},[root,r]))).toEqual([])
    expect(ids(task({...yes,agentImageChoice:{...yes.agentImageChoice,omit:['reqA:B']}},[root,r]))).toEqual(['A'])
  })
  test('restores only a verified, adjacent pre-fix confirmation that was incorrectly asked to re-upload', () => {
    const bound = {...scope,account:'account-A'}
    const root={...a,agentImageScope:bound,c:'将图中八款分别生成白底图',agentImageTask:{id:a.id,keys:['reqA:A','reqA:B']}}
    const question={...r,agentImageScope:bound,agentImageClarification:false,c:'能区分出 7 款。请补传第 8 款，或确认按这 7 款各做一张纯白底图。'}
    const broken={...next,agentImageScope:bound,c:'确定',agentImageChoice:{mode:'',taskId:a.id,omit:[]},agentImageTask:{id:next.id,keys:[]}}
    const missing=reply(next.id,{agentImageScope:bound,agentImageClarification:false,c:'当前工作台没有可引用的原图，请重新上传之前的参考图。'})
    const current={...message('retry',[],'确定'),agentImageScope:bound}
    const resume=(prev=broken,original=root,answer=missing)=>task(current,[original,question,prev,answer,current],{scope:bound})
    expect(ids(resume())).toEqual(['A','B'])
    expect(ids(resume({...broken,agentImageChoice:{...broken.agentImageChoice,omit:['reqA:A']}}))).toEqual(['B'])
    expect(ids(resume({...broken,studioCreationUseHistory:false}))).toEqual([])
    expect(ids(resume({...broken,c:'不确定'}))).toEqual([])
    expect(ids(resume({...broken,agentImageChoice:{...broken.agentImageChoice,mode:'new'}}))).toEqual([])
    expect(ids(resume(broken,{...root,files:[img('A'),img('X')]}))).toEqual([])
    expect(ids(resume(broken,{...root,agentImageScope:{...bound,account:'other'}}))).toEqual([])
    expect(ids(resume(broken,root,{...missing,c:'好的，已完成。'}))).toEqual([])
    for (const c of ['就这七款','确定，按这 7 款做']) {
      const explicit=task({...current,c},[root,question,broken,missing],{scope:bound})
      expect(explicit.styleCountChoice).toBe(7)
    }
    const simple={...root,c:'帮我换个背景'}
    const followup={...question,c:'使用白色背景，可以吗？'}
    const restored=task(current,[simple,followup,broken,missing],{scope:bound})
    expect(ids(restored)).toEqual(['A','B'])
    expect(restored.styleCountChoice).toBeUndefined()
  })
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
