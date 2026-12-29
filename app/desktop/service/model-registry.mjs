// Only public archive slugs cross the network boundary. Provider names, URLs,
// credentials, requests, and project data never enter an outbound query.
import {videoDeclaration} from '../../shared/video-model-declarations.js'
const base='https://www.waytoagi.com/p/model-archive/'
const day=86400000
const slugOK=s=>/^[a-z0-9][a-z0-9-]{0,95}$/.test(s)
const plain=s=>s.replace(/<[^>]*>/g,'').replaceAll('&amp;','&').replaceAll('&nbsp;',' ').replace(/\s+/g,' ').trim().slice(0,600)
const normalize=s=>String(s??'').normalize('NFKC').toLowerCase().trim().replace(/[ _-]+/g,'-')
const synonyms=new Map(Object.entries({'gemini-3-pro-image':'nano-banana-pro','gemini-3-pro-image-preview':'nano-banana-pro','gemini-2.5-flash-image':'nano-banana','gemini-nano-banana-3':'nano-banana-3'}))
function flight(html){
  const parts=[]
  for(const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)){
    try{parts.push(JSON.parse(m[1]))}catch{}
  }
  return parts.join('')
}
export function parseRegistry(html){
  const data=flight(html),rows=new Map()
  for(const m of data.matchAll(/"slug":"([a-z0-9-]+)","name":"([^"\\]{1,160})","maker":"([^"\\]{1,120})","type":"([\w-]+)"([^{}]{0,250})/g)){
    const [,slug,name,maker,type,rest]=m
    if(slugOK(slug)&&rows.size<4096)rows.set(slug,{slug,name,maker,type,releasedAt:rest.match(/"releasedAt":"(\d{4}-\d\d-\d\d)"/)?.[1]||null,url:base+slug})
  }
  if(!rows.size)throw Error('REGISTRY_FORMAT')
  return [...rows.values()]
}
export function matchProfile(index,model){
  const key=normalize(model)
  if(!key||key.length>200)return {status:'unmatched'}
  const declared=videoDeclaration(key)
  if(declared){
    const row=index.find(r=>r.slug===declared.slug&&r.type==='video')
    if(row)return {status:'matched',...row}
  }
  const [namespace,local]=key.split('/')
  const name=local&&key.split('/').length===2?local:key
  const hits=index.filter(r=>[normalize(r.name),r.slug].includes(name)||synonyms.get(name)===r.slug)
  const exact=local?hits.filter(r=>normalize(r.maker)===namespace):hits
  if(exact.length===1)return {status:'matched',...exact[0]}
  const compact=s=>s.replace(/[.\s_-]/g,'')
  const choices=hits.length?hits:index.filter(r=>[compact(normalize(r.name)),compact(r.slug)].includes(compact(name)))
  return choices.length?{status:'ambiguous',candidates:choices.slice(0,6).map(r=>r.name)}:{status:'unmatched'}
}
function tokens(s){
  const m=s?.replaceAll(',','').match(/^(\d+(?:\.\d+)?)\s*(万|[KM])?/i)
  return m?Math.round(Number(m[1])*({万:10000,K:1000,M:1000000}[m[2]?.toUpperCase()]||1)):null
}
export function parseProfile(html,row){
  const data=flight(html).replaceAll('\\n','\n'),marker='：WaytoAGI 模型档案',pos=data.indexOf(marker)
  const intro=pos<0?'':data.slice(pos,pos+9000).split(/\n## (?!关键参数)|\n\d+[a-z]*:/)[0]
  const fields=new Map(),tables=[]
  const add=(key,value)=>{if(key&&value&&key.length<=90&&fields.size<100&&!fields.has(key))fields.set(key,value.slice(0,600))}
  for(const line of intro.split('\n')){
    const pair=line.match(/^- (.{1,90}?)：(.+)$/)
    if(pair)add(pair[1],pair[2].replace(/"\}.*/,''))
  }
  const visible=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
  const facts=visible.match(/data-area="facts"[^>]*>\s*<dl>([\s\S]*?)<\/dl>/)?.[1]||''
  for(const m of facts.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g))add(plain(m[1]),plain(m[2]))
  for(const m of visible.matchAll(/<li><span>([^<>]{1,60})：([\s\S]{1,800}?)<\/span><\/li>/g)){
    if(/^(接口|功能|支持的接口|Responses API 里可用的工具|支持格式|输入模态|输出模态|支持的工具)$/.test(m[1]))add(m[1],plain(m[2]))
  }
  const cells=[...visible.matchAll(/<div class="td( th)?">([\s\S]*?)<\/div>/g)].map(m=>({head:!!m[1],text:plain(m[2])}))
  for(let i=0;i<cells.length;){
    if(!cells[i].head){i++;continue}
    const header=[],values=[]
    while(cells[i]?.head)header.push(cells[i++].text)
    while(i<cells.length&&!cells[i].head)values.push(cells[i++].text)
    if(header.length<2||header.length>12||!values.length)continue
    const rows=[]
    for(let n=0;n+header.length<=values.length&&rows.length<48;n+=header.length)rows.push(values.slice(n,n+header.length))
    if(header.length===2&&/项目|参数|规格|属性|能力|功能|指标/.test(header[0])&&!/价格|费用/.test(header[1]))for(const [k,v] of rows)add(k,v)
    if(/价格|收费|输入|输出|档位|费用|计费|美元|尺寸|分辨率|额度|接口|速率|限制|模式|token/i.test(header.join(' '))&&tables.length<12)tables.push({header,rows})
  }
  if(!intro.includes('/model-archive/'+row.slug)&&!visible.includes(`data-agent="${row.slug}"`))throw Error('PROFILE_MISMATCH')
  if(!fields.size&&!tables.length)throw Error('PROFILE_FORMAT')
  const get=(...names)=>names.map(k=>fields.get(k)).find(Boolean)||null
  const input=get('输入模态','输入类型','输入格式','输入'),output=get('输出模态','输出类型','输出格式','输出')
  const tools=get('Responses API 里可用的工具','支持的工具')?.match(/\b[a-z]+(?:_[a-z]+)*\b/g)||[]
  const video=input?.includes('video_read')||tools.includes('video_read')?'video_read':input&&/视频/.test(input)&&!/(不支持|不含|不接受|工具|暂不)/.test(input)?'native':'unknown'
  const levels=get('推理强度','思考等级')?.match(/\b(?:minimal|low|medium|high|xhigh|max)\b/g)||[]
  return {parameters:Object.fromEntries(fields),tables,tools,endpoints:get('接口','支持的接口'),description:get('简介'),referencePrice:get('价格'),officialSource:get('官方来源'),input,output,video,reasoningLevels:[...new Set(levels)],contextWindow:tokens(get('上下文窗口','上下文长度','上下文')),maxInput:tokens(get('最大输入')),maxOutput:tokens(get('最大输出')),knowledgeCutoff:get('知识截止','知识截止日期')}
}
async function download(url,signal){
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),headers:{'User-Agent':'Mozilla/5.0 (compatible; WalangxStudioModelCatalog/1.0)','Accept':'text/html'}})
  if(!response.ok)throw Error('REGISTRY_HTTP_'+response.status)
  let size=0;const chunks=[]
  for await(const chunk of response.body){size+=chunk.length;if(size>5*1024*1024)throw Error('REGISTRY_LIMIT');chunks.push(chunk)}
  return Buffer.concat(chunks).toString('utf8')
}
export function createRegistry({store,load=download,now=Date.now}){
  const read=id=>store.read('waytoagi',id),save=(id,data)=>store.write('waytoagi',id,data)
  const ctrl=new AbortController(),queue=new Set(),cooldown=new Map()
  let index=read('index')||{rows:[],at:0},running=null,retryAt=0,problem=''
  function lookup(model){
    const row=matchProfile(index.rows,model)
    if(!row.slug)return {...row,status:index.rows.length?row.status:problem?'offline':'pending',problem}
    const detail=read('detail:'+row.slug)
    return {...row,...detail,stale:!!detail&&(now()-detail.updatedAt>7*day||now()-index.at>day),status:detail?'matched':cooldown.has(row.slug)?'partial':'pending',problem}
  }
  async function drain(){
    if(!index.rows.length||now()-index.at>day){
      if(now()>=retryAt){
        try{
          const rows=parseRegistry(await load(base+'releases',ctrl.signal))
          if(index.rows.length>20&&rows.length<index.rows.length*.65)throw Error('REGISTRY_PARTIAL')
          const next={rows,at:now()};save('index',next);index=next;problem=''
        }catch{problem='目录暂不可用';retryAt=now()+600000}
      }
    }
    while(queue.size&&!ctrl.signal.aborted){
      const model=queue.values().next().value;queue.delete(model)
      const row=matchProfile(index.rows,model)
      if(!row.slug||!slugOK(row.slug)||cooldown.get(row.slug)>now())continue
      const cached=read('detail:'+row.slug)
      if(cached&&now()-cached.updatedAt<7*day)continue
      try{
        const info=parseProfile(await load(base+row.slug,ctrl.signal),row)
        save('detail:'+row.slug,{...info,updatedAt:now()});cooldown.delete(row.slug)
      }catch{cooldown.set(row.slug,now()+600000)}
    }
  }
  function schedule(names){
    if(ctrl.signal.aborted)return
    for(const name of names)if(typeof name==='string'&&name&&queue.size<4096)queue.add(name)
    if(!running&&queue.size)running=Promise.resolve().then(drain).catch(()=>{queue.clear();problem='档案同步失败'}).finally(()=>{running=null;if(queue.size)schedule([])})
    return running
  }
  return {lookup,schedule,match:name=>matchProfile(index.rows,name),stats:()=>({count:index.rows.length,updatedAt:index.at,problem}),async close(){ctrl.abort();await running}}
}
