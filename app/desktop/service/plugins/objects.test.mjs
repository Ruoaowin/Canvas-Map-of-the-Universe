import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {normalizeScene, selectObjects, proposeObjects} from './objects.mjs'

const garden = JSON.parse(readFileSync(new URL('../../../../plugins/tuke-1.3/test/garden.json', import.meta.url), 'utf8'))
const scene = normalizeScene(garden)
const selectedIds = ['E-001']
const rect = {x:90,y:1550,width:290,height:300}
const propose = text => proposeObjects(scene,{selectedIds,text})

test('garden: transformed point, marquee and keyboard select the same object; continuation is local', () => {
  const transform = [2,0,0,2,20,10]
  const sel = selectObjects(scene,{rect:{x:35,y:770,w:145,h:150},transform})
  assert.deepEqual(sel,{selectedIds,rect})
  assert.deepEqual(selectObjects(scene,{point:{x:100,y:840},transform}),{selectedIds})
  assert.deepEqual(selectObjects(scene,{ids:selectedIds}),{selectedIds})
  const first = proposeObjects(scene,{...sel,text:'框选区域内的星星下移 12 像素'})
  const second = proposeObjects(first.scene,{...sel,text:'再右移 10 像素'})
  assert.deepEqual(first.affectedIds,selectedIds)
  assert.deepEqual(first.after[0],{...scene.instances[0],cy:1702})
  assert.deepEqual(second.before,first.after)
  assert.deepEqual(second.after[0],{...first.after[0],cx:230})
  assert.deepEqual(second.scene.instances.slice(1),scene.instances.slice(1))
  assert.equal(second.scene.instances[2].locked,true)
  assert.deepEqual(scene,normalizeScene(garden))
})

test('garden: ambiguous names, stale selections, locked, out-of-frame, extra effects all fail atomically', () => {
  const original = structuredClone(scene)
  const ops = (...operations) => ({selectedIds,operations})
  for (const [opts,code] of [
    [{text:'删除星星'},'AMBIGUOUS_TARGET'], [{selectedIds:[],text:'星星右移10'},'AMBIGUOUS_TARGET'],
    [{selectedIds:[],text:'删除'},'SELECTION_REQUIRED'], [{selectedIds:['missing'],text:'删除'},'INVALID_SELECTION'],
    [{selectedIds:['E-003'],text:'删除'},'LOCKED'], [{selectedIds,text:'星星左移200px'},'OUT_OF_BOUNDS'],
    [{selectedIds,rect,text:'下移71像素'},'OUTSIDE_RECT'], [{selectedIds,rect:{...rect,x:140},text:'删除'},'OUTSIDE_RECT'],
    [ops({type:'move',dy:1},{type:'delete',id:'E-002'}),'NOT_SELECTED'],
    [ops({type:'move',dy:1,locked:false}),'INVALID_OPERATION'],[ops({type:'scale',factor:Infinity}),'INVALID_OPERATION'],
    [{selectedIds,text:'不要删除星星'},'INVALID_OPERATION'], [{selectedIds,text:'删除星星然后右移10px'},'INVALID_OPERATION']
  ]) assert.throws(()=>proposeObjects(scene,opts),{code})
  assert.deepEqual(scene,original)
})

test('master reference, metadata, copy and deletion use isolated snapshots', () => {
  const p = {width:200,height:300,masters:[{key:'m',title:'A'}],instances:[{id:'a',key:'m',cx:90,cy:90,w:80,h:20,extra:{v:1}}]}
  const s = normalizeScene(p)
  assert.equal(s.instances[0].masterId,'m')
  assert.equal(s.instances[0].title,'A')
  const copy = proposeObjects(s,{selectedIds:['a'],text:'复制选中元素'})
  assert.deepEqual(copy.before,[])
  assert.deepEqual(copy.affectedIds,[copy.after[0].id])
  copy.after[0].extra.v = 2
  assert.equal(copy.scene.instances[1].extra.v,1)
  const del = proposeObjects(copy.scene,{selectedIds:copy.affectedIds,text:'删除'})
  assert.deepEqual(del.after,[])
  assert.deepEqual(del.scene,s)
  assert.throws(()=>normalizeScene({...p,instances:[...p.instances,...p.instances]}),{code:'INVALID_SCENE'})
})

test('sheared marquee excludes its bounding-box corners; rotated hit respects z', () => {
  const row = {cx:100,cy:50,w:40,h:10,id:'a',rotation:90}
  const s = {width:200,height:200,instances:[row,{...row,id:'b',cx:20,cy:75},{...row,id:'c',rotation:0}]}
  const sel = selectObjects(s,{rect:{x:0,y:0,w:100,h:100},transform:[1,0,1,1,0,0]})
  assert.deepEqual(sel.selectedIds,['a','c'])
  assert.deepEqual(selectObjects(s,{rect:sel.rect}),sel)
  assert.deepEqual(selectObjects(s,{point:{x:100,y:50}}).selectedIds,['c'])
  assert.deepEqual(selectObjects(s,{point:{x:100,y:68}}).selectedIds,['a'])
  assert.throws(()=>proposeObjects(s,{...sel,operations:[{op:'move',id:'a',dx:40}]}),{code:'OUTSIDE_RECT'})
  assert.throws(()=>selectObjects(s,{transform:[1,1,1,1,0,0]}),{code:'INVALID_TRANSFORM'})
})

test('explicit lock, unlock, rotation, scale and structured relative moves', () => {
  assert.equal(propose('锁定选中元素').after[0].locked,true)
  assert.equal(proposeObjects(scene,{selectedIds:['E-003'],text:'解锁'}).after[0].locked,false)
  assert.equal(propose('逆时针旋转30度').after[0].rotation,-30)
  assert.equal(propose('缩小20%').after[0].w,144)
  assert.equal(propose('缩放到150%').after[0].h,270)
  assert.equal(propose('继续往左移10px').after[0].cx,210)
  assert.deepEqual(proposeObjects(scene,{selectedIds,operations:[{type:'move',dx:1},{op:'move',dy:-2}]}).after[0],{...scene.instances[0],cx:221,cy:1688})
})
