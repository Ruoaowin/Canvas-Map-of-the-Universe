<script setup>
import {ref,watch} from 'vue'
import {studioRequest} from '../utils/desktopStudio.js'
const props=defineProps({model:String})
const profile=ref({status:'pending'}),count=ref(0),refresh=ref(0)
const labels={pending:'正在匹配',unmatched:'未找到对应档案',ambiguous:'有相似名称，未自动套用',offline:'暂时离线',disabled:'当前环境未开启同步',partial:'基础信息已匹配，详情暂不可用'}
watch([()=>props.model,refresh],([model],_,cleanup)=>{
  let stopped=false,timer,attempts=0
  profile.value={status:'pending'}
  async function load(){
    if(!model?.trim())return
    try{
      const result=await studioRequest('model-profile','POST',{model})
      if(stopped)return
      profile.value=result.profile;count.value=result.registry?.count||0
      if(result.profile.status==='pending'&&++attempts<16)timer=setTimeout(load,1500)
    }catch{if(!stopped)profile.value={status:'offline'}}
  }
  timer=setTimeout(load,350);cleanup(()=>{stopped=true;clearTimeout(timer)})
},{immediate:true})
</script>
<template>
  <details class="archive">
    <summary>WaytoAGI 档案 · {{profile.name||labels[profile.status]}} <small v-if="profile.maker">{{profile.maker}} · {{profile.type}}</small></summary>
    <p v-if="profile.status!=='matched'">{{labels[profile.status]}} {{profile.candidates?.join('、')}}</p>
    <p v-if="profile.video==='video_read'">视频理解依赖 video_read 工具，不等于支持视频直传。</p>
    <p v-if="profile.stale">当前显示上次缓存，待更新。</p>
    <dl><template v-for="(value,key) in profile.parameters" :key="key"><dt>{{key}}</dt><dd>{{value}}</dd></template></dl>
    <details v-for="(table,i) in profile.tables" :key="i"><summary>{{table.header.join(' · ')}}</summary>
      <div class="scroll"><table><thead><tr><th v-for="(h,k) in table.header" :key="k">{{h}}</th></tr></thead><tbody><tr v-for="(row,j) in table.rows" :key="j"><td v-for="(v,k) in row" :key="k">{{v}}</td></tr></tbody></table></div>
    </details>
    <p v-if="profile.url">{{profile.url}}</p>
    <small>目录 {{count}} 项 · {{profile.updatedAt?new Date(profile.updatedAt).toLocaleString():'尚未同步详情'}} · 资料仅供参考，以渠道能力与实际账单为准。</small>
    <button type="button" class="action" @click="refresh++">重新匹配</button>
  </details>
</template>
<style scoped>
.archive{grid-column:1/-1;min-width:0;width:100%;font-size:13px;line-height:1.6;overflow-wrap:anywhere;user-select:text}.archive summary{cursor:pointer;padding:6px 0}.archive dl{display:grid;grid-template-columns:minmax(90px,28%) 1fr;gap:6px 12px}.archive dd{margin:0}.archive small,.archive dt{opacity:.82}.archive button{margin:6px}.scroll{overflow:auto;max-height:230px}td,th{padding:5px 9px;text-align:left;min-width:65px;border-bottom:1px solid color-mix(in srgb,currentColor 18%,transparent)}
</style>
