<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props=defineProps({
  modelValue:{type:String,default:''},
  options:{type:Array,default:()=>[]},
  disabled:{type:Boolean,default:false},
  theme:{type:String,default:'dark'},
})
const emit=defineEmits(['update:modelValue','settings'])
const open=ref(false),root=ref(null),trigger=ref(null),panel=ref(null),placement=ref('below')
const offset=ref({left:8,top:8,maxHeight:280})
const selected=computed(()=>props.options.find(item=>item.id===props.modelValue) || null)
const selectedLabel=computed(()=>selected.value?.label || '通用智能体')
function position(){
  const rect=trigger.value?.getBoundingClientRect()
  if(!rect)return
  const width=Math.min(288,Math.max(220,innerWidth-16))
  const measured=panel.value?.scrollHeight||220
  const below=Math.max(0,innerHeight-rect.bottom-12),above=Math.max(0,rect.top-12)
  const useAbove=above>=Math.min(measured,280) || above>below
  placement.value=useAbove?'above':'below'
  const room=useAbove?above:below
  const left=Math.max(8,Math.min(innerWidth-width-8,rect.right-width))
  offset.value={left,top:rect.bottom+8,bottom:innerHeight-rect.top+8,maxHeight:Math.max(104,Math.min(320,room-6))}
}
function toggle(){if(props.disabled)return;open.value=!open.value}
function close(restore=false){if(!open.value)return;open.value=false;if(restore)nextTick(()=>trigger.value?.focus({preventScroll:true}))}
function choose(id){emit('update:modelValue',id);close(true)}
function settings(){close();emit('settings')}
function outside(event){if(open.value&&!root.value?.contains(event.target)&&!panel.value?.contains(event.target))close()}
function keydown(event){if(event.key==='Escape'&&open.value){event.preventDefault();event.stopPropagation();close(true)}}
watch(open,async value=>{
  if(value){document.addEventListener('pointerdown',outside,true);window.addEventListener('resize',position);window.addEventListener('scroll',position,true);await nextTick();position()}else{cleanup()}
})
function cleanup(){document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true)}
watch(()=>props.disabled,value=>{if(value)close()})
onBeforeUnmount(cleanup)
</script>

<template>
  <div ref="root" class="home-agent-picker" :class="theme">
    <button ref="trigger" type="button" class="home-agent-trigger" :class="{ open, active: !!selected }" :disabled="disabled" :aria-expanded="open" aria-haspopup="listbox" aria-controls="home-agent-options" :title="selected?.label || '切换创作智能体'" @click="toggle">
      <svg class="home-agent-mark" viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="6" width="14" height="11" rx="4"/><path d="M10 3v3M7 11v1m6-1v1"/></svg>
      <span>{{ selectedLabel }}</span>
      <svg class="home-agent-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg>
    </button>
    <Teleport to="body">
      <Transition name="home-agent-pop">
        <section v-if="open" id="home-agent-options" ref="panel" class="home-agent-panel" :class="[theme,placement]" :style="{left:offset.left+'px',...(placement==='above'?{bottom:offset.bottom+'px'}:{top:offset.top+'px'}),width:Math.min(288,Math.max(220,innerWidth-16))+'px',maxHeight:offset.maxHeight+'px'}" role="dialog" aria-label="选择创作智能体" @click.stop @keydown.esc.stop.prevent="close(true)">
          <header><span>创作智能体</span><small>{{ options.length ? options.length + ' 个已启用角色' : '仅通用模式' }}</small></header>
          <div class="home-agent-list" role="listbox" aria-label="智能体">
            <button type="button" role="option" :aria-selected="!modelValue" class="home-agent-option" @click="choose('')">
              <span class="home-agent-option-icon general"><svg viewBox="0 0 20 20"><rect x="3" y="6" width="14" height="11" rx="4"/><path d="M10 3v3M7 11v1m6-1v1"/></svg></span>
              <span class="home-agent-option-copy"><strong>通用智能体</strong><small>默认创作助手</small></span>
              <svg v-if="!modelValue" class="home-agent-check" viewBox="0 0 20 20"><path d="m5 10.5 3.2 3.2L15 6.8"/></svg>
            </button>
            <button v-for="item in options" :key="item.id" type="button" role="option" :aria-selected="item.id===modelValue" class="home-agent-option" @click="choose(item.id)">
              <span class="home-agent-option-icon"><svg viewBox="0 0 20 20"><path d="M10 2.8 16.5 6v8L10 17.2 3.5 14V6L10 2.8Z"/><path d="m6.8 12.6 1.5-5.2 1.7 3 1.7-3 1.5 5.2"/></svg></span>
              <span class="home-agent-option-copy"><strong :title="item.label">{{ item.label }}</strong><small>{{ item.nodeId ? '画布节点专属工具' : '插件角色' }}</small></span>
              <svg v-if="item.id===modelValue" class="home-agent-check" viewBox="0 0 20 20"><path d="m5 10.5 3.2 3.2L15 6.8"/></svg>
            </button>
          </div>
          <div v-if="!options.length" class="home-agent-empty">
            <span class="home-agent-empty-icon"><svg viewBox="0 0 20 20"><path d="M3.5 6H8l1.5 1.7h7v8.3h-13z"/><path d="M10 11v3m0-3v0m-1.5 1.5h3"/></svg></span>
            <div><strong>还没有已启用的智能体</strong><small>请在桌面设置 → 插件中启用捆绑包</small></div>
            <button type="button" class="home-agent-settings" @click="settings">打开桌面设置</button>
          </div>
        </section>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.home-agent-picker{position:relative;display:inline-flex;align-items:center;min-width:0}
.home-agent-trigger{display:inline-flex;align-items:center;gap:6px;max-width:min(220px,34vw);min-height:30px;padding:4px 9px;border:1px solid var(--ch-card-border,rgba(255,255,255,.13));border-radius:999px;background:transparent;color:var(--ch-muted,#9ba8bd);font:inherit;font-size:12px;line-height:16px;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.home-agent-trigger:hover:not(:disabled),.home-agent-trigger.open{background:var(--ch-chip-hover,rgba(255,255,255,.08));color:var(--ch-text,#f4f7fc);border-color:rgba(142,173,230,.36)}
.home-agent-trigger.active{color:var(--ch-text,#e9effb)}
.home-agent-trigger:disabled{opacity:.5;cursor:not-allowed}
.home-agent-trigger:focus-visible{outline:2px solid #88b0ff;outline-offset:2px}
.home-agent-trigger span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.home-agent-mark,.home-agent-chevron{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.home-agent-chevron{width:13px;height:13px;margin-left:-1px;transition:transform .16s}
.home-agent-trigger.open .home-agent-chevron{transform:rotate(180deg)}
.home-agent-panel{position:fixed;z-index:12050;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:10px;overflow:auto;overscroll-behavior:contain;border:1px solid rgba(255,255,255,.13);border-radius:16px;background:radial-gradient(120% 90% at 85% 0,rgba(89,132,224,.14),transparent 55%),#1d2432;color:#f3f6fc;box-shadow:0 20px 52px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.06);font:12px/1.45 "Microsoft YaHei UI","Microsoft YaHei","Segoe UI",system-ui,sans-serif}
.home-agent-panel.light{border-color:rgba(28,44,74,.16);background:radial-gradient(120% 90% at 85% 0,rgba(86,137,235,.1),transparent 55%),#f8faff;color:#1b2639;box-shadow:0 18px 46px rgba(30,45,75,.2),inset 0 1px 0 #fff}
.home-agent-panel header{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:1px 4px 3px}
.home-agent-panel header span{font-size:11px;font-weight:650;letter-spacing:.08em;color:#94a4bd}
.home-agent-panel.light header span{color:#687990}
.home-agent-panel header small{font-size:10.5px;color:#8191aa}
.home-agent-list{display:grid;gap:3px}
.home-agent-option{display:flex;align-items:center;gap:9px;width:100%;min-height:43px;padding:6px 8px;border:1px solid transparent;border-radius:11px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .13s,border-color .13s}
.home-agent-option:hover{background:rgba(255,255,255,.065)}
.home-agent-panel.light .home-agent-option:hover{background:rgba(38,72,138,.065)}
.home-agent-option[aria-selected="true"]{border-color:rgba(126,168,255,.28);background:rgba(99,145,242,.16)}
.home-agent-option:focus-visible,.home-agent-settings:focus-visible{outline:2px solid #8ab4ff;outline-offset:1px}
.home-agent-option-icon{display:grid;place-items:center;width:30px;height:30px;flex:none;border:1px solid rgba(145,180,245,.2);border-radius:9px;background:linear-gradient(145deg,rgba(117,158,241,.22),rgba(77,111,188,.09));color:#b9d1ff}
.home-agent-panel.light .home-agent-option-icon{background:linear-gradient(145deg,#e8f0ff,#dce8fc);color:#3769c5;border-color:#ceddf8}
.home-agent-option-icon svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.45;stroke-linecap:round;stroke-linejoin:round}
.home-agent-option-copy{min-width:0;flex:1;display:grid;gap:1px}
.home-agent-option-copy strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;color:#edf3ff}
.home-agent-panel.light .home-agent-option-copy strong{color:#1b2639}
.home-agent-option-copy small{font-size:10.5px;color:#8999b1}
.home-agent-panel.light .home-agent-option-copy small{color:#6b7c94}
.home-agent-check{width:16px;height:16px;flex:none;fill:none;stroke:#9bc0ff;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.home-agent-panel.light .home-agent-check{stroke:#3568cf}
.home-agent-empty{display:grid;grid-template-columns:34px minmax(0,1fr);gap:8px 10px;align-items:center;padding:10px;border:1px dashed rgba(140,164,208,.24);border-radius:12px;background:rgba(255,255,255,.032)}
.home-agent-panel.light .home-agent-empty{border-color:rgba(59,98,169,.22);background:rgba(86,129,210,.055)}
.home-agent-empty-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:rgba(120,158,232,.12);color:#9db9ed}
.home-agent-empty-icon svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.home-agent-empty > div{min-width:0;display:grid;gap:3px}
.home-agent-empty strong{font-size:11.5px;font-weight:600;color:#e4ebf8}
.home-agent-panel.light .home-agent-empty strong{color:#253550}
.home-agent-empty small{font-size:11px;line-height:1.55;color:#9baac0;overflow-wrap:anywhere}
.home-agent-panel.light .home-agent-empty small{color:#62748e}
.home-agent-settings{grid-column:1/-1;min-height:29px;border:1px solid rgba(132,168,240,.34);border-radius:9px;background:rgba(98,143,236,.14);color:#d4e3ff;font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;transition:background .15s}
.home-agent-panel.light .home-agent-settings{color:#2e5ab3;background:rgba(77,128,230,.1);border-color:#b8cdf0}
.home-agent-settings:hover{background:rgba(107,154,246,.25)}
.home-agent-pop-enter-active,.home-agent-pop-leave-active{transition:opacity .14s ease,transform .14s ease}
.home-agent-pop-enter-from,.home-agent-pop-leave-to{opacity:0;transform:translateY(-4px) scale(.985)}
.home-agent-panel.above.home-agent-pop-enter-from,.home-agent-panel.above.home-agent-pop-leave-to{transform:translateY(4px) scale(.985)}
@media(prefers-reduced-motion:reduce){.home-agent-pop-enter-active,.home-agent-pop-leave-active{transition:none}}
</style>
