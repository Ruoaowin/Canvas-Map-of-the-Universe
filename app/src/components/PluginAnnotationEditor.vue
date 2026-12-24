<script setup>
import { computed, ref, watch } from 'vue'
const props = defineProps({ src: String, layer: Object, points: Array, readonly: Boolean })
const emit = defineEmits(['change', 'ready'])
const size = ref(null)
const selected = ref(-1)
const zoom = ref(1)
const surfaceWidth=computed(()=>size.value ? `min(${zoom.value*100}%, ${zoom.value*42*size.value.width/size.value.height}vh)` : '100%')
watch(()=>props.readonly,locked=>{ if(locked)zoom.value=1 })
const line = computed(() => props.points.map(p => `${p.x},${p.y}`).join(' '))
function loaded({ target }) {
  size.value = { width: target.naturalWidth, height: target.naturalHeight }
  emit('ready', size.value)
}
function put(index, x, y) {
  if (props.readonly || !size.value || index < 0 || index >= props.layer.max) return
  const next = props.points.slice()
  next[index] = { x: Math.max(0, Math.min(size.value.width, x)), y: Math.max(0, Math.min(size.value.height, y)) }
  emit('change', next)
  selected.value = -1
}
function click(event) {
  const box = event.currentTarget.getBoundingClientRect()
  put(selected.value < 0 ? props.points.length : selected.value,
    Math.round((event.clientX - box.left) * size.value.width / box.width),
    Math.round((event.clientY - box.top) * size.value.height / box.height))
}
</script>

<template>
  <section>
    <label>缩放 {{ Math.round(zoom * 100) }}% <input v-model.number="zoom" type="range" min="0.5" max="4" step="0.25" /></label>
    <button type="button" @click="zoom=1">适应窗口</button>
    <span v-if="size"> {{ size.width }} × {{ size.height }} px</span>
    <div class="viewport">
      <div class="surface" :style="{ width: surfaceWidth }">
        <img :src="src" alt="当前标注图像" draggable="false" @load="loaded" @error="emit('ready', null)" />
        <svg v-if="size" :viewBox="`0 0 ${size.width} ${size.height}`" preserveAspectRatio="none" @click="click">
          <polygon v-if="layer.kind === 'polygon'" :points="line" />
          <polyline v-if="layer.kind === 'polyline'" :points="line" />
          <rect v-if="layer.kind === 'rect' && points.length === 2" :x="Math.min(points[0].x,points[1].x)" :y="Math.min(points[0].y,points[1].y)"
            :width="Math.abs(points[0].x-points[1].x)" :height="Math.abs(points[0].y-points[1].y)" />
        </svg>
        <template v-if="size">
          <b v-for="(p,i) in points" :key="i" :style="{ left: `${100*p.x/size.width}%`, top: `${100*p.y/size.height}%` }">{{ i+1 }}</b>
        </template>
      </div>
    </div>
    <template v-if="size">
      <p v-if="!readonly">{{ selected >= 0 ? `点击图像重新定位第 ${selected+1} 点` : points.length < layer.max ? `点击添加：${layer.labels?.[points.length] || points.length+1}` : '选择点号重新定位，或用方向键微调坐标' }}</p>
      <div v-for="(p,i) in points" :key="i" class="point">
        <button :disabled="readonly" :aria-pressed="selected === i" @click="selected = selected === i ? -1 : i">{{ i+1 }} {{ layer.labels?.[i] }}</button>
        <label v-for="axis in ['x','y']" :key="axis">{{ axis }} <input type="number" min="0" :max="axis === 'x' ? size.width : size.height" :value="p[axis]" :disabled="readonly"
          @change="put(i, axis === 'x' ? Number($event.target.value) : p.x, axis === 'y' ? Number($event.target.value) : p.y)" /></label>
      </div>
      <template v-if="!readonly">
        <button v-if="points.length < layer.max" @click="put(points.length,0,0)">添加坐标</button>
        <button :disabled="!points.length" @click="selected = -1; emit('change', points.slice(0,-1))">移除末点</button>
      </template>
    </template>
  </section>
</template>

<style scoped>
.viewport { overflow:auto; max-height:46vh; background:#0c1017; padding:12px }
.surface { position:relative; margin:auto }
img { width:100%; display:block }
svg { position:absolute; inset:0; width:100%; height:100%; cursor:crosshair; fill:none; stroke:#56eaff; stroke-width:2 }
svg * { vector-effect:non-scaling-stroke }
b { position:absolute; transform:translate(-50%,-50%); background:#081628; color:white; border:2px solid #56eaff; width:20px; line-height:20px; border-radius:50%; text-align:center; pointer-events:none }
.point { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px }
input[type=number] { width:80px }
</style>
