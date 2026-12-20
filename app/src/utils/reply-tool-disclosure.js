import { ref } from 'vue'

const KEY = 'studio.reply-tools.default-collapsed'

function readDefault() {
  try { return globalThis.localStorage?.getItem(KEY) !== 'false' } catch { return true }
}

// This is a profile UI preference, not conversation data or a per-reply override.
export const replyToolsDefaultCollapsed = ref(readDefault())

export function setReplyToolsDefaultCollapsed(collapsed) {
  replyToolsDefaultCollapsed.value = Boolean(collapsed)
  try { globalThis.localStorage?.setItem(KEY, String(replyToolsDefaultCollapsed.value)) } catch { /* keep the in-session preference */ }
}

export function shouldShowReplyTools(active, manualOpen, defaultCollapsed) {
  return active || (manualOpen ?? !defaultCollapsed)
}
