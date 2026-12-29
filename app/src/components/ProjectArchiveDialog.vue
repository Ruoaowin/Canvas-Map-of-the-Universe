<script setup>
import {ref,reactive,onMounted} from 'vue'
const props=defineProps({project:Object,busy:Boolean,error:String,theme:String})
const emit=defineEmits(['close','submit'])
const dialog=ref(null)
const choices=[['images','图片数据','图片原件'],['nodes','工作节点','提示词、参数和节点连线'],['videos','视频数据','视频原件，含原音轨'],['positions','节点位置数据','布局、尺寸和画布视角']]
const options=reactive({images:true,nodes:true,videos:true,positions:true})
onMounted(()=>dialog.value.showModal())
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" class="archive-sheet" :class="theme" aria-labelledby="archive-title" @cancel.prevent="!busy&&emit('close')" @pointerdown.stop @click.stop @keydown.stop>
      <form @submit.prevent="!busy&&Object.values(options).some(Boolean)&&emit('submit',{...options})">
        <h2 id="archive-title">导出项目</h2><p>{{project.name}} · ZIP</p>
        <label v-for="[key,label,desc] in choices" :key="key"><input type="checkbox" v-model="options[key]" :disabled="busy"/><span>{{label}}<small>{{desc}}</small></span></label>
        <p>导入时创建新项目。分组和画框需同时勾选工作节点和位置。未选素材可保留空位，插件节点仅留占位。不含对话、账号和运行中的任务。</p>
        <p v-if="error" role="alert">{{error}}</p>
        <footer><button type="button" :disabled="busy" @click="emit('close')">取消</button><button :disabled="busy||!Object.values(options).some(Boolean)">{{busy?'正在导出…':'导出 ZIP'}}</button></footer>
      </form>
    </dialog>
  </Teleport>
</template>
<style scoped>
.archive-sheet{position:fixed;inset:0;margin:auto;width:min(394px,92vw);padding:24px;box-sizing:border-box;border:1px solid #8698b044;border-radius:20px;background:#20252e;color:#f4f7ff;box-shadow:0 20px 70px #0005;font:14px/1.5 system-ui;overflow:auto;max-height:90vh}
.archive-sheet.light{background:#fff;color:#182135}.archive-sheet::backdrop{background:#080f1c80;backdrop-filter:blur(4px)}h2{font-size:19px;margin:0}p,small{display:block;font-size:12px;opacity:.78;overflow-wrap:anywhere}label{display:flex;align-items:center;gap:10px;padding:10px 6px;cursor:pointer;border-bottom:1px solid #8592b026}input{width:17px;height:17px;accent-color:#3574ef}footer{display:flex;justify-content:flex-end;gap:10px;margin-top:18px}button{padding:9px 17px;border:none;background:#8292af22;border-radius:10px;color:inherit;cursor:pointer}button:last-child{background:#245ed3;color:white}button:disabled{opacity:.5;cursor:default}[role=alert]{color:#e67152;opacity:1}
</style>
