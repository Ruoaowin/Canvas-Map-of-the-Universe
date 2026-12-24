import { expect, it, vi } from 'vitest'
import { createRenderer } from 'vue'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { compileScript, parse } from '@vue/compiler-sfc'

const hooks = registerHooks({ load(url, context, next) {
  if (!url.endsWith('.vue')) return next(url,context)
  const { descriptor } = parse(readFileSync(new URL(url),'utf8'),{ filename:url })
  return { format:'module', shortCircuit:true, source:compileScript(descriptor,{id:url,inlineTemplate:true}).content }
} })
let Editor
try { Editor = createRequire(import.meta.url)('../../components/PluginObjectEditor.vue').default }
finally { hooks.deregister() }

function mount() {
  const element = (tag,text='') => ({tag,text,props:{},children:[],addEventListener(){},focus(){},setPointerCapture(){},getScreenCTM(){return {inverse(){}}}})
  const root = element('root')
  const renderer = createRenderer({
    createElement:element, createText:t=>element('text',t), createComment:()=>element('comment'),
    setText:(n,t)=>n.text=t, setElementText:(n,t)=>n.text=t, setScopeId(){},
    patchProp:(n,k,_,v)=>n.props[k]=v,
    insert(n,p,a){n.parent=p; p.children.splice(a?p.children.indexOf(a):p.children.length,0,n)},
    remove(n){n.parent.children.splice(n.parent.children.indexOf(n),1)},
    parentNode:n=>n.parent, nextSibling:n=>n.parent.children[n.parent.children.indexOf(n)+1]
  })
  const app = renderer.createApp(Editor,{context:{revision:1},write:fn=>fn({revision:1})})
  app.mount(root)
  const all = n=>[n,...n.children.flatMap(all)]
  return {app, svg:()=>all(root).find(n=>n.tag==='svg').props, button:t=>all(root).find(n=>n.tag==='button' && n.text.trim()===t).props}
}
const tick = ()=>new Promise(resolve=>setImmediate(resolve))
const pt = (x,y,id)=>({pointerId:1,button:0,clientX:x,clientY:y,target:{closest:()=>id && {dataset:{object:id}}},preventDefault(){}})

it('框选与拖动独立对象，采用后回读，锁定对象不生成移动提案', async()=>{
  const scene = {width:1000,height:2000,instances:[{id:'a',cx:220,cy:1690,w:180,h:180},{id:'b',cx:545,cy:1060,w:210,h:210,locked:true}]}
  const calls=[], writes=[]
  vi.stubGlobal('DOMPoint',class { constructor(x,y){this.x=x;this.y=y} matrixTransform(){return this} })
  vi.stubGlobal('window',{walangxDesktop:{pluginStudio:async r=>{writes.push(r);return {ok:true,requestId:r.requestId,data:{}}}}})
  vi.stubGlobal('fetch',async (_,init)=>{
    const {method,params,requestId}=JSON.parse(init.body)
    calls.push({method,params})
    const data = {
      'project.readSnapshot':{scene,baseRevision:2,inputDigest:'abc',versionId:'v1',messages:[],selection:{selectedIds:[]}},
      'project.history':{items:[]}, 'objects.selection':{selectedIds:['a'],rect:params.rect},
      'objects.propose':{scene,affectedIds:['a'],proposalId:'p',summary:'移动',conflicts:[]}
    }[method]
    return {json:async()=>({ok:true,requestId,data})}
  })
  const {app,svg,button}=mount()
  try {
    await tick()
    svg().onPointerdown(pt(90,1500));svg().onPointerup(pt(350,1820));await tick()
    expect(calls.at(-1).params.rect).toEqual({x:90,y:1500,width:260,height:320})
    svg().onPointerdown(pt(220,1690,'a'));svg().onPointerup(pt(220,1702));await tick()
    expect(calls.at(-1).params.operations).toEqual([{type:'move',id:'a',dx:0,dy:12}])
    expect(writes).toHaveLength(0)
    button('采用提案').onClick();await tick()
    expect(writes[0]).toMatchObject({method:'project.commitPatch',params:{proposalId:'p',baseRevision:2,inputDigest:'abc'}})
    expect(calls.at(-1).method).toBe('project.history')
    button('撤销').onClick();await tick()
    expect(writes[1]).toMatchObject({method:'project.restore',params:{action:'undo'}})
    svg().onPointerdown(pt(545,1060,'b'));svg().onPointerup(pt(555,1060));await tick()
    expect(calls.at(-1).method).toBe('project.history')
    svg().onPointerdown(pt(220,1690,'a'));svg().onPointerup(pt(220,1690));await tick()
    expect(calls.at(-1).params.ids).toEqual(['a'])
    svg().onKeydown({key:'ArrowRight',shiftKey:true,preventDefault(){}});await tick()
    expect(calls.at(-1).params.operations).toEqual([{type:'move',id:'a',dx:10,dy:0}])
  } finally {app.unmount();vi.unstubAllGlobals()}
})
