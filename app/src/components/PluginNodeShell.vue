<script setup>
import { pluginPreview } from '../utils/pluginSdk.js'
defineProps({ node: Object, projectId: String, available: Boolean })
defineEmits(['open'])
</script>

<template>
  <section v-if="node.plugin" class="plugin-shell">
    <strong>{{ node.plugin.title || node.plugin.type }}</strong>
    <small>{{ available ? `插件 · ${node.plugin.bundleVersion}` : '插件不可用 · 只读' }}</small>
    <img v-if="projectId && (node.plugin.previewRef || node.plugin.assetRefs?.[0])" draggable="false" loading="lazy"
      :src="pluginPreview(projectId, node.plugin.previewRef || node.plugin.assetRefs[0])" alt="节点预览" />
    <footer>
      <span>{{ node.plugin.ports?.map(p => `${p.direction === 'in' ? '入' : '出'} · ${p.id}`).join(' / ') }}</span>
      <button type="button" @pointerdown.stop @click.stop="$emit('open')">{{ available ? '打开编辑器' : '查看与导出' }}</button>
    </footer>
  </section>
</template>

<style scoped>
.plugin-shell { box-sizing:border-box; width:100%; height:100%; padding:14px; display:flex; flex-direction:column; gap:8px; background:#19202b; color:#f5f7ff; font-size:14px; overflow:auto; overflow-wrap:anywhere }
img { min-height:32px; flex:1; object-fit:contain; pointer-events:none }
footer { display:flex; align-items:center; gap:10px; margin-top:auto }
small,span { color:#c1cedd; font-size:12px }
button { flex:none; background:#c4ebff; color:#102336; padding:8px 12px; border:0; border-radius:8px; margin-left:auto; cursor:pointer }
</style>
