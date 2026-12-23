<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { updateBytes, updatePhaseLabel, updateRemaining } from '../utils/updateNotice.js'
import { groupBulletins } from '../utils/updateBulletins.js'
import DesktopSettingsIcon from './DesktopSettingsIcon.vue'

const props = defineProps({ notice: Object, state: Object, version: String, theme: String, pending: Boolean, draftSource: String })
const emit = defineEmits(['download', 'pause', 'cancel', 'install', 'continue-install', 'later', 'manual', 'cancel-wait'])
const modal = ref(null)
const phase = computed(() => props.state.phase)
const askingDraft = computed(() => phase.value === 'ready' && Boolean(props.draftSource))
function dismiss() {
  if (props.pending || phase.value === 'installing') return
  if (phase.value === 'waiting') emit('cancel-wait')
  emit('later')
}
const busy = computed(() => ['connecting', 'downloading', 'retrying'].includes(phase.value))
const total = computed(() => props.state.total || props.notice.size)
const percent = computed(() => total.value ? Math.min(100, Math.floor((props.state.received || 0) * 100 / total.value)) : 0)
const resources = [
  { id: 'mirror', label: '国内镜像', url: 'https://walangx.cn/downloads/studio/windows-x64', title: '从官网直接下载最新版安装包' },
  { id: 'checksum', label: '校验值', url: 'https://walangx.cn/downloads/studio/SHA256SUMS.txt', title: '查看官网最新版 SHA-256 校验值' },
]
const links = computed(() => props.notice.liveId || !props.notice.mirrorAvailable ? [] : resources.filter(item => props.notice.notes.includes(item.url)))
const bulletins = computed(() => groupBulletins(props.notice.notes, { current:props.version, latest:props.notice.latest }))
const label = computed(() => props.state.rollback ? `回滚包 v${props.state.rollback} · ${updatePhaseLabel(props.state)}` : updatePhaseLabel(props.state))
const routeLabel = computed(() => {
  const { source, route } = props.state
  if (!source) return ''
  return `${source === 'mirror' ? '官网镜像' : 'GitHub 官方源'} · ${route === 'direct' ? '直连' : '按系统网络设置'}`
})
const showProgress = computed(() => total.value && !['idle', 'ready', 'installing', 'waiting', 'cancelled'].includes(phase.value))
onMounted(() => modal.value.showModal())
watch([phase, askingDraft], () => {
  if (askingDraft.value) modal.value?.querySelector('[data-update-action="return"]')?.focus()
  else if (modal.value && !modal.value.contains(document.activeElement)) modal.value.querySelector('button:not(:disabled)')?.focus()
}, { flush: 'post' })
onBeforeUnmount(() => modal.value?.close())
</script>

<template>
  <dialog ref="modal" class="update-notice" :class="theme" data-update-notice="optional" :data-phase="phase"
    aria-labelledby="update-notice-title" aria-describedby="update-notice-desc" @cancel.prevent="dismiss" @click.self="dismiss" @keydown.stop>
    <section v-if="askingDraft" class="update-notice-panel">
      <header>
        <h2 id="update-notice-title">有未发送的草稿，仍要更新吗？</h2>
        <p id="update-notice-desc">草稿位置：{{ draftSource }}<br />更新到 v{{ notice.latest }} 会重启工作台，草稿和附件可能丢失。</p>
      </header>
      <div class="update-notice-actions">
        <button type="button" autofocus data-update-action="return" @click="dismiss">返回处理</button>
        <button type="button" class="primary" :disabled="pending" data-update-action="continue" @click="emit('continue-install')">仍然更新</button>
      </div>
    </section>
    <section v-else class="update-notice-panel">
      <header>
        <h2 id="update-notice-title">{{ phase === 'ready' ? '新版已就绪，立即更新吗？' : phase === 'idle' ? '发现新版本' : '工作台更新' }}</h2>
        <p id="update-notice-desc">v{{ version }} → v{{ notice.latest }}<template v-if="total"> · Windows x64<template v-if="!showProgress"> · {{ updateBytes(total) }}</template></template></p>
      </header>
      <div v-if="bulletins.structured" class="update-bulletins">
        <section v-if="bulletins.relevant.length" class="update-current-range" aria-label="本次跨版本更新内容">
          <article v-for="section in bulletins.relevant" :key="section.version" class="update-version-card">
            <h3>{{ section.title }}<span>v{{ section.version }}</span></h3>
            <p v-for="(line,i) in section.summary" :key="i">{{ line }}</p>
          </article>
        </section>
        <div v-if="bulletins.recent.length" class="update-older">
          <strong class="update-older-title">更早版本 · 近期 {{ bulletins.recent.length }} 条</strong>
          <details v-for="section in bulletins.recent" :key="section.version" class="update-older-entry">
            <summary>{{ section.title }}<span>v{{ section.version }}</span></summary>
            <p v-for="(line,i) in section.summary" :key="i">{{ line }}</p>
          </details>
        </div>
        <button type="button" class="update-history-link" @click="$emit('manual','release')">在 GitHub 查看完整版本历史 ↗</button>
      </div>
      <ul v-else-if="bulletins.flat.length" class="update-notice-notes" tabindex="0" aria-label="更新内容">
        <li v-for="(line, i) in bulletins.flat" :key="i">{{ line }}</li>
      </ul>
      <div v-if="phase !== 'idle' || state.error || !notice.size" class="status-block">
        <div class="status-line">
          <strong role="status">{{ phase === 'idle' && !notice.size && !notice.liveId ? (notice.installed ? '暂未取得可校验的安装包' : '此入口未使用 Windows 安装版') : label }}</strong>
          <span v-if="showProgress">{{ percent }}%</span>
        </div>
        <progress v-if="showProgress" aria-label="安装包下载进度" :max="total" :value="state.received || 0" />
        <div v-if="showProgress" class="metrics">
          <span>{{ updateBytes(state.received) }} / {{ updateBytes(total) }}</span>
          <span v-if="state.speed">{{ updateBytes(state.speed) }}/s</span>
          <span v-if="state.eta">{{ updateRemaining(state.eta) }}</span>
        </div>
        <p v-if="routeLabel && phase !== 'cancelled'">{{ routeLabel }}</p>
        <p v-if="state.error" class="problem" role="alert">{{ state.error }}</p>
        <p v-else-if="state.waitReason">{{ state.waitReason }}</p>
        <p v-else-if="phase === 'ready'">立即更新会先保存画布和对话，退出旧版后自动启动新版。稍后更新可继续使用当前版本。</p>
      </div>
      <div class="update-notice-actions">
        <button v-if="busy" type="button" class="primary" @click="$emit('later')" data-update-action="background">后台下载</button>
        <button v-if="busy" type="button" class="icon-only" aria-label="暂停下载" title="暂停下载" data-update-action="pause" :disabled="pending" @click="$emit('pause')"><DesktopSettingsIcon name="pause" /></button>
        <button v-else-if="phase === 'waiting'" type="button" data-update-action="cancel-wait" @click="$emit('cancel-wait')">取消重启</button>
        <button v-else-if="phase === 'ready'" type="button" class="primary" :disabled="pending" data-update-action="install" @click="$emit('install')">
          <DesktopSettingsIcon name="refresh" />立即更新
        </button>
        <button v-else-if="notice.size && ['idle', 'paused', 'failed', 'cancelled'].includes(phase)" type="button" class="primary" data-update-action="download" :disabled="pending" @click="$emit('download')">
          <DesktopSettingsIcon name="download" />{{ phase === 'paused' ? '继续下载' : phase === 'failed' ? '重试下载' : '下载新版' }}
        </button>
        <button v-if="busy || ['paused','failed','verifying'].includes(phase)" type="button" data-update-action="cancel" :disabled="pending" @click="$emit('cancel')">取消下载</button>
        <button v-if="!notice.liveId && (!notice.size || (state.error && !state.waitReason && phase !== 'installing'))" type="button" :class="{primary: !notice.size}" data-update-action="manual" :disabled="pending" @click="$emit('manual', !notice.mirrorAvailable || links.some(item=>item.id==='mirror') ? 'release' : 'manual')">手动下载</button>
        <template v-if="!busy && !['installing','waiting','verifying'].includes(phase)">
          <button v-for="item in links" :key="item.id" type="button" :title="item.title" :data-update-action="item.id" :disabled="pending" @click="$emit('manual', item.id)">{{ item.label }}</button>
        </template>
        <button v-if="!busy && phase !== 'installing'" type="button" data-update-action="later" @click="$emit('later')">{{ phase === 'waiting' ? '收起' : phase === 'ready' ? '稍后更新' : '稍后处理' }}</button>
      </div>
    </section>
  </dialog>
</template>

<style scoped>
.update-notice {
  --base: #1b1d22; --ink: #f5f6f9; --sub: #d2d6df; --danger: #ffbab5;
  --action: var(--ui-action, #2456ce); --focus: #9ac2ff; --mask: 1; --blur: none;
  --wash: color-mix(in srgb, var(--ink) 10%, transparent);
  margin: auto; padding: 0; border: 0; color: var(--ink); background: color-mix(in srgb, var(--base) calc(100% * var(--mask)), transparent);
  width: min(500px, calc(100vw - 48px)); max-height: calc(100dvh - 48px); box-sizing: border-box;
  border-radius: 28px; overflow: auto; box-shadow: 0 20px 60px #0003; font: 14px/1.55 system-ui,sans-serif;
  backdrop-filter: var(--blur); letter-spacing: 0;
}
.update-notice.light { --base: #fff; --ink: #151b26; --sub: #364050; --danger: #981c1c; --focus: #1246be; }
.update-notice::backdrop { background: var(--wb-scrim, rgba(4,6,10,.55)); }
@supports (backdrop-filter: blur(10px)) {
  html.theme-glass:not([data-studio-glass-level="实色"]) .update-notice {
    --mask: var(--studio-reading-glass-mask, .84); --blur: blur(max(12px, var(--studio-glass-blur, 20px)));
  }
}
@media (prefers-reduced-transparency: reduce), (forced-colors: active) {
  .update-notice { --mask: 1 !important; --blur: none !important; }
}
.update-notice-panel { padding: 24px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; overflow-wrap: anywhere; }
header, .status-block { display: grid; gap: 8px; min-width: 0; }
h2, p, ul { margin: 0; letter-spacing: 0; color: inherit; }
h2 { font-size: 20px; line-height: 1.4; font-weight: 650; }
p, .metrics { font-size: 13px; color: var(--sub); }
ul { list-style: none; padding: 0; max-height: none; overflow: visible; }
li + li { margin-top: 8px; }
.update-bulletins { display: grid; gap: 12px; min-width: 0; }
.update-current-range { display: grid; gap: 16px; }
.update-version-card h3 { margin: 0 0 6px; font-size: 15px; line-height: 1.5; font-weight: 650; }
.update-version-card h3 span,.update-older-entry h4 span { margin-inline-start: 8px; font-size: 11px; font-weight: 500; color: var(--sub); font-variant-numeric: tabular-nums; white-space: nowrap; }
.update-version-card p { font-size: 13px; line-height: 1.65; color: var(--sub); }
.update-version-card p + p { margin-top: 6px; }
.update-older { border-top: 1px solid var(--wash); padding-top: 10px; font-size: 11.5px; color: var(--sub); }
.update-older-title { display: block; margin-bottom: 3px; font-size: 11.5px; font-weight: 550; }
.update-older-entry { padding: 2px 0; }
.update-older-entry > summary { cursor: pointer; font-size: 11.5px; line-height: 1.5; font-weight: 450; list-style-position: inside; }
.update-older-entry > summary span,.update-older-entry > summary + p { margin-inline-start: 0; }
.update-older-entry > summary span { margin-inline-start: 6px; opacity: .65; font-weight: 400; }
.update-older-entry p { font-size: 11.5px; line-height: 1.55; color: color-mix(in srgb,var(--sub) 82%,transparent); }
.update-notice-panel > .update-bulletins + .status-block { margin-top: 0; }
.update-notice button.update-history-link { justify-self: start; min-height: 30px; padding: 0 10px; border: 1px solid var(--wash); border-radius: 8px; background: transparent; font-size: 11.5px; color: var(--sub); }
.status-line, .metrics, .update-notice-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.status-line, .metrics { font-variant-numeric: tabular-nums; justify-content: space-between; }
.problem { color: var(--danger); }
progress { appearance: none; width: 100%; height: 8px; border: none; }
progress::-webkit-progress-bar { background: var(--wash); border-radius: 8px; }
progress::-webkit-progress-value { background: var(--focus); border-radius: 8px; }
button { display: inline-flex; justify-content: center; align-items: center; gap: 8px; min-height: 44px; padding: 0 20px; border-radius: 24px; border: none; background: var(--wash); color: inherit; font: inherit; cursor: pointer; }
.update-notice-actions button { padding-inline: 15px; white-space: nowrap; }
button.icon-only { width: 44px; padding: 0; }
button.primary { background: color-mix(in srgb, var(--action) 78%, #000); color: #fff; font-weight: 600; }
button:hover:not(:disabled) { filter: brightness(.91); }
button:disabled { opacity: .6; cursor: wait; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
@media (max-width: 480px) { .update-notice-panel { padding: 16px; gap: 16px; } }
</style>
