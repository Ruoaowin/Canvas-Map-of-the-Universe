<template>
  <div v-if="snapshot" class="media-model-picker" :aria-busy="busy">
    <div v-for="group in snapshot.groups" :key="group.key" class="media-model-group">
      <span class="media-model-label">{{ groupLabel(group) }} · {{ group.taskCount }} 项</span>
      <span v-if="group.candidates.length===1" class="media-model-only" :title="group.candidates[0].billing?.display">{{ group.candidates[0].modelName }}<small v-if="group.candidates[0].provider"> · {{ group.candidates[0].provider }}</small></span>
      <select v-else :value="selected(group)" :disabled="busy || readOnly" :aria-label="`${groupLabel(group)}模型`" @change="change(group,$event.target.value)">
        <option v-for="candidate in group.candidates" :key="candidate.ref" :value="candidate.ref">{{ candidate.label }} · {{ candidate.provider }} · {{ candidate.modelName }} · {{ candidate.billing?.display || '价格未知' }}</option>
      </select>
      <small v-if="group.candidates.length>1" class="media-model-price">{{ selectedCandidate(group)?.billing?.display || '价格未知' }}<template v-if="selectedCandidate(group)?.limits?.ratios?.length"> · 比例 {{ selectedCandidate(group).limits.ratios.join(' / ') }}</template></small>
    </div>
    <p v-if="error" class="media-model-error" role="alert">{{ error }}</p>
  </div>
</template>
<script setup>
import { onMounted, ref, watch } from 'vue'
const props=defineProps({planId:{type:String,required:true},api:{type:Function,required:true},revision:{type:Number,default:undefined},readOnly:Boolean})
const emit=defineEmits(['updated'])
const snapshot=ref(null),busy=ref(false),error=ref('')
const groupLabel=group=>group.features.map(name=>({ 'text-to-image':'文生图','image-to-image':'图生图','image-compose':'图片融合','masked-edit':'局部编辑','text-to-video':'文生视频','image-to-video':'图生视频','reference-to-video':'参考生视频' }[name]||name)).join(' / ')
const selected=group=>group.selectedRef||group.candidates[0]?.ref||''
const selectedCandidate=group=>group.candidates.find(item=>item.ref===selected(group))
async function load(){if(!props.planId)return;busy.value=true;error.value='';try{const result=await props.api('GET',`/api/desktop/generation-plans/${encodeURIComponent(props.planId)}/models`);snapshot.value=result}catch(reason){error.value=reason.message||'模型候选加载失败'}finally{busy.value=false}}
async function change(group,ref){if(busy.value)return;busy.value=true;error.value='';try{const result=await props.api('PUT',`/api/desktop/generation-plans/${encodeURIComponent(props.planId)}/model-selection`,{revision:props.revision??snapshot.value?.revision??0,snapshotId:snapshot.value.snapshotId,candidateRef:ref,groupKey:group.key});snapshot.value={...snapshot.value,revision:result.revision,groups:result.groups};emit('updated',result)}catch(reason){error.value=reason.message||'模型切换失败';if(reason.status===409){try{const latest=await props.api('GET',`/api/desktop/generation-plans/${encodeURIComponent(props.planId)}/models`);snapshot.value=latest}catch{}}}finally{busy.value=false}}
watch(()=>props.planId,()=>void load());onMounted(()=>void load())
</script>
<style scoped>
.media-model-picker{display:grid;gap:6px;margin:8px 0;padding:8px 10px;border:1px solid var(--border,#9d9dab55);border-radius:9px;background:color-mix(in srgb,currentColor 3%,transparent);font-size:.82em}
.media-model-group{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}.media-model-label{flex:none;color:var(--muted,#9d9dab)}.media-model-only{font-weight:600}.media-model-only small,.media-model-price{color:var(--muted,#9d9dab);font-weight:400}.media-model-group select{max-width:100%;min-width:0;padding:4px 8px;border:1px solid var(--border,#9d9dab66);border-radius:7px;background:var(--card,#252833);color:inherit;font:inherit}.media-model-error{margin:0;color:var(--danger,#e87878)}
</style>
