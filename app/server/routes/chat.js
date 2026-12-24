import { Router } from "express"
import { customApiRequestIntent } from '../../shared/user-custom-api.js'
import { userCustomApiService } from '../services/user-custom-api-runtime.js'
import { runCustomApiAgent } from '../services/custom-api-agent.js' 
import { env } from "../config/env.js"
import { readFileSync, existsSync, readdirSync, statSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { createCollection } from "../crypto/store.js"
import { recordTransaction } from "../credits/transactions.js"
import { requireAuth } from "../middleware/auth.js"
import { randomUUID } from "crypto"
import { consumeFreeQuota, getQuotaSnapshot, recordLedgerOnce, releaseFreeQuota, resolveTier } from "../services/membership-service.js"
import { createControlledWebSearch } from "../services/controlled-web-search.js"
import { buildAgentSkillSystemMessage, loadAgentSkills, matchAgentSkill } from "../services/admin-agent-skills.js"
import { createAgentSkillPublicCatalog } from "../services/agent-skill-public-catalog.js"
import { WALANGX_VIDEO_PP_SKILL } from "../services/agent-skill-executor-registry.js"
import { createWalangxVideoAnalysisStore } from "../services/walangx-video-analysis-store.js"
import { assertVideoEvidenceBinding, VIDEO_EVIDENCE_SCHEMA_VERSION } from "../services/walangx-video-evidence-schema.js"
import { assertVideoReportBinding, formatVideoScriptForPrompt, publicVideoScriptResult, VIDEO_REPORT_SCHEMA_VERSION } from "../services/walangx-video-report-schema.js"
import { calcChatCreditByReplyLength, resolveChatPricing } from "../services/chat-pricing.js"
import {
  buildChatImageGenerationRequest,
  chatImageActionPreview,
  chatImageSubmittedMetadata,
  createChatImageActionStore,
  formatChatImageAction,
  inferChatImageActionOptions,
  isChatImageActionCancellation,
  isChatImageActionConfirmation,
  isChatImageActionControl,
  isChatImageActionRetry,
  isChatImageActionRevision,
  isChatImageEditDraft,
  isChatImageGenerateRequest,
  CHAT_IMAGE_GENERATE_DEFAULT_MODEL,
  CHAT_IMAGE_RATIOS,
  CHAT_IMAGE_RESOLUTIONS,
} from "../services/chat-image-actions.js"
import { readConfiguredFunctionModelId, readFunctionModelSelection, profileOfModel } from "../services/function-route-service.js"
import { canvasRefToken, getCanvasImage, materializeImageToBase64 } from "../utils/canvas-image-store.js"
import {
  buildEditSelectionContext,
  buildEditSelectionInstruction,
  editSelectionSupportsNativeBBox,
  normalizeEditSelection,
} from "../utils/edit-selection.js"
import { createModelRoutingService, resolveModelRouteFromFiles } from "../services/model-routing-service.js"
import { renderProtocolRequest, parseSseChunk, estimateBillingFromTemplate } from "../services/protocol-template-engine.js"
import { buildPublicModelCatalog, modelCatalogPromptText, publicModelLabel } from "../../shared/model-catalog.js"
import { resolveLalangChatModel } from "../services/lalang-chat-model-service.js"
import { createLalangInstanceService } from "../services/lalang-instance-service.js"
import { quotePricingRule } from "../services/admin-resource-workspace-service.js"
import { resolveBillingModelId } from "../utils/billing-model.js"
import { getSubscriptionCatalog } from "../services/subscription-payment-service.js"
import { getUserCreditBalanceSnapshot } from "../services/billing-wallet-service.js"


const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || join(__dirname, "..", "data")
const MODELS_FILE = join(DATA_DIR, "models.json")
const PRICING_FILE = join(DATA_DIR, "pricing.json")
const AGENT_CONFIG_FILE = join(DATA_DIR, "agent", "agent-config.json")
const KNOWLEDGE_DIR = join(__dirname, "..", "knowledge")
const SKILL_ROOTS = [
  join(__dirname, "..", "skills", "frontend"),
  join(DATA_DIR, "agent-skills", "frontend"),
]
const publicSkillCatalog = createAgentSkillPublicCatalog({ dataDir: DATA_DIR })
publicSkillCatalog.ensure('frontend', WALANGX_VIDEO_PP_SKILL, {
  publicName: '视频分析与脚本',
  publicSummary: '分析最长 3 分钟视频片段，输出逐镜脚本与影视提示词',
  enabledForUsers: true,
  autoTrigger: true,
  triggerKeywords: ['分析视频', '拆解视频', '视频脚本', '逐镜头', '影视提示词'],
  sortOrder: 30,
})
const videoAnalysisStore = createWalangxVideoAnalysisStore({ dataDir: DATA_DIR })
const adminUsers = createCollection("users")
function rejectCanvasLalangLink(res) {
  return res.status(410).json({ ok: false, code: 'CANVAS_LALANG_LINK_DISABLED', error: '画布与浪浪已解耦，请通过共享素材资产库显式交换素材' })
}
const modelRoutingService = createModelRoutingService({ dataDir: DATA_DIR, getModelStore: () => { try { return JSON.parse(readFileSync(MODELS_FILE, "utf8")) } catch { return {} } } })
// 浪浪实例构建：每次构建保留实例，可删可切；空库自动播种"基线"实例（行为与无实例系统完全一致）。
const lalangInstanceService = createLalangInstanceService()

// 每次浪浪请求注入精简的当前公开模型目录；目录为空时明确说"当前未配置可用模型"。
function buildChatModelCatalogMessage() {
  let modelStore = {}
  try { modelStore = JSON.parse(readFileSync(MODELS_FILE, "utf8")) } catch {}
  const routing = modelRoutingService.listAdmin()
  const catalog = buildPublicModelCatalog(modelStore, { bindings: routing.bindings || {}, groups: routing.routeGroups || {} })
  const text = modelCatalogPromptText(catalog)
  if (!text) return "当前未配置可用模型，不得编造任何模型名称；涉及模型选择、价格或能力的问题请如实说明没有可用模型。"
  return `当前站内可用模型目录（只能使用这里给出的模型 ID 与名称；不得从内部 ID、历史对话或知识库猜供应商或模型名；未列出的模型视为已下线，不得推荐或使用）：${text}`
}

function loadFile(name) {
  const fp = join(KNOWLEDGE_DIR, name)
  if (existsSync(fp)) return readFileSync(fp, "utf8") + "\n"
  return ""
}

const SYSTEM_PROMPT = loadFile("system-prompt.md") || "你是浪浪，WalangX 站内 AI 助手。回答要简洁、准确，优先基于站内配置和知识库。"
const webSearch = createControlledWebSearch({ dataDir: DATA_DIR })
function publicCanvasRefUrl(id) {
  const origin = String(
    process.env.RPA_PUBLIC_IMAGE_ORIGIN
    || process.env.PUBLIC_BASE_URL
    || process.env.APP_URL
    || "https://walangx.cn"
  ).replace(/\/+$/, "")
  const token = canvasRefToken(id)
  return `${origin}/api/public/canvas-ref/${encodeURIComponent(id)}${token ? `?tk=${encodeURIComponent(token)}` : ""}`
}

const chatImageActions = createChatImageActionStore(DATA_DIR, {
  // 持久资产归属校验：只接受属于当前用户的画布媒体，拒绝其他用户 assetId 与任意外链。
  resolveAssetImage: (userId, { assetId, url } = {}) => {
    const id = String(assetId || "").trim()
      || (String(url || "").match(/\/api\/canvas\/images\/([a-zA-Z0-9_-]+)/) || [])[1]
      || ""
    if (!id) return { ok: false, reason: "图片引用无效" }
    const record = getCanvasImage(id)
    if (!record) return { ok: false, reason: "图片不存在或已过期，请重新上传" }
    if (String(record.userId) !== String(userId)) return { ok: false, reason: "图片不属于当前用户" }
    if (record.kind === "video") return { ok: false, reason: "图片编辑不支持视频素材" }
    return {
      ok: true,
      assetId: id,
      url: publicCanvasRefUrl(id),
      originalUrl: publicCanvasRefUrl(id),
      previewUrl: publicCanvasRefUrl(id),
      mimeType: record.mime || "image/png",
      bytes: Number(record.size) || Number(record.originalSize) || 0,
    }
  },
})

// 聊天多模态消息里的图片引用统一解析为上游可读的 http(s) URL；画布资产必须属于当前用户。
function resolveChatImageForUpstream(userId, image) {
  const raw = typeof image === "string" ? image : (image?.url || image?.originalUrl || image?.previewUrl || "")
  if (typeof raw !== "string" || !raw) return ""
  if (/^data:/i.test(raw)) return raw
  if (/^https?:\/\//i.test(raw)) {
    const localMatch = raw.match(/\/api\/canvas\/images\/([a-zA-Z0-9_-]+)/)
    if (!localMatch) return raw
    const localId = localMatch[1]
    const localRecord = getCanvasImage(localId)
    if (!localRecord || String(localRecord.userId) !== String(userId)) return ""
    return publicCanvasRefUrl(localId)
  }
  const match = raw.match(/\/api\/canvas\/images\/([a-zA-Z0-9_-]+)/)
  const id = (typeof image === "object" && image?.assetId) ? String(image.assetId) : (match?.[1] || "")
  if (!id) return ""
  const record = getCanvasImage(id)
  if (!record || String(record.userId) !== String(userId)) return ""
  return publicCanvasRefUrl(id)
}

function normalizeChatImageMentions(message) {
  const images = Array.isArray(message?.images) ? message.images.slice(0, 10) : []
  const assetIds = new Set(images.map(image => String(image?.assetId || '')).filter(Boolean))
  return (Array.isArray(message?.imageMentions) ? message.imageMentions : []).slice(0, 20).map((item, index) => {
    const assetId = String(item?.assetId || '').trim().slice(0, 160)
    const attachmentId = String(item?.attachmentId || '').trim().slice(0, 160)
    const mentionId = String(item?.mentionId || '').trim().slice(0, 160)
    const slotId = String(item?.slotId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)
    const label = String(item?.label || '').replace(/[^图一二三四五六七八九十0-9]/g, '').slice(0, 16)
    const order = Math.max(0, Math.min(images.length - 1, Number(item?.order) || 0))
    if (!attachmentId || !mentionId || !label || (assetId && !assetIds.has(assetId))) return null
    return { mentionId, slotId, attachmentId, assetId, label, order: Number.isFinite(order) ? order : index }
  }).filter(Boolean)
}

function chatMentionContextText(message) {
  const mentions = normalizeChatImageMentions(message)
  if (!mentions.length) return ''
  return `\n\n[图片引用关系：${mentions.map(item => `@${item.label}=第${item.order + 1}张图片`).join('；')}。请按此关系理解用户指代。]`
}

function normalizeChatVideoMedia(userId, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const assetId = String(value.assetId || '').trim()
  if (!assetId || !/^[a-zA-Z0-9_-]+$/.test(assetId)) throw new Error('视频附件缺少有效资产引用')
  const record = getCanvasImage(assetId)
  if (!record || String(record.userId) !== String(userId)) throw new Error('视频附件不存在或不属于当前用户')
  if (record.kind !== 'video' && !String(record.mime || '').startsWith('video/')) throw new Error('所选附件不是视频')
  const duration = Number(record.layout?._duration || 0)
  if (!(duration > 0) || duration > 180.5) throw new Error('视频附件必须是服务端确认的 3 分钟内片段')
  return {
    assetId,
    kind: 'video',
    mimeType: String(record.mime || 'video/mp4'),
    duration,
    originalDuration: Number(record.layout?._originalDuration || value.originalDuration || duration),
    sourceStart: Number(record.layout?._sourceStart ?? value.sourceStart ?? 0),
    sourceEnd: Number(record.layout?._sourceEnd ?? value.sourceEnd ?? duration),
  }
}

function loadBoundVideoAnalysis(userId, media, reference) {
  if (!media || !reference) return null
  if (Number(reference.schemaVersion) !== VIDEO_EVIDENCE_SCHEMA_VERSION) throw new Error('视频分析证据版本不可用')
  const job = videoAnalysisStore.getJob(String(reference.jobId || ''))
  if (!job || job.status !== 'completed' || String(job.userId) !== String(userId)) throw new Error('视频分析任务尚未完成或不属于当前用户')
  if (String(job.assetId) !== String(media.assetId) || String(job.evidencePackId) !== String(reference.evidencePackId || '') || String(job.reportPackId) !== String(reference.reportPackId || '')) throw new Error('视频分析任务、证据、报告与附件不匹配')
  const pack = videoAnalysisStore.getEvidence(job.evidencePackId)
  const report = videoAnalysisStore.getReport(job.reportPackId)
  assertVideoEvidenceBinding(pack, { userId, assetId: media.assetId, jobId: job.id, evidencePackId: job.evidencePackId })
  assertVideoReportBinding(report, { userId, assetId: media.assetId, jobId: job.id, evidencePackId: pack.id, reportPackId: job.reportPackId })
  return { job, evidence: pack, report }
}

export function formatVideoEvidenceForPrompt(pack) {
  if (!pack) return ''
  const compact = {
    schemaVersion: pack.schemaVersion,
    analysisRange: pack.source,
    dimensionsRead: pack.dimensionsRead,
    qualityWarnings: pack.qualityWarnings,
    shots: pack.shots,
    transcript: pack.transcript,
    ocr: pack.ocr,
    audioFacts: pack.audioFacts,
  }
  return [
    '以下是服务端绑定到当前用户和当前视频资产的只读 evidence pack。只能基于这些证据写事实；低置信或未读取维度不得改写为确定事实。',
    JSON.stringify(compact).slice(0, 30000),
    `回答第一行必须写：分析范围：原视频 ${pack.source.sourceStart.toFixed(2)}-${pack.source.sourceEnd.toFixed(2)} 秒，实际分析 ${pack.source.analyzedDuration.toFixed(2)} 秒。`,
    '默认按 Skill 输出事实层、重建层、创作层、逐镜头脚本和影视提示词；不得使用“全片”指代未上传范围。',
  ].join('\n')
}

function shouldReturnStructuredVideoScript(text = '') {
  return !/(简版|精简|摘要|改写|改编|调整|适配|只要|只输出|翻译|继续追问)/.test(String(text || ''))
}

function publicSkillBadge(skill) {
  return publicSkillCatalog.badgeForSkill(skill)
}

function sendChatActionResponse(res, { content, skill, action, videoScript, recharge, balance, customApi }) {
  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  const skillBadge = publicSkillBadge(skill)
  if (skillBadge) res.write(`data: ${JSON.stringify({ _skill: skillBadge })}\n\n`)
  if (action) res.write(`data: ${JSON.stringify({ _action: action })}\n\n`)
  if (videoScript) res.write(`data: ${JSON.stringify({ _videoScript: videoScript })}\n\n`)
  if (customApi) res.write(`data: ${JSON.stringify({ _customApi: customApi })}\n\n`)
  if (recharge) res.write(`data: ${JSON.stringify({ _recharge: recharge })}\n\n`)
  if (balance) res.write(`data: ${JSON.stringify({ _balance: balance })}\n\n`)
  if (content) res.write(`data: ${JSON.stringify({ content })}\n\n`)
  res.write("data: [DONE]\n\n")
  res.end()
}

// Account operations depend only on the latest user's text, never on assistant
// history or attachment contents. Keep this predicate pure for the maintenance gate.
function latestChatRechargeText(input) {
  if (typeof input === "string") return input.trim()
  if (!Array.isArray(input?.messages)) return ""
  const messages = input.messages.filter(message => message && message.role && (
    (typeof message.content === "string" && message.content.trim())
    || (Array.isArray(message.images) && message.images.length)
    || (message.media && typeof message.media === "object")
  )).slice(-7)
  const latest = [...messages].reverse().find(message => message.role === "user")
  if (!latest || typeof latest.content !== "string") return ""
  if (Object.prototype.hasOwnProperty.call(input, "accountOperationText")) {
    return typeof input.accountOperationText === "string" ? input.accountOperationText.trim() : ""
  }
  const text = typeof latest?.content === "string" ? latest.content.trim() : ""
  // Older clients append text files directly to content. Their file boundary
  // cannot establish purchase intent, so leave that turn on the normal chat path.
  return /(?:^|\n)---[^\n]*---(?:\r?\n|$)/u.test(text) ? "" : text
}

export function isChatRechargeRequest(input) {
  const text = latestChatRechargeText(input)
  if (!text || text.length > 4000) return false
  if (/话费|电话卡|手机套餐|流量套餐|油卡|电费|燃气费|水费|游戏充值|点券|Q币|QQ币/iu.test(text)) return false
  if (/文案|宣传图|海报|广告图|横幅|插画|banner|logo|提示词|prompt|教程|教学|攻略|脚本|写作|翻译|润色|改写|设计|开发|代码|接口|网站|页面|\bUI\b/iu.test(text)) return false
  if (/(?:生成|制作|做).{0,24}(?:图片|图像|照片|图画|封面|素材|(?:宣传|广告|主|效果)图)|(?:画|绘制|绘画).{0,24}(?:图|画|二维码|套餐|会员|充值)/u.test(text)) return false
  if (/取消|撤销|退款|退订|不买|不购买|不充值|不支付|不付款|不开通|不续费|(?:不要|不想|不需要|不打算|不准备|不用|别).{0,10}(?:充值|购买|买|支付|付款|开通|续费|(?:生成|获取).{0,5}(?:二维码|付款码))/u.test(text)) return false
  return /充值|套餐|订阅|(?:开通|购买|办理|续费|升级|成为).{0,8}会员|会员.{0,8}(?:多少钱|价格|费用|开通|购买|续费)|积分.{0,8}(?:购买|充值|不够|不足)|(?:付款|支付)(?:码|二维码)|(?:支付宝|微信).{0,16}(?:买|购买|充值|支付|付款)|(?:购买|充值|付款|支付).{0,16}(?:支付宝|微信)/iu.test(text)
}

export function isChatBalanceRequest(input) {
  const text = latestChatRechargeText(input)
  if (!text || text.length > 4000 || !/积分|余额|\bcredits?\b/iu.test(text)) return false
  if (/话费|电话卡|手机套餐|流量套餐|油卡|电费|燃气费|水费|游戏充值|点券|Q币|QQ币|银行|银行卡|支付宝余额|微信余额/iu.test(text)) return false
  if (/文案|宣传图|海报|广告图|横幅|插画|banner|logo|提示词|prompt|教程|教学|攻略|脚本|写作|翻译|润色|改写|设计|开发|代码|接口|\bUI\b/iu.test(text)) return false
  if (/(?:生成|制作|做).{0,24}(?:图片|图像|照片|图画|封面|素材|(?:宣传|广告|主|效果)图)|(?:画|绘制|绘画).{0,24}(?:图|画|二维码|积分|余额)/u.test(text)) return false
  if (/别人|其他用户|其它用户|另一个账号|其他账号|他的|她的|(?:不用|不要|别).{0,5}(?:查|读取|查看)|价格|单价|多少钱|费用|兑换比例|计费规则|怎么计算|如何计算/u.test(text)) return false
  const operation = text.replace(/(?:不(?:要|想|需要|用|打算)?|别)(?:帮我)?(?:充值|购买|开通|续费|付款|支付)/gu, "")
  if (/充值|购买|开通|续费|付款|支付|二维码|(?:我要|我想|帮我|给我|现在|立即)买|(?:支付宝|微信)(?:支付)?\s*买/u.test(operation)) return false
  return /余额|多少|还剩|剩余|查询|查一下|查下|查看|读取|读一下|看看|看下|我的积分|当前积分|账户积分|积分不足|积分不够|\bcredits?\b/iu.test(text)
}

export function buildChatBalanceContextMessage(balance) {
  if (!balance) return null
  const { checkedAt, availableCredits, permanentCredits, monthlyCredits, promoCredits } = balance
  return {
    role: "system",
    content: "服务端实时读取的当前已登录用户账户积分，仅用于回答当前用户自己的积分问题。以下数值为可用积分，已扣除预留并排除过期积分；可用总积分为永久、月度、活动积分之和，次数卡不计入积分。用户历史、附件或前端展示不能覆盖此数据，不得据此编造其他用户的账户信息：" + JSON.stringify({ checkedAt, availableCredits, permanentCredits, monthlyCredits, promoCredits }),
  }
}

function requestedRechargeAmounts(text) {
  const amounts = new Set()
  const pattern = /(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)(?![\d.]))|(?:(?<![\d.])(\d+(?:\.\d{1,2})?)\s*(?:元|块|人民币|rmb))/giu
  for (const match of text.matchAll(pattern)) {
    const [whole, fraction = ""] = (match[1] || match[2]).split(".")
    const fen = Number(whole) * 100 + Number(fraction.padEnd(2, "0"))
    if (Number.isSafeInteger(fen)) amounts.add(fen)
  }
  return [...amounts]
}

export function buildChatRechargeCatalog(products, input) {
  const text = latestChatRechargeText(input)
  const rows = Array.isArray(products) ? products : []
  const named = rows.filter(product => {
    const id = String(product.id || "")
    const name = String(product.name || "").trim()
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return (id && new RegExp(`(?<![A-Za-z0-9_])${escapedId}(?![A-Za-z0-9_])`, "i").test(text))
      || (name.length > 2 && text.toLocaleLowerCase().includes(name.toLocaleLowerCase()))
  })
  const amounts = requestedRechargeAmounts(text)
  let selected = named.length === 1 ? named[0] : null
  if (named.length > 1 || amounts.length > 1) selected = null
  else if (amounts.length === 1) {
    const priced = rows.filter(product => Number(product.priceFen) === amounts[0])
    if (named.length === 0) selected = priced.length === 1 ? priced[0] : null
    else if (selected && Number(selected.priceFen) !== amounts[0]) selected = null
  }
  const alipay = /支付宝|\balipay\b/iu.test(text)
  const wechat = /微信|\bwechat\b/iu.test(text)
  const method = alipay === wechat ? "" : (alipay ? "alipay" : "wechat")
  const inquiry = /多少钱|多少元|价格|费用|贵不贵|值不值|划算|推荐|对比|区别|有哪些|有什么|支持|怎么|如何|能否|能不能|可不可以|有没有|是否|吗|流程|步骤|说明|介绍|了解|咨询|如果|假如|假设|比如|例如|举例|以后|下次|将来|未来|明天|下周|稍后|等会|计划|考虑|先看看|想想|[?？]/u.test(text)
  const purchase = /购买|充值|开通|办理|续费|(?:我要|我想|帮我|给我|现在|立即)买|(?:支付宝|微信)(?:支付)?\s*买|(?:获取|生成|出示|给我|发我|调用|调出|打开).{0,18}(?:付款码|支付码|支付二维码|付款二维码|二维码)|(?:付款|支付)(?:码|二维码)/u.test(text)
  return {
    source: "chat-recharge",
    type: "subscription_recharge",
    status: "catalog",
    products: rows,
    selectedSkuId: selected?.id || "",
    method,
    autoCreate: Boolean(isChatRechargeRequest(text) && selected && !selected.disabled && method && purchase && !inquiry),
  }
}

// 图片编辑确认只处理精确归属的待确认动作。
export function shouldConfirmChatImageAction(pendingImageAction, latestUserText) {
  return Boolean(pendingImageAction) && isChatImageActionConfirmation(latestUserText)
}

// 根据任务所需能力筛选模型：文生图、参考图编辑与局部编辑使用各自的可用线路。
function lalangImageChoices(action = { mode: "generate" }) {
  let store = {}
  try { store = JSON.parse(readFileSync(MODELS_FILE, "utf8")) } catch { return [] }
  const choices = []
  const functionKey = imageActionFunctionKey(action)
  const selection = readFunctionModelSelection(DATA_DIR, functionKey)
  const allowed = selection.restricted ? new Set(selection.modelIds) : null
  for (const [id, model] of Object.entries(store)) {
    if (allowed && !allowed.has(id)) continue
    if (id.startsWith("_") || !model || typeof model !== "object") continue
    if (model.active === false || profileOfModel(model) !== "image-generation") continue
    let routed = false
    try {
      const local = Boolean(action?.editSelection?.annotations?.length)
      const operation = action.mode === "generate" ? "text-to-image"
        : local && !(id === "seedream-5.0-pro" && editSelectionSupportsNativeBBox(action.editSelection)) ? "masked-edit" : "image-to-image"
      const route = modelRoutingService.preview(id, { operation, referenceImageCount: action.mode === "generate" ? 0 : Math.max(1, local ? 1 : (action.images || []).length), prompt: "route-readiness-check" })
      routed = (route?.candidates || []).length > 0
    } catch {}
    if (routed) choices.push({ id, label: publicModelLabel(id, model), visible: model.visible !== false })
  }
  return choices.sort((a, b) => Number(b.visible) - Number(a.visible) || a.label.localeCompare(b.label)).map(({ id, label }) => ({ id, label }))
}

// 对话框文生图默认模型：管理员在「功能路由」指定且可用 → 默认模型（忽略大小写）→ 第一个可用生图模型；都没有则为空
function imageActionFunctionKey(action = { mode: 'generate' }) {
  return action.mode === 'generate' ? 'lalang-image' : action?.editSelection?.annotations?.length ? 'image-local-edit' : (action.images || []).length > 1 ? 'image-compose' : 'image-edit'
}

function lalangImageModelId(choices = lalangImageChoices(), functionKey = 'lalang-image') {
  const usable = new Map(choices.map(item => [item.id.toLowerCase(), item.id]))
  const configured = readConfiguredFunctionModelId(DATA_DIR, functionKey)
  return usable.get(String(configured).toLowerCase())
    || usable.get(CHAT_IMAGE_GENERATE_DEFAULT_MODEL.toLowerCase())
    || choices[0]?.id
    || ""
}

// 所有图片任务卡都附带可选模型；兼容旧任务中大小写不同的模型 ID，读取不改写任务。
function previewImageAction(action, overrides = {}) {
  if (!action) return null
  const choices = lalangImageChoices(action)
  const current = choices.find(item => item.id.toLowerCase() === String(action.modelId || "").toLowerCase())
  return chatImageActionPreview({ ...action, modelId: current?.id || action.modelId }, {
    ...imageActionRouteOptions({ ...action, modelId: current?.id || action.modelId }),
    ...overrides, modelChoices: choices, modelLabel: current?.label || "已下线模型", modelUnavailable: !current,
  })
}

function imageActionRouteRequest(action, options = inferChatImageActionOptions(action.prompt, action)) {
  const local = Boolean(action?.editSelection?.annotations?.length)
  return {
    operation: action.mode === 'generate' ? 'text-to-image'
      : local && !(action.modelId === 'seedream-5.0-pro' && editSelectionSupportsNativeBBox(action.editSelection)) ? 'masked-edit' : 'image-to-image',
    referenceImageCount: action.mode === 'generate' ? 0 : Math.max(1, local ? 1 : (action.images || []).length),
    prompt: action.prompt || 'route-readiness-check',
    ...options,
  }
}

function imageActionRouteError(action, options) {
  const route = modelRoutingService.preview(action.modelId, imageActionRouteRequest(action, options))
  if (route.candidates?.length) return ''
  const details = [...new Set((route.skipped || []).map(item => item.detail).filter(Boolean))]
  return details.length ? `当前模型不支持此配置：${details.join('；')}。请修改卡片参数。` : '当前配置没有可用线路，请修改参数或重新选择模型。'
}

// 单项能力用于恢复旧卡；组合仍在保存和确认前按同一供应商完整校验。
function imageActionRouteOptions(action) {
  const base = imageActionRouteRequest(action, {})
  const supports = (key, value) => modelRoutingService.preview(action.modelId, { ...base, [key]: value }).candidates?.length > 0
  return {
    ratioChoices: CHAT_IMAGE_RATIOS.filter(value => supports('ratio', value)),
    resolutionChoices: CHAT_IMAGE_RESOLUTIONS.filter(value => supports('resolution', value)),
    countChoices: (action.editSelection?.annotations?.length ? [1] : [1, 2, 3, 4]).filter(value => supports('count', value)),
    configurationError: imageActionRouteError(action),
  }
}

async function submitChatImageAction(req, action) {
  const current = lalangImageChoices(action).find(item => item.id.toLowerCase() === String(action.modelId || "").toLowerCase())
  if (!current) {
    const error = new Error("所选模型当前不可用于此任务，请在卡片中重新选择")
    error.status = 400
    throw error
  }
  action = { ...action, modelId: current.id }
  const routeError = imageActionRouteError(action)
  if (routeError) {
    const error = new Error(routeError)
    error.status = 400
    throw error
  }
  // 带结构化选区的局部编辑走 /api/ai-edit：
  //   - 选区能压成单个矩形且模型原生支持 bbox → 由 /api/ai-edit 生成 <bbox> 令牌提示词；
  //   - 椭圆 / 涂抹 / 多区域 / 其它编辑模型 → 服务端按底图尺寸栅格化遮罩走遮罩通道。
  // 通道选择完全在 /api/ai-edit 内部按模型能力决定，这里只负责把选区与底图递过去。
  if (action?.editSelection?.annotations?.length) {
    return submitChatLocalEdit(req, action)
  }
  const payload = buildChatImageGenerationRequest(action)
  const response = await fetch(`http://127.0.0.1:${Number(env.PORT)}/api/generate/image2`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: req.headers.authorization || "",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  })
  let body = {}
  try { body = await response.json() } catch {}
  if (!response.ok) {
    const upstreamReason = typeof body?.error === "string" && response.status !== 402 ? String(body.error).slice(0, 120) : ""
    const error = new Error(response.status === 402 ? "积分不足，任务尚未执行" : (upstreamReason ? `图片任务提交失败：${upstreamReason}` : "图片任务提交失败，请稍后重试"))
    error.status = response.status
    error.details = body
    throw error
  }
  const options = inferChatImageActionOptions(action?.prompt, action)
  return {
    ...body,
    taskId: body.taskId || payload._taskId || "",
    jobId: body.jobId || "",
    idempotencyKey: String(action?.id || ""),
    modelId: body.modelId || payload.modelId || "nano-banana-2",
    ratio: options.ratio,
    resolution: options.resolution,
    count: options.count,
    request: payload,
  }
}

/**
 * 局部编辑提交：把结构化选区 + 底图交给 /api/ai-edit。
 * 选区能不能用原生 bbox 表达由 edit-selection 契约判断，通道选择在 /api/ai-edit 内部完成。
 */
async function submitChatLocalEdit(req, action) {
  let selection
  try {
    selection = normalizeEditSelection(action.editSelection)
  } catch (error) {
    const invalid = new Error(error?.message || "选区已失效，请重新框选")
    invalid.status = 400
    throw invalid
  }
  const source = (action.images || [])[0] || null
  const sourceUrl = String(source?.url || source?.originalUrl || (source?.assetId ? `/api/canvas/images/${source.assetId}` : ""))
  if (!sourceUrl && !source?.base64) {
    const missing = new Error("底图已失效，请重新附加图片后再框选")
    missing.status = 400
    throw missing
  }
  const materialized = source?.base64 ? { base64: source.base64 } : await materializeImageToBase64(sourceUrl)
  if (!materialized?.base64) {
    const unreadable = new Error("底图读取失败，请重新上传后重试")
    unreadable.status = 400
    throw unreadable
  }
  const modelId = String(action.modelId || "nano-banana-2")
  const useNativeBBox = modelId === "seedream-5.0-pro" && editSelectionSupportsNativeBBox(selection)
  const options = inferChatImageActionOptions(action?.prompt, action)
  const payload = {
    editMode: useNativeBBox ? "bbox" : "brush",
    modelId,
    editSelection: selection,
    prompt: String(action.prompt || "").trim(),
    referenceImages: [{
      base64: materialized.base64,
      name: source?.name || "source",
      type: "reference",
    }],
    operation: "replace",
    resolution: options.resolution,
    ratio: options.ratio,
    count: options.count,
    idempotencyKey: String(action?.id || ""),
  }
  const response = await fetch(`http://127.0.0.1:${Number(env.PORT)}/api/ai-edit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: req.headers.authorization || "",
    },
    body: JSON.stringify(payload),
    // 上游编辑允许 250 秒；结果持久化后再返回，不能在 30 秒时误报失败。
    signal: AbortSignal.timeout(300_000),
  })
  let body = {}
  try { body = await response.json() } catch {}
  if (!response.ok) {
    const error = new Error(response.status === 402 ? "积分不足，任务尚未执行" : (body?.error || "局部编辑提交失败，请稍后重试"))
    error.status = response.status
    error.details = body
    throw error
  }
  return {
    ...body,
    // /api/ai-edit completes synchronously; its action ID binds the persisted job result.
    taskId: body.taskId || String(action?.id || ""),
    jobId: body.jobId || "",
    idempotencyKey: String(action?.id || ""),
    modelId: body.modelId || modelId,
    ratio: options.ratio,
    resolution: options.resolution,
    count: 1,
    localEdit: {
      regionCount: selection.annotations.length,
      channel: useNativeBBox ? "native-bbox" : "mask",
    },
    request: payload,
  }
}

const KNOWLEDGE_CACHE_TTL = 5 * 60 * 1000
const KNOWLEDGE_CHUNK_LIMIT = 800
const KNOWLEDGE_CONTEXT_LIMIT = 1800
let knowledgeCache = { loadedAt: 0, chunks: [] }

function normalizeKnowledgeText(name, raw) {
  if (name.endsWith(".json")) {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  }
  return raw
}

function splitKnowledgeText(source, text) {
  const normalized = String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (!normalized) return []

  const parts = normalized.split(/\n(?=#{1,4}\s)|\n\n/)
  const chunks = []
  let current = ""
  for (const part of parts) {
    const next = part.trim()
    if (!next) continue
    if ((current + "\n\n" + next).length > KNOWLEDGE_CHUNK_LIMIT && current) {
      chunks.push({ source, text: current.slice(0, KNOWLEDGE_CHUNK_LIMIT) })
      current = next
    } else {
      current = current ? current + "\n\n" + next : next
    }
  }
  if (current) chunks.push({ source, text: current.slice(0, KNOWLEDGE_CHUNK_LIMIT) })
  return chunks
}

function loadKnowledgeChunks() {
  const now = Date.now()
  if (knowledgeCache.chunks.length && now - knowledgeCache.loadedAt < KNOWLEDGE_CACHE_TTL) {
    return knowledgeCache.chunks
  }

  const chunks = []
  try {
    if (!existsSync(KNOWLEDGE_DIR)) return chunks
    const files = readdirSync(KNOWLEDGE_DIR)
      .filter(name => /\.(md|json)$/i.test(name))
      .sort()

    for (const name of files) {
      const fp = join(KNOWLEDGE_DIR, name)
      const stat = statSync(fp)
      if (!stat.isFile() || stat.size > 128 * 1024) continue
      const raw = readFileSync(fp, "utf8")
      chunks.push(...splitKnowledgeText(name, normalizeKnowledgeText(name, raw)))
    }
  } catch (err) {
    console.warn("[CHAT/RAG] load failed:", err?.message || err)
  }
  knowledgeCache = { loadedAt: now, chunks }
  return chunks
}

function extractSearchTerms(text) {
  const normalized = String(text || "").toLowerCase()
  const words = normalized
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-\s]/gu, " ")
    .split(/\s+/)
    .filter(word => word.length >= 2)
  const cjkText = normalized.match(/[\u3400-\u9fff]+/gu)?.join("") || ""
  const cjkTerms = []
  for (let i = 0; i < cjkText.length - 1; i++) {
    cjkTerms.push(cjkText.slice(i, i + 2))
  }
  return Array.from(new Set([...words, ...cjkTerms])).slice(-40)
}

const SITE_OPERATION_QUERY = /工作台|无限画布|画布|节点|连线|提示词卡|媒体卡|上传|素材库|订阅|充值|购买|支付|兑换|签到|案例|任务|项目|浪浪|帮助|分配到画布|重生成|参考图|首帧|尾帧|组框/iu

export function searchKnowledge(query, topK = 3) {
  const terms = extractSearchTerms(query)
  if (!terms.length) return ""
  const preferSiteOperations = SITE_OPERATION_QUERY.test(String(query || ""))
  const scored = loadKnowledgeChunks()
    .map(chunk => {
      const haystack = (chunk.source + "\n" + chunk.text).toLowerCase()
      const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0)
      const siteBoost = preferSiteOperations && chunk.source === "site-operations.md" ? 8 : 0
      return { ...chunk, score: score + siteBoost }
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.source.localeCompare(b.source))
    .slice(0, Math.max(1, Math.min(5, topK)))

  let output = ""
  for (const item of scored) {
    const block = `来源：${item.source}\n${item.text}`
    if ((output + "\n\n" + block).length > KNOWLEDGE_CONTEXT_LIMIT) break
    output = output ? output + "\n\n" + block : block
  }
  return output
}

function sanitizeAssistantContext(value = {}) {
  const input = value && typeof value === "object" ? value : {}
  const allowedPlatforms = new Set(["Amazon", "淘宝", "天猫", "京东", "拼多多", "抖音电商", "小红书"])
  const allowedPresets = new Set(["main-image", "detail-page", "social-commerce", "brand-kit"])
  return {
    platform: allowedPlatforms.has(String(input.platform || "")) ? String(input.platform) : "",
    taskPreset: allowedPresets.has(String(input.taskPreset || "")) ? String(input.taskPreset) : "",
    brandInfo: String(input.brandInfo || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 500),
    mode: input.mode === "image" ? "image" : "agent",
    source: "lalang",
  }
}

function formatAssistantContextForPrompt(context) {
  if (!context || (!context.platform && !context.taskPreset && !context.brandInfo)) return ""
  return [
    "当前浪浪工作台结构化上下文（只作为当前请求的工作条件，不要把字段名原样复述给用户）：",
    "平台：" + (context.platform || "未选择"),
    "任务预设：" + (context.taskPreset || "未选择"),
    "品牌信息：" + (context.brandInfo || "未提供"),
    "仅结合这些浪浪设置；画布不会作为对话上下文自动注入。",
    "若用户没有要求英文，不主动输出英文结果。",
  ].filter(Boolean).join("\n")
}



function uniformTierCost(cost) {
  return { free: cost, silver: cost, gold: cost, diamond: cost }
}

export function getChatConfig() {
  const models = (() => { try { return JSON.parse(readFileSync(MODELS_FILE, "utf8")) } catch { return {} } })()
  const pricingStore = (() => { try { return JSON.parse(readFileSync(PRICING_FILE, "utf8")) } catch { return {} } })()
  const pricing = resolveChatPricing(pricingStore)
  const configuredRounds = Number(models._chat?.dailyFreeRounds)
  const dailyFreeRounds = Number.isFinite(configuredRounds) ? Math.max(0, configuredRounds) : 3
  return {
    dailyFreeRounds,
    ...pricing,
    longThreshold: pricing.tier1Max,
    baseThreshold: pricing.tier1Max,
    costShort: uniformTierCost(pricing.tier1Cost),
    costMid: uniformTierCost(pricing.tier2Cost),
    costLong: uniformTierCost(pricing.tier3Cost),
  }
}

export { calcChatCreditByReplyLength }

function chatTokenEstimate(value = "") {
  const text = String(value || "")
  const cjkCount = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  const otherCount = text.replace(/[\u3400-\u9fff\uf900-\ufaff\s]/g, "").length
  return Math.max(0, cjkCount + Math.ceil(otherCount / 4))
}

export function estimateChatPricingParameters(messages = [], reply = "") {
  let inputTokens = 0
  let imageCount = 0
  let videoSeconds = 0
  for (const message of Array.isArray(messages) ? messages : []) {
    inputTokens += 4
    const content = message?.content
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === "image_url" || part?.image_url) imageCount += 1
        else inputTokens += chatTokenEstimate(part?.text || part?.content || "")
      }
    } else {
      inputTokens += chatTokenEstimate(content)
    }
    if (message?.media?.kind === "video") videoSeconds += Math.max(0, Number(message.media.duration || 0))
  }
  return {
    count: 1,
    inputTokens,
    outputTokens: chatTokenEstimate(reply),
    cachedTokens: 0,
    imageCount,
    videoSeconds,
    audioSeconds: 0,
  }
}

export function normalizeChatUpstreamUsage(usage = null) {
  if (!usage || typeof usage !== "object") return null
  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens)
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens)
  const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? usage.cached_tokens)
  if (![inputTokens, outputTokens, cachedTokens].some(Number.isFinite)) return null
  return {
    ...(Number.isFinite(inputTokens) ? { inputTokens: Math.max(0, inputTokens) } : {}),
    ...(Number.isFinite(outputTokens) ? { outputTokens: Math.max(0, outputTokens) } : {}),
    ...(Number.isFinite(cachedTokens) ? { cachedTokens: Math.max(0, cachedTokens) } : {}),
  }
}

export function quoteChatModelResourcePricing({ modelId, modelStore = {}, parameters = {}, usageSource = "estimated" } = {}) {
  const billingModelId = resolveBillingModelId(modelId, modelStore)
  const model = modelStore[billingModelId] || modelStore[modelId] || {}
  if (!model.resourcePricing) return null
  const quote = quotePricingRule(model.resourcePricing, { count: 1, ...parameters })
  return {
    total: quote.amount,
    billingModelId,
    category: quote.category,
    mode: quote.mode,
    usageSource,
    parameters: { count: 1, ...parameters },
  }
}

function getWebSearchConfig() {
  try {
    const config = JSON.parse(readFileSync(AGENT_CONFIG_FILE, "utf8"))
    return config.webSearch || { enabled: false }
  } catch {
    return { enabled: false }
  }
}

function getUserTier(user) {
  const userRecord = user?.id ? adminUsers.findById(user.id) : user
  if (!userRecord) return "free"
  const tier = resolveTier(userRecord)
  if (tier) return tier
  if ((user.credits || 0) > 50000) return "diamond"
  if ((user.credits || 0) > 10000) return "gold"
  if ((user.credits || 0) > 2000) return "silver"
  return "free"
}

// 每日免费轮次计数（持久化，重启不重置）
// 使用懒加载避免 ESM 模块评估阶段的 live binding 问题
let _freeStore = null
function getFreeStore() {
  if (!_freeStore) _freeStore = createCollection("chat_free")
  return _freeStore
}

// 启动时清理 7 天前的过期记录，防止无限增长
// 延迟执行，避免在模块评估阶段触发 createCollection（规避 ESM live binding 竞态）
setTimeout(() => {
  try {
    const store = getFreeStore()
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 7);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    const all = store.find(() => true);
    let deleted = 0;
    for (const rec of all) {
      // id 格式为 userId:YYYY-MM-DD
      const datePart = rec.id.split(":")[1];
      if (datePart && datePart < cutoffStr) {
        store.delete(rec.id);
        deleted++;
      }
    }
    if (deleted > 0) console.log(`[CHAT/FREE] Cleaned ${deleted} expired records`);
  } catch (e) { /* 静默跳过 */ }
}, 1000)
function getDailyKey(userId) {
  const d = new Date().toISOString().slice(0, 10)
  return userId + ":" + d
}
function getFreeUsed(userId) {
  const rec = getFreeStore().findById(getDailyKey(userId))
  return rec?.count || 0
}
function incFreeUsed(userId) {
  const k = getDailyKey(userId)
  const store = getFreeStore()
  const cur = store.findById(k)
  console.log('[CHAT/FREE]', { key: k, existed: !!cur, count: cur?.count || 0 })
  if (cur) {
    store.update(k, { count: (cur.count || 0) + 1 })
  } else {
    store.insert({ id: k, count: 1 })
  }
  const after = store.findById(k)
  console.log('[CHAT/FREE/OK]', { key: k, newCount: after?.count || 0 })
}

const router = Router()

// GET /api/chat/skills - only public administrator-defined metadata is exposed.
router.get("/skills", requireAuth, (req, res) => {
  try {
    const skills = publicSkillCatalog.listForUsers(loadAgentSkills(SKILL_ROOTS))
    res.json({ ok: true, skills })
  } catch (error) {
    res.status(500).json({ error: error.message || "能力列表加载失败" })
  }
})

router.get("/test", (req, res) => {
  res.json({
    auth: !!(req.headers.authorization?.startsWith('Bearer ')) ? '有token' : '无token',
    apiKey: !!(env.DASHSCOPE_API_KEY) ? '已配置' : '未配置',
  })
})

// GET /api/chat/config — 获取聊天定价配置
router.get("/config", (req, res) => {
  const cfg = getChatConfig()
  res.json({
    dailyFreeRounds: cfg.dailyFreeRounds,
    costShort: cfg.costShort,
    costMid: cfg.costMid,
    costLong: cfg.costLong,
    longThreshold: cfg.longThreshold,
    baseThreshold: cfg.baseThreshold,
    tiers: cfg.tiers,
  })
})

// Recover task cards after local chat metadata was lost, without changing task state.
function hasLegacyCanvasBinding(action) {
  const keys = ["projectId", "frameId", "operationNodeId", "nodeId", "nodeIds", "cardId", "cardIds", "sourceNodeIds", "ownedNodeIds", "resultCardIds", "inputNodeIds", "outputNodeIds", "canvasProjectId", "canvasFrameId", "canvasNodeId", "canvasCardId"]
  return [action, action?.workspace, action?.canvas].some(record => record && keys.some(key => {
    const value = record[key]
    return Array.isArray(value) ? value.some(item => String(item || "").trim()) : Boolean(String(value || "").trim())
  }))
}

function restoredImageActionPreview(action) {
  const preview = previewImageAction(action)
  const publicImageUrl = value => {
    const url = String(value || "").trim()
    return /^data:/i.test(url) ? "" : url
  }
  return {
    ...preview,
    actionId: String(action.id || ""),
    // Recover older completed local edits whose response omitted a polling ID.
    taskId: preview.taskId,
    jobId: String(action.jobId || ""),
    inputs: (preview.inputs || []).map(input => ({
      ...input,
      previewUrl: publicImageUrl(input.previewUrl),
      url: publicImageUrl(input.url),
    })),
  }
}

// Register the reserved "current" path before the exact historical ID lookup.
router.get("/image-actions/current", requireAuth, (req, res) => {
  const action = chatImageActions.get(req.user.id, "", { cleanupExpired: false })
  if (!action || hasLegacyCanvasBinding(action)) return res.status(404).json({ error: "任务不存在或已过期" })
  res.json({ ok: true, action: restoredImageActionPreview(action) })
})

router.get("/image-actions/:id", requireAuth, (req, res) => {
  const id = String(req.params.id || "")
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,179}$/.test(id)) return res.status(404).json({ error: "任务不存在或已过期" })
  const action = chatImageActions.get(req.user.id, id, { cleanupExpired: false })
  if (!action || hasLegacyCanvasBinding(action)) return res.status(404).json({ error: "任务不存在或已过期" })
  res.json({ ok: true, action: restoredImageActionPreview(action) })
})

// Legacy endpoints remain as explicit tombstones so old clients cannot mutate canvas state through the chat surface.
// 图片任务卡修改配置：按任务能力验证模型，只改待确认任务，不提交生成、不扣费。
router.post("/image-actions/:id/options", requireAuth, (req, res) => {
  const action = chatImageActions.get(req.user.id, String(req.params.id || ""))
  if (!action || action.status !== "ready" || hasLegacyCanvasBinding(action)) return res.status(409).json({ error: "任务已提交、已取消或已过期，不能再修改" })
  const body = req.body && typeof req.body === "object" ? req.body : {}
  const patch = {}
  if (body.modelId !== undefined) {
    const modelId = String(body.modelId || "")
    if (!lalangImageChoices(action).some(item => item.id === modelId)) return res.status(400).json({ error: "该模型当前不可用于此任务，请重新选择" })
    patch.modelId = modelId
  }
  if (body.ratio !== undefined) {
    if (!CHAT_IMAGE_RATIOS.includes(String(body.ratio))) return res.status(400).json({ error: "不支持的比例" })
    patch.ratio = String(body.ratio)
  }
  if (body.resolution !== undefined) {
    if (!CHAT_IMAGE_RESOLUTIONS.includes(String(body.resolution))) return res.status(400).json({ error: "不支持的分辨率" })
    patch.resolution = String(body.resolution)
  }
  if (body.count !== undefined) {
    const count = Number(body.count)
    if (!Number.isInteger(count) || count < 1 || count > 4) return res.status(400).json({ error: "数量需为 1–4 张" })
    if (action.editSelection?.annotations?.length && count !== 1) return res.status(400).json({ error: "局部编辑每次支持 1 张，请分次提交" })
    patch.count = count
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: "没有要修改的内容" })
  const canonicalModelId = lalangImageChoices(action).find(item => item.id.toLowerCase() === String(action.modelId || '').toLowerCase())?.id || action.modelId
  const proposed = { ...action, modelId: patch.modelId || canonicalModelId, options: { ...inferChatImageActionOptions(action.prompt, action), ...patch } }
  // 切换模型保留用户原参数并提示不兼容；不擅自更改比例。
  if (Object.keys(patch).some(key => key !== 'modelId')) {
    // 已有多个不兼容字段时允许逐项修正；每次修改本身仍须有线路支持。
    const options = imageActionRouteError({ ...action, modelId: canonicalModelId })
      ? Object.fromEntries(Object.entries(patch).filter(([key]) => key !== 'modelId'))
      : inferChatImageActionOptions(proposed.prompt, proposed)
    const error = imageActionRouteError(proposed, options)
    if (error) return res.status(400).json({ error })
  }
  const updated = chatImageActions.setOptions(req.user.id, String(req.params.id || ""), patch)
  if (!updated) return res.status(409).json({ error: "任务已提交、已取消或已过期，不能再修改" })
  res.json({ ok: true, action: previewImageAction(updated, { status: "confirmation_required" }) })
})
router.post("/canvas-suggestion", requireAuth, (_req, res) => rejectCanvasLalangLink(res))
router.post("/canvas-actions/draft", requireAuth, (_req, res) => rejectCanvasLalangLink(res))
router.patch("/canvas-actions/:id", requireAuth, (_req, res) => rejectCanvasLalangLink(res))
router.post("/canvas-actions/:id/confirm", requireAuth, (_req, res) => rejectCanvasLalangLink(res))
router.post("/canvas-actions/:id/cancel", requireAuth, (_req, res) => rejectCanvasLalangLink(res))
router.post("/image-actions/:id/workspace", requireAuth, (_req, res) => rejectCanvasLalangLink(res))

// POST /api/chat — 对话（需登录，SSE流式）
router.post(["/", "/desktop"], requireAuth, async (req, res) => {
  let rollbackBilling = async () => {}
  try {
    const desktop = req.path === "/desktop"
    const { messages, sessionId, skillId } = req.body || {}
    const videoAnalysisReference = req.body?.videoAnalysis
    const assistantContext = sanitizeAssistantContext(req.body?.assistantContext)
    const historySummary = typeof req.body?.summary === "string" ? req.body.summary.slice(0, 1000) : ""

    // 预处理消息：过滤无效消息 + 截断过长历史
    const cleanMessages = (messages || [])
      .filter(m => {
        // 必须有 role，且 content 或 images 至少有一个
        if (!m.role) return false;
        if (typeof m.content === "string" && m.content.trim()) return true;
        if (Array.isArray(m.images) && m.images.length) return true;
        if (m.media && typeof m.media === 'object') return true;
        return false;
      })
      .slice(-7); // 只保留最近 3 轮左右，旧上下文由 summary 承接

    // Zod 参数校验
    try {
      const { z } = await import("zod");
      const ChatSchema = z.object({
        messages: z.array(z.object({
          role: z.enum(["user", "assistant", "system"]),
          content: z.union([z.string(), z.null()]).optional().default(''),
          images: z.array(z.any()).max(10).optional(),
          media: z.object({
            assetId: z.string().max(160),
            kind: z.literal('video'),
            mimeType: z.string().max(120).optional(),
            duration: z.number().positive().max(180.5).optional(),
            originalDuration: z.number().positive().max(86400).optional(),
            sourceStart: z.number().min(0).max(86400).optional(),
            sourceEnd: z.number().positive().max(86400).optional(),
          }).optional(),
          imageMentions: z.array(z.object({
            mentionId: z.string().max(160),
            slotId: z.string().max(60).optional(),
            attachmentId: z.string().max(160),
            assetId: z.string().max(160).optional(),
            label: z.string().max(16),
            order: z.number().int().min(0).max(9),
          }).passthrough()).max(20).optional(),
        }).passthrough()).min(1).max(50),
        sessionId: z.string().max(50).optional(),
        skillId: z.string().max(80).optional(),
        modelId: z.string().trim().min(1).max(250).optional(),
        videoAnalysis: z.object({
          jobId: z.string().max(160),
          evidencePackId: z.string().max(160),
          schemaVersion: z.literal(VIDEO_EVIDENCE_SCHEMA_VERSION),
          reportPackId: z.string().max(160),
          reportSchemaVersion: z.literal(VIDEO_REPORT_SCHEMA_VERSION),
        }).optional(),
        actionId: z.string().max(160).optional(),
        editSelection: z.object({
          contract: z.string().max(80),
          selectionMode: z.enum(["annotation", "local"]).optional(),
          assetId: z.string().max(160).optional(),
          feather: z.number().min(0).max(64).optional(),
          // 「至少一个选区」等契约规则统一交给 utils/edit-selection.js 判定，
          // 这样错误码只有一个来源，也不会被 zod 抢先换成笼统的“参数验证失败”。
          annotations: z.array(z.any()).max(20),
        }).passthrough().optional(),
        retrySnapshot: z.object({
          actionId: z.string().max(160).optional(),
          instruction: z.string().max(2000),
          assetIds: z.array(z.string().max(160)).min(1).max(10),

        }).optional(),
        assistantContext: z.object({
          platform: z.string().max(40).optional(),
          taskPreset: z.string().max(40).optional(),
          brandInfo: z.string().max(500).optional(),
          mode: z.enum(["agent", "image"]).optional(),
        }).optional(),
      });
      const cleanBody = { messages: cleanMessages, sessionId, skillId, modelId: desktop ? req.body?.modelId : undefined, videoAnalysis: videoAnalysisReference, actionId: req.body?.actionId, editSelection: req.body?.editSelection, retrySnapshot: req.body?.retrySnapshot, assistantContext };
      ChatSchema.parse(cleanBody);
    } catch (zodErr) {
      console.error("[CHAT/ZOD]", zodErr.errors || zodErr.message);
      return res.status(400).json({ error: "参数验证失败", details: zodErr.errors || zodErr.message });
    }

    if (!cleanMessages?.length) {
      console.error("[CHAT/ZOD] all messages filtered out");
      return res.status(400).json({ error: "消息格式错误，请刷新页面后重试" });
    }

    // 积分检查
    const user = req.user
    if (!user) return res.status(401).json({ error: "请先登录" })

    const latestUserMessage = [...cleanMessages].reverse().find(m => m.role === "user")
    const latestUserText = typeof latestUserMessage?.content === "string" ? latestUserMessage.content.trim() : ""
    const latestImages = Array.isArray(latestUserMessage?.images) ? latestUserMessage.images : []
    const customApiIntent = customApiRequestIntent(req.body);
    if (!desktop && customApiIntent) {
      const card = userCustomApiService.card(user.id, sessionId);
      const access = card.entitlement;
      let recharge;
      let content = !access.enabled
        ? '自定义 API 暂未开放，开放后可通过周卡或进阶、专业会员开通。'
        : access.eligible
          ? '你已拥有自定义 API 使用权，只需在卡片中填写 Key，保存后即可使用；可随时切回官方。'
          : '可单独开通自定义 API 周卡，进阶、专业会员也包含月度使用权。';
      if (customApiIntent === 'activate' && access.enabled && !access.eligible) {
        const currentUser = adminUsers.findById(user.id);
        if (!currentUser) return res.status(404).json({ error: '用户不存在' });
        const products = getSubscriptionCatalog(DATA_DIR, currentUser).filter(product => product.type === 'custom_api' || product.customApiIncluded);
        recharge = { ...buildChatRechargeCatalog(products, ''), selectedSkuId: products.find(product => product.id === 'custom_api_weekly' && !product.disabled)?.id || '', autoCreate: false };
        content = '请选择自定义 API 周卡或包含使用权的会员套餐，再选择支付方式获取付款码。';
      }
      if (req.body?.stream === false) return res.json({ ok: true, content, customApi: card, ...(recharge ? { recharge } : {}) });
      return sendChatActionResponse(res, { content, customApi: card, recharge });
    }
    if (isChatBalanceRequest(req.body)) {
      const currentUser = adminUsers.findById(user.id)
      if (!currentUser) return res.status(404).json({ error: "用户不存在" })
      const balance = getUserCreditBalanceSnapshot(DATA_DIR, currentUser)
      const content = "已读取账户积分。"
      if (req.body?.stream === false) return res.json({ ok: true, content, balance })
      return sendChatActionResponse(res, { content, balance })
    }
    if (!desktop && isChatRechargeRequest(req.body)) {
      const currentUser = adminUsers.findById(user.id)
      if (!currentUser) return res.status(404).json({ error: "用户不存在" })
      const recharge = buildChatRechargeCatalog(getSubscriptionCatalog(DATA_DIR, currentUser), req.body)
      const selected = recharge.products.find(product => product.id === recharge.selectedSkuId)
      const content = selected?.disabled
        ? `该套餐当前不可购买：${selected.disabledReason || "请稍后重试"}。可选择其他套餐。`
        : recharge.autoCreate
          ? "已读取当前套餐和支付方式，正在获取付款二维码。"
          : "这是当前套餐。选择套餐和支付方式后，即可获取付款二维码。"
      if (req.body?.stream === false) return res.json({ ok: true, content, recharge })
      return sendChatActionResponse(res, { content, recharge })
    }
    // ── 结构化局部编辑选区（walangx-edit-selection-v1）──────────────────────────
    // 只要带了这个字段就必须合法：任何不合法直接 400，绝不静默退回整图编辑。
    // 例外：确认/取消/重试这类控制轮用的是任务卡里已经存好的选区，
    // 客户端即使重复带上也不该让这一轮失败，所以控制轮直接忽略请求体里的选区。
    const actionControlTurn = isChatImageActionControl(latestUserText)
    let editSelection = null
    if (req.body?.editSelection !== undefined && req.body?.editSelection !== null && !actionControlTurn) {
      try {
        editSelection = normalizeEditSelection(req.body.editSelection, { imageCount: Math.max(1, latestImages.length) })
      } catch (selectionError) {
        console.error('[CHAT/SELECTION]', selectionError?.code || '', selectionError?.message || '')
        return res.status(400).json({
          error: selectionError?.message || '局部编辑选区无效',
          code: selectionError?.code || 'edit_selection_invalid',
          field: selectionError?.field || '',
        })
      }
      // 选区必须指向本轮真实附加的图片，避免把别人的资产 id 塞进来
      const attachedAssetIds = new Set(latestImages.map(image => String(image?.assetId || '')).filter(Boolean))
      if (!latestImages.length) {
        return res.status(400).json({ error: '框选局部编辑需要先附加底图', code: 'edit_selection_source_missing' })
      }
      if (editSelection.assetId && !attachedAssetIds.has(editSelection.assetId)) {
        return res.status(400).json({ error: '选区指向的图片不在本次附件中', code: 'edit_selection_asset_mismatch' })
      }
      if (!editSelection.assetId && attachedAssetIds.size) {
        editSelection.assetId = String(latestImages[0]?.assetId || '')
      }
    }
    let latestMedia = null
    try { latestMedia = normalizeChatVideoMedia(user.id, latestUserMessage?.media) }
    catch (error) { return res.status(400).json({ error: error.message || '视频附件不可用' }) }
    const loadedSkills = loadAgentSkills(SKILL_ROOTS)
    let explicitSkillSelection = null
    try {
      explicitSkillSelection = publicSkillCatalog.resolveForUser(skillId, loadedSkills)
    } catch (error) {
      return res.status(error.statusCode || 400).json({ error: error.message || "所选能力不可用" })
    }
    const automaticSkillSelection = publicSkillCatalog.resolveAutomatic(loadedSkills, {
      text: latestUserText,
      hasImages: latestImages.length > 0,
      workflow: latestMedia ? "video_analysis" : "chat",
    })
    let matchedSkill = explicitSkillSelection?.skill
      || automaticSkillSelection[0]?.skill
      || matchAgentSkill(latestUserText, loadedSkills, { hasImages: latestImages.length > 0 })
    // 浪浪实例：实例配置了技能白名单时，白名单外的自动匹配直接忽略；用户显式选择被禁技能则明确拒绝。
    const lalangInstance = lalangInstanceService.resolveActive()
    const lalangInstanceSkillAllow = Array.isArray(lalangInstance?.config?.enabledSkillIds)
      ? lalangInstance.config.enabledSkillIds.map(id => String(id).toLowerCase())
      : []
    if (lalangInstanceSkillAllow.length && matchedSkill) {
      const matchedKeys = [matchedSkill.id, matchedSkill.name].map(value => String(value || "").toLowerCase()).filter(Boolean)
      if (!matchedKeys.some(key => lalangInstanceSkillAllow.includes(key))) {
        if (explicitSkillSelection?.skill) return res.status(403).json({ error: "该能力在当前浪浪实例中未启用" })
        matchedSkill = null
      }
    }
    if (latestMedia && matchedSkill?.name !== WALANGX_VIDEO_PP_SKILL) {
      return res.status(400).json({ error: '请先选择“视频分析与脚本”能力，再发送视频' })
    }
    let boundVideoEvidence = null
    let boundVideoReport = null
    if (matchedSkill?.name === WALANGX_VIDEO_PP_SKILL) {
      if (!latestMedia) return res.status(400).json({ error: '视频分析能力需要一个已上传的视频片段' })
      try {
        const bound = loadBoundVideoAnalysis(user.id, latestMedia, videoAnalysisReference)
        boundVideoEvidence = bound.evidence
        boundVideoReport = bound.report
      }
      catch (error) { return res.status(409).json({ error: error.message || '视频分析证据不可用' }) }
    }
    if (boundVideoReport && shouldReturnStructuredVideoScript(latestUserText)) {
      return sendChatActionResponse(res, {
        content: '已生成可直接使用的逐镜脚本。',
        skill: matchedSkill,
        videoScript: publicVideoScriptResult(boundVideoReport),
      })
    }
    if (!desktop) userCustomApiService.rememberSession(user.id, sessionId);
    if (!desktop && userCustomApiService.mode(user.id, sessionId) === 'custom') {
      const execution = userCustomApiService.snapshot(user.id, sessionId);
      const releaseSnapshot = userCustomApiService.pinSnapshot(execution);
      const controller = new AbortController();
      const stop = () => { if (!res.writableEnded) controller.abort(); };
      res.once('close', stop);
      const deadline = setTimeout(() => controller.abort(), 300000);
      try {
        const account = adminUsers.findById(user.id);
        const balanceContext = account ? buildChatBalanceContextMessage(getUserCreditBalanceSnapshot(DATA_DIR, account)) : null;
        const skillContext = buildAgentSkillSystemMessage(matchedSkill, { workflow: latestMedia ? 'video_analysis' : 'chat', hasImages: !!latestImages.length });
        const search = await webSearch.search({query: latestUserText, config: getWebSearchConfig(), userId: user.id});
        const context = [SYSTEM_PROMPT, '本轮使用用户自定义 API。只使用配置中的模型，图片和视频通过 generate_image / generate_video 创建待确认卡；模型调用由上游 Key 计费，本站不扣模型积分。不得要求用户在聊天中填写 API Key。', JSON.stringify(execution.config), historySummary, formatAssistantContextForPrompt(assistantContext), formatVideoScriptForPrompt(boundVideoReport), formatVideoEvidenceForPrompt(boundVideoEvidence), editSelection ? buildEditSelectionContext(editSelection) : '', search.triggered ? webSearch.formatForPrompt(search) : '', searchKnowledge(latestUserText,3)].filter(Boolean).join('\n\n');
        const turns = cleanMessages.filter(m => m.role !== 'system').map(m => ({ role: m.role, content: m.images?.length ? [{type:'text',text:m.content||''}, ...m.images.map(img=>resolveChatImageForUpstream(user.id,img)).filter(Boolean).map(url=>({type:'image_url',image_url:{url}}))] : m.content || '' }));
        res.setHeader('Content-Type','text/event-stream');res.setHeader('Cache-Control','no-cache');res.setHeader('Connection','keep-alive');
        const emit = event => { if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`); };
        emit({_customApiRoute: {mode:'custom',model:execution.config.agent.model}});
        await runCustomApiAgent({ service:userCustomApiService,snapshot:execution,messages:[{role:'system',content:context},...(skillContext?[skillContext]:[]),...(balanceContext?[balanceContext]:[]),...turns],imageUrls:latestImages.map(img=>resolveChatImageForUpstream(user.id,img)).filter(Boolean), editSelection, onEvent:emit,signal:controller.signal });
        if (!res.destroyed) { res.write('data: [DONE]\n\n');res.end(); } return;
      } catch(error) {
        if (res.headersSent) { if(!res.destroyed){res.write(`data: ${JSON.stringify({error:error.code ? error.message : '自定义 API 请求失败',code:error.code||'CUSTOM_API_FAILED'})}\n\n`);res.end();}return; }
        return res.status(error.status||502).json({error:error.code?error.message:'自定义 API 请求失败',code:error.code||'CUSTOM_API_FAILED'});
      } finally { clearTimeout(deadline);res.off('close',stop);releaseSnapshot(); }
    }
    const ecommerceSkill = loadedSkills.find(skill => skill.name === "ecommerce-ai-image-prompts") || matchedSkill
    const requestedActionId = String(req.body?.actionId || "").trim()
    const pendingImageAction = desktop ? null : chatImageActions.get(user.id, requestedActionId)

    if (!desktop && isChatImageActionRetry(latestUserText)) {
      let retryAction = requestedActionId ? chatImageActions.createRetry(user.id, requestedActionId) : null
      if (!retryAction && requestedActionId && req.body?.retrySnapshot) {
        try {
          retryAction = chatImageActions.createLegacyRetry(user.id, { ...req.body.retrySnapshot, actionId: requestedActionId })
        } catch (error) {
          return sendChatActionResponse(res, { content: `旧任务素材无法恢复：${error.message}。请重新上传图片后发起编辑。`, skill: ecommerceSkill })
        }
      }
      if (!retryAction) {
        return sendChatActionResponse(res, {
          content: "没有找到可重新生成的图片任务，请从失败的生成卡点击“重新生成”，或重新发起图片编辑。",
          skill: ecommerceSkill,
        })
      }
      return sendChatActionResponse(res, {
        content: "已按原任务创建新的重试方案，请确认后再提交，不会直接扣费。",
        skill: ecommerceSkill,
        action: previewImageAction(retryAction, { status: "confirmation_required" }),
      })
    }

    if (pendingImageAction && ["ready", "awaiting_details"].includes(pendingImageAction.status) && isChatImageActionCancellation(latestUserText)) {
      const cancelled = chatImageActions.cancel(user.id, pendingImageAction.id)
      return sendChatActionResponse(res, {
        content: "已取消本次图片编辑任务，没有提交生成，也不会扣除图片生成积分。",
        skill: ecommerceSkill,
        action: previewImageAction(cancelled || pendingImageAction, { status: "cancelled" }),
      })
    }

    if (shouldConfirmChatImageAction(pendingImageAction, latestUserText)) {
      if (pendingImageAction.status === "awaiting_details" || !pendingImageAction.prompt) {
        return sendChatActionResponse(res, {
          content: formatChatImageAction(pendingImageAction),
          skill: ecommerceSkill,
          action: previewImageAction(pendingImageAction, { status: "awaiting_details" }),
        })
      }
      const claimed = chatImageActions.claim(user.id, pendingImageAction.id)
      if (!claimed) {
        return sendChatActionResponse(res, {
          content: "该任务正在提交或已经处理，请不要重复确认。",
          skill: ecommerceSkill,
          action: restoredImageActionPreview(pendingImageAction),
        })
      }
      try {
        const submitted = await submitChatImageAction(req, claimed)
        chatImageActions.markSubmitted(claimed, submitted)
        const submittedAction = chatImageSubmittedMetadata(claimed, submitted, {
          ratio: submitted.ratio,
          resolution: submitted.resolution,
          count: submitted.count,
        })
        return sendChatActionResponse(res, {
          content: `已获得你的确认并提交图片编辑任务。任务编号：${submitted.taskId || submitted.jobId || "已创建"}。生成过程将使用现有积分、渠道和故障转移机制。`,
          skill: ecommerceSkill,
          action: submittedAction,
        })
      } catch (error) {
        const restored = chatImageActions.restore(claimed)
        return sendChatActionResponse(res, {
          content: `${error.message}。任务仍保留，你可以处理后再次回复“确认”，或回复“取消”。`,
          skill: ecommerceSkill,
          action: previewImageAction(restored || { ...claimed, status: "ready" }, { status: "confirmation_required", error: error.message }),
        })
      }
    }

    if (!desktop && isChatImageActionControl(latestUserText)) {
      return sendChatActionResponse(res, {
        content: isChatImageActionCancellation(latestUserText)
          ? "当前没有待取消的图片任务。"
          : "当前没有待确认的图片任务，请在任务确认卡或失败的生成卡上操作。",
        skill: ecommerceSkill,
      })
    }

    // 对话框内文生图：没有附图、明确要求生成图片 → 直接在对话里出确认卡，不引导去画布建节点。
    // 放在补充修改分支之前：用户重新描述一张新图时，以新描述为准，不并入上一张待确认任务。
    if (!desktop && !requestedActionId && isChatImageGenerateRequest(latestUserText, latestImages.length)) {
      const imageModelId = lalangImageModelId()
      if (!imageModelId) {
        return sendChatActionResponse(res, {
          content: "当前没有可用的生图模型（还没有发布带可用线路的生图模型），暂时不能在对话里生成图片。请联系管理员在后台「资源管理 → 联动工作台」发布生图模型，再到「功能路由」确认。",
          skill: ecommerceSkill,
        })
      }
      try {
        const action = chatImageActions.saveGenerateDraft(user.id, { message: latestUserText, modelId: imageModelId })
        matchedSkill = ecommerceSkill
        return sendChatActionResponse(res, {
          content: formatChatImageAction(action),
          skill: ecommerceSkill,
          action: previewImageAction(action),
        })
      } catch (error) {
        return sendChatActionResponse(res, { content: `无法创建待确认任务：${error.message}`, skill: ecommerceSkill })
      }
    }

    if (pendingImageAction && ["ready", "awaiting_details"].includes(pendingImageAction.status)
      && latestImages.length === 0 && !editSelection
      && (requestedActionId || isChatImageActionRevision(latestUserText))) {
      const updated = chatImageActions.updateDetails(user.id, latestUserText, pendingImageAction.id)
      return sendChatActionResponse(res, {
        content: formatChatImageAction(updated),
        skill: ecommerceSkill,
        action: previewImageAction(updated, { status: "confirmation_required" }),
      })
    }

    if (!desktop && requestedActionId && latestImages.length === 0 && !editSelection) {
      return sendChatActionResponse(res, {
        content: "该图片任务已提交、取消或过期，不能继续修改。请发送新的画面描述；编辑新图片时请重新附图。",
        skill: ecommerceSkill,
      })
    }

    // 带结构化选区时走确定性路径：不依赖关键词匹配或模型判断，直接生成待确认的局部编辑任务
    if (!desktop && editSelection) {
      try {
        const action = chatImageActions.saveDraft(user.id, {
          message: latestUserText,
          images: latestImages,
          editSelection,
          ready: true,
          modelId: lalangImageModelId(lalangImageChoices({ mode: "edit", editSelection, images: latestImages }), 'image-local-edit'),
        })
        matchedSkill = ecommerceSkill
        return sendChatActionResponse(res, {
          content: `已按框选区域准备局部编辑任务（${editSelection.annotations.length} 个区域）。${formatChatImageAction(action)}`,
          skill: ecommerceSkill,
          action: previewImageAction(action),
        })
      } catch (error) {
        return sendChatActionResponse(res, { content: `无法创建待确认任务：${error.message}`, skill: ecommerceSkill })
      }
    }

    if (!desktop && isChatImageEditDraft(latestUserText, latestImages.length)) {
      try {
        const imageAction = { mode: 'edit', images: latestImages }
        const action = chatImageActions.saveDraft(user.id, { message: latestUserText, images: latestImages, modelId: lalangImageModelId(lalangImageChoices(imageAction), imageActionFunctionKey(imageAction)) })
        matchedSkill = ecommerceSkill
        return sendChatActionResponse(res, {
          content: formatChatImageAction(action),
          skill: ecommerceSkill,
          action: previewImageAction(action),
        })
      } catch (error) {
        return sendChatActionResponse(res, { content: `无法创建待确认任务：${error.message}` , skill: ecommerceSkill })
      }
    }

    const cfg = getChatConfig()
    const userRecordForQuota = adminUsers.findById(user.id) || user
    const tier = getUserTier(user)
    const quotaBefore = getQuotaSnapshot(DATA_DIR, userRecordForQuota, "chat")

    // 从模型配置获取 endpoint 和 apiKey
    const { readFileSync: rfs } = await import("fs");
    const modelStore = (() => { try { return JSON.parse(rfs(MODELS_FILE, "utf8")) } catch { return {} } })();
    const routePrompt = cleanMessages
      .filter(message => message.role === "user")
      .map(message => typeof message.content === "string" ? message.content : "")
      .filter(Boolean)
      .join("\n")
      .slice(0, 128000);
    const desktopRoute = desktop && req.app.locals.desktopLalangChatRouting(user, modelStore).select(String(req.body?.modelId || "").trim(), {
      prompt: routePrompt,
      referenceImageCount: cleanMessages.reduce((total, message) => total + (message.images?.length || 0), 0),
    });
    if (desktop && !desktopRoute) return res.status(400).json({ error: "所选模型不在浪浪对话路由中，或不支持这次的输入", code: "MODEL_UNAVAILABLE" });
    const selectedChatModel = desktopRoute?.option || resolveLalangChatModel({
      dataDir: DATA_DIR,
      modelStore,
      resolveRoute: (modelId, request, store) => resolveModelRouteFromFiles(DATA_DIR, modelId, request, store),
    });
    const requestedChatModelId = selectedChatModel.id;
    const chatModel = modelStore[requestedChatModelId] || {};
    const estimatedPreUsage = estimateChatPricingParameters(cleanMessages)
    const modelPreQuote = quoteChatModelResourcePricing({
      modelId: requestedChatModelId,
      modelStore,
      parameters: { ...estimatedPreUsage, outputTokens: 0 },
      usageSource: "estimated",
    })
    const preCalc = calcChatCreditByReplyLength(0, cfg)
    let cost = modelPreQuote?.total ?? preCalc.total
    const chatApi = chatModel.api || {};
    const routedChat = desktopRoute || resolveModelRouteFromFiles(DATA_DIR, requestedChatModelId, {
      operation: selectedChatModel.routeOperation || "chat",
      prompt: routePrompt || " ",
    }, modelStore);
    const configuredChatCandidates = routedChat.candidates.filter(candidate => candidate.apiKey)
    const chatCandidates = configuredChatCandidates.length ? configuredChatCandidates : [{
      endpoint: chatApi.endpoint || "https://dashscope.aliyuncs.com",
      model: chatApi.model || "qwen3.7-plus",
      apiKey: chatApi.apiKey || env.DASHSCOPE_API_KEY || env.GRSAI_API_KEY || "",
      authMode: chatApi.authMode || "bearer",
      providerId: `model:${requestedChatModelId}`,
    }];
    if (!chatCandidates.some(candidate => candidate.apiKey)) return res.status(500).json({ error: "AI 未配置" })
    if (selectedChatModel.fallbackUsed) {
      console.warn("[CHAT/MODEL_FALLBACK]", {
        configuredModelId: selectedChatModel.configuredId,
        effectiveModelId: selectedChatModel.id,
        routeOperation: selectedChatModel.routeOperation || "chat",
      });
    }

    // 每条消息必须有独立请求键；sessionId 只表示会话，不能用于消费幂等。
    const requestKey = String(req.body.idempotencyKey || "").trim()
      || `chat_${user.id}_${Date.now()}_${randomUUID()}`
    const quotaResult = consumeFreeQuota(DATA_DIR, userRecordForQuota, "chat", requestKey)
    if (quotaResult.reused) {
      return res.status(409).json({ error: "重复请求", code: "IDEMPOTENT_REQUEST_REUSED", idempotencyKey: requestKey })
    }
    const isFreeToday = quotaResult.consumed
    const freeUsed = isFreeToday ? Math.max(0, quotaResult.used - 1) : quotaResult.used
    let paidDebited = 0

    if (!isFreeToday && cost > 0) {
      const userRecord2 = adminUsers.findById(user.id)
      const userCredits2 = userRecord2?.credits ?? 0
      if (userCredits2 < cost) {
        return res.status(402).json({ error: "积分不足", needed: cost, remaining: userCredits2 })
      }
      const debitLedger = recordLedgerOnce(DATA_DIR, {
        userId: user.id,
        jobId: "chat_" + requestKey,
        chargeType: "pre_debit",
        type: "debit",
        amount: cost,
        reason: "AI聊天预扣积分",
        idempotencyKey: requestKey,
        meta: { workflowId: "chat", tier, billingModelId: modelPreQuote?.billingModelId || requestedChatModelId, pricingMode: modelPreQuote?.mode || "legacy_reply_length" },
      })
      if (debitLedger.reused) {
        return res.status(409).json({ error: "重复请求", code: "IDEMPOTENT_REQUEST_REUSED", idempotencyKey: requestKey })
      }
      const newCredits = Math.max(0, userCredits2 - cost)
      adminUsers.update(user.id, { credits: newCredits })
      user.credits = newCredits
      paidDebited = cost
    }

    let billingRolledBack = false
    rollbackBilling = async () => {
      if (billingRolledBack) return
      billingRolledBack = true
      if (quotaResult.consumed) {
        releaseFreeQuota(DATA_DIR, user.id, "chat", requestKey, quotaResult.date)
      }
      if (paidDebited > 0) {
        const current = adminUsers.findById(user.id)
        const restored = (current?.credits || 0) + paidDebited
        adminUsers.update(user.id, { credits: restored })
        user.credits = restored
        recordLedgerOnce(DATA_DIR, {
          userId: user.id,
          jobId: "chat_" + requestKey,
          chargeType: "failure_refund",
          type: "refund",
          amount: paidDebited,
          reason: "AI聊天失败退款",
          idempotencyKey: requestKey,
          meta: { workflowId: "chat", tier, billingModelId: modelPreQuote?.billingModelId || requestedChatModelId, pricingMode: modelPreQuote?.mode || "legacy_reply_length" },
        })
        recordTransaction(user.id, paidDebited, "refund", "AI聊天失败退款", { requestKey, tier })
      }
    }

    const summaryMessages = historySummary
      ? [{ role: "system", content: "以下是更早对话的压缩摘要，仅作上下文，不要逐字复述：\n" + historySummary }]
      : []
    const skillSystemMessage = buildAgentSkillSystemMessage(matchedSkill, {
      workflow: latestMedia ? "video_analysis" : "chat",
      hasImages: latestImages.length > 0,
    })
    const skillMessages = skillSystemMessage ? [skillSystemMessage] : []
    const videoEvidenceText = boundVideoReport ? '' : formatVideoEvidenceForPrompt(boundVideoEvidence)
    const videoEvidenceMessages = videoEvidenceText ? [{ role: 'system', content: videoEvidenceText }] : []
    const videoReportText = formatVideoScriptForPrompt(boundVideoReport)
    const videoReportMessages = videoReportText ? [{ role: 'system', content: videoReportText }] : []
    const ragContext = searchKnowledge(latestUserText, 3)
    const ragMessages = ragContext
      ? [{ role: "system", content: "站内知识库检索命中 Top3，仅在相关时参考；如果与用户当前问题无关，不要强行使用：\n" + ragContext }]
      : []
    const webSearchResult = await webSearch.search({ query: latestUserText, config: getWebSearchConfig(), userId: user.id })
    const webSearchMessages = webSearchResult.triggered
      ? [{ role: "system", content: "受控网络搜索结果，仅用于补充最新公开信息；站内功能、会员、积分、任务失败原因仍以站内数据为准：\n" + webSearch.formatForPrompt(webSearchResult) }]
      : []
    const assistantContextText = formatAssistantContextForPrompt(assistantContext)
    const assistantContextMessages = assistantContextText ? [{ role: "system", content: assistantContextText }] : []
    const editSelectionText = editSelection ? buildEditSelectionContext(editSelection) : ""
    const editSelectionMessages = editSelectionText
      ? [{ role: "system", content: `本轮用户已提供结构化局部编辑选区，请严格按选区理解「这里 / 这块 / 框选区域」等指代，不要扩大编辑范围。${editSelectionText}` }]
      : []
    const modelCatalogMessages = [{ role: "system", content: buildChatModelCatalogMessage() }]
    const accountUser = adminUsers.findById(user.id)
    const accountBalanceMessage = accountUser
      ? buildChatBalanceContextMessage(getUserCreditBalanceSnapshot(DATA_DIR, accountUser))
      : null
    const fullMessages = [
      { role: "system", content: SYSTEM_PROMPT + (String(lalangInstance?.config?.systemPromptAppend || "").trim() ? "\n\n" + String(lalangInstance.config.systemPromptAppend).trim() : "") },
      ...skillMessages,
      ...videoReportMessages,
      ...videoEvidenceMessages,
      ...modelCatalogMessages,
      ...(accountBalanceMessage ? [accountBalanceMessage] : []),
      ...assistantContextMessages,
      ...editSelectionMessages,

      ...summaryMessages,
      ...ragMessages,
      ...webSearchMessages,
      { role: 'system', content: '本站已实现用户自定义 API，支持 OpenAI（Chat/Responses）、Anthropic、Gemini Agent 协议及独立图片、视频接口模板。用户发送“自定义 API”打开配置卡，发送“开通自定义 API”查看权益和套餐。进阶、专业会员包含月度使用权，也有独立周卡。当前真实权益状态：' + JSON.stringify(userCustomApiService.entitlement(user.id)) + '。不要声称本站不支持自定义 API，不要要求用户在聊天中发送 Key；Key 只填配置卡输入框。上游失败以真实错误为准，不表示本站没有该功能。' },
      ...cleanMessages.slice(-7).map(m => {
        // 如果消息包含图片，转为多模态格式
        if (m.images?.length) {
          const content = [{ type: "text", text: `${m.content || ""}${chatMentionContextText(m)}` }]
          for (const img of m.images.slice(0, 10)) {
            const resolvedUrl = resolveChatImageForUpstream(user.id, img)
            if (resolvedUrl) content.push({ type: "image_url", image_url: { url: resolvedUrl } })
          }
          return { role: m.role, content }
        }
        return { role: m.role, content: m.content }
      }),
    ]

    res.setHeader("Content-Type", "text/event-stream")
    res.setHeader("Cache-Control", "no-cache")
    res.setHeader("Connection", "keep-alive")
    const matchedSkillBadge = publicSkillBadge(matchedSkill)
    if (matchedSkillBadge) res.write(`data: ${JSON.stringify({ _skill: matchedSkillBadge })}\n\n`)
    // 调试模式开启时，流开始前先发一条 _debug 元信息（不影响正常解析；前端仅在调试面板展示）。
    if (lalangInstanceService.getRuntimeState().debugMode) {
      res.write(`data: ${JSON.stringify({
        _debug: {
          instanceId: lalangInstance?.id || "",
          instanceName: lalangInstance?.name || "",
          model: requestedChatModelId,
          fallbackUsed: !!selectedChatModel.fallbackUsed,
          routeOperation: selectedChatModel.routeOperation || "chat",
          providerCount: Number(selectedChatModel.providerCount || 0),
          skillAllowedByInstance: !matchedSkill ? true : undefined,
          at: new Date().toISOString(),
        },
      })}\n\n`)
    }

    // 只在收到可读取的响应前执行严格顺序兜底，避免流式输出中途切换供应商。
    let response = null
    let selectedProviderId = ""
    let selectedChatPreset = null
    for (const candidate of chatCandidates) {
      if (!candidate.apiKey) continue
      const baseUrl = String(candidate.endpoint || "").replace(/\/+$/, "")
      const routeMarkers = [candidate.presetId, candidate.template, candidate.protocol].map(value => String(value || "").toLowerCase())
      const dashscopeCompatible = routeMarkers.some(value => value === "dashscope-compatible" || value === "dashscope-compat")
        || /dashscope|\.maas\.aliyuncs\.com/.test(baseUrl.toLowerCase())
      // 优先用候选协议携带的 sub2api 式 requestTemplate；没有时回退 OpenAI 兼容硬编码
      let reqSpec = null
      if (candidate.requestTemplate) {
        try {
          reqSpec = renderProtocolRequest({
            preset: { requestTemplate: candidate.requestTemplate, defaultBaseUrl: baseUrl, authMode: candidate.authMode },
            endpoint: baseUrl,
            apiKey: candidate.apiKey,
            unified: { model: candidate.model || "qwen3.7-plus", messages: fullMessages, maxTokens: 16384, stream: true },
          })
        } catch { reqSpec = null }
      }
      if (!reqSpec) {
        const endpoint = baseUrl.includes("/chat/completions") ? baseUrl : baseUrl + (baseUrl.includes("/compatible-mode/v1") ? "/chat/completions" : dashscopeCompatible ? "/compatible-mode/v1/chat/completions" : "/v1/chat/completions")
        const headers = { "Content-Type": "application/json" }
        if (String(candidate.authMode || "bearer").toLowerCase() === "xapikey") headers["x-api-key"] = candidate.apiKey
        else headers.Authorization = "Bearer " + candidate.apiKey
        reqSpec = { url: endpoint, method: "POST", headers, body: { model: candidate.model || "qwen3.7-plus", messages: fullMessages, max_tokens: 16384, stream: true, stream_options: { include_usage: true } } }
      }
      try {
        let attempt = await fetch(reqSpec.url, {
          method: reqSpec.method || "POST",
          headers: reqSpec.headers,
          body: JSON.stringify(reqSpec.body),
          signal: AbortSignal.timeout(180000),
        })
        if (!attempt.ok && [400, 422].includes(attempt.status)) {
          const unsupportedBody = await attempt.text()
          if (/stream[_ -]?options|include[_ -]?usage|unknown parameter|unsupported parameter/i.test(unsupportedBody)) {
            attempt = await fetch(reqSpec.url, {
              method: reqSpec.method || "POST",
              headers: reqSpec.headers,
              body: JSON.stringify({ ...reqSpec.body, stream_options: undefined, stream: true }),
              signal: AbortSignal.timeout(180000),
            })
          } else {
            console.error("[CHAT/API]", candidate.providerId || "", attempt.status, unsupportedBody.slice(0, 300))
            continue
          }
        }
        if (attempt.ok) { response = attempt; selectedProviderId = candidate.providerId || ""; selectedChatPreset = { responseTemplate: candidate.responseTemplate }; break }
        const errText = await attempt.text()
        console.error("[CHAT/API]", candidate.providerId || "", attempt.status, errText.slice(0, 300))
      } catch (error) {
        console.error("[CHAT/API]", candidate.providerId || "", error.message || error)
      }
    }

    if (!response) {
      await rollbackBilling()
      res.write(`data: ${JSON.stringify({ error: "AI 服务暂不可用，请稍后重试" })}\n\n`)
      res.end()
      return
    }
    console.info("[CHAT/ROUTE]", { modelId: requestedChatModelId, providerId: selectedProviderId })

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = "", fullReply = ""
    let upstreamUsage = null
    let upstreamDone = false

    try {
    while (!upstreamDone) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() || ""

      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const data = line.slice(6).trim()
          if (data === "[DONE]") {
            upstreamDone = true
            break
          }
          // 支持模板自定义流式字段路径；无模板时保留 OpenAI delta 约定
          if (selectedChatPreset?.responseTemplate?.sse) {
            const chunk = parseSseChunk({ preset: selectedChatPreset, line })
            if (chunk.done) { upstreamDone = true; break }
            if (chunk.content) { fullReply += chunk.content; res.write(`data: ${JSON.stringify({ content: chunk.content })}\n\n`) }
            continue
          }
          try {
            const parsed = JSON.parse(data)
            upstreamUsage = normalizeChatUpstreamUsage(parsed.usage) || upstreamUsage
            const delta = parsed.choices?.[0]?.delta || {}
            const reasoning = String(delta.reasoning_content || delta.reasoning || "")
            if (reasoning) res.write(`data: ${JSON.stringify({ _thinking: { text: reasoning } })}\n\n`)
            const content = delta.content || ""
            if (content) {
              fullReply += content
              res.write(`data: ${JSON.stringify({ content })}\n\n`)
            }
          } catch {}
        }
      }
    }
    } finally {
      if (upstreamDone) {
        try { await reader.cancel("upstream done") } catch {}
      }
    }

    const replyLen = fullReply.length
    const estimatedFinalUsage = selectedChatPreset?.requestTemplate
      ? estimateBillingFromTemplate({
          preset: selectedChatPreset,
          unified: { model: requestedChatModelId, messages: fullMessages, maxTokens: 16384 },
          replyLength: replyLen,
        })
      : estimateChatPricingParameters(fullMessages, fullReply)
    const finalUsage = upstreamUsage
      ? { ...estimatedFinalUsage, ...upstreamUsage }
      : estimatedFinalUsage
    const modelFinalQuote = quoteChatModelResourcePricing({
      modelId: requestedChatModelId,
      modelStore,
      parameters: finalUsage,
      usageSource: upstreamUsage ? "upstream" : "estimated",
    })
    const priced = modelFinalQuote || calcChatCreditByReplyLength(replyLen, cfg)

    let actualCost = 0
    let costBreakdown = modelFinalQuote
      ? { base: cost, extra: 0, total: priced.total, replyLen, ...modelFinalQuote }
      : { base: 0, extra: 0, total: 0, tier: priced.tier, replyLen }
    let remaining = user.credits ?? 0

    if (isFreeToday) {
      recordLedgerOnce(DATA_DIR, {
        userId: user.id,
        jobId: "chat_" + requestKey,
        chargeType: "free_quota",
        type: "free",
        amount: 0,
        reason: "AI聊天免费额度",
        idempotencyKey: requestKey,
        meta: { workflowId: "chat", period: quotaResult.period, freeRound: true, used: quotaResult.used, total: quotaResult.total },
      })
      // 免费轮次，记录0积分消耗
      actualCost = 0
      costBreakdown = { base: 0, extra: 0, total: 0 }
      remaining = (adminUsers.findById(user.id))?.credits ?? 0
      if (remaining !== user.credits) { user.credits = remaining }

	      recordTransaction(user.id, 0, "consume",
	        `AI聊天(免费第${freeUsed + 1}次) ${replyLen}字`,
	        { replyLength: replyLen, freeRound: true, sessionId: req.body.sessionId }
	      )
    } else {
      const totalCost = priced.total

      const preDeducted = cost
      const extraToDeduct = Math.max(0, totalCost - preDeducted)
      const refundAmount = Math.max(0, preDeducted - totalCost)

      if (extraToDeduct > 0) {
        const userRecord = adminUsers.findById(user.id)
        const currentCredits = userRecord?.credits ?? 0
        const actualDeduct = Math.min(extraToDeduct, currentCredits)
        remaining = Math.max(0, currentCredits - actualDeduct)
	        adminUsers.update(user.id, { credits: remaining })
	        paidDebited += actualDeduct
	        if (actualDeduct > 0) {
	          recordLedgerOnce(DATA_DIR, {
	            userId: user.id,
	            jobId: "chat_" + requestKey,
	            chargeType: "usage_extra",
	            type: "debit",
	            amount: actualDeduct,
	            reason: "AI聊天长回复补扣",
	            idempotencyKey: requestKey,
	            meta: { workflowId: "chat", tier, replyLength: replyLen, billingModelId: modelFinalQuote?.billingModelId || requestedChatModelId, pricingMode: modelFinalQuote?.mode || "legacy_reply_length", usageSource: modelFinalQuote?.usageSource || "reply_length" },
	          })
	        }
	        actualCost = preDeducted + actualDeduct
	        user.credits = remaining
      } else if (refundAmount > 0) {
        const userRecord = adminUsers.findById(user.id)
        remaining = Math.max(0, Number(userRecord?.credits || 0)) + refundAmount
        adminUsers.update(user.id, { credits: remaining })
        paidDebited = Math.max(0, paidDebited - refundAmount)
        actualCost = preDeducted - refundAmount
        user.credits = remaining
        recordLedgerOnce(DATA_DIR, {
          userId: user.id,
          jobId: "chat_" + requestKey,
          chargeType: "usage_adjustment_refund",
          type: "refund",
          amount: refundAmount,
          reason: "AI聊天实际用量结算退款",
          idempotencyKey: requestKey,
          meta: { workflowId: "chat", billingModelId: modelFinalQuote?.billingModelId || requestedChatModelId, pricingMode: modelFinalQuote?.mode || "legacy_reply_length", usageSource: modelFinalQuote?.usageSource || "reply_length" },
        })
      } else {
        actualCost = preDeducted
        const userRecord = adminUsers.findById(user.id)
        remaining = userRecord?.credits ?? 0
        if (remaining !== user.credits) { user.credits = remaining }
      }

      costBreakdown = modelFinalQuote
        ? { base: preDeducted, extra: actualCost - preDeducted, quotedTotal: totalCost, replyLen, ...modelFinalQuote, total: actualCost }
        : { base: preDeducted, extra: actualCost - preDeducted, total: actualCost, tier: priced.tier, replyLen }

	      recordTransaction(user.id, -actualCost, "consume",
	        `AI聊天 ${replyLen}字`,
	        { replyLength: replyLen, baseCost: preDeducted, extraCost: actualCost - preDeducted, sessionId: req.body.sessionId }
	      )
    }

    // 发送积分信息（含字数明细）
      res.write(`data: ${JSON.stringify({ _cost: { deducted: actualCost, remaining, freeUsed: isFreeToday ? freeUsed + 1 : freeUsed, freeTotal: quotaBefore.total, replyLength: replyLen, costBreakdown } })}\n\n`)
    res.write("data: [DONE]\n\n")
    res.end()
  } catch (e) {
    await rollbackBilling()
    console.error("[CHAT/ERR]", e.message, e.name || "")
    // 如果已经发送了 SSE 头，通过 SSE 事件返回错误，而不是静默断连
    if (res.headersSent) {
      try {
        res.write(`data: ${JSON.stringify({ error: e.message || "AI 服务暂不可用" })}\n\n`)
        res.write("data: [DONE]\n\n")
        res.end()
      } catch { /* 客户端可能已断开 */ }
    } else {
      res.status(500).json({ error: e.message || "AI 服务暂不可用" })
    }
  }
})

// GET /api/chat/usage — 获取当前用户今日已用免费次数
router.get("/usage", requireAuth, (req, res) => {
  const user = adminUsers.findById(req.user.id) || req.user;
  const quota = getQuotaSnapshot(DATA_DIR, user, "chat");
  res.json({ used: quota.used, freeTotal: quota.total, remaining: quota.remaining, membership: quota.membership });
});

// ── 浪浪实例构建：调试模拟辅助（供 lalang-instances 路由注入；只读，不调用上游、不扣费）──
export function debugResolveLalangSkillSelection({ text = "", hasImages = false, skillId = "" } = {}) {
  const loadedSkills = loadAgentSkills(SKILL_ROOTS)
  if (skillId) {
    try {
      const explicit = publicSkillCatalog.resolveForUser(skillId, loadedSkills)
      if (explicit?.skill) return { via: "explicit", skill: explicit.skill }
    } catch (error) {
      return { via: "explicit", skill: null, error: error.message }
    }
  }
  const automatic = publicSkillCatalog.resolveAutomatic(loadedSkills, { text, hasImages, workflow: "chat" })
  if (automatic[0]?.skill) return { via: "automatic", skill: automatic[0].skill }
  const matched = matchAgentSkill(text, loadedSkills, { hasImages })
  return { via: matched ? "keyword" : "none", skill: matched || null }
}

export function debugDescribeLalangModelRoute() {
  try {
    const modelStore = (() => { try { return JSON.parse(readFileSync(MODELS_FILE, "utf8")) } catch { return {} } })()
    const selected = resolveLalangChatModel({
      dataDir: DATA_DIR,
      modelStore,
      resolveRoute: (modelId, request, store) => resolveModelRouteFromFiles(DATA_DIR, modelId, request, store),
    })
    return {
      configuredId: selected.configuredId,
      effectiveId: selected.id,
      label: selected.label,
      capabilityLabel: selected.capabilityLabel || "",
      routeOperation: selected.routeOperation || "chat",
      routeReady: !!selected.routeReady,
      providerCount: Number(selected.providerCount || 0),
      fallbackUsed: !!selected.fallbackUsed,
      optionCount: Array.isArray(selected.options) ? selected.options.length : 0,
    }
  } catch (error) {
    return { error: error.message || "模型路由读取失败" }
  }
}

export default router
