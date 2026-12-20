import { computed, onBeforeUnmount, ref } from 'vue'

const endpoint = '/api/desktop/memory'
const maxBackup = 128 * 1024
export const creationMemoryCategories = { writing:'文案', image:'画面', video:'视频', audio:'声音', delivery:'交付', accessibility:'无障碍' }

export function useCreationMemory() {
  const state = ref(null)
  const pending = ref('')
  const error = ref('')
  const status = ref('')
  const signedOut = ref(false)
  const selected = ref([])
  const entries = computed(() => state.value?.entries || [])
  let alive = true
  onBeforeUnmount(() => { alive = false })
  function accept(result) {
    if (state.value?.scope !== result.scope) selected.value = []
    state.value = result
    selected.value = selected.value.filter(id => entries.value.some(entry => entry.id === id))
  }
  async function run(action, extra, readExtra) {
    if (pending.value || (action !== 'list' && !state.value)) return null
    const base = state.value
    pending.value = action
    error.value = status.value = ''
    try {
      const params = readExtra ? await readExtra() : extra
      const response = await fetch(endpoint + (action === 'list' ? '' : `/${action}`), {
        method:action === 'list' ? 'GET' : 'POST', cache:'no-store',
        ...(action === 'list' ? {} : { headers:{ 'Content-Type':'application/json' },
          body:JSON.stringify({ scope:base.scope, revision:base.revision, ...params }) }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result) throw Object.assign(new Error(result?.error || '暂时无法读取本机记忆，请重试。'), { status:response.status })
      if (!alive) return null
      signedOut.value = false
      if (Array.isArray(result.entries) && typeof result.scope === 'string') accept(result)
      return result
    } catch (reason) {
      if (!alive) return null
      if ([401,409].includes(reason.status)) {
        state.value = null
        selected.value = []
      }
      signedOut.value = reason.status === 401
      error.value = reason.message || '操作失败，请重试。'
      return null
    } finally { pending.value = '' }
  }
  function preview(file) {
    return run('restore-preview',null,async () => {
      if (!file || file.size < 1 || file.size > maxBackup) throw new Error('请选择不超过 128 KB 的创作记忆 JSON 备份。')
      let backup
      try { backup = JSON.parse(await file.text()) } catch { throw new Error('无法读取备份：文件不是有效 JSON。') }
      return { backup }
    })
  }
  async function download() {
    const result = await run('backup',{ ids:[...selected.value] })
    if (!result) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{ type:'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `创作记忆-${new Date().toISOString().slice(0,10)}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url),1000)
    status.value = '已生成所选记忆的本机备份。'
  }
  async function restore(file) {
    return run('restore',null,async () => ({ backup:JSON.parse(await file.text()) }))
  }
  return { state, pending, error, status, signedOut, selected, entries, run, preview, download, restore }
}
