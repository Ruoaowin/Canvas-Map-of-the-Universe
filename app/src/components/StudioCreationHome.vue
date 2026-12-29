<template>
  <section
    class="ch-home"
    :class="[`is-${themeKey}`, `is-vel-${bootPhase}`, { 'is-active': active, 'is-dragging': dragging, 'is-conversation': conversationTitle, 'has-agent-context': showAgentContext }]"
    data-ch="home"
    :data-ch-mode="currentMode"
    :data-ch-theme="themeKey"
    @keydown.esc.stop="closeComposerMenus"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="ch-scroll">
      <div class="ch-stage">
        <template v-if="!conversationTitle">
          <header class="ch-brand">
            <span class="ch-mark-slot"><span class="ch-mark" role="img" aria-label="Vel 哇浪"></span></span>
          </header>
          <h1 class="ch-greeting" data-ch="greeting">{{ greeting }}</h1>
        </template>
        <header v-else class="ch-thread-header">
          <h1 :title="conversationTitle">{{ conversationTitle }}</h1>
          <div class="ch-thread-actions" role="group" aria-label="对话操作">
            <button type="button" class="ch-thread-action" data-ch="new-chat" title="新建对话" :disabled="busy || conversationBusy" @click="emit('new-conversation')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#wc-icon-plus" /></svg><span>新建对话</span>
            </button>
            <button type="button" class="ch-thread-action" data-ch="history" :popovertarget="historyId" aria-label="创作记录" title="创作记录">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 1 2.7 6.4M3 4v8h8m1-4v5l3 2" /></svg><span>创作记录</span>
            </button>
            <button type="button" class="ch-thread-action" data-ch="memory" aria-label="记忆" title="创作记忆" aria-haspopup="dialog" @click="openMemory">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5a2 2 0 0 1 2-2h10v17H8a2 2 0 0 1 0-4h10M6 5v13m4-11h5m-5 4h5" /></svg><span>记忆</span>
            </button>
          </div>
        </header>
        <div v-if="conversationTitle" class="ch-thread-frame">
          <div ref="threadViewport" class="ch-thread-scroll" :class="{'fade-top':threadScroll.fadeTop.value,'fade-bottom':threadScroll.fadeBottom.value}" tabindex="0" aria-label="对话消息">
            <div ref="threadContent" class="ch-thread-content"><slot name="conversation" /></div>
          </div>
          <button v-if="threadScroll.fadeBottom.value && !threadScroll.atBottom.value" type="button" class="ch-latest" aria-label="回到对话底部" title="回到对话底部" @click="threadScroll.jumpToLatest">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path v-for="y in [3,9,15]" :key="y" :d="`M6 ${y}l6 5 6-5`" />
            </svg>
          </button>
        </div>

        <form class="ch-composer" data-ch="composer" @submit.prevent="submit" @dragover="allowChatImageDrop" @drop="onMessageImageDrop">
          <div v-if="agentMaterialIssue > 0" class="ch-material-issue" role="alert">
            <span>有 {{ agentMaterialIssue }} 张引用的原图不可用，需要移除或重新添加。</span>
            <button type="button" data-ch="resolve-materials" @click="emit('open-agent-materials')">处理素材</button>
          </div>
          <slot v-if="currentMode === 'agent' && activeDraft.params.useHistory" name="agent-image-context" :has-explicit="imageFileCount > 0" :open-picker="openFilePicker" />
          <div class="ch-composer-head" :class="{ 'is-attached': hideAttachTrigger || files.length > 0, 'is-quiet': quietHead }">
            <!-- Keep native Space activation ahead of the window-level canvas shortcut on the home page. -->
            <div v-if="!conversationTitle" class="ch-attach-wrap" @keyup.space="$event.stopPropagation()">
              <button
                v-if="attachmentsEnabled && !hideAttachTrigger"
                type="button"
                ref="attachTrigger"
                class="ch-attach"
                data-ch="attach"
                :aria-label="`添加附件 · 支持 ${acceptLabel} · 总体积最多 60 MB`"
                :title="`添加附件 · 支持 ${acceptLabel} · 当前 ${attachmentTotalLabel}`"
                aria-haspopup="menu"
                :aria-expanded="attachMenuOpen"
                @click="toggleAttachMenu"
                @keydown.down.prevent="openAttachMenu(0)"
                @keydown.up.prevent="openAttachMenu(-1)"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" /></svg>
              </button>
              <span v-else-if="!attachmentsEnabled" class="ch-attach is-disabled" aria-hidden="true">
                <svg viewBox="0 0 20 20"><path d="M10 4.5v11M4.5 10h11" /></svg>
              </span>
              <div v-if="attachmentsEnabled && attachMenuOpen" ref="attachMenu" class="ch-attach-menu" data-ch="attach-menu" role="menu" aria-label="添加附件" @keydown="attachMenuKey" @focusout="attachMenuFocusOut">
                <button type="button" role="menuitem" data-ch="attach-local" @click="chooseLocalUpload">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 13V4.5M6.5 8 10 4.5 13.5 8M4.5 12.5v3h11v-3" /></svg>
                  <span><strong>本地上传</strong><small>{{ currentMode === 'agent' ? '支持图片、视频、文档及批量选择' : `支持 ${acceptLabel}，可追加多个` }}</small></span>
                </button>
                <button v-if="currentMode === 'agent'" type="button" role="menuitem" data-ch="attach-folder" @click="chooseLocalFolder">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.8 6.2h5l1.4 1.7h8v8.3h-14.4zM2.8 6.2V4.2h5" /></svg>
                  <span><strong>导入文件夹</strong><small>批量登记文件夹内的图片和文档</small></span>
                </button>
                <button type="button" role="menuitem" data-ch="attach-library" @click="chooseLibraryAssets">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="4" width="13" height="12" rx="2" /><path d="m4.5 13 3.2-3.4 2.4 2.3 1.9-1.8 3.5 3.1M7.8 7.6h.01" /></svg>
                  <span><strong>从资产库选择</strong><small>复用已有素材，免重复上传</small></span>
                </button>
              </div>
            </div>
            <div v-if="files.length || showSupplementChip" class="ch-files" aria-label="待发送附件">
              <span v-for="(file, index) in visibleFiles" :key="`${attachmentKey(file)}-${index}`" class="ch-file" :class="{ 'is-image': attachmentKind(file) === 'image', 'is-video': attachmentKind(file) === 'video', 'is-library': file.fromAssetLibrary }" data-ch="file-chip">
                <button type="button" class="ch-file-open" :aria-label="`预览 ${file.name}`" :title="file.fromAssetLibrary ? `来自资产库 · ${assetNumberLabel(file.assetNumber)} · ${file.name}` : file.name" @click="openAttachmentPreview(file)">
                  <span class="ch-file-thumb" :class="{ 'is-video': attachmentKind(file) === 'video', 'is-doc': !attachmentKind(file) }">
                    <img v-if="attachmentKind(file) === 'image' && attachmentThumb(file)" :src="attachmentThumb(file)" alt="" @error="markThumbFailed(file)" />
                    <video v-else-if="attachmentKind(file) === 'video' && attachmentThumb(file)" :src="attachmentThumb(file)" muted playsinline preload="auto" disablepictureinpicture aria-hidden="true" @loadeddata="$event.currentTarget.currentTime = Math.min(0.1, Math.max(0, $event.currentTarget.duration || 0))" @error="markThumbFailed(file)"></video>
                    <svg v-else-if="attachmentKind(file) === 'video'" viewBox="0 0 20 20" aria-hidden="true"><path d="M8 5.5v9l7-4.5z" /></svg>
                    <svg v-else viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.5h6l4 4v9H5zM11 3.5v4h4M7.5 11h5m-5 2.5h5" /></svg>
                  </span>
                  <span v-if="attachmentKind(file) === 'video' && attachmentThumb(file)" class="ch-file-video-play" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M5.2 3.3v9.4L12.4 8z" /></svg></span>
                  <template v-if="attachmentKind(file) !== 'image' && attachmentKind(file) !== 'video'">
                    <span class="ch-file-name">{{ file.name }}</span>
                    <span v-if="file.fromAssetLibrary && file.assetNumber" class="ch-file-number">{{ assetNumberLabel(file.assetNumber) }}</span>
                    <span v-if="file.fromAssetLibrary" class="ch-file-tag">库</span>
                  </template>
                </button>
                <button type="button" class="ch-file-remove" :aria-label="`移除 ${file.name}`" @click="removeFile(index)">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8" /></svg>
                </button>
              </span>
              <span v-if="hiddenAttachmentCount" class="ch-file-overflow" :title="`另有 ${hiddenAttachmentCount} 项附件`">+{{ hiddenAttachmentCount }}</span>
              <button
                v-if="showSupplementChip"
                ref="supplementTrigger"
                type="button"
                class="ch-file-add"
                data-ch="attach-supplement"
                aria-label="补图：添加附件"
                title="补图：添加附件"
                aria-haspopup="menu"
                :aria-expanded="attachMenuOpen"
                @click="toggleAttachMenu"
                @keydown.down.prevent="openAttachMenu(0)"
                @keydown.up.prevent="openAttachMenu(-1)"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" /></svg>
              </button>
            </div>
            <div v-if="!conversationTitle && currentMode === 'agent'" ref="usageRoot" class="ch-usage">
              <button type="button" class="ch-usage-ring" data-ch="context-usage" :title="usageTitle" :aria-label="usageTitle" :aria-expanded="usageOpen" @click.stop="toggleUsage">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" class="ch-usage-track" /><circle cx="12" cy="12" r="8" class="ch-usage-fill" :stroke-dasharray="`${50.27 * (usageSnapshot.percent || 0) / 100} 50.27`" /></svg>
              </button>
              <Teleport to="body"><section v-if="usageOpen" ref="usagePanel" class="ch-usage-panel" :style="usagePanelStyle" role="dialog" aria-label="上下文与调用统计" @click.stop>
                <header><strong>上下文与调用</strong><button type="button" aria-label="关闭用量详情" @click="usageOpen = false">×</button></header>
                <div class="ch-usage-tabs"><button type="button" :aria-pressed="usageMode === 'round'" @click="usageMode = 'round'">本轮</button><button type="button" :aria-pressed="usageMode === 'session'" @click="usageMode = 'session'">本会话</button></div>
                <dl><dt>当前模型</dt><dd>{{ currentModelLabel }}</dd><dt>用户配置容量</dt><dd>{{ usageNumber(usageSnapshot.configured) }}</dd><dt>模型声明上限</dt><dd>{{ usageSnapshot.modelLimit === null ? '暂无数据（按配置容量）' : usageNumber(usageSnapshot.modelLimit) }}</dd><dt>实际有效容量</dt><dd>{{ usageNumber(usageSnapshot.effective) }}</dd><dt>最近请求占用</dt><dd>{{ usageNumber(usageSnapshot.used) }}<small v-if="usageSnapshot.used !== null"> · 剩余 {{ usageNumber(usageSnapshot.remaining) }} · {{ usageSnapshot.percent.toFixed(1) }}%</small></dd><dt>自动压缩</dt><dd>{{ activeDraft.params.autoCompact ? '开启' : '关闭' }} · 阈值 {{ activeDraft.params.compactThreshold }}%</dd><dt>累计压缩次数</dt><dd>{{ props.compressionCount }}</dd><dt>最近压缩前后</dt><dd>{{ props.compressionNotice }}</dd></dl>
                <h4>模型请求 <small>真实回执，缺失不估算</small></h4><dl><dt>请求次数</dt><dd>{{ usageSnapshot.requests }}</dd><dt>累计输入 / 输出 Token</dt><dd>{{ usageNumber(usageSnapshot.input) }} / {{ usageNumber(usageSnapshot.output) }}</dd><dt>缓存命中 Token</dt><dd>{{ usageNumber(usageSnapshot.cached) }}</dd><dt>累计耗时</dt><dd>{{ usageSnapshot.elapsedMs === null ? '暂无数据' : (usageSnapshot.elapsedMs / 1000).toFixed(2) + ' 秒' }}</dd></dl>
                <h4>工具调用 <small>逻辑调用次数，不等于展开任务数</small></h4><dl><dt>调用总数 / 成功 / 失败</dt><dd>{{ toolStats.calls }} / {{ toolStats.success }} / {{ toolStats.failed }}</dd><dt>自动纠错次数</dt><dd>{{ toolStats.corrections }}</dd><dt>展开目标数</dt><dd>{{ toolStats.list.reduce((n, g) => n + g.expandedTasks, 0) }}</dd><dt>工具累计耗时</dt><dd>{{ (toolStats.elapsedMs / 1000).toFixed(2) }} 秒</dd></dl><details v-if="toolStats.list.length" class="ch-usage-tools"><summary>按工具展开（{{ toolStats.list.length }}种）</summary><ul><li v-for="tool in toolStats.list" :key="tool.name"><span>{{ tool.name }}</span><small>{{ tool.calls }}次 · 成功{{ tool.success }} · 失败{{ tool.failed }} · {{ tool.elapsedMs }}ms<template v-if="tool.expandedTasks"> · 展开{{ tool.expandedTasks }}项</template></small></li></ul></details>
                <p>上下文占用取最近一次真实请求快照；未返回 usage 时显示暂无数据，不以历史累计替代。</p>
              </section></Teleport>
            </div>
            <div v-if="!conversationTitle" class="ch-head-actions">
              <slot v-if="currentMode === 'agent'" name="agent-picker" />
              <button type="button" class="ch-library" data-ch="open-library" @click="emit('open-cases')">提示词库</button>
            </div>
          </div>
          <div v-if="currentMode === 'agent' && files.length > 4" class="ch-attachment-summary" data-ch="attachment-summary">
            <span>已添加 {{ uniqueAttachmentCount }} 项素材 · {{ attachmentSizeLabel }}</span>
            <button type="button" @click="manageAttachments">管理素材 · 追加</button>
          </div>

          <div class="ch-editor" :class="{ 'is-expanded': conversationTitle && editorExpanded }">
            <label class="ch-sr-only" :for="promptInputId">创作内容</label>
            <textarea
              :id="promptInputId"
              ref="promptEl"
              v-model="activeDraft.text"
              data-ch="prompt"
              class="ch-input"
              :placeholder="activeMode.placeholder"
              :maxlength="activeMode.limit"
              rows="3"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              aria-autocomplete="list"
              :aria-expanded="promptHistoryVisible"
              :aria-controls="promptHistoryVisible ? promptHistoryId : undefined"
              :aria-activedescendant="promptHistoryVisible && promptHistoryActive >= 0 ? `${promptHistoryId}-${promptHistoryActive}` : undefined"
              @focus="openPromptHistory"
              @click="openPromptHistory"
              @input="onPromptInput"
              @paste="onPromptPaste"
              @keydown.enter="onPromptEnter"
              @keydown.down="movePromptHistory(1, $event)"
              @keydown.up="movePromptHistory(-1, $event)"
              @keydown.esc.stop="onPromptEscape"
            ></textarea>
            <div
              v-if="promptHistoryVisible"
              :id="promptHistoryId"
              ref="promptHistoryPanel"
              class="ch-prompt-history"
              data-ch="prompt-history"
              role="listbox"
              aria-label="最近输入"
              @pointerdown.stop
              @keydown.esc.stop.prevent="onPromptHistoryEscape"
              @scroll.passive="onPromptHistoryScroll"
            >
              <div
                v-for="(entry, index) in filteredPromptHistory"
                :key="entry"
                class="ch-prompt-history-row"
                :class="{ 'is-active': promptHistoryActive === index, 'is-confirming': pendingDeleteEntry === entry }"
                role="none"
              >
                <button
                  :id="`${promptHistoryId}-${index}`"
                  type="button"
                  class="ch-prompt-history-pick"
                  role="option"
                  tabindex="-1"
                  :aria-selected="promptHistoryActive === index"
                  :title="rememberedPromptTitle(entry)"
                  @click="choosePromptHistory(entry)"
                >{{ promptHistoryText(entry) }}</button>
                <button
                  :ref="element => rememberDeleteTrigger(entry, element)"
                  type="button"
                  class="ch-prompt-history-delete"
                  :aria-label="`删除历史输入：${rememberedPromptTitle(entry)}`"
                  title="删除这条输入记录"
                  aria-haspopup="dialog"
                  :aria-expanded="pendingDeleteEntry === entry"
                  @click.stop="requestDeletePromptHistory(entry)"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 6h11M8 3.8h4M6 6l.7 10h6.6L14 6M8.5 8.8v4.5m3-4.5v4.5" /></svg>
                </button>
                <div v-if="pendingDeleteEntry === entry" class="ch-prompt-delete-confirm" role="dialog" aria-label="确认删除历史输入" @click.stop>
                  <span>删除这条记录？</span>
                  <button type="button" class="ch-prompt-confirm-cancel" @click="cancelDeletePromptHistory">取消</button>
                  <button type="button" class="ch-prompt-confirm-delete" @click="confirmDeletePromptHistory">删除</button>
                </div>
              </div>
            </div>
            <button v-if="conversationTitle" type="button" class="ch-icon ch-editor-expand" :aria-label="editorExpanded ? '收起输入框' : '展开输入框'" :title="editorExpanded ? '收起输入框' : '展开输入框'" :aria-expanded="editorExpanded" :aria-controls="promptInputId" @click="editorExpanded = !editorExpanded">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="editorExpanded ? 'M4 20l6-6m-5 0h5v5m10-15l-6 6m0-5v5h5' : 'M14 5h5v5m0-5-6 6m-3 8H5v-5m0 5 6-6'" /></svg>
            </button>
          </div>

          <div class="ch-composer-bar">
            <div class="ch-modes" role="group" aria-label="创作模式">
              <button
                v-for="item in MODES"
                :key="item.id"
                type="button"
                class="ch-mode"
                :data-ch="`mode-${item.id}`"
                :aria-pressed="currentMode === item.id"
                @click="selectMode(item.id)"
              >{{ item.label }}</button>
            </div>

            <div class="ch-model" @keydown.esc="onModelMenuEscape" @keyup.space="!conversationTitle && $event.stopPropagation()">
              <button
                type="button"
                ref="modelTrigger"
                class="ch-model-toggle"
                data-ch="model-toggle"
                aria-haspopup="dialog"
                :aria-expanded="modelMenuOpen"
                :aria-label="`选择模型 ${currentModelLabel}`"
                :disabled="!currentModels.length"
                @click="toggleModelMenu"
              >
                <img v-if="currentModelIcon" class="ch-model-icon" :src="currentModelIcon" alt="" />
                <span class="ch-model-label">{{ currentModelLabel }}</span>
                <svg class="ch-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6.5 4 4 4-4" /></svg>
              </button>
              <ul v-if="modelMenuOpen" ref="modelList" class="ch-model-list" data-ch="model-menu" role="dialog" :aria-label="`${activeMode.label}模型`" popover="manual">
                <li v-for="model in menuModels" :key="model.id" role="none">
                  <button
                    type="button"
                    class="ch-model-option"
                    data-ch="model-option"
                    :data-ch-model="model.id"
                    :aria-pressed="model.id === activeParams.modelId"
                    :aria-expanded="currentMode==='agent' && reasoningLevels(model).length ? reasoningModelId===model.id : undefined"
                    :title="modelLabel(model)"
                    @click="chooseModel(model.id)"
                  >
                    <img v-if="modelIcon(model)" :src="modelIcon(model)" alt="" />
                    <span>{{ modelLabel(model) }}</span>
                    <svg v-if="model.id === activeParams.modelId" class="ch-check" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 6.8" /></svg>
                  </button>
                  <div v-if="reasoningModelId===model.id && model.id===activeParams.modelId" class="ch-reasoning-levels" role="group" :aria-label="`${modelLabel(model)} 思考等级`">
                    <button v-for="level in ['auto', ...reasoningLevels(model)]" :key="level" type="button" :aria-pressed="(activeParams.reasoningLevel || 'auto')===level" @click.stop="confirmReasoningLevel(level)">{{level==='auto'?'自动':reasoningLevelLabel(level)}}</button>
                  </div>
                </li>
                <li v-if="!menuModels.length" class="ch-model-empty" role="none">没有支持「{{ featureLabel }}」的模型</li>
                <li v-else-if="menuModels.length < currentModels.length" class="ch-model-note" role="none" data-ch="model-filter-note">已按「{{ featureLabel }}」筛选</li>
              </ul>
            </div>

            <div v-if="conversationTitle && attachmentsEnabled" class="ch-attach-compact-wrap">
              <button
                type="button"
                ref="compactAttachTrigger"
                class="ch-icon ch-attach-compact"
                data-ch="attach"
                :aria-label="`添加附件 · 支持 ${acceptLabel} · 总体积最多 60 MB`"
                :title="`添加附件 · 支持 ${acceptLabel} · 当前 ${attachmentTotalLabel}`"
                aria-haspopup="menu"
                :aria-expanded="attachMenuOpen"
                @click="toggleAttachMenu"
                @keydown.down.prevent="openAttachMenu(0)"
                @keydown.up.prevent="openAttachMenu(-1)"
              ><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" /></svg></button>
              <div v-if="attachMenuOpen" ref="attachMenu" class="ch-attach-menu" data-ch="attach-menu" role="menu" aria-label="添加附件" @keydown="attachMenuKey" @focusout="attachMenuFocusOut">
                <button type="button" role="menuitem" data-ch="attach-local" @click="chooseLocalUpload">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 13V4.5M6.5 8 10 4.5 13.5 8M4.5 12.5v3h11v-3" /></svg>
                  <span><strong>本地上传</strong><small>{{ currentMode === 'agent' ? '支持图片、视频、文档及批量选择' : `支持 ${acceptLabel}，可追加多个` }}</small></span>
                </button>
                <button v-if="currentMode === 'agent'" type="button" role="menuitem" data-ch="attach-folder" @click="chooseLocalFolder">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.8 6.2h5l1.4 1.7h8v8.3h-14.4zM2.8 6.2V4.2h5" /></svg>
                  <span><strong>导入文件夹</strong><small>批量登记文件夹内的图片和文档</small></span>
                </button>
                <button type="button" role="menuitem" data-ch="attach-library" @click="chooseLibraryAssets">
                  <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3.5" y="4" width="13" height="12" rx="2" /><path d="m4.5 13 3.2-3.4 2.4 2.3 1.9-1.8 3.5 3.1M7.8 7.6h.01" /></svg>
                  <span><strong>从资产库选择</strong><small>复用已有素材，免重复上传</small></span>
                </button>
              </div>
            </div>
            <button type="button" class="ch-icon" data-ch="parameters" :aria-label="`${activeMode.label}参数`" title="参数" :aria-expanded="paramsOpen" aria-controls="studio-creation-parameters" @click="paramsOpen = !paramsOpen">
              <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#wc-icon-sliders" /></svg>
            </button>
            <button v-if="!currentModels.length" type="button" class="ch-library ch-configure" data-ch="settings" @click="emit('open-settings')">配置模型</button>

            <button v-if="!conversationTitle && conversationHistory.length" type="button" class="ch-icon ch-home-history" data-ch="history" :popovertarget="historyId" aria-label="创作记录" title="创作记录">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 1 2.7 6.4M3 4v8h8m1-4v5l3 2" /></svg>
            </button>
            <button v-if="!conversationTitle" type="button" class="ch-icon" data-ch="memory" aria-label="记忆" title="创作记忆" aria-haspopup="dialog" @click="openMemory">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5a2 2 0 0 1 2-2h10v17H8a2 2 0 0 1 0-4h10M6 5v13m4-11h5m-5 4h5" /></svg>
            </button>
            <div v-if="conversationTitle && currentMode === 'agent'" ref="usageRoot" class="ch-usage">
              <button type="button" class="ch-usage-ring" data-ch="context-usage" :title="usageTitle" :aria-label="usageTitle" :aria-expanded="usageOpen" @click.stop="toggleUsage"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" class="ch-usage-track" /><circle cx="12" cy="12" r="8" class="ch-usage-fill" :stroke-dasharray="`${50.27 * (usageSnapshot.percent || 0) / 100} 50.27`" /></svg></button>
              <Teleport to="body"><section v-if="usageOpen" ref="usagePanel" class="ch-usage-panel" :style="usagePanelStyle" role="dialog" aria-label="上下文与调用统计" @click.stop>
                <header><strong>上下文与调用</strong><button type="button" aria-label="关闭用量详情" @click="usageOpen = false">×</button></header>
                <div class="ch-usage-tabs"><button type="button" :aria-pressed="usageMode === 'round'" @click="usageMode = 'round'">本轮</button><button type="button" :aria-pressed="usageMode === 'session'" @click="usageMode = 'session'">本会话</button></div>
                <dl><dt>当前模型</dt><dd>{{ currentModelLabel }}</dd><dt>用户配置容量</dt><dd>{{ usageNumber(usageSnapshot.configured) }}</dd><dt>模型声明上限</dt><dd>{{ usageSnapshot.modelLimit === null ? '暂无数据（按配置容量）' : usageNumber(usageSnapshot.modelLimit) }}</dd><dt>实际有效容量</dt><dd>{{ usageNumber(usageSnapshot.effective) }}</dd><dt>最近请求占用</dt><dd>{{ usageNumber(usageSnapshot.used) }}<small v-if="usageSnapshot.used !== null"> · 剩余 {{ usageNumber(usageSnapshot.remaining) }} · {{ usageSnapshot.percent.toFixed(1) }}%</small></dd><dt>自动压缩</dt><dd>{{ activeDraft.params.autoCompact ? '开启' : '关闭' }} · 阈值 {{ activeDraft.params.compactThreshold }}%</dd><dt>累计压缩次数</dt><dd>{{ props.compressionCount }}</dd><dt>最近压缩前后</dt><dd>{{ props.compressionNotice }}</dd></dl>
                <h4>模型请求 <small>真实回执，缺失不估算</small></h4><dl><dt>请求次数</dt><dd>{{ usageSnapshot.requests }}</dd><dt>累计输入 / 输出 Token</dt><dd>{{ usageNumber(usageSnapshot.input) }} / {{ usageNumber(usageSnapshot.output) }}</dd><dt>缓存命中 Token</dt><dd>{{ usageNumber(usageSnapshot.cached) }}</dd><dt>累计耗时</dt><dd>{{ usageSnapshot.elapsedMs === null ? '暂无数据' : (usageSnapshot.elapsedMs / 1000).toFixed(2) + ' 秒' }}</dd></dl>
                <h4>工具调用 <small>逻辑调用次数，不等于展开任务数</small></h4><dl><dt>调用总数 / 成功 / 失败</dt><dd>{{ toolStats.calls }} / {{ toolStats.success }} / {{ toolStats.failed }}</dd><dt>自动纠错次数</dt><dd>{{ toolStats.corrections }}</dd><dt>展开目标数</dt><dd>{{ toolStats.list.reduce((n, g) => n + g.expandedTasks, 0) }}</dd><dt>工具累计耗时</dt><dd>{{ (toolStats.elapsedMs / 1000).toFixed(2) }} 秒</dd></dl><details v-if="toolStats.list.length" class="ch-usage-tools"><summary>按工具展开（{{ toolStats.list.length }}种）</summary><ul><li v-for="tool in toolStats.list" :key="tool.name"><span>{{ tool.name }}</span><small>{{ tool.calls }}次 · 成功{{ tool.success }} · 失败{{ tool.failed }} · {{ tool.elapsedMs }}ms<template v-if="tool.expandedTasks"> · 展开{{ tool.expandedTasks }}项</template></small></li></ul></details>
                <p>上下文占用取最近一次真实请求快照；未返回 usage 时显示暂无数据。</p>
              </section></Teleport>
            </div>
            <slot v-if="conversationTitle && currentMode === 'agent'" name="agent-picker" />
            <button v-if="conversationTitle" type="button" class="ch-icon" data-ch="open-library" aria-label="提示词库" title="提示词库" @click="emit('open-cases')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v14m0-14C9 4 6 4 3 5v13c3-1 6-1 9 2 3-3 6-3 9-2V5c-3-1-6-1-9 1Z" /></svg>
            </button>
            <button v-if="currentMode === 'agent' && activeDraft.params.useHistory && agentMaterialCount > 0" type="button" class="ch-icon ch-material-entry" :class="{ 'is-warning': agentMaterialIssue > 0 }" data-ch="materials" :aria-label="`管理历史素材，共 ${agentMaterialCount} 张${agentMaterialIssue > 0 ? `，${agentMaterialIssue} 张原图不可用` : ''}`" :title="agentMaterialIssue > 0 ? `历史素材：${agentMaterialIssue} 张原图不可用` : `历史素材 · ${agentMaterialCount}`" :aria-expanded="agentMaterialsOpen" @click="emit('toggle-agent-materials')">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="14" height="12" rx="2" /><path d="M8 4h10a2 2 0 0 1 2 2v10M7 15l3-3 2.5 2 2-2L19 15" /></svg>
              <span class="ch-material-count" aria-hidden="true">{{ agentMaterialCount }}</span>
            </button>

            <button type="submit" class="ch-send" data-ch="submit" :aria-label="submitLabel" :title="submitLabel" :disabled="busy || !canSubmit">
              <svg v-if="!busy && conversationTitle" viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 18-7-7 18-3-8-8-3Zm8 3L21 3" /></svg>
              <svg v-else-if="!busy" viewBox="0 0 20 20" aria-hidden="true"><path d="M3.4 10h12.2M10.4 4.6 15.8 10l-5.4 5.4" /></svg>
              <span v-else class="ch-spinner" aria-hidden="true"></span>
            </button>
          </div>

          <div v-show="paramsOpen" id="studio-creation-parameters" class="ch-params" data-ch="params" :aria-label="`${activeMode.label}参数`">
            <div v-for="group in paramGroups" :key="group.key" class="ch-param" :class="{ 'is-wide': group.kind === 'ratio' || (group.options?.length || 0) > 6 || (group.gridOptions?.length || 0) > 0, 'is-threshold': group.key === 'compactThreshold' }" :data-ch-group="group.key" role="group" :aria-label="group.label">
              <span class="ch-param-label">{{ group.label }}</span>
              <div class="ch-param-body">
                <template v-if="group.kind === 'ratio'">
                  <button
                    v-for="value in group.values"
                    :key="value"
                    type="button"
                    class="ch-chip ch-chip-ratio"
                    :data-ch="`param-${group.key}-${value}`"
                    :aria-pressed="group.value === value"
                    :title="value"

                    @click="setParam(group.key, value)"
                  >
                    <svg v-if="value !== 'auto' && ratioRect(value)" viewBox="0 0 26 26" aria-hidden="true"><rect v-bind="ratioRect(value)" /></svg>
                    <span>{{ value === 'auto' ? '自动' : value }}</span>
                  </button>
                </template>
                <template v-else-if="group.kind === 'duration'">
                  <div class="ch-range-wrap">
                    <input
                      class="ch-range"
                      :data-ch="`param-${group.key}`"
                      type="range"
                      :min="group.min"
                      :max="group.max"
                      :step="group.step"
                      :value="group.value"
                      :aria-label="group.key === 'compactThreshold' ? `上下文压缩阈值 ${group.min}% 到 ${group.max}%` : `视频时长 ${group.min} 到 ${group.max} 秒`"
                      @input="setDurationParam(group.key, Number($event.target.value), group)"
                    />
                    <div v-if="group.marks?.length" class="ch-range-marks" aria-hidden="false">
                      <button
                        v-for="mark in group.marks"
                        :key="mark"
                        type="button"
                        class="ch-range-mark"
                        :class="{ on: Number(group.value) === Number(mark) }"
                        :style="{ left: markOffset(group, mark) + '%' }"
                        :data-ch="`param-${group.key}-mark-${mark}`"
                        :aria-label="`设为 ${mark}s`"
                        @click="setDurationParam(group.key, mark, group)"
                      >{{ mark }}s</button>
                    </div>
                  </div>
                  <b class="ch-range-value">{{ group.key === 'compactThreshold' ? group.value + '%' : group.value + 's' }}<small v-if="group.capNotice" class="ch-range-cap">{{ group.capNotice }}</small></b>
                </template>
                <template v-else-if="group.kind === 'switch'">
                  <button
                    type="button"
                    class="ch-switch"
                    :data-ch="`param-${group.key}`"
                    role="switch"
                    :aria-checked="group.value === true"
                    :aria-label="group.label"
                    :disabled="group.disabled"
                    @click="setParam(group.key, group.value !== true)"
                  >
                    <i aria-hidden="true"></i>
                    <span>{{ group.onLabel || '开启' }}</span>
                  </button>
                </template>
                <template v-else-if="group.kind === 'text'">
                  <input
                    class="ch-text"
                    :data-ch="`param-${group.key}`"
                    type="text"
                    :value="group.value"
                    :list="group.datalist"
                    :maxlength="group.maxlength"
                    :aria-label="group.label"

                    @keydown.enter.prevent
                    @input="setParam(group.key, $event.target.value)"
                  />
                </template>
                <template v-else-if="group.kind === 'model'">
                  <select
                    class="ch-text ch-param-model-select"
                    :data-ch="`param-${group.key}`"
                    :value="group.value"
                    :aria-label="group.label"
                    :disabled="busy"
                    @change="chooseModel($event.target.value, true)"
                  >
                    <option v-for="option in group.options" :key="option.value" :value="option.value">{{ option.label }}</option>
                  </select>
                </template>
                <template v-else>
                  <button
                    v-if="group.autoOption"
                    type="button"
                    class="ch-chip"
                    :data-ch="`param-${group.key}-${group.autoOption.value}`"
                    :aria-pressed="String(group.value) === String(group.autoOption.value)"
                    @click="setParam(group.key, group.autoOption.value)"
                  >{{ group.autoOption.label }}</button>
                  <div v-if="group.gridOptions?.length" class="ch-chip-grid" :style="{ '--ch-grid-cols': group.cols || 7 }">
                    <button
                      v-for="option in group.gridOptions"
                      :key="String(option.value)"
                      type="button"
                      class="ch-chip"
                      :data-ch="`param-${group.key}-${option.value}`"
                      :aria-pressed="String(group.value) === String(option.value)"
                      @click="setParam(group.key, option.value)"
                    >{{ option.label }}</button>
                  </div>
                  <template v-else>
                    <button
                      v-for="option in group.options || []"
                      :key="String(option.value)"
                      type="button"
                      class="ch-chip"
                      :data-ch="`param-${group.key}-${option.value}`"
                      :aria-pressed="String(group.value) === String(option.value)"
                      @click="setParam(group.key, option.value)"
                    >{{ option.label }}</button>
                  </template>
                </template>
              </div>
            </div>
          </div>

          <div v-if="caseFillVisible || error || notice || featureHint || audioUrl" class="ch-composer-foot">
            <button v-if="caseFillVisible" type="button" class="ch-undo" data-ch="undo-case" @click="undoCaseFill">
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 9h7.5a4.5 4.5 0 0 1 0 9H8M4 9l3.4-3.4M4 9l3.4 3.4" /></svg>
              撤销填词
            </button>
            <p v-if="error" class="ch-error" role="alert" data-ch="error">{{ error }}</p>
            <p v-else-if="notice" class="ch-notice" role="status" data-ch="notice">{{ notice }}</p>
            <p v-else-if="featureHint" class="ch-hint" role="status" data-ch="feature-hint">{{ featureHint }}</p>
            <audio v-if="audioUrl" class="ch-audio" data-ch="audio-result" :src="audioUrl" controls></audio>
          </div>

          <p v-if="lengthHint" class="ch-count" :class="{ 'is-limit': remainingCharacters <= 0 }">{{ characterCount }} / {{ activeMode.limit }}</p>
        </form>

        <slot v-if="!conversationTitle" name="results"></slot>

        <div v-if="!conversationTitle" class="ch-cases" data-ch="cases">
          <StudioHomeCases
            :active="active"
            :source="promptSource"
            @use="applyCase"
            @open-library="emit('open-cases')"
          />
        </div>
      </div>
    </div>

    <section v-if="conversationHistory.length" ref="historyPanel" :id="historyId" class="ch-history" popover="auto" aria-label="创作记录" @toggle="pendingDeleteConversation = ''">
      <h2>创作记录</h2>
      <div v-for="item in conversationHistory" :key="item.id" class="ch-history-row" :class="{ 'is-confirming': pendingDeleteConversation === item.id }">
        <button type="button" class="ch-history-pick" :aria-current="item.id === conversationId ? 'true' : undefined" :disabled="busy || conversationBusy" :title="item.title" @click="chooseCreationHistory(item.id)">
          <span>{{ item.title }}</span><svg v-if="item.id === conversationId" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10 3 3 7-7" /></svg>
        </button>
        <button type="button" class="ch-history-delete" :aria-label="`删除创作记录：${item.title}`" title="删除这条创作记录" aria-haspopup="dialog" :aria-expanded="pendingDeleteConversation === item.id" :disabled="busy || conversationBusy" @click.stop="requestDeleteConversation(item.id)">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 6h11M8 3.8h4M6 6l.7 10h6.6L14 6M8.5 8.8v4.5m3-4.5v4.5" /></svg>
        </button>
        <div v-if="pendingDeleteConversation === item.id" class="ch-history-delete-confirm" role="dialog" aria-label="确认删除这条创作记录" @click.stop>
          <span>删除这条创作记录？</span>
          <button type="button" class="ch-history-delete-cancel" @click="pendingDeleteConversation = ''">取消</button>
          <button type="button" class="ch-history-delete-confirm-yes" @click="confirmDeleteConversation(item.id)">删除</button>
        </div>
      </div>
    </section>

    <input
      ref="fileInput"
      class="ch-file-input"
      type="file"
      multiple
      :accept="acceptAttribute"
      tabindex="-1"
      aria-hidden="true"
      @change="onFilePicked"
    />
    <input
      ref="folderInput"
      class="ch-file-input"
      type="file"
      multiple
      webkitdirectory
      directory
      :accept="acceptAttribute"
      tabindex="-1"
      aria-hidden="true"
      @change="onFilePicked"
    />
    <CreationAssetPicker
      :open="assetPickerOpen"
      :mode="currentMode"
              :video-references-allowed="currentMode === 'agent' || currentVideoStrategy.mode === 'native'"
      :public-video-required="publicVideoRequired"
      :existing-ids="existingAssetIds"
      :existing-count="uniqueAttachmentCount"
      :limit="attachmentLimit"
      @close="closeAssetPicker"
      @confirm="addLibraryAssets"
    />
    <dialog v-if="previewFile" ref="previewDialog" class="ch-preview" :aria-label="`附件预览：${previewFile.name}`" @cancel.prevent="closeAttachmentPreview" @click="onPreviewBackdrop">
      <section class="ch-preview-panel" @click.stop>
        <header class="ch-preview-head">
          <strong :title="previewFile.name">{{ previewFile.name }}</strong>
          <button type="button" aria-label="关闭预览" title="关闭" @click="closeAttachmentPreview">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <img v-if="previewFile.kind === 'image'" :src="previewFile.url" alt="" />
        <video v-else-if="previewFile.kind === 'video'" :src="previewFile.url" controls autoplay muted playsinline></video>
        <pre v-else>{{ previewFile.text }}</pre>
      </section>
    </dialog>
    <dialog v-if="managerOpen" ref="attachmentManagerDialog" class="ch-manager" aria-label="管理待发送素材" @cancel.prevent="closeAttachmentManager" @click="onAttachmentManagerBackdrop">
      <section class="ch-manager-panel" @click.stop>
        <header class="ch-manager-head">
          <div><h2>待发送素材</h2><p>{{ uniqueAttachmentCount }} 项 · {{ attachmentSizeLabel }} · 输入框保留前 4 项缩略图</p></div>
          <button type="button" aria-label="关闭素材管理" @click="closeAttachmentManager">关闭</button>
        </header>
        <div class="ch-manager-tools">
          <label><span>搜索素材</span><input v-model="managerQuery" type="search" placeholder="按文件名或类型筛选" aria-label="搜索待发送素材" /></label>
          <button type="button" :disabled="busy || !attachmentsEnabled" @click="appendFromManager">追加素材</button>
        </div>
        <ol v-if="managerPageItems.length" class="ch-manager-list" aria-label="待发送素材列表">
          <li v-for="entry in managerPageItems" :key="entry.key">
            <span class="ch-manager-index">{{ entry.index + 1 }}</span>
            <span class="ch-manager-thumb" :class="{ 'is-doc': !attachmentKind(entry.file) }"><img v-if="attachmentKind(entry.file) === 'image' && attachmentThumb(entry.file)" :src="attachmentThumb(entry.file)" alt="" loading="lazy" decoding="async" /><svg v-else viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.5h6l4 4v9H5zM11 3.5v4h4" /></svg></span>
            <span class="ch-manager-name"><strong :title="entry.file.name">{{ entry.file.name }}</strong><small>{{ entry.kindLabel }} · {{ attachmentSize(entry.file) }}{{ entry.file.fromAssetLibrary ? ' · 资产库复用' : entry.file.fromSharedAssetLibrary ? ' · 共享素材' : '' }}</small></span>
            <button type="button" @click="openAttachmentPreview(entry.file)">预览</button>
            <button type="button" :disabled="busy || props.conversationBusy" @click="removeManagedFile(entry)">移除</button>
          </li>
        </ol>
        <p v-else class="ch-manager-empty">没有匹配的素材。可清空搜索条件，或追加新的图片和文档。</p>
        <footer class="ch-manager-foot">
          <span>筛选 {{ managerFiltered.length }} 项 · 第 {{ managerPage + 1 }} / {{ managerPageCount }} 页 · 每页 40 项</span>
          <div>
            <button type="button" :disabled="managerPage === 0" @click="managerPage--">上一页</button>
            <button type="button" :disabled="managerPage + 1 >= managerPageCount" @click="managerPage++">下一页</button>
          </div>
        </footer>
      </section>
    </dialog>
    <StudioCreationMemory v-if="memoryOpen" @close="closeMemory" />
    <datalist v-if="currentMode === 'audio'" id="ch-voice-options">
      <option v-for="voice in VOICE_PRESETS" :key="voice" :value="voice"></option>
    </datalist>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue'
import { useLalangChatScroll } from '../composables/useLalangChatScroll.js'
import { IMAGE_QUALITY_LABELS, QUALITY_KEY_ORDER, normalizeImageResolution } from '../../shared/image-quality-pricing.js'
import {
  PROMPT_HISTORY_MAX_LENGTH, PROMPT_HISTORY_STORAGE_KEY,
  addPromptHistory, filterPromptHistory, normalizePromptHistory, promptHistoryLabel, removePromptHistory,
} from '../utils/promptHistory.js'
import { IMAGE_PANEL_RATIOS, ratioTileRect } from '../utils/promptImageSettings.js'
import {
  normalizeVideoDuration,
  normalizeVideoRatio,
  normalizeVideoResolution,
  videoCapabilitiesForModel,
  videoDurationOptionsForModel,
  videoDurationRangeForModel,
  videoRatioOptionsForModel,
  videoResolutionOptionsForModel,
} from '../utils/canvas-video-workflow.js'
import { modelIconPath } from '../utils/model-icons.js'
import { conversationSnapshot, sumUsage } from '../utils/creationUsage.js'
import { usagePanelPlacement } from '../utils/usagePanelPlacement.js'
import { desktopModelFeatureLabels } from '../../shared/desktop-model-config.js'
import { normalizeReasoningLevels, reasoningLevelLabel } from '../../shared/reasoning-levels.js'
import { applyOptionPrefs, isGroupHidden } from '../utils/creationParamPrefs.js'
import {
  CONTEXT_WINDOW_CHOICES,
  CONTEXT_WINDOW_DEFAULT,
  COMPACT_THRESHOLD_DEFAULT,
  COMPACT_THRESHOLD_MAX,
  COMPACT_THRESHOLD_MIN,
  contextWindowTokens,
} from '../../shared/context-budget.js'
import StudioHomeCases from './StudioHomeCases.vue'
import StudioCreationMemory from './StudioCreationMemory.vue'
import CreationAssetPicker from './CreationAssetPicker.vue'
import { allowChatImageDrop, hasChatImageDrag, takeChatImageDrop } from '../utils/chat-image-drag.js'
import { assetNumberLabel } from '../../shared/asset-library.js'
import {
  assetToCreationAttachment,
  attachmentKey,
  CREATION_ATTACHMENT_LIMIT,
  CREATION_ATTACHMENT_TOTAL_BYTES,
  CREATION_IMAGE_MAX_BYTES,
  CREATION_VIDEO_MAX_BYTES,
  CREATION_VIDEO_MAX_SECONDS,
  creationAttachmentTotalBytes,
  creationAttachmentLimit,
  filterAttachmentEntries,
  creationAttachmentIssue,
  creationAttachmentKind,
  isCreationDocument,
  mergeCreationAttachments,
  pageAttachmentEntries,
  uniqueCreationAttachments,
} from '../utils/creationAttachments.js'
import { compressImage } from '../utils/compress-image.js'
import { compressVideo } from '../utils/compress-video.js'
import { readVideoFileMetadata } from '../utils/video-trim.js'
import { videoInputStrategy } from '../utils/creationVideoAdapter.js'

const props = defineProps({
  active: { type: Boolean, default: false },
  theme: { type: String, default: '' },
  promptSource: { type: String, default: '' },
  modelOptions: { type: Object, default: () => ({}) },
  create: { type: Function, required: true },
  conversationId: { type: String, default: '' },
  conversationTitle: { type: String, default: '' },
  conversationHistory: { type: Array, default: () => [] },
  conversationBusy: { type: Boolean, default: false },
  conversationExecuting: { type: Boolean, default: false },
  // 上个待澄清任务的原图已在悬浮面板中展示；此时隐藏大 +，保留补图入口。
  agentOriginals: { type: Boolean, default: false },
  inheritsAgentImages: { type: Function, default: null },
  // 四的澄清快照已提供「补图」动作时，补图入口只保留面板/胶囊中的那一处，输入区不再重复。
  supplementViaPanel: { type: Boolean, default: false },
  agentMaterialCount: { type: Number, default: 0 },
  agentMaterialIssue: { type: Number, default: 0 },
  agentMaterialsOpen: { type: Boolean, default: false },
  usageRecords: { type: Array, default: () => [] },
  toolTraces: { type: Array, default: () => [] },
  compressionCount: { type: Number, default: 0 },
  compressionNotice: { type: String, default: '暂无数据' },
  bootPhase: { type: String, default: 'done' },
  historyPrompts: { type: Array, default: () => [] },
})
const emit = defineEmits(['open-cases', 'open-settings', 'new-conversation', 'open-conversation', 'delete-conversation', 'reuse-chat-image', 'toggle-agent-materials', 'open-agent-materials'])

const historyId = `studio-history-${useId()}`
const historyPanel = ref(null)
const memoryOpen = ref(false)
let memoryTrigger
function openMemory(event) {
  memoryTrigger = event.currentTarget
  if (historyPanel.value?.matches(':popover-open')) historyPanel.value.hidePopover()
  closeComposerMenus()
  memoryOpen.value = true
}
function closeMemory() {
  memoryOpen.value = false
  const trigger = memoryTrigger
  memoryTrigger = null
  nextTick(() => {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    else if (props.active) promptEl.value?.focus({ preventScroll: true })
  })
}
watch(() => props.active, active => { if (!active && memoryOpen.value) closeMemory() })
const editorExpanded = ref(false)
const threadViewport = ref(null)
const threadContent = ref(null)
const threadScroll = useLalangChatScroll(threadViewport, threadContent)
watch(() => props.conversationId, () => {
  editorExpanded.value = false
  paramsOpen.value = false
  closeModelMenu()
  threadScroll.toBottom()
}, { flush: 'post' })
function openConversation(id) {
  emit('open-conversation', id)
  historyPanel.value?.hidePopover()
}
const pendingDeleteConversation = ref('')
function chooseCreationHistory(id) { pendingDeleteConversation.value = ''; openConversation(id) }
function requestDeleteConversation(id) { pendingDeleteConversation.value = pendingDeleteConversation.value === id ? '' : id }
function confirmDeleteConversation(id) { pendingDeleteConversation.value = ''; emit('delete-conversation', id) }

const MODES = Object.freeze([
  {
    id: 'agent', label: 'Agent 模式', limit: 8000, accept: 'image/*,video/*,.txt,.md,.csv,.json',
    acceptLabel: '图片、视频或文本文件', placeholder: '描述你想完成的任务。需要生成素材时，Agent 会先给出可确认的任务卡…',
  },
  {
    id: 'image', label: '图片创作', limit: 8000, accept: 'image/*',
    acceptLabel: '图片', placeholder: '描述你想生成的画面，可添加参考图…',
  },
  {
    id: 'video', label: '视频创作', limit: 8000, accept: 'image/*,video/*',
    acceptLabel: '图片或视频', placeholder: '描述画面、动作与运镜，可添加参考素材…',
  },
  {
    id: 'audio', label: '音频创作', limit: 4096, accept: '',
    acceptLabel: '无附件', placeholder: '输入要合成语音的文字（最多 4096 字符）…',
  },
])
const MODE_IDS = MODES.map((item) => item.id)
const SUBMIT_LABELS = Object.freeze({ agent: '发送给 Agent', image: '生成图片', video: '生成视频', audio: '生成音频' })
const VIDEO_DURATION_MARKS = Object.freeze([10, 15, 30, 45])
const VOICE_PRESETS = Object.freeze(['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'])
const STORAGE_KEY = 'studio.creation.home.v1'
const BACKGROUND_LABELS = Object.freeze({ auto: '自动', opaque: '不透明', transparent: '透明' })

/*
 * Cases live in their own component: it owns loading, sources and card rendering,
 * this page only forwards `active`/`source` and applies a chosen prompt.
 */

const promptInputId = 'studio-creation-prompt'
const promptHistoryId = `studio-prompt-history-${useId()}`
const currentMode = ref('agent')
const busy = ref(false)
const compressingCount = ref(0)
const error = ref('')
const notice = ref('')
const dragging = ref(false)
const modelMenuOpen = ref(false)
const modelTrigger = ref(null)
const modelList = ref(null)
const reasoningModelId = ref(null)
const paramsOpen = ref(false)
const audioUrl = ref('')
const caseFill = ref(null)
const promptEl = ref(null)
const promptHistoryPanel = ref(null)
const rememberedPrompts = ref([])
const promptHistoryOpen = ref(false)
const promptHistoryActive = ref(-1)
const pendingDeleteEntry = ref('')
let promptHistoryInitialized = false
const deleteTriggers = new Map()
// The composer reminder is deliberately compact: stored history may contain
// more entries, but only the three latest matching suggestions are shown.
const filteredPromptHistory = computed(() => filterPromptHistory(rememberedPrompts.value, activeDraft.value.text).slice(0, 3))
const promptHistoryVisible = computed(() => !busy.value && !props.conversationBusy && !props.conversationExecuting && promptHistoryOpen.value && filteredPromptHistory.value.length > 0)
const fileInput = ref(null)
const folderInput = ref(null)
const previewDialog = ref(null)
const previewFile = ref(null)
const attachmentManagerDialog = ref(null)
const managerOpen = ref(false), managerQuery = ref(''), managerPage = ref(0)
const attachMenuOpen = ref(false)
const attachTrigger = ref(null), compactAttachTrigger = ref(null), supplementTrigger = ref(null), attachMenu = ref(null)
const assetPickerOpen = ref(false)
const thumbFailures = reactive(new Set())
const localPreviewUrls = new Map()
const documentTheme = ref('')

const drafts = reactive(createDrafts())

function defaultParams(mode) {
  if (mode === 'agent') return { modelId: '', reasoningLevel: 'auto', useHistory: true, contextWindow: CONTEXT_WINDOW_DEFAULT, autoCompact: true, compactThreshold: COMPACT_THRESHOLD_DEFAULT }
  if (mode === 'image') {
    return { modelId: '', ratio: '1:1', resolution: '1K', cnt: '1', quality: '', imageBackground: 'auto', imageResolutionAuto: false }
  }
  if (mode === 'video') return { modelId: '', ratio: '16:9', duration: 5, resolution: '720p', generateAudio: false }
  return { modelId: '', voice: 'alloy' }
}

function createDrafts() {
  return Object.fromEntries(MODE_IDS.map((id) => [id, { text: '', files: [], params: defaultParams(id) }]))
}

const activeDraft = computed(() => drafts[currentMode.value])
const activeParams = computed(() => drafts[currentMode.value].params)
const activeMode = computed(() => MODES.find((item) => item.id === currentMode.value) || MODES[0])
const imageFileCount = computed(() => files.value.filter((file) => creationAttachmentKind(file) === 'image').length)
const videoFileCount = computed(() => files.value.filter((file) => creationAttachmentKind(file) === 'video').length)
/** 当前输入实际走的功能：带图/带视频会切到对应操作，后端也用同一套规则复核。 */
const currentFeature = computed(() => {
  const mode = currentMode.value
  if (mode === 'agent') {
    const inherited = activeParams.value.useHistory && props.inheritsAgentImages?.(activeDraft.value.text)
    return imageFileCount.value > 0 || inherited ? 'vision' : 'agent'
  }
  if (mode === 'image') return imageFileCount.value > 0 ? 'image-to-image' : 'text-to-image'
  if (mode === 'video') {
    if (videoFileCount.value > 0 || imageFileCount.value > 1) return 'reference-to-video'
    return imageFileCount.value === 1 ? 'image-to-video' : 'text-to-video'
  }
  return 'text-to-audio'
})
const featureLabel = computed(() => desktopModelFeatureLabels[currentFeature.value] || currentFeature.value)
/** 模型带 `desktopFeatures` 时按功能过滤；缺失该字段的旧模型保持可用。 */
function modelSupportsFeature(model, feature = currentFeature.value) {
  const features = Array.isArray(model?.desktopFeatures) ? model.desktopFeatures : null
  return features ? features.includes(feature) : true
}
const menuModels = computed(() => currentModels.value.filter((model) => modelSupportsFeature(model)))
const currentModelSupported = computed(() => !currentModel.value || modelSupportsFeature(currentModel.value))
const currentVideoStrategy = computed(() => videoInputStrategy(currentModel.value || {}))
/** 只支持文生视频的模型才隐藏本机视频入口；其余模型自动走视频参考或帧图参考。 */
const localVideoBlocked = computed(() => currentMode.value === 'video' && currentVideoStrategy.value.mode === 'none')
const acceptAttribute = computed(() => {
  if (localVideoBlocked.value) return 'image/*'
  return activeMode.value.accept || undefined
})
const acceptLabel = computed(() => (localVideoBlocked.value && currentMode.value === 'video' ? '图片' : activeMode.value.acceptLabel))
const files = computed(() => activeDraft.value.files)
const attachmentLimit = computed(() => creationAttachmentLimit(currentMode.value))
const attachmentTotalLabel = computed(() => `${(creationAttachmentTotalBytes(files.value) / 1024 / 1024).toFixed(1)} MB / 60 MB`)
const visibleFiles = computed(() => currentMode.value === 'agent' ? files.value.slice(0, 4) : files.value)
const usageMode = ref('round'), usageOpen = ref(false), usageRoot = ref(null), usagePanel = ref(null), usagePanelStyle = ref({})
function toggleUsage() {
  usageOpen.value = !usageOpen.value
}
const usageRows = computed(() => (props.usageRecords || []).filter(row => usageMode.value === 'session' || row.round))
const toolStats = computed(() => {
  const rows = (props.toolTraces || []).filter(row => usageMode.value === 'session' || row.round)
  const groups = new Map()
  for (const row of rows) {
    const group = groups.get(row.name) || { name:row.name, calls:0, success:0, failed:0, elapsedMs:0, expandedTasks:0 }
    group.calls++;group[row.status === 'success' ? 'success' : 'failed']++;group.elapsedMs += Number(row.elapsedMs) || 0;group.expandedTasks += Number(row.expandedTasks) || 0;groups.set(row.name, group)
  }
  const list = [...groups.values()].sort((a,b)=>b.calls-a.calls||a.name.localeCompare(b.name))
  return { rows, list, calls:list.reduce((n,g)=>n+g.calls,0), success:list.reduce((n,g)=>n+g.success,0), failed:list.reduce((n,g)=>n+g.failed,0), corrections:rows.filter(row=>row.status === 'failed' && row.autoCorrection).length, elapsedMs:rows.reduce((n,row)=>n+(Number(row.elapsedMs)||0),0) }
})
const usageSnapshot = computed(() => {
  const rows = usageRows.value.slice().sort((a, b) => Number(a.receivedAt || 0) - Number(b.receivedAt || 0))
  const { last, used } = conversationSnapshot(props.usageRecords || [])
  const configured = contextWindowTokens(activeDraft.value.params.contextWindow)
  const modelLimit = Number(currentModel.value?.contextWindow || currentModel.value?.capabilitySpec?.inputs?.context?.maxLength)
  const effective = Number.isFinite(modelLimit) && modelLimit > 0 ? Math.min(configured, modelLimit) : configured
  const sum = key => sumUsage(rows, key)
  const input = sum('inputTokens'), output = sum('outputTokens'), cached = sum('cachedInputTokens'), elapsedMs = sum('elapsedMs')
  const percent = used === null ? null : Math.min(100, Math.max(0, used / Math.max(1, effective) * 100))
  return { rows, last, used, remaining: used === null ? null : Math.max(0, effective - used), configured, effective, modelLimit: Number.isFinite(modelLimit) && modelLimit > 0 ? modelLimit : null, percent, requests: rows.length, input, output, cached, elapsedMs }
})
const usageTitle = computed(() => usageSnapshot.value.used === null ? '上下文用量：暂无数据' : `已用 ${usageSnapshot.value.used} / 有效容量 ${usageSnapshot.value.effective} · ${usageSnapshot.value.percent.toFixed(1)}% · 剩余 ${usageSnapshot.value.remaining}`)
const usageNumber = value => value === null || value === undefined ? '暂无数据' : Number(value).toLocaleString('zh-CN')
function closeUsageOnOutside(event) { if (usageOpen.value && !usageRoot.value?.contains(event.target) && !usagePanel.value?.contains(event.target)) usageOpen.value = false }
function closeUsageOnEscape(event) {
  if (event.key !== 'Escape' || event.isComposing || !usageOpen.value) return
  event.preventDefault()
  usageOpen.value = false
  usageRoot.value?.querySelector('button')?.focus({preventScroll:true})
}
watch([currentMode, () => props.active, () => props.conversationId], () => { usageOpen.value = false })
watch([usageOpen, usageRoot, usagePanel], ([open, root, panel], _, cleanup) => {
  if (!open || !root || !panel) return
  const visual = window.visualViewport
  let frame = 0
  function position() {
    frame = 0
    const anchor = root.getBoundingClientRect()
    const viewport = visual || {width:window.innerWidth, height:window.innerHeight}
    const top = viewport.offsetTop || 0, left = viewport.offsetLeft || 0
    if (!anchor.width || !anchor.height || anchor.bottom <= top || anchor.top >= top + viewport.height || anchor.right <= left || anchor.left >= left + viewport.width) {
      usageOpen.value = false
      return
    }
    usagePanelStyle.value = usagePanelPlacement(anchor, viewport, window.innerHeight)
  }
  function schedule(event) {
    if (event?.target instanceof Node && panel.contains(event.target)) return
    if (!frame) frame = requestAnimationFrame(position)
  }
  position()
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
  for (const el of [root,root.parentElement,root.closest('.ch-composer'),root.closest('.ch-stage')]) if (el) observer?.observe(el)
  window.addEventListener('resize', schedule)
  window.addEventListener('scroll', schedule, true)
  visual?.addEventListener('resize', schedule)
  visual?.addEventListener('scroll', schedule)
  document.addEventListener('pointerdown', closeUsageOnOutside, true)
  document.addEventListener('keydown', closeUsageOnEscape, true)
  cleanup(() => {
    observer?.disconnect()
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', schedule)
    window.removeEventListener('scroll', schedule, true)
    visual?.removeEventListener('resize', schedule)
    visual?.removeEventListener('scroll', schedule)
    document.removeEventListener('pointerdown', closeUsageOnOutside, true)
    document.removeEventListener('keydown', closeUsageOnEscape, true)
  })
}, { flush:'post' })
const hiddenAttachmentCount = computed(() => Math.max(0, files.value.length - visibleFiles.value.length))
const managerFiltered = computed(() => {
  const entries = files.value.map((file, index) => ({ file, index, key: `${attachmentKey(file)}-${index}`, kindLabel: attachmentKind(file) === 'image' ? '图片' : attachmentKind(file) === 'video' ? '视频' : '文档' }))
  return filterAttachmentEntries(entries, managerQuery.value)
})
const managerPageState = computed(() => pageAttachmentEntries(managerFiltered.value, managerPage.value, 40))
const managerPageCount = computed(() => managerPageState.value.pageCount)
const managerPageItems = computed(() => managerPageState.value.items)
watch(managerQuery, () => { managerPage.value = 0 })
watch(() => managerFiltered.value.length, () => { managerPage.value = Math.min(managerPage.value, managerPageCount.value - 1) })
function attachmentSize(file) {
  const bytes = Number(file?.size) || 0
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`
}
const attachmentSizeLabel = computed(() => {
  const bytes = uniqueCreationAttachments(files.value).reduce((sum, file) => sum + (Number(file.size) || 0), 0)
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(0, Math.ceil(bytes / 1024))} KB`
})
const videoReferencesAllowed = computed(() => currentMode.value === 'agent' || currentVideoStrategy.value.mode !== 'none')
const publicVideoRequired = computed(() => false)
const existingAssetIds = computed(() => files.value.map((file) => String(file.assetId || '')).filter(Boolean))
const uniqueAttachmentCount = computed(() => uniqueCreationAttachments(files.value).length)
const submitLabel = computed(() => SUBMIT_LABELS[currentMode.value] || SUBMIT_LABELS.agent)
const attachmentsEnabled = computed(() => currentMode.value !== 'audio')
const hideAttachTrigger = computed(() => attachmentsEnabled.value && (files.value.length > 0 || props.agentOriginals === true))
const showAgentContext = computed(() => props.agentOriginals === true && currentMode.value === 'agent' && activeDraft.value.params.useHistory === true)
const showSupplementChip = computed(() => attachmentsEnabled.value && hideAttachTrigger.value && props.supplementViaPanel !== true && !props.conversationTitle)
const quietHead = computed(() => Boolean(props.conversationTitle) && files.value.length === 0 && !showSupplementChip.value)
const characterCount = computed(() => activeDraft.value.text.length)
const remainingCharacters = computed(() => activeMode.value.limit - characterCount.value)
const lengthHint = computed(() => characterCount.value >= activeMode.value.limit * 0.8)
const canSubmit = computed(() => !props.conversationBusy && activeDraft.value.text.trim().length > 0
  && Boolean(activeParams.value.modelId)
  && currentModelSupported.value
  && !(localVideoBlocked.value && videoFileCount.value > 0))
// Keep the labels separate from the private draft contents. Replacing even one file
// must produce a fresh snapshot while an update is waiting for other work to finish.
const draftModes = computed(() => MODES.filter(({id}) => {
  const files = drafts[id].files.slice()
  return drafts[id].text.trim() || files.length
}).map(mode => mode.label))
const caseFillVisible = computed(() => caseFill.value?.mode === currentMode.value && activeDraft.value.text === caseFill.value.applied)
/** 附件把功能切走时，就地提示而不动既有附件。 */
const featureHint = computed(() => {
  if (currentModel.value && !currentModelSupported.value) {
    return `当前模型不支持「${featureLabel.value}」，换一个模型即可继续，附件会保留。`
  }
  if (localVideoBlocked.value && videoFileCount.value > 0) {
    return '当前模型仅支持文生视频，不接受视频或帧图参考；请换用支持图生视频的模型。'
  }
  return ''
})

const themeKey = computed(() => {
  const declared = String(props.theme || '').toLowerCase()
  if (declared === 'light' || declared === 'dark') return declared
  return documentTheme.value === 'light' ? 'light' : 'dark'
})
const greeting = computed(() => {
  const hour = greetingHour.value
  const head = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  return `${head}，今天想创作什么？`
})
const greetingHour = ref(new Date().getHours())

const modelGroups = computed(() => {
  const groups = props.modelOptions && typeof props.modelOptions === 'object' ? props.modelOptions : {}
  return Object.fromEntries(MODE_IDS.map((id) => [id, Array.isArray(groups[id]) ? groups[id].filter((model) => model && model.id) : []]))
})
const currentModels = computed(() => modelGroups.value[currentMode.value] || [])
const currentModel = computed(() => {
  const list = currentModels.value
  return list.find((model) => model.id === activeParams.value.modelId) || list[0] || null
})
const reasoningLevels = model => normalizeReasoningLevels(model?.reasoningLevels, model?.adapterId || model?.adapter || '')
const currentModelLabel = computed(() => {
  if (!currentModel.value) return '未配置模型'
  const level=currentMode.value==='agent'?activeParams.value.reasoningLevel:'auto'
  return `${modelLabel(currentModel.value)}${level&&level!=='auto'?` · 思考${reasoningLevelLabel(level)}`:''}`
})
const currentModelIcon = computed(() => (currentModel.value ? modelIcon(currentModel.value) : ''))

function modelLabel(model) {
  return String(model?.label || model?.name || model?.model || model?.id || '')
}
function modelIcon(model) {
  return String(model?.icon || '') || modelIconPath(model?.id, model)
}
function capabilitySpec(model = {}) {
  // 旧格式的 capabilities 是字符串数组，不能当成能力声明对象。
  if (model?.capabilities && typeof model.capabilities === 'object' && !Array.isArray(model.capabilities)) return model.capabilities
  if (model?.capabilitySpec && typeof model.capabilitySpec === 'object' && !Array.isArray(model.capabilitySpec)) return model.capabilitySpec
  return {}
}
function ratioRect(ratio) {
  return /^\d{1,2}:\d{1,2}$/.test(String(ratio || '')) ? ratioTileRect(String(ratio)) : null
}
function imageRatioChoices(model) {
  const field = capabilitySpec(model).outputs?.ratio
  const values = field?.enabled !== false && Array.isArray(field?.values) ? field.values.filter(Boolean) : []
  return values.length ? values : [...IMAGE_PANEL_RATIOS]
}
function imageResolutionChoices(model) {
  const field = capabilitySpec(model).outputs?.resolution
  const values = field?.enabled !== false && Array.isArray(field?.values) ? field.values.map((value) => normalizeImageResolution(value)).filter(Boolean) : []
  return values.length ? [...new Set(values)] : ['1K', '2K', '4K']
}
function imageQualityChoices(model) {
  const declared = model?.supportedQualities
    ?? model?.parameterCapabilities?.quality?.values
    ?? model?.parameterCapabilities?.quality?.options
    ?? capabilitySpec(model).controls?.quality?.values
  const normalized = Array.isArray(declared) ? [...new Set(declared.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean))] : []
  return [
    ...QUALITY_KEY_ORDER.filter((key) => normalized.includes(key)),
    ...normalized.filter((key) => !QUALITY_KEY_ORDER.includes(key)),
  ]
}
function imageBackgroundChoices(model) {
  const field = capabilitySpec(model).controls?.background
  if (!field || field.enabled === false || !Array.isArray(field.values)) return []
  return field.values.filter((value) => ['auto', 'opaque', 'transparent'].includes(value))
}
/** 桌面图片任务只接受 1–4 张；单张模型直接收起张数。 */
function imageCountChoices(model) {
  const field = capabilitySpec(model).outputs?.count
  const max = Number(field?.max)
  const limit = Number.isFinite(max) && max > 0 ? Math.min(4, Math.max(1, Math.floor(max))) : 4
  if (field?.enabled === false || limit <= 1) return [1]
  const values = []
  for (let value = 1; value <= limit; value++) values.push(value)
  return values
}
function normalizeCount(value, model) {
  const choices = imageCountChoices(model)
  const count = Number.parseInt(String(value ?? ''), 10)
  if (choices.includes(count)) return String(count)
  return String(choices[choices.length - 1] || 1)
}
// 设置页「创作参数」里的候选集合；模型声明的排前面，其余补齐后由勾选决定去留。
const HOME_VIDEO_RATIO_CHOICES = Object.freeze(['16:9', '9:16', '1:1', '4:3', '3:4'])
function videoRatioChoices(model) {
  const declared = videoRatioOptionsForModel(model || {})
  return [...new Set([...declared, ...HOME_VIDEO_RATIO_CHOICES])]
}
function videoResolutionChoices(model) {
  const values = videoResolutionOptionsForModel(model || {})
  return values.length ? values : ['720p']
}
function videoAudioCapability(model) {
  return videoCapabilitiesForModel(model || {}).supportsAudio === true
}

function normalizeParams(mode, params, model) {
  if (!model) return
  const changed=params.modelId!==model.id
  params.modelId = model.id
  if (mode === 'agent') {
    const levels = ['auto', ...reasoningLevels(model)]
    if (!levels.includes(params.reasoningLevel)) params.reasoningLevel = 'auto'
    return
  }
  if (mode === 'image') {
    const ratios = imageRatioChoices(model)
    if (!ratios.includes(params.ratio)) params.ratio = ratios.includes('1:1') ? '1:1' : ratios[0]
    const resolutions = imageResolutionChoices(model)
    if (!resolutions.includes(params.resolution)) {
      const preferred = normalizeImageResolution(model.defaultResolution)
      params.resolution = resolutions.includes(preferred) ? preferred : resolutions[0]
    }
    const qualities = imageQualityChoices(model)
    if (!qualities.length) params.quality = ''
    else if (!qualities.includes(params.quality)) {
      const preferred = String(model.defaultQuality || '').toLowerCase()
      params.quality = qualities.includes(preferred) ? preferred : qualities[0]
    }
    const backgrounds = imageBackgroundChoices(model)
    if (!backgrounds.length) params.imageBackground = ''
    else if (!backgrounds.includes(params.imageBackground)) params.imageBackground = backgrounds.includes('auto') ? 'auto' : backgrounds[0]
    params.cnt = normalizeCount(params.cnt, model)
    return
  }
  if (mode === 'video') {
    params.ratio = normalizeVideoRatio(params.ratio, model)
    params.resolution = normalizeVideoResolution(params.resolution, model)
    const declared=(model.capabilitySpec||model.capabilities)?.outputs?.duration
    params.duration=normalizeVideoDuration(changed ? declared?.default ?? params.duration : params.duration,model)
    if (!videoAudioCapability(model)) params.generateAudio = false
  }
}

watch(
  [currentMode, () => props.modelOptions?.[currentMode.value]],
  () => {
    const list = currentModels.value
    if (!list.length) {
      activeParams.value.modelId = ''
      return
    }
    const model = list.find((item) => item.id === activeParams.value.modelId)
      || list.find((item) => modelSupportsFeature(item))
      || list[0]
    normalizeParams(currentMode.value, activeParams.value, model)
  },
  { immediate: true },
)
watch(currentModel, (model) => {
  if (model) normalizeParams(currentMode.value, activeParams.value, model)
})
watch(currentMode, () => {
  closeComposerMenus()
  assetPickerOpen.value = false
  closeAttachmentPreview()
  error.value = ''
  notice.value = ''
})
watch(() => [drafts.agent.text, drafts.image.text, drafts.video.text, drafts.audio.text, ...MODE_IDS.map((id) => drafts[id].params)], persistDrafts, { deep: true })
watch(() => props.active, (isActive) => {
  if (isActive) greetingHour.value = new Date().getHours()
  else {
    closeComposerMenus()
    assetPickerOpen.value = false
    closeAttachmentPreview()
  }
})

const paramGroups = computed(() => {
  const mode = currentMode.value
  const params = activeParams.value
  const model = currentModel.value || {}
  const modelGroup = { key:'modelId', label:'模型', kind:'model', value:params.modelId, options:currentModels.value.map(item=>({value:item.id,label:modelLabel(item)})) }
  if (mode === 'agent') {
    const groups = [{ ...modelGroup }, {
      key: 'useHistory', label: '连续对话', kind: 'switch',
      value: params.useHistory, onLabel: params.useHistory ? '记住对话' : '单次提问',
    }, {
      key: 'contextWindow', label: '上下文', kind: 'choice', value: params.contextWindow,
      options: applyOptionPrefs('agent', 'contextWindow', CONTEXT_WINDOW_CHOICES.map(item => ({ value: item.value, label: item.label }))),
    }]
    groups.push({
      key: 'autoCompact', label: '自动压缩', kind: 'switch',
      value: params.autoCompact === true,
      onLabel: params.autoCompact === true ? '自动压缩' : '不压缩',
    })
    if (params.autoCompact === true) {
      groups.push({
        key: 'compactThreshold', label: '压缩阈值', kind: 'duration',
        min: COMPACT_THRESHOLD_MIN, max: COMPACT_THRESHOLD_MAX, step: 5,
        value: Number(params.compactThreshold) || COMPACT_THRESHOLD_DEFAULT,
      })
    }
    const levels=reasoningLevels(currentModel.value)
    if(levels.length)groups.push({
      key:'reasoningLevel',label:'思考等级',kind:'choice',value:params.reasoningLevel||'auto',
      options:applyOptionPrefs('agent','reasoningLevel',[{value:'auto',label:'自动'},...levels.map(value=>({value,label:reasoningLevelLabel(value)}))]).filter(option=>['auto',...levels].includes(String(option.value))),
    })
    return groups.filter((group) => !isGroupHidden('agent', group.key))
  }
  if (mode === 'image') {
    const ratioValues = applyOptionPrefs('image', 'ratio', imageRatioChoices(model)).map((option) => option.value)
    const groups = [{ ...modelGroup }, {
      key: 'ratio', label: '比例', kind: 'choice',
      autoOption: ratioValues.includes('auto') ? { value: 'auto', label: '自动' } : null,
      gridOptions: ratioValues.filter((value) => value !== 'auto').map((value) => ({ value, label: value })),
      cols: 7,
      value: params.ratio,
    }]
    const resolutions = imageResolutionChoices(model)
    groups.push({
      key: 'resolution', label: '分辨率', kind: 'choice', value: params.imageResolutionAuto ? 'auto' : params.resolution,
      options: applyOptionPrefs('image', 'resolution', [{ value: 'auto', label: '自动' }, ...resolutions.map((value) => ({ value, label: value }))]),
    })
    const counts = imageCountChoices(model)
    if (counts.length > 1) {
      groups.push({
        key: 'cnt', label: '张数', kind: 'choice', value: String(params.cnt),
        options: counts.map((value) => ({ value: String(value), label: `${value} 张` })),
      })
    }
    const qualities = imageQualityChoices(model)
    if (qualities.length) {
      groups.push({
        key: 'quality', label: '质量', kind: 'choice', value: params.quality,
        options: applyOptionPrefs('image', 'quality', qualities.map((value) => ({ value, label: IMAGE_QUALITY_LABELS[value] || value }))),
      })
    }
    const backgrounds = imageBackgroundChoices(model)
    if (backgrounds.length > 1) {
      groups.push({
        key: 'imageBackground', label: '背景', kind: 'choice', value: params.imageBackground,
        options: applyOptionPrefs('image', 'imageBackground', backgrounds.map((value) => ({ value, label: BACKGROUND_LABELS[value] || value }))),
      })
    }
    return groups.filter((group) => !isGroupHidden('image', group.key))
  }
  if (mode === 'video') {
    const groups = [{ ...modelGroup }, {
      key: 'ratio', label: '比例', kind: 'choice', value: params.ratio,
      options: applyOptionPrefs('video', 'ratio', videoRatioChoices(model)).map(option=>option.value==='adaptive'?{...option,label:'智能'}:option),
    }]
    const {min,max,step}=videoDurationRangeForModel(model)
    const allowed=videoDurationOptionsForModel(model)
    groups.push({
      key: 'duration', label: '时长', kind: 'duration',
      // 滑轨上限跟随模型能力，避免手柄能拖到声明的上限之外。
      min,max,step:allowed.length>1&&allowed.every((v,i)=>!i||v-allowed[i-1]===allowed[1]-allowed[0]) ? allowed[1]-allowed[0] : step,
      capNotice: `（上限 ${max}s）`,
      marks: (allowed.length<=5?allowed:VIDEO_DURATION_MARKS).filter(mark=>allowed.includes(mark)&&mark>min&&mark<max),
      value:normalizeVideoDuration(params.duration,model),
      unit: 's',
    })
    const resolutions = videoResolutionChoices(model)
    if (resolutions.length > 1) {
      groups.push({
        key: 'resolution', label: '分辨率', kind: 'choice', value: params.resolution,
        options: applyOptionPrefs('video', 'resolution', resolutions),
      })
    }
    if (videoAudioCapability(model)) {
      groups.push({
        key: 'generateAudio', label: '声音', kind: 'switch',
        value: params.generateAudio === true, onLabel: params.generateAudio === true ? '生成声音' : '静音',
      })
    }
    return groups.filter((group) => !isGroupHidden('video', group.key))
  }
  return [modelGroup, {
    key: 'voice', label: '音色', kind: 'text', value: params.voice,
    datalist: 'ch-voice-options', maxlength: 100,
  }]
})

function setDurationParam(key, value, group) {
  setParam(key,key==='duration'?normalizeVideoDuration(value,currentModel.value):Math.min(group.max,Math.max(group.min,Math.round(value))))
}
function markOffset(group, mark) {
  const min = Number(group.min)
  const max = Number(group.max)
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0
  return Math.min(100, Math.max(0, ((Number(mark) - min) / (max - min)) * 100))
}
function setParam(key, value) {
  const params = activeParams.value
  if (key === 'resolution' && currentMode.value === 'image') {
    if (value === 'auto') {
      params.imageResolutionAuto = true
      return
    }
    params.imageResolutionAuto = false
    params.resolution = String(value)
    return
  }
  if (key === 'cnt') {
    params.cnt = String(value)
    return
  }
  if (key === 'duration') {
    params.duration = Number(value)
    return
  }
  if (key === 'quality') {
    params.quality = String(value)
    return
  }
  if (key === 'voice') {
    params.voice = String(value).slice(0, 100)
    return
  }
  params[key] = value
}

function selectMode(mode) {
  if (currentMode.value === mode) return
  closePromptHistory()
  currentMode.value = mode
  nextTick(() => promptEl.value?.focus())
}
function onPromptInput() {
  error.value = ''
  if (caseFill.value?.mode === currentMode.value && activeDraft.value.text !== caseFill.value.applied) caseFill.value = null
  pendingDeleteEntry.value = ''
  promptHistoryActive.value = -1
  if (busy.value || props.conversationBusy || props.conversationExecuting) { promptHistoryOpen.value = false; return }
  initializePromptHistory()
  if (document.activeElement === promptEl.value && filteredPromptHistory.value.length) promptHistoryOpen.value = true
  else if (!filteredPromptHistory.value.length) promptHistoryOpen.value = false
}

function persistPromptHistory() {
  try { localStorage.setItem(PROMPT_HISTORY_STORAGE_KEY, JSON.stringify({ version: 1, entries: rememberedPrompts.value })) } catch {}
}
function initializePromptHistory() {
  if (promptHistoryInitialized) return
  let saved = null
  try {
    const raw = JSON.parse(localStorage.getItem(PROMPT_HISTORY_STORAGE_KEY) || 'null')
    if (Array.isArray(raw)) saved = raw
    else if (Array.isArray(raw?.entries)) saved = raw.entries
  } catch { saved = null }
  if (saved) {
    rememberedPrompts.value = normalizePromptHistory(saved)
    promptHistoryInitialized = true
    return
  }
  const seeded = normalizePromptHistory(props.historyPrompts)
  if (!seeded.length) return
  rememberedPrompts.value = seeded
  promptHistoryInitialized = true
  persistPromptHistory()
}
function rememberPromptHistory(value) {
  initializePromptHistory()
  promptHistoryInitialized = true
  rememberedPrompts.value = addPromptHistory(rememberedPrompts.value, value)
  persistPromptHistory()
}
function promptHistoryText(entry) { return promptHistoryLabel(entry, PROMPT_HISTORY_MAX_LENGTH) }
function rememberedPromptTitle(entry) { return promptHistoryLabel(entry, 96) }
function rememberDeleteTrigger(entry, element) {
  if (element) deleteTriggers.set(entry, element)
  else deleteTriggers.delete(entry)
}
function openPromptHistory() {
  if (busy.value || props.conversationBusy || props.conversationExecuting || !props.active) return
  initializePromptHistory()
  if (!filteredPromptHistory.value.length) { promptHistoryOpen.value = false; return }
  promptHistoryOpen.value = true
  if (promptHistoryActive.value >= filteredPromptHistory.value.length) promptHistoryActive.value = -1
}
function closePromptHistory() {
  promptHistoryOpen.value = false
  promptHistoryActive.value = -1
  pendingDeleteEntry.value = ''
}
function choosePromptHistory(entry) {
  if (busy.value || !rememberedPrompts.value.includes(entry)) return
  activeDraft.value.text = entry.slice(0, activeMode.value.limit)
  caseFill.value = null
  error.value = ''
  notice.value = ''
  closePromptHistory()
  nextTick(() => {
    const input = promptEl.value
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(input.value.length, input.value.length)
  })
}
function movePromptHistory(direction, event) {
  if (busy.value || props.conversationBusy || props.conversationExecuting || event?.isComposing) return
  initializePromptHistory()
  const entries = filteredPromptHistory.value
  if (!entries.length) return
  event?.preventDefault()
  pendingDeleteEntry.value = ''
  if (!promptHistoryOpen.value) {
    promptHistoryOpen.value = true
    promptHistoryActive.value = direction > 0 ? 0 : entries.length - 1
    return
  }
  promptHistoryActive.value = promptHistoryActive.value < 0
    ? (direction > 0 ? 0 : entries.length - 1)
    : (promptHistoryActive.value + direction + entries.length) % entries.length
}
function onPromptEscape() {
  if (promptHistoryOpen.value || pendingDeleteEntry.value) closePromptHistory()
  else closeComposerMenus()
}
function requestDeletePromptHistory(entry) {
  if (busy.value || props.conversationBusy || props.conversationExecuting) return
  promptHistoryOpen.value = true
  promptHistoryActive.value = -1
  pendingDeleteEntry.value = pendingDeleteEntry.value === entry ? '' : entry
  nextTick(() => {
    if (pendingDeleteEntry.value === entry) promptHistoryPanel.value?.querySelector('.ch-prompt-delete-confirm .ch-prompt-confirm-cancel')?.focus({ preventScroll: true })
  })
}
function cancelDeletePromptHistory(returnFocus = true) {
  const entry = pendingDeleteEntry.value
  pendingDeleteEntry.value = ''
  if (!returnFocus || !entry) return
  nextTick(() => {
    const trigger = deleteTriggers.get(entry)
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  })
}
function confirmDeletePromptHistory() {
  const entry = pendingDeleteEntry.value
  if (!entry || !rememberedPrompts.value.includes(entry)) { pendingDeleteEntry.value = ''; return }
  rememberedPrompts.value = removePromptHistory(rememberedPrompts.value, entry)
  pendingDeleteEntry.value = ''
  promptHistoryActive.value = -1
  persistPromptHistory()
  nextTick(() => {
    if (!filteredPromptHistory.value.length) promptHistoryOpen.value = false
    promptEl.value?.focus({ preventScroll: true })
  })
}
function onPromptHistoryScroll() { if (pendingDeleteEntry.value) cancelDeletePromptHistory(false) }
function onPromptHistoryEscape() {
  if (pendingDeleteEntry.value) { cancelDeletePromptHistory(); return }
  closePromptHistory()
  nextTick(() => promptEl.value?.focus({ preventScroll: true }))
}
function applyCase(item) {
  const text = String(item?.prompt || item?.text || item?.content || '').trim()
  if (!text) return
  const limit = activeMode.value.limit
  const previous = activeDraft.value.text
  const applied = text.slice(0, limit)
  caseFill.value = previous.trim() ? { mode: currentMode.value, previous, applied } : null
  activeDraft.value.text = applied
  error.value = ''
  notice.value = ''
  nextTick(() => promptEl.value?.focus())
}
function undoCaseFill() {
  if (!caseFill.value) return
  activeDraft.value.text = caseFill.value.previous
  caseFill.value = null
}

function openFilePicker() {
  if (busy.value || !attachmentsEnabled.value) return
  fileInput.value?.click()
}
function focusAttachTrigger() {
  nextTick(() => (attachTrigger.value || compactAttachTrigger.value || supplementTrigger.value)?.focus({ preventScroll: true }))
}
function openAttachMenu(index) {
  if (busy.value || !attachmentsEnabled.value) return
  closeModelMenu()
  attachMenuOpen.value = true
  if (index !== undefined) nextTick(() => attachMenu.value?.querySelectorAll('[role="menuitem"]')[index === -1 ? 1 : 0]?.focus())
}
function toggleAttachMenu(event) {
  if (attachMenuOpen.value) attachMenuOpen.value = false
  else openAttachMenu(event.detail === 0 ? 0 : undefined)
}
function attachMenuKey(event) {
  const items = [...(attachMenu.value?.querySelectorAll('[role="menuitem"]') || [])]
  if (event.key === 'Escape') {
    event.stopPropagation()
    event.preventDefault()
    attachMenuOpen.value = false
    focusAttachTrigger()
  } else if (items.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    event.stopPropagation()
    const index = items.indexOf(document.activeElement)
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[target]?.focus()
  }
}
function attachMenuFocusOut(event) {
  if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) attachMenuOpen.value = false
}
function chooseLocalUpload() {
  attachMenuOpen.value = false
  openFilePicker()
  focusAttachTrigger()
}
function chooseLibraryAssets() {
  attachMenuOpen.value = false
  if (busy.value || !attachmentsEnabled.value) return
  error.value = ''
  notice.value = ''
  assetPickerOpen.value = true
}
function closeAssetPicker() {
  assetPickerOpen.value = false
  focusAttachTrigger()
}
function closeComposerMenus() {
  closeModelMenu()
  attachMenuOpen.value = false
  closePromptHistory()
}
function attachmentKind(file) {
  return creationAttachmentKind(file)
}
function localObjectUrl(file) {
  if (!file || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return ''
  if (!localPreviewUrls.has(file)) {
    try { localPreviewUrls.set(file, URL.createObjectURL(file)) } catch { return '' }
  }
  return localPreviewUrls.get(file) || ''
}
function attachmentThumb(file) {
  const kind = attachmentKind(file)
  if (!file || (kind !== 'image' && kind !== 'video')) return ''
  if (thumbFailures.has(attachmentKey(file))) return ''
  if (file.fromAssetLibrary || file.assetId) return file.previewUrl || file.url || ''
  return localObjectUrl(file)
}
function markThumbFailed(file) {
  if (file) thumbFailures.add(attachmentKey(file))
}
function attachmentOpeningUrl(file) {
  if (!file) return ''
  if (file.fromAssetLibrary || file.assetId) return file.url || file.previewUrl || ''
  return localObjectUrl(file)
}
function releaseFilePreview(file) {
  if (!file) return
  thumbFailures.delete(attachmentKey(file))
  const url = localPreviewUrls.get(file)
  if (!url) return
  try { URL.revokeObjectURL(url) } catch {}
  localPreviewUrls.delete(file)
}
async function openAttachmentPreview(file) {
  if (!file) return
  const kind = attachmentKind(file)
  let payload = null
  if (kind === 'image' || kind === 'video') {
    const url = attachmentOpeningUrl(file)
    if (url) payload = { key: attachmentKey(file), name: file.name, kind, url }
  } else if (typeof file.text === 'function') {
    let text = ''
    try { text = (await file.text()).slice(0, 4000) } catch {}
    payload = { key: attachmentKey(file), name: file.name, kind: 'text', text }
  }
  if (!payload) return
  previewFile.value = payload
  await nextTick()
  if (previewDialog.value && !previewDialog.value.open) previewDialog.value.showModal()
}
function closeAttachmentPreview() {
  if (previewDialog.value?.open) previewDialog.value.close()
  previewFile.value = null
}
function onPreviewBackdrop(event) {
  if (event.target === previewDialog.value) closeAttachmentPreview()
}
function allowedFiles(list) {
  const mode = currentMode.value
  const incoming = [...(list || [])].filter(Boolean)
  if (mode === 'audio') return { accepted: [], rejected: incoming.length, rejectedVideo: 0, blockedByPublicLink: false, message: '' }
  const videoReferences = videoReferencesAllowed.value
  const blockedByPublicLink = publicVideoRequired.value
  const accepted = []
  let rejected = 0
  let rejectedVideo = 0
  let message = ''
  let agentHasVideo = mode === 'agent' && activeDraft.value.files.some(file => attachmentKind(file) === 'video')
  for (const file of incoming) {
    const kind = creationAttachmentKind(file)
    const isImage = kind === 'image'
    const isVideo = kind === 'video'
    if (mode === 'agent' && !isImage && !isVideo && isCreationDocument(file)) {
      accepted.push(file)
      continue
    }
    const markAgentVideo = mode === 'agent' && isVideo
    if (markAgentVideo) {
      if (agentHasVideo) {
        rejected += 1; rejectedVideo += 1
        message = 'Agent 每次对话支持 1 个视频片段，请分批添加。'
        continue
      }
    }
    const kindOk = mode === 'agent' ? isImage || isVideo
      : mode === 'image' ? isImage
        : isImage || isVideo
    let issue = ''
    if (!kindOk) {
      issue = isVideo && mode !== 'video'
        ? (blockedByPublicLink ? '这个模型的参考视频需要公开链接，首页只能添加本机图片。' : '当前模式不接受视频附件，请选择图片。')
        : '当前模式不接受这类附件。'
    } else {
      issue = creationAttachmentIssue(file, {
        mode,
        videoReferencesAllowed: videoReferences,
        publicVideoRequired: blockedByPublicLink,
        library: false,
        skipVideoSize: isVideo && videoReferences && (mode === 'video' || mode === 'agent'),
      })
      if (issue && isVideo && blockedByPublicLink) issue = '这个模型的参考视频需要公开链接，首页只能添加本机图片。'
    }
    if (!issue) {
      accepted.push(file)
      if (markAgentVideo) agentHasVideo = true
    } else {
      rejected++
      if (isVideo) rejectedVideo++
      message = issue
    }
  }
  return { accepted, rejected, rejectedVideo, blockedByPublicLink, message }
}
function appendAttachments(incoming) {
  const result = mergeCreationAttachments(activeDraft.value.files, incoming, attachmentLimit.value)
  activeDraft.value.files = result.files
  return result
}
async function addFiles(list) {
  const { accepted, rejected, rejectedVideo, blockedByPublicLink, message } = allowedFiles(list)
  const bridge = window.walangxDesktop
  const attachLocalPath = file => {
    const localPath = typeof bridge?.localFilePath === 'function' ? bridge.localFilePath(file) : ''
    if (localPath) {
      try { Object.defineProperty(file, 'localPath', { value: localPath, enumerable: false, configurable: true }) } catch { /* Managed upload path remains available. */ }
    }
    return file
  }
  if (rejected) {
    notice.value = ''
    if (message) error.value = message
    else if (blockedByPublicLink && rejectedVideo) error.value = '这个模型的参考视频需要公开链接，首页只能添加本机图片。'
    else if (rejectedVideo) error.value = '当前模型仅支持文生视频，不接受视频或帧图参考；请换用支持图生视频的模型。'
    else error.value = '当前模式不接受这类附件。'
  }
  if (!accepted.length) return
  if (!rejected) error.value = ''
  notice.value = ''
  const ready = []
  let compressed = 0
  let used = creationAttachmentTotalBytes(activeDraft.value.files)
  for (const original of accepted) {
    if (used >= CREATION_ATTACHMENT_TOTAL_BYTES) {
      error.value = '附件总体积不能超过 60 MB，本次未再加入更多文件。'
      break
    }
    const kind = attachmentKind(original)
    const singleLimit = kind === 'image' ? CREATION_IMAGE_MAX_BYTES : kind === 'video' ? (currentMode.value === 'agent' ? Math.min(CREATION_VIDEO_MAX_BYTES, 12 * 1024 * 1024) : CREATION_VIDEO_MAX_BYTES) : CREATION_ATTACHMENT_TOTAL_BYTES
    const remaining = CREATION_ATTACHMENT_TOTAL_BYTES - used
    const targetBytes = Math.min(singleLimit, remaining)
    let candidate = original
    const mime = String(original.type || '').toLowerCase()
    try {
      if (kind === 'video') {
        const metadata = await readVideoFileMetadata(original)
        if (metadata.duration > CREATION_VIDEO_MAX_SECONDS + 0.5) { error.value = '视频最长 3 分钟，请先裁剪片段。'; continue }
        if (original.size > targetBytes) {
          compressingCount.value += 1
          notice.value = '正在自动压缩视频，保留原文件不变…'
          try {
            candidate = await compressVideo(original, { targetBytes, onProgress: progress => { notice.value = `正在自动压缩视频 ${Math.round(progress * 100)}%…` } })
            compressed += 1
          } catch (reason) {
            error.value = `视频自动压缩失败：${reason?.message || '请换用较小的视频'}`
            continue
          }
        }
      } else if (kind === 'image' && mime !== 'image/gif' && (original.size > targetBytes || original.size > 4 * 1024 * 1024)) {
        compressingCount.value += 1
        notice.value = '正在自动压缩图片…'
        candidate = await compressImage(original, { maxSize: Math.min(targetBytes, 8 * 1024 * 1024), maxWidth: 2560, maxHeight: 2560, quality: 0.86 })
        if (candidate !== original) compressed += 1
      }
      if ((Number(candidate.size) || 0) > targetBytes) {
        error.value = targetBytes < singleLimit
          ? `「${original.name || '附件'}」压缩后仍超过剩余总体积额度 ${(targetBytes / 1024 / 1024).toFixed(1)} MB。`
          : `「${original.name || '附件'}」压缩后仍超过单文件上限。`
        continue
      }
      attachLocalPath(candidate)
      ready.push(candidate)
      used += Number(candidate.size) || 0
    } finally {
      if (compressingCount.value > 0 && (kind === 'video' && original.size > targetBytes || kind === 'image' && (original.size > targetBytes || original.size > 4 * 1024 * 1024))) compressingCount.value -= 1
    }
  }
  if (ready.length) {
    const result = appendAttachments(ready)
    if (result.limitReached) error.value = `一次最多添加 ${attachmentLimit.value} 个附件。`
    if (compressed && !error.value) notice.value = `已自动压缩 ${compressed} 个附件；当前共 ${(creationAttachmentTotalBytes(activeDraft.value.files) / 1024 / 1024).toFixed(1)} MB / 60 MB。`
  }
  compressingCount.value = 0
}
async function onPromptPaste(event) {
  const data = event?.clipboardData
  if (!data || busy.value || !attachmentsEnabled.value) return
  const pasted = Array.from(data.files || []).filter(Boolean)
  if (!pasted.length) {
    for (const item of Array.from(data.items || [])) {
      if (item?.kind !== 'file') continue
      const file = item.getAsFile?.()
      if (file) pasted.push(file)
    }
  }
  if (!pasted.length) return
  event.preventDefault()
  event.stopPropagation()
  await addFiles(pasted)
}
function addLibraryAssets(items) {
  closeAssetPicker()
  if (busy.value || !attachmentsEnabled.value || !Array.isArray(items) || !items.length) return
  const mode = currentMode.value
  const attachments = []
  let issueMessage = ''
  let used = creationAttachmentTotalBytes(activeDraft.value.files)
  let agentHasVideo = mode === 'agent' && activeDraft.value.files.some(file => attachmentKind(file) === 'video')
  for (const item of items) {
    const issue = creationAttachmentIssue(item, {
      mode,
      videoReferencesAllowed: mode === 'agent' || currentVideoStrategy.value.mode === 'native',
      publicVideoRequired: publicVideoRequired.value,
      library: true,
    })
    if (issue) {
      issueMessage = `「${item.name || '素材'}」${issue}`
      continue
    }
    const attachment = assetToCreationAttachment(item)
    if (mode === 'agent' && attachment.kind === 'video') {
      if (agentHasVideo) { issueMessage = 'Agent 每次对话支持 1 个视频片段，请分批添加。'; continue }
      agentHasVideo = true
    }
    const size = Math.max(0, Number(attachment.size) || 0)
    if (used + size > CREATION_ATTACHMENT_TOTAL_BYTES) {
      issueMessage = `附件总体积不能超过 60 MB，「${item.name || '素材'}」未加入。`
      continue
    }
    attachments.push(attachment)
    used += size
  }
  const result = appendAttachments(attachments)
  notice.value = ''
  if (issueMessage) error.value = issueMessage
  else if (result.limitReached) error.value = `一次最多添加 ${attachmentLimit.value} 个附件。`
  else if (!result.added.length && result.skipped) error.value = '所选素材已在附件中。'
  else {
    error.value = ''
    if (result.added.length) notice.value = `已从资产库添加 ${result.added.length} 个附件`
  }
}
function onFilePicked(event) {
  const incoming = Array.from(event.target?.files || []).sort((a, b) => String(a.webkitRelativePath || a.name).localeCompare(String(b.webkitRelativePath || b.name), 'zh-CN'))
  addFiles(incoming)
  if (event.target) event.target.value = ''
}
function chooseLocalFolder() {
  attachMenuOpen.value = false
  if (busy.value || !attachmentsEnabled.value || currentMode.value !== 'agent') return
  folderInput.value?.click()
}
function manageAttachments() {
  error.value = ''
  managerQuery.value = ''
  managerPage.value = 0
  managerOpen.value = true
  nextTick(() => { if (attachmentManagerDialog.value && !attachmentManagerDialog.value.open) attachmentManagerDialog.value.showModal() })
}
function closeAttachmentManager() {
  if (attachmentManagerDialog.value?.open) attachmentManagerDialog.value.close()
  managerOpen.value = false
}
function onAttachmentManagerBackdrop(event) {
  if (event.target === attachmentManagerDialog.value) closeAttachmentManager()
}
function removeManagedFile(entry) {
  if (busy.value || props.conversationBusy) return
  const index = activeDraft.value.files.indexOf(entry.file)
  if (index < 0) return
  removeFile(index)
  if (!activeDraft.value.files.length) closeAttachmentManager()
}
function appendFromManager() {
  closeAttachmentManager()
  nextTick(() => {
    if (!busy.value && attachmentsEnabled.value) fileInput.value?.click()
  })
}
function removeFile(index) {
  const [removed] = activeDraft.value.files.splice(index, 1)
  if (previewFile.value && previewFile.value.key === attachmentKey(removed)) closeAttachmentPreview()
  releaseFilePreview(removed)
  error.value = ''
  notice.value = ''
}
function addMessageImage(image) {
  if (busy.value || props.conversationBusy || currentMode.value !== 'agent') return
  const item = assetToCreationAttachment(image)
  const issue = creationAttachmentIssue(item, { mode:'agent', library:true })
  if (issue) { error.value = issue; return }
  const result = appendAttachments([item])
  error.value = result.limitReached ? `一次最多添加 ${attachmentLimit.value} 个附件。` : ''
  notice.value = result.skipped ? '图片已在当前草稿中。' : ''
}
function onMessageImageDrop(event) {
  const request = takeChatImageDrop(event)
  if (request && currentMode.value === 'agent' && !busy.value && !props.conversationBusy) emit('reuse-chat-image', request)
}
function onDragEnter(event) {
  if (hasChatImageDrag(event)) return
  if (attachmentsEnabled.value && !busy.value) dragging.value = true
}
function onDragLeave(event) {
  if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) dragging.value = false
}
function onDrop(event) {
  dragging.value = false
  if (busy.value || !attachmentsEnabled.value) return
  addFiles(event.dataTransfer?.files)
}

function toggleModelMenu() {
  if (busy.value || !currentModels.value.length) return
  if (modelMenuOpen.value) return closeModelMenu()
  modelMenuOpen.value = true
  nextTick(() => {
    if (modelMenuOpen.value) modelList.value?.showPopover({ source: modelTrigger.value })
  })
}
function closeModelMenu(returnFocus = false) {
  if (!modelMenuOpen.value) return
  reasoningModelId.value = null
  modelMenuOpen.value = false
  if (returnFocus) modelTrigger.value?.focus({ preventScroll: true })
}
function onModelMenuEscape(event) {
  if (!modelMenuOpen.value) return
  event.preventDefault()
  event.stopPropagation()
  if(reasoningModelId.value){
    reasoningModelId.value=null
    modelList.value?.querySelector('.ch-model-option[aria-pressed="true"]')?.focus({preventScroll:true})
    return
  }
  closeModelMenu(true)
}
function confirmReasoningLevel(level) {
  setParam('reasoningLevel',level)
  closeModelMenu(true)
}
function chooseModel(id, fromParams = false) {
  notice.value = ''
  const model = currentModels.value.find((item) => item.id === id)
  if (model) {
    normalizeParams(currentMode.value, activeParams.value, model)
    const levels=currentMode.value==='agent'?reasoningLevels(model):[]
    if(!fromParams&&levels.length){
      reasoningModelId.value=reasoningModelId.value===id?null:id
      nextTick(()=>{
        const menu=modelList.value, group=menu?.querySelector('.ch-reasoning-levels')
        if(!group)return
        const row=group.parentElement, viewport=menu.getBoundingClientRect(), rect=row.getBoundingClientRect()
        if(rect.bottom>viewport.bottom-5)menu.scrollTop+=rect.bottom-viewport.bottom+5
        else if(rect.top<viewport.top+5)menu.scrollTop+=rect.top-viewport.top-5
        group.querySelector('button[aria-pressed="true"]')?.focus({preventScroll:true})
      })
      return
    }
  }
  closeModelMenu(true)
}

function requestParams(mode) {
  const params = drafts[mode].params
  if (mode === 'agent') return { reasoningLevel: params.reasoningLevel || 'auto', useHistory: params.useHistory === true, contextWindow: params.contextWindow, autoCompact: params.autoCompact === true, compactThreshold: Number(params.compactThreshold) || COMPACT_THRESHOLD_DEFAULT }
  if (mode === 'image') {
    const model = currentModel.value || {}
    return {
      ratio: params.ratio,
      resolution: params.imageResolutionAuto ? '' : params.resolution,
      cnt: Number(params.cnt),
      imageResolutionAuto: params.imageResolutionAuto === true,
      ...(params.quality ? { quality: params.quality } : {}),
      ...(params.imageBackground ? { imageBackground: params.imageBackground } : {}),
      ...(imageCountChoices(model).length === 1 ? { count: 1 } : {}),
    }
  }
  if (mode === 'video') {
    return {
      ratio: params.ratio,
      duration:normalizeVideoDuration(params.duration,currentModel.value),
      resolution: params.resolution,
      generateAudio: params.generateAudio === true,
    }
  }
  return { voice: String(params.voice || '').trim() }
}

function onPromptEnter(event) {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
  if (promptHistoryVisible.value && promptHistoryActive.value >= 0) {
    const entry = filteredPromptHistory.value[promptHistoryActive.value]
    if (entry) { event.preventDefault(); choosePromptHistory(entry); return }
  }
  event.preventDefault()
  void submit()
}

async function submit() {
  if (busy.value || props.conversationBusy) return
  if (compressingCount.value > 0) { notice.value = '附件仍在自动压缩，请稍候再发送。'; return }
  closePromptHistory()
  const mode = currentMode.value
  const draft = drafts[mode]
  const text = draft.text.trim()
  error.value = ''
  notice.value = ''
  if (!text) {
    error.value = mode === 'audio' ? '先输入要合成语音的文字。' : '先写下你想创作的内容。'
    return
  }
  if (mode === 'audio' && text.length > 4096) {
    error.value = '音频文本最多 4096 字符。'
    return
  }
  if (mode === 'audio' && !String(draft.params.voice || '').trim()) {
    error.value = '请填写音色。'
    return
  }
  const modelId = currentModel.value?.id || ''
  if (!modelId) {
    error.value = '还没有可用模型，请先在桌面设置里配置。'
    return
  }
  if (!currentModelSupported.value) {
    error.value = `当前模型不支持「${featureLabel.value}」，请换一个模型或移除附件。`
    return
  }
  if (localVideoBlocked.value && videoFileCount.value > 0) {
    error.value = '当前模型仅支持文生视频，不接受视频或帧图参考，请移除本机视频或换模型。'
    return
  }
  if (typeof props.create !== 'function') {
    error.value = '当前环境还没有接入生成服务。'
    return
  }
  const submittedText = draft.text
  const submittedFiles = [...draft.files]
  let accepted = false
  let remembered = false
  function rememberSubmittedPrompt() {
    if (remembered) return
    remembered = true
    rememberPromptHistory(text)
  }
  function clearSubmittedDraft() {
    if (draft.text === submittedText) draft.text = ''
    if (draft.files.length === submittedFiles.length && draft.files.every((file, index) => file === submittedFiles[index])) {
      if (previewFile.value && submittedFiles.some((file) => previewFile.value.key === attachmentKey(file))) closeAttachmentPreview()
      for (const file of submittedFiles) releaseFilePreview(file)
      draft.files.splice(0)
    }
    if (!draft.text.trim() && caseFill.value?.mode === mode) caseFill.value = null
  }
  busy.value = true
  try {
    const result = await props.create({
      mode,
      modelId,
      prompt: text,
      files: [...submittedFiles],
      params: requestParams(mode),
      onAccepted: () => { accepted = true; rememberSubmittedPrompt(); clearSubmittedDraft() },
    })
    const blob = mode === 'audio' && result instanceof Blob ? result : null
    if (result === false) {
      notice.value = '这次没有生成结果，草稿已保留。'
      return
    }
    if (blob) setAudioResult(blob)
    if (!accepted) { rememberSubmittedPrompt(); clearSubmittedDraft() }
    if (!blob && !props.conversationTitle) notice.value = '已提交，结果会显示在下方。'
  } catch (reason) {
    error.value = reason?.message || '提交失败，草稿已保留。'
  } finally {
    busy.value = false
  }
}

function setAudioResult(blob) {
  if (audioUrl.value.startsWith('blob:')) URL.revokeObjectURL(audioUrl.value)
  audioUrl.value = URL.createObjectURL(blob)
}

let persistTimer = null
function persistDrafts() {
  if (persistTimer) window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    try {
      const payload = Object.fromEntries(MODE_IDS.map((id) => [id, { text: drafts[id].text, params: { ...drafts[id].params } }]))
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {}
  }, 240)
}
function restoreDrafts() {
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') } catch { saved = null }
  if (!saved || typeof saved !== 'object') return
  for (const id of MODE_IDS) {
    const row = saved[id]
    if (!row || typeof row !== 'object') continue
    if (typeof row.text === 'string') drafts[id].text = row.text.slice(0, MODES.find((mode) => mode.id === id).limit)
    if (row.params && typeof row.params === 'object') {
      Object.assign(drafts[id].params, Object.fromEntries(
        Object.entries(row.params).filter(([key]) => key in drafts[id].params),
      ))
    }
  }
}

let themeObserver = null
let greetingTimer = null
function onDocumentPointerDown(event) {
  if (modelMenuOpen.value && !event.target?.closest?.('.ch-model')) closeModelMenu()
  if (attachMenuOpen.value && !event.target?.closest?.('.ch-attach-wrap, .ch-attach-compact-wrap, .ch-file-add')) attachMenuOpen.value = false
  if ((promptHistoryOpen.value || pendingDeleteEntry.value) && !event.target?.closest?.('.ch-editor')) closePromptHistory()
}
watch(() => props.historyPrompts, () => { if (!promptHistoryInitialized) initializePromptHistory() })
watch(() => props.active, active => { if (!active) closePromptHistory() })
watch(() => [props.conversationBusy, props.conversationExecuting, busy.value], ([responding, executing, submitting]) => {
  if (responding || executing || submitting) closePromptHistory()
})
onMounted(() => {
  restoreDrafts()
  initializePromptHistory()
  greetingHour.value = new Date().getHours()
  greetingTimer = window.setInterval(() => { greetingHour.value = new Date().getHours() }, 60_000)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  if (typeof document !== 'undefined') {
    documentTheme.value = document.documentElement?.dataset?.theme === 'light' ? 'light' : ''
    themeObserver = new MutationObserver(() => {
      documentTheme.value = document.documentElement?.dataset?.theme === 'light' ? 'light' : ''
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  }
})
onBeforeUnmount(() => {
  if (greetingTimer) window.clearInterval(greetingTimer)
  if (persistTimer) window.clearTimeout(persistTimer)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  themeObserver?.disconnect()
  if (audioUrl.value.startsWith('blob:')) URL.revokeObjectURL(audioUrl.value)
  for (const url of localPreviewUrls.values()) {
    try { URL.revokeObjectURL(url) } catch {}
  }
  localPreviewUrls.clear()
  deleteTriggers.clear()
})

defineExpose({ draftModes, busy, addMessageImage, focusPrompt: () => promptEl.value?.focus({ preventScroll: true }) })
</script>

<style scoped>
@property --ch-thumb-flow-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}
.ch-home {
  --ch-dock: 96px;
  --ch-bg: #15171b;
  --ch-dot: rgba(255, 255, 255, .13);
  --ch-text: #f3f5f8;
  --ch-muted: #a4adbb;
  --ch-card: #1d2026;
  --ch-card-border: rgba(255, 255, 255, .1);
  --ch-chip: rgba(255, 255, 255, .055);
  --ch-chip-hover: rgba(255, 255, 255, .12);
  --ch-selected: rgba(94, 143, 255, .18);
  --ch-accent: #6f9dff;
  --ch-edge-a: #8bd8ff;
  --ch-edge-b: #7c9cff;
  --ch-edge-c: #b08aff;
  --ch-edge-d: #f0a3de;
  --ch-edge-e: #82e9de;
  --ch-danger: #ff9a92;
  --ch-shadow: 0 18px 48px rgba(0, 0, 0, .34);
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  /* 创作台不遮住应用背景壁纸，只保留点阵作为承载网格。 */
  background-color: transparent;
  background-image: radial-gradient(var(--ch-dot) 1px, transparent 1px);
  background-size: 22px 22px;
  background-position: -1px -1px;
  color: var(--ch-text);
  font: 400 14px/1.55 "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", system-ui, sans-serif;
  font-synthesis: none;
}
.ch-home,
.ch-home *,
.ch-home *::before,
.ch-home *::after { box-sizing: border-box; }
.ch-home.is-light {
  --ch-bg: #f7f8fa;
  --ch-dot: rgba(15, 23, 42, .13);
  --ch-text: #172033;
  --ch-muted: #5c6875;
  --ch-card: #ffffff;
  --ch-card-border: rgba(15, 23, 42, .11);
  --ch-chip: rgba(15, 23, 42, .05);
  --ch-chip-hover: rgba(15, 23, 42, .1);
  --ch-selected: rgba(29, 78, 216, .12);
  --ch-accent: #1d4ed8;
  --ch-edge-a: #24b4e8;
  --ch-edge-b: #4b7bea;
  --ch-edge-c: #8762e0;
  --ch-edge-d: #d95ab8;
  --ch-edge-e: #1eabb2;
  --ch-danger: #b42318;
  --ch-shadow: 0 16px 40px rgba(15, 23, 42, .1);
}
.ch-home.is-dragging .ch-composer { border-color: var(--ch-accent); }

.ch-scroll {
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  /* 小窗优先保证左侧 Dock 可用；宽屏改为两侧等大安全余量（见下）。 */
  padding-block: clamp(32px, 8vh, 96px) clamp(40px, 8vh, 88px);
  padding-inline: calc(var(--ch-dock) + clamp(10px, 1.8vw, 26px)) clamp(14px, 2.4vw, 32px);
  scrollbar-width: thin;
}
@media (min-width: 1240px) {
  .ch-scroll { padding-inline: calc(var(--ch-dock) + clamp(16px, 3vw, 56px)); }
}
.ch-stage {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: min(1104px, 100%);
  margin-inline: auto;
}
/* Space only top-level results. Applying this to all slot descendants also
   inserts a second 32px gap inside short chat bubbles and plan controls. */
.ch-stage > :slotted(*) { margin-block-start: clamp(20px, 3vh, 32px); }

.ch-brand { display: flex; justify-content: center; }
.ch-mark-slot { flex: none; }
.ch-mark {
  --ch-mark-h: 65px;
  display: block;
  width: calc(var(--ch-mark-h) * 1.93);
  height: var(--ch-mark-h);
  background: url('/lockup.png') left center / auto 100% no-repeat;
  /* Isolate the script mark where the following lettering overhangs it. */
  clip-path: polygon(0 0, 100% 0, 100% 36%, 98% 42%, 98% 78%, 97.5% 86%, 97.5% 100%, 0 100%);
}
.ch-home.is-dark .ch-mark { filter: brightness(0) invert(1); opacity: .94; }
.ch-home:is(.is-vel-intro,.is-vel-wait,.is-vel-exit) {
  --vel-origin: translate3d(var(--vel-boot-x),var(--vel-boot-y),0) scale(var(--vel-boot-scale));
  background-image: none;
  pointer-events: none;
}
.ch-home:is(.is-vel-intro,.is-vel-wait,.is-vel-exit) * { pointer-events: none !important; }
.ch-home:is(.is-vel-intro,.is-vel-wait,.is-vel-exit) .ch-scroll { scrollbar-color: transparent transparent; }
.ch-home:is(.is-vel-intro,.is-vel-wait,.is-vel-exit) .ch-mark {
  position: relative;
  z-index: 2;
  will-change: transform, opacity;
}
.ch-home:is(.is-vel-intro,.is-vel-wait) .ch-mark {
  transform: var(--vel-origin);
  animation: vel-mark-arrive .57s ease-out .55s both;
}
.ch-home.is-vel-exit .ch-mark { animation: vel-mark-return .7s cubic-bezier(.33,.54,.18,1) both; }
.ch-home:is(.is-vel-intro,.is-vel-wait) .ch-stage > :not(.ch-brand) { opacity: 0; }
.ch-home.is-vel-exit .ch-greeting { animation: vel-home-reveal .27s ease-out .36s both; }
.ch-home.is-vel-exit .ch-composer { animation: vel-home-reveal .25s ease-out .42s both; }
.ch-home.is-vel-exit .ch-stage > :not(.ch-brand,.ch-greeting,.ch-composer) { animation: vel-home-reveal .22s ease-out .48s both; }
:global(.desktop-canvas-shell:not(.has-studio-wallpaper) .ch-home.is-vel-exit::before) {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(var(--ch-dot) 1px,transparent 1px) -1px -1px / 22px 22px;
  animation: vel-home-reveal .5s ease-out .2s both;
}
@keyframes vel-mark-arrive {
  from { opacity: 0; filter: brightness(0) invert(1); }
  to { opacity: 1; filter: brightness(0) invert(1); }
}
@keyframes vel-mark-return {
  0% { opacity: 1; filter: brightness(0) invert(1); transform: var(--vel-origin); }
  100% { transform: none; }
}
@keyframes vel-home-reveal { from { opacity:0; } to { opacity:1; } }

.ch-greeting {
  margin: clamp(10px, 1.8vh, 18px) 0 clamp(42px, 5.5vh, 50px);
  text-align: center;
  font-size: clamp(24px, 2.6vw, 34px);
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: .01em;
}

.ch-composer {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(1000px, 100%);
  margin-inline: auto;
  padding: 14px 16px 12px;
  border: 1px solid var(--ch-card-border);
  border-radius: 22px;
  background: var(--ch-card);
  box-shadow: var(--ch-shadow);
  transition: border-color .16s ease;
}
.ch-composer-head { display: flex; align-items: flex-start; gap: 12px; min-height: 54px; }
.ch-composer-head.is-attached { align-items: center; }
.ch-composer-head.is-attached .ch-attach-menu { top: calc(100% + 22px); }
.ch-home.is-conversation .ch-composer-head.is-quiet { display: none; }
.ch-attach-wrap { position: relative; flex: none; }
.ch-attach {
  display: grid;
  place-items: center;
  width: 44px;
  height: 54px;
  flex: none;
  padding: 0;
  border: 1px solid var(--ch-card-border);
  border-radius: 9px;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
}
.ch-attach svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.ch-attach:not(.is-disabled):hover { background: var(--ch-chip-hover); color: var(--ch-text); }
.ch-attach.is-disabled { opacity: .38; cursor: default; }
.ch-attach-menu {
  position: absolute;
  z-index: 12;
  top: calc(100% + 6px);
  left: 0;
  width: min(248px, calc(100vw - 36px));
  display: grid;
  gap: 4px;
  padding: 5px;
  border: 1px solid var(--ch-card-border);
  border-radius: 12px;
  background: var(--ch-card);
  box-shadow: var(--ch-shadow);
  color: var(--ch-text);
}
.ch-attach-menu > button {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ch-attach-menu > button:hover { background: var(--ch-chip-hover); }
.ch-attach-menu > button:focus-visible { outline: 2px solid var(--ch-accent); outline-offset: -2px; }
.ch-attach-menu svg {
  width: 18px;
  height: 18px;
  flex: none;
  fill: none;
  stroke: var(--ch-muted);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ch-attach-menu > button > span { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ch-attach-menu strong { font-size: 12.5px; font-weight: 600; }
.ch-attach-menu small { font-size: 11px; color: var(--ch-muted); }
/* Home keeps the large tilted "+" card; chat tucks the same entry into the toolbar. */
.ch-attach-compact-wrap { position: relative; flex: none; }
.ch-attach-compact { color: var(--ch-text); }
.ch-attach-compact[aria-expanded='true'] { background: var(--ch-selected); color: var(--ch-text); }
.ch-attach-compact-wrap .ch-attach-menu {
  left: auto;
  right: 0;
  top: auto;
  bottom: calc(100% + 8px);
  width: min(248px, calc(100vw - var(--ch-dock) - 36px));
}

.ch-home:not(.is-conversation) .ch-composer-head { min-height: 0; }
/* Keep the menu outside the button's clipping boundary and in the foreground. */
.ch-home:not(.is-conversation) .ch-attach-wrap {
  position: absolute;
  inset-block-start: -37px;
  inset-inline-start: max(24px, calc(10% - 27px));
  inset-inline-end: 12px;
  height: 36px;
  pointer-events: none;
}
.ch-home:not(.is-conversation) .ch-attach {
  --ch-attach-tint: color-mix(in srgb, var(--ch-card) 86%, var(--ch-text));
  --ch-attach-mask: 100%;
  --ch-attach-tilt: -9deg;
  position: relative;
  place-items: start center;
  width: 54px;
  height: 36px;
  padding-block-start: 8px;
  border: 0;
  border-radius: 0;
  background: none;
  color: var(--ch-text);
  pointer-events: auto;
  isolation: isolate;
  /* Leave room for the wider card; paint and pointer hits still stop at the composer rim. */
  clip-path: inset(-10px -16px 0);
}
.ch-home:not(.is-conversation) .ch-attach::before {
  content: '';
  position: absolute;
  z-index: -1;
  /* 52px × 1.25 = 65px, centered on the unchanged 54px button. */
  inset: 1px -5.5px auto;
  height: 65px;
  border: 1px solid color-mix(in srgb, var(--ch-text) 28%, transparent);
  border-radius: 13px;
  background-color: color-mix(in srgb, var(--ch-attach-tint) var(--ch-attach-mask), transparent);
  background-image: linear-gradient(150deg, var(--ch-chip-hover), transparent 60%);
  box-shadow: inset 0 1px 0 var(--ch-chip-hover), 0 4px 12px rgb(0 0 0 / .16);
  transform: rotate(var(--ch-attach-tilt));
  pointer-events: none;
}
.ch-home:not(.is-conversation) .ch-attach:hover:not(.is-disabled),
.ch-home:not(.is-conversation) .ch-attach[aria-expanded='true'] {
  --ch-attach-tint: color-mix(in srgb, var(--ch-card) 77%, var(--ch-text));
  background: none;
}
.ch-home:not(.is-conversation) .ch-attach svg {
  width: 20px;
  height: 20px;
  stroke-width: 2;
  transform: rotate(var(--ch-attach-tilt));
}
.ch-home:not(.is-conversation) .ch-attach:focus-visible { outline-offset: -4px; border-radius: 12px; }
.ch-home:not(.is-conversation) .ch-attach.is-disabled { pointer-events: none; }
.ch-home:not(.is-conversation) .ch-attach-menu {
  left: auto;
  inset-inline-start: 0;
  width: min(248px, 100%);
  pointer-events: auto;
}
.ch-files { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; max-height: 66px; overflow: auto; }
.ch-file-overflow { display: inline-flex; align-items: center; justify-content: center; min-width: 46px; height: 42px; padding: 0 9px; border: 1px solid var(--ch-card-border); border-radius: 10px; color: var(--ch-text); font-size: 12px; font-weight: 650; }
.ch-attachment-summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; color: var(--ch-muted); font-size: 12px; }
.ch-attachment-summary span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ch-attachment-summary button { flex: none; padding: 2px 5px; border: 0; border-radius: 6px; background: transparent; color: var(--ch-text); font: inherit; font-weight: 600; cursor: pointer; }
.ch-attachment-summary button:hover { background: var(--ch-chip-hover); }
.ch-file {
  display: inline-flex;
  align-items: center;
  align-self: center;
  gap: 4px;
  max-width: 190px;
  padding: 2px 4px 2px 3px;
  border-radius: 999px;
  background: var(--ch-chip);
  font-size: 12px;
}
.ch-file-open {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 1px 2px 1px 1px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.ch-file-open:hover .ch-file-name { text-decoration: underline; }
.ch-file-open:focus-visible { outline: 2px solid var(--ch-accent); outline-offset: 1px; }
.ch-file-thumb {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  overflow: hidden;
  border-radius: 5px;
  background: var(--ch-chip-hover);
  color: var(--ch-muted);
}
.ch-file-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.ch-file-thumb svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.ch-file-thumb.is-video svg { fill: currentColor; stroke: none; }
.ch-file-tag {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--ch-selected);
  color: var(--ch-text);
  font-size: 11px;
  line-height: 16px;
}
.ch-file-number {
  flex: none;
  color: var(--ch-text);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  letter-spacing: .01em;
}
.ch-file-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ch-file-remove { display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ch-muted); cursor: pointer; }
.ch-file-remove svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.ch-file-remove:hover { background: var(--ch-chip-hover); color: var(--ch-text); }
/* 图片附件直接展示画面：细流光勾出矩形卡，名称和编号仅留在预览/移除的无障碍标签与悬停标题中。 */
.ch-file:is(.is-image,.is-video) {
  position: relative;
  display: block;
  isolation: isolate;
  width: 72px;
  height: 54px;
  max-width: none;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 10px;
  background: color-mix(in srgb, var(--ch-edge-b) 10%, var(--ch-bg));
  box-shadow: 0 0 7px color-mix(in srgb, var(--ch-edge-b) 24%, transparent);
}
.ch-file:is(.is-image,.is-video)::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 2;
  padding: 1.25px;
  border-radius: inherit;
  pointer-events: none;
  --ch-thumb-flow-angle: 0deg;
  background: conic-gradient(from var(--ch-thumb-flow-angle), var(--ch-edge-a) 0deg, var(--ch-edge-b) 60deg, var(--ch-edge-c) 120deg, var(--ch-edge-d) 180deg, var(--ch-edge-e) 240deg, var(--ch-edge-b) 300deg, var(--ch-edge-a) 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  animation: ch-thumb-edge-flow 4.8s linear infinite;
}
.ch-file:is(.is-image,.is-video):hover { box-shadow: 0 0 11px color-mix(in srgb, var(--ch-edge-b) 36%, transparent); }
.ch-file:is(.is-image,.is-video) .ch-file-open {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
}
.ch-file:is(.is-image,.is-video) .ch-file-open:focus-visible { outline: none; }
.ch-file:is(.is-image,.is-video):has(:focus-visible) { outline: 2px solid var(--ch-text); outline-offset: 2px; }
.ch-file:is(.is-image,.is-video) .ch-file-thumb {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 0;
  background: transparent;
}
.ch-file:is(.is-image,.is-video) .ch-file-thumb img { object-fit: cover; }
.ch-file:is(.is-image,.is-video) .ch-file-thumb video { display:block; width:100%; height:100%; object-fit:cover; pointer-events:none; background:#172034; }
.ch-file:is(.is-image,.is-video) .ch-file-thumb > svg { width:25px; height:25px; color:#edf4ff; }
.ch-file-video-play { position:absolute; z-index:2; left:50%; top:50%; width:25px; height:25px; display:grid; place-items:center; transform:translate(-50%,-50%); border:1px solid rgba(255,255,255,.52); border-radius:50%; background:rgba(12,18,30,.66); color:#fff; box-shadow:0 2px 9px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.16); backdrop-filter:blur(4px); pointer-events:none; }
.ch-file-video-play svg { width:12px; height:12px; margin-left:1px; fill:currentColor; filter:drop-shadow(0 1px 1px rgba(0,0,0,.3)); }
.ch-file:is(.is-image,.is-video) .ch-file-remove {
  position: absolute;
  z-index: 3;
  top: 3px;
  right: 3px;
  width: 22px;
  height: 22px;
  border: 1px solid rgb(255 255 255 / .58);
  background: rgb(15 20 30 / .72);
  color: #fff;
  opacity: 0;
  pointer-events: none;
  transition: opacity .14s ease, background-color .14s ease;
}
.ch-file:is(.is-image,.is-video):hover .ch-file-remove,
.ch-file:is(.is-image,.is-video):focus-within .ch-file-remove { opacity: 1; pointer-events: auto; }
.ch-file:is(.is-image,.is-video) .ch-file-remove:hover,
.ch-file:is(.is-image,.is-video) .ch-file-remove:focus-visible { background: #172c50; }
.ch-file:is(.is-image,.is-video) .ch-file-remove:focus-visible { outline: 2px solid var(--ch-accent); outline-offset: 1px; }
.ch-file-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  flex: none;
  width: 26px;
  min-height: 26px;
  padding: 0;
  border: 1px dashed color-mix(in srgb, var(--ch-text) 30%, transparent);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-muted);
  font: inherit;
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color .14s ease, color .14s ease, border-color .14s ease;
}
.ch-file-add svg { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.ch-file-add:hover { background: var(--ch-chip-hover); color: var(--ch-text); border-color: color-mix(in srgb, var(--ch-text) 45%, transparent); }
.ch-file-add[aria-expanded="true"] { background: var(--ch-selected); color: var(--ch-text); border-color: var(--ch-accent); }
@media (hover: none) {
  .ch-file:is(.is-image,.is-video) .ch-file-remove { opacity: 1; pointer-events: auto; }
}
@keyframes ch-thumb-edge-flow {
  to { --ch-thumb-flow-angle: 360deg; }
}
.ch-head-actions { display:flex; align-items:center; gap:8px; margin-inline-start:auto; flex:none; white-space:nowrap }
.ch-library {
  margin-inline-start: auto;
  padding: 4px 10px;
  border: 1px solid var(--ch-card-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ch-library:hover { color: var(--ch-text); background: var(--ch-chip-hover); }
.ch-usage { position: relative; flex: none; display: inline-flex; align-items: center; }
.ch-usage-ring { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; color: var(--ch-muted); background: transparent; cursor: pointer; }
.ch-usage-ring:hover, .ch-usage-ring[aria-expanded=true] { color: var(--ch-text); background: var(--ch-chip-hover); }
.ch-usage-ring svg { width: 20px; height: 20px; transform: rotate(-90deg); }
.ch-usage-ring circle { fill: none; stroke-width: 2.4; }
.ch-usage-track { stroke: var(--ch-card-border); }
.ch-usage-fill { stroke: var(--ch-accent); stroke-linecap: round; }
.ch-usage-panel { position: fixed; z-index: 10000; box-sizing:border-box; max-width:calc(100vw - 24px); overflow:auto; overscroll-behavior:contain; overflow-wrap:anywhere; padding:0 14px 14px; border: 1px solid rgba(128,138,155,.36); border-radius: 14px; color: #e8ecf5; background: #181d27; box-shadow: 0 16px 42px rgba(0,0,0,.48); font-size: 12px; isolation: isolate; scrollbar-gutter: stable; }
.ch-usage-panel header { display: flex; position:sticky; top:0; z-index:1; background:inherit; align-items: center; justify-content: space-between; padding:8px 0; }
.ch-usage-panel header button { width:30px; height:30px; border: 0; color: inherit; background: transparent; cursor: pointer; }
.ch-usage-panel h4 { margin: 12px 0 4px; font-size: 12px; }
.ch-usage-panel h4 small { color: var(--ch-muted); font-weight: 400; }
.ch-usage-panel dl { display: grid; grid-template-columns: minmax(96px, auto) minmax(0, 1fr); gap: 5px 12px; margin: 0; }
.ch-usage-panel dt { color: var(--ch-muted); }
.ch-usage-panel dd { margin: 0; overflow-wrap: anywhere; text-align: right; font-variant-numeric: tabular-nums; }
.ch-usage-panel p { margin: 10px 0 0; color: var(--ch-muted); font-size: 11px; }
.ch-usage-tabs { display: flex; gap: 5px; margin-bottom: 8px; }
.ch-usage-tabs button { padding: 4px 10px; border: 1px solid var(--ch-card-border); border-radius: 999px; color: inherit; background: transparent; cursor: pointer; }
.ch-usage-tabs button[aria-pressed=true] { border-color: var(--ch-accent); background: var(--ch-chip-hover); font-weight: 650; }
.ch-usage-tools { margin-top: 7px; }
.ch-usage-tools summary { cursor: pointer; color: var(--ch-muted); }
.ch-usage-tools ul { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 5px; }
.ch-usage-tools li { display: grid; grid-template-columns: minmax(90px, auto) 1fr; gap: 8px; align-items: baseline; }
.ch-usage-tools small { color: var(--ch-muted); text-align: right; }

.ch-input {
  width: 100%;
  min-height: 86px;
  max-height: 260px;
  padding: 2px 2px 6px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 15px;
  line-height: 1.6;
  resize: none;
  outline: none;
}
.ch-input::placeholder { color: var(--ch-muted); }
.ch-icon[aria-expanded="true"] { background: var(--ch-selected); color: var(--ch-text); }
.ch-configure { margin-inline-start: 0; }

.ch-composer-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ch-modes {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: var(--ch-chip);
}
.ch-mode {
  min-height: 28px;
  padding: 3px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ch-muted);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color .14s ease, color .14s ease;
}
.ch-mode:hover { color: var(--ch-text); }
.ch-mode[aria-pressed="true"] { background: var(--ch-card); color: var(--ch-text); box-shadow: 0 1px 3px rgba(0, 0, 0, .18); }
.ch-home.is-light .ch-mode[aria-pressed="true"] { box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }

.ch-model { position: relative; margin-inline-start: auto; max-width: 220px; }
.ch-model-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  min-height: 30px;
  padding: 3px 9px 3px 7px;
  border: 1px solid var(--ch-card-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ch-model-toggle:hover:not(:disabled) { background: var(--ch-chip-hover); }
.ch-model-toggle:disabled { opacity: .55; cursor: default; }
.ch-model-icon { width: 16px; height: 16px; flex: none; border-radius: 4px; object-fit: contain; }
.ch-model-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ch-chevron { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.ch-model-list {
  position: absolute;
  z-index: 6;
  inset-inline-end: 0;
  top: calc(100% + 6px);
  width: min(280px, 76vw);
  max-height: 268px;
  margin: 0;
  padding: 5px;
  overflow: auto;
  list-style: none;
  border: 1px solid var(--ch-card-border);
  border-radius: 12px;
  background: var(--ch-card);
  box-shadow: var(--ch-shadow);
}
/* Keep the home list out of the glass composer's stacking context and the page scrollport's clip. */
.ch-model-list:popover-open {
  --ch-model-menu-width: min(280px, 76vw, calc(100dvw - 16px));
  position: fixed;
  inset: auto;
  top: calc(anchor(bottom) + 6px);
  right: clamp(8px, anchor(right), calc(100dvw - var(--ch-model-menu-width) - 8px));
  width: var(--ch-model-menu-width);
  max-height: min(268px, max(calc(100dvh - anchor(bottom) - 14px), calc(anchor(top) - 14px)));
  position-try-fallbacks: flip-block;
  overscroll-behavior: contain;
  color: var(--ch-text);
}
.ch-model-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 12.5px;
  text-align: start;
  cursor: pointer;
}
.ch-model-option img { width: 16px; height: 16px; flex: none; border-radius: 4px; object-fit: contain; }
.ch-model-option span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ch-model-option:hover { background: var(--ch-chip-hover); }
.ch-model-option[aria-pressed="true"] { background: var(--ch-selected); }
.ch-model-list li:has(.ch-reasoning-levels) { background:var(--ch-selected); border-radius:8px; }
.ch-model-option[aria-expanded="true"] { background:transparent; }
.ch-reasoning-levels { display:flex; gap:4px; padding:0 7px 7px; flex-wrap:wrap; }
.ch-reasoning-levels button { min-width:29px; min-height:28px; flex:1 0 auto; padding:3px 6px; font:inherit; font-size:12px; cursor:pointer; border-radius:6px; border:1px solid transparent; background:var(--ch-chip); color:var(--ch-text); }
.ch-reasoning-levels button:hover { background:var(--ch-chip-hover); }
.ch-reasoning-levels button[aria-pressed="true"] { background:var(--ch-card); border-color:var(--ch-accent); font-weight:650; }
.ch-reasoning-levels button:focus-visible { outline:2px solid var(--ch-accent); outline-offset:1px; }
.ch-check { width: 15px; height: 15px; margin-inline-start: auto; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.ch-model-empty { padding: 8px; color: var(--ch-muted); font-size: 12px; }

.ch-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
}
.ch-icon svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
.ch-icon:hover { background: var(--ch-chip-hover); color: var(--ch-text); }
.ch-material-entry { position: relative; }
.ch-material-entry[aria-expanded='true'] { background: var(--ch-selected); color: var(--ch-text); }
.ch-material-entry.is-warning { color: var(--danger, #e87878); }
.ch-material-count {
  position: absolute;
  top: 0;
  right: -1px;
  display: grid;
  place-items: center;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--ch-card);
  color: var(--ch-text);
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.ch-material-entry.is-warning .ch-material-count { background: var(--danger, #b94141); color: #fff; }
.ch-material-issue {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--danger, #c24446) 45%, transparent);
  border-radius: 8px;
  color: var(--danger, #e87878);
  font-size: 11.5px;
  line-height: 1.4;
}
.ch-material-issue button {
  flex: none;
  padding: 3px 8px;
  border: 1px solid currentColor;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.ch-send {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  margin-inline-start: 2px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--ch-accent);
  color: #fff;
  cursor: pointer;
}
.ch-send svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ch-send:disabled { opacity: .45; cursor: default; }
.ch-spinner { width: 14px; height: 14px; border: 2px solid rgba(255, 255, 255, .45); border-top-color: #fff; border-radius: 50%; animation: ch-spin .8s linear infinite; }
@keyframes ch-spin { to { transform: rotate(360deg); } }

.ch-params { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 8px 22px; padding-top: 9px; border-top: 1px solid var(--ch-card-border); }
@media (max-width: 900px) { .ch-params { grid-template-columns: minmax(0, 1fr); } }
.ch-param { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; }
.ch-param.is-wide { grid-column: 1 / -1; }
.ch-param-label { max-width: 84px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ch-muted); font-size: 12px; }
.ch-param-body { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.ch-param-body .ch-chip { flex: 0 0 auto; }
.ch-chip-grid { display: grid; grid-template-columns: repeat(var(--ch-grid-cols, 7), minmax(0, 1fr)); gap: 6px; flex: 1 1 auto; min-width: 0; }
.ch-chip-grid .ch-chip { min-width: 0; overflow: hidden; text-overflow: ellipsis; justify-content: center; }
@media (max-width: 1180px) { .ch-chip-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 760px) { .ch-chip-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.ch-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 2px 10px;
  border: 1px solid var(--ch-card-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ch-chip:hover:not(:disabled) { background: var(--ch-chip-hover); }
.ch-chip[aria-pressed="true"] { border-color: var(--ch-accent); background: var(--ch-selected); color: var(--ch-text); }
.ch-chip-ratio svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.5; }
.ch-range-wrap { position: relative; flex: 1 1 180px; min-width: 140px; padding-bottom: 16px; }
.ch-range { width: 100%; min-width: 0; accent-color: var(--ch-accent); }
.ch-range-marks { position: absolute; left: 0; right: 0; bottom: 0; height: 14px; }
.ch-range-mark { position: absolute; top: 0; transform: translateX(-50%); padding: 0 2px; border: 0; background: transparent; color: var(--ch-muted); font: inherit; font-size: 10.5px; line-height: 1; cursor: pointer; }
.ch-range-mark::before { content: ''; position: absolute; left: 50%; top: -5px; width: 1px; height: 4px; background: currentColor; opacity: .5; transform: translateX(-50%); }
.ch-range-mark:hover, .ch-range-mark.on { color: var(--ch-text); }
.ch-range-value { display: inline-flex; align-items: baseline; gap: 6px; color: var(--ch-text); font-size: 12px; font-variant-numeric: tabular-nums; }
.ch-param.is-threshold { grid-template-columns: 72px minmax(0, 1fr); }
.ch-param.is-threshold .ch-param-label { width: 72px; max-width: none; }
.ch-param.is-threshold .ch-param-body { display: grid; grid-template-columns: minmax(60px, 1fr) 4ch; align-items: center; column-gap: 10px; width: 100%; }
.ch-param.is-threshold .ch-range-wrap { width: 100%; min-width: 0; padding-bottom: 0; display: flex; align-items: center; }
.ch-param.is-threshold .ch-range { display: block; height: 20px; margin: 0; }
.ch-param.is-threshold .ch-range-value { width: 4ch; justify-content: flex-end; align-items: center; line-height: 20px; white-space: nowrap; }
.ch-range-cap { color: var(--ch-muted); font-size: 10.5px; }
.ch-switch {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ch-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ch-switch i { position: relative; width: 28px; height: 16px; border-radius: 99px; background: var(--ch-chip); box-shadow: inset 0 0 0 1px var(--ch-card-border); }
.ch-switch i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--ch-muted); transition: left .14s ease, background-color .14s ease; }
.ch-switch[aria-checked="true"] i { background: var(--ch-accent); }
.ch-switch[aria-checked="true"] i::after { left: 14px; background: #fff; }
.ch-param-model-select { appearance:auto; width:min(260px,100%); cursor:pointer; text-overflow:ellipsis; }
.ch-param-model-select option { color:#f4f6fa; background:#242a36; }
.ch-text {
  width: min(220px, 100%);
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--ch-card-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 12px;
}

.ch-composer-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.ch-undo {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border: 1px solid var(--ch-card-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ch-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ch-undo svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
.ch-undo:hover { color: var(--ch-text); background: var(--ch-chip-hover); }
.ch-error { margin: 0; color: var(--ch-danger); font-size: 12px; }
.ch-notice { margin: 0; color: var(--ch-muted); font-size: 12px; }
.ch-hint { margin: 0; color: var(--ch-muted); font-size: 12px; }
.ch-model-note { padding: 5px 8px 2px; color: var(--ch-muted); font-size: 11px; }
.ch-audio { width: min(360px, 100%); height: 34px; }
.ch-count { margin: 0; color: var(--ch-muted); font-size: 11.5px; text-align: end; font-variant-numeric: tabular-nums; }
.ch-count.is-limit { color: var(--ch-danger); }

.ch-cases { width: 100%; margin-block-start: clamp(30px, 5.5vh, 60px); }
.ch-cases :deep(.ch-cases-missing) { margin: 0; color: var(--ch-muted); font-size: 12px; }

.ch-file-input { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); border: 0; }
.ch-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

.ch-home :is(button, input, audio):focus-visible { outline: 2px solid var(--ch-accent); outline-offset: 2px; }
/* 文本输入靠光标指示焦点，不再画蓝色高亮边框。 */
.ch-input:focus,
.ch-input:focus-visible { outline: none; border: 0; box-shadow: none; }
.ch-model-option:focus-visible { outline-offset: -2px; }

@media (max-width: 760px) {
  .ch-home { --ch-dock: 76px; }
  .ch-mark { --ch-mark-h: 52px; }
  .ch-param { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .ch-param-label { padding-inline-start: 2px; }
  .ch-model { margin-inline-start: 0; max-width: 100%; }
  .ch-library { display: none; }
}
/* The conversation owns its scroll area; the composer stays in its own bottom row. */
.ch-editor { display: flex; min-width: 0; position: relative; }
/* The native browser suggestion history is disabled; this list is local and
   removable. Deletion never touches persisted conversations. */
.ch-prompt-history {
  position: absolute;
  z-index: 70;
  top: auto;
  bottom: calc(100% + 7px);
  left: 0;
  width: min(380px, max(240px, calc(100vw - 48px)));
  max-width: 100%;
  max-height: min(352px, 42vh);
  padding: 6px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid color-mix(in srgb, var(--ch-text) 16%, transparent);
  border-radius: 16px;
  background: var(--ch-card);
  color: var(--ch-text);
  box-shadow: 0 18px 46px rgba(0, 0, 0, .4), inset 0 1px 0 color-mix(in srgb, var(--ch-text) 8%, transparent);
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--ch-text) 24%, transparent) transparent;
}
.ch-home.is-light .ch-prompt-history { box-shadow: 0 14px 36px rgba(15, 23, 42, .16); }
.ch-prompt-history-row { position: relative; display: flex; align-items: center; min-width: 0; border-radius: 10px; }
.ch-prompt-history-row:hover,
.ch-prompt-history-row.is-active,
.ch-prompt-history-row.is-confirming { background: var(--ch-chip-hover); }
.ch-prompt-history-pick {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 38px;
  padding: 8px 4px 8px 12px;
  overflow: hidden;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 14px;
  line-height: 1.45;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.ch-prompt-history-delete {
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: 0 5px 0 2px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
  opacity: .72;
}
.ch-prompt-history-delete svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.ch-prompt-history-row:hover .ch-prompt-history-delete,
.ch-prompt-history-delete:focus-visible,
.ch-prompt-history-delete[aria-expanded="true"] { opacity: 1; color: var(--ch-text); background: var(--ch-chip); }
.ch-prompt-history-delete:hover { color: var(--ch-danger); background: color-mix(in srgb, var(--ch-danger) 14%, transparent); }
.ch-prompt-delete-confirm {
  position: absolute;
  z-index: 2;
  top: 50%;
  right: 38px;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 6px 5px 11px;
  border: 1px solid color-mix(in srgb, var(--ch-text) 20%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--ch-card) 84%, var(--ch-text) 16%);
  color: var(--ch-text);
  box-shadow: 0 7px 20px rgba(0, 0, 0, .32);
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
  transform: translateY(-50%);
  cursor: default;
}
.ch-prompt-delete-confirm::after {
  content: '';
  position: absolute;
  top: 50%;
  right: -5px;
  width: 9px;
  height: 9px;
  background: inherit;
  border-top: 1px solid color-mix(in srgb, var(--ch-text) 20%, transparent);
  border-right: 1px solid color-mix(in srgb, var(--ch-text) 20%, transparent);
  transform: translateY(-50%) rotate(45deg);
}
.ch-prompt-delete-confirm > span { margin-right: 3px; }
.ch-prompt-delete-confirm button {
  position: relative;
  z-index: 1;
  min-height: 25px;
  padding: 3px 8px;
  border: 0;
  border-radius: 6px;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.ch-prompt-delete-confirm .ch-prompt-confirm-cancel { background: transparent; }
.ch-prompt-delete-confirm .ch-prompt-confirm-cancel:hover { background: var(--ch-chip-hover); }
.ch-prompt-delete-confirm .ch-prompt-confirm-delete { background: #b64250; color: #fff; }
.ch-prompt-delete-confirm .ch-prompt-confirm-delete:hover { background: #99313e; }
.ch-home.is-conversation {
  --ch-accent: var(--ui-action, #3765c8);
  --ch-thread-width: 1000px;
  --ch-bg: #17181a;
  --ch-dot: rgb(255 255 255 / .10);
  --ch-card: #242527;
  --ch-chip: rgb(255 255 255 / .075);
  --ch-user-tint: color-mix(in srgb, var(--ch-text) 54%, var(--ch-bg));
  --ch-user-mask: 15%;
  --ch-user-solid: color-mix(in srgb, var(--ch-user-tint) 24%, var(--ch-bg));
  --ch-user-rim: rgb(255 255 255 / .17);
  --ch-selected: var(--ch-chip-hover);
  background-size: 16px 16px;
}
.ch-home.is-conversation.is-light {
  --ch-bg: #fcfcfc;
  --ch-dot: rgb(21 22 24 / .12);
  --ch-card: #fff;
  --ch-chip: rgb(21 22 24 / .055);
  --ch-shadow: 0 12px 36px rgb(21 22 24 / .09);
}
.is-conversation .ch-scroll {
  flex: 1 1 auto;
  min-height: 0;
  padding-block: clamp(16px, 4vh, 44px) 20px;
  overflow: auto;
  scrollbar-width: none;
}
.is-conversation .ch-stage {
  width: min(var(--ch-thread-width), 100%);
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(84px, 1fr) auto;
  gap: 20px;
}
.ch-thread-header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ch-thread-header h1 {
  margin: 0 auto 0 0;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 24px;
  line-height: 1.3;
  font-weight: 700;
  letter-spacing: 0;
}
.ch-thread-actions {
  --thread-action-tint:100%;
  --thread-action-blur:none;
  display:inline-flex;
  flex:none;
  align-items:center;
  gap:2px;
  padding:3px;
  border:1px solid var(--ch-card-border);
  border-radius:999px;
  background:color-mix(in srgb,var(--ch-card) var(--thread-action-tint),transparent);
  box-shadow:inset 0 1px var(--ch-user-rim);
  backdrop-filter:var(--thread-action-blur);
}
.ch-thread-action {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  flex: none;
  gap: 6px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}
.ch-thread-action svg, .ch-history svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ch-thread-action:hover:not(:disabled), .ch-thread-action[aria-expanded="true"] { background: var(--ch-chip-hover); }
.ch-thread-action:focus-visible { outline:2px solid var(--ch-accent); outline-offset:1px; }
.ch-thread-action:disabled, .ch-history button:disabled { opacity: .5; cursor: default; }
.ch-thread-frame { position:relative; min-width:0; min-height:0; }
.ch-thread-scroll { height:100%; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:none; }
.ch-thread-scroll.fade-top { --fade-start:transparent; }
.ch-thread-scroll.fade-bottom { --fade-end:transparent; }
.ch-thread-scroll:is(.fade-top,.fade-bottom) {
  --fade-span:min(36px,15%);
  mask-image:linear-gradient(to bottom,var(--fade-start,#000),#000 var(--fade-span),#000 calc(100% - var(--fade-span)),var(--fade-end,#000));
}
.ch-thread-frame .ch-latest {
  position:absolute; z-index:3; right:clamp(8px,5.6%,56px); bottom:0; width:44px; height:44px; padding:0; display:grid; place-items:center;
  border-radius:50%; border:1px solid #85dcff80; color:#c1f6ff; background:radial-gradient(ellipse at 50% 105%,#2264b8a8,transparent 70%),#101a32ec;
  box-shadow:0 3px 14px #03091d55,inset 0 0 12px #4b83ff36; cursor:pointer;transition:transform .18s ease,box-shadow .18s ease;
}
.ch-latest svg { width:23px;height:23px; filter:drop-shadow(0 0 4px #36dfff); }
.ch-latest path { animation:ch-waterfall 1.45s ease-in-out infinite; }
.ch-latest path:nth-child(2){animation-delay:.17s}
.ch-latest path:nth-child(3){animation-delay:.34s}
@keyframes ch-waterfall{0%,65%,100%{opacity:.36;transform:translateY(-1px)}32%{opacity:1;transform:translateY(1px)}}
.ch-thread-frame .ch-latest:hover { transform:translateY(-2px);box-shadow:0 0 18px #45bdff77,inset 0 0 12px #468fff66; }
.ch-thread-frame .ch-latest:focus-visible{outline:2px solid #73deff;outline-offset:3px}
@media(prefers-reduced-motion:reduce){.ch-latest path{animation:none}.ch-thread-frame .ch-latest{transition:none}}
.is-conversation .ch-scroll::-webkit-scrollbar,
.ch-thread-scroll::-webkit-scrollbar { display: none; }
.ch-thread-scroll:focus-visible { outline: 2px solid var(--ch-accent); outline-offset: -2px; border-radius: 8px; }
.ch-thread-content { display: flex; flex-direction: column; align-items: stretch; gap: 24px; padding: 24px 0 20px; min-width: 0; }
/* 悬浮澄清面板不占输入框排版；按面板实测高度给对话末尾留出可视余量，最新一轮澄清消息不被面板盖住。 */
.ch-home.is-conversation.has-agent-context .ch-thread-content { padding-bottom: calc(var(--agent-ctx-clearance, 200px) + 24px); }
.is-conversation .ch-composer { width: 100%; align-self: end; padding: 16px; gap: 8px; border-radius: 24px; }
.is-conversation .ch-composer-head { min-height: 72px; }
.ch-home.is-conversation .ch-composer-head.is-attached { min-height: 32px; }
.ch-home.is-conversation .ch-composer-head.is-attached .ch-files { max-height: none; flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }
.ch-home.is-conversation .ch-composer-head.is-attached .ch-file { flex: none; }
.is-conversation .ch-attach { width: 56px; height: 72px; background: var(--ch-chip); border-style: dashed; }
.is-conversation .ch-attach:hover:not(.is-disabled) { background: var(--ch-chip-hover); }
.is-conversation .ch-editor { align-items: flex-start; }
.is-conversation .ch-editor .ch-input { flex: 1 1 auto; min-width: 0; height: 108px; min-height: 72px; padding-inline: 0; }
.is-conversation .ch-editor.is-expanded .ch-input { height: min(240px, 32vh); }
.is-conversation .ch-editor-expand { flex: 0 0 30px; }
.is-conversation .ch-composer-bar { position: relative; flex-wrap: wrap; }
.is-conversation .ch-model { margin-inline-start: 0; min-width: 0; }
.is-conversation .ch-model-toggle { max-width: min(220px, 100%); border-radius: 8px; }
.is-conversation .ch-model-list:popover-open { right:auto;left:clamp(8px,anchor(left),calc(100dvw - var(--ch-model-menu-width) - 8px)); top:auto;bottom:calc(anchor(top) + 8px); }
.is-conversation .ch-configure { display: inline-flex; }
.is-conversation .ch-send { margin-inline-start: auto; width: 36px; height: 36px; }
.is-conversation .ch-send:disabled { opacity: 1; background: var(--ch-muted); }
.is-conversation .ch-params { max-height: min(240px, 27vh); overflow-y: auto; overscroll-behavior: contain; }
.ch-history:popover-open {
  position: fixed;
  inset: auto;
  position-area: block-end span-inline-start;
  position-try-fallbacks: flip-block, flip-inline;
  justify-self: end;
  width: min(278px, calc(100vw - 24px));
  max-height: min(360px, 65vh);
  overflow: auto;
  margin: 8px 0;
  padding: 8px;
  border: 1px solid var(--ch-card-border);
  border-radius: 16px;
  background: var(--ch-card);
  color: var(--ch-text);
  box-shadow: var(--ch-shadow);
}
.ch-history h2 { margin: 4px 8px 8px; font-size: 13px; }
.ch-history button {
  display: flex; align-items: center; gap: 8px;
  width: 100%; min-height: 36px; padding: 6px 8px;
  color: inherit; background: transparent; border: 0; border-radius: 8px;
  font: inherit; font-size: 13px; text-align: start; cursor: pointer;
}
.ch-history button:hover:not(:disabled) { background: var(--ch-chip-hover); }
.ch-history button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ch-history-row { position: relative; display: flex; align-items: center; min-width: 0; border-radius: 8px; }
.ch-history-row.is-confirming { background: var(--ch-chip-hover); }
.ch-history-row.is-confirming .ch-history-pick, .ch-history-row.is-confirming .ch-history-delete { visibility: hidden; }
.ch-history .ch-history-pick { flex: 1; width: auto; min-width: 0; }
.ch-history .ch-history-delete { flex: none; width: 30px; min-height: 30px; margin: 0 3px; padding: 0; display: grid; place-items: center; border-radius: 8px; color: var(--ch-muted); opacity: .78; }
.ch-history .ch-history-delete svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.ch-history .ch-history-delete:hover:not(:disabled), .ch-history .ch-history-delete[aria-expanded="true"] { opacity: 1; color: var(--ch-danger); background: color-mix(in srgb, var(--ch-danger) 14%, transparent); }
.ch-history-delete-confirm { position: absolute; z-index: 2; inset: 0; display: flex; align-items: center; justify-content: flex-end; gap: 5px; padding: 4px 6px 4px 10px; border-radius: 8px; background: var(--ch-chip-hover); font-size: 12px; white-space: nowrap; }
.ch-history-delete-confirm > span { margin-right: auto; }
.ch-history .ch-history-delete-confirm button { width: auto; min-height: 26px; padding: 3px 8px; font-size: 12px; font-weight: 600; }
.ch-history .ch-history-delete-cancel { background: transparent; }
.ch-history .ch-history-delete-confirm-yes { background: #b64250; color: #fff; }
.ch-history .ch-history-delete-confirm-yes:hover { background: #99313e; }
@media (max-width: 760px) {
  .is-conversation .ch-scroll { padding-inline: calc(var(--ch-dock) + 6px) 12px; padding-block-end: 12px; }
  .is-conversation .ch-stage { gap: 12px; }
  .ch-thread-header h1 { font-size: 18px; }
  .ch-thread-action { width: 32px; padding: 0; }
  .ch-thread-action span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .ch-thread-content { gap: 16px; padding-block: 16px; }
  .is-conversation .ch-composer { padding: 12px; border-radius: 20px; }
  .is-conversation .ch-composer-head { min-height: 44px; }
  .is-conversation .ch-attach { width: 36px; height: 44px; }
  .is-conversation .ch-editor .ch-input { height: 82px; }
  .is-conversation .ch-modes { justify-content: space-between; width: 100%; }
  .is-conversation .ch-mode { padding-inline: 4px; font-size: 12px; white-space: nowrap; }
  .is-conversation .ch-model { flex: 1 1 100px; max-width: min(170px, 100%); }
  .is-conversation .ch-model-list:popover-open { --ch-model-menu-width:min(244px,calc(100dvw - 16px)); }
}
@media (max-height: 560px) {
  .is-conversation .ch-scroll { padding-block: 12px; }
  .is-conversation .ch-stage { gap: 8px; }
  .is-conversation .ch-composer-head { min-height: 36px; }
  .is-conversation .ch-attach { height: 36px; }
  .is-conversation .ch-editor .ch-input { min-height: 52px; height: 56px; }
}
@media (prefers-reduced-motion: reduce) {
  .ch-home *, .ch-home *::before, .ch-home *::after { transition: none !important; animation: none !important; }
}
</style>
<style>
@supports (backdrop-filter: blur(8px)) {
  @media (prefers-reduced-transparency: no-preference) and (forced-colors: none) {
    html.theme-glass:not([data-studio-glass-level="实色"]) .ch-thread-actions {
      --thread-action-tint:52%;
      --thread-action-blur:blur(16px) saturate(1.35);
    }
    html.theme-glass:not([data-studio-glass-level="实色"]) .ch-home.is-light .ch-thread-actions { --thread-action-tint:68%; }
    html.theme-glass[data-studio-glass-level="通透"] .ch-home.is-conversation .ch-thread-actions { --thread-action-tint:36%; }
  }
}
.ch-home.is-light .studio-user-turn { --ch-message-danger:#9e253c; }
/* 首页单独采样壁纸。高光绘制在背景层，文字和工具保持清晰。 */
html.theme-glass .ch-home:not(.is-conversation) .ch-composer {
  --ch-glass-tint: var(--ui-surface-raised, #242d3b);
  --ch-glass-shine: rgb(255 255 255 / .09);
  --ch-glass-rim: rgb(255 255 255 / .19);
  background: var(--ch-card);
  backdrop-filter: none;
}
html.theme-glass .ch-home.is-light:not(.is-conversation) .ch-composer {
  --ch-glass-tint: #fff;
  --ch-glass-shine: rgb(255 255 255 / .36);
  --ch-glass-rim: rgb(255 255 255 / .76);
}
@supports (backdrop-filter: blur(1px)) {
  @media (prefers-reduced-transparency: no-preference) and (forced-colors: none) {
    html.theme-glass:not([data-studio-glass-level="实色"]) .ch-home:not(.is-conversation) .ch-composer {
      --ch-glass-mask: 50%;
      --ch-glass-radius: 24px;
      --ch-muted: color-mix(in srgb, var(--ch-text) 82%, var(--ch-card));
      background-color: color-mix(in srgb, var(--ch-glass-tint) var(--ch-glass-mask), transparent);
      background-image: radial-gradient(100% 95% at 12% 0%, var(--ch-glass-shine), transparent 70%);
      box-shadow: inset 0 1px 0 var(--ch-glass-rim), var(--ch-shadow);
      /* 桌面 Chromium 使用标准属性，避免构建时仅保留 WebKit 前缀。 */
      backdrop-filter: blur(var(--ch-glass-radius)) saturate(1.3);
    }
    html.theme-glass[data-studio-glass-level="通透"] .ch-home:not(.is-conversation) .ch-composer {
      --ch-glass-mask: 42%;
      --ch-glass-radius: 18px;
    }
    html.theme-glass:not([data-studio-glass-level="实色"]) .ch-home:not(.is-conversation) .ch-attach {
      --ch-attach-mask: max(74%, var(--ch-glass-mask));
    }
    html.theme-glass:not([data-studio-glass-level="实色"]) .ch-home:not(.is-conversation) .ch-attach::before {
      backdrop-filter: blur(12px) saturate(1.3);
    }
  }
}

/* The chat composer uses one material layer, with a solid fallback. */
html.theme-glass .is-conversation .ch-composer {
  --ch-composer-mask: 100%;
  --ch-composer-blur: none;
  background: color-mix(in srgb, var(--ch-card) var(--ch-composer-mask), transparent) !important;
  border-color: var(--ch-card-border) !important;
  box-shadow: var(--ch-shadow) !important;
  backdrop-filter: var(--ch-composer-blur) !important;
}
@supports (backdrop-filter: blur(8px)) {
  @media not (prefers-reduced-transparency: reduce) {
    html.theme-glass:not([data-studio-glass-level="实色"]) .is-conversation .ch-composer {
      --ch-composer-mask: calc(var(--studio-reading-glass-mask, .84) * 100%);
      --ch-composer-blur: blur(10px);
    }
  }
}
html.theme-glass .is-conversation .ch-composer::before,
html.theme-glass .is-conversation .ch-composer::after { content: none; }

.ch-preview {
  width: min(900px, calc(100vw - 28px));
  max-width: none;
  max-height: calc(100dvh - 28px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--wb-divider, var(--ch-card-border));
  border-radius: 18px;
  background: var(--ch-card);
  color: var(--ch-text);
  overflow: hidden;
  box-shadow: var(--ch-shadow);
}
.ch-preview::backdrop { background: var(--wb-scrim, rgba(4, 8, 18, .56)); }
.ch-preview-panel { display: flex; flex-direction: column; max-height: calc(100dvh - 30px); }
.ch-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex: none; padding: 10px 12px 10px 16px; border-bottom: 1px solid var(--ch-card-border); }
.ch-preview-head strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.ch-preview-head button { display: grid; place-items: center; width: 30px; height: 30px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ch-muted); cursor: pointer; }
.ch-preview-head button:hover { background: var(--ch-chip-hover); color: var(--ch-text); }
.ch-preview-head button:focus-visible { outline: 2px solid var(--ch-accent); outline-offset: 1px; }
.ch-preview-panel > img,
.ch-preview-panel > video { display: block; max-width: 100%; max-height: calc(100dvh - 112px); margin: 0 auto; background: #0b0d12; object-fit: contain; }
.ch-preview-panel > video { width: 100%; }
.ch-preview-panel > pre { margin: 0; padding: 16px; max-height: 60dvh; overflow: auto; color: var(--ch-text); font: 12px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }

.ch-manager { width:min(720px,calc(100vw - 28px)); max-height:min(720px,calc(100vh - 28px)); padding:0; border:1px solid var(--ch-edge-b, rgba(128,128,128,.25)); border-radius:18px; color:var(--ch-text); background:var(--ch-panel, #20242b); box-shadow:0 24px 80px rgba(0,0,0,.38); overflow:hidden; }
.ch-manager::backdrop { background:rgba(0,0,0,.48); backdrop-filter:blur(3px); }
.ch-manager-panel { display:flex; flex-direction:column; max-height:inherit; }
.ch-manager-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:20px 22px 14px; }
.ch-manager-head h2 { margin:0 0 4px; font-size:18px; }
.ch-manager-head p { margin:0; color:var(--ch-muted); font-size:12px; }
.ch-manager-head > button,.ch-manager-tools button,.ch-manager-list button,.ch-manager-foot button { padding:6px 11px; border:1px solid var(--ch-card-border, rgba(128,128,128,.24)); border-radius:8px; color:inherit; background:var(--ch-chip, transparent); font:inherit; font-size:12px; cursor:pointer; }
.ch-manager button:disabled { opacity:.45; cursor:default; }
.ch-manager-tools { display:flex; align-items:end; flex-wrap:wrap; gap:10px; padding:0 22px 14px; border-bottom:1px solid var(--ch-card-border, rgba(128,128,128,.18)); }
.ch-manager-tools label { display:flex; flex-direction:column; gap:4px; flex:1 1 260px; color:var(--ch-muted); font-size:11px; }
.ch-manager-tools input { height:34px; padding:0 10px; border:1px solid var(--ch-card-border, rgba(128,128,128,.24)); border-radius:8px; color:var(--ch-text); background:var(--ch-input, rgba(128,128,128,.08)); font:inherit; font-size:13px; }
.ch-manager-list { list-style:none; margin:0; padding:8px 14px; overflow:auto; flex:1 1 auto; min-height:100px; }
.ch-manager-list li { display:flex; align-items:center; gap:10px; min-height:52px; padding:6px 8px; border-bottom:1px solid var(--ch-card-border, rgba(128,128,128,.12)); }
.ch-manager-index { flex:none; width:30px; color:var(--ch-muted); font-size:11px; font-variant-numeric:tabular-nums; text-align:right; }
.ch-manager-thumb { display:grid; place-items:center; flex:none; width:36px; height:36px; overflow:hidden; border-radius:8px; background:var(--ch-chip, rgba(128,128,128,.1)); }
.ch-manager-thumb img { width:100%; height:100%; object-fit:cover; }
.ch-manager-thumb svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.4; }
.ch-manager-name { display:flex; flex-direction:column; min-width:0; flex:1; }
.ch-manager-name strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight:550; }
.ch-manager-name small { color:var(--ch-muted); font-size:11px; }
.ch-manager-empty { margin:0; padding:44px 22px; color:var(--ch-muted); text-align:center; }
.ch-manager-foot { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; padding:12px 22px; border-top:1px solid var(--ch-card-border, rgba(128,128,128,.18)); color:var(--ch-muted); font-size:12px; }
.ch-manager-foot > div { display:flex; gap:6px; }
</style>
