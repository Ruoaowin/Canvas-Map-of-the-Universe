import {describe,expect,it,vi} from 'vitest'
import {gesture,pan,marquee,conflict} from '../../../desktop/scripts/canvas-scenarios.mjs'
import {captureGeometry,geometryCommand,geometryMatches,indexCanvasStacks} from '../canvasGeometry.js'
import {createCanvasCommandHistory} from '../canvasCommandHistory.js'
import {createLatestFrameScheduler} from '../canvasViewportRuntime.js'
import {saveCanvasProjectEmergencyDraft,deleteCanvasProjectDraft,loadCanvasProjectDraft} from '../canvasProjectPersistence.js'

describe('画布手势提交及取消',()=>{
  it('空白单击直接清除，不写布局和历史',()=>{
    expect(gesture('pointerup',0,false,true)).toMatchObject({picked:[],layouts:0,commands:0})
  })
  it.each(['pointercancel','lostpointercapture'])('%s 前后都不误选、不提交',type=>{
    for(const x of [0,30])expect(gesture(type,x)).toMatchObject({picked:[],coords:[10,10],commands:0,layouts:0})
  })
  it('新卡先入栈，撤销移动只复位叠层，跨快照重做不丢新卡',()=>{
    expect(gesture('pointerup',30,true)).toMatchObject({commands:2,coords:[40,40,42],afterUndo:['lower','top','late'],restored:[10,10,42],afterUndoInsert:['lower','top'],redone:[40,40,42]})
  })
  it('手势期间组内增加一层，仅保留插入命令',()=>{
    expect(gesture('pointerup',30,'stack')).toMatchObject({commands:1,layouts:0,coords:[10,10,42]})
  })
  it('叠层框选只取顶层，不再反复过滤全部节点',()=>{
    for(const n of [70,150,300])expect(marquee(n)).toMatchObject({picked:n/2,filterChecks:0})
  })
  it('首帧直接更新平移',()=>expect(pan()[0].transform).toBe('matrix(1, 0, 0, 1, 30, 0)'))
  it('同帧相机提交不会被上一帧剩余调度覆盖',()=>{
    const render=vi.fn(),cancel=vi.fn()
    const scheduler=createLatestFrameScheduler(render,{requestFrame:()=>12,cancelFrame:cancel})
    scheduler({x:10});scheduler.now({x:80});scheduler.flush()
    expect(cancel).toHaveBeenCalledWith(12);expect(render).toHaveBeenCalledTimes(1)
    expect(render).toHaveBeenCalledWith({x:80})
  })
})

describe('局部几何历史',()=>{
  function model(){
    const cards=[{id:'a',resultStackId:'s',cx:5},{id:'b',resultStackId:'s',cx:5}],frame={id:'f',x:7}
    const ctx=()=>({card:id=>cards.find(c=>c.id===id),frame:()=>frame,epoch:1,stacks:indexCanvasStacks(cards)})
    const before=captureGeometry(ctx(),['a','b'],'f')
    return {cards,frame,ctx,before}
  }
  it('恢复画板、归属及缺失字段，异步媒体属性保持最新',()=>{
    const {cards,frame,ctx,before}=model()
    expect(before.cards.length).toBe(2)
    expect(geometryCommand(before,ctx,'no-op')).toBeNull()
    for(const c of cards)Object.assign(c,{cx:11,frameId:'f',cw:28,_manualSize:true,_promptHeightCustomized:false})
    frame.x=13
    const command=geometryCommand(before,ctx,'resize')
    cards[1].assetId='late-image'
    expect(command.undo()).toBe(true);expect(frame.x).toBe(7)
    for(const c of cards){expect(c.cx).toBe(5);expect(Object.hasOwn(c,'frameId')).toBe(false);expect(Object.hasOwn(c,'_manualSize')).toBe(false)}
    expect(command.redo()).toBe(true);expect(cards[1]).toMatchObject({cx:11,assetId:'late-image',frameId:'f',cw:28})
    expect(geometryMatches(before,{...ctx(),epoch:2})).toBe(false)
  })
  it('目标删除或被修改，撤销和重做均不部分写入也不移栈',()=>{
    const {cards,ctx,before}=model(),history=createCanvasCommandHistory()
    cards.forEach(c=>c.cx=40);history.push(geometryCommand(before,ctx,'move'))
    const b=cards.pop();expect(history.undo()).toBeNull();expect(history.canUndo()).toBe(true);expect(cards[0].cx).toBe(40)
    cards.push(b);expect(history.undo()).not.toBeNull();b.cx=12
    expect(history.redo()).toBeNull();expect(history.canRedo()).toBe(true);expect(cards[0].cx).toBe(5)
  })
  it('按层序决定顶层，同序保留首项，多个同组目标去重',()=>{
    const {cards,ctx,before}=model()
    expect(ctx().stacks.get('s').top.id).toBe('a')
    cards[1].resultStackOrder=3
    expect(ctx().stacks.get('s').top.id).toBe('b')
    expect(geometryMatches(before,ctx())).toBe(false)
    const ids=Array.from({length:10},()=>['a','b']).flat()
    expect(captureGeometry(ctx(),ids).cards).toHaveLength(2)
  })
})

describe('保存回执归属',()=>{
  it.each([false,true,'copy','duringDelete'])('并发保存只写两版且旧请求不抹去新编辑：%s',async mode=>{
    const result=await conflict(mode)
    expect(result).toMatchObject({ok:true,writes:[10,80],screen:80,server:80,dirty:false,status:'saved'})
    expect(result.destinations[1]).toBe(`/api/canvas/projects/${mode==='copy'?'copy':'fake'}/document`)
  })
  it('素材不可用不创建恢复副本，跨项目迟到响应不改变新状态',async()=>{
    expect(await conflict('asset')).toMatchObject({ok:false,writes:[10],status:'error',dirty:true})
    expect(await conflict('switch')).toMatchObject({ok:false,writes:[10],status:'new-project'})
    expect(await conflict('reopen')).toMatchObject({ok:false,writes:[10],status:'reopened'})
  })
  it('旧回执不删除较新的应急草稿',async()=>{
    const db=new Map()
    vi.stubGlobal('localStorage',{getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)})
    try {
      const entry={savedAt:100,revision:1,writeId:'next',document:{nodes:[]}}
      expect(saveCanvasProjectEmergencyDraft('user','project',entry)).toBe(true)
      await deleteCanvasProjectDraft('user','project',{...entry,writeId:'old'})
      expect((await loadCanvasProjectDraft('user','project')).writeId).toBe('next')
      await deleteCanvasProjectDraft('user','project',entry)
      expect(await loadCanvasProjectDraft('user','project')).toBeNull()
    } finally {vi.unstubAllGlobals()}
  })
})
