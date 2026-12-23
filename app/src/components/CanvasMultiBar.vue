<template>
  <CanvasNodeBar
    :kind="groupTitle ? 'group' : 'selection'"
    :label="groupTitle ? '分组节点操作' : '多选节点操作'"
    class="canvas-multi-bar"
    :class="{ show: visible }"
    @pointerdown.stop
    @pointerup.stop
    @wheel.stop
    @dblclick.stop
  >
    <span class="node-bar-caption" :title="summary">{{ summary }}</span>
    <CanvasNodeAction icon="layout" label="整理排版" detail="将所选节点整理为整齐网格" @click.stop="emit('arrange')" />
    <CanvasNodeAction v-if="promptCount > 0" icon="sparkles" label="批量生成" tone="primary" :detail="`${promptCount} 张提示词卡`" @click.stop="emit('generate')" />
    <CanvasNodeAction v-if="imagePromptCount > 0" icon="sliders" label="参数" :detail="`统一配置 ${imagePromptCount} 张图片提示词`" @click.stop="emit('params', $event.currentTarget)" />
    <CanvasNodeAction v-if="imageCount >= 1" icon="wand" :label="describeBusy ? '描述中…' : `AI 描述 ${imageCount} 张`" :detail="describeBilling" :disabled="describeBusy || !describeReady" @click.stop="emit('describe')" />
    <CanvasNodeAction v-if="imageCount >= 1" icon="sliders" label="批量工具" @click.stop="emit('batch-tools')" />
    <CanvasNodeAction v-if="imageCount >= 2" icon="edit" label="融合编辑" detail="在首张图片中编辑所选参考" @click.stop="emit('fuse')" />
    <CanvasNodeAction v-if="imageCount >= 2" icon="merge" label="拼接已选图片" @click.stop="emit('merge')" />
    <CanvasNodeAction v-if="!groupTitle" icon="group" label="打组" detail="将所选节点保存为可复用工作流" @click.stop="emit('group')" />
    <template v-else>
      <CanvasNodeAction icon="play" label="运行工作流" tone="primary" detail="按内部连线顺序运行" @click.stop="emit('run')" />
      <CanvasNodeAction icon="file" label="导出工作流 JSON" @click.stop="emit('export-workflow')" />
      <CanvasNodeAction icon="ungroup" label="解组" detail="解除分组，节点保持原位" @click.stop="emit('ungroup')" />
    </template>
    <CanvasNodeAction icon="frame" label="创建画板" detail="用所选内容创建画板" @click.stop="emit('frame')" />
    <CanvasNodeAction v-if="imageCount" icon="download" label="批量下载图片" @click.stop="emit('download')" />
    <CanvasNodeAction icon="trash" label="删除已选卡片" tone="danger" @click.stop="emit('remove')" />
  </CanvasNodeBar>
</template>

<script setup>
import { computed } from 'vue'
import CanvasNodeBar from './CanvasNodeBar.vue'
import CanvasNodeAction from './CanvasNodeAction.vue'

const props = defineProps({
  visible: { type: Boolean, default: false },
  pickedCount: { type: Number, default: 0 },
  groupTitle: { type: String, default: '' },
  promptCount: { type: Number, default: 0 },
  imagePromptCount: { type: Number, default: 0 },
  infoCount: { type: Number, default: 0 },
  imageCount: { type: Number, default: 0 },
  describeBusy: { type: Boolean, default: false },
  describeReady: { type: Boolean, default: false },
  describeBilling: { type: String, default: '' },
})
const emit = defineEmits(['arrange', 'generate', 'params', 'describe', 'batch-tools', 'fuse', 'merge', 'group', 'run', 'export-workflow', 'ungroup', 'frame', 'download', 'remove'])
const summary = computed(() => [
  `已选 ${props.pickedCount}`, props.groupTitle,
  props.promptCount ? `提示词 ${props.promptCount}` : '', props.infoCount ? `信息 ${props.infoCount}` : '',
].filter(Boolean).join(' · '))
</script>
