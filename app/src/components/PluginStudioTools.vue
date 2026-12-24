<script setup>
import {computed,onUnmounted,ref} from 'vue'
import {pluginCall,pluginPreview} from '../utils/pluginSdk.js'
const props=defineProps({context:Object,plugin:Object,descriptor:Object,layer:Object,editable:Boolean,write:Function})
const emit=defineEmits(['saved'])
const rows=ref([]),files=ref([]),choices=ref([]),busy=ref(false),error=ref(''),proposal=ref(null),url=ref(''),attachmentRefs=ref([])
const policyId=ref(''),processVersion=ref(''),receipt=ref(null),format=ref('psd'),ppi=ref(300),documentJob=ref(null),size=ref(null)
const root=ref(null)
const connector=computed(()=>props.descriptor?.grants?.includes('connector.photoshop'))
const source=computed(()=>props.plugin.sourceRefs?.[0]||props.plugin.assetRefs[0])
const selected=computed(()=>rows.value.filter(x=>x.use))
const key=computed(()=>`plugin-job:${props.context.projectId}:${props.context.nodeId}`)
const dirty=computed(()=>JSON.stringify(selected.value.map(x=>x.assetId))!==JSON.stringify(props.plugin.sourceRefs||[source.value])||selected.value.some(x=>x.role!==x.initialRole))
async function call(method,params={},ctx={}){
  const r=await window.walangxDesktop.pluginStudio({apiVersion:'1.0',requestId:crypto.randomUUID(),...props.context,...ctx,method,params:JSON.parse(JSON.stringify(params))})
  if(!r?.ok)throw Error(r?.error?.code||r?.error||'操作失败')
  return r.data
}
async function run(fn){if(busy.value)return;busy.value=true;error.value='';try{await fn()}catch(e){error.value=e.message}finally{busy.value=false}}
function release(){if(url.value)URL.revokeObjectURL(url.value);url.value=''}
onUnmounted(release)
async function history(){files.value=(await call('attachments.list')).items}
async function load(){
  await history()
  if(!props.editable)return
  const candidates=(await call('assets.candidates')).items
  const refs=props.plugin.sourceRefs||[source.value]
  rows.value=[...new Set([...refs,...candidates.map(x=>x.assetId)])].filter(Boolean).map((assetId,i)=>{
    const role=props.plugin.bindings?.find(x=>x.assetRef===assetId)?.role||(i?'reference':'source')
    return {assetId,role,initialRole:role,use:refs.includes(assetId),id:'layer-'+i,dx:0,dy:0,approved:false,locked:false}
  })
  if(source.value)size.value=await pluginCall('assets.resolve',{assetRef:source.value},props.context)
  const id=localStorage.getItem(key.value)
  if(id&&connector.value)documentJob.value=await call('documents.get',{requestId:id})
}
async function save(){
  const bindings=selected.value.map(({role,assetId})=>({role,assetId}))
  const {selectionRef}=await pluginCall('assets.bindSelection',{bindings},props.context)
  const state={...props.plugin.state}
  for(const layer of props.descriptor.editor.layers||[])if(layer.space==='derived')state[layer.key]=[]
  if(!window.confirm('重新绑定会清空衍生标注并使旧审核失效，保留历史产物。继续？'))return
  await props.write(project=>pluginCall('nodes.saveState',{selectionRef,state,stateVersion:props.plugin.stateVersion,expectedNodeRevision:props.plugin.nodeRevision},{...props.context,...project}))
  emit('saved');proposal.value=null;release();await load()
}
async function show(name){
  const {bytes}=await call('images.preview',{reviewId:proposal.value.reviewId,name})
  release();url.value=URL.createObjectURL(new Blob([bytes],{type:'image/png'}))
}
async function prepare(id){
  const layers=selected.value.filter(x=>x.role==='layer')
  const list=id==='image.composeLayers'&&layers.length?layers:selected.value.filter(x=>!['mask','ignore'].includes(x.role))
  const mask=selected.value.find(x=>['mask','ignore'].includes(x.role))?.assetId
  const args=id==='image.detectBounds'?{assetRef:source.value,maskRef:mask}:id==='image.compare'?{beforeRef:source.value,afterRef:list[1]?.assetId,ignoreRef:mask}:
    {layers:list.map(x=>({assetRef:x.assetId,id:x.id,locked:x.locked,dx:x.dx,dy:x.dy})),approvedIds:list.filter(x=>x.approved&&!x.locked).map(x=>x.id)}
  const result=await call('images.prepare',{id,args,version:'1.0.0'})
  proposal.value={...result,layerKey:id==='image.detectBounds'?props.layer?.key:null}
  choices.value=result.files.filter(f=>f.mime==='image/png').map(f=>f.name)
  await show(choices.value[0])
}
async function resolve(decision,importPoints=false){
  const {reviewId,bindingDigest,layerKey}=proposal.value
  const action=project=>call('images.resolve',{reviewId,bindingDigest,decision,layerKey:importPoints?layerKey:undefined},project)
  if(decision==='approve'){await props.write(action);emit('saved')}else await action()
  proposal.value=null;release()
}
async function documentAction(method){
  const requestId=method==='start'?crypto.randomUUID():documentJob.value.requestId
  const params={requestId}
  if(method==='start'){
    Object.assign(params,{width:size.value.width,height:size.value.height,ppi:ppi.value,format:format.value,layers:selected.value.filter(x=>!['mask','ignore'].includes(x.role)).map(x=>({assetRef:x.assetId,name:x.id,group:x.role,x:x.approved&&!x.locked?x.dx:0,y:x.approved&&!x.locked?x.dy:0}))})
    localStorage.setItem(key.value,requestId)
  }
  const result=await call('documents.'+method,params)
  if(method==='collect')await history()
  else if(!result.cancelled)documentJob.value=result
}
async function issue(decision){
  if(decision){const {reviewId,bindingDigest}=receipt.value;const result=await call('delivery.resolve',{reviewId,bindingDigest,decision});if(!result.cancelled)receipt.value=result}
  else receipt.value=await call('delivery.request',{refs:attachmentRefs.value,policyId:policyId.value,processVersion:processVersion.value})
}
</script>
<template>
 <details ref="root" @toggle="root?.open && run(load)"><summary>素材校对与生产附件</summary>
  <p v-if="error" role="alert">{{error}}</p><p v-if="busy">处理中…</p>
  <fieldset :disabled="busy">
   <template v-if="editable && !proposal">
    <p>从项目图片绑定素材，首张为原图。透明图层从底到顶合成。</p>
    <div v-for="(x,i) in rows" :key="x.assetId" class="row">
      <label><input type="checkbox" v-model="x.use" :disabled="!i"/><img loading="lazy" :src="pluginPreview(context.projectId,x.assetId)" alt="素材"/>{{x.id}}</label>
      <select v-model="x.role" :disabled="!i"><option v-for="(name,id) in {source:'原图',reference:'参考',layer:'透明层',ignore:'忽略区',mask:'蒙版'}" :key="id" :value="id">{{name}}</option></select>
      <div v-if="x.use"><label>X<input type="number" v-model.number="x.dx"/></label><label>Y<input type="number" v-model.number="x.dy"/></label>
      <label><input type="checkbox" v-model="x.approved" :disabled="x.locked"/>应用</label><label><input type="checkbox" v-model="x.locked"/>锁定</label></div>
    </div>
    <button v-if="dirty" @click="run(save)">保存绑定</button>
    <template v-else>
      <button v-if="source" @click="run(()=>prepare('image.detectBounds'))">边界建议</button>
      <button v-if="selected.length>=2" @click="run(()=>prepare('image.compare'))">像素差异</button>
      <button v-if="selected.length" @click="run(()=>prepare('image.composeLayers'))">透明层校对</button>
      <details v-if="connector && size"><summary>Photoshop 副本作业</summary>
       <select v-model="format"><option>psd</option><option>tif</option></select><label>PPI<input type="number" v-model.number="ppi"/></label>
       <button :disabled="['running','unknown'].includes(documentJob?.status)" @click="run(()=>documentAction('start'))">新建副本</button>
       <template v-if="documentJob"><p>{{documentJob.status}} · {{documentJob.progress}}% {{documentJob.error}}</p>
       <button @click="run(()=>documentAction('get'))">查询原单</button><button @click="run(()=>documentAction('cancel'))">取消</button>
       <button v-if="documentJob.status==='completed'" @click="run(()=>documentAction('collect'))">收取附件</button></template>
      </details>
    </template>
   </template>
   <template v-if="proposal"><img class="preview" :src="url" alt="待审核图像"/><button v-for="name in choices" :key="name" @click="run(()=>show(name))">{{name}}</button>
   <pre>{{proposal.output}}</pre>
   <button v-if="layer?.space==='source'&&proposal.layerKey===layer.key&&layer.max>=4&&proposal.output.points?.length===4" @click="run(()=>resolve('approve',true))">确认导入四点并保存</button>
   <button @click="run(()=>resolve('approve'))">保存校对结果</button><button @click="run(()=>resolve('reject'))">放弃</button></template>
   <hr/><button v-if="editable" @click="run(async()=>{await call('attachments.import');await history()})">添加 PSD / TIF / PNG / JSON</button>
   <div v-for="f in files" :key="f.ref" class="row"><label><input type="checkbox" v-model="attachmentRefs" :value="f.ref"/>{{f.filename}} · {{f.revoked?'已撤销':f.kind}}</label>
   <button v-if="editable&&!f.revoked" @click="run(async()=>{await call('attachments.revoke',{ref:f.ref});receipt=null;await history()})">撤销引用</button></div>
   <template v-if="attachmentRefs.length"><button @click="run(()=>call('attachments.export',{refs:attachmentRefs}))">独立导出</button>
    <template v-if="editable"><input v-model="policyId" placeholder="工厂策略 ID"/><input v-model="processVersion" placeholder="工艺版本"/><button @click="run(()=>issue())">检查交付资格</button></template></template>
   <pre v-if="receipt">{{receipt}}</pre><template v-if="receipt?.status==='pending'"><button @click="run(()=>issue('approve'))">确认生产</button><button @click="run(()=>issue('reject'))">退回校样</button></template>
  </fieldset>
 </details>
</template>
<style scoped>
details{margin:10px 0}summary{cursor:pointer}fieldset{border:0;padding:4px;min-width:0}.row{border-bottom:1px solid #364458;padding:6px 0}img{width:36px;vertical-align:middle}.preview{width:100%;max-height:300px;object-fit:contain}input,select,button{color:inherit;background:#243448;border:1px solid #52677e;padding:5px;border-radius:5px;margin:3px}button{cursor:pointer}input[type=number]{width:55px}pre{white-space:pre-wrap;overflow:auto;max-height:200px}p[role=alert]{color:#ffb6af}
</style>
