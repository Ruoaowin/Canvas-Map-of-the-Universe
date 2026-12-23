<script setup>
import {computed,onMounted,onBeforeUnmount,ref} from 'vue'
const props=defineProps({restart:Boolean,step:{type:Number,required:true}})
const stages=computed(()=>props.restart ? ['正在保存画布与对话','正在准备版本交接','正在重启工作台'] : ['正在初始化工作区','正在恢复本机会话','正在载入项目与画布','正在准备工作台界面'])
const visible=ref(false),seconds=ref(0)
let delay,tick
onMounted(()=>{
  const start=performance.now()
  delay=setTimeout(()=>{visible.value=true},props.restart?0:420)
  tick=setInterval(()=>{seconds.value=Math.floor((performance.now()-start)/1000)},1000)
})
onBeforeUnmount(()=>{clearInterval(tick);clearTimeout(delay)})
</script>
<template>
  <Teleport to="body">
    <div v-if="visible" class="boot-note" :class="{restart}" data-sound-ignore>
      <div class="boot-row"><i aria-hidden="true"/><span role="status">{{ stages[step-1] }}…</span><small>{{ seconds }} 秒</small></div>
      <div class="boot-track" role="progressbar" aria-label="当前启动阶段" :aria-valuetext="stages[step-1]" :aria-valuenow="step" aria-valuemin="1" :aria-valuemax="stages.length">
        <b v-for="(_,i) in stages" :key="i" :class="{passed:i+1<step,now:i+1===step}"/>
      </div>
      <div v-if="seconds>=12" class="slow">此阶段耗时较长，请稍候。</div>
    </div>
  </Teleport>
</template>
<style scoped>
.boot-note{position:fixed;z-index:2147483646;left:50%;bottom:7vh;transform:translateX(-50%);width:min(344px,90vw);padding:15px 19px;box-sizing:border-box;pointer-events:none;background:rgba(30,16,34,.94);border:1px solid #ffc6d339;border-radius:16px;color:#fff3f5;font:14px/1.5 'Microsoft YaHei',sans-serif;box-shadow:0 8px 36px #13081f38}
.boot-note.restart{bottom:50%;transform:translate(-50%,50%)}
.boot-row,.boot-track{display:flex;align-items:center;gap:10px}
.boot-row i{width:7px;height:7px;border-radius:50%;background:#ffc2d1;box-shadow:0 0 10px #fc7599;animation:glow 1.4s ease-in-out infinite alternate}
.boot-row small{margin-left:auto;color:#e9cfdf;font-variant-numeric:tabular-nums}
.boot-track{gap:5px;margin-top:12px}.boot-track b{flex:1;height:4px;background:#594157;overflow:hidden;border-radius:4px}
.boot-track .passed{background:#e7a1be}.now::after{content:'';display:block;background:linear-gradient(90deg,transparent,#ffe8cf,transparent);height:100%;animation:travel 1.35s ease-in-out infinite}
.slow{color:#e9cfdf;font-size:12px;margin-top:9px}
@keyframes travel{from{transform:translateX(-95%)}to{transform:translateX(95%)}}
@keyframes glow{from{opacity:.5}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.boot-row i,.now::after{animation:none}}
</style>
