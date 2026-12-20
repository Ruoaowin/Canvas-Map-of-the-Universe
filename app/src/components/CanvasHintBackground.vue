<template>
  <div class="canvas-hint-background" aria-hidden="true">
    <div class="canvas-hint-drag-frame" :class="{ visible: dragActive }"></div>

    <Transition name="canvas-empty-hint">
      <div v-if="showHint" class="canvas-empty-hint">
        <div class="canvas-empty-hint-unit">
          <div class="canvas-empty-hint-icon">
            <span class="canvas-empty-hint-ripple"></span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="6" y="3" width="12" height="18" rx="6" />
              <line class="canvas-empty-hint-wheel" x1="12" y1="7" x2="12" y2="10" stroke-width="2" />
            </svg>
          </div>
          <strong>右键添加节点</strong>
          <span>双击空白处可聚焦画布</span>
        </div>

        <span class="canvas-empty-hint-divider"></span>

        <div class="canvas-empty-hint-unit">
          <div class="canvas-empty-hint-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <path class="canvas-empty-hint-arrow" d="M12 11v6m-3-3 3 3 3-3" />
            </svg>
          </div>
          <strong>拖拽图片或视频</strong>
          <span>快速加入你的创作空间</span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup>
defineProps({
  showHint: { type: Boolean, default: false },
  dragActive: { type: Boolean, default: false }
})
</script>

<style scoped>
.canvas-hint-background {
  position: absolute;
  inset: 0;
  z-index: 1;
  overflow: hidden;
  pointer-events: none;
}

.canvas-hint-drag-frame {
  position: absolute;
  inset: 12px;
  border: 2px dashed rgba(0, 47, 167, 0.55);
  border-radius: 20px;
  background: rgba(0, 47, 167, 0.035);
  opacity: 0;
  transform: scale(0.992);
  transition: opacity 220ms ease, transform 220ms ease;
}

.canvas-hint-drag-frame.visible {
  opacity: 1;
  transform: scale(1);
}

.canvas-empty-hint {
  position: absolute;
  left: 50%;
  top: 48%;
  display: flex;
  align-items: center;
  gap: 52px;
  transform: translate(-50%, -50%);
  color: var(--canvas-ui-text, rgba(255, 255, 255, 0.86));
  backface-visibility: hidden;
  -webkit-font-smoothing: antialiased;
}

.canvas-empty-hint-unit {
  min-width: 174px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
}

.canvas-empty-hint-unit strong {
  margin-top: 2px;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
}

.canvas-empty-hint-unit > span {
  color: var(--canvas-ui-muted, rgba(255, 255, 255, 0.42));
  font-size: 12px;
  line-height: 1.4;
}

.canvas-empty-hint-icon {
  position: relative;
  width: 50px;
  height: 50px;
  color: #2356d8;
}

.canvas-empty-hint-icon svg {
  width: 100%;
  height: 100%;
}

.canvas-empty-hint-divider {
  width: 1px;
  height: 62px;
  background: var(--canvas-ui-border, rgba(255, 255, 255, 0.1));
}

.canvas-empty-hint-ripple {
  position: absolute;
  inset: 0;
  border: 1.5px solid rgba(35, 86, 216, 0.62);
  border-radius: 50%;
  opacity: 0;
  animation: canvas-hint-ripple 2.2s infinite ease-out;
}

.canvas-empty-hint-wheel {
  animation: canvas-hint-wheel 1.8s infinite cubic-bezier(0.4, 0, 0.2, 1);
}

.canvas-empty-hint-arrow {
  animation: canvas-hint-arrow 1.8s infinite ease-in-out;
}

.canvas-empty-hint-enter-active,
.canvas-empty-hint-leave-active {
  transition: opacity 300ms cubic-bezier(0.16, 1, 0.3, 1), transform 300ms cubic-bezier(0.16, 1, 0.3, 1);
}

.canvas-empty-hint-enter-from,
.canvas-empty-hint-leave-to {
  opacity: 0;
  transform: translate(-50%, -45%) scale(0.96);
}

@keyframes canvas-hint-ripple {
  0% { opacity: 0; transform: scale(0.6); }
  30% { opacity: 0.8; }
  70%, 100% { opacity: 0; transform: scale(1.4); }
}

@keyframes canvas-hint-wheel {
  0%, 100% { opacity: 0.4; transform: translateY(0); }
  50% { opacity: 1; transform: translateY(3px); }
}

@keyframes canvas-hint-arrow {
  0%, 100% { opacity: 0.5; transform: translateY(-2px); }
  50% { opacity: 1; transform: translateY(2px); }
}

@media (max-width: 1280px) {
  .canvas-empty-hint { gap: 28px; }
  .canvas-empty-hint-unit { min-width: 150px; }
}

@media (prefers-reduced-motion: reduce) {
  .canvas-empty-hint-ripple,
  .canvas-empty-hint-wheel,
  .canvas-empty-hint-arrow {
    animation: none;
  }
}
</style>
