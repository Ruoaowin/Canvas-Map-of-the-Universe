import { describe, expect, test } from 'vitest'
import { agentImageId, agentMaterialTrayState, agentMessageMatches, priorAgentImageTask, selectAgentImageTask } from '../../../shared/agent-image-context.js'

const scope = {owner:'desktop',project:'projectA',session:'homeA',thread:'homeA',account:''}
const img = (assetId, extra={}) => ({assetId,kind:'image',type:'image/jpeg',name:'201.jpg',...extra})
const message = (id, files = [], c = '') => ({id,role:'user',c,ownerUserId:scope.owner,studioCreationThreadId:scope.thread,agentImageScope:scope,files})
const reply = (parentMessageId, changes={}) => ({...message(`reply_${parentMessageId}`),role:'assistant',parentMessageId,status:'completed',...changes})
const a=message('reqA',[img('A'),img('B')]), r=reply(a.id,{agentImageClarification:true})
const next=message('reqB',[],'1:1')
function task(current, messages = [a,r,next], options = {}) {
  return selectAgentImageTask({current,messages,scope,...options})
}
const ids = result => result.entries.map(x=>x.assetId)

describe('Agent image context boundaries', () => {
  test('same-scope originals reach the model regardless of how the user phrases the follow-up', () => {
    for (const c of ['确定', '不用，7款就7款吧', '？', '还是不对', '不要继续', '换一个产品，做个蓝色背景', '帮我写一段文案']) {
      expect(ids(task({...next,c}))).toEqual(['A','B'])
    }
    expect(task(next).id).toBe(a.id)
    expect(task(next).continued).toBe(true)
    expect(priorAgentImageTask([a,r],scope)).toMatchObject({id:a.id,needsAction:true,needsActionReason:'clarification'})
    expect(task({...next,agentImageChoice:{mode:'continue',taskId:a.id}}).continued).toBe(true)
    expect(ids(task({...next,agentImageChoice:{mode:'continue',taskId:'old-task'}}))).toEqual([])
    expect(ids(task({...next,agentImageChoice:{mode:'new'}}))).toEqual([])
    expect(ids(task(next,[a,r,next],{history:false}))).toEqual([])
    expect(ids(task(next,[a,r,next],{history:true}))).toEqual(['A','B'])
  })
  test('failed and ordinary completed replies keep context open; real task cards and closed states do not', () => {
    for (const changes of [
      {status:'error',errorCode:'CUSTOM_API_UPSTREAM_404',agentImageClarification:false},
      {status:'interrupted',agentImageClarification:false},
      {status:'completed',agentImageClarification:false,c:'这是两件外套，已经介绍完了。'},
    ]) {
      const before={...a,agentImageTask:{id:a.id,keys:['reqA:A','reqA:B']}}
      expect(ids(task({...next,c:'？'},[before,reply(a.id,changes)]))).toEqual(['A','B'])
    }
    for (const changes of [{customApiTasks:[{id:'done'}]},{agentBatch:{}},{status:'processing'}]) {
      expect(ids(task(next,[a,reply(a.id,changes)]))).toEqual([])
    }
    expect(ids(task(next,[a,reply(a.id,{agentImageTerminal:true,c:'模型暂未取得方案，请补充要求。'})]))).toEqual(['A','B'])
    expect(priorAgentImageTask([a,reply(a.id,{status:'error',errorCode:'CUSTOM_API_UPSTREAM_404'})],scope)).toMatchObject({needsAction:false,needsActionReason:''})
    expect(priorAgentImageTask([a,reply(a.id,{needsHumanAction:true,imageTerminal:true})],scope)).toMatchObject({needsAction:true,needsActionReason:'clarification'})
    expect(priorAgentImageTask([a,reply(a.id,{c:'这是两件外套，已经介绍完了。'})],scope)).toMatchObject({needsAction:false,needsActionReason:''})
  })
  test('the context tray stays hidden while a reply is being produced, even with a saved prior binding', () => {
    const before={...a,agentImageTask:{id:a.id,keys:['reqA:A','reqA:B']}}
    for(const status of ['thinking','queued','sending','streaming','submitting','preparing','processing']) {
      expect(priorAgentImageTask([before,reply(a.id,{status})],scope)).toBeNull()
    }
    expect(priorAgentImageTask([before,reply(a.id,{status:'completed',c:'已收到，继续。'})],scope)).toMatchObject({needsAction:false})
  })
  test('material management is strictly user-opened; clarification and human-action flags never make the tray visible', () => {
    const clarification=priorAgentImageTask([a,r],scope)
    expect(clarification).toMatchObject({needsAction:true,needsActionReason:'clarification'})
    expect(agentMaterialTrayState(clarification)).toEqual({visible:false,count:2})
    expect(agentMaterialTrayState(clarification,{userOpened:false})).toEqual({visible:false,count:2})
    expect(agentMaterialTrayState(clarification,{userOpened:true})).toEqual({visible:true,count:2})
    const plain=priorAgentImageTask([a,reply(a.id,{needsHumanAction:true,c:'请问你指的是哪一件？'})],scope)
    expect(plain).toMatchObject({needsAction:true})
    expect(agentMaterialTrayState(plain,{userOpened:false}).visible).toBe(false)
    expect(agentMaterialTrayState(null,{userOpened:true})).toEqual({visible:false,count:0})
    // Automatic inheritance does not consult the UI state or a clarification flag.
    expect(ids(task({...next,c:'就这样做'}))).toEqual(['A','B'])
  })
  test('new uploads remain marked as current while recent history stays available to the model; explicit new/omit win', () => {
    const appended={...next,files:[img('C'),img('A'),img('C')]}
    const mixed=task(appended)
    expect(ids(mixed)).toEqual(['A','B','C'])
    expect(mixed.continued).toBe(true)
    expect(mixed.entries.map(entry=>entry.origin)).toEqual(['history','history','current'])
    expect(ids(task({...appended,agentImageChoice:{mode:'new'}}))).toEqual(['C','A'])
    expect(ids(task({...appended,agentImageChoice:{mode:'continue',taskId:a.id}}))).toEqual(['A','B','C'])
    const reduced=task({...next,agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:A']}})
    expect(ids(reduced)).toEqual(['B'])
    const after=message('reqC',[],'4:5')
    const committed=(entries,id=reduced.id)=>({...next,agentImageTask:{id,keys:entries.map(x=>x.key)}})
    expect(ids(task(after,[a,r,committed(reduced.entries),reply(next.id),after]))).toEqual(['B'])
    expect(ids(task(after,[a,r,committed([]),reply(next.id),after]))).toEqual([])
    const replaced=task({...next,files:[img('C')],agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:B']}})
    expect(ids(replaced)).toEqual(['A','C'])
    expect(replaced.continued).toBe(true)
    expect(ids(task(after,[a,r,{...next,files:[img('C')],agentImageTask:{id:a.id,keys:replaced.entries.map(x=>x.key)}},reply(next.id),after]))).toEqual(['A','C'])
  })
  test('repairs the empty binding persisted by the old client without relying on the reply text', () => {
    const bound={...scope,account:'account-A'}
    const root={...a,agentImageScope:bound,c:'这啊',agentImageTask:{id:a.id,keys:['reqA:A','reqA:B']}}
    const question={...r,agentImageScope:bound,c:'看到了，目前能确认 7 款。第 8 款是哪个位置？也可以确认就做 7 款。'}
    const broken={...next,agentImageScope:bound,c:'不用，7款就7款吧',agentImageChoice:{mode:'',taskId:a.id,omit:[]},agentImageTask:{id:next.id,keys:[]}}
    const answer=reply(next.id,{agentImageScope:bound,c:'好的，当前原图无法引用，请重新上传五张参考图。'})
    const current={...message('retry',[],'？'),agentImageScope:bound}
    const resume=(prev=broken,original=root,response=answer)=>task(current,[original,question,prev,response,current],{scope:bound})
    expect(ids(resume())).toEqual(['A','B'])
    expect(ids(resume({...broken,agentImageChoice:{...broken.agentImageChoice,omit:['reqA:A']}}))).toEqual(['B'])
    expect(ids(resume({...broken,agentImageChoice:{...broken.agentImageChoice,omit:['reqA:A','reqA:B']}}))).toEqual([])
    expect(ids(resume({...broken,studioCreationUseHistory:false}))).toEqual([])
    expect(ids(resume({...broken,agentImageChoice:{...broken.agentImageChoice,mode:'new'}}))).toEqual([])
    expect(ids(resume(broken,{...root,files:[img('A'),img('X')]}))).toEqual([])
    expect(ids(resume(broken,{...root,agentImageScope:{...bound,account:'other'}}))).toEqual([])
    expect(ids(resume(broken,root,{...answer,status:'error'}))).toEqual([])
    expect(ids(resume(broken,root,{...answer,agentImageTerminal:true}))).toEqual(['A','B'])
    expect(ids(resume(broken,root,{...answer,c:'已完成。请重试。'}))).toEqual(['A','B'])
    expect(priorAgentImageTask([root,question,broken,answer],bound)).toMatchObject({id:a.id})
  })
  test('strict scope excludes other projects, home threads, sessions, users and disabled legacy recovery', () => {
    for (const changed of [{owner:'somebody'}, {session:'other'}, {project:'other'}, {thread:'other'},{account:'other'}]) {
      expect(agentMessageMatches(a,{...scope,...changed},true)).toBe(false)
      expect(priorAgentImageTask([a,r],{...scope,...changed})).toBeNull()
    }
    const oldA={...a,agentImageScope:null,ownerUserId:undefined}
    const oldR={...r,agentImageScope:null,agentImageClarification:false,c:'您想要什么比例？'}
    const legacyScope={...scope}
    delete legacyScope.account
    expect(ids(task(next,[oldA,oldR,next],{scope:legacyScope}))).toEqual(['A','B'])
    expect(ids(task(next,[oldA,oldR,next],{scope:legacyScope,allowLegacy:false}))).toEqual([])
  })
  test('adopts only canonical asset URLs and never a blob, external path, or thumbnail', () => {
    expect(agentImageId(img('',{url:'/api/canvas/images/legacy'}))).toBe('legacy')
    for(const url of ['blob:test','file:///sample','C:\\sample\\outside.jpg','https://example.test/api/canvas/images/legacy','/api/canvas/images/legacy/thumbnail','/api/canvas/images/legacy/preview']) {
      expect(agentImageId(img('',{url}))).toBe('')
    }
    expect(agentImageId(img('asset-library-id',{url:'https://outside.invalid/image.jpg',file:{path:'C:\\Users\\outside.jpg'}}))).toBe('asset-library-id')
    const missing=message(a.id,[img('',{previewUrl:'/api/canvas/images/shrunk/preview'})]);
    expect(ids(task(next,[missing,r,next]))).toEqual([''])
    expect(ids(task({...next,agentImageChoice:{mode:'continue',taskId:a.id,omit:['reqA:missing_0']}},[missing,r,next]))).toEqual([])
  })
})
