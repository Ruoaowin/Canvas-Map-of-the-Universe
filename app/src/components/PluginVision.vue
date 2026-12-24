<script setup>
import {computed,ref} from 'vue'
import {pluginCall,pluginPreview} from '../utils/pluginSdk.js'
const props=defineProps({context:Object})
const busy=ref(false),error=ref(''),models=ref([]),assets=ref([]),modelId=ref(''),role=ref('observer'),sourceType=ref('photo'),selected=ref({}),card=ref(null)
const labels={original:'原图',standard:'标准成果',candidate:'候选图',detail:'局部截图'}
const kinds=computed(()=>role.value==='observer'?['original']:Object.keys(labels))
async function call(name,params={}){
  const requestId=crypto.randomUUID()
  const reply=await window.walangxDesktop.pluginStudio({...props.context,requestId,apiVersion:'1.0',method:'vision.'+name,params})
  if(!reply.ok||reply.requestId!==requestId)throw Error(reply.error?.code||'视觉服务不可用')
  return reply.data
}
async function run(action){
  if(busy.value)return
  busy.value=true;error.value=''
  try{
    if(action==='load'){
      models.value=(await call('capabilities')).models
      const {node}=await pluginCall('project.readSnapshot',{},props.context)
      const rows=[]
      for(const assetRef of node.plugin.assetRefs){
        const item=await pluginCall('assets.resolve',{assetRef},props.context)
        if(item.mime.startsWith('image/'))rows.push(item)
      }
      assets.value=rows;selected.value.original=node.plugin.assetRefs[0]
    }else if(action==='prepare'){
      const {selection,baseRevision,inputDigest,nodeRevision}=await pluginCall('project.readSnapshot',{},props.context)
      if(!selection.selectedIds.length)throw Error('请在对象面板选择需要核验的对象')
      const images=kinds.value.map(kind=>{
        const asset=assets.value.find(i=>i.assetRef===selected.value[kind]);if(!asset)throw Error('请补齐'+labels[kind])
        return {kind,assetRef:asset.assetRef,sha256:asset.sha256}
      })
      card.value=await call('prepare',{images,modelId:modelId.value,role:role.value,sourceType:sourceType.value,objectIds:selection.selectedIds,baseRevision,nodeRevision,inputDigest})
    }else card.value=await call(action,{id:card.value.id})
  }catch(e){error.value=e.message}finally{busy.value=false}
}
</script>
<template>
 <details @toggle="$event.target.open && run('load')"><summary>独立视觉分析与复审</summary>
  <p v-if="error" role="alert">{{error}}</p>
  <fieldset :disabled="busy">
   <template v-if="!card">
    <label>角色<select v-model="role"><option value="observer">观察员</option><option value="reviewer">独立复核员</option></select></label>
    <label>依据<select v-model="sourceType"><option value="photo">实拍 · 仅观察</option><option value="original">标准原件</option></select></label>
    <label>模型<select v-model="modelId"><option value="">请选择视觉模型</option><option v-for="m in models" :key="m.modelId" :value="m.modelId" :disabled="m.maxReferenceImages<kinds.length">{{m.label}} · 最多 {{m.maxReferenceImages}} 张</option></select></label>
    <p v-if="!models.length&&!busy">暂无通过能力核验的视觉渠道。</p>
    <div v-for="k in kinds" :key="k"><label>{{labels[k]}}<select v-model="selected[k]" :disabled="k==='original'"><option v-for="a in assets" :key="a.assetRef" :value="a.assetRef">{{a.width}} × {{a.height}} · {{a.assetRef}}</option></select></label><img v-if="selected[k]" :src="pluginPreview(context.projectId,selected[k])" :alt="labels[k]"/></div>
    <button :disabled="!modelId" @click="run('prepare')">核对选区与费用</button>
   </template>
   <template v-else>
    <p>{{card.model}} · {{card.estimate.display}} · {{card.status}}</p><p>{{card.purpose}}</p>
    <p>对象：{{card.objectIds.join('、')}}</p>
    <img v-for="i in card.images" :key="i.kind" :src="pluginPreview(context.projectId,i.assetRef)" :alt="labels[i.kind]"/>
    <template v-if="card.status==='confirmation_required'"><button @click="run('confirm')">确认本次外发与费用</button><button @click="run('reject')">拒绝</button></template>
    <button @click="run('get')">查询原单</button><button v-if="!['running','unknown','confirmation_required'].includes(card.status)" @click="card=null">新建检查</button>
    <pre>{{card.result||card.code}}</pre>
   </template>
  </fieldset>
 </details>
</template>
<style scoped>
details{padding:10px 0}fieldset{border:0;min-width:0}summary,button{cursor:pointer}button,select{color:inherit;background:#27374a;border:1px solid #54657a;border-radius:6px;margin:5px;padding:6px;max-width:90%}img{width:96px;height:96px;object-fit:contain;vertical-align:middle}pre{white-space:pre-wrap;overflow-wrap:anywhere}
</style>
