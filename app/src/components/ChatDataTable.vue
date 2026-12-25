<script setup>
import { computed, ref } from 'vue'
const props = defineProps({ table: { type: Object, required: true }, inline: { type: Function, required: true }, streaming: Boolean })
const expanded = ref(false)
const rows = computed(() => expanded.value || props.streaming ? props.table.rows : props.table.rows.slice(0, 10))
const Cell = ({ value }) => String(value).split(/<br\s*\/?>/i).flatMap((part, i) => [ ...(i ? ['\n'] : []), ...props.inline(part.replaceAll('\\|', '|')) ])
</script>
<template>
  <div class="chat-data-table">
    <div class="chat-table-scroll" tabindex="0" role="region" :aria-label="table.header.join('、')">
      <table>
        <thead><tr><th v-for="(key,j) in table.header" :key="j" scope="col" :style="{textAlign:table.align[j]}"><Cell :value="key"/></th></tr></thead>
        <tbody><tr v-for="(row,i) in rows" :key="i"><td v-for="(value,j) in row" :key="j" :style="{textAlign:table.align[j]}"><Cell :value="value"/></td></tr></tbody>
      </table>
    </div>
    <button v-if="table.rows.length>10&&!streaming" type="button" :aria-expanded="expanded" @click="expanded=!expanded">{{expanded?'收起长表':`展开剩余 ${table.rows.length-10} 行`}}</button>
  </div>
</template>
<style scoped>
.chat-data-table{--line:color-mix(in srgb,currentColor 14%,transparent);--wash:color-mix(in srgb,currentColor 7%,transparent);display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;overflow:hidden;border:1px solid var(--line);border-radius:12px;margin:14px 0;font-size:14px;line-height:1.55;white-space:normal;font-variant-numeric:tabular-nums}
.chat-table-scroll{display:block;width:100%;overflow-x:auto}
.chat-table-scroll table{display:table;width:100%;border-collapse:collapse;font:inherit;color:inherit}
.chat-table-scroll :is(td,th){min-width:4em;white-space:pre-line;overflow-wrap:anywhere;padding:8px 13px;vertical-align:top;border:0;border-inline-end:1px solid var(--line)}
.chat-table-scroll :is(td,th):last-child{border-inline-end:0}
.chat-table-scroll td:first-child,.chat-table-scroll th{font-weight:600}
.chat-table-scroll tbody tr{border-top:1px solid var(--line)}
.chat-table-scroll tr:nth-child(even){background:color-mix(in srgb,currentColor 3%,transparent)}
.chat-table-scroll th,.chat-table-scroll tbody tr:hover,.chat-data-table button:hover{background:var(--wash)}
.chat-data-table button{display:block;width:100%;color:inherit;background:transparent;border:0;border-top:1px solid var(--line);font:inherit;font-size:13px;cursor:pointer;padding:9px}
.chat-data-table :focus-visible{outline:2px solid #599fff;outline-offset:-2px}
</style>
