<script setup>
import {computed,ref} from 'vue'
const props=defineProps({table:{type:Object,required:true},inline:{type:Function,required:true},streaming:Boolean})
const choice=ref(''),expanded=ref(false)
const mode=computed(()=>choice.value||(props.table.time>=0?'timeline':props.table.header.length===2?'facts':'grid'))
const modes=computed(()=>[['grid','表格'],['compact','紧凑'],['facts','卡片'],...(props.table.time>=0?[['timeline','时间轴']]:[])])
const rows=computed(()=>expanded.value||props.streaming?props.table.rows:props.table.rows.slice(0,10))
const Cell=({value})=>String(value).split(/<br\s*\/?>/i).map(s=>props.inline(s.replaceAll('\\|','|'))).flatMap((part,i)=>i?['\n',...part]:part)
</script>
<template>
  <section class="ct" :class="mode" :aria-label="table.header.join('、')">
    <div class="ct-tools"><span>{{table.rows.length}} 行 · {{table.header.length}} 列</span>
      <button v-for="[id,label] in modes" :key="id" type="button" :aria-pressed="mode===id" @click="choice=id">{{label}}</button>
    </div>
    <div v-if="mode==='grid'||mode==='compact'" class="ct-scroll" tabindex="0" role="region" aria-label="表格内容，可横向滚动">
      <table><thead><tr><th v-for="(key,j) in table.header" :key="j" scope="col" :style="{textAlign:table.align[j]}"><Cell :value="key"/></th></tr></thead>
        <tbody><tr v-for="(row,i) in rows" :key="i"><td v-for="(value,j) in row" :key="j" :style="{textAlign:table.align[j]}"><Cell :value="value"/></td></tr></tbody>
      </table>
    </div>
    <div v-else class="ct-list" :class="{'ct-pairs':table.header.length===2&&mode==='facts'}">
      <div v-for="(row,i) in rows" :key="i" class="ct-row">
        <strong v-if="mode==='timeline'"><Cell :value="row[table.time]"/></strong>
        <template v-if="table.header.length===2&&mode==='facts'"><span class="ct-key"><Cell :value="row[0]"/></span><span><Cell :value="row[1]"/></span></template>
        <template v-else><template v-for="(value,j) in row" :key="j"><div v-if="mode!=='timeline'||j!==table.time" class="ct-field"><span class="ct-key"><Cell :value="table.header[j]"/></span><span><Cell :value="value"/></span></div></template></template>
      </div>
    </div>
    <button v-if="table.rows.length>10&&!streaming" class="ct-more" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起长表':`展开剩余 ${table.rows.length-10} 行`}}</button>
  </section>
</template>
<style scoped>
.ct{--line:color-mix(in srgb,currentColor 14%,transparent);--wash:color-mix(in srgb,currentColor 6%,transparent);max-width:100%;min-width:0;overflow:hidden;border:1px solid var(--line);border-radius:13px;margin:14px 0;font-size:14px;line-height:1.6;white-space:normal;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.ct-tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:7px 10px;background:var(--wash);border-bottom:1px solid var(--line)}.ct-tools>span{margin-right:auto;font-size:12px;opacity:.8}
.ct button{color:inherit;background:transparent;border:0;font:inherit;font-size:12px;cursor:pointer;padding:5px 10px;border-radius:7px;min-height:30px}.ct button:hover{background:var(--wash)}.ct button[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--line);background:color-mix(in srgb,#589eff 22%,transparent)}.ct :focus-visible{outline:2px solid #599fff;outline-offset:-2px}
.ct-scroll{overflow:auto}.ct table{width:100%;border-collapse:collapse;font:inherit;color:inherit}.ct :is(td,th){min-width:7em;max-width:28em;white-space:pre-line;padding:10px 13px;vertical-align:top;border:1px solid var(--line);border-width:0 1px 1px 0}.ct :is(td,th):first-child{min-width:4em;font-weight:600}.ct th,.ct tbody tr:hover{background:var(--wash)}.ct tr:nth-child(even){background:color-mix(in srgb,currentColor 3%,transparent)}.compact :is(td,th){font-size:13px;line-height:1.42;padding:5px 8px;min-width:4em}
.ct-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:1px;background:var(--line)}.ct-row{background:var(--ch-card,var(--ui-surface,#232631));padding:12px 15px;white-space:pre-line}.ct-field,.ct-pairs .ct-row{display:grid;grid-template-columns:minmax(64px,25%) 1fr;gap:10px}.ct-field+.ct-field{margin-top:5px}.ct-key{opacity:.8;font-size:13px}.timeline .ct-list{display:block;background:none}.timeline .ct-row{position:relative;margin-left:19px;border-left:1px solid var(--line);padding-left:19px;background:transparent}.timeline .ct-row:before{content:'';position:absolute;left:-5px;top:20px;width:9px;height:9px;border-radius:50%;background:#68bafa;box-shadow:0 0 8px #68bafa66}.timeline strong{display:block;margin-bottom:6px}.ct .ct-more{width:100%;border-top:1px solid var(--line);border-radius:0;padding:9px}
</style>
