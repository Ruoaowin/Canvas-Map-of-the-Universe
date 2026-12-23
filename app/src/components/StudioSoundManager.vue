<script setup>
import {computed,ref,onBeforeUnmount,watch} from 'vue'
import {soundSettings as settings,soundGroups,cueEnabled,cueActive,toggleCues,resetSound,beginPortal,previewSound,stopSoundPreview} from '../utils/feedbackSound.js'
import {cues} from '../utils/starlight.js'

const playing=ref(''), names=Object.assign({},...soundGroups.map(([,items])=>items))
const active=computed(()=>Object.keys(names).filter(cueActive))
const silent=computed(()=>!settings.enabled || !settings.volume)
let timer
function stop(){
  clearTimeout(timer)
  if(playing.value)stopSoundPreview()
  playing.value=''
}
function play(ids){
  stop()
  if(silent.value || document.hidden || !ids.length)return
  const [id,...rest]=ids
  playing.value=id
  if(id==='launch')beginPortal(true)
  else previewSound(id)
  const ms=id==='launch'?4400:Math.max(...cues[id].slice(2).map(([,at,len])=>at+len))+390
  timer=setTimeout(()=>play(rest),ms)
}
function change(ids,value){stop();toggleCues(ids,value)}
const enabledCount=items=>Object.keys(items).filter(cueEnabled).length
watch(()=>[settings.enabled,settings.importantOnly,settings.launch,settings.muted,silent.value],stop)
onBeforeUnmount(stop)
</script>

<template>
  <div class="sound-library">
    <div class="sound-head">
      <span role="status">{{ playing ? `试听中 · ${names[playing]}` : `当前生效 ${active.length} / ${Object.keys(names).length}` }}</span>
      <button type="button" :disabled="!playing && !active.length" @click="playing ? stop() : play(active)">{{playing?'停止试听':'试听已启用'}}</button>
      <button type="button" @click="stop();resetSound()">恢复默认</button>
    </div>
    <p>{{ silent ? '当前静音，可预先调整各项开关。' : '点击名称可单独试听。开关决定自动播放，切换模式不会清空选择。' }}</p>
    <section v-for="[group,items] in soundGroups" :key="group" :aria-label="group">
      <div class="sound-head">
        <strong>{{group}} <small>{{enabledCount(items)}} / {{Object.keys(items).length}}</small></strong>
        <button type="button" :aria-label="group + '全部开启'" :disabled="enabledCount(items)===Object.keys(items).length" @click="change(Object.keys(items),true)">全开</button>
        <button type="button" :aria-label="group + '全部关闭'" :disabled="!enabledCount(items)" @click="change(Object.keys(items),false)">全关</button>
      </div>
      <div class="sound-grid">
        <div v-for="(label,id) in items" :key="id" class="sound-cell" :class="{playing:playing===id}">
          <button type="button" class="listen" :aria-label="(playing===id?'停止':'试听')+label" :disabled="silent" @click="playing===id ? stop() : play([id])">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path :d="playing===id?'M5 5H15V15H5Z':'M5 3L16 10L5 17Z'"/></svg>
            <span>{{label}}<small v-if="cueEnabled(id) && !silent && !cueActive(id)">当前模式已静默</small></span>
          </button>
          <button type="button" class="switch" role="switch" :aria-label="label+'音效'" :aria-checked="cueEnabled(id)" @click="change([id],!cueEnabled(id))"><i /></button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sound-library{color:var(--ink);font-size:13px;font-variant-numeric:tabular-nums}
.sound-library section{border-top:1px solid var(--line);margin-top:14px;padding-top:10px}
.sound-head,.sound-cell,.sound-library .listen{display:flex;align-items:center;gap:8px;min-width:0}
.sound-head{flex-wrap:wrap;margin-bottom:8px}
.sound-head>:first-child{margin-right:auto}
.sound-library p,.sound-library small{font-size:12px;color:var(--muted);margin:0}
.sound-library button{background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:6px 8px;border-radius:8px;min-height:34px}
.sound-library button:hover:not(:disabled){background:var(--pill)}
.sound-library button:disabled{opacity:.5;cursor:default}
.sound-library button:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
.sound-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,178px),1fr));gap:8px}
.sound-cell{background:var(--bg);border:1px solid var(--line);border-radius:11px;padding:3px;gap:0}
.sound-cell.playing{border-color:var(--primary);background:color-mix(in srgb,var(--primary) 10%,var(--bg))}
.sound-library .listen{flex:1;text-align:left;min-height:44px;white-space:normal}
.listen small{display:block}.listen svg{width:15px;height:15px;fill:currentColor;flex:none}
.sound-library .switch{width:46px;height:44px;display:grid;place-items:center;flex:none;padding:0}
.switch i{width:32px;height:18px;border-radius:12px;background:var(--muted);display:flex;align-items:center;padding:0 2px;box-sizing:border-box}
.switch i::after{content:'';background:white;border-radius:50%;width:14px;height:14px}
.switch[aria-checked=true] i{background:var(--primary);justify-content:flex-end}
</style>
