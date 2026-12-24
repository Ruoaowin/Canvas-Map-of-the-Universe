<script setup>
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'

const states = { enabled: '已启用', disabled: '已停用', quarantined: '已隔离', draining: '正在停用', upgrading: '正在升级' }
const groups = { agents: '智能体', tools: '工具', nodes: '画布节点', resources: '资源' }
const permissions = {
  'assets.readSelected': '读取所选素材', 'canvas.ownNode': '编辑本包的画布节点',
  'jobs.local': '运行本地任务', 'artifacts.createInProject': '在当前项目创建产物',
  'connector.photoshop': '连接 Photoshop', 'model.restoreWithConfirmation': '确认后调用模型修复',
}
const unsupported = ['model.restoreWithConfirmation']
const messages = {
  SIGNATURE_INVALID: '签名无效或发布者尚未登记，请向发布者核对。', PACKAGE_INVALID: '包格式无效，请选择正式签名的 .wlplugin 文件。',
  CONTENT_MISMATCH: '包内容已变化，请刷新列表并重新选择。', SCHEMA_INVALID: '数据格式不符合要求，请核对清单或设置。',
  DEPENDENCY_MISSING: '当前工作台缺少必要能力。', HOST_INCOMPATIBLE: '当前工作台不支持此包版本。',
  STATE_INCOMPATIBLE: '新版与现有节点、端口或状态不兼容。', ID_COLLISION: '发布者或版本摘要与已有记录冲突。',
  REVISION_CONFLICT: '版本或配置已变化，请关闭并刷新列表后重试。', BUNDLE_BUSY: '还有任务在运行，请等待任务结束后再操作。',
  STALE_HANDLE: '选包已失效，请重新选择。', PERMISSION_DENIED: '未获得所需权限，请检查授权。',
  LIMIT_EXCEEDED: '压缩包超出限制：单包最大 128MB，解压总量最大 512MB。',
  UNSUPPORTED_FILE: '请拖入 .wlplugin 或 .zip 插件压缩包。', PACKAGE_INVALID: '包格式无效或已损坏，请使用正式签名的 .wlplugin 插件包。',
}
const items = shallowRef([])
const filter = ref('all'), query = ref(''), busy = ref(false), error = ref(''), notice = ref('')
const dragging = ref(false), dragDepth = ref(0), workLabel = ref('')
const modal = ref(null), page = ref(''), selected = shallowRef(null), pending = shallowRef(null), grants = ref([])
const draft = ref({}), raw = ref('')
const enabledCount = computed(() => items.value.filter(x => x.state === 'enabled').length)
const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return items.value.filter(x => (filter.value === 'all' || filter.value === x.state) &&
    [x.bundleId,x.name,x.publisherId].some(s => s?.toLowerCase().includes(q)))
})
const requested = computed(() => [...(pending.value?.permissions ?? []), ...(pending.value?.optionalPermissions ?? [])])
const removed = computed(() => (selected.value?.grants ?? []).filter(p => !requested.value.includes(p)))
const approved = computed(() => pending.value?.signatureValid && pending.value.compatible && pending.value.packageRef &&
  pending.value.permissions.every(p => grants.value.includes(p)))
const fields = computed(() => selected.value?.config?.schema?.properties ?? {})
const simpleConfig = computed(() => Object.keys(fields.value).length && Object.values(fields.value).every(f =>
  ['integer','number','string','boolean'].includes(f?.type) || ['number','string','boolean'].includes(typeof f?.const)))

async function rpc(method, params = {}) {
  if (!window.walangxDesktop?.pluginManage) throw new Error('请在支持捆绑包的桌面版中打开此页。')
  const res = await window.walangxDesktop.pluginManage(method,params)
  if (!res?.ok) throw res?.error ?? new Error('工作台未返回结果，请重试。')
  return res.data
}
async function run(task,label='') {
  if (busy.value) return
  busy.value = true; workLabel.value = label
  error.value = notice.value = ''
  try { await task() }
  catch (err) {
    const detail = err?.code === 'NOT_FOUND' && page.value === 'rollback' ? '没有可回滚的版本。' : messages[err?.code] || err?.message || '操作失败，请重试。'
    error.value = detail + (err?.code ? ` (${err.code})` : '')
  } finally { busy.value = false; workLabel.value = '' }
}
async function reload() { items.value = (await rpc('bundles.list')).items }
onMounted(() => run(reload))

function close() {
  modal.value?.close()
  page.value = error.value = raw.value = ''
  selected.value = pending.value = null
  draft.value = {}
  grants.value = []
}
async function show(kind, item) {
  selected.value = item
  page.value = kind
  notice.value = error.value = ''
  if (kind === 'settings') {
    raw.value = JSON.stringify(item.config.values,null,2)
    draft.value = JSON.parse(raw.value)
  }
  await nextTick()
  if (modal.value && !modal.value.open) modal.value.showModal()
}
async function acceptInspection(info,target=null) {
  if (info.cancelled) return
  if (target && info.bundleId !== target.bundleId) throw new Error('请选择同一捆绑包的新版文件。')
    const current = items.value.find(x => x.bundleId === info.bundleId)
    if (current && current.publisherId !== info.publisherId) throw new Error(messages.ID_COLLISION)
    if (current?.state === 'quarantined') throw new Error('请先移除已隔离的捆绑包。')
    pending.value = info
    grants.value = (current?.grants ?? []).filter(p => requested.value.includes(p) && !unsupported.includes(p))
    await show(current ? 'upgrade' : 'install',current)
}
function pick(target) {
  return run(async () => {
    const info = await rpc('bundles.pick')
    await acceptInspection(info,target)
  })
}
function hasDraggedFiles(event){ return Array.from(event?.dataTransfer?.types || []).includes('Files') }
function onDragEnter(event){
  if(busy.value||page.value||!hasDraggedFiles(event))return
  dragDepth.value+=1;dragging.value=true
}
function onDragOver(event){
  if(busy.value||page.value||!hasDraggedFiles(event))return
  event.dataTransfer.dropEffect='copy'
}
function onDragLeave(event){
  if(!dragDepth.value)return
  dragDepth.value=Math.max(0,dragDepth.value-1)
  if(!dragDepth.value)dragging.value=false
}
function resetDrag(){dragDepth.value=0;dragging.value=false}
function onDrop(event){
  resetDrag()
  if(busy.value||page.value)return
  return run(async () => {
    const files=[...(event.dataTransfer?.files || [])]
    if(files.length!==1)throw new Error('一次只支持拖入一个插件压缩包。')
    const file=files[0]
    if(!/\.(wlplugin|zip)$/i.test(file.name || ''))throw Object.assign(new Error('请拖入 .wlplugin 或 .zip 插件压缩包。'),{code:'UNSUPPORTED_FILE'})
    if(file.size>128*1024*1024)throw Object.assign(new Error(),{code:'LIMIT_EXCEEDED'})
    const bytes=new Uint8Array(await file.arrayBuffer())
    const info=await rpc('bundles.dropInspect',{name:file.name,type:file.type,bytes})
    await acceptInspection(info)
  },'正在校验签名并解压解析压缩包…')
}
function change(method, params, success) {
  return run(async () => {
    await rpc(method,params)
    close()
    notice.value = success
    window.dispatchEvent(new CustomEvent('walangx:plugins-changed'))
    await reload()
  })
}
function install() {
  if (!approved.value) return
  const {bundleId,packageRef,digest} = pending.value
  const old = selected.value
  return change(old ? 'bundles.upgrade' : 'bundles.install',{
    bundleId,packageRef,digest,grants:[...grants.value],...(old ? {fromVersion:old.version} : {}),
  },old ? '已升级捆绑包。' : '已安装，启用后即可使用。')
}
function toggle({bundleId,digest,state}) {
  if (state === 'enabled') return change('bundles.disable',{bundleId,mode:'checkpoint'},'已提交停用请求。')
  if (state === 'disabled') return change('bundles.enable',{bundleId,digest},'已启用捆绑包。')
}
function confirmAction() {
  const {bundleId,digest} = selected.value
  return change(`bundles.${page.value}`,{bundleId,expectedDigest:digest},page.value === 'rollback' ? '已回滚到上一版本。' : '已卸载，项目数据已保留。')
}
function save() {
  const {bundleId,config} = selected.value
  let values
  try {
    values = JSON.parse(simpleConfig.value ? JSON.stringify(draft.value) : raw.value)
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error()
  } catch { error.value = '请输入有效的 JSON 对象。'; return }
  return change('config.update',{bundleId,expectedConfigRevision:config.configRevision,values},'设置已保存。')
}
</script>

<template>
  <section class="studio-card bundles" :class="{ 'is-dragging': dragging, 'is-dropping': busy && !!workLabel }" aria-labelledby="bundles-title" :aria-busy="busy" @dragenter.prevent.stop="onDragEnter" @dragover.prevent.stop="onDragOver" @dragleave.prevent.stop="onDragLeave" @drop.prevent.stop="onDrop">
    <header class="spread">
      <div>
        <div class="line"><h3 id="bundles-title">智能体捆绑包</h3><span class="count">已安装 {{ items.length }} · 启用 {{ enabledCount }}</span></div>
        <p>统一管理智能体、专属工具、提示词、画布节点与资源。</p>
      </div>
      <button class="primary" type="button" :disabled="busy" @click="pick()">＋ 安装捆绑包</button>
    </header>
    <div class="spread">
      <label class="search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="m16 16 6 6"/></svg>
        <input v-model="query" type="search" placeholder="搜索名称或发布者" aria-label="搜索捆绑包名称、ID 或发布者" />
      </label>
      <div class="filters" role="group" aria-label="筛选状态">
        <button v-for="(label,key) in {all:'全部',enabled:'已启用',disabled:'已停用'}" :key="key" type="button" :aria-pressed="filter === key" @click="filter = key">{{ label }}</button>
      </div>
    </div>
    <p v-if="!page && error" class="danger" role="alert">{{ error }}</p>
    <p v-if="!page && (busy || notice)" role="status">{{ busy ? (workLabel || '正在处理…') : notice }}</p>
    <div v-if="!visible.length && !busy && !error" class="empty">
      <strong>{{ items.length ? '没有匹配的捆绑包' : '还没有安装捆绑包' }}</strong>
      <p v-if="!items.length">将已签名的 .wlplugin 或插件压缩包拖到此处，自动校验签名、解压解析，核对发布者和权限后再安装。</p>
      <button v-else type="button" @click="query = ''; filter = 'all'">清除筛选</button>
    </div>
    <article v-for="item in visible" :key="item.bundleId" class="entry">
      <div class="line identity">
        <span class="icon"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="m2 10 14-7 14 7-14 7zM2 16l14 7 14-7M2 22l14 7 14-7"/></svg></span>
        <div><strong>{{ item.name || item.bundleId }}</strong> <small>v{{ item.version }}</small><p>{{ item.publisherId }}</p><small>{{ item.bundleId }}</small></div>
      </div>
      <div class="summary">{{ item.agents.length }} 个智能体 · {{ item.tools.length }} 个工具 · {{ item.nodes.length }} 个节点
        <p>{{ item.agents.map(a => a.title).join('、') }}</p>
      </div>
      <div class="line actions">
        <button class="switch" type="button" role="switch" :aria-label="`启用 ${item.name || item.bundleId}`" :aria-checked="item.state === 'enabled'" :disabled="busy || !['enabled','disabled'].includes(item.state)" @click="toggle(item)">
          {{ states[item.state] || item.state }}<span aria-hidden="true"></span>
        </button>
        <button type="button" :disabled="busy" @click="show('details',item)">管理 ﹀</button>
        <button class="more" type="button" :disabled="busy" :aria-label="`${item.name || item.bundleId} 的更多操作`" @click="show('actions',item)">•••</button>
      </div>
    </article>
    <footer class="spread"><span>停用或卸载后，已有节点保留为只读预览，项目资产和历史成果仍可导出。</span><button type="button" :disabled="busy" @click="run(reload)">刷新列表</button></footer>

    <div v-if="dragging && !busy && !page" class="bundle-drop-overlay" aria-hidden="true">
      <span class="bundle-drop-icon"><svg viewBox="0 0 32 32"><path d="m4 10 12-6 12 6-12 6zM4 16l12 6 12-6M4 22l12 6 12-6M16 4v10"/><path d="M12 9h8"/></svg></span>
      <strong>松开导入插件压缩包</strong>
      <p>.wlplugin / .zip · 自动校验签名、解压解析并进入安装确认</p>
    </div>

    <dialog ref="modal" aria-labelledby="bundle-dialog-title" @cancel.stop.prevent="!busy && close()" @keydown.esc.stop>
      <div v-if="page" class="sheet">
        <div class="spread">
          <h3 id="bundle-dialog-title">{{ {install:'安装捆绑包',upgrade:'升级捆绑包',details:'捆绑包详情',actions:'更多操作',settings:'捆绑包设置',rollback:'回滚版本',uninstall:'卸载捆绑包'}[page] }}</h3>
          <button type="button" :disabled="busy" @click="close">{{ page === 'details' || page === 'actions' ? '关闭' : '取消' }}</button>
        </div>
        <template v-if="pending">
          <strong>{{ pending.bundleId }} · {{ selected ? `v${selected.version} → ` : '' }}v{{ pending.version }}</strong>
          <p>发布者：{{ pending.publisherId }} · {{ pending.signatureValid ? '签名有效' : '签名未通过' }}</p>
          <small>SHA-256：{{ pending.digest }}</small>
          <p v-for="issue in pending.issues" :key="issue.code + issue.field" class="danger">{{ messages[issue.code] || issue.code }} {{ issue.field }}</p>
          <p v-if="pending.dependencies?.length">依赖：{{ pending.dependencies.map(d => `${d.id} ${d.range}${d.optional ? '（可选）' : ''}`).join('、') }}</p>
          <fieldset v-if="requested.length" :disabled="busy || !pending.signatureValid || !pending.compatible">
            <legend>确认以下授权</legend>
            <label v-for="p in requested" :key="p" class="line permission">
              <input v-model="grants" type="checkbox" :value="p" :disabled="unsupported.includes(p)" />
              <span>{{ permissions[p] || p }} · {{ pending.permissions.includes(p) ? '必需' : '可选' }}{{ unsupported.includes(p) ? '（暂不支持）' : '' }}<small>{{ p }}</small></span>
              <b v-if="selected && !selected.grants.includes(p)">新增</b>
            </label>
          </fieldset>
          <p v-if="removed.length">升级后移除：{{ removed.map(p => permissions[p] || p).join('、') }}</p>
          <button class="primary" type="button" :disabled="busy || !approved" @click="install">{{ selected ? '确认升级' : '确认安装（暂不启用）' }}</button>
        </template>
        <template v-else-if="selected">
          <strong>{{ selected.name || selected.bundleId }} · v{{ selected.version }}</strong>
          <p>{{ selected.bundleId }} · 发布者：{{ selected.publisherId }}</p>
          <template v-if="page === 'details' || page === 'actions'">
            <template v-if="page === 'details'">
              <small>SHA-256：{{ selected.digest }}</small>
              <div v-for="(title,key) in groups" :key="key"><b>{{ title }}</b><p>{{ selected[key].map(x => x.title || x.id || x).join('、') || '无' }}</p></div>
              <div><b>已授权</b><p>{{ selected.grants.map(p => permissions[p] || p).join('、') || '无' }}</p></div>
              <p v-for="entry in selected.unavailable" :key="entry.kind+entry.id" class="danger">{{ entry.id }}：{{ messages[entry.reason] || entry.reason }}</p>
            </template>
            <div class="line">
              <template v-if="selected.state !== 'quarantined'">
                <button type="button" :disabled="busy || !selected.config?.values" @click="show('settings',selected)">设置</button>
                <button type="button" :disabled="busy" @click="pick(selected)">选择升级包</button>
                <button type="button" :disabled="busy || selected.canRollback === false" @click="show('rollback',selected)">回滚</button>
              </template>
              <button class="danger" type="button" :disabled="busy || !['disabled','quarantined'].includes(selected.state)" @click="show('uninstall',selected)">卸载</button>
            </div>
            <p v-if="selected.state === 'enabled'">卸载前请先停用。</p>
          </template>
          <form v-else-if="page === 'settings'" @submit.prevent="save">
            <template v-if="simpleConfig">
              <label v-for="(f,key) in fields" :key="key" class="field">{{ f.title || key }}
                <input v-if="f.const !== undefined" :value="f.const" readonly />
                <select v-else-if="f.enum" v-model="draft[key]" :disabled="busy"><option v-for="v in f.enum" :key="v" :value="v">{{ v }}</option></select>
                <input v-else-if="f.type === 'boolean'" v-model="draft[key]" type="checkbox" :disabled="busy" />
                <input v-else-if="f.type === 'string'" v-model="draft[key]" :maxlength="f.maxLength" :minlength="f.minLength" :disabled="busy" />
                <input v-else v-model.number="draft[key]" type="number" :step="f.type === 'integer' ? 1 : 'any'" :min="f.minimum" :max="f.maximum" :disabled="busy" />
              </label>
            </template>
            <label v-else>公开配置（JSON）<textarea v-model="raw" rows="10" spellcheck="false" :disabled="busy"></textarea></label>
            <p>仅填写公开配置，不要输入密码或密钥。更改配置后需重新确认相关审核。</p>
            <button class="primary" type="submit" :disabled="busy">保存设置</button>
          </form>
          <template v-else>
            <p>{{ page === 'rollback' ? '将切换到上一次升级前的版本，当前版本会被移除。' : '将移除捆绑包和授权。项目节点保留为只读预览，已有成果仍可导出。' }}</p>
            <button type="button" class="danger" :disabled="busy" @click="confirmAction">{{ page === 'rollback' ? '确认回滚' : '确认卸载' }}</button>
          </template>
        </template>
        <p v-if="error" class="danger" role="alert">{{ error }}</p>
        <p v-if="busy" role="status">正在处理…</p>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.bundles { position:relative; container-type:inline-size; margin-top:16px; min-width:0; overflow-wrap:anywhere; color:var(--ink); font-size:13px; line-height:1.55; border-radius:14px; transition:box-shadow .16s ease; }
.bundles.is-dragging { box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 68%,transparent),0 0 32px color-mix(in srgb,var(--accent) 18%,transparent); }
.bundle-drop-overlay { position:absolute; z-index:20; inset:0; display:grid; place-items:center; align-content:center; gap:8px; padding:24px; text-align:center; pointer-events:none; border:1.5px dashed color-mix(in srgb,var(--accent) 75%,transparent); border-radius:14px; background:radial-gradient(120% 120% at 50% 0,color-mix(in srgb,var(--accent) 20%,transparent),transparent 62%),color-mix(in srgb,var(--panel) 92%,transparent); color:var(--ink); backdrop-filter:blur(5px); box-shadow:inset 0 0 36px color-mix(in srgb,var(--accent) 10%,transparent); animation:bundle-drop-in .16s ease-out; }
.bundle-drop-icon { display:grid; place-items:center; width:52px; height:52px; border-radius:15px; color:var(--on-primary,#fff); background:linear-gradient(145deg,var(--accent),color-mix(in srgb,var(--accent) 68%,#6f8cff)); box-shadow:0 10px 26px color-mix(in srgb,var(--accent) 32%,transparent),inset 0 1px 0 rgba(255,255,255,.25); }
.bundle-drop-icon svg { width:29px; height:29px; stroke-width:1.55; }
.bundle-drop-overlay strong { font-size:16px; font-weight:700; letter-spacing:.02em; }
.bundle-drop-overlay p { margin:0; color:var(--muted); font-size:12px; }
.bundles.is-dropping { opacity:.82; }
@keyframes bundle-drop-in { from { opacity:0; transform:scale(.985); } to { opacity:1; transform:scale(1); } }
.bundles * { box-sizing:border-box; min-width:0; }
.bundles h3,.bundles p { margin:0; }
.bundles h3 { font-size:15px; }
.bundles p,small,footer { color:var(--muted); font-size:12px; }
.bundles header p { margin-top:4px; }
.bundles svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; flex:none; }
.line,.spread,.search { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.spread { justify-content:space-between; }
.count { border-radius:16px; padding:2px 10px; color:var(--muted); font-size:12px; background:color-mix(in srgb,currentColor 9%,transparent); }
.bundles :is(button,input,select,textarea),fieldset,.search { border:1px solid var(--line); border-radius:var(--r-sm); color:inherit; background:var(--bg); font:inherit; margin:0; padding:6px 12px; }
.bundles button { min-height:34px; background:var(--panel); cursor:pointer; }
.bundles button:hover:not(:disabled) { background:var(--field-hover); border-color:var(--accent); }
.bundles :disabled { opacity:.58; cursor:not-allowed; }
.bundles :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.bundles .primary { background:var(--primary); color:var(--on-primary); padding:7px 18px; border-color:transparent; font-weight:600; }
.bundles .primary:hover:not(:disabled) { background:var(--wb-action-hover,var(--primary)); }
.search { width:min(100%,302px); color:var(--muted); flex-wrap:nowrap; }
.search input { width:100%; border:none; background:transparent; padding:0; color:var(--ink); }
.search input::placeholder { color:var(--placeholder); }
.filters { display:flex; flex-wrap:wrap; padding:3px; background:var(--bg); border-radius:var(--r-sm); }
.filters button { border:0; min-height:29px; background:transparent; color:var(--muted); padding:3px 16px; border-radius:6px; }
.filters button[aria-pressed=true] { background:var(--active); color:var(--active-ink); }
.entry,.empty { padding:14px 16px; background:var(--bg); border:1px solid var(--line); border-radius:var(--r-md); display:grid; gap:16px; align-items:center; grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto; }
.empty { grid-template-columns:1fr; justify-items:center; text-align:center; gap:6px; padding:26px 12px; }
.identity { flex-wrap:nowrap; gap:15px; }
.identity strong { font-size:15px; margin-right:6px; }
.icon { display:grid; place-items:center; width:50px; height:50px; flex:none; border-radius:14px; color:var(--accent); background:color-mix(in srgb,currentColor 16%,transparent); }
.icon svg { width:32px; height:32px; }
.summary p { margin-top:5px; }
.actions { gap:8px; }
.bundles .switch,.bundles .more { background:transparent; border-color:transparent; padding:4px; color:var(--muted); }
.bundles .switch { display:flex; align-items:center; gap:14px; margin-right:18px; }
.switch span { display:block; width:39px; height:22px; background:color-mix(in srgb,var(--ink) 28%,var(--bg)); border-radius:20px; padding:3px; }
.switch span::before { content:''; display:block; width:16px; height:16px; background:var(--ink); border-radius:50%; }
.bundles .switch[aria-checked=true] { color:var(--success); }
.switch[aria-checked=true] span { background:var(--accent); }
.switch[aria-checked=true] span::before { transform:translateX(17px); background:var(--bg); }
.bundles .danger { color:var(--danger); }
.bundles dialog { width:min(500px,92vw); max-height:84vh; padding:0; color:var(--ink); background:var(--panel); border:1px solid var(--line); border-radius:var(--r-md); box-shadow:var(--wb-float-shadow); margin:auto; }
dialog::backdrop { background:var(--wb-scrim,rgba(4,6,10,.62)); }
.sheet,form { display:grid; gap:12px; }
.sheet { padding:20px; }
.sheet .spread { border-bottom:1px solid var(--line-soft); padding-bottom:12px; }
.permission { min-height:44px; cursor:pointer; flex-wrap:nowrap; }
.permission small { display:block; }
.permission b { color:var(--accent); }
.field { display:grid; align-items:center; gap:10px; grid-template-columns:1fr 2fr; }
.bundles input[type=checkbox] { width:16px; height:16px; accent-color:var(--accent); flex:none; }
.bundles textarea { display:block; width:100%; resize:vertical; font-family:monospace; }
@container (max-width:760px) {
  .entry { grid-template-columns:1fr auto; gap:10px; }
  .summary { grid-column:1/-1; grid-row:2; }
  .bundles .switch { margin-right:0; }
}
@container (max-width:540px) {
  .entry { grid-template-columns:1fr; }
  .actions { justify-content:space-between; }
  .search { width:100%; }
}
</style>
