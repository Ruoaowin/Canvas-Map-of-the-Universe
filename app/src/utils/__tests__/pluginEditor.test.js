import { expect, it, vi } from 'vitest'
import { createRenderer, reactive } from 'vue'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { compileScript, parse } from '@vue/compiler-sfc'

// Vitest's unit config does not transform Vue files. Compile the local SFCs
// with the same Vue compiler, and remove the loader before running tests.
const hooks = registerHooks({ load(url, context, next) {
  if (!url.endsWith('.vue')) return next(url,context)
  const { descriptor } = parse(readFileSync(new URL(url),'utf8'),{ filename:url })
  return { format:'module', shortCircuit:true, source:compileScript(descriptor,{id:url,inlineTemplate:true}).content }
} })
let PluginNodeEditor
try { PluginNodeEditor = createRequire(import.meta.url)('../../components/PluginNodeEditor.vue').default }
finally { hooks.deregister() }

// Exercise the actual Vue event handlers without installing a browser DOM.
function mountEditor(props) {
  const element = (tag, text = '') => ({ tag, text, children:[], props:{}, options:[], addEventListener(){}, showModal(){} })
  const body = element('body')
  const renderer = createRenderer({
    createElement:element, createText:text => element('text',text), createComment:() => element('comment'),
    setText:(n,t) => { n.text=t }, setElementText:(n,t) => { n.text=t }, querySelector:() => body,
    insert(child,parent,anchor) {
      const offset=anchor ? parent.children.indexOf(anchor) : parent.children.length
      parent.children.splice(offset,0,child)
      child.parent=parent
    },
    remove(child) { child.parent.children=child.parent.children.filter(v => v !== child) },
    parentNode:c => c.parent, nextSibling:c => c.parent.children[c.parent.children.indexOf(c)+1] || null,
    patchProp(n,key,_,v) { n.props[key]=v }, setScopeId(){},
  })
  const app = renderer.createApp(PluginNodeEditor,props)
  app.mount(element('root'))
  const all = n => [n,...n.children.flatMap(all)]
  const tick = () => new Promise(resolve => setImmediate(resolve))
  return {
    app, tick,
    async click(text) {
      const button=all(body).find(n => n.tag === 'button' && n.text.includes(text))
      expect(button && !button.props.disabled, text).toBe(true)
      button.props.onClick({})
      await tick()
    },
    async load(alt) {
      const images=all(body).filter(n => n.props.alt === alt)
      expect(images.length).toBeGreaterThan(0)
      for(const img of images) img.props.onLoad({target:{ naturalWidth:100,naturalHeight:200 }})
      await tick()
    },
  }
}

it('保存 → 人工确认同一作业 → 使用前一回执启动衍生层', async () => {
  const node=reactive({ id:'n', kind:'plugin', plugin:{ title:'示例', bundleVersion:'1.0', state:{ a:[], b:[] }, assetRefs:['orig'], sourceRefs:['orig'], receiptIds:[], nodeRevision:1 } })
  const descriptor={ bundleVersion:'1.0', editor:{ layers:[{key:'a',kind:'points',max:4,space:'source'},{key:'b',kind:'points',max:4,space:'derived'}] },
    generation:1, tools:[{id:'go',inputSchema:{properties:{options:{properties:{phase:{enum:['a','b']}}}}}}] }
  const jobs=[]
  let paused=false
  const resolvePluginReview=vi.fn(({requestId}) => ({ requestId,ok:true,data:{job:{jobId:'job'}} }))
  vi.stubGlobal('window',{ walangxDesktop:{resolvePluginReview} })
  vi.stubGlobal('fetch',async (_,init) => {
    const {method,requestId,params}=JSON.parse(init.body)
    let data
    switch (method) {
      case 'nodes.restore': data={node,mode:'editable'}; break
      case 'nodes.saveState': node.plugin.state=params.state; data={node}; break
      case 'jobs.start': jobs.push(params); data={jobId:'job'}; break
      case 'jobs.pause': paused=true; data={jobId:'job',state:'paused'}; break
      case 'jobs.resume': paused=false; data={jobId:'job',state:'queued'}; break
      case 'jobs.get':
        if (resolvePluginReview.mock.calls.length === jobs.length) {
          node.plugin.previewRef='img'; node.plugin.receiptIds=['r']; data={jobId:'job',state:'succeeded',receiptId:'r'}
        } else data={jobId:'job',state:paused?'paused':'needs_review',checkpointRef:'checkpoint',reviewId:'review'}
        break
      case 'reviews.get': data={state:'pending',jobId:'job',reviewId:'review',bindingDigest:'d',options:jobs.at(-1).options,
        expiresAt:new Date(Date.now()+60000).toISOString(),annotations:node.plugin.state,subjectRefs:jobs.length===1?['orig']:['orig','img']}; break
      case 'artifacts.receipt': data={bundleVersion:'1.0',artifacts:[{ref:'img',preview:true,role:'preview'}]}; break
      default: throw Error(method)
    }
    return Response.json({ok:true,requestId,data})
  })
  const {app,tick,click,load}=mountEditor({node,descriptor,projectId:'p',revision:1,write:f=>f({})})
  try {
    await tick()
    for (const phase of ['a','b']) {
      if (phase === 'b') await click('预览 · b')
      await load('当前标注图像')
      await click('添加坐标')
      await click('保存节点')
      await click('运行当前命令')
      if (phase === 'a') { await click('暂停'); await click('继续作业') }
      await load('审核绑定图')
      await click('确认并继续')
    }
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({ previousReceiptId:'r',options:{phase:'b'} })
    expect(resolvePluginReview).toHaveBeenCalledTimes(2)
  } finally { app.unmount(); vi.unstubAllGlobals() }
})
