import test from 'node:test'
import assert from 'node:assert/strict'
import {createRegistry,matchProfile,parseRegistry} from './model-registry.mjs'
import {createModelService} from './models.js'
import {openStore} from './store.js'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const page=data=>`<script>self.__next_f.push([1,${JSON.stringify(data)}])</script>`
const row={slug:'gpt63-astra',name:'GPT-6.3 Astra',maker:'OpenAI',type:'llm',releasedAt:'2026-12-12'}
const directory=page(JSON.stringify([row,{...row,slug:'nano-banana-pro',name:'Nano Banana Pro',maker:'Google',type:'image'}]))
const details=page('# GPT-6.3 Astra：WaytoAGI 模型档案\n- 档案：https://www.waytoagi.com/p/model-archive/gpt63-astra\n- 价格：输入 $8')+'<div class="td th">项目</div><div class="td th">数值</div><div class="td">上下文窗口</div><div class="td">1,050,000 token</div><div class="td">输入模态</div><div class="td">文字（视频通过 video_read 工具）</div>'
test('unique model, aliases, ambiguity and unknown names',()=>{
 const list=parseRegistry(directory)
 assert.equal(matchProfile(list,'openai/gpt-6.3-astra').slug,row.slug)
 assert.equal(matchProfile(list,'gemini-3-pro-image-preview').slug,'nano-banana-pro')
 assert.equal(matchProfile(list,'gpt-6.3-astra-mini').status,'unmatched')
 assert.equal(matchProfile([...list,{...row,slug:'other'}],row.name).status,'ambiguous')
 assert.throws(()=>parseRegistry('login required'))
})
test('可灵 4.5 与目录的英文短名和中文预览名称一致，版本和类型不可混淆',()=>{
 const k={slug:'kling45-preview',name:'可灵视频 4.5 Preview',type:'video',maker:'快手'}
 for(const name of ['kling-4.5','Kling-v4-5','kling-4.5-preview','可灵视频 4.5 Preview','kuaishou/kling-4.5'])assert.equal(matchProfile([k],name).slug,k.slug)
 for(const name of ['kling-4.50','kling-4.5-pro','kling-image-4.5','kling-4.0'])assert.notEqual(matchProfile([k],name).status,'matched')
})
test('save/import auto-match, no provider egress, cache and offline retention',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'studio-archive-')),store=openStore(dir),urls=[]
 let now=2000000000,offline=false
 const registry=createRegistry({store,now:()=>now,load:async url=>{urls.push(url);if(offline)throw Error();return url.endsWith('releases')?directory:details}})
 t.after(async()=>{await registry.close();store.close();rmSync(dir,{recursive:true,force:true})})
 const models=createModelService({store,registry,getPlatformCatalog:async()=>({models:[]}),credentials:{delete(){}}})
 const group={protocol:'openai',name:'private',baseUrl:'https://private.invalid',models:[{id:'demo',model:'gpt-6.3-astra',label:'用户命名',adapter:'chat_completions',capabilities:['agent']}]}
 await models.save('main',group);await registry.schedule([])
 assert.deepEqual(urls.map(s=>s.split('/').pop()),['releases',row.slug]);const profile=registry.lookup(row.name)
 assert.equal(profile.contextWindow,1050000);assert.equal(profile.video,'video_read');assert.equal(profile.referencePrice,'输入 $8')
 const model=(await models.catalog()).models[0];assert.equal(model.label,'用户命名');assert.deepEqual(model.desktopFeatures,['agent']);assert.equal(model.contextWindow,1050000)
 await models.importChannels({format:'walangx-studio-channels',version:1,channels:[{name:'other',baseUrl:group.baseUrl,groups:[{...group,models:[{...group.models[0],model:'private-unknown'}]}]}]})
 await registry.schedule([]);assert.equal(urls.length,2);assert(!urls.some(url=>url.includes('private')))
 now+=8*86400000;offline=true;await registry.schedule([row.name]);assert.equal(registry.lookup(row.name).stale,true);assert.equal(registry.lookup(row.name).video,'video_read')
})
