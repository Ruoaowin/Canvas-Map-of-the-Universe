<template>
  <div class="lc-user-message">
    <div class="lc-user">
      <p v-if="text" class="lc-user-text">{{ text }}</p>
      <slot />
    </div>
    <div class="lc-user-actions" role="group" aria-label="消息操作">
      <time v-if="timeLabel" :datetime="timeIso" :title="timeTitle">{{ timeLabel }}</time>
      <button v-if="text" type="button" :aria-label="copied ? '已复制消息' : '复制消息'" :title="copied ? '已复制' : '复制'" @click="$emit('copy')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path v-if="copied" d="m5 12 4 4L19 6" />
          <template v-else><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></template>
        </svg>
      </button>
      <button v-if="canOrganize" type="button" aria-label="编排到画布" title="编排到画布" @click="$emit('organize')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4m-6 4v-4h12v4"/></svg>
      </button>
      <button v-if="text" type="button" aria-label="重新编辑消息" title="重新编辑（发送后替换原消息及其后续回复）" @click="$emit('edit')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m15 5 4 4M4 20l4-1 12-12a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
      </button>
      <button type="button" class="lc-user-delete" aria-label="删除消息" title="删除这条消息及其回复" @click="$emit('delete')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6m4-6v6" /></svg>
      </button>
      <span class="lc-user-action-status" role="status" aria-live="polite">{{ copied ? '消息已复制' : '' }}</span>
    </div>
  </div>
</template>
<script>
export default {
  name: "LalangUserBubble",
  props: {
    text: { type: String, default: "" },
    createdAt: { type: [String, Number], default: "" },
    copied: { type: Boolean, default: false },
    canOrganize: { type: Boolean, default: false },
  },
  emits: ['copy', 'edit', 'delete', 'organize'],
  computed: {
    messageDate() {
      if (!this.createdAt) return null;
      const date = new Date(this.createdAt);
      return Number.isFinite(date.getTime()) ? date : null;
    },
    timeLabel() { return this.messageDate?.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) || ''; },
    timeIso() { return this.messageDate?.toISOString() || ''; },
    timeTitle() { return this.messageDate?.toLocaleString('zh-CN') || ''; },
  },
};
</script>
<style scoped>
.lc-user-message{display:flex;flex-direction:column;align-items:flex-end;min-width:0;max-width:100%}
.lc-user-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-height:32px;margin-top:4px;color:var(--ui-muted,#8f9bad);white-space:nowrap}
.lc-user-actions time{font-size:11px;font-variant-numeric:tabular-nums;line-height:1;margin-right:2px}
.lc-user-actions button{display:inline-flex;align-items:center;justify-content:center;flex:0 0 28px;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer;touch-action:manipulation}
.lc-user-actions button svg{width:14px;height:14px}
.lc-user-actions button:hover,.lc-user-actions button:active{color:var(--ui-text,#172033);background:color-mix(in srgb,var(--ui-muted,#8f9bad) 10%,transparent)}
.lc-user-actions .lc-user-delete:hover,.lc-user-actions .lc-user-delete:active{color:#e5484d;background:color-mix(in srgb,#e5484d 14%,transparent)}
.lc-user-actions button:focus-visible{outline:2px solid var(--ui-action,#2563eb);outline-offset:2px}
.lc-user-action-status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media(pointer:coarse){.lc-user-actions button{flex-basis:32px;width:32px;height:32px}}
.lc-user{
  box-sizing:border-box;
  display:inline-block;
  max-width:100%;
  padding:var(--card-pad, 8px 12px);
  border-radius:var(--ui-radius-md, 12px);
  background:var(--ui-surface, #F8FAFC);
  border:1px solid color-mix(in srgb, var(--ui-text, #172033) 12%, transparent);
  color:var(--ui-text, #172033);
  font-size:var(--card-type, 13px);
  line-height:var(--card-leading, 1.7);
  white-space:pre-wrap;
  word-break:break-word;
}
.lc-user:has(.chat-user-attachments.is-grid){display:block;width:100%;box-sizing:border-box}
.lc-user-text{margin:0}
</style>
