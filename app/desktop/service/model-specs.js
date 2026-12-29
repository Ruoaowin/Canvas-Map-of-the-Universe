/**
 * 隐藏的模型规格库（内部数据源，不暴露到界面）
 *
 * 收录门槛：主流厂商、仍在实际使用的型号。
 *   冷门 / 已下线 / 无人调用的旧款不收录；
 *   主流款即使发布较早（例如 gpt-image、nano-banana 系列）也要保留。
 *   releasedAt 只作标注，不作为剔除依据。
 *
 * 每个条目写清来源与核对日期：
 *   source        官方文档 / 聚合目录 URL（自有模型写 user-set）
 *   verifiedAt    核对或设定日期（YYYY-MM-DD）
 *   confidence    official | vendor-page | user-set | platform-schema | catalog
 *
 * 规矩：
 *   1. 数值必须有出处，spec 留空表示该项仍未确认，继续用适配器默认值；
 *   2. 冷门型号不收录，哪怕参数更完整；
 *   3. 生成的目录条目见 model-catalog.generated.js / model-schema.generated.js。
 */

import { CATALOG_SPEC_RULES } from './model-catalog.generated.js'
import { PLATFORM_SCHEMA_RULES } from './model-schema.generated.js'
import { videoModelDeclarations,videoDeclaration } from '../../shared/video-model-declarations.js'

const text = (id, match, contextTokens, maxOutputTokens, source, note, releasedAt) => ({
  id,
  category: 'text',
  match,
  spec: {
    ...(contextTokens ? { contextTokens } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  },
  source,
  note: note || '',
  releasedAt,
  verifiedAt: '2026-12-10',
  confidence: 'official',
})

export const MODEL_SPEC_RULES = Object.freeze([
  ...videoModelDeclarations.map(({id,slug,match,spec})=>({id,match,spec,category:'video',confidence:'catalog',verifiedAt:'2026-12-29',source:`https://www.waytoagi.com/p/model-archive/${slug}`})),
  // ───────────── 视频（2026-04 之后）─────────────
  {
    id: 'seedance-2.5',
    category: 'video',
    match: /seedance[-_. ]?2[.\-_ ]?5/i,
    spec: {
      duration: { min: 4, max: 30, default: 5 },
      ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
      resolutions: ['480p', '720p', '1080p'],
      referenceImages: 9,
      referenceVideos: 3,
      referenceAudios: 3,
      generateAudio: true,
    },
    source: 'https://www.seedance.tv/seedance-2-5',
    note: '产品页写明 up to 30 seconds with synchronized audio；发布日期取自 models.dev',
    releasedAt: '2026-07-31',
    verifiedAt: '2026-12-10',
    confidence: 'vendor-page',
  },
  {
    id: 'seedance-2.0',
    category: 'video',
    match: /seedance[-_. ]?2[.\-_ ]?0/i,
    spec: { duration: { min: 4, max: 15, default: 5 } },
    source: 'user-set',
    note: '官方页未给出明确上限，按操作者口径 15s；发布日期取自 models.dev',
    releasedAt: '2026-06-22',
    verifiedAt: '2026-12-10',
    confidence: 'user-set',
  },
  {
    id: 'happywan',
    category: 'video',
    match: /happywan/i,
    spec: { duration: { min: 4, max: 45, default: 5 } },
    source: 'user-set',
    note: '自有渠道模型，上限由操作者指定',
    releasedAt: 'user-set',
    verifiedAt: '2026-12-10',
    confidence: 'user-set',
  },

  // ───────────── 文本（2026-04 之后，官方页核对）─────────────
  text('deepseek-flash', /deepseek[-_. ]?(?:flash|v4[.\-_ ]?1[-_. ]?flash)/i, 1_000_000, 393_216,
    'https://api-docs.deepseek.com/quick_start/pricing', 'DeepSeek-V4.1-Flash-1017，支持视觉', '2026-09-14'),
  text('deepseek-v4-pro', /deepseek[-_. ]?v4[-_. ]?pro/i, 1_000_000, 393_216,
    'https://api-docs.deepseek.com/quick_start/pricing', 'DeepSeek-V4-Pro-0813，不含视觉', '2026-08-12'),
  text('glm-5.4', /glm[-_. ]?5[.\-_ ]?4/i, 1_048_576, 131_072,
    'https://docs.bigmodel.cn/cn/guide/start/model-overview', '旗舰模型，Loop Transformer', '2026-12-02'),
  text('glm-5.3-flash', /glm[-_. ]?5[.\-_ ]?3[-_. ]?(?:flashx?|flashx-legal)/i, 1_048_576, 131_072,
    'https://docs.bigmodel.cn/cn/guide/start/model-overview', '含 FlashX / FlashX-Legal 变体', '2026-11-02'),
  text('glm-5.3', /glm[-_. ]?5[.\-_ ]?3(?![\d.])/i, 1_048_576, 131_072,
    'https://docs.bigmodel.cn/cn/guide/start/model-overview', '', '2026-11-02'),
  text('kimi-k3.1-pro', /kimi[-_. ]?k3[.\-_ ]?1/i, 1_048_576, 0,
    'https://platform.kimi.com/docs/pricing/chat', 'K3 系列上下文 1,048,576', '2026-10-23'),
  text('kimi-k3', /kimi[-_. ]?k3(?![\d.])/i, 1_048_576, 0,
    'https://platform.kimi.com/docs/pricing/chat', '', '2026-10-23'),

  // 生成目录（已按 2026-04-01 之后过滤）
  ...PLATFORM_SCHEMA_RULES,
  ...CATALOG_SPEC_RULES,
])

const RULES_BY_CATEGORY = MODEL_SPEC_RULES.reduce((map, rule) => {
  (map[rule.category] ||= []).push(rule)
  return map
}, {})

/** 命中模型的规格；手写条目优先，pending 会让位给目录里的数值。 */
export function modelSpecFor(name) {
  const text = String(name || '')
  if (!text) return null
  const exact=videoDeclaration(text)
  if(exact)return MODEL_SPEC_RULES.find(rule=>rule.id===exact.id)
  const hits = MODEL_SPEC_RULES.filter(rule => rule.match.test(text))
  if (!hits.length) return null
  const concrete = hits.filter(rule => rule.confidence !== 'pending')
  // 多个命中时取最具体的（id 最长），例如 seedream-4.5 优先于 seedream-4。
  if (concrete.length) return concrete.sort((a, b) => String(b.id).length - String(a.id).length)[0]
  return hits[0]
}

/** 只取规格对象（不含来源元数据）。 */
export function modelSpecValues(name) {
  return modelSpecFor(name)?.spec || null
}

/** 按分类列出条目，便于核对进度。 */
export function modelSpecsByCategory(category) {
  return [...(RULES_BY_CATEGORY[category] || [])]
}

/** 覆盖率统计：已核实 / 待核。 */
export function modelSpecCoverage() {
  const summary = {}
  for (const [category, rules] of Object.entries(RULES_BY_CATEGORY)) {
    const confirmed = rules.filter(rule => rule.confidence && rule.confidence !== 'pending').length
    summary[category] = { total: rules.length, confirmed, pending: rules.length - confirmed }
  }
  return summary
}

/** 收录门槛：2026-04-01（含）之后发布。 */
export const MODEL_SPEC_MIN_RELEASE = '2026-04-01'
