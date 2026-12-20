<template>
  <div class="message-images" aria-label="图片附件">
    <button v-for="entry in images" :key="entry.rowKey" type="button"
      class="message-image" :draggable="true" :data-message-image="entry.index"
      :data-original-unavailable="isMissing(entry) || undefined"
      :aria-label="isMissing(entry) ? `${agentImageDisplayLabel(entry)} · 原件失效` : `查看原图 ${agentImageDisplayLabel(entry)}；按 Shift+Enter 添加到输入框`"
      :title="isMissing(entry) ? `${agentImageDisplayLabel(entry)} · 原件失效` : `${agentImageDisplayLabel(entry)} · 点击原图 · 拖到输入框复用`"
      @pointerdown.stop="suppressClick = false" @mousedown.stop
      @dragstart.stop="start($event,entry)" @dragend.stop="endChatImageDrag"
      @click.stop="open($event,entry.index)" @keydown.shift.enter.stop.prevent="emit('attach',entry.index)">
      <img v-if="thumbnail(entry.file) && !broken.has(entry.rowKey)" :src="thumbnail(entry.file)" draggable="false" alt="" @error="broken.add(entry.rowKey)" />
      <span v-else class="message-image-fallback">图片</span>
      <small>{{ agentImageDisplayLabel(entry) }}</small>
      <strong v-if="isMissing(entry)" class="message-image-unavailable">原件失效</strong>
    </button>
  </div>
</template>

<script setup>
import { computed, reactive } from 'vue'
import { agentImageDisplayLabel, agentImageId, agentMessageImageEntries, agentThumbnailUrl } from '../../shared/agent-image-context.js'
import { beginChatImageDrag, endChatImageDrag } from '../utils/chat-image-drag.js'

const props = defineProps({ message: {type:Object,required:true}, scope: {type:Object,required:true}, originalUnavailable:Function })
const emit = defineEmits(['open','attach'])
const broken = reactive(new Set())
const images = computed(() => agentMessageImageEntries(props.message.files,props.message.id).map(entry => {
  const file = props.message.files[entry.index]
  return { ...entry, file, rowKey:JSON.stringify([entry.key,file.attachmentId || entry.index]) }
}))
const isMissing = entry => props.originalUnavailable?.(entry.key) === true
let suppressClick = false
function thumbnail(file) {
  const id = agentImageId(file)
  if (id) return agentThumbnailUrl(id)
  const url = String(file.previewUrl || '')
  return /^\/api\/canvas\/images\/[A-Za-z0-9_-]{1,128}\/(?:preview|thumbnail)$/.test(url) ? url : ''
}
function start(event,entry) {
  suppressClick = beginChatImageDrag(event,{...props.scope,messageId:props.message.id,index:entry.index,entryKey:entry.key})
  if (!suppressClick) event.preventDefault()
}
function open(event,index) {
  if (suppressClick && event.detail) { suppressClick = false; return }
  emit('open',index,event.currentTarget)
}
</script>

<style scoped>
.message-images { display:flex; flex-wrap:wrap; gap:7px; margin-block:5px; }
.message-image { display:grid; gap:3px; padding:4px; text-align:start; box-sizing:border-box; width:82px; border:1px solid color-mix(in srgb,currentColor 20%,transparent); background:color-mix(in srgb,currentColor 6%,transparent); border-radius:7px; color:inherit; cursor:zoom-in; }
.message-image:focus-visible { outline:2px solid var(--ch-accent, currentColor); outline-offset:2px; }
.message-image img,.message-image-fallback { width:100%; height:58px; border-radius:4px; object-fit:cover; }
.message-image-fallback { display:grid; place-items:center; }
.message-image small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.message-image-unavailable { justify-self:start; font-size:11px; padding-inline:4px; border:1px solid currentColor; border-radius:4px; }
</style>
