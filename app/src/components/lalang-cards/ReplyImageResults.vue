<script setup>
import { computed, ref } from 'vue'

const props = defineProps({ items: { type: Array, required: true }, desktop: Boolean, adoptedOutputs: { type: Object, default: () => ({}) } })
const emit = defineEmits(['open', 'adopt','displayed'])
const downloadError = ref('')
const downloading = new Set()
const multiple = computed(() => props.items.length > 1)
const targetOf = entry => entry.item?.provenance?.creativeTargetId || ''
const outputOf = entry => entry.item?.provenance?.outputId || entry.item?.id || ''
const isAdopted = entry => { const target = targetOf(entry); return Boolean(target && (Object.hasOwn(props.adoptedOutputs, target) ? props.adoptedOutputs[target] === outputOf(entry) : entry.item?.provenance?.current === true)) }

async function downloadOriginal(event, entry) {
  if (!props.desktop) return
  event.preventDefault()
  if (downloading.has(entry.key)) return
  downloading.add(entry.key)
  downloadError.value = ''
  let blobUrl
  try {
    // The Electron custom protocol serves the original to fetch, but a direct
    // navigation download is not reliable. Do not re-encode or resize the blob.
    const result = await fetch(entry.original)
    if (!result.ok) throw Error(`HTTP ${result.status}`)
    blobUrl = URL.createObjectURL(await result.blob())
    const link = document.createElement('a')
    link.href = blobUrl
    link.download = entry.item.name || '生成图片'
    link.click()
  } catch {
    downloadError.value = '无法下载原件，请重试。'
  } finally {
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 1000)
    downloading.delete(entry.key)
  }
}
</script>

<template>
  <div
    class="reply-image-rail" :class="{ 'is-multiple': multiple }"
    :role="multiple ? 'region' : undefined" :tabindex="multiple ? 0 : undefined"
    :aria-label="multiple ? '生成图片，空间不足时可用方向键横向滚动' : undefined"
  >
    <ul class="reply-image-list" aria-label="生成图片" role="list">
      <li v-for="(entry, index) in items" :key="entry.key" class="reply-image-item">
        <button
          type="button" class="reply-image-preview" :title="entry.label"
          :aria-label="`预览图片 ${index + 1}：${entry.label}`" @click="$emit('open', entry.item, $event.currentTarget)"
        >
          <img :src="entry.src" alt="" decoding="async" @load="emit('displayed',entry.item.assetId || outputOf(entry))" />
        </button>
        <div class="reply-image-overlay">
          <span class="reply-image-caption" :title="entry.label">{{ entry.label }}</span>
          <button v-if="desktop && targetOf(entry)" type="button" class="reply-image-adopt" :class="{ 'is-current': isAdopted(entry) }" :disabled="isAdopted(entry)" :title="isAdopted(entry) ? '当前采用版本' : '设为当前采用版本，不删除旧版、不重新生成'" :aria-label="`${isAdopted(entry) ? '当前采用版本' : '设为当前版本'} ${index + 1}`" @click.stop="emit('adopt', entry.item)">{{ isAdopted(entry) ? '当前' : '设为当前' }}</button>
          <a
            class="reply-image-download" :href="entry.original" :download="desktop ? (entry.item.name || '') : undefined"
            :target="desktop ? undefined : '_blank'" rel="noopener"
            :title="desktop ? '下载原件' : '查看 / 下载'"
            :aria-label="`${desktop ? '下载原件' : '查看或下载'} ${index + 1}：${entry.item.name || entry.label}`"
            @click="downloadOriginal($event, entry)"
          ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg></a>
        </div>
      </li>
    </ul>
  </div>
  <p v-if="downloadError" class="reply-image-download-error" role="alert">{{ downloadError }}</p>
</template>

<style scoped>
.reply-image-rail{box-sizing:border-box;width:min(100%,520px);min-width:0;max-width:100%;margin-block:8px;overflow-x:auto;overscroll-behavior-inline:contain;scrollbar-width:thin}
.reply-image-rail.is-multiple{width:100%}
.reply-image-list{display:flex;gap:8px;width:100%;min-width:0;margin:0;padding:2px;box-sizing:border-box;list-style:none}
.reply-image-item{position:relative;isolation:isolate;flex:1 1 0;min-width:0;max-width:100%;overflow:hidden;border-radius:var(--ui-radius-sm,8px);background:var(--ui-surface-raised,#242527)}
.reply-image-rail:not(.is-multiple){width:fit-content;max-width:min(100%,520px)}
.reply-image-rail:not(.is-multiple) .reply-image-list{width:auto}
.reply-image-rail:not(.is-multiple) .reply-image-item{flex:none;max-width:100%;background:transparent}
.is-multiple .reply-image-item{min-width:132px;max-width:280px;flex-shrink:0}
.reply-image-preview{display:block;width:100%;margin:0;padding:0;border:0;background:transparent;cursor:zoom-in}
.reply-image-preview img{display:block;width:100%;max-height:420px;object-fit:contain}
.reply-image-rail:not(.is-multiple) .reply-image-preview{width:auto;max-width:100%}
.reply-image-rail:not(.is-multiple) .reply-image-preview img{width:auto;height:auto;max-width:100%;max-height:420px;object-fit:contain}
.is-multiple .reply-image-preview{aspect-ratio:1}
.is-multiple .reply-image-preview img{height:100%}
.reply-image-overlay{position:absolute;inset:auto 0 0;display:flex;align-items:center;gap:4px;min-width:0;padding:14px 5px 4px 8px;pointer-events:none;background:linear-gradient(transparent,rgb(0 0 0 / .82) 48%,rgb(0 0 0 / .94));color:#fff;font-size:12px;line-height:1.6}
.reply-image-caption{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 2px #000;pointer-events:auto}
.reply-image-download{display:grid;place-items:center;flex:none;width:34px;height:32px;border-radius:6px;color:inherit;pointer-events:auto}
.reply-image-download:hover{background:rgb(255 255 255 / .2)}
.reply-image-adopt{flex:none;padding:3px 7px;border:1px solid rgb(255 255 255 / .35);border-radius:999px;color:#fff;background:rgb(0 0 0 / .28);pointer-events:auto;font:inherit;font-size:11px;line-height:1.3;cursor:pointer}
.reply-image-adopt:hover:not(:disabled){background:rgb(255 255 255 / .2)}
.reply-image-adopt.is-current{border-color:rgb(116 213 165 / .7);color:#a7f3cf;cursor:default}
.reply-image-download-error{margin:4px 0;color:var(--ui-danger,currentColor);font-size:12px}
.reply-image-download svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.reply-image-rail:focus-visible{outline:2px solid var(--ui-action,currentColor);outline-offset:2px}
.reply-image-preview:focus-visible,.reply-image-download:focus-visible{outline:2px solid #fff;outline-offset:-3px;box-shadow:inset 0 0 0 4px #13171e}
</style>
