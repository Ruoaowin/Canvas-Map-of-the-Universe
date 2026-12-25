<template>
  <Teleport to="body">
    <div v-if="open" class="video-trim-backdrop" :class="theme" @mousedown.self="cancel">
      <section class="video-trim-dialog" role="dialog" aria-modal="true" aria-labelledby="video-trim-title">
        <header class="trim-header">
          <div class="trim-title">
            <span class="trim-title-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8.5 7.5 19 14M8.5 16.5 19 10M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/></svg></span>
            <div><strong id="video-trim-title">剪辑视频片段</strong><span class="trim-meta"><b :title="fileName">{{ fileName }}</b><i>原视频 {{ formatTime(duration) }}</i></span></div>
          </div>
          <button type="button" class="trim-icon-button" title="关闭" aria-label="关闭" :disabled="busy" @click="cancel">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <div class="trim-body">
          <div class="video-trim-preview">
            <video ref="videoRef" :src="previewUrl" preload="metadata" playsinline @loadedmetadata="onMetadata" @timeupdate="onTimeUpdate" @ended="playing = false"></video>
            <span class="preview-tag">选段预览</span>
            <button v-if="!playing" type="button" class="preview-play" title="播放选段" aria-label="播放选段" @click="playSelection">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7V5Z" /></svg>
            </button>
            <div class="preview-status"><i :style="{ width: selectionPlayedPercent + '%' }"></i><span>{{ formatTime(currentTime) }} / {{ formatTime(duration) }}</span></div>
          </div>

          <div class="trim-timeline-wrap">
            <div class="trim-timeline" aria-hidden="true">
              <span class="timeline-selection" :style="selectionStyle"><i class="timeline-handle start"></i><i class="timeline-handle end"></i></span>
              <b :style="playheadStyle"></b>
            </div>
            <div class="timeline-legend"><span>0:00</span><span>已选 {{ formatTime(start) }} – {{ formatTime(start + length) }}</span><span>{{ formatTime(duration) }}</span></div>
          </div>

          <div class="trim-controls">
            <label class="trim-control-card">
              <span><em>选段起点</em><b>{{ formatTime(start) }}</b></span>
              <input v-model.number="start" class="trim-range" :style="{ '--trim-fill': startPercent + '%' }" type="range" min="0" :max="startMax" step="0.1" :disabled="busy" @input="normalizeSelection(true)" />
            </label>
            <label class="trim-control-card">
              <span><em>片段长度</em><b>{{ formatTime(length) }} <small>{{ length.toFixed(1) }} 秒</small></b></span>
              <input v-model.number="length" class="trim-range" :style="{ '--trim-fill': lengthPercent + '%' }" type="range" min="1" :max="lengthMax" step="0.1" :disabled="busy" @input="normalizeSelection(false)" />
            </label>
          </div>

          <div v-if="lengthPresets.length" class="trim-presets" aria-label="快捷片段长度">
            <span>快捷时长</span>
            <button v-for="preset in lengthPresets" :key="preset" type="button" :class="{ active: Math.abs(length - preset) < 0.15 }" :disabled="busy" @click="setLengthPreset(preset)">{{ presetLabel(preset) }}</button>
            <button type="button" :class="{ active: Math.abs(length - Math.min(duration, 180)) < 0.15 }" :disabled="busy" @click="setLengthPreset(Math.min(duration, 180))">最长片段</button>
          </div>

          <div v-if="busy" class="trim-progress" role="status" aria-live="polite">
            <div><span>正在实时剪辑并优化上传码率</span><b>{{ formatTime(progress.elapsed) }} / {{ formatTime(progress.total) }}</b></div>
            <span class="trim-progress-track"><i :style="{ width: progressPercent + '%' }"></i></span>
          </div>
          <p v-if="error" class="trim-error" role="alert">{{ error }}</p>
        </div>

        <footer class="trim-footer">
          <span class="trim-limit-note"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5 3.5 5v4.5c0 4 2.7 6.5 6.5 8 3.8-1.5 6.5-4 6.5-8V5L10 2.5Z"/><path d="m7 10 2 2 4-4"/></svg>最长 3 分钟 · 自动优化清晰度与上传体积</span>
          <div>
            <button type="button" class="secondary" :disabled="busy" @click="cancel">取消</button>
            <button type="button" class="primary" :disabled="busy || !metadataReady" @click="confirm">
              <span v-if="busy" class="button-spinner"></span>
              <svg v-else viewBox="0 0 20 20" aria-hidden="true"><path d="M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 12.5v3h12v-3"/></svg>
              {{ busy ? '剪辑中…' : '剪辑并上传' }}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import {
  finiteVideoDuration,
  normalizeVideoTrimSelection,
  recordVideoElementSegment,
  trimmedVideoFileName,
  VIDEO_UPLOAD_MAX_SECONDS,
} from '../utils/video-trim.js'

const props = defineProps({ theme: { type: String, default: 'dark' } })
const open = ref(false)
const busy = ref(false)
const error = ref('')
const previewUrl = ref('')
const fileName = ref('')
const duration = ref(0)
const start = ref(0)
const length = ref(VIDEO_UPLOAD_MAX_SECONDS)
const currentTime = ref(0)
const playing = ref(false)
const metadataReady = ref(false)
const progress = ref({ elapsed: 0, total: VIDEO_UPLOAD_MAX_SECONDS })
const videoRef = ref(null)
let sourceFile = null
let resolver = null

const startMax = computed(() => Math.max(0, duration.value - 1))
const lengthMax = computed(() => Math.max(1, Math.min(VIDEO_UPLOAD_MAX_SECONDS, duration.value - start.value)))
const startPercent = computed(() => duration.value ? Math.max(0, Math.min(100, start.value / duration.value * 100)) : 0)
const lengthPercent = computed(() => lengthMax.value ? Math.max(0, Math.min(100, length.value / lengthMax.value * 100)) : 0)
const selectionPlayedPercent = computed(() => { const elapsed = Math.max(0, Math.min(length.value, currentTime.value - start.value)); return length.value ? elapsed / length.value * 100 : 0 })
const lengthPresets = computed(() => [15, 30, 60, 180].filter(preset => preset < duration.value - 0.5))
const selectionStyle = computed(() => ({
  left: `${duration.value ? (start.value / duration.value) * 100 : 0}%`,
  width: `${duration.value ? (length.value / duration.value) * 100 : 0}%`,
}))
const playheadStyle = computed(() => ({ left: `${duration.value ? (currentTime.value / duration.value) * 100 : 0}%` }))
const progressPercent = computed(() => Math.min(100, (progress.value.elapsed / Math.max(0.1, progress.value.total)) * 100))
function presetLabel(seconds) { return seconds === 180 ? '3 分钟' : `${seconds} 秒` }
function setLengthPreset(seconds) {
  if (busy.value) return
  length.value = Math.max(1, Math.min(lengthMax.value, Number(seconds) || 1))
  normalizeSelection(true)
  error.value = ''
}

function formatTime(value) {
  const seconds = finiteVideoDuration(value)
  const minutes = Math.floor(seconds / 60)
  const remainder = Math.floor(seconds % 60)
  return `${minutes}:${String(remainder).padStart(2, '0')}`
}

function normalizeSelection(seek) {
  const normalized = normalizeVideoTrimSelection({ duration: duration.value, start: start.value, length: length.value })
  start.value = normalized.start
  length.value = normalized.length
  if (seek && videoRef.value) {
    videoRef.value.pause()
    videoRef.value.currentTime = normalized.start
    currentTime.value = normalized.start
    playing.value = false
  }
}

function onMetadata() {
  duration.value = finiteVideoDuration(videoRef.value?.duration, duration.value)
  metadataReady.value = duration.value > 0
  normalizeSelection(true)
}

function onTimeUpdate() {
  currentTime.value = Number(videoRef.value?.currentTime) || 0
  if (currentTime.value >= start.value + length.value - 0.03) {
    videoRef.value?.pause()
    playing.value = false
    if (videoRef.value) videoRef.value.currentTime = start.value
  }
}

async function playSelection() {
  const video = videoRef.value
  if (!video) return
  error.value = ''
  if (video.currentTime < start.value || video.currentTime >= start.value + length.value - 0.03) video.currentTime = start.value
  try {
    await video.play()
    playing.value = true
    video.addEventListener('pause', () => { playing.value = false }, { once: true })
  } catch {
    error.value = '无法播放预览，请重新选择视频'
  }
}

async function confirm() {
  if (!sourceFile || !videoRef.value || busy.value) return
  busy.value = true
  error.value = ''
  progress.value = { elapsed: 0, total: length.value }
  try {
    const result = await recordVideoElementSegment(videoRef.value, { start: start.value, length: length.value }, {
      onProgress: (value) => { progress.value = value },
    })
    const file = new File([result.blob], trimmedVideoFileName(sourceFile.name, result.mime), {
      type: result.mime,
      lastModified: Date.now(),
    })
    settle({ file, duration: result.duration, start: start.value, originalDuration: duration.value })
  } catch (reason) {
    error.value = reason?.message || '视频剪辑失败，请重试'
    busy.value = false
  }
}

function cleanup() {
  videoRef.value?.pause()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  sourceFile = null
  metadataReady.value = false
  playing.value = false
  busy.value = false
}

function settle(value) {
  const done = resolver
  resolver = null
  open.value = false
  cleanup()
  done?.(value)
}

function cancel() {
  if (!busy.value) settle(null)
}

async function show(file, metadata = {}) {
  if (resolver) settle(null)
  sourceFile = file
  fileName.value = file?.name || '视频'
  duration.value = finiteVideoDuration(metadata.duration)
  start.value = 0
  length.value = Math.min(VIDEO_UPLOAD_MAX_SECONDS, duration.value || VIDEO_UPLOAD_MAX_SECONDS)
  currentTime.value = 0
  progress.value = { elapsed: 0, total: length.value }
  error.value = ''
  previewUrl.value = URL.createObjectURL(file)
  open.value = true
  await nextTick()
  return new Promise((resolve) => { resolver = resolve })
}

onBeforeUnmount(() => {
  if (resolver) resolver(null)
  cleanup()
})

defineExpose({ show })
</script>

<style scoped>
.video-trim-backdrop {
  --trim-bg: #171d29; --trim-card: rgba(255,255,255,.045); --trim-text: #f4f7fc; --trim-muted: #9ba8bd;
  --trim-line: rgba(255,255,255,.105); --trim-accent: #7aa7ff; --trim-accent-2: #5f8df5; --trim-well: #0c111b;
  position: fixed; inset: 0; z-index: 14000; display: grid; place-items: center; padding: 24px;
  background: rgba(4,7,13,.72); backdrop-filter: blur(14px); color: var(--trim-text);
  font-family: "Microsoft YaHei UI","Microsoft YaHei","Segoe UI",system-ui,sans-serif;
}
.video-trim-backdrop.light { --trim-bg:#f8faff; --trim-card:#fff; --trim-text:#192235; --trim-muted:#65738a; --trim-line:rgba(28,44,74,.13); --trim-well:#e9eef8; background:rgba(20,28,44,.32); }
.video-trim-dialog {
  width:min(760px,calc(100vw - 32px)); max-height:calc(100dvh - 32px); overflow:auto; box-sizing:border-box;
  border:1px solid var(--trim-line); border-radius:22px; color:var(--trim-text);
  background:radial-gradient(120% 90% at 85% -10%,rgba(98,143,255,.16),transparent 48%),linear-gradient(155deg,var(--trim-bg),color-mix(in srgb,var(--trim-bg) 88%,#080c15));
  box-shadow:0 32px 90px rgba(0,0,0,.56),0 2px 8px rgba(0,0,0,.25),inset 0 1px 0 rgba(255,255,255,.07);
}
.trim-header { display:flex; align-items:center; justify-content:space-between; gap:18px; padding:20px 24px 18px; border-bottom:1px solid var(--trim-line); }
.trim-title { display:flex; align-items:center; gap:13px; min-width:0; }
.trim-title-icon { width:42px; height:42px; flex:none; display:grid; place-items:center; border-radius:13px; color:#b7d1ff; background:linear-gradient(145deg,rgba(122,167,255,.24),rgba(95,141,245,.08)); border:1px solid rgba(143,180,255,.22); }
.trim-title-icon svg { width:23px; height:23px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
.trim-title > div { min-width:0; display:grid; gap:5px; }
.trim-title strong { font-size:19px; line-height:1.3; font-weight:700; letter-spacing:.01em; }
.trim-meta { display:flex; align-items:center; gap:9px; min-width:0; color:var(--trim-muted); font-size:12px; line-height:1.4; }
.trim-meta b { min-width:0; max-width:340px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:500; }
.trim-meta i { flex:none; font-style:normal; padding:1px 8px; border:1px solid var(--trim-line); border-radius:999px; background:var(--trim-card); }
.trim-icon-button { width:34px; height:34px; flex:none; display:grid; place-items:center; border:1px solid transparent; border-radius:10px; background:transparent; color:var(--trim-muted); cursor:pointer; transition:.15s; }
.trim-icon-button:hover:not(:disabled) { color:var(--trim-text); background:var(--trim-card); border-color:var(--trim-line); }
.trim-icon-button svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; }
.trim-body { display:grid; gap:14px; padding:18px 24px 20px; }
.video-trim-preview { position:relative; aspect-ratio:16/9; max-height:50vh; width:100%; overflow:hidden; border-radius:15px; background:#070a10; border:1px solid rgba(255,255,255,.09); box-shadow:0 14px 34px rgba(0,0,0,.28); }
.video-trim-preview video { width:100%; height:100%; display:block; object-fit:contain; }
.preview-tag { position:absolute; left:12px; top:12px; padding:3px 9px; border-radius:999px; background:rgba(10,15,25,.62); border:1px solid rgba(255,255,255,.12); color:#dbe7fb; font-size:10.5px; line-height:1.4; backdrop-filter:blur(8px); }
.preview-play { position:absolute; left:50%; top:50%; width:60px; height:60px; display:grid; place-items:center; transform:translate(-50%,-50%); border:1px solid rgba(186,209,255,.48); border-radius:50%; background:rgba(30,48,82,.72); color:#fff; cursor:pointer; box-shadow:0 8px 26px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.16); backdrop-filter:blur(10px); transition:transform .15s,background .15s; }
.preview-play:hover { background:rgba(63,101,174,.82); transform:translate(-50%,-50%) scale(1.05); }
.preview-play svg { width:25px; height:25px; margin-left:3px; fill:currentColor; stroke:none; }
.preview-status { position:absolute; left:12px; right:12px; bottom:11px; height:27px; display:flex; align-items:center; justify-content:flex-end; padding:0 9px; overflow:hidden; border-radius:8px; background:rgba(7,11,19,.7); border:1px solid rgba(255,255,255,.08); color:#edf3ff; font:600 11.5px/1 ui-monospace,SFMono-Regular,Menlo,monospace; backdrop-filter:blur(8px); }
.preview-status i { position:absolute; left:0; bottom:0; height:2px; background:linear-gradient(90deg,var(--trim-accent),#a8c7ff); transition:width .08s linear; }
.preview-status span { position:relative; z-index:1; }
.trim-timeline-wrap { display:grid; gap:7px; }
.trim-timeline { position:relative; height:30px; overflow:hidden; border-radius:10px; border:1px solid var(--trim-line); background:repeating-linear-gradient(110deg,color-mix(in srgb,var(--trim-text) 5%,transparent) 0 6px,transparent 6px 14px),var(--trim-well); }
.timeline-selection { position:absolute; inset-block:0; min-width:5px; border-radius:8px; background:linear-gradient(90deg,rgba(100,145,246,.62),rgba(126,174,255,.85)); box-shadow:0 0 18px rgba(111,162,255,.25); transition:left .08s,width .08s; }
.timeline-handle { position:absolute; top:50%; width:7px; height:18px; transform:translateY(-50%); border-radius:4px; background:#edf4ff; box-shadow:0 2px 6px rgba(0,0,0,.3); }
.timeline-handle.start { left:3px; } .timeline-handle.end { right:3px; }
.trim-timeline > b { position:absolute; top:0; bottom:0; width:2px; transform:translateX(-1px); background:#fff; box-shadow:0 0 8px rgba(255,255,255,.65); }
.timeline-legend { display:flex; justify-content:space-between; gap:12px; padding:0 2px; color:var(--trim-muted); font:500 10.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; font-variant-numeric:tabular-nums; }
.timeline-legend span:nth-child(2) { color:#a9c4ff; }
.trim-controls { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
.trim-control-card { min-width:0; display:grid; gap:10px; padding:12px 14px 11px; border:1px solid var(--trim-line); border-radius:13px; background:var(--trim-card); }
.trim-control-card > span { display:flex; align-items:baseline; justify-content:space-between; gap:12px; }
.trim-control-card em { color:var(--trim-muted); font-size:12px; font-style:normal; }
.trim-control-card b { color:var(--trim-text); font-size:13px; font-weight:650; font-variant-numeric:tabular-nums; }
.trim-control-card small { color:var(--trim-muted); font-size:10.5px; font-weight:500; }
.trim-range { appearance:none; width:100%; height:18px; margin:0; padding:0; background:transparent; cursor:pointer; }
.trim-range::-webkit-slider-runnable-track { height:4px; border-radius:999px; background:linear-gradient(90deg,var(--trim-accent-2) 0 var(--trim-fill,0%),color-mix(in srgb,var(--trim-text) 14%,transparent) var(--trim-fill,0%) 100%); }
.trim-range::-webkit-slider-thumb { appearance:none; width:16px; height:16px; margin-top:-6px; border:3px solid var(--trim-accent); border-radius:50%; background:#f8fbff; box-shadow:0 2px 8px rgba(24,56,120,.45); }
.trim-range::-moz-range-track { height:4px; border-radius:999px; background:color-mix(in srgb,var(--trim-text) 14%,transparent); }
.trim-range::-moz-range-progress { height:4px; border-radius:999px; background:var(--trim-accent-2); }
.trim-range::-moz-range-thumb { width:12px; height:12px; border:3px solid var(--trim-accent); border-radius:50%; background:#f8fbff; }
.trim-range:focus-visible { outline:2px solid color-mix(in srgb,var(--trim-accent) 65%,transparent); outline-offset:4px; border-radius:8px; }
.trim-range:disabled { opacity:.55; cursor:not-allowed; }
.trim-presets { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
.trim-presets > span { margin-right:3px; color:var(--trim-muted); font-size:11px; }
.trim-presets button { height:27px; padding:0 11px; border:1px solid var(--trim-line); border-radius:999px; background:transparent; color:var(--trim-muted); font:inherit; font-size:11px; cursor:pointer; transition:.15s; }
.trim-presets button:hover:not(:disabled) { color:var(--trim-text); background:var(--trim-card); }
.trim-presets button.active { color:#e8f1ff; border-color:rgba(122,167,255,.65); background:rgba(104,148,244,.22); font-weight:600; }
.trim-progress { display:grid; gap:8px; padding:11px 13px; border:1px solid rgba(122,167,255,.22); border-radius:12px; background:rgba(89,132,226,.09); }
.trim-progress > div { display:flex; justify-content:space-between; gap:12px; font-size:11.5px; }
.trim-progress b { color:#bfd4ff; font-weight:550; font-variant-numeric:tabular-nums; }
.trim-progress-track { height:5px; overflow:hidden; border-radius:999px; background:rgba(255,255,255,.08); }
.trim-progress-track i { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg,#5f8df5,#9dc2ff); transition:width .08s linear; }
.trim-error { margin:0; padding:9px 12px; border-radius:10px; background:rgba(224,78,95,.1); border:1px solid rgba(224,78,95,.25); color:#ff9baa; font-size:12px; }
.trim-footer { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:16px 24px 18px; border-top:1px solid var(--trim-line); }
.trim-limit-note { display:inline-flex; align-items:center; gap:7px; min-width:0; color:var(--trim-muted); font-size:11.5px; line-height:1.5; }
.trim-limit-note svg { width:16px; height:16px; flex:none; fill:none; stroke:#8fb5ff; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
.trim-footer > div { display:flex; gap:9px; flex:none; }
.trim-footer button { height:38px; padding:0 17px; border-radius:11px; font:inherit; font-size:12.5px; cursor:pointer; transition:.15s; }
.trim-footer button:disabled { cursor:not-allowed; opacity:.52; }
.secondary { border:1px solid var(--trim-line); background:var(--trim-card); color:var(--trim-text); }
.secondary:hover:not(:disabled) { background:color-mix(in srgb,var(--trim-text) 9%,transparent); }
.primary { min-width:122px; display:inline-flex; align-items:center; justify-content:center; gap:7px; border:1px solid rgba(169,198,255,.55); background:linear-gradient(145deg,#6d9dfa,#4f7fe8); color:#fff; font-weight:650; box-shadow:0 6px 18px rgba(58,101,211,.3),inset 0 1px 0 rgba(255,255,255,.22); }
.primary:hover:not(:disabled) { filter:brightness(1.08); }
.primary svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.button-spinner { display:inline-block; width:13px; height:13px; border:2px solid rgba(255,255,255,.32); border-top-color:#fff; border-radius:50%; animation:trim-spin .7s linear infinite; }
@media(max-width:620px){ .video-trim-backdrop{padding:10px} .video-trim-dialog{width:calc(100vw - 20px);max-height:calc(100dvh - 20px);border-radius:18px} .trim-header{padding:16px} .trim-body{padding:14px 16px 16px} .trim-footer{padding:14px 16px;align-items:flex-start;flex-direction:column} .trim-controls{grid-template-columns:1fr} .trim-title-icon{width:36px;height:36px} .trim-meta b{max-width:180px} }
@keyframes trim-spin { to { transform:rotate(360deg); } }
@media(prefers-reduced-motion:reduce){ .video-trim-dialog *{transition:none!important;animation:none!important} }
</style>
