<template>
  <article class="lc-gen" :class="{ 'is-loading': isLoading, 'has-reply-images': images.length > 1 }" :aria-busy="isLoading">
    <div v-if="isLoading" class="lc-gen-loading" role="status" aria-live="polite" aria-atomic="true">
      <div class="lc-gen-spinner" aria-hidden="true">
        <i v-for="dot in 12" :key="dot" :style="{ '--dot-index': dot - 1 }"></i>
      </div>
      <p class="lc-gen-loading-title">{{ status === 'submitting' ? '正在提交…' : '正在生成…' }}</p>
      <div v-if="normalizedProgress !== null" class="lc-gen-progress" role="progressbar" aria-label="生成进度" :aria-valuenow="normalizedProgress" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: normalizedProgress + '%' }"></i>
      </div>
      <div v-else class="lc-gen-progress is-indeterminate" aria-hidden="true"><i></i></div>
      <p class="lc-gen-loading-hint">请稍候，正在为你生成</p>
    </div>
    <template v-else>
      <header>
        <span class="lc-gen-status" :class="'is-' + status">{{ statusLabel }}</span>
        <small v-if="status === 'completed' || status === 'partial'">已存入素材库</small>
      </header>
    </template>
    <p v-if="error" class="lc-gen-error">{{ error }}</p>
    <ReplyImageResults v-if="images.length" :items="images" :desktop="isDesktopStudio" @open="(item, trigger) => $emit('open', item, trigger)" />
    <div v-else-if="thumbs.length" class="lc-gen-grid">
      <span v-for="(item, i) in thumbs" :key="item.id || item.url || i" role="button" tabindex="0" @click="$emit('open', item)" @keydown.enter.prevent="$emit('open', item)">
        <img v-if="item.previewUrl || item.url || typeof item === 'string'" :src="item.previewUrl || item.url || item" alt="" />
      </span>
    </div>
  </article>
</template>
<script>
import ReplyImageResults from './ReplyImageResults.vue'
import { replyImageEntry } from '../../utils/reply-image-results.js'
import { isDesktopStudio } from '../../utils/desktopStudio.js'

const LABELS = { running: '生成中', submitting: '提交中', completed: '已完成', failed: '失败', partial: '部分成功' }
export default {
  name: 'LalangGenResultCard',
  components: { ReplyImageResults },
  props: {
    replyResults: Boolean,
    status: { type: String, default: 'running' },
    error: { type: String, default: '' },
    progress: { type: [Number, String], default: null },
    thumbs: { type: Array, default: () => [] },
  },
  emits: ['open'],
  computed: {
    statusLabel() { return LABELS[this.status] || this.status },
    isDesktopStudio() { return isDesktopStudio },
    images() {
      if (!this.replyResults || !['completed', 'partial'].includes(this.status)) return []
      return this.thumbs.map((item, index) => replyImageEntry(item, index, [this.statusLabel, '已存入素材库'])).filter(Boolean)
    },
    isLoading() { return this.status === 'submitting' || this.status === 'running' },
    normalizedProgress() {
      if (this.progress == null || (typeof this.progress === 'string' && !this.progress.trim())) return null
      const value = Number(this.progress)
      return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null
    },
  },
}
</script>
<style scoped>
.lc-gen {
  min-width: 0;
  max-width: min(420px, 100%);
  margin-top: 16px;
  color: var(--ui-text, #172033);
  font-size: var(--ui-font-small, 12px);
}
.lc-gen.has-reply-images { max-width: 100%; }
.lc-gen.is-loading {
  box-sizing: border-box;
  width: min(420px, 100%);
  padding: 28px 24px;
  border: 1px solid color-mix(in srgb, var(--ui-border, #D7DDE6) 62%, transparent);
  border-radius: 24px;
  background-color: var(--ui-surface-raised, var(--ui-surface, #fff));
  background-image: radial-gradient(circle, color-mix(in srgb, var(--ui-muted, #536173) 12%, transparent) 1.2px, transparent 1.5px);
  background-size: 18px 18px;
  box-shadow: 0 14px 32px color-mix(in srgb, var(--ui-text, #172033) 9%, transparent), 0 3px 8px color-mix(in srgb, var(--ui-text, #172033) 4%, transparent);
}
.lc-gen-loading {
  display: flex;
  min-height: 244px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.lc-gen-spinner {
  position: relative;
  width: 66px;
  height: 66px;
  flex: none;
  color: var(--ui-muted, #536173);
  animation: lc-gen-spin 1.4s linear infinite;
}
.lc-gen-spinner i {
  position: absolute;
  top: 28px;
  left: 28px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: currentColor;
  opacity: calc(.2 + var(--dot-index) * .065);
  transform: rotate(calc(var(--dot-index) * 30deg)) translateY(-27px);
}
.lc-gen-loading-title {
  margin: 21px 0 0;
  color: var(--ui-text, #172033);
  font-size: var(--ui-font-body, 15px);
  font-weight: 600;
  line-height: 1.5;
}
.lc-gen-progress {
  width: min(280px, 100%);
  height: 9px;
  margin-top: 22px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ui-muted, #536173) 12%, transparent);
}
.lc-gen-progress i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--ui-muted, #536173) 70%, transparent);
  transition: width .3s ease;
}
.lc-gen-progress.is-indeterminate i {
  width: 44%;
  animation: lc-gen-progress-slide 1.8s ease-in-out infinite;
}
.lc-gen-loading-hint {
  margin: 18px 0 0;
  color: var(--ui-muted, #536173);
  font-size: var(--ui-font-label, 13px);
  line-height: 1.5;
  text-align: center;
}
.lc-gen header { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.lc-gen-status { padding: 3px 8px; border-radius: 999px; font-size: var(--ui-font-notice, 13px); font-weight: 650; background: color-mix(in srgb, var(--ui-muted, #536173) 14%, transparent); color: var(--ui-muted, #536173); }
.lc-gen-status.is-running, .lc-gen-status.is-submitting { background: color-mix(in srgb, var(--ui-action, #1D4ED8) 14%, transparent); color: var(--ui-action, #1D4ED8); }
.lc-gen-status.is-completed { background: color-mix(in srgb, var(--ui-success, #067647) 14%, transparent); color: var(--ui-success, #067647); }
.lc-gen-status.is-failed { background: color-mix(in srgb, var(--ui-danger, #B42318) 14%, transparent); color: var(--ui-danger, #B42318); }
.lc-gen-status.is-partial { color: var(--ui-warning, #854D0E); background: color-mix(in srgb, var(--ui-warning, #854D0E) 12%, transparent); }
.lc-gen header small { font-size: var(--ui-font-micro, 11px); color: var(--ui-muted, #536173); }
.lc-gen-error { margin: 10px 0 0; padding-left: 8px; border-left: 3px solid var(--ui-danger, #B42318); color: var(--ui-danger, #B42318); font-size: var(--ui-font-small, 12px); }
.lc-gen-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; margin-top: 12px; }
.lc-gen-grid span { aspect-ratio: 1; overflow: hidden; border-radius: var(--ui-radius-sm, 8px); background: color-mix(in srgb, var(--ui-text, #172033) 6%, transparent); cursor: pointer; }
.lc-gen-grid img { width: 100%; height: 100%; object-fit: cover; display: block; }
@keyframes lc-gen-spin {
  to { transform: rotate(360deg); }
}
@keyframes lc-gen-progress-slide {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(240%); }
}
@media (max-width: 480px) {
  .lc-gen.is-loading { padding: 22px 18px; border-radius: 20px; }
  .lc-gen-loading { min-height: 236px; }
}
@media (prefers-reduced-motion: reduce) {
  .lc-gen-spinner, .lc-gen-progress.is-indeterminate i { animation: none; }
  .lc-gen-progress i { transition: none; }
  .lc-gen-progress.is-indeterminate i { margin-inline: auto; opacity: .65; }
}
</style>
