<template>
  <div v-if="task" class="agent-image-context" aria-label="当前任务参考图">
    <span>上个待澄清任务的原图：</span>
    <button v-for="entry in task.entries" :key="entry.key" type="button" :disabled="mode === 'new'"
      :data-original-unavailable="isMissing(entry) || undefined"
      :aria-label="`${omit.includes(entry.key) ? '恢复' : '不再使用'} ${agentImageDisplayLabel(entry)}${isMissing(entry) ? ' · 原件失效' : ''}`"
      :aria-pressed="!omit.includes(entry.key)" @click="emit('omit',entry.key)">
      {{ omit.includes(entry.key) ? '恢复' : '×' }} {{ agentImageDisplayLabel(entry) }}
      <strong v-if="isMissing(entry)" class="original-unavailable">原件失效</strong>
    </button>
    <button type="button" :aria-pressed="mode === 'continue'" @click="emit('mode',mode === 'continue' ? '' : 'continue')">续接任务</button>
    <button type="button" :aria-pressed="mode === 'new'" @click="emit('mode',mode === 'new' ? '' : 'new')">新任务</button>
    <small v-if="hasExplicit">续接时追加新附件；替换请先移除旧引用。新任务只用本次提交的附件。</small>
    <small v-else>简短的续接语句可沿用原图；其他补充可点「续接任务」。</small>
  </div>
</template>
<script setup>
import { agentImageDisplayLabel } from '../../shared/agent-image-context.js'
const props = defineProps({task:Object,mode:String,omit:{type:Array,default:()=>[]},hasExplicit:Boolean,originalUnavailable:Function})
const emit=defineEmits(['mode','omit'])
const isMissing = entry => !entry.assetId || props.originalUnavailable?.(entry.key) === true
</script>
<style scoped>
.agent-image-context { display:flex; align-items:center; flex-wrap:wrap; gap:5px; margin-block:5px; font-size:12px; color:inherit; }
.agent-image-context button { background:transparent; border:1px solid color-mix(in srgb,currentColor 25%,transparent); color:inherit; padding:3px 7px; border-radius:7px; cursor:pointer; }
.agent-image-context button[aria-pressed=true] { background:color-mix(in srgb,currentColor 12%,transparent); }
.agent-image-context button:focus-visible { outline:2px solid var(--ch-accent,currentColor); outline-offset:1px; }
.agent-image-context button:disabled,.agent-image-context small { opacity:.7; }
.original-unavailable { display:inline-block; margin-inline-start:4px; padding-inline:4px; border:1px solid currentColor; border-radius:4px; }
</style>
