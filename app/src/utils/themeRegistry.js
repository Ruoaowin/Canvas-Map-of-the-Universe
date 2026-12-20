/* ══════════════════════════════════════════════════════════════════════════
   主题颜色注册表
   ──────────────────────────────────────────────────────────────────────────
   每一行 = 一个「可换色的界面语义色」。kind 决定编辑方式：
     color     单色（可带透明度）
     alpha     纯叠加色（hover/遮罩类，必须带透明度）
     gradient  渐变表达式（由颜色组合而成）
     shadow    阴影表达式
   alias 里的变量会跟主变量写同一个值，兼容历史命名。
   ══════════════════════════════════════════════════════════════════════════ */

export const THEME_CATEGORIES = [
  { id: 'brand', title: '品牌与交互', hint: '主操作、选中态、链接与焦点' },
  { id: 'surface', title: '页面与浮层', hint: '页面底、面板、坞栏、浮层表面' },
  { id: 'callDialog', title: '调用方式与脚本', hint: '桌面设置里的弹窗、协议卡片与脚本编辑区' },
  { id: 'text', title: '文字与图标', hint: '正文、次要文字、图标描边' },
  { id: 'border', title: '边框与分隔', hint: '边界线、强边界、分隔线' },
  { id: 'canvas', title: '画布', hint: '无限画布底色、卡片表面、网格点' },
  { id: 'status', title: '状态色', hint: '成功 / 警告 / 错误 / 信息' },
  { id: 'effect', title: '阴影与遮罩', hint: '浮层投影、模态遮罩、选中高亮' },
  { id: 'gradient', title: '渐变', hint: '主按钮与品牌渐变' },
  { id: 'depth', title: '深度预览画布', hint: 'DepthStudio 深度图/骨架/人脸关键点' },
  { id: 'lumina', title: '组件库（Lumina）', hint: '--ln-* 设计令牌的入口色' },
]

/** @type {ReadonlyArray<{id:string,name:string,category:string,kind:string,var:string,alias?:string[],usage:string,dark:string,light:string}>} */
export const THEME_TOKENS = Object.freeze([
  // ── 品牌与交互 ──────────────────────────────────────────────────────────
  { id: 'brand', name: '品牌识别色', category: 'brand', kind: 'color', var: '--brand-ink', usage: '品牌标记、导航激活块', dark: '#002FA7', light: '#002FA7' },
  { id: 'action', name: '操作色', category: 'brand', kind: 'color', var: '--ui-action', alias: ['--accent', '--blue'], usage: '主按钮、选中项、进度条', dark: '#1D4ED8', light: '#1D4ED8' },
  { id: 'actionHover', name: '操作色·悬停', category: 'brand', kind: 'color', var: '--wb-action-hover', usage: '主按钮悬停、强调按钮', dark: '#2563EB', light: '#1A45C0' },
  { id: 'onAction', name: '操作色上的文字', category: 'brand', kind: 'color', var: '--ui-on-action', alias: ['--btc'], usage: '填充按钮内的文字与图标', dark: '#FFFFFF', light: '#FFFFFF' },
  { id: 'link', name: '链接色', category: 'brand', kind: 'color', var: '--ui-link', alias: ['--accent2'], usage: '文字链接、可点击强调', dark: '#8AB4FF', light: '#1D4ED8' },
  { id: 'focus', name: '键盘焦点环', category: 'brand', kind: 'color', var: '--ui-focus', usage: 'Tab 焦点描边', dark: '#8AB4FF', light: '#1D4ED8' },
  { id: 'hover', name: '悬停叠加', category: 'brand', kind: 'alpha', var: '--wb-hover', alias: ['--canvas-float-hover'], usage: '列表项/按钮悬停底', dark: 'rgba(255,255,255,.08)', light: 'rgba(15,23,42,.05)' },
  { id: 'selected', name: '选中高亮', category: 'brand', kind: 'alpha', var: '--wb-selected', usage: '选中行、当前项底色', dark: 'rgba(29,78,216,.28)', light: 'rgba(29,78,216,.14)' },

  // ── 页面与浮层 ─────────────────────────────────────────────────────────
  { id: 'background', name: '页面背景', category: 'surface', kind: 'color', var: '--ui-background', alias: ['--bg'], usage: '应用最外层底色', dark: '#0B1220', light: '#F2F4F7' },
  { id: 'shell', name: '工作台外壳', category: 'surface', kind: 'color', var: '--wb-shell-bg', alias: ['--workspace-canvas-bg'], usage: '工作台/画布区大底', dark: '#1A1B1E', light: '#F5F5F7' },
  { id: 'surface', name: '内容表面', category: 'surface', kind: 'color', var: '--ui-surface', alias: ['--surface'], usage: '卡片、输入框、消息气泡', dark: '#222428', light: '#FFFFFF' },
  { id: 'surfaceRaised', name: '浮层表面', category: 'surface', kind: 'color', var: '--ui-surface-raised', alias: ['--surface-elevated'], usage: '下拉、菜单、浮层层级表面', dark: '#2A2C30', light: '#FFFFFF' },
  { id: 'surfaceSunken', name: '凹陷表面', category: 'surface', kind: 'color', var: '--ui-surface-sunken', usage: '内嵌区、代码块、凹陷面板', dark: '#1C1E21', light: '#E8EDF3' },
  { id: 'topbar', name: '顶栏底', category: 'surface', kind: 'color', var: '--wb-topbar-bg', usage: '工作台顶部工具条', dark: 'rgba(24,26,31,.86)', light: 'rgba(255,255,255,.9)' },
  { id: 'dock', name: '侧边坞底', category: 'surface', kind: 'color', var: '--wb-dock-bg', usage: '左侧图标坞栏', dark: 'rgba(39,41,45,.96)', light: 'rgba(255,255,255,.86)' },
  { id: 'panel', name: '助手面板底', category: 'surface', kind: 'color', var: '--wb-panel-bg', usage: '浪浪对话面板', dark: 'rgba(24,28,30,.82)', light: 'rgba(248,250,252,.98)' },
  { id: 'float', name: '弹层底', category: 'surface', kind: 'color', var: '--wb-float-bg', alias: ['--canvas-float-bg'], usage: '项目库、资产库、画布浮条、从链接导入', dark: 'rgba(24,28,30,.94)', light: 'rgba(255,255,255,.96)' },

  // ── 调用方式与脚本（桌面设置中的独立配色，不改变画布浮层） ────────────────
  { id: 'callDialogBg', name: '调用方式弹窗底色', category: 'callDialog', kind: 'color', var: '--wb-call-dialog-bg', usage: '「选择调用方式」窗内的大底，以及「另存修改」的全屏编辑器外壳；不是窗外遮罩', dark: '#1C1917', light: '#F6F4F1' },
  { id: 'callCardBg', name: '调用方式卡片底色', category: 'callDialog', kind: 'color', var: '--wb-call-card-bg', usage: 'Images、Gemini 等未选中的协议卡片', dark: '#1C1917', light: '#FBF9F7' },
  { id: 'callActiveBg', name: '调用方式选中底色', category: 'callDialog', kind: 'color', var: '--wb-call-active-bg', usage: '当前使用的协议卡片、选中的筛选按钮和按钮悬停', dark: '#2E2A27', light: '#E9E4DE' },
  { id: 'callFilterBg', name: '调用方式筛选栏底色', category: 'callDialog', kind: 'color', var: '--wb-call-filter-bg', usage: '模型类型与脚本来源的分段按钮底座', dark: '#080706', light: '#E7E1DB' },
  { id: 'callFieldBg', name: '调用方式输入区底色', category: 'callDialog', kind: 'color', var: '--wb-call-field-bg', usage: '搜索框、脚本名称、说明与调用路径输入框', dark: '#151413', light: '#FFFFFF' },
  { id: 'callCodeBg', name: '脚本代码区底色', category: 'callDialog', kind: 'color', var: '--wb-call-code-bg', usage: '调用脚本编辑器的源码区域与行号底色', dark: '#242830', light: '#F0F2F6' },

  // ── 文字与图标 ─────────────────────────────────────────────────────────
  { id: 'text', name: '正文文字', category: 'text', kind: 'color', var: '--ui-text', alias: ['--text', '--tx', '--font-color'], usage: '主要文字、标题', dark: '#F4F6FA', light: '#172033' },
  { id: 'muted', name: '次要文字', category: 'text', kind: 'color', var: '--ui-muted', alias: ['--text-dim', '--td'], usage: '说明、标签、元信息', dark: '#B6C0CF', light: '#536173' },
  { id: 'subtle', name: '辅助文字', category: 'text', kind: 'color', var: '--ui-subtle', alias: ['--text-muted'], usage: '占位符、更弱的提示', dark: '#A6B2C3', light: '#5C687A' },
  { id: 'icon', name: '图标描边', category: 'text', kind: 'color', var: '--wb-icon', usage: '坞栏图标、工具条图标', dark: 'rgba(255,255,255,.66)', light: 'rgba(15,23,42,.62)' },

  // ── 边框与分隔 ─────────────────────────────────────────────────────────
  { id: 'border', name: '边界线', category: 'border', kind: 'color', var: '--ui-border', alias: ['--border', '--be', '--se', '--canvas-float-border'], usage: '卡片、面板、输入框描边', dark: 'rgba(255,255,255,.12)', light: '#D7DDE6' },
  { id: 'borderStrong', name: '强调边界', category: 'border', kind: 'color', var: '--wb-border-strong', alias: ['--ui-border-strong', '--canvas-ui-border-strong'], usage: '画布卡片外框、强调分割', dark: 'rgba(255,255,255,.2)', light: '#7C8999' },
  { id: 'divider', name: '分隔线', category: 'border', kind: 'color', var: '--wb-divider', alias: ['--canvas-float-sep'], usage: '列表分隔、区域分界', dark: 'rgba(255,255,255,.08)', light: 'rgba(15,23,42,.08)' },

  // ── 画布 ───────────────────────────────────────────────────────────────
  { id: 'canvasBg', name: '画布底', category: 'canvas', kind: 'color', var: '--canvas-ui-bg', alias: ['--wb-canvas-bg'], usage: '无限画布底色', dark: '#1A1B1E', light: '#F2F4F7' },
  { id: 'canvasSurface', name: '画布卡片面', category: 'canvas', kind: 'color', var: '--canvas-ui-surface', alias: ['--wb-canvas-surface'], usage: '画布卡片、画板表面', dark: '#222428', light: '#FFFFFF' },
  { id: 'canvasBorder', name: '画布卡片边界', category: 'canvas', kind: 'color', var: '--canvas-ui-border', alias: ['--wb-canvas-border'], usage: '画布卡片与工具条描边', dark: 'rgba(255,255,255,.12)', light: '#D7DDE6' },
  { id: 'canvasGrid', name: '网格点', category: 'canvas', kind: 'color', var: '--wb-canvas-grid', usage: '画布点阵背景', dark: 'rgba(203,213,225,.26)', light: 'rgba(51,65,85,.2)' },
  { id: 'cardSelected', name: '画布选中环', category: 'canvas', kind: 'color', var: '--wb-card-selected', usage: '画布卡片选中描边', dark: '#1D4ED8', light: '#1D4ED8' },

  // ── 状态色 ─────────────────────────────────────────────────────────────
  { id: 'danger', name: '错误 / 危险', category: 'status', kind: 'color', var: '--ui-danger', alias: ['--red'], usage: '删除、失败状态', dark: '#FDA29B', light: '#B42318' },
  { id: 'dangerSolid', name: '危险按钮底色', category: 'status', kind: 'color', var: '--ui-danger-solid', usage: '资产库确认删除背景', dark: '#B42318', light: '#B42318' },
  { id: 'onDanger', name: '危险按钮文字', category: 'status', kind: 'color', var: '--ui-on-danger', usage: '资产库确认删除文字', dark: '#FFFFFF', light: '#FFFFFF' },
  { id: 'success', name: '成功', category: 'status', kind: 'color', var: '--ui-success', alias: ['--green'], usage: '完成、已保存', dark: '#6CE9A6', light: '#067647' },
  { id: 'warning', name: '警告', category: 'status', kind: 'color', var: '--ui-warning', usage: '配额、待确认', dark: '#FEC84B', light: '#854D0E' },
  { id: 'info', name: '信息', category: 'status', kind: 'color', var: '--ui-info', alias: ['--cyan'], usage: '提示、说明标记', dark: '#8AB4FF', light: '#1D4ED8' },

  // ── 阴影与遮罩 ─────────────────────────────────────────────────────────
  { id: 'shadow', name: '浮层投影', category: 'effect', kind: 'shadow', var: '--wb-float-shadow', alias: ['--canvas-float-shadow'], usage: '浮层/弹层阴影', dark: '0 24px 60px rgba(0,0,0,.45)', light: '0 24px 60px rgba(15,23,42,.18)' },
  { id: 'scrim', name: '弹窗背景遮罩', category: 'effect', kind: 'alpha', var: '--wb-scrim', alias: ['--mo', '--wb-scrim-override'], usage: '通用模态遮罩：桌面设置、从链接导入、AI 编辑、视频裁剪、订阅支付等背后的压暗层', dark: 'rgba(4,6,10,.62)', light: 'rgba(15,23,42,.32)' },
  { id: 'callScrim', name: '调用方式遮罩', category: 'effect', kind: 'alpha', var: '--wb-call-scrim', usage: '「选择调用方式」与脚本编辑器背后的二级弹窗遮罩；会叠在桌面设置遮罩上', dark: '#00000088', light: '#00000088' },
  { id: 'imageViewerScrim', name: '图片查看器遮罩', category: 'effect', kind: 'alpha', var: '--wb-image-viewer-scrim', usage: '打开原图或大图时，图片查看器背后的独立压暗层', dark: 'rgba(0,0,0,.92)', light: 'rgba(0,0,0,.92)' },
  { id: 'veil', name: '选中文本底色', category: 'effect', kind: 'alpha', var: '--brand-veil-strong', usage: '文本选中、环形高亮', dark: 'rgba(96,140,255,.26)', light: 'rgba(0,47,167,.18)' },

  // ── 渐变 ───────────────────────────────────────────────────────────────
  { id: 'gradientAccent', name: '主按钮渐变', category: 'gradient', kind: 'gradient', var: '--wb-gradient-accent', alias: ['--gradient-accent'], usage: '登录、发布等主 CTA', dark: 'linear-gradient(135deg,#1D4ED8,#8AB4FF)', light: 'linear-gradient(135deg,#1D4ED8,#1D4ED8)' },
  { id: 'gradientHero', name: '页面氛围渐变', category: 'gradient', kind: 'gradient', var: '--wb-gradient-hero', alias: ['--gradient-hero'], usage: '落地页/空态大字背景', dark: 'linear-gradient(135deg,#0B1220,#111827 48%,#1C2738)', light: 'linear-gradient(135deg,#F2F4F7,#FFFFFF 54%,#E8EDF3)' },

  // ── 深度预览画布（DepthStudio 直接往 canvas 里画，原来一串硬编码）───────────
  { id: 'depthCanvas', name: '深度图空态底', category: 'depth', kind: 'color', var: '--wb-depth-canvas', usage: '没有深度数据时的画布填充', dark: '#0A0A0A', light: '#0A0A0A' },
  { id: 'depthClear', name: '清屏底', category: 'depth', kind: 'color', var: '--wb-depth-clear', usage: '每帧重绘前的底色', dark: '#000000', light: '#000000' },
  { id: 'depthPose', name: '骨架线（视频底）', category: 'depth', kind: 'color', var: '--wb-depth-pose', usage: '姿态连线，叠在原视频上', dark: '#A8C085', light: '#A8C085' },
  { id: 'depthPoseOnDepth', name: '骨架线（深度底）', category: 'depth', kind: 'color', var: '--wb-depth-pose-on', usage: '姿态连线，叠在深度图上', dark: 'rgba(244,255,232,.95)', light: 'rgba(244,255,232,.95)' },
  { id: 'depthJoint', name: '关节点（视频底）', category: 'depth', kind: 'color', var: '--wb-depth-joint', usage: '姿态关键点，叠在原视频上', dark: '#F0E9DD', light: '#F0E9DD' },
  { id: 'depthJointOnDepth', name: '关节点（深度底）', category: 'depth', kind: 'color', var: '--wb-depth-joint-on', alias: ['--wb-depth-face-accent'], usage: '姿态/人脸关键点，叠在深度图上', dark: '#FFB547', light: '#FFB547' },
  { id: 'depthFace', name: '人脸关键点', category: 'depth', kind: 'color', var: '--wb-depth-face', usage: '面部 468 点轮廓', dark: '#7CE0CD', light: '#7CE0CD' },

  // ── Lumina 组件库入口色（其余 --ln-* 由 theme-vars.css 派生）─────────────
  { id: 'lnCanvas', name: '组件库画布', category: 'lumina', kind: 'color', var: '--wb-ln-canvas', alias: ['--ln-canvas', '--ln-canvas-base'], usage: '组件库页面底色', dark: '#000000', light: '#F5F5F7' },
  { id: 'lnFill', name: '组件库填充', category: 'lumina', kind: 'color', var: '--wb-ln-fill', alias: ['--ln-fill'], usage: '组件库填充块/分隔底', dark: '#1C1C1E', light: '#E8E8ED' },
  { id: 'lnInk', name: '组件库正文', category: 'lumina', kind: 'color', var: '--wb-ln-ink', alias: ['--ln-ink', '--ln-ink-2'], usage: '组件库标题与正文', dark: '#F5F5F7', light: '#1D1D1F' },
  { id: 'lnMuted', name: '组件库次要文字', category: 'lumina', kind: 'color', var: '--wb-ln-muted', alias: ['--ln-muted', '--ln-faint'], usage: '组件库说明文字', dark: '#98989D', light: '#6E6E73' },
  { id: 'lnBlue', name: '组件库强调蓝', category: 'lumina', kind: 'color', var: '--wb-ln-blue', alias: ['--ln-blue', '--ln-green', '--ln-orange', '--ln-purple'], usage: '组件库主按钮/链接/焦点', dark: '#0A84FF', light: '#0071E3' },
  { id: 'lnGlass', name: '组件库玻璃底', category: 'lumina', kind: 'color', var: '--wb-ln-glass', alias: ['--ln-glass-bg', '--ln-bar-bg', '--ln-tabbar-bg'], usage: '毛玻璃条、浮动导航', dark: 'rgba(28,28,30,.72)', light: 'rgba(255,255,255,.72)' },
])

export const TOKEN_BY_ID = Object.freeze(
  THEME_TOKENS.reduce((map, token) => { map[token.id] = token; return map }, {}),
)

/** 常用色角色的通用叫法；柔和玻璃色卡沿用「中透 / 正文」等自身标签。 */
export const THEME_QUICK_LABELS = Object.freeze({
  canvasBg: '画布',
  surface: '内容',
  float: '浮层',
  text: '文字',
  action: '强调',
  focus: '焦点',
})

/** 细项搜索：名称、用途、标识、所属分类与角色说明都可命中。 */
export function themeTokenMatches(token, query, extraTerms = []) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return true
  const category = THEME_CATEGORIES.find(item => item.id === token.category)
  const haystack = [token.id, token.name, token.usage, category?.title, category?.hint, ...extraTerms]
  return haystack.some(text => String(text || '').toLowerCase().includes(q))
}

export const BUILTIN_THEME_ID = 'vel-default'

export const BUILTIN_THEME = Object.freeze({
  schemaVersion: 1,
  id: BUILTIN_THEME_ID,
  name: 'Vel 默认',
  builtin: true,
  overrides: Object.freeze({}),
})

export function tokensOfCategory(categoryId) {
  return THEME_TOKENS.filter(token => token.category === categoryId)
}

/** 注册表里所有会被主题写入的变量名（含 alias），用于清理旧值。 */
export function allThemeVarNames() {
  const names = new Set()
  for (const token of THEME_TOKENS) {
    names.add(token.var)
    for (const alias of token.alias || []) names.add(alias)
  }
  return [...names]
}
