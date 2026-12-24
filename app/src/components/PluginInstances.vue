<script setup>
import {computed,ref,onUnmounted} from 'vue'
import {pluginPreview} from '../utils/pluginSdk.js'
const props=defineProps({context:Object,masters:Array,receipts:Array,write:Function})
const emit=defineEmits(['saved'])
const width=ref(1024),height=ref(1024),rows=ref([]),busy=ref(false),error=ref(''),preview=ref(''),plan=ref(null),replace=ref(false)
const prior=computed(()=>props.receipts.find(r=>r.output?.operator==='image.instances'))
const keys={cx:'中心 X',cy:'中心 Y',scale:'等比倍数',rotation:'旋转 °',z:'层级'}
function add(key,row){rows.value.push({key,cx:width.value/2,cy:height.value/2,scale:1,rotation:0,...row,locked:false,z:rows.value.length,id:crypto.randomUUID(),...(row?.crop?{crop:{...row.crop}}:{})})}
function restore(){const p=prior.value.output;width.value=p.width;height.value=p.height;rows.value=p.instances.map(({name,assetRef,sha256,...r})=>JSON.parse(JSON.stringify(r)));replace.value=true}
function clear(){if(preview.value)URL.revokeObjectURL(preview.value);preview.value='';plan.value=null}
onUnmounted(clear)
async function call(method,params,project){
  const reply=await window.walangxDesktop.pluginStudio({...props.context,...project,apiVersion:'1.0',requestId:crypto.randomUUID(),method:'images.'+method,params:JSON.parse(JSON.stringify(params))})
  if(!reply.ok)throw Error(reply.error?.code||'排版失败');return reply.data
}
async function run(action){
  if(busy.value)return;busy.value=true;error.value=''
  try{
    if(action==='prepare'){
      const result=await call('prepare',{id:'image.instances',version:'1.0.0',args:{width:width.value,height:height.value,instances:rows.value,previousReceiptId:replace.value?prior.value.receiptId:undefined}})
      const {bytes}=await call('preview',{reviewId:result.reviewId,name:'preview.png'})
      preview.value=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));plan.value=result
    }else{
      const {reviewId,bindingDigest}=plan.value
      const resolve=project=>call('resolve',{reviewId,bindingDigest,decision:action},project)
      if(action==='approve'){await props.write(resolve);emit('saved')}else await resolve()
      clear()
    }
  }catch(e){error.value=e.message;clear()}finally{busy.value=false}
}
</script>
<template>
 <details><summary>透明母素材排版 · 本地复制不产生生图费用</summary>
  <p v-if="error" role="alert">{{error}}</p>
  <fieldset :disabled="busy||!!plan">
   <button v-if="prior" @click="restore">载入上次排版并替换未锁定实例</button>
   <label v-if="prior"><input type="checkbox" v-model="replace"/>仅替换一款，保持几何与锁定</label>
   <div><label>宽 <input v-model.number="width" type="number" :disabled="replace"/></label><label>高 <input v-model.number="height" type="number" :disabled="replace"/></label></div>
   <button v-for="m in masters" :key="m.ref" @click="add(m.key)" :disabled="replace||rows.length>=64"><img :src="pluginPreview(context.projectId,m.ref)" alt=""/> ＋ {{m.key}}</button>
   <div v-for="(r,i) in rows" :key="r.id" class="row">
    <b>{{i+1}} · {{r.key}}</b>
    <label v-for="(title,k) in keys" :key="k">{{title}}<input v-model.number="r[k]" type="number" step="any" :disabled="replace||r.locked"/></label>
    <label><input type="checkbox" v-model="r.locked" :disabled="replace"/>锁定</label>
    <button :disabled="replace||rows.length>=64" @click="add(r.key,r)">复制</button><button :disabled="replace||r.locked" @click="rows.splice(i,1)">移除</button>
    <button :disabled="replace||r.locked" @click="r.crop ? delete r.crop : r.crop={x:0,y:0,width:1,height:1}">{{r.crop?'取消裁切':'裁切'}}</button>
    <div v-if="r.crop"><label v-for="k in ['x','y','width','height']" :key="k">{{k}}<input v-model.number="r.crop[k]" type="number" :disabled="replace||r.locked"/></label></div>
   </div>
   <button :disabled="!rows.length" @click="run('prepare')">预览排版</button>
  </fieldset>
  <template v-if="plan"><img class="proof" :src="preview" alt="排版校样"/><button :disabled="busy" @click="run('approve')">确认保存分层与坐标</button><button :disabled="busy" @click="run('reject')">返回调整</button></template>
 </details>
</template>
<style scoped>
details{margin-top:14px}fieldset{border:0;padding:8px 0}button,input{padding:6px;border-radius:6px;background:#243448;color:inherit;border:1px solid #52677e;margin:4px}input[type=number]{width:68px}img{height:44px;background:#888;vertical-align:middle}.proof{display:block;height:auto;max-width:100%;max-height:52vh}.row{padding:6px 0;border-bottom:1px solid #42526a}button,summary{cursor:pointer}p{color:#ffb8ad}
</style>
