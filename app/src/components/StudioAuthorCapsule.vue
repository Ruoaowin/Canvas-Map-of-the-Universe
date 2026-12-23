<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const emit=defineEmits(['repository'])
const props=defineProps({ qrUrl:{type:String,default:'/group-qr-qq-200.png'} })
const invite='https://qm.qq.com/q/Bl0qr24Ja0'
const open=ref(false), root=ref(null), trigger=ref(null)
function toggle(){open.value=!open.value;if(open.value)nextTick(()=>root.value?.querySelector('a')?.focus?.())}
function close(restore=false){if(!open.value)return;open.value=false;if(restore)trigger.value?.focus?.()}
function outside(event){if(open.value&&!root.value?.contains(event.target))close()}
function key(event){if(event.key==='Escape'&&open.value){event.stopPropagation();close(true)}}
function repository(){close();emit('repository')}
onMounted(()=>{document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key,true)})
onBeforeUnmount(()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key,true)})
</script>

<template>
  <div ref="root" class="author-capsule">
    <button ref="trigger" type="button" class="author-trigger theme-btn" aria-label="作者与 QQ 交流群" :title="open?'收起':'作者与 QQ 交流群'" :aria-expanded="open" aria-controls="author-panel" @click="toggle">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.043-1.61-4.043-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.731.083-.731 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.81 1.305 3.495.998.108-.776.418-1.305.76-1.605-2.665-.3-5.467-1.334-5.467-5.931 0-1.31.469-2.381 1.236-3.221-.124-.303-.536-1.524.117-3.176 0 0 1.008-.322 3.301 1.23a11.5 11.5 0 0 1 3.003-.404c1.02.005 2.045.138 3.003.404 2.292-1.552 3.297-1.23 3.297-1.23.656 1.653.244 2.874.12 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.628-5.479 5.924.43.372.824 1.102.824 2.222 0 1.606-.015 2.898-.015 3.293 0 .32.216.694.825.576A12.002 12.002 0 0 0 24 12.297c0-6.627-5.373-12-12-12Z"/></svg>
    </button>
    <Transition name="author-pop">
      <section v-if="open" id="author-panel" class="author-panel" role="dialog" aria-label="作者与 QQ 交流群" @click.stop>
        <header class="author-head"><span>作者</span><strong>Ruoao鞭策Ai完成</strong></header>
        <a class="author-qq" :href="invite" target="_blank" rel="noopener" aria-label="加入 QQ 群：浪浪山的小妖" title="加入 QQ 群">
          <span class="author-qq-mark" aria-hidden="true">QQ</span><span>浪浪山的小妖</span><i aria-hidden="true">↗</i>
        </a>
        <a class="author-qr" :href="invite" target="_blank" rel="noopener" aria-label="通过二维码加入 QQ 群：浪浪山的小妖" title="QQ 群：浪浪山的小妖">
          <img :src="qrUrl" width="200" height="200" alt="浪浪山的小妖 QQ 群二维码" />
        </a>
        <button type="button" class="author-repo" @click="repository">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.043-1.61-4.043-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.731.083-.731 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.81 1.305 3.495.998.108-.776.418-1.305.76-1.605-2.665-.3-5.467-1.334-5.467-5.931 0-1.31.469-2.381 1.236-3.221-.124-.303-.536-1.524.117-3.176 0 0 1.008-.322 3.301 1.23a11.5 11.504 0 0 1 3.003-.404c1.02.005 2.045.138 3.003.404 2.292-1.552 3.297-1.23 3.297-1.23.656 1.653.244 2.874.12 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.628-5.479 5.924.43.372.824 1.102.824 2.222 0 1.606-.015 2.898-.015 3.293 0 .32.216.694.825.576A12.002 12.002 0 0 0 24 12.297c0-6.627-5.373-12-12-12Z"/></svg>
          <span>GitHub 仓库</span>
        </button>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.author-capsule{position:relative;display:inline-flex;align-items:center}
.author-trigger{position:relative}
.author-trigger[aria-expanded="true"]{color:#9ac2ff!important;background:color-mix(in srgb,#2563eb 18%,transparent)!important}
.author-panel{
  position:absolute;z-index:10090;top:calc(100% + 10px);right:-6px;width:244px;box-sizing:border-box;
  display:flex;flex-direction:column;align-items:center;gap:12px;padding:16px 18px 17px;
  border:1px solid rgba(255,255,255,.13);border-radius:20px;
  background:#202632;color:#eef2f8;
  box-shadow:0 20px 54px rgba(0,0,0,.48),0 2px 8px rgba(0,0,0,.22),inset 0 1px 0 rgba(255,255,255,.06);
  text-align:center;font:13px/1.5 "Microsoft YaHei UI","Microsoft YaHei","Segoe UI",system-ui,sans-serif;
}
.author-panel::before{content:"";position:absolute;top:-6px;right:20px;width:10px;height:10px;transform:rotate(45deg);background:#202632;border-left:1px solid rgba(255,255,255,.13);border-top:1px solid rgba(255,255,255,.13)}
.author-head{display:flex;flex-direction:column;gap:4px;align-items:center;padding:1px 0 12px;width:100%;border-bottom:1px solid rgba(255,255,255,.09)}
.author-head span{font-size:10.5px;line-height:1.35;letter-spacing:.2em;text-indent:.2em;color:#93a0b4;font-weight:600}
.author-head strong{font-family:"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;font-size:16px;line-height:1.45;font-weight:650;letter-spacing:.01em;color:#f7f9fc}
.author-qq{display:flex;align-items:center;justify-content:center;gap:9px;width:100%;min-height:38px;padding:0 10px;border-radius:11px;color:#e2e8f3;background:rgba(255,255,255,.055);text-decoration:none;font-size:13px;line-height:1.4;font-weight:550;transition:background .15s,color .15s}
.author-qq:hover{background:rgba(255,255,255,.11);color:#fff}
.author-qq-mark{display:grid;place-items:center;width:27px;height:23px;border-radius:7px;background:linear-gradient(145deg,#32c7ff,#1687ed);color:#fff;font:700 10px/1 "Segoe UI",system-ui;letter-spacing:-.02em}
.author-qq i{margin-left:auto;font-style:normal;font-size:14px;line-height:1;color:#93a1b5}
.author-qq span:nth-child(2){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.author-qr{display:block;width:200px;height:200px;padding:0;border-radius:12px;overflow:hidden;background:#fff;line-height:0;box-shadow:0 0 0 1px rgba(255,255,255,.1),0 5px 16px rgba(0,0,0,.22);transition:transform .16s,box-shadow .16s}
.author-qr:hover{transform:translateY(-1px);box-shadow:0 0 0 1px rgba(163,196,255,.6),0 7px 20px rgba(0,0,0,.28)}
.author-qr img{display:block;width:200px;height:200px;object-fit:contain}
.author-repo{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:32px;padding:0 13px;border:1px solid rgba(255,255,255,.1);border-radius:999px;background:transparent;color:#aeb9ca;font:inherit;font-size:12px;font-weight:500;line-height:1.3;cursor:pointer;transition:background .15s,color .15s}
.author-repo:hover{background:rgba(255,255,255,.08);color:#fff}
.author-panel :focus-visible,.author-trigger:focus-visible{outline:2px solid #7eabff;outline-offset:2px}
.author-pop-enter-active,.author-pop-leave-active{transition:opacity .14s ease,transform .14s ease}
.author-pop-enter-from,.author-pop-leave-to{opacity:0;transform:translateY(-5px) scale(.97)}
@media(max-width:500px){.author-panel{right:-4px;width:236px;padding-inline:16px}}
@media(prefers-reduced-motion:reduce){.author-panel,.author-qr{transition:none}}
</style>
