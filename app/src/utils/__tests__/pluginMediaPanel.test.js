import { expect, it, vi } from 'vitest'
import { createRenderer } from 'vue'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'

// Include both <script setup> and the workbench's Options API TaskCard.
const hook = registerHooks({ load(url, context, next) {
  if (!url.endsWith('.vue')) return next(url,context)
  const { descriptor:d } = parse(readFileSync(new URL(url),'utf8'), { filename:url })
  const source = d.scriptSetup ? compileScript(d,{id:url,inlineTemplate:true}).content : [
    compileScript(d,{id:url,genDefaultAs:'component'}).content,
    compileTemplate({id:url,filename:url,source:d.template.content}).code,
    'export default Object.assign(component,{render})',
  ].join('\n')
  return { format:'module', shortCircuit:true, source }
} })
let Panel
try { Panel = createRequire(import.meta.url)('../../components/PluginMediaPanel.vue').default }
finally { hook.deregister() }

function mount(props) {
  const el = (tag,text='') => ({ tag,text,children:[],props:{},options:[],addEventListener(k,fn){ this[k]=fn } })
  const root = el('root')
  const app = createRenderer({
    createElement:el,createText:t=>el('text',t),createComment:()=>el('comment'),
    setText:(e,t)=>{e.text=t},setElementText:(e,t)=>{e.text=t},
    insert(e,p,a) {
      if(e.parent) e.parent.children=e.parent.children.filter(c=>c!==e)
      p.children.splice(a?p.children.indexOf(a):p.children.length,0,e); e.parent=p
    },
    remove(e){e.parent.children=e.parent.children.filter(c=>c!==e)},
    parentNode:e=>e.parent,nextSibling:e=>e.parent.children[e.parent.children.indexOf(e)+1],
    patchProp(e,key,_,value){e.props[key]=value;e[key]=value},setScopeId(){},
  }).createApp(Panel,props)
  app.mount(root)
  const walk = n=>[n,...n.children.flatMap(walk)]
  const all = tag=>walk(root).filter(n=>n.tag===tag)
  const button = text=>all('button').find(n=>n.text.includes(text))
  const tick = ()=>new Promise(r=>setImmediate(r))
  async function click(text) {
    const b=button(text)
    expect(b && !b.disabled,text).toBe(true)
    b.onClick({stopPropagation(){}})
    await tick()
  }
  return {app,all,button,tick,click}
}

it('仅勾选项建卡，逐项确认、轮询、失败重试、视觉核对后经写队列绑定', async () => {
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  let rows=[]
  const items=['a','b','c'].map(key=>({key,title:key,prompt:'prompt'}))
  const calls=[]
  const pluginStudio=vi.fn(({method,params,requestId,revision})=>{
    calls.push([method,params,revision])
    const row=rows.find(r=>r.id===params.id)
    let data
    switch(method){
      case 'media.capabilities': data={items:[{modelId:'m',eligible:true}]}; break
      case 'media.draft': data={items}; break
      case 'media.prepare': rows=params.keys.map(id=>({id,key:id,title:id,latest:true,attempt:1,modelId:'m',metadataRef:'file',assetRef:'original',status:'confirmation_required',estimate:{display:'预计 7 积分'}})); data={items:rows}; break
      case 'media.get': data={items:rows}; break
      case 'media.confirm': row.status='processing';data=row;break
      case 'media.retry': row.status='confirmation_required';row.attempt++;data=row;break
      case 'media.bindOutput': row.status='bound';data={revision:4};break
      default: throw Error(method)
    }
    return {ok:true,requestId,data:structuredClone(data)}
  })
  vi.stubGlobal('window',{walangxDesktop:{pluginStudio}})
  const write=vi.fn(fn=>fn({revision:3}))
  const {app,all,button,tick,click}=mount({context:{bundleVersion:'1',projectId:'p'},receipts:[{bundleVersion:'1',artifacts:[{role:'metadata',ref:'file'}]}],write})
  try {
    expect(calls).toHaveLength(0)
    await click('读取任务单')
    expect(button('创建待确认卡').disabled).toBe(true)
    const select=all('select')[0]
    select.options=[{selected:true,value:'m'}];select.change()
    for(const input of all('input').slice(0,2)){input.checked=true;input.change();await tick()}
    await click('创建待确认卡')
    expect(calls.at(-2).slice(0,2)).toEqual(['media.prepare',{metadataRef:'file',modelId:'m',keys:['a','b']}])
    expect(button('确认生成').disabled).toBe(true)
    expect(all('span').some(n=>n.text==='预计 7 积分')).toBe(true)
    all('img')[0].onLoad();await tick();await click('确认生成')
    expect(rows.map(r=>r.status)).toEqual(['processing','confirmation_required'])
    rows[0].status='failed';await vi.advanceTimersByTimeAsync(2500)
    await click('仅重试此项')
    expect(calls.filter(([m])=>m==='media.confirm')).toHaveLength(1)
    all('img')[0].onLoad();await tick();await click('确认生成')
    Object.assign(rows[0],{status:'reviewing',outputRef:'raw'})
    await vi.advanceTimersByTimeAsync(2500)
    expect(button('确认外观').disabled).toBe(true)
    expect(all('img').some(n=>n.src.endsWith('/p/raw'))).toBe(true)
    all('img').forEach(img=>img.onLoad());await tick()
    expect(button('确认外观').disabled).toBe(true)
    const review=all('input').at(-1);review.checked=true;review.change();await tick()
    await click('确认外观')
    expect(calls.at(-2)).toEqual(['media.bindOutput',{id:'a'},3])
    expect(write).toHaveBeenCalledOnce()
  } finally {app.unmount();vi.useRealTimers();vi.unstubAllGlobals()}
})
