<template>
  <div class="studio-user-turn" :class="{ 'is-editing': panel === 'edit' }">
    <article class="studio-thread-user" aria-label="你的消息">
      <form v-if="panel === 'edit'" class="studio-edit-form" @submit.prevent="save" @keydown.esc.stop.prevent="closePanel('edit')">
        <textarea ref="editor" v-model="draft" aria-label="编辑消息内容" rows="3" maxlength="8000" :disabled="busy || pending" @keydown.enter.ctrl.prevent="save" />
        <small v-if="hasAttachments">保留原附件</small>
        <div class="studio-turn-actions">
          <button type="button" :disabled="pending" @click="closePanel('edit')">取消</button>
          <button type="submit" class="is-primary" data-ch="message-send-edit" :disabled="busy || pending || !draft.trim() || draft.trim() === text.trim()">发送修改</button>
        </div>
      </form>
      <p v-else>{{ text }}</p>
      <slot />
    </article>
    <div v-if="panel === 'delete'" class="studio-turn-actions studio-delete-confirm" role="group" aria-label="确认删除消息" @keydown.esc.stop.prevent="closePanel('delete')">
      <span>删除消息及其回复？</span>
      <button ref="keep" type="button" :disabled="pending" @click="closePanel('delete')">取消</button>
      <button type="button" class="is-danger" data-ch="message-confirm-delete" :disabled="busy || pending" @click="confirmDelete">删除</button>
    </div>
    <div v-else-if="panel !== 'edit'" class="studio-turn-actions" role="group" aria-label="消息操作">
      <button ref="editTrigger" type="button" data-ch="message-edit" :disabled="busy || pending || !text.trim()" title="编辑消息" @click="openEditor">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#wc-icon-edit" /></svg>编辑
      </button>
      <button type="button" data-ch="message-retry" :disabled="busy || pending || !text.trim()" title="用原消息和附件重新请求模型" @click="run(() => resend())">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#wc-icon-refresh" /></svg>重试
      </button>
      <button ref="deleteTrigger" type="button" data-ch="message-delete" class="is-danger" :disabled="busy || pending" title="删除消息及其回复" @click="openDelete">
        <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#wc-icon-trash" /></svg>删除
      </button>
    </div>
  </div>
</template>

<script setup>
import { nextTick, ref } from 'vue'

const props = defineProps({
  text: { type: String, default: '' },
  busy: Boolean,
  hasAttachments: Boolean,
  resend: { type: Function, required: true },
  remove: { type: Function, required: true },
})
const panel = ref(''), draft = ref(''), pending = ref(false)
const editor = ref(null), keep = ref(null), editTrigger = ref(null), deleteTrigger = ref(null)

async function openEditor() {
  draft.value = props.text.slice(0, 8000)
  panel.value = 'edit'
  await nextTick()
  editor.value?.focus({ preventScroll: true })
  editor.value?.setSelectionRange(draft.value.length, draft.value.length)
}
async function openDelete() {
  panel.value = 'delete'
  await nextTick()
  keep.value?.focus({ preventScroll: true })
}
async function closePanel(action) {
  if (pending.value) return
  panel.value = ''
  await nextTick()
  ;(action === 'edit' ? editTrigger : deleteTrigger).value?.focus({ preventScroll: true })
}
async function run(action) {
  if (props.busy || pending.value) return false
  pending.value = true
  try { return await action() }
  finally { pending.value = false }
}
async function save(event) {
  const value = draft.value.trim()
  if (event?.isComposing || !value || value === props.text.trim()) return
  if (await run(() => props.resend(value))) await closePanel('edit')
}
async function confirmDelete() {
  if (await run(() => props.remove())) panel.value = ''
}
</script>

<style scoped>
.studio-user-turn { display:flex; align-self:flex-end; align-items:flex-end; flex-direction:column; max-width:min(80%,680px); min-width:0; gap:4px; }
.studio-user-turn.is-editing { inline-size:min(100%,480px); }
.studio-user-turn .studio-thread-user { max-width:100%; box-sizing:border-box; }
.studio-user-turn.is-editing article { inline-size:100%; }
.studio-turn-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:4px; color:var(--ch-text,#eef2f8); }
.studio-turn-actions button { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-height:28px; padding:3px 7px; border:1px solid transparent; border-radius:7px; color:inherit; background:transparent; font:inherit; font-size:12px; white-space:nowrap; cursor:pointer; }
.studio-turn-actions button:disabled { opacity:.45; cursor:default; }
.studio-turn-actions button:hover:not(:disabled) { background:var(--ch-chip-hover); border-color:var(--ch-card-border); }
.studio-turn-actions button:focus-visible, .studio-edit-form textarea:focus-visible { outline:2px solid var(--ch-accent); outline-offset:2px; }
.studio-turn-actions svg { width:14px; height:14px; flex:none; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
.studio-turn-actions .is-danger:hover:not(:disabled), .studio-delete-confirm .is-danger { color:var(--ch-message-danger,#ffadb5); background:color-mix(in srgb,var(--ch-message-danger,#ffadb5) 12%,transparent); }
.studio-edit-form { display:grid; gap:6px; }
.studio-edit-form textarea { box-sizing:border-box; width:100%; min-height:68px; resize:vertical; border:1px solid var(--ch-card-border); border-radius:8px; padding:7px 9px; background:var(--ch-chip); color:inherit; font:inherit; }
.studio-edit-form small { font-size:12px; }
.studio-turn-actions .is-primary { background:var(--ch-selected); border-color:var(--ch-card-border); }
.studio-delete-confirm { box-sizing:border-box; max-width:100%; padding:4px 7px; border:1px solid var(--ch-card-border); border-radius:10px; background:var(--ch-card); font-size:12px; }
</style>
