<template>
  <section class="home-cases" aria-labelledby="home-cases-heading">
    <header class="home-cases-head">
      <div class="home-cases-heading">
        <h2 id="home-cases-heading">素材</h2>
        <p>来自提示词库</p>
      </div>
      <button class="home-cases-more" type="button" @click="emit('open-library')">查看全部</button>
    </header>

    <div v-if="loading && !cards.length" class="home-cases-grid" role="status" aria-label="正在加载案例">
      <span
        v-for="n in 8"
        :key="n"
        class="home-cases-skeleton"
        :style="{ aspectRatio: placeholderRatios[(n - 1) % placeholderRatios.length] }"
      ></span>
    </div>

    <div v-else-if="error" class="home-cases-state" role="alert">
      <p>{{ error }}</p>
      <button type="button" @click="reload()">重试</button>
    </div>

    <div v-else-if="!cards.length" class="home-cases-state" role="status">
      <p>提示词库里还没有可用案例。</p>
      <button type="button" @click="emit('open-library')">打开提示词库</button>
    </div>

    <ul v-else class="home-cases-grid" :aria-busy="loading">
      <li v-for="(item, index) in cards" :key="item.id" class="home-cases-item">
        <button
          class="home-cases-card"
          type="button"
          :title="item.title"
          :aria-label="`使用案例 ${item.title}`"
          @click="choose(item)"
        >
          <span class="home-cases-media" :style="{ aspectRatio: item.coverWidth > 0 && item.coverHeight > 0 ? item.coverWidth / item.coverHeight : placeholderRatios[index % placeholderRatios.length] }">
            <img
              v-if="item.coverUrl && !broken.has(item.id)"
              :src="coverSrc(item)"
              alt=""
              loading="lazy"
              decoding="async"
              referrerpolicy="no-referrer"
              @error="markBroken(item.id)"
            />
            <span v-else class="home-cases-fallback">{{ item.title }}</span>
          </span>
          <span class="home-cases-name" aria-hidden="true">{{ item.title }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { isDesktopStudio } from '../utils/desktopStudio.js'

const props = defineProps({
  active: { type: Boolean, default: false },
  source: { type: String, default: '' },
})

const emit = defineEmits(['use', 'open-library'])

const placeholderRatios = ['4 / 3', '3 / 4', '1 / 1', '4 / 3', '3 / 4', '16 / 9']

const cards = ref([])
const loading = ref(false)
const error = ref('')
const broken = ref(new Set())
const loadedFor = ref('')
let fetchSeq = 0
let controller = null

function coverSrc(item) {
  if (isDesktopStudio && item.coverUrl) return '/api/desktop/prompts/cover/' + encodeURIComponent(item.id)
  return item.coverUrl || ''
}

function markBroken(id) {
  broken.value = new Set(broken.value).add(id)
}

function choose(item) {
  emit('use', item)
}

async function load() {
  const seq = ++fetchSeq
  controller?.abort()
  controller = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams()
    if (props.source) params.set('source', props.source)
    const response = await fetch(`/api/desktop/prompts/showcase?${params}`, { signal: controller.signal })
    if (!response.ok) throw new Error(`提示词库读取失败 (${response.status})`)
    const data = await response.json()
    if (seq !== fetchSeq) return
    cards.value = Array.isArray(data?.items) ? data.items : []
    broken.value = new Set()
    loadedFor.value = props.source
  } catch (reason) {
    if (seq !== fetchSeq || reason?.name === 'AbortError') return
    error.value = reason instanceof Error ? reason.message : '案例加载失败'
    cards.value = []
  } finally {
    if (seq === fetchSeq) loading.value = false
  }
}

function reload() {
  load()
}

watch(
  () => [props.active, props.source],
  ([active, source]) => {
    if (!active) return
    if (loadedFor.value === source && cards.value.length) return
    load()
  },
  { immediate: true },
)
onBeforeUnmount(() => controller?.abort())
</script>

<style scoped>
.home-cases {
  --hc-text: var(--ui-text, #f2f3f5);
  --hc-muted: var(--ui-muted, #9aa1ac);
  --hc-line: var(--ui-border, rgba(255, 255, 255, 0.12));
  --hc-tile: var(--ui-surface-sunken, rgba(255, 255, 255, 0.05));
  --hc-tile-hover: color-mix(in srgb, var(--hc-text) 8%, transparent);
  --hc-caption: rgba(8, 10, 14, 0.72);
  container-name: home-cases;
  container-type: inline-size;
  display: grid;
  gap: 14px;
  min-width: 0;
}
.home-cases-head {
  align-items: end;
  display: flex;
  gap: 16px;
  justify-content: space-between;
  min-width: 0;
}
.home-cases-heading {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.home-cases-heading h2 {
  color: var(--hc-text);
  font-size: 15px;
  font-weight: 650;
  line-height: 1.3;
  margin: 0;
}
.home-cases-heading p {
  color: var(--hc-muted);
  font-size: 11px;
  line-height: 1.4;
  margin: 0;
}
.home-cases-more {
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: var(--hc-muted);
  cursor: pointer;
  flex: none;
  font-size: 11px;
  min-height: 26px;
  padding: 0 8px;
}
.home-cases-more:hover {
  background: var(--hc-tile-hover);
  color: var(--hc-text);
}

.home-cases-grid {
  column-count: 4;
  column-gap: 16px;
  list-style: none;
  margin: 0;
  min-width: 0;
  padding: 0;
}
.home-cases-item {
  break-inside: avoid;
  display: block;
  margin: 0 0 16px;
  min-width: 0;
}
.home-cases-item:last-child {
  margin-bottom: 0;
}

.home-cases-card {
  background: var(--hc-tile);
  border: 1px solid transparent;
  border-radius: 8px;
  color: inherit;
  cursor: pointer;
  display: block;
  overflow: hidden;
  padding: 0;
  position: relative;
  width: 100%;
}
.home-cases-card:hover {
  border-color: var(--hc-line);
}
.home-cases-card:focus-visible {
  outline: 2px solid var(--ui-focus, var(--ui-link, #8ab4ff));
  outline-offset: 2px;
}
.home-cases-media {
  display: block;
  min-height: 96px;
  position: relative;
  width: 100%;
}
.home-cases-media img {
  display: block;
  position: absolute;
  inset: 0;
  object-fit: cover;
  height: 100%;
  width: 100%;
}
.home-cases-fallback {
  position: absolute;
  inset: 0;
  align-items: center;
  color: var(--hc-muted);
  display: flex;
  font-size: 11px;
  justify-content: center;
  line-height: 1.5;
  min-height: 96px;
  padding: 14px 12px;
  text-align: center;
  overflow-wrap: anywhere;
}

/* 名称默认只给读屏；指针悬停或键盘聚焦时浮出。 */
.home-cases-name {
  background: linear-gradient(to top, var(--hc-caption), rgba(8, 10, 14, 0));
  bottom: 0;
  color: #fff;
  display: block;
  font-size: 11px;
  left: 0;
  line-height: 1.45;
  opacity: 0;
  overflow: hidden;
  padding: 22px 9px 8px;
  pointer-events: none;
  position: absolute;
  right: 0;
  text-align: left;
  text-overflow: ellipsis;
  transition: opacity 0.16s ease;
  white-space: nowrap;
}
.home-cases-card:hover .home-cases-name,
.home-cases-card:focus-visible .home-cases-name {
  opacity: 1;
}

.home-cases-skeleton {
  animation: home-cases-pulse 1.3s ease-in-out infinite;
  background: var(--hc-tile);
  border-radius: 8px;
  break-inside: avoid;
  display: block;
  margin: 0 0 16px;
  min-height: 96px;
  width: 100%;
}

.home-cases-state {
  align-items: center;
  background: var(--hc-tile);
  border: 1px solid var(--hc-line);
  border-radius: 8px;
  color: var(--hc-muted);
  display: grid;
  gap: 10px;
  justify-items: center;
  padding: 30px 18px;
  text-align: center;
}
.home-cases-state p {
  font-size: 12px;
  line-height: 1.6;
  margin: 0;
}
.home-cases-state button {
  background: transparent;
  border: 1px solid var(--hc-line);
  border-radius: 6px;
  color: var(--hc-text);
  cursor: pointer;
  font-size: 11px;
  min-height: 30px;
  padding: 0 12px;
}
.home-cases-state button:hover {
  background: var(--hc-tile-hover);
}

@keyframes home-cases-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.85;
  }
}

@media (prefers-reduced-motion: reduce) {
  .home-cases-skeleton {
    animation: none;
  }
  .home-cases-name {
    transition: none;
  }
}

html[data-theme="light"] .home-cases,
.home-cases.light {
  --hc-text: #172033;
  --hc-muted: #5b6472;
  --hc-line: rgba(15, 23, 42, 0.12);
  --hc-tile: rgba(15, 23, 42, 0.04);
}

@container home-cases (max-width: 900px) {
  .home-cases-grid {
    column-count: 3;
  }
}
@container home-cases (max-width: 640px) {
  .home-cases-grid {
    column-count: 2;
  }
}
@media (max-width: 760px) {
  .home-cases-grid {
    column-count: 2;
  }
}
</style>
