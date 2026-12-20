<template>
  <dialog ref="dialog" class="cm-dialog" data-ch="memory-dialog" :aria-labelledby="`${uid}-title`" @cancel.prevent.stop="onCancel" @keydown.esc.stop>
    <section class="cm-panel" :aria-busy="Boolean(pending)">
      <header class="cm-header">
        <div><p class="cm-eyebrow">创意工作台</p><h2 :id="`${uid}-title`">创作记忆</h2></div>
        <button ref="closeButton" class="cm-close" type="button" aria-label="关闭创作记忆" :disabled="Boolean(pending)" @click="onCancel">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
        </button>
      </header>
      <p class="cm-intro">仅在此设备为当前已连接的哇浪账号保存偏好和约束，不同步云端。连续对话中的相关记忆会交给所选模型参考，当前请求优先。</p>
      <p class="cm-message" v-if="error" role="alert">{{ error }}</p>
      <p class="cm-note" v-if="status" role="status">{{ status }}</p>
      <p class="cm-note" v-if="pending" role="status">{{ pending === 'list' ? '正在读取记忆…' : '正在处理…' }}</p>
      <template v-if="state">
        <div class="cm-toolbar">
          <button ref="newButton" class="cm-primary" type="button" data-memory="new" :disabled="Boolean(pending || confirmation)" @click="startNew">＋ 新建记忆</button>
          <button type="button" data-memory="backup" :aria-describedby="`${uid}-backup-note`" :aria-disabled="pending === 'backup' || undefined" :disabled="Boolean((pending && pending !== 'backup') || confirmation) || !selected.length" @keyup.space.stop @click="download">备份所选{{ selected.length ? ` (${selected.length})` : '' }}</button>
          <button ref="restoreButton" type="button" data-memory="import" :disabled="Boolean(pending || confirmation)" @click="fileInput?.click()">从备份恢复</button>
          <button ref="resetButton" class="cm-danger" type="button" data-memory="reset" :disabled="Boolean(pending || confirmation) || !entries.length" @click="ask('reset')">重置</button>
          <button class="cm-refresh" type="button" aria-label="刷新记忆" :disabled="Boolean(pending || confirmation)" @click="run('list')">刷新</button>
          <input ref="fileInput" data-memory="file" type="file" accept=".json,application/json" hidden @change="onFile" />
        </div>
        <p :id="`${uid}-backup-note`" class="cm-note">备份为本机明文 JSON，含所选创作偏好与约束，请妥善保管。</p>
        <div v-if="confirmation" class="cm-confirm" role="group" :aria-labelledby="`${uid}-confirm`">
          <h3 :id="`${uid}-confirm`">{{ confirmTitle }}</h3>
          <p>{{ confirmText }}</p>
          <div class="cm-controls">
            <button ref="cancelButton" type="button" :disabled="Boolean(pending)" @click="cancelConfirmation">取消</button>
            <button class="cm-danger cm-confirm-action" type="button" data-memory="confirm" :disabled="Boolean(pending)" @click="confirmAction">{{ confirmTitle }}</button>
          </div>
        </div>
        <form v-if="editing && !confirmation" class="cm-form" aria-label="新建记忆" @submit.prevent="create">
          <div class="cm-form-row">
            <label>分类<select v-model="draft.category"><option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option></select></label>
            <label>类型<select v-model="draft.kind"><option value="preference">偏好</option><option value="constraint">约束</option></select></label>
          </div>
          <label>主题<input ref="labelInput" v-model.trim="draft.label" required maxlength="36" placeholder="例如：文案语气" /></label>
          <label>内容<textarea v-model.trim="draft.value" rows="2" required maxlength="180" placeholder="例如：简洁、温和"></textarea></label>
          <div class="cm-controls">
            <button type="button" :disabled="Boolean(pending)" @click="cancelNew">取消</button>
            <button class="cm-primary" type="submit" :disabled="Boolean(pending) || !draft.label || !draft.value">保存记忆</button>
          </div>
        </form>
        <div v-if="!entries.length && !editing" class="cm-empty">
          <strong>还没有创作记忆</strong><p>可以手动新建，也可以在连续对话中明确说明之后要沿用的偏好，例如「以后写文案时，语气简洁温和」。</p>
        </div>
        <div v-if="entries.length" class="cm-list">
          <label class="cm-all"><input type="checkbox" :checked="selected.length === entries.length" :indeterminate.prop="selected.length > 0 && selected.length < entries.length" :disabled="Boolean(pending || confirmation)" @change="selected = $event.target.checked ? entries.map(entry => entry.id) : []" /> 选择全部 · {{ entries.length }} 条</label>
          <ul>
            <li v-for="entry in entries" :key="entry.id" data-memory="item">
              <input type="checkbox" v-model="selected" :value="entry.id" :aria-label="`选择备份：${entry.label}`" :disabled="Boolean(pending || confirmation)" />
              <div class="cm-item-text"><h3>{{ entry.label }}</h3><p>{{ entry.value }}</p><small>{{ categories[entry.category] }} · {{ entry.kind === 'constraint' ? '约束' : '偏好' }} · {{ entry.source === 'model' ? '对话提取' : '手动新建' }}</small></div>
              <button class="cm-danger" type="button" :aria-label="`删除：${entry.label}`" :disabled="Boolean(pending || confirmation)" @click="ask('delete', entry, $event.currentTarget)">删除</button>
            </li>
          </ul>
        </div>
      </template>
      <div v-else-if="!pending" class="cm-empty">
        <strong>{{ signedOut ? '当前没有可验证的哇浪账号' : '暂时无法显示创作记忆' }}</strong>
        <p>{{ signedOut ? '请前往设置连接账号；离线或未登录时不读取、保存或引用任何账号的记忆。' : '重新读取后可以继续操作。' }}</p>
        <button type="button" @click="run('list')">重新读取</button>
      </div>
      <footer>只有内置适配器的自有对话模型会自动提取；明确表达长期偏好时，可能额外发起一次模型请求。删除、重置或恢复不删除对话记录，也不会撤回已发送给模型的内容。</footer>
    </section>
  </dialog>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useId } from 'vue'
import { creationMemoryCategories as categories, useCreationMemory } from '../composables/useCreationMemory.js'

const emit = defineEmits(['close'])
const uid = useId()
const dialog = ref(null)
const closeButton = ref(null)
const newButton = ref(null)
const restoreButton = ref(null)
const resetButton = ref(null)
const cancelButton = ref(null)
const labelInput = ref(null)
const fileInput = ref(null)
const editing = ref(false)
const draft = reactive({ category:'writing',kind:'preference',label:'',value:'' })
const confirmation = shallowRef(null)
const { state, pending, error, status, signedOut, selected, entries, run, preview, download, restore } = useCreationMemory()
const confirmTitle = computed(() => ({ delete:'删除记忆',reset:'重置记忆',restore:'替换并恢复' })[confirmation.value?.type])
const confirmText = computed(() => {
  const current = confirmation.value
  if (current?.type === 'delete') return `删除「${current.entry.label}」？之后的新对话不会再引用这条记忆。`
  if (current?.type === 'reset') return `清空当前账号在此设备的 ${entries.value.length} 条记忆。此操作无法撤销，建议先备份。`
  return `此文件包含 ${current?.preview.incoming} 条记忆。确认后会替换当前账号在此设备的全部 ${current?.preview.existing} 条记忆，不合并；未选入备份的旧记忆不会保留。`
})

onMounted(() => {
  dialog.value.showModal()
  closeButton.value.focus()
  void run('list')
})
onBeforeUnmount(() => { if (dialog.value?.open) dialog.value.close() })
function onCancel() {
  if (pending.value) return
  if (confirmation.value) return cancelConfirmation()
  if (editing.value) return cancelNew()
  emit('close')
}
function startNew() {
  error.value = status.value = ''
  Object.assign(draft,{category:'writing',kind:'preference',label:'',value:''})
  editing.value = true
  nextTick(() => labelInput.value?.focus())
}
function cancelNew() {
  editing.value = false
  nextTick(() => newButton.value?.focus())
}
async function create() {
  if (await run('create',{...draft})) {
    status.value = '记忆已保存。'
    cancelNew()
  }
}
function ask(type, entry, trigger, checkedFile) {
  editing.value = false
  error.value = status.value = ''
  confirmation.value = { type,entry,trigger,...checkedFile }
  nextTick(() => cancelButton.value?.focus())
}
function cancelConfirmation() {
  const trigger = confirmation.value?.trigger
  confirmation.value = null
  nextTick(() => (trigger?.isConnected && !trigger.disabled ? trigger : (newButton.value || closeButton.value))?.focus())
}
async function onFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  const result = await preview(file)
  if (result) ask('restore',null,restoreButton.value,{ file,preview:result })
}
async function confirmAction() {
  const current = confirmation.value
  if (!current) return
  const result = current.type === 'restore' ? await restore(current.file)
    : await run(current.type,current.entry ? { id:current.entry.id } : {})
  if (result || !state.value) cancelConfirmation()
  if (result) status.value = ({ delete:'已删除这条记忆。',reset:'已清空创作记忆。',restore:'记忆已恢复；原有记忆已替换。' })[current.type]
}
</script>

<style scoped>
.cm-dialog { width:min(620px,calc(100vw - 28px)); max-height:calc(100dvh - 28px); margin:auto; padding:0; border:1px solid var(--ch-card-border); border-radius:20px; background:var(--ch-card); color:var(--ch-text); box-shadow:var(--ch-shadow); overflow:auto; overscroll-behavior:contain; }
.cm-dialog::backdrop { background:rgb(12 16 25 / .58); }
.cm-panel { display:grid; gap:14px; padding:clamp(14px,3vw,24px); }
.cm-header, .cm-toolbar, .cm-controls { display:flex; align-items:center; gap:8px; }
.cm-header { justify-content:space-between; }
.cm-toolbar { flex-wrap:wrap; }
.cm-controls { justify-content:flex-end; }
.cm-refresh { margin-inline-start:auto; }
h2, h3, p { margin:0; }
h2 { font-size:24px; line-height:1.2; }
h3 { font-size:14px; font-weight:650; }
.cm-eyebrow, .cm-note, .cm-intro, .cm-empty p, small, footer { color:var(--ch-muted); }
.cm-eyebrow, small, footer { font-size:12px; }
.cm-eyebrow { margin-block-end:4px; }
.cm-note, .cm-intro, .cm-empty p, .cm-confirm p { font-size:13px; }
button { min-height:34px; padding:0 10px; color:inherit; background:var(--ch-chip); border:1px solid var(--ch-card-border); border-radius:8px; font:inherit; font-size:13px; white-space:nowrap; cursor:pointer; }
button:hover:not(:disabled) { background:var(--ch-chip-hover); }
button:disabled { opacity:.5; cursor:default; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline:2px solid var(--ch-accent); outline-offset:2px; }
.cm-close { display:grid; width:34px; padding:0; place-items:center; }
.cm-close svg { width:17px; height:17px; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; }
.cm-primary { background:var(--ch-selected); border-color:color-mix(in srgb,var(--ch-accent) 50%,transparent); }
.cm-danger, .cm-message { color:var(--ch-danger); }
.cm-confirm, .cm-form, .cm-empty { display:grid; gap:10px; padding:14px; border:1px solid var(--ch-card-border); border-radius:12px; background:var(--ch-chip); }
.cm-confirm { border-color:color-mix(in srgb,var(--ch-danger) 48%,transparent); }
.cm-confirm-action { border-color:currentColor; }
.cm-empty { justify-items:start; }
.cm-form label { display:grid; gap:4px; }
.cm-form-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
.cm-form :is(input, select, textarea) { width:100%; min-width:0; min-height:34px; padding:6px 8px; background:var(--ch-card); color:var(--ch-text); font:inherit; border:1px solid var(--ch-card-border); border-radius:8px; }
textarea { resize:vertical; }
.cm-all { display:flex; align-items:center; gap:8px; color:var(--ch-muted); font-size:13px; padding:0 8px 6px; }
input[type=checkbox] { margin:0; accent-color:var(--ch-accent); }
ul { display:grid; gap:6px; padding:0; margin:0; list-style:none; }
li { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:start; gap:10px; padding:10px 8px; border-block-start:1px solid var(--ch-card-border); }
li input { margin-block-start:5px !important; }
.cm-item-text { overflow-wrap:anywhere; }
.cm-item-text p { margin:2px 0; }
</style>
