import express from "express";
import https from "https";
import fs from "fs";
import { Readable } from "node:stream";
import { fileURLToPath } from "url";
import { dirname, join, extname } from "path";
import { spawn } from "child_process";
import crypto from "crypto";
import { env } from "./config/env.js";
import { decrypt } from "./crypto/index.js";
import { addCollectionPersistenceListener, createCollection, reloadAllCollections } from "./crypto/store.js";
import { ZipArchive } from "archiver";
import multer from "multer";
import sharp from "sharp";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { normalizeVideoResolutionList, VIDEO_RESOLUTION_KEYS } from "../shared/video-pricing.js";
import {
  IMAGE_QUALITY_KEYS,
  isGptImage2ModelId,
  normalizeImageQualityForModel,
  supportedImageQualities,
} from "../shared/image-quality-pricing.js";
import { normalizeImageResolutionTier } from "../shared/image-resolution-tier.js";
import {
  normalizeImageResolutionOption,
  supportedImageResolutions,
} from "../shared/image-resolution-options.js";
import {
  publicModelLabel as sharedPublicModelLabel,
  modelShortLabel,
  buildModelCatalogDescriptor,
  buildRouteTopology,
  isPubliclySelectableModel,
  resolveModelDisplayLabel,
} from "../shared/model-catalog.js";
const zipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 30 } });
const segmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 32 * 1024 * 1024, files: 1 } });
const adminUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
import { requireRole, requireAuthOrApiKey, setRoleResolver } from "./middleware/auth.js";
import { registerAccountCardRoutes } from "./routes/account-cards.js";
import { verifyAccessToken } from "./auth/jwt.js";
import { startTrace, addStage, finishTrace, getTraces } from "./utils/trace.js";
import authRoutes from "./routes/auth.js";
import apiKeyRoutes from "./routes/api-keys.js";
import cryptoRoutes from "./routes/crypto.js";
import verifyRoutes from "./routes/verify.js";
import creditsRoutes from "./routes/credits.js";
import casesRoutes from "./routes/cases.js";
import promptsRoutes from "./routes/prompts.js";
import chatRoutes from "./routes/chat.js";
import { isCustomApiRequest } from '../shared/user-custom-api.js';
import { createUserCustomApiRoutes } from './routes/user-custom-api.js';
import { userCustomApiService, userCustomApiMedia } from './services/user-custom-api-runtime.js';
import lalangInputPresetRoutes from "./routes/lalang-input-presets.js";
import uiThemeRoutes from "./routes/ui-theme.js";
import { createLalangInstanceRoutes } from "./routes/lalang-instances.js";
import { createLalangInstanceService } from "./services/lalang-instance-service.js";
import { debugResolveLalangSkillSelection, debugDescribeLalangModelRoute, isChatRechargeRequest, isChatBalanceRequest } from "./routes/chat.js";
import imageToPromptRoutes from "./routes/image-to-prompt.js";
import rpaSoftwareKeyRoutes from "./routes/rpa-software-key.js";
import rpaServiceAccessRoutes from "./routes/rpa-service-access.js";
import desktopDeviceAuthRoutes from "./routes/desktop-device-auth.js";
import { createDesktopStudioRoutes, desktopUsageStoreFromEnvironment } from "./routes/desktop-studio.js";
import rpaAdminServiceRoutes from "./routes/rpa-admin-service.js";
import { createCanvasProjectRoutes } from "./routes/canvas-projects.js";
import { createCanvasImportRoutes } from "./routes/canvas-import.js";
import { createVideoAnalysisRoutes } from "./routes/video-analysis.js";
import { createCanvasImportTaskService } from "./services/canvas-import-task-service.js";
import { createCanvasImportDecompositionService, createVisionJsonProvider } from "./services/canvas-import-decomposition-service.js";
import { createSimpleRateQueue } from "./services/simple-rate-queue.js";
import { createWalangxVideoAnalysisService, waitForVideoPreviewAsset } from "./services/walangx-video-analysis-service.js";
import { createWalangxVideoReportService } from "./services/walangx-video-report-service.js";
import { createWalangxVideoReportProvider } from "./services/walangx-video-report-provider.js";
import { adminAgentRuntimeRoutes, agentRuntimeRoutes, agentRuntimeImageRoutes } from "./routes/rpa-agent-runtime.js";
import { recordTransaction, getAllTransactions } from "./credits/transactions.js";
import { saveCanvasImage, saveCanvasImagesBatch, getCanvasImage, cleanupExpiredCanvasImages, canvasImageLimits, materializeImageToBase64, persistResultImagesForUser, deleteCanvasImage, extractCanvasImageId, purgeUserCanvasImages, wipeAllCanvasImages, listUserCanvasImages, updateCanvasImageLayout, initializeCanvasDirectUpload, uploadCanvasDirectObject, completeCanvasDirectUpload, cancelCanvasDirectUpload, ensureCanvasVideoPreview, createCanvasVideoDescriptionStoryboard, getOssObjectBuffer, getOssObjectResponse, ensurePublicImageUrl, canvasRefTokenValid } from "./utils/canvas-image-store.js";
import { validateTemporaryImageReference } from "./utils/temp-image-reference.js";
import { parseByteRange } from "./utils/http-range.js";
import { normalizeCanvasCropRect } from "./utils/canvas-crop.js";
import {
  buildVideoGenerationCancelRequest,
  buildVideoGenerationResultRequest,
  buildVideoGenerationRequest,
  buildVideoGenerationStatusRequest,
  buildMediaDescriptionRequest,
  GRSAI_MEDIA_UNDERSTANDING_PROTOCOL,
  OPENAI_VIDEO_UNDERSTANDING_PROTOCOL,
  extractVideoUnderstandingText,
  isVideoUnderstandingUnreadable,
  parseVideoGenerationStatus,
  parseVideoGenerationSubmit,
  parseVideoGenerationCancel,
  publicVideoModelConfig,
  requestJson,
  resolveVideoGenerationMediaUrls,
  resolveVideoProtocol,
  summarizeVideoGenerationRequest,
  stripVideoUnderstandingMarker,
  VIDEO_GENERATE_ROLE,
  VIDEO_UNDERSTANDING_ROLE,
} from "./utils/video-model-runtime.js";
import { enqueueAppend, updateCell, buildRow, startFeishuFlush, stopFeishuFlush } from "./utils/feishu-sheets.js";
import { adminGenerateImage, generateImage, pollPoyoTask, requestNanoBanana2EditCandidates, requestAiEditCandidates, requestSeedreamEdit, requestSeedreamBBoxEdit, isOpenAiImageEditRoute, isVelApiBananaEditRoute, resolveGenerationImageSize } from "./image-gen.js";
import { parseMaskPayload, normalizeEditMask, withLocalEditPrompt, compositeLocalEdit } from "./utils/ai-edit-mask.js";
import { buildSeedreamAnnotationPrompt, buildSeedreamBBoxPrompt } from "./utils/seedream-bbox.js";
import {
  buildEditSelectionBBoxPrompt,
  buildEditSelectionInstruction,
  buildEditSelectionMaskForSource,
  editSelectionSupportsNativeBBox,
  normalizeEditSelection,
} from "./utils/edit-selection.js";
import { hasScript, runScript, saveScript, deleteScript } from "./utils/script-runner.js";
import { parseOpenApiSpec, executeOpenApi, saveOpenApiConfig, loadOpenApiConfig, deleteOpenApiConfig, hasOpenApiConfig } from "./utils/openapi-executor.js";
import { parseApiDoc, executeApiDoc } from "./utils/api-doc.js";
import { buildRequest, extractImages, BUILTIN_TEMPLATES } from "./utils/model-template.js";
import { buildGptImage2DirectCandidates, buildNanoBanana2DirectCandidates } from "./utils/image-router.js";
import {
  auditModelAdapterCoverage,
  buildChatRequestForModel,
  buildQwenLayeredRequest,
  buildSam3Request,
  getModelParamMap,
  getModelRequestAdapter,
  resolveGenerationAdapterId,
} from "./utils/model-request-adapters.js";
import { modelInheritsBilling, resolveBillingModelId } from "./utils/billing-model.js";
import { createProviderHealthService } from "./services/provider-health-service.js";
import { inferProviderProbeKind, providerProbeFixture, runProviderCapabilityProbe } from "./services/provider-probe-runner.js";
import { createProviderRuntimePolicy } from "./services/provider-runtime-policy.js";
import { createModelRoutingService, MODEL_CAPABILITY_PROFILES, SYSTEM_PROVIDER_PRESETS, MODEL_USAGE_SLOTS, normalizeUsageSlots, resolveRequestTemplate } from "./services/model-routing-service.js";
import { modelProtocolPreset } from "../shared/model-protocol-selection.js";
import { probeChannelConnection, resolveProbeTarget } from "./services/channel-connection-probe.js";
import { buildLosslessDiffLayers, isDiffSegmentModel } from "./services/lossless-diff-service.js";
import { createFunctionRouteService, FUNCTION_ROUTES, profileOfModel } from "./services/function-route-service.js";
import { SEMANTIC_LABEL_PROMPT, parseSemanticLabels, requestTemplateMediaDescription, requestMediaDescriptionWithFallback, mediaDescriptionAttemptSummary, materializeMediaDescriptionSource, mediaDescriptionSourceSummary } from "./utils/media-description-request.js";
import {
  buildPricingLlmPrompt,
  createAdminResourceWorkspaceService,
  discoverProviderModels,
  discoverSupplierModels,
  quotePricingRule,
  validatePricingRule,
} from "./services/admin-resource-workspace-service.js";
import { createCanvasProjectService } from "./services/canvas-project-service.js";
import { clearOssStorageConfig, getOssSignedObjectUrl, getOssStorageConfig, saveOssStorageConfig, testOssStorageConnection, validateOssStorageConfig } from "./services/oss-storage-service.js";
import { createReleaseReportService } from "./services/release-report-service.js";
import { createLocalDataBackupService } from "./services/local-data-backup-service.js";
import { capabilitySummary, effectiveCapabilities, MODEL_CAPABILITY_TEMPLATES, validateModelRequest } from "../shared/model-capability-schema.js";
import { removeBackground } from "./utils/remove-bg.js";
import { buildPsd } from "./utils/build-psd.js";
import { rleDecode, cropMask } from "./utils/rle-decode.js";
import {
  TIERS,
  consumeFreeQuota,
  disableRedeemCode,
  effectiveMembership,
  generateRedeemCodes,
  getModelQuotaSnapshot,
  getQuotaSnapshot,
  listRedeemCodes,
  listRedeemRecords,
  loadBenefits,
  redeemCode,
  redeemCodeMatchesQuery,
  releaseFreeQuota,
  saveBenefits,
  sanitizeCode,
  todayKey,
} from "./services/membership-service.js";
import {
  createVoucherCampaign,
  deleteVoucherCampaign,
  ensureVoucherState,
  generateVoucherCampaignCodes,
  listVoucherCampaignCodes,
  listVoucherCampaigns,
  listVoucherRedemptions,
  listVoucherTemplates,
  saveVoucherTemplate,
  setVoucherCampaignStatus,
  VOUCHER_ENTRYPOINTS,
} from "./services/voucher-service.js";
import {
  commitBillingOutput,
  billingWalletFiles,
  getUserBillingOverview,
  getUsersBillingSummaries,
  loadTimesCardPolicy,
  previewBilling,
  reconcileBillingReservations,
  getBillingReconciliationHistory,
  releaseBillingOutput,
  releaseBillingReservation,
  reserveBilling,
  saveTimesCardPolicy,
} from "./services/billing-wallet-service.js";
import {
  cancelPaymentOrder,
  createSubscriptionPaymentOrder,
  findPaymentOrder,
  getPaymentOrderForWebhook,
  getAdminSubscriptionProducts,
  getSubscriptionCatalog,
  listUserPaymentOrders,
  listAllPaymentOrders,
  markPaymentOrderPaid,
  normalizeWebhookPayload,
  recreateSubscriptionPaymentOrder,
  refreshPaymentOrder,
  saveSubscriptionProducts,
  verifyPayserverWebhook,
} from "./services/subscription-payment-service.js";
import { requireSoftwareKeyIdentity } from "./services/rpa-service-access.js";
import { createAdminAgentService } from "./services/admin-agent-service.js";
import {
  DEFAULT_LALANG_CHAT_MODEL_ID,
  desktopLalangChatRouting,
  listLalangChatModels,
  resolveLalangChatModel,
  validateLalangChatModel,
} from "./services/lalang-chat-model-service.js";
import { createOpenClawAgentBridge } from "./services/openclaw-agent-bridge.js";
import { createClawBotAgentChannel } from "./services/clawbot-agent-channel.js";
import { createAgentSkillStore } from "./services/agent-skill-store.js";
import { buildImageGenerationSkillContext } from "./services/admin-agent-skills.js";
import { auditImageGenerationSubmission, formatImageGenerationSubmission, isSubmitAuditDecision } from "./services/image-generation-audit.js";
import { CHAT_PRICING_TIERS, resolveChatPricing } from "./services/chat-pricing.js";
import {
  affiliateDashboard,
  applyForAffiliate,
  createAffiliateWithdrawal,
  getAffiliateConfig,
  ingestAffiliateCommerceEvent,
  listAffiliateAdminData,
  reviewAffiliateWithdrawal,
  reverseAffiliateCommerceEvent,
  saveAffiliateConfig,
  upsertAffiliateProfile,
} from "./services/affiliate-service.js";
import {
  normalizeUpscaleConfig,
  publicUpscaleConfig,
  resolveUpscaleBilling,
  saveUpscaleConfig,
  UPSCALE_WORKFLOW_ID,
} from "./services/upscale-config.js";
import bcrypt from "bcrypt";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = env.DIST_DIR;
const app = express();
app.set("trust proxy", env.TRUST_PROXY === "false" ? false : env.TRUST_PROXY);
const membershipRedeemLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `membership-redeem:${req.user?.id || req.softwareKey?.userId || ipKeyGenerator(req.ip)}`,
  message: { error: "兑换尝试次数过多，请 15 分钟后再试" },
  skip: () => process.env.NODE_ENV === "test",
});
const paymentOrderLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `payment-order:${req.user.id}`,
  message: { error: "创建支付订单过于频繁，请稍后重试" },
  skip: () => process.env.NODE_ENV === "test",
});
const openClawBridgeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `openclaw-bridge:${ipKeyGenerator(req.ip)}`,
  message: { error: "OpenClaw bridge requests are temporarily limited" },
  skip: () => process.env.NODE_ENV === "test",
});
// 画布参考图专用公网出口限流（外部 AI 拉取；每 IP 600 次/15min）
const canvasRefLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `canvas-ref:${ipKeyGenerator(req.ip)}`,
  message: { error: "参考图请求过于频繁，请稍后重试" },
  skip: () => process.env.NODE_ENV === "test",
});
const canvasCropLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `canvas-crop:${ipKeyGenerator(req.ip)}`,
  message: { error: "图片裁剪请求过于频繁，请稍后重试" },
  skip: () => process.env.NODE_ENV === "test",
});
// 全局响应错误处理：客户端断连不再崩溃
app.use((req, res, next) => {
  res.on('error', (err) => { if (err.code !== 'EPIPE') console.error('[RES/ERR]', err.message); });
  next();
});
// 安全响应头
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
export const getDesktopUsageStore = desktopUsageStoreFromEnvironment({
  directory: process.env.DESKTOP_USAGE_DIR,
  excludedRoots: [root, process.env.DATA_DIR || join(__dirname, "data")],
  onPruneError: () => console.error("[desktop-usage] retention sweep failed"),
});
if (process.env.DESKTOP_USAGE_DIR) {
  void getDesktopUsageStore().catch(() => console.error("[desktop-usage] storage unavailable"));
}
app.use("/api/desktop-studio", createDesktopStudioRoutes({
  authenticate: keyAuth,
  requireAdmin: requireRole("admin"),
  getUsageStore: getDesktopUsageStore,
  getAsset: getCanvasImage,
  saveAsset: (asset) => saveCanvasImage({ ...asset, ownerScopedId: true }),
  streamAsset: streamDesktopSyncAsset,
}));
app.use('/api/upload/images', keyAuth, express.json({ limit: "50mb" }));
// 48MB original files expand to roughly 64MB in base64 JSON.
app.use('/api/canvas/images', express.json({ limit: "70mb" }));
app.use('/api/agent/execute', express.json({ limit: "12mb" }));
// BBox editing may carry two original-resolution images. Authenticate before
// accepting the larger body so the global 5MB limit remains in force elsewhere.
app.use('/api/ai-edit', requireAuth, express.json({ limit: "40mb" }));
app.use(express.json({
  limit: "5mb",
  verify(req, _res, buffer) {
    if (req.originalUrl?.startsWith("/api/pay/webhook")) req.rawBody = Buffer.from(buffer);
  },
}));

// ������ Local File Encryption (AES-256-GCM) ������
const ALGO = "aes-256-gcm";
if (!env.MASTER_ENCRYPTION_KEY || env.MASTER_ENCRYPTION_KEY.length !== 64) {
  throw new Error("FATAL: MASTER_ENCRYPTION_KEY is missing or wrong length (need exactly 64 hex chars)");
}
const ENC_KEY = Buffer.from(env.MASTER_ENCRYPTION_KEY, "hex");

export function encryptData(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv: iv.toString("hex"), data: encrypted.toString("hex"), tag: tag.toString("hex") };
}

export function decryptData(encrypted) {
  const iv = Buffer.from(encrypted.iv, "hex");
  const data = Buffer.from(encrypted.data, "hex");
  const tag = Buffer.from(encrypted.tag, "hex");
  const decipher = crypto.createDecipheriv(ALGO, ENC_KEY, iv);
  decipher.setAuthTag(tag);
  return decipher.update(data, undefined, "utf8") + decipher.final("utf8");
}

// Tests and isolated maintenance checks override DATA_DIR so they can never
// read or mutate the production JSON stores. Normal runtime keeps server/data.
const DATA_DIR = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), "data");
const releaseReportService = createReleaseReportService({ dataDir: DATA_DIR });
const localDataBackupService = createLocalDataBackupService({
  dataDir: DATA_DIR,
  onRestore: () => reloadAllCollections(),
});
localDataBackupService.start();
addCollectionPersistenceListener(() => localDataBackupService.schedule("collection-change"));
const KEYS_FILE = join(DATA_DIR, "keys.json");
const MODELS_FILE = join(DATA_DIR, "models.json");
const IMAGE_PROVIDERS_FILE = join(DATA_DIR, "rpa-image-providers.json");
const IMAGE_PROVIDER_SECRETS_FILE = join(DATA_DIR, "secure-store", "rpa-image-provider-secrets.json");
const MAINTENANCE_FILE = join(DATA_DIR, "maintenance.json");
const JOBS_FILE = join(DATA_DIR, "jobs.json");
const CREDIT_LEDGER_FILE = join(DATA_DIR, "credit-ledger.json");
const WORKFLOW_PRICES_FILE = join(DATA_DIR, "workflow-prices.json");
const VIDEO_TASKS_FILE = join(DATA_DIR, "video-tasks.json");
const MEMBERSHIP_BENEFITS_FILE = join(DATA_DIR, "membership-benefits.json");
const MEMBERSHIP_USAGE_FILE = join(DATA_DIR, "membership-usage.json");
const REDEEM_CODES_FILE = join(DATA_DIR, "redeem-codes.json");
const REDEEM_RECORDS_FILE = join(DATA_DIR, "redeem-records.json");
const NOTIFY_CONFIG_FILE = join(DATA_DIR, "notify-config.json");
const NOTIFY_RECORDS_FILE = join(DATA_DIR, "notify-records.json");
fs.mkdirSync(DATA_DIR, { recursive: true });

const canvasProjectService = createCanvasProjectService({
  dataDir: DATA_DIR,
  ownsAsset: (userId, assetId) => {
    const asset = getCanvasImage(assetId);
    return Boolean(asset?.persistent && String(asset.userId) === String(userId));
  },
  // Canvas documents are part of the server-local primary data set and are
  // protected by the encrypted OSS snapshot service instead of Supabase.
});

const LOG_DIR = join(root, "logs");
fs.mkdirSync(LOG_DIR, { recursive: true });
const API_LOG = join(LOG_DIR, "api-calls.log");
const PROMPT_LOG = join(LOG_DIR, "prompts.log");

function appendLog(file, entry) { try { fs.appendFileSync(file, entry + "\n", "utf8"); } catch {} }
function logApiCall(tag, info) {
  const line = "[" + new Date().toISOString() + "] " + tag + " " + JSON.stringify(info);
  console.log(line); appendLog(API_LOG, line);
}
function logPrompt(info) {
  const line = "[" + new Date().toISOString() + "] " + JSON.stringify(info);
  appendLog(PROMPT_LOG, line);
}
/** Segment/Qwen experiment runs — one JSON object per line for offline analysis */
const SEGMENT_RUNS_LOG = join(LOG_DIR, "segment-runs.jsonl");
function appendSegmentRunLog(row) {
  try {
    const entry = {
      ts: new Date().toISOString(),
      ...row,
    };
    fs.appendFileSync(SEGMENT_RUNS_LOG, JSON.stringify(entry) + "\n", "utf8");
  } catch (e) {
    console.warn("[segment-runs] write failed:", e?.message || e);
  }
}
function loadJSON(file, fallback) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } }
function saveJSON(file, data) {
  const tempFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tempFile, file);
}

const DEFAULT_MAINTENANCE = {
  enabled: true,
  message: "系统升级维护中",
  expectedResumeAt: null,
  allowAdmin: true,
  allowInternalTest: true,
  disabledActions: ["generate", "upload_generate", "model_call", "credit_charge"],
  updatedAt: new Date().toISOString(),
};
const DEFAULT_WORKFLOW_PRICES = {
  layer_decompose: {
    default: { free: 60, silver: 48, gold: 36, diamond: 24 },
    "SAM3 图层分解": { free: 20, silver: 15, gold: 10, diamond: 5 },
  },
};
const DEFAULT_NOTIFY_CONFIG = {
  enabled: false,
  channel: "wechat",
  webhookUrl: "",
  targetId: "",
  contactName: "",
  clawbot: {
    baseUrl: "http://127.0.0.1:26322",
    botId: "",
    apiTokenEncrypted: null,
  },
  quietStart: "20:00",
  quietEnd: "07:00",
  dailyReportTimes: ["07:00", "10:30", "14:00", "17:30", "19:30"],
  minInspectIntervalMinutes: 210,
  maxDigestItems: 20,
  dedupeMinutes: 180,
  autoInspect: true,
  autoDailyReport: true,
  note: "",
  lastInspectAt: null,
  lastDailyReportAt: null,
  updatedAt: new Date().toISOString(),
};
function ensureJSONFile(file, fallback) { if (!fs.existsSync(file)) saveJSON(file, fallback); return loadJSON(file, fallback); }
ensureJSONFile(MAINTENANCE_FILE, DEFAULT_MAINTENANCE);
ensureJSONFile(JOBS_FILE, []);
ensureJSONFile(CREDIT_LEDGER_FILE, []);
ensureJSONFile(WORKFLOW_PRICES_FILE, DEFAULT_WORKFLOW_PRICES);
ensureJSONFile(MEMBERSHIP_BENEFITS_FILE, loadBenefits(DATA_DIR));
ensureJSONFile(MEMBERSHIP_USAGE_FILE, {});
ensureJSONFile(REDEEM_CODES_FILE, []);
ensureJSONFile(REDEEM_RECORDS_FILE, []);
listRedeemCodes(DATA_DIR);
listRedeemRecords(DATA_DIR);
ensureVoucherState(DATA_DIR);
ensureJSONFile(NOTIFY_CONFIG_FILE, DEFAULT_NOTIFY_CONFIG);
ensureJSONFile(NOTIFY_RECORDS_FILE, []);
function getMaintenanceConfig() { return { ...DEFAULT_MAINTENANCE, ...loadJSON(MAINTENANCE_FILE, DEFAULT_MAINTENANCE) }; }
function saveMaintenanceConfig(next) { const clean = { ...getMaintenanceConfig(), ...(next || {}), updatedAt: new Date().toISOString() }; saveJSON(MAINTENANCE_FILE, clean); return clean; }
function getNotifyConfig() { return { ...DEFAULT_NOTIFY_CONFIG, ...loadJSON(NOTIFY_CONFIG_FILE, DEFAULT_NOTIFY_CONFIG) }; }
function saveNotifyConfig(next) {
  const current = getNotifyConfig();
  const clean = {
    ...current,
    ...(next || {}),
    clawbot: {
      ...DEFAULT_NOTIFY_CONFIG.clawbot,
      ...(current.clawbot || {}),
      ...(next?.clawbot || {}),
    },
    dailyReportTimes: Array.isArray(next?.dailyReportTimes) && next.dailyReportTimes.length
      ? next.dailyReportTimes.map(v => String(v || "").trim()).filter(Boolean)
      : current.dailyReportTimes,
    updatedAt: new Date().toISOString(),
  };
  saveJSON(NOTIFY_CONFIG_FILE, clean);
  return clean;
}
function publicNotifyConfig(config = getNotifyConfig()) {
  const copy = JSON.parse(JSON.stringify(config || {}));
  copy.webhookUrlSet = !!copy.webhookUrl;
  copy.webhookUrl = copy.webhookUrl ? "***" : "";
  copy.clawbot = {
    baseUrl: copy.clawbot?.baseUrl || DEFAULT_NOTIFY_CONFIG.clawbot.baseUrl,
    botId: copy.clawbot?.botId || "",
    hasApiToken: !!copy.clawbot?.apiTokenEncrypted,
  };
  return copy;
}
function normalizeClawbotBaseUrl(value = DEFAULT_NOTIFY_CONFIG.clawbot.baseUrl) {
  const url = new URL(String(value || DEFAULT_NOTIFY_CONFIG.clawbot.baseUrl));
  const allowedHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  if (url.protocol !== "http:" || !allowedHosts.has(url.hostname)) {
    const error = new Error("ClawBot Base URL 只允许本机 HTTP 回环地址");
    error.statusCode = 400;
    throw error;
  }
  return url.origin;
}
function clawbotDeliveryConfig(config = getNotifyConfig()) {
  const botId = String(config.clawbot?.botId || "").trim();
  const encrypted = config.clawbot?.apiTokenEncrypted;
  return {
    baseUrl: normalizeClawbotBaseUrl(config.clawbot?.baseUrl),
    botId,
    encrypted,
    configured: Boolean(botId && encrypted?.iv && encrypted?.data && encrypted?.tag),
  };
}
function notifyDeliveryConfigured(config = getNotifyConfig()) {
  if (String(config.channel || "").toLowerCase() === "clawbot") {
    const automatic = clawBotAgentChannel?.status?.();
    if (automatic?.apiReady && automatic?.contextReady) return true;
    try { return clawbotDeliveryConfig(config).configured; } catch { return false; }
  }
  return !!config.webhookUrl;
}
function readNotifyRecords() { return loadJSON(NOTIFY_RECORDS_FILE, []); }
function saveNotifyRecords(rows) { saveJSON(NOTIFY_RECORDS_FILE, rows); }
function appendNotifyRecord(record) {
  const rows = readNotifyRecords();
  rows.unshift(record);
  saveNotifyRecords(rows.slice(0, 500));
  return record;
}
export function classifyClawbotNotifyDeliveryError(error, status = {}) {
  const message = String(error?.message || "");
  if (
    error?.code === "CLAWBOT_CONTEXT_EXPIRED"
    || status?.sendState === "context_expired"
    || /会话上下文已失效|prepare failed|context not ready/i.test(message)
  ) {
    return "clawbot_context_expired";
  }
  return "clawbot_auto_delivery_failed";
}
function isQuietTime(now = new Date(), cfg = getNotifyConfig()) {
  const start = String(cfg.quietStart || "").trim();
  const end = String(cfg.quietEnd || "").trim();
  if (!start || !end) return false;
  const [nowHour, nowMinute] = formatTimeHHMM(now).split(":").map(Number);
  const minutes = nowHour * 60 + nowMinute;
  const parse = (s) => {
    const [h, m] = String(s).split(":").map(v => parseInt(v, 10));
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  };
  const startMin = parse(start);
  const endMin = parse(end);
  if (startMin == null || endMin == null) return false;
  if (startMin === endMin) return false;
  if (startMin < endMin) return minutes >= startMin && minutes < endMin;
  return minutes >= startMin || minutes < endMin;
}
function notifyRecordKey(type, dateKey, bucket = "") {
  return [type, dateKey, bucket].filter(Boolean).join(":");
}
function formatTimeHHMM(date = new Date()) {
  return date.toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });
}
function formatDateKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
export function latestDueDailyTime(now, times = []) {
  const dateKey = formatDateKey(now);
  return times
    .map(value => String(value || "").trim())
    .filter(value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value))
    .map(value => ({ value, timestamp: Date.parse(`${dateKey}T${value}:00+08:00`) }))
    .filter(item => Number.isFinite(item.timestamp) && item.timestamp <= now.getTime())
    .sort((left, right) => right.timestamp - left.timestamp)[0] || null;
}
function getRecentJobWindow(hours = 24) {
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  return readJobs().filter(job => Date.parse(job.createdAt || "") >= cutoff);
}
function summarizeNotifyContent(type = "inspect", cfg = getNotifyConfig()) {
  const jobs = getRecentJobWindow(24);
  const recentFailed = jobs.filter(job => String(job.status || "").startsWith("failed"));
  const recentCompleted = jobs.filter(job => job.status === "completed");
  const latestByModelMap = latestJobsByModel(jobs);
  const healthRows = sortedModelEntries(modelStore)
    .filter(([id, m]) => id && id[0] !== "_" && m.active !== false && m.visible !== false)
    .map(([id, m]) => {
      const latest = latestByModelMap[id];
      const health = classifyModelHealth(id, latest, !!resolveApiConfig(null, id));
      return { id, label: m.label || m.name || id, health, latest };
    });
  const redRows = healthRows.filter(row => row.health.level === "red");
  const yellowRows = healthRows.filter(row => row.health.level === "yellow");
  const orangeRows = healthRows.filter(row => row.health.level === "orange");
  const topFailed = recentFailed.slice(0, Math.max(1, Math.min(5, cfg.maxDigestItems || 20))).map(job => ({
    jobId: job.jobId,
    modelId: job.modelId,
    workflowId: job.workflowId,
    code: job.error?.code || "",
    message: job.error?.message || "",
  }));
  const title = type === "daily" ? "每日巡检报告" : "巡检报告";
  return {
    type,
    title,
    time: new Date().toISOString(),
    windowHours: 24,
    counts: {
      totalJobs: jobs.length,
      completed: recentCompleted.length,
      failed: recentFailed.length,
      redModels: redRows.length,
      orangeModels: orangeRows.length,
      yellowModels: yellowRows.length,
    },
    topFailed,
    redModels: redRows.slice(0, 5).map(row => ({ id: row.id, label: row.label, reason: row.health.reason })),
    yellowModels: yellowRows.slice(0, 5).map(row => ({ id: row.id, label: row.label, reason: row.health.reason })),
    orangeModels: orangeRows.slice(0, 5).map(row => ({ id: row.id, label: row.label, reason: row.health.reason })),
    note: cfg.note || "",
    quietTime: isQuietTime(new Date(), cfg),
  };
}
function buildNotifyMessage(summary) {
  const lines = [];
  lines.push(summary.title);
  lines.push(`时间：${summary.time}`);
  lines.push(`任务：${summary.counts.totalJobs} ｜ 完成：${summary.counts.completed} ｜ 失败：${summary.counts.failed}`);
  lines.push(`告警：红 ${summary.counts.redModels} ｜ 橙 ${summary.counts.orangeModels} ｜ 黄 ${summary.counts.yellowModels}`);
  if (summary.redModels.length) lines.push("红色模型：" + summary.redModels.map(r => `${r.label}(${r.reason})`).join("；"));
  if (summary.topFailed.length) lines.push("最近失败：" + summary.topFailed.map(row => `${row.modelId || row.workflowId}:${row.code || row.message || "失败"}`).join("；"));
  if (summary.note) lines.push(`备注：${summary.note}`);
  return lines.join("\n");
}
async function recordAndDeliverNotify({ type = "inspect", level = "info", title = "", content = "", meta = {}, force = false, dedupeKey = "" } = {}) {
  const cfg = getNotifyConfig();
  const now = new Date();
  const key = dedupeKey || notifyRecordKey(type, now.toISOString().slice(0, 10), formatTimeHHMM(now));
  const exists = readNotifyRecords().find(row => row.dedupeKey === key);
  if (exists) return { ok: true, reused: true, record: exists, config: publicNotifyConfig(cfg) };
  if (!force && !cfg.enabled) {
    const record = appendNotifyRecord({
      id: `notify_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      type,
      level,
      title,
      content,
      meta,
      status: "skipped",
      reason: "notify_disabled",
      dedupeKey: key,
      createdAt: now.toISOString(),
    });
    return { ok: true, reused: false, skipped: true, record, config: publicNotifyConfig(cfg) };
  }
  if (!force && isQuietTime(now, cfg) && type !== "test") {
    const record = appendNotifyRecord({
      id: `notify_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      type,
      level,
      title,
      content,
      meta,
      status: "skipped",
      reason: "quiet_hours",
      dedupeKey: key,
      createdAt: now.toISOString(),
    });
    return { ok: true, reused: false, skipped: true, record, config: publicNotifyConfig(cfg) };
  }
  let delivered = false;
  let deliveryError = "";
  const channel = String(cfg.channel || "wechat").toLowerCase();
  const deliveryConfigured = notifyDeliveryConfigured(cfg);
  if (channel === "clawbot" && deliveryConfigured) {
    const message = [title, content].filter(Boolean).join("\n");
    try {
      const automatic = clawBotAgentChannel?.status?.();
      if (automatic?.apiReady && automatic?.contextReady) {
        await clawBotAgentChannel.sendText(message);
        delivered = true;
      }
    } catch (e) {
      deliveryError = classifyClawbotNotifyDeliveryError(e, clawBotAgentChannel?.status?.());
    }
    if (!delivered) {
      try {
        const clawbot = clawbotDeliveryConfig(cfg);
        if (clawbot.configured) {
          const apiToken = decryptData(clawbot.encrypted);
          const resp = await fetch(`${clawbot.baseUrl}/bots/${encodeURIComponent(clawbot.botId)}/messages`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiToken}`,
            },
            body: JSON.stringify({ text: message }),
            signal: AbortSignal.timeout(15_000),
          });
          delivered = resp.ok;
          deliveryError = resp.ok ? "" : `clawbot_status_${resp.status}`;
        }
      } catch (e) {
        deliveryError = /^ClawBot Base URL/.test(String(e?.message || "")) ? "clawbot_base_url_invalid" : "clawbot_delivery_failed";
      }
    }
  } else if (channel !== "clawbot" && cfg.webhookUrl) {
    try {
      const payload = {
        channel: cfg.channel || "wechat",
        type,
        level,
        title,
        content,
        meta,
        targetId: cfg.targetId || "",
        contactName: cfg.contactName || "",
        createdAt: now.toISOString(),
      };
      const resp = await fetch(cfg.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      delivered = resp.ok;
      if (!resp.ok) deliveryError = `webhook_status_${resp.status}`;
    } catch (e) {
      deliveryError = e.message || "webhook_failed";
    }
  }
  const record = appendNotifyRecord({
    id: `notify_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    type,
    level,
    title,
    content,
    meta,
    status: delivered ? "sent" : deliveryConfigured ? "failed" : "stored",
    error: deliveryError || "",
    dedupeKey: key,
    createdAt: now.toISOString(),
  });
  if (type === "daily") saveNotifyConfig({ lastDailyReportAt: now.toISOString() });
  if (type === "inspect") saveNotifyConfig({ lastInspectAt: now.toISOString() });
  return { ok: true, reused: false, delivered, record, config: publicNotifyConfig(cfg) };
}
function notifySchedulerTick() {
  const cfg = getNotifyConfig();
  if (!cfg.enabled) return;
  const now = new Date();
  const today = formatDateKey(now);
  const nowHHMM = formatTimeHHMM(now);
  const lastInspectAt = cfg.lastInspectAt ? Date.parse(cfg.lastInspectAt) : 0;
  if (cfg.autoInspect && !isQuietTime(now, cfg)) {
    const due = !lastInspectAt || (Date.now() - lastInspectAt) >= Math.max(60, Number(cfg.minInspectIntervalMinutes || 210)) * 60 * 1000;
    if (due) {
      const summary = summarizeNotifyContent("inspect", cfg);
      const content = buildNotifyMessage(summary);
      recordAndDeliverNotify({
        type: "inspect",
        level: summary.counts.redModels ? "warning" : "info",
        title: "巡检报告",
        content,
        meta: summary,
        force: false,
        dedupeKey: notifyRecordKey("inspect", today, nowHHMM),
      }).catch(err => console.error("[NOTIFY/INSPECT]", err));
    }
  }
  if (cfg.autoDailyReport && !isQuietTime(now, cfg)) {
    const times = Array.isArray(cfg.dailyReportTimes) ? cfg.dailyReportTimes : [];
    const due = latestDueDailyTime(now, times);
    const lastDailyReportAt = cfg.lastDailyReportAt ? Date.parse(cfg.lastDailyReportAt) : 0;
    if (due && (!lastDailyReportAt || lastDailyReportAt < due.timestamp)) {
      const summary = summarizeNotifyContent("daily", cfg);
      const content = buildNotifyMessage(summary);
      recordAndDeliverNotify({
        type: "daily",
        level: summary.counts.redModels ? "warning" : "info",
        title: "每日巡检报告",
        content,
        meta: summary,
        force: false,
        dedupeKey: notifyRecordKey("daily", today, due.value),
      }).catch(err => console.error("[NOTIFY/DAILY]", err));
    }
  }
}
function liveRolesFor(userId, fallback = []) {
  const tokenRoles = Array.isArray(fallback) ? fallback : [];
  if (!userId) return tokenRoles;
  try {
    const record = adminUsers.findById(userId);
    const roles = Array.isArray(record?.roles) ? record.roles : [];
    return roles.length ? roles : tokenRoles;
  } catch {
    return tokenRoles;
  }
}
function isAdminUser(req) { return liveRolesFor(req.user?.id, req.user?.roles).includes("admin"); }
function isInternalTestUser(req) { return liveRolesFor(req.user?.id, req.user?.roles).includes("internal_test"); }
function isMaintenanceBlocked(req, action = "generate") {
  const cfg = getMaintenanceConfig();
  if (!cfg.enabled) return false;
  if (cfg.allowAdmin && isAdminUser(req)) return false;
  if (cfg.allowInternalTest && isInternalTestUser(req)) return false;
  const disabled = Array.isArray(cfg.disabledActions) ? cfg.disabledActions : [];
  return disabled.length === 0 || disabled.includes(action);
}
function maintenanceGuard(action = "generate") {
  return (req, res, next) => {
    if (!isMaintenanceBlocked(req, action)) return next();
    const cfg = getMaintenanceConfig();
    return res.status(503).json({ error: "MAINTENANCE_MODE", code: "MAINTENANCE_MODE", message: cfg.message || "系统升级维护中", expectedResumeAt: cfg.expectedResumeAt || null });
  };
}
function readJobs() { return loadJSON(JOBS_FILE, []); }
function saveJobs(jobs) { saveJSON(JOBS_FILE, jobs); }
function applyMaintenanceChange(nextInput = {}, context = {}) {
  const next = saveMaintenanceConfig(nextInput);
  let paused = 0;
  if (next.enabled) {
    const jobs = readJobs();
    for (const job of jobs) {
      if (job.status !== "queued") continue;
      job.status = "paused";
      job.updatedAt = new Date().toISOString();
      paused += 1;
    }
    if (paused) saveJobs(jobs);
  }
  logApiCall(next.enabled ? "[MAINTENANCE/ON]" : "[MAINTENANCE/OFF]", {
    userId: context.userId || "system",
    source: context.source || "admin",
    paused,
    message: next.enabled ? next.message : undefined,
  });
  return { maintenance: next, pausedJobs: paused };
}
function updateModelFlags(input = {}, context = {}) {
  const modelId = String(input.modelId || "").trim();
  if (!modelId || !modelStore[modelId] || modelId.startsWith("_")) throw new Error("Model not found");
  if (typeof input.active === "boolean") modelStore[modelId].active = input.active;
  if (typeof input.visible === "boolean") modelStore[modelId].visible = input.visible;
  saveJSON(MODELS_FILE, modelStore);
  logApiCall("[MODEL/FLAGS]", {
    userId: context.userId || "system",
    source: context.source || "admin",
    modelId,
    active: modelStore[modelId].active !== false,
    visible: modelStore[modelId].visible !== false,
  });
  return {
    modelId,
    active: modelStore[modelId].active !== false,
    visible: modelStore[modelId].visible !== false,
  };
}
function readCreditLedger() { return loadJSON(CREDIT_LEDGER_FILE, []); }
function saveCreditLedger(rows) { saveJSON(CREDIT_LEDGER_FILE, rows); }
function hashObject(value) { return crypto.createHash("sha256").update(JSON.stringify(value || {})).digest("hex"); }
function sanitizeAdminValue(value, key = "", depth = 0) {
  if (depth > 8) return "[omitted]";
  if (/^(apiKey|accessToken|refreshToken|authorization|cookie|password|secret|prompt|semantic|images?|referenceImages?|base64)$/i.test(key)) return undefined;
  if (Array.isArray(value)) return value.map(item => sanitizeAdminValue(item, "", depth + 1)).filter(item => item !== undefined);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .map(([childKey, childValue]) => [childKey, sanitizeAdminValue(childValue, childKey, depth + 1)])
      .filter(([, childValue]) => childValue !== undefined));
  }
  if (typeof value === "string") {
    if (/^data:[^;]+;base64,/i.test(value)) return "[base64 omitted]";
    if (/^https?:\/\//i.test(value)) return value.replace(/\?.*$/, "");
    const redacted = value
      .replace(/Bearer\s+[^\s,;"']+/gi, "Bearer ***")
      .replace(/\b(?:sk|rk|ak)-[a-z0-9_-]{8,}\b/gi, "***")
      .replace(/([?&](?:key|token|api[-_]?key|signature|authorization)=)[^&\s]+/gi, "$1***");
    if (redacted.length > 1000) return `[text omitted: ${redacted.length} chars]`;
    return redacted;
  }
  return value;
}
function publicJob(job) {
  if (!job) return null;
  const { requestSnapshot, ...safe } = job;
  return sanitizeAdminValue(safe);
}
function adminJobTimestamp(job) {
  const timestamp = Date.parse(job?.updatedAt || job?.createdAt || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}
function videoTaskToAdminJob(task) {
  if (!task?.taskId) return null;
  const statusMap = {
    processing: "running",
    finished: "completed",
    failed: "failed",
    cancelled: "cancelled",
  };
  const status = statusMap[task.status] || String(task.status || "running");
  const error = task.error
    ? (typeof task.error === "object" ? task.error : { code: "VIDEO_GENERATION_FAILED", message: String(task.error) })
    : null;
  const updatedAt = task.updatedAt || task.createdAt || "";
  const completedAt = ["completed", "failed", "cancelled"].includes(status)
    ? (task.completedAt || updatedAt)
    : null;
  return {
    jobId: task.taskId,
    userId: task.userId || "",
    workflowId: "video_generate",
    modelId: task.modelId || "",
    providerModelId: task.providerModelId || "",
    providerId: task.providerId || "",
    upstreamTaskId: task.upstreamTaskId || "",
    routePlan: task.providerId ? [task.providerId] : [],
    status,
    progress: Number.isFinite(Number(task.progress)) ? Number(task.progress) : (status === "completed" ? 100 : 0),
    totalCost: Number(task.totalCost) || 0,
    costStatus: task.refunded ? "refunded" : (status === "completed" ? "charged" : "pending"),
    refunded: Boolean(task.refunded),
    error,
    outputs: task.item ? [liveVideoOutput(task.item)].filter(Boolean) : [],
    requestSnapshot: task.requestSnapshot || null,
    taskSource: task.taskSource || "user",
    createdAt: task.createdAt || updatedAt,
    updatedAt,
    completedAt,
  };
}
function liveVideoOutput(output) {
  if (!output || typeof output !== "object") return null;
  const assetId = String(output.assetId || extractCanvasImageId(output.url) || "");
  if (!assetId) return output;
  const asset = getCanvasImage(assetId);
  if (!asset) return null;
  return { ...output, id: assetId, assetId, url: `/api/canvas/images/${encodeURIComponent(assetId)}` };
}
function providerHealthRecordToAdminJob(record) {
  if (!record?.id || record.probeKind !== "video-generation") return null;
  const status = record.status === "success" ? "completed" : record.status === "failed" ? "failed" : "running";
  return {
    jobId: record.id,
    userId: record.actorUserId || "",
    workflowId: "video_generate",
    modelId: record.logicalModelId || record.providerModelId || "",
    providerModelId: record.providerModelId || "",
    providerId: `model:${record.providerModelId || ""}`,
    upstreamTaskId: record.upstreamTaskId || "",
    routePlan: record.providerModelId ? [`model:${record.providerModelId}`] : [],
    status,
    progress: status === "completed" ? 100 : 0,
    totalCost: 0,
    costStatus: "not_charged",
    refunded: false,
    error: status === "failed" ? { code: "PROVIDER_HEALTH_FAILED", message: record.message || "供应商测试失败" } : null,
    outputs: (record.outputs || []).map(liveVideoOutput).filter(Boolean),
    requestSnapshot: record.requestSummary || probeRequestSnapshotForAdmin(record),
    taskSource: "provider-health",
    createdAt: record.startedAt || record.completedAt || "",
    updatedAt: record.completedAt || record.startedAt || "",
    completedAt: record.completedAt || null,
  };
}
function probeRequestSnapshotForAdmin(record = {}) {
  return {
    source: "provider-health",
    protocol: record.protocol || "",
    providerModelId: record.providerModelId || "",
    upstreamModel: record.upstreamModel || "",
    resolution: record.resolution || "",
    ratio: record.ratio || "",
    duration: Number(record.duration) || null,
  };
}
function readAdminJobs() {
  return [
    ...readJobs(),
    ...readVideoTasks().map(videoTaskToAdminJob).filter(Boolean),
    ...providerHealthService.overview().records.map(providerHealthRecordToAdminJob).filter(Boolean),
  ].sort((left, right) => adminJobTimestamp(right) - adminJobTimestamp(left));
}
function findAdminJob(jobId) {
  const regularJob = readJobs().find(job => job?.jobId === jobId);
  if (regularJob) return { job: regularJob, videoTask: null };
  const videoTask = readVideoTasks().find(task => task?.taskId === jobId);
  if (videoTask) return { job: videoTaskToAdminJob(videoTask), videoTask };
  const providerRecord = providerHealthService.overview().records.find(record => record?.id === jobId);
  return providerRecord ? { job: providerHealthRecordToAdminJob(providerRecord), videoTask: null, providerRecord } : null;
}
function findUserJobByRef(userId, ref) {
  const key = String(ref || "").trim();
  if (!key) return null;
  return readJobs().find(job => job && job.userId === userId && (
    job.jobId === key ||
    job.resultTaskId === key ||
    job.idempotencyKey === key
  )) || null;
}
function buildFailureAdvice(job, userRecord = { roles: [] }) {
  const modelId = job?.modelId || "";
  const resolution = String(job?.requestSnapshot?.resolution || "").trim();
  const role = String(job?.requestSnapshot?.role || job?.workflowId || "generate").trim() || "generate";
  const ledger = readCreditLedger().filter(row => row.jobId === job?.jobId);
  const charged = ledger.filter(row => row.type === "debit").reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const refunded = ledger.filter(row => row.type === "refund").reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const alreadyRefunded = refunded >= charged && charged > 0 || job?.costStatus === "refunded";
  const refundable = Math.max(0, charged - refunded);
  let candidates = buildModelRecommendationList({ userRecord, role, resolution });
  if (modelId) candidates = candidates.filter(item => item.id !== modelId);
  const recommended = candidates[0] || null;
  const health = classifyModelHealth(modelId, job, !!resolveApiConfig(null, modelId));
  return {
    modelId,
    health,
    recommendedModelId: recommended?.id || "",
    recommended,
    candidates: candidates.slice(0, 5),
    canRefund: refundable > 0 && !alreadyRefunded,
    alreadyRefunded,
    refunded,
    charged,
    refundable,
    canRetry: Boolean(recommended?.id),
    suggestion: health.level === "red"
      ? "当前模型不可用，建议切换推荐模型继续生成，或停止任务并退款。"
      : alreadyRefunded
        ? "当前任务已停止并完成退款，可切换推荐模型重新生成。"
        : "当前任务失败，可先查看原因，再选择继续尝试或切换模型。",
  };
}
function latestJobsByModel(jobs = []) {
  const latest = {};
  const sorted = [...jobs].sort((a, b) => {
    const bt = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    const at = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    return bt - at;
  });
  for (const job of sorted) {
    if (!job?.modelId || latest[job.modelId]) continue;
    latest[job.modelId] = job;
  }
  return latest;
}
function modelStatsByModel(jobs = [], maxRecent = 50) {
  const stats = {};
  for (const job of jobs) {
    if (!job?.modelId) continue;
    const id = job.modelId;
    if (!stats[id]) {
      stats[id] = { total: 0, completed: 0, failed: 0, running: 0, avgDurationMs: 0, lastError: "", lastErrorCode: "", lastSuccessAt: "" };
    }
    const row = stats[id];
    if (row.total >= maxRecent) continue;
    row.total += 1;
    const status = String(job.status || "");
    if (status === "completed") {
      row.completed += 1;
      if (!row.lastSuccessAt) row.lastSuccessAt = job.updatedAt || job.createdAt || "";
    } else if (status.startsWith("failed")) {
      row.failed += 1;
      if (!row.lastError) {
        row.lastError = job.error?.message || "";
        row.lastErrorCode = job.error?.code || "";
      }
    } else if (["queued", "running", "validating", "model_call", "paused"].includes(status)) {
      row.running += 1;
    }
    const started = Date.parse(job.createdAt || "");
    const ended = Date.parse(job.updatedAt || "");
    if (Number.isFinite(started) && Number.isFinite(ended) && ended >= started) {
      const prevCount = row._durationCount || 0;
      row.avgDurationMs = Math.round(((row.avgDurationMs * prevCount) + (ended - started)) / (prevCount + 1));
      row._durationCount = prevCount + 1;
    }
  }
  for (const row of Object.values(stats)) {
    row.successRate = row.total ? Number((row.completed / row.total).toFixed(3)) : null;
    row.failureRate = row.total ? Number((row.failed / row.total).toFixed(3)) : null;
    delete row._durationCount;
  }
  return stats;
}
/**
 * 公开模型状态：只分「可用 / 不可用」。
 * - 只反映系统是否具备调用条件（配置/通道）
 * - 不使用「某用户最近一次任务」结果（积分不足、参数错误、单次 abort 等）
 *   避免把用户侧失败或上一位用户的失败展示成模型故障
 */
function classifyModelHealth(modelId, latestJob, configOk) {
  if (!configOk) {
    return {
      level: "red",
      label: "不可用",
      reason: "模型未启用或 API 配置缺失",
      source: "config",
      notifyAdmin: true,
    };
  }
  return {
    level: "green",
    label: "可用",
    reason: "配置正常，可发起生成",
    source: "config",
    notifyAdmin: false,
  };
}
function scoreModelRecommendation({ modelId, model, access, health, stats, userTier, resolution }) {
  if (!model || model.active === false || model.visible === false || !access.allowed) return null;
  const level = health?.level || "red";
  const healthScore = { green: 100, yellow: 65, orange: 45, red: 0 }[level] ?? 30;
  const costBreakdown = getModelCostBreakdown(modelId, userTier, resolution || "");
  if (!costBreakdown) return null;
  const cost = costBreakdown.total;
  const successBonus = stats?.successRate == null ? 8 : Math.round(stats.successRate * 25);
  const failurePenalty = stats?.failureRate == null ? 0 : Math.round(stats.failureRate * 35);
  const durationPenalty = stats?.avgDurationMs ? Math.min(15, Math.round(stats.avgDurationMs / 10000)) : 0;
  const costPenalty = Math.min(20, Math.round(cost / 10));
  const score = healthScore + successBonus - failurePenalty - durationPenalty - costPenalty;
  return { score, cost, successBonus, failurePenalty, durationPenalty, costPenalty };
}
function buildModelRecommendationList({ userRecord = { roles: [] }, role = "generate", resolution = "" } = {}) {
  const userTier = resolveMembershipTier(userRecord || {});
  const jobs = readJobs();
  const latestByModel = latestJobsByModel(jobs);
  const statsByModel = modelStatsByModel(jobs, 50);
  return sortedModelEntries(modelStore)
    .filter(([id, m]) => {
      if (id.startsWith("_")) return false;
      if (!isPublicModelRoute(id, m)) return false;
      if (m.active === false || m.visible === false) return false;
      if (role !== "all" && (m.role || "generate") !== role) return false;
      return true;
    })
    .map(([id, m]) => {
      const access = getModelAccess(userRecord, id);
      const configOk = !!resolveApiConfig(null, id);
      const health = classifyModelHealth(id, latestByModel[id], configOk);
      const stats = statsByModel[id] || { total: 0, completed: 0, failed: 0, successRate: null, failureRate: null, avgDurationMs: 0 };
      const ranking = scoreModelRecommendation({ modelId: id, model: m, access, health, stats, userTier, resolution });
      if (!ranking) return null;
      return {
        id,
        label: publicModelLabel(id, m),
        role: m.role || "generate",
         usageSlots: usageSlotsForModel(m),
        minTier: "free",
        requiredFeature: "",
        available: access.allowed,
        health,
        stats: {
          total: stats.total || 0,
          completed: stats.completed || 0,
          failed: stats.failed || 0,
          successRate: stats.successRate,
          failureRate: stats.failureRate,
          avgDurationMs: stats.avgDurationMs || 0,
          lastError: stats.lastError || "",
          lastErrorCode: stats.lastErrorCode || "",
          lastSuccessAt: stats.lastSuccessAt || "",
        },
        cost: ranking.cost,
        score: ranking.score,
        reason: [
          health.label || "",
          stats.successRate == null ? "暂无统计" : `成功率 ${(stats.successRate * 100).toFixed(0)}%`,
          `预计 ${ranking.cost} 积分`,
        ].filter(Boolean).join(" · "),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.score - a.score) || ((a.cost || 0) - (b.cost || 0)));
}
function resolveRecommendedModelId({ userRecord = { roles: [] }, role = "generate", resolution = "", fallbackRole = "" } = {}) {
  const candidates = buildModelRecommendationList({ userRecord, role, resolution });
  if (candidates.length) return candidates[0].id;
  if (fallbackRole) {
    const fallback = sortedModelEntries(modelStore).find(([, m]) => m.active !== false && m.visible !== false && (m.role || "generate") === fallbackRole);
    return fallback?.[0] || "";
  }
  return "";
}
function ensureJob({ userId, workflowId, modelId, idempotencyKey, inputsHash, status = "queued", requestSnapshot = {} }) {
  const jobs = readJobs(); const now = new Date().toISOString(); const idem = String(idempotencyKey || "").trim();
  let existing = null;
  if (idem) existing = jobs.find(j => j.userId === userId && j.workflowId === workflowId && j.idempotencyKey === idem);
  if (!existing && inputsHash) existing = jobs.find(j => j.userId === userId && j.workflowId === workflowId && j.modelId === modelId && j.inputsHash === inputsHash && ["queued", "running", "validating", "model_call"].includes(j.status));
  if (existing) return { job: existing, reused: true };
  const job = {
    jobId: "job_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10),
    userId,
    workflowId,
    modelId,
    status,
    idempotencyKey: idem || "",
    inputsHash: inputsHash || "",
    costStatus: "none",
    outputs: [],
    error: null,
    providerId: "",
    providerStatus: "",
    adapterId: "",
    upstreamTaskId: "",
    submittedAt: null,
    lastPolledAt: null,
    recoveryMode: "none",
    requestSnapshot,
    createdAt: now,
    updatedAt: now,
  };
  jobs.unshift(job); saveJobs(jobs.slice(0, 2000)); return { job, reused: false };
}
function updateJob(jobId, patch) { const jobs = readJobs(); const idx = jobs.findIndex(j => j.jobId === jobId); if (idx < 0) return null; jobs[idx] = { ...jobs[idx], ...patch, updatedAt: new Date().toISOString() }; saveJobs(jobs); return jobs[idx]; }
function generationRouteSnapshot(modelId) {
  const config = resolveApiConfig(null, modelId);
  if (!config) return { routePlan: [], routeSkipped: [] };
  return {
    routePlan: config.routeBlocked ? [] : [config, ...(config.fallbacks || [])].map((item, index) => item.providerId || `channel-${index + 1}`),
    routeSkipped: Array.isArray(config.routeSkipReasons) ? config.routeSkipReasons : [],
  };
}
function generationRoutePlan(modelId) { return generationRouteSnapshot(modelId).routePlan; }
function sanitizeRouteAttemptError(value, max = 360) {
  return String(value || "")
    .replace(/Bearer\s+[^\s,;"']+/gi, "Bearer ***")
    .replace(/\b(?:sk|rk|ak)-[a-z0-9_-]{8,}\b/gi, "***")
    .replace(/([?&](?:key|token|api[-_]?key|signature|authorization)=)[^&\s]+/gi, "$1***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
function sanitizeRequestPath(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, "http://request.local").pathname.slice(0, 240);
  } catch {
    return raw.split(/[?#]/, 1)[0].slice(0, 240);
  }
}
function sanitizeRouteRequestMeta(value = {}) {
  const meta = value && typeof value === "object" ? value : {};
  const numeric = (input) => {
    const number = Number(input);
    return Number.isFinite(number) ? number : null;
  };
  return {
    providerModelId: String(meta.providerModelId || "").slice(0, 180),
    protocol: String(meta.protocol || "").slice(0, 120),
    requestPath: sanitizeRequestPath(meta.requestPath),
    method: String(meta.method || "POST").slice(0, 16),
    resolution: String(meta.resolution || "").slice(0, 40),
    size: String(meta.size || "").slice(0, 40),
    quality: String(meta.quality || "").slice(0, 40),
    ratio: String(meta.ratio || "").slice(0, 20),
    responseFormat: String(meta.responseFormat || "").slice(0, 40),
    referenceImageCount: numeric(meta.referenceImageCount),
    count: numeric(meta.count),
  };
}
function recordJobRouteAttempt(jobId, attempt = {}) {
  const jobs = readJobs();
  const idx = jobs.findIndex(job => job.jobId === jobId);
  if (idx < 0 || !attempt.providerId) return null;
  const attempts = Array.isArray(jobs[idx].routeAttempts) ? [...jobs[idx].routeAttempts] : [];
  const events = Array.isArray(jobs[idx].routeAttemptEvents) ? [...jobs[idx].routeAttemptEvents] : [];
  const existingIndex = attempts.findIndex(item => item.providerId === attempt.providerId);
  const previous = existingIndex >= 0 ? attempts[existingIndex] : { successes: 0, failures: 0 };
  const successes = Number(previous.successes || 0) + (attempt.status === "success" ? 1 : 0);
  const failures = Number(previous.failures || 0) + (attempt.status === "failed" ? 1 : 0);
  const next = {
    providerId: attempt.providerId,
    ...(attempt.providerLabel ? { providerLabel: sanitizeRouteAttemptError(attempt.providerLabel, 120) } : {}),
    index: Number.isFinite(Number(attempt.index)) ? Number(attempt.index) : attempts.length,
    status: successes > 0 ? "success" : "failed",
    successes,
    failures,
    attemptedAt: attempt.attemptedAt || new Date().toISOString(),
    ...sanitizeRouteRequestMeta(attempt.requestMeta),
  };
  if (attempt.status === "failed") {
    next.error = {
      code: sanitizeRouteAttemptError(attempt.errorCode || "", 120),
      message: sanitizeRouteAttemptError(attempt.error || "", 360),
    };
  }
  events.push({
    id: `route_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
    providerId: next.providerId,
    ...(next.providerLabel ? { providerLabel: next.providerLabel } : {}),
    index: next.index,
    status: attempt.status === "success" ? "success" : "failed",
    attemptedAt: next.attemptedAt,
    error: next.error || { code: "", message: "" },
    requestMeta: sanitizeRouteRequestMeta(attempt.requestMeta),
  });
  if (existingIndex >= 0) attempts[existingIndex] = next;
  else attempts.push(next);
  attempts.sort((a, b) => a.index - b.index);
  jobs[idx] = { ...jobs[idx], routeAttempts: attempts, routeAttemptEvents: events.slice(-100), updatedAt: new Date().toISOString() };
  saveJobs(jobs);
  providerRuntimePolicy.recordRouteAttempt({ jobId, ...attempt });
  return jobs[idx];
}
const INTERRUPTED_JOB_STATUSES = new Set(["running", "validating", "model_call", "recovering"]);
const RESUMABLE_UPSTREAM_ADAPTERS = new Set(["poyo-gpt-image2", "poyo-nano-banana-2"]);
const PROCESS_RESTARTED_UNKNOWN_RESULT = {
  code: "PROCESS_RESTARTED_UNKNOWN_RESULT",
  message: "服务更新时任务被中断，供应商可能仍已生成；本站未扣积分，可重新生成。",
};

function localizedGenerationError(message, code = "") {
  const text = String(message || "").trim();
  if (code === PROCESS_RESTARTED_UNKNOWN_RESULT.code) return PROCESS_RESTARTED_UNKNOWN_RESULT.message;
  if (code === "CONTENT_POLICY_REVIEW") return "内容被供应商安全审核拦截，如确认内容无异常可重试。";
  if (!text) return "图片生成失败，请稍后重试。";
  if (/timeout|timed out/i.test(text)) return "供应商响应超时，本站未扣积分，请稍后重试或切换线路。";
  if (/401|403|unauthori|forbidden|invalid.{0,12}(?:token|key)|鉴权/i.test(text)) return "供应商鉴权失败，管理员已可在后台查看原始错误。";
  if (/429|rate.?limit|quota|额度受限/i.test(text)) return "供应商请求频率或额度受限，请稍后重试或切换线路。";
  if (/\bbatch is not defined\b/i.test(text)) return "生成服务批次处理异常，本站已记录原始错误，请重新生成。";
  if (/canvas|persist|storage|too large|过大|保存失败|存储失败/i.test(text)) {
    return "图片已生成，但本站保存图片失败，积分已释放，请稍后重试。";
  }
  if (/API\s*返回|upstream|Poyo|generate image failed/i.test(text)) return "供应商请求失败，本站已记录原始错误，请稍后重试或切换线路。";
  if (/^[\u0000-\u007f\s\p{P}]+$/u.test(text)) {
    return "供应商请求失败，本站已记录原始错误，请稍后重试或切换线路。";
  }
  return text;
}

function localizedVideoGenerationError(message, { refunded = false } = {}) {
  const text = String(message || "").trim();
  const refundText = refunded ? "积分已退回，" : "";
  if (/image_download_(?:error|interrupted)|failed\s+to\s+download\s+(?:the\s+)?provided\s+image|connection\s+dropped\s+while\s+downloading/i.test(text)) {
    return `供应商下载参考图时连接中断，${refundText}可重新生成。`;
  }
  if (/unexpected\s+eof|econnreset|socket\s+hang\s+up|connection\s+(?:reset|closed|aborted)|network\s+error|fetch\s+failed|timeout|timed\s+out/i.test(text)) {
    return `供应商上游连接中断，${refundText}可重新生成。`;
  }
  if (/内容.*(?:安全|审核)|content.{0,20}(?:policy|moderation|safety)/i.test(text)) {
    return `内容被供应商安全审核拦截，${refundText}如确认内容无异常可重新生成。`;
  }
  if (!text || /^[\u0000-\u007f\s\p{P}]+$/u.test(text)) return `视频生成失败，${refundText}可重新生成。`;
  if (refunded && !/积分已退回/.test(text)) return `${text}（积分已退回）`;
  return text;
}

function writeGenerationCache(taskId, payload = {}) {
  const safeTaskId = String(taskId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeTaskId) return;
  try {
    const dir = join(DATA_DIR, "gen-cache");
    fs.mkdirSync(dir, { recursive: true });
    saveJSON(join(dir, `${safeTaskId}.json`), { id: safeTaskId, ...payload });
  } catch (error) {
    console.warn("[GEN-CACHE/WRITE]", error?.message || error);
  }
}

function recoverInterruptedJobs() {
  const jobs = readJobs();
  let changed = 0;
  for (const job of jobs) {
    if (job.status === "failed_recoverable" && job.error?.code === "PROCESS_RESTARTED") {
      job.providerStatus = job.providerStatus || "result_unknown";
      job.recoveryMode = "manual_retry";
      job.error = { ...PROCESS_RESTARTED_UNKNOWN_RESULT };
      job.updatedAt = new Date().toISOString();
      writeGenerationCache(job.resultTaskId, { status: "failed", error: job.error.message, code: job.error.code, jobId: job.jobId });
      changed++;
      continue;
    }
    if (INTERRUPTED_JOB_STATUSES.has(job.status)) {
      const canResume = Boolean(job.upstreamTaskId && RESUMABLE_UPSTREAM_ADAPTERS.has(job.adapterId));
      if (canResume) {
        job.status = "recovering";
        job.providerStatus = "recovering";
        job.recoveryMode = "upstream_poll";
        job.error = null;
      } else {
        job.status = "failed_recoverable";
        job.providerStatus = job.providerStatus || "result_unknown";
        job.recoveryMode = "manual_retry";
        job.error = { ...PROCESS_RESTARTED_UNKNOWN_RESULT };
        writeGenerationCache(job.resultTaskId, { status: "failed", error: job.error.message, code: job.error.code, jobId: job.jobId });
      }
      job.updatedAt = new Date().toISOString();
      changed++;
    }
  }
  if (changed) saveJobs(jobs);
  return changed;
}
const recoveredInterruptedJobCount = recoverInterruptedJobs();
function recordCreditLedgerOnce({ userId, jobId, chargeType = "main", type = "debit", amount, reason, idempotencyKey = "", meta = {} }) {
  const rows = readCreditLedger(); const key = jobId + ":" + chargeType; const existing = rows.find(r => r.dedupeKey === key); if (existing) return { entry: existing, reused: true };
  const entry = { id: "ledger_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10), userId, jobId, chargeType, type, amount, reason, idempotencyKey, dedupeKey: key, meta, createdAt: new Date().toISOString() };
  rows.unshift(entry); saveCreditLedger(rows.slice(0, 5000)); return { entry, reused: false };
}
function generationLifecycle(job, modelId, req) {
  return {
    onUpstreamRequest(info) {
      updateJob(job.jobId, {
        status: "model_call",
        providerId: info.providerId || "",
        providerStatus: "requesting",
        adapterId: info.adapterId || "",
        submittedAt: info.submittedAt || new Date().toISOString(),
        requestSnapshot: {
          ...(job.requestSnapshot || {}),
          ...(info.requestMeta || {}),
          providerId: info.providerId || job.providerId || "",
          providerModelId: info.requestMeta?.providerModelId || job.requestSnapshot?.providerModelId || "",
        },
        billingReservationId: req?._billingReservation?.id || "",
        quotaReservation: req?._channelFreeQuota || null,
      });
    },
    onUpstreamAccepted(info) {
      updateJob(job.jobId, {
        status: "model_call",
        providerId: info.providerId || "",
        providerStatus: info.status || "accepted",
        adapterId: info.adapterId || "",
        upstreamTaskId: info.taskId || "",
        submittedAt: info.acceptedAt || new Date().toISOString(),
        lastPolledAt: info.acceptedAt || new Date().toISOString(),
        recoveryMode: "upstream_poll",
        billingReservationId: req?._billingReservation?.id || "",
        quotaReservation: req?._channelFreeQuota || null,
      });
    },
    onUpstreamProgress(info) {
      updateJob(job.jobId, {
        providerId: info.providerId || "",
        providerStatus: info.status || "processing",
        adapterId: info.adapterId || "",
        upstreamTaskId: info.taskId || "",
        lastPolledAt: info.polledAt || new Date().toISOString(),
      });
    },
    onRouteAttempt(info) {
      recordJobRouteAttempt(job.jobId, info);
    },
    onCharged(info) {
      const ledger = recordCreditLedgerOnce({ userId: job.userId, jobId: job.jobId, chargeType: "generation", type: "debit", amount: info.totalCost, reason: "image_generate", idempotencyKey: job.idempotencyKey, meta: info });
      updateJob(job.jobId, { status: "model_call", costStatus: "charged", cost: info.totalCost, ledgerId: ledger.entry.id });
    },
    onRefunded(info) {
      recordCreditLedgerOnce({ userId: job.userId, jobId: job.jobId, chargeType: "generation_refund", type: "refund", amount: info.totalCost, reason: "image_generate_failed", idempotencyKey: job.idempotencyKey, meta: info });
      updateJob(job.jobId, { costStatus: "refunded" });
    },
    onCompleted(info) {
      const outputs = (info.outputs || []).map((item, index) => {
        const url = typeof item === "string" ? item : item?.url || "";
        return url.startsWith("data:") ? { index, type: "inline_image", bytesApprox: Math.floor(url.length * 0.75) } : { index, type: "image", url };
      });
      updateJob(job.jobId, { status: "completed", providerStatus: "completed", recoveryMode: "none", error: null, outputs, resultTaskId: info.taskId || "", completedAt: new Date().toISOString() });
    },
    onFailed(info) {
      const quota = req?._channelFreeQuota;
      if (quota?.count > 0) releaseFreeQuota(DATA_DIR, job.userId, quota.workflowId, quota.idempotencyKey, quota.date);
      const code = info.errorCode || "UPSTREAM_FAILED";
      updateJob(job.jobId, {
        status: info.refunded || info.terminal ? "failed" : "failed_recoverable",
        providerStatus: "failed",
        error: {
          code,
          message: localizedGenerationError(info.error, code),
          technicalMessage: sanitizeRouteAttemptError(info.error || "", 360),
        },
      });
    },
  };
}

function generationProviderCandidates(modelId) {
  const direct = [];
  const configured = resolveApiConfig(null, modelId);
  if (configured && !configured.routeBlocked) direct.push(configured, ...(configured.fallbacks || []));
  const seen = new Set();
  return direct.filter(item => {
    const key = `${item?.providerId || ""}:${item?.endpoint || ""}:${item?.model || ""}`;
    if (!item || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function releaseInterruptedJobResources(job, reason) {
  const reservationId = job.billingReservationId || job.resultTaskId || job.idempotencyKey || "";
  if (reservationId && job.userId) {
    try {
      releaseBillingReservation({ dataDir: DATA_DIR, userId: job.userId, userStore: adminUsers, jobId: reservationId, reason });
    } catch (error) {
      console.warn("[RECOVERY/BILLING/RELEASE]", { jobId: job.jobId, error: error?.message || error });
    }
  }
  const quota = job.quotaReservation;
  if (quota?.count > 0) {
    try { releaseFreeQuota(DATA_DIR, job.userId, quota.workflowId, quota.idempotencyKey, quota.date); } catch {}
  }
}

function recoveredReservationCreditCost(reservation) {
  let total = 0;
  for (const output of reservation?.outputs || []) {
    if (output.status !== "committed") continue;
    for (const source of output.sources || []) {
      if (["promo", "monthly", "permanent"].includes(source.type)) total += Number(source.amount || 0);
    }
  }
  return total;
}

async function resumeInterruptedUpstreamJob(job) {
  const candidates = generationProviderCandidates(job.modelId);
  const upstream = candidates.find(item => item.providerId === job.providerId);
  const adapterId = upstream ? resolveGenerationAdapterId(job.modelId, upstream) : "";
  if (!upstream || !RESUMABLE_UPSTREAM_ADAPTERS.has(adapterId)) {
    releaseInterruptedJobResources(job, "restart-provider-unavailable");
    const error = { ...PROCESS_RESTARTED_UNKNOWN_RESULT, technicalMessage: "Stored upstream provider is no longer configured" };
    updateJob(job.jobId, { status: "failed_recoverable", providerStatus: "result_unknown", recoveryMode: "manual_retry", costStatus: "released", error });
    writeGenerationCache(job.resultTaskId, { status: "failed", error: error.message, code: error.code, jobId: job.jobId });
    return;
  }

  updateJob(job.jobId, { status: "recovering", providerStatus: "recovering", recoveryMode: "upstream_poll", lastPolledAt: new Date().toISOString() });
  const result = await pollPoyoTask({
    upstream,
    taskId: job.upstreamTaskId,
    onProgress: info => updateJob(job.jobId, {
      status: "recovering",
      providerStatus: info.status || "processing",
      lastPolledAt: info.polledAt || new Date().toISOString(),
    }),
  });
  if (!result.images?.length) {
    const technicalMessage = String(result.error?.message || "Poyo recovery returned no images");
    const terminal = result.error?.code === "UPSTREAM_TASK_FAILED" || result.error?.code === "UPSTREAM_EMPTY_RESULT";
    const error = {
      code: terminal ? "UPSTREAM_RECOVERY_FAILED" : "UPSTREAM_RECOVERY_INCOMPLETE",
      message: terminal
        ? "供应商任务执行失败，本站未扣积分，可重新生成。"
        : "服务恢复后未能取回供应商结果，本站未扣积分，可重新生成。",
      technicalMessage: sanitizeRouteAttemptError(technicalMessage, 360),
    };
    releaseInterruptedJobResources(job, error.code.toLowerCase());
    updateJob(job.jobId, { status: "failed_recoverable", providerStatus: terminal ? "failed" : "result_unknown", recoveryMode: "manual_retry", costStatus: "released", error });
    writeGenerationCache(job.resultTaskId, { status: "failed", error: error.message, code: error.code, technicalError: error.technicalMessage, jobId: job.jobId });
    return;
  }

  const stored = await persistResultImagesForUser(job.userId, result.images);
  const expectedCount = Math.max(1, Number(job.requestSnapshot?.count || stored.length || 1));
  const reservationId = job.billingReservationId || job.resultTaskId || job.idempotencyKey || "";
  let latestReservation = null;
  if (reservationId) {
    try {
      for (let index = 0; index < expectedCount; index += 1) {
        const settlement = index < stored.length
          ? commitBillingOutput({ dataDir: DATA_DIR, userId: job.userId, userStore: adminUsers, jobId: reservationId, outputIndex: index })
          : releaseBillingOutput({ dataDir: DATA_DIR, userId: job.userId, userStore: adminUsers, jobId: reservationId, outputIndex: index, reason: "recovery-missing-output" });
        latestReservation = settlement.reservation;
      }
    } catch (error) {
      console.warn("[RECOVERY/BILLING/COMMIT]", { jobId: job.jobId, error: error?.message || error });
    }
  }
  const creditCost = recoveredReservationCreditCost(latestReservation);
  if (latestReservation) {
    const ledger = recordCreditLedgerOnce({
      userId: job.userId,
      jobId: job.jobId,
      chargeType: "generation",
      type: "debit",
      amount: creditCost,
      reason: "image_generate_recovered",
      idempotencyKey: job.idempotencyKey,
      meta: { recovered: true, reservationId, upstreamTaskId: job.upstreamTaskId, providerId: job.providerId },
    });
    if (!ledger.reused && creditCost > 0) {
      recordTransaction(job.userId, -creditCost, "consume", "AI image generation recovered", { modelId: job.modelId, reservationId });
    }
  }
  const outputs = stored.map((item, index) => ({ index, type: "image", url: item.url || item }));
  writeGenerationCache(job.resultTaskId, {
    status: "completed",
    images: stored.map(item => item.url || item),
    model: job.modelId,
    count: stored.length,
    userId: job.userId,
    recovered: true,
    createdAt: new Date().toISOString(),
  });
  updateJob(job.jobId, {
    status: "completed",
    providerStatus: "completed",
    recoveryMode: "completed",
    costStatus: latestReservation ? "charged" : job.costStatus,
    cost: latestReservation ? creditCost : job.cost,
    outputs,
    error: null,
    completedAt: new Date().toISOString(),
  });
  logApiCall("[GENERATION/RECOVERED]", { jobId: job.jobId, providerId: job.providerId, upstreamTaskId: job.upstreamTaskId, outputs: outputs.length });
}

async function resumeInterruptedUpstreamJobs() {
  const jobs = readJobs().filter(job => job.status === "recovering" && job.upstreamTaskId && RESUMABLE_UPSTREAM_ADAPTERS.has(job.adapterId));
  for (const job of jobs) {
    try { await resumeInterruptedUpstreamJob(job); }
    catch (error) {
      const detail = sanitizeRouteAttemptError(error?.message || error, 360);
      releaseInterruptedJobResources(job, "restart-recovery-exception");
      const publicError = { code: "UPSTREAM_RECOVERY_INCOMPLETE", message: "服务恢复后未能取回供应商结果，本站未扣积分，可重新生成。", technicalMessage: detail };
      updateJob(job.jobId, { status: "failed_recoverable", providerStatus: "result_unknown", recoveryMode: "manual_retry", costStatus: "released", error: publicError });
      writeGenerationCache(job.resultTaskId, { status: "failed", error: publicError.message, code: publicError.code, technicalError: detail, jobId: job.jobId });
      logApiCall("[GENERATION/RECOVERY/ERR]", { jobId: job.jobId, error: detail });
    }
  }
}
function getMembershipBenefits() { return loadBenefits(DATA_DIR); }
function resolveMembershipTier(user) { return effectiveMembership(user || {}, getMembershipBenefits()).tier; }
function membershipFeatures(tier) {
  const benefits = getMembershipBenefits();
  return benefits.tiers[tier]?.features || benefits.tiers.free.features;
}
function membershipSummary(user) { return effectiveMembership(user, getMembershipBenefits()); }
function quotaWorkflowIds(benefits) {
  const channelIds = new Set();
  for (const tier of TIERS) {
    for (const channelId of Object.keys(benefits.channelDailyFree?.[tier] || {})) channelIds.add(channelId);
  }
  return [
    ...Object.keys(benefits.workflows || {}),
    ...[...channelIds].map(channelId => `channel:${channelId}`),
  ];
}

const _hmacSecret = crypto.createHmac("sha256", ENC_KEY).update("api-key-hmac-v1").digest();
function generateKey() {
  const version = "v1";
  const entropy = crypto.randomBytes(32).toString("hex");
  const payload = version + ":" + entropy;
  const hmac = crypto.createHmac("sha256", _hmacSecret).update(payload).digest("hex").substring(0, 16);
  return "ak_" + version + "_" + entropy + "_" + hmac;
}
function verifyKeyIntegrity(key) {
  const parts = key.split("_");
  if (parts.length !== 4 || parts[0] !== "ak" || parts[1] !== "v1") return false;
  const payload = parts[1] + ":" + parts[2];
  const expected = crypto.createHmac("sha256", _hmacSecret).update(payload).digest("hex").substring(0, 16);
  try { return crypto.timingSafeEqual(Buffer.from(parts[3], "hex"), Buffer.from(expected, "hex")); } catch { return false; }
}

let keyStore = loadJSON(KEYS_FILE, {});
let modelStore = loadJSON(MODELS_FILE, {
  "mimov2.5": { name: "mimo-v2.5", type: "assistant", active: true, role: "selling-points" },
  "qwen-3.7-plus": { name: "qwen-3.7-plus", type: "domestic", active: true, role: "text" },
  "poyo-nano-banana-2": { name: "poyo-nano-banana-2", type: "internal", active: true, visible: false, role: "generate", channelId: "banana2-router" }
});

// 排序辅助函数
function getModelOrder(store) {
  const order = store._modelOrder || [];
  const keys = new Set(order);
  for (const [id] of Object.entries(store)) {
    if (id.startsWith('_')) continue;
    if (!keys.has(id)) order.push(id);
  }
  return order;
}
function sortedModelEntries(store) {
  const order = getModelOrder(store);
  const entries = Object.entries(store).filter(([k]) => !k.startsWith('_'));
  const entryMap = new Map(entries);
  const sorted = [];
  for (const id of order) {
    if (entryMap.has(id)) sorted.push([id, entryMap.get(id)]);
  }
  for (const [id, m] of entries) {
    if (!order.includes(id)) sorted.push([id, m]);
  }
  return sorted;
}

const modelRoutingService = createModelRoutingService({
  dataDir: DATA_DIR,
  getModelStore: () => modelStore,
  modelsFile: MODELS_FILE,
  validatePricing: validatePricingRule,
});
const adminResourceWorkspaceService = createAdminResourceWorkspaceService({
  modelRoutingService,
  getModelStore: () => modelStore,
  getPricingStore: () => loadJSON(join(DATA_DIR, "pricing.json"), {}),
  getStorageStatus: () => {
    const config = getOssStorageConfig();
    const validation = validateOssStorageConfig();
    return { configured: config.enabled === true, valid: validation.ok === true };
  },
});
// Independent canvas-import bounded context. Routing is supplied through the
// canonical model routing service; no legacy segmentation owner is referenced.
const canvasImportTaskService = createCanvasImportTaskService({ dataDir: DATA_DIR });
const canvasImportDecompositionService = createCanvasImportDecompositionService({ dataDir: DATA_DIR });
const canvasImportVisionProvider = createVisionJsonProvider({ routingService: modelRoutingService, logger: console });
canvasImportDecompositionService.registerProvider(canvasImportVisionProvider);
canvasImportTaskService.recoverOnRestart();
canvasImportTaskService.cleanup();
const canvasImportCleanupTimer = setInterval(() => {
  try { canvasImportTaskService.cleanup(); } catch {}
}, 6 * 60 * 60 * 1000);
canvasImportCleanupTimer.unref?.();
// Matting (透明抠图) reuses the existing /api/segment-image SAM3 route; requests
// from the canvas go through an independent serial rate-limited queue so they
// never stack on top of ordinary decomposition work.
const mattingQueue = createSimpleRateQueue({ concurrency: Number(process.env.CANVAS_MATTING_CONCURRENCY || 1) });
const providerRuntimePolicy = createProviderRuntimePolicy({ dataDir: DATA_DIR });
const providerHealthService = createProviderHealthService({
  dataDir: DATA_DIR,
  getModelStore: () => modelRoutingService.healthModelStore(modelStore),
  resolveBillingModelId: id => modelRoutingService.logicalModelIdForConnection(id) || resolveBillingModelId(id, modelStore),
  resolveProbeKind: inferProviderProbeKind,
  getRuntimePolicy: () => providerRuntimePolicy.getOverview(),
  // This calls one named provider directly and never charges credits. Manual video
  // checks persist their output under the administrator who started the check.
  runProbe: ({ modelId, probe, actorUserId }) => runProviderCapabilityProbe({
    modelId,
    modelStore: modelRoutingService.healthModelStore(modelStore),
    probe,
    adminGenerateImage,
    resolveApiConfig,
    publicAppUrl: env.PUBLIC_APP_URL,
    persistVideoResults: actorUserId ? async ({ urls, upstreamTaskId, model }) => {
      const stored = [];
      try {
        for (const url of urls) {
          const [item] = await persistResultImagesForUser(
            actorUserId,
            [{ url, kind: "video", mime: "video/mp4" }],
            {
              requireStored: true,
              remoteRequestForUrl: sourceUrl => buildVideoGenerationResultRequest(modelId, model, upstreamTaskId, sourceUrl),
            },
          );
          if (item) stored.push(item);
        }
      } catch (error) {
        await Promise.allSettled(stored.map(item => deleteCanvasImage(item.id, { userId: actorUserId })));
        throw error;
      }
      return stored.map(item => ({ id: item.id, assetId: item.id, url: item.url, kind: "video", mime: item.mime || "video/mp4", name: item.name || "provider-test-video.mp4" }));
    } : null,
  }),
  resolveOutput: liveVideoOutput,
});

function resolveRoutedBillingModelId(modelId, store = modelStore) {
  const requested = String(modelId || '').trim();
  if (!requested) return requested;
  const explicitOwner = store[requested]?.billingModelId;
  if (explicitOwner === 'self' || explicitOwner === requested) return requested;
  if (explicitOwner && store[explicitOwner]) return explicitOwner;
  const publicModelId = modelRoutingService.logicalModelIdForConnection(requested);
  return publicModelId || resolveBillingModelId(requested, store);
}

function modelOwnsPricing(modelId, store = modelStore) {
  const requested = String(modelId || '').trim();
  if (!requested) return false;
  const explicitOwner = String(store[requested]?.billingModelId || '').trim();
  if (explicitOwner === 'self' || explicitOwner === requested) return true;
  if (explicitOwner && store[explicitOwner]) return false;
  const routedOwner = modelRoutingService.logicalModelIdForConnection(requested);
  if (routedOwner === requested) return true;
  return !modelInheritsBilling(requested, store);
}

providerHealthService.start().catch(error => console.warn("[PROVIDER_HEALTH/START]", error?.message || error));

app.get("/api/provider-health/fixture.png", async (_req, res) => {
  try {
    const buffer = await providerProbeFixture();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.send(buffer);
  } catch {
    res.status(500).end();
  }
});

app.get("/api/provider-health/fixture.mp4", (_req, res) => {
  const fixture = join(__dirname, "public", "provider-health-video.mp4");
  try {
    const stat = fs.statSync(fixture);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.setHeader("Accept-Ranges", "bytes");
    fs.createReadStream(fixture).pipe(res);
  } catch {
    res.status(503).json({ error: "视频健康检查样本不可用" });
  }
});

async function tickProviderRuntimeRecovery() {
  for (const claim of providerRuntimePolicy.claimDueRecoveries()) {
    await executeProviderRuntimeClaim(claim, "cooldown");
  }
}
async function executeProviderRuntimeClaim(claim, source = "admin") {
  let record;
  try {
    const provider = providerHealthService.overview().providers.find(item => item.id === claim.providerModelId);
    const useBaseline = Boolean(provider?.baseline && provider?.baselineConfigurationMatches !== false);
    record = await providerHealthService.execute(claim.providerModelId, "circuit_recovery", { useBaseline, captureBaseline: !useBaseline });
  } catch (error) {
    record = { status: "failed", category: "executor_error", message: String(error?.message || error || "恢复验证异常") };
  }
  const result = providerRuntimePolicy.recordRecoveryResult(claim.providerModelId, record);
  logApiCall("[PROVIDER_RUNTIME/RECOVERY]", {
    source,
    providerModelId: claim.providerModelId,
    category: record?.category || "",
    status: record?.status || "failed",
    recovered: result?.recovered === true,
  });
  return { record, result };
}
setInterval(() => { tickProviderRuntimeRecovery().catch(error => console.warn("[PROVIDER_RUNTIME/RECOVERY]", error?.message || error)); }, 60_000).unref?.();
tickProviderRuntimeRecovery().catch(error => console.warn("[PROVIDER_RUNTIME/START]", error?.message || error));

const AGENT_REPAIR_BACKUP_DIR = join(DATA_DIR, "agent", "repair-backups");
function writeAgentRepairBackup(snapshot) {
  fs.mkdirSync(AGENT_REPAIR_BACKUP_DIR, { recursive: true });
  const id = `repair_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const file = join(AGENT_REPAIR_BACKUP_DIR, `${id}.json`);
  saveJSON(file, { id, createdAt: new Date().toISOString(), ...snapshot });
  return { id, file };
}
async function executeAgentRepairPlaybook(payload = {}, context = {}) {
  const playbookId = String(payload.playbookId || "");
  const providerModelId = String(payload.providerModelId || "").trim();
  if (playbookId !== "isolate_provider_and_verify_fallback") throw new Error("未授权的修复方案");
  const target = modelStore[providerModelId];
  if (!target || providerModelId.startsWith("_")) throw new Error("失败供应商模型不存在");
  if (target.active === false) throw new Error("失败供应商已停用，无需重复隔离");

  const health = providerHealthService.overview();
  const targetProvider = health.providers.find(item => item.id === providerModelId);
  if (!targetProvider) throw new Error("失败供应商未纳入健康检查，拒绝自动修改");
  const baselineAgeMs = Date.now() - Date.parse(targetProvider.baseline?.capturedAt || 0);
  if (!targetProvider.baseline || !Number.isFinite(baselineAgeMs) || baselineAgeMs > 36 * 60 * 60 * 1000) {
    throw new Error("失败供应商缺少 36 小时内的可用基线，拒绝自动隔离");
  }
  if (targetProvider.baselineConfigurationMatches === false) {
    throw new Error("失败供应商配置已在成功基线后变化，需重新健康测试后才能自动隔离");
  }
  const fallback = health.providers.find(item => (
    item.id !== providerModelId
    && item.logicalModelId === targetProvider.logicalModelId
    && item.active
    && item.credentialConfigured
    && item.baseline
    && item.baselineConfigurationMatches !== false
    && Date.now() - Date.parse(item.baseline.capturedAt || 0) <= 36 * 60 * 60 * 1000
  ));
  if (!fallback) throw new Error("未找到同一逻辑模型的可验证备用供应商；未执行隔离");

  const backup = writeAgentRepairBackup({
    playbookId,
    providerModelId,
    sourceActionId: context.actionId || "",
    sourceUserId: context.userId || "",
    before: { active: target.active !== false, visible: target.visible !== false },
    validationProviderModelId: fallback.id,
  });
  await updateModelFlags({ modelId: providerModelId, active: false }, { ...context, source: "agent_repair" });

  let validation;
  try {
    validation = await providerHealthService.execute(fallback.id, "agent_repair", { useBaseline: true, captureBaseline: false });
  } catch (error) {
    validation = { status: "failed", category: "executor_error", message: String(error?.message || error || "验证异常") };
  }
  if (validation?.status !== "success") {
    await updateModelFlags({ modelId: providerModelId, active: backup.before.active }, { ...context, source: "agent_repair_rollback" });
    logApiCall("[AGENT/REPAIR/ROLLED_BACK]", {
      actionId: context.actionId || "",
      providerModelId,
      fallbackProviderModelId: fallback.id,
      backupId: backup.id,
      validationStatus: validation?.status || "failed",
      category: validation?.category || "",
    });
    return {
      ok: false,
      rolledBack: true,
      backupId: backup.id,
      providerModelId,
      fallbackProviderModelId: fallback.id,
      validation: { status: validation?.status || "failed", category: validation?.category || "", message: String(validation?.message || "").slice(0, 300) },
    };
  }
  logApiCall("[AGENT/REPAIR/COMPLETED]", {
    actionId: context.actionId || "",
    providerModelId,
    fallbackProviderModelId: fallback.id,
    backupId: backup.id,
    validationStatus: validation.status,
  });
  return {
    ok: true,
    rolledBack: false,
    backupId: backup.id,
    providerModelId,
    fallbackProviderModelId: fallback.id,
    validation: { status: validation.status, category: validation.category || "success", recordId: validation.id || "" },
  };
}

async function executeAgentProviderRecovery(payload = {}, context = {}) {
  const providerModelId = String(payload.providerModelId || "").trim();
  const target = modelStore[providerModelId];
  if (!target || providerModelId.startsWith("_")) throw new Error("供应商模型不存在");
  if (target.active !== false) throw new Error("供应商当前已启用，无需恢复");

  const health = providerHealthService.overview();
  const provider = health.providers.find(item => item.id === providerModelId);
  if (!provider) throw new Error("供应商未纳入健康检查，拒绝恢复");
  if (!provider.credentialConfigured) throw new Error("供应商未配置凭证，拒绝恢复");
  const baselineAgeMs = Date.now() - Date.parse(provider.baseline?.capturedAt || 0);
  if (!provider.baseline || !Number.isFinite(baselineAgeMs) || baselineAgeMs > 36 * 60 * 60 * 1000) {
    throw new Error("供应商缺少 36 小时内的可用基线，拒绝恢复");
  }
  if (provider.baselineConfigurationMatches === false) {
    throw new Error("供应商配置已在成功基线后变化，需重新健康测试后才能恢复");
  }

  const backup = writeAgentRepairBackup({
    playbookId: "restore_provider_baseline",
    providerModelId,
    sourceActionId: context.actionId || "",
    sourceUserId: context.userId || "",
    before: { active: false, visible: target.visible !== false },
    validationProviderModelId: providerModelId,
  });
  let validation;
  try {
    validation = await providerHealthService.execute(
      providerModelId,
      "agent_recovery",
      { useBaseline: true, captureBaseline: false, allowInactive: true },
    );
  } catch (error) {
    validation = { status: "failed", category: "executor_error", message: String(error?.message || error || "验证异常") };
  }
  if (validation?.status !== "success") {
    logApiCall("[AGENT/RECOVERY/FAILED]", {
      actionId: context.actionId || "",
      providerModelId,
      backupId: backup.id,
      validationStatus: validation?.status || "failed",
      category: validation?.category || "",
    });
    return {
      ok: false,
      rolledBack: true,
      backupId: backup.id,
      providerModelId,
      validation: { status: validation?.status || "failed", category: validation?.category || "", message: String(validation?.message || "").slice(0, 300) },
    };
  }
  await updateModelFlags({ modelId: providerModelId, active: true }, { ...context, source: "agent_recovery" });
  logApiCall("[AGENT/RECOVERY/COMPLETED]", {
    actionId: context.actionId || "",
    providerModelId,
    backupId: backup.id,
    validationStatus: validation.status,
  });
  return {
    ok: true,
    rolledBack: false,
    backupId: backup.id,
    providerModelId,
    validation: { status: validation.status, category: validation.category || "success", recordId: validation.id || "" },
  };
}

async function executeAgentProviderProbe(payload = {}, context = {}) {
  const providerModelId = String(payload.providerModelId || "").trim();
  const target = modelStore[providerModelId];
  if (!target || providerModelId.startsWith("_")) throw new Error("供应商模型不存在");
  if (target.active === false) throw new Error("供应商当前已停用，请使用复测并恢复");
  const health = providerHealthService.overview();
  const provider = health.providers.find(item => item.id === providerModelId);
  if (!provider) throw new Error("供应商未纳入健康检查，拒绝测试");
  if (!provider.credentialConfigured) throw new Error("供应商未配置凭证，拒绝测试");
  const record = await providerHealthService.execute(providerModelId, "agent_manual", { captureBaseline: true });
  logApiCall("[AGENT/PROBE]", {
    actionId: context.actionId || "",
    providerModelId,
    status: record?.status || "failed",
    category: record?.category || "",
    recordId: record?.id || "",
  });
  return {
    ok: record?.status === "success",
    providerModelId,
    probe: {
      status: record?.status || "failed",
      category: record?.category || "",
      message: String(record?.message || "").slice(0, 300),
      recordId: record?.id || "",
      completedAt: record?.completedAt || "",
      resolution: record?.resolution || "",
      ratio: record?.ratio || "",
      quality: record?.quality || "",
      durationMs: Number(record?.durationMs || 0),
      outputCount: Number(record?.outputCount || 0),
    },
  };
}

async function executeAgentRuntimeIsolation(payload = {}, context = {}) {
  const providerModelId = String(payload.providerModelId || "").trim();
  const provider = providerHealthService.overview().providers.find(item => item.id === providerModelId);
  if (!provider) throw new Error("供应商模型不存在");
  const result = providerRuntimePolicy.openCircuit(providerModelId, {
    cooldownMinutes: payload.cooldownMinutes,
    reason: payload.reason,
    source: `agent:${context.actionId || context.userId || "unknown"}`,
  });
  logApiCall("[AGENT/RUNTIME_ISOLATE]", { actionId: context.actionId || "", providerModelId, retryAt: result.retryAt });
  return { ok: true, ...result };
}

async function executeAgentRuntimeRecovery(payload = {}, context = {}) {
  const providerModelId = String(payload.providerModelId || "").trim();
  const claim = providerRuntimePolicy.claimRecovery(providerModelId, { force: true, source: `agent:${context.actionId || context.userId || "unknown"}` });
  const recovery = await executeProviderRuntimeClaim(claim, "agent");
  return { ok: recovery.result?.recovered === true, providerModelId, ...recovery };
}

const modelAdapterAudit = auditModelAdapterCoverage(modelStore);
if (modelAdapterAudit.missing.length) {
  console.warn("[MODEL/ADAPTER/MISSING]", modelAdapterAudit.missing.map(item => `${item.id}:${item.role}`).join(", "));
}

if (Object.keys(keyStore).length === 0) {
  const initKeyId = crypto.randomUUID();
  const initKey = generateKey();
  keyStore[initKeyId] = {
    key: initKey, name: "��ʼ��Կ", credits: 0, totalUsed: 0,
    createdAt: new Date().toISOString(), expiresAt: null, lastRotatedAt: new Date().toISOString(),
    keyVersion: "v1", boundIp: null,
    models: Object.keys(modelStore).filter(k => modelStore[k].active && modelStore[k].role !== "selling-points"),
  };
  saveJSON(KEYS_FILE, keyStore);
  console.log("[KEY] Initial key created (0 credits, awaiting IP binding)");
  console.log("[KEY] Key prefix: " + initKey.substring(0, 12) + "...");
}

const agentSkillStore = createAgentSkillStore({
  dataDir: DATA_DIR,
  bundledRoot: join(root, "server", "skills"),
});

function prepareGenerationSkillContext(req) {
  if (req._generationSkillContext) return req._generationSkillContext;
  const prompt = String(req.body?.prompt || "");
  const hasImages = [req.body?.referenceImages, req.body?.images, req.body?.imageIds, req.body?.fileIds]
    .some((items) => Array.isArray(items) && items.length > 0);
  const matches = agentSkillStore.resolveAutomatic("frontend", {
    text: prompt,
    hasImages,
    workflow: "image_generation",
  });
  const context = buildImageGenerationSkillContext(matches, { hasImages });
  req._generationSkillContext = context;
  if (context.names.length) {
    logApiCall("[GENERATE/SKILL/AUTO]", {
      userId: req.user?.id || "",
      skills: context.names,
      reasons: context.reasons,
    });
  }
  return context;
}

function generationRequestReferenceCount(body = {}) {
  const counts = [body.referenceImages, body.images, body.imageIds, body.fileIds, body.referenceImageUrls]
    .map(value => Array.isArray(value) ? value.filter(Boolean).length : 0);
  return Math.max(0, ...counts);
}

function prepareGenerationSubmission(req, input = {}) {
  const context = prepareGenerationSkillContext(req);
  const audit = auditImageGenerationSubmission({
    matches: context.matches,
    input: {
      prompt: input.prompt ?? req.body?.prompt,
      platform: input.platform ?? req.body?.platform,
      category: input.subCategory ?? req.body?.subCategory,
      assetEcosystem: input.assetEcosystem ?? req.body?.assetEcosystem ?? req.body?.asset_ecosystem,
      ratio: input.ratio ?? req.body?.ratio,
      modelId: input.modelId || req.body?.modelId,
      referenceCount: input.referenceCount ?? generationRequestReferenceCount(req.body),
      promptSource: req.body?._source || req.body?.source || "direct",
    },
  });
  req._generationAudit = audit;
  return audit;
}

function generationAuditSnapshot(audit = {}) {
  return {
    auditDecision: audit.decision || "",
    matchedRuleRefs: Array.isArray(audit.matchedRuleRefs) ? audit.matchedRuleRefs : [],
    promptMode: audit.promptMode || audit.mode || "",
    promptSource: audit.promptSource || "",
    promptLength: Number(audit.promptLength || 0),
    promptHash: audit.promptHash || "",
    hasReferences: audit.hasReferences === true,
    appliedSkills: Array.isArray(audit.appliedSkills) ? audit.appliedSkills : [],
  };
}

function recordGenerationAudit(job, audit) {
  if (!job?.jobId || !audit) return;
  const snapshot = generationAuditSnapshot(audit);
  updateJob(job.jobId, {
    audit: snapshot,
    requestSnapshot: { ...(job.requestSnapshot || {}), ...snapshot },
  });
}

const adminAgentService = createAdminAgentService({
  dataDir: DATA_DIR,
  apiLogFile: API_LOG,
  promptLogFile: PROMPT_LOG,
  skillRoot: agentSkillStore.getSkillRoots("maintenance"),
  getMaintenanceConfig,
  readJobs,
  getModelStore: () => modelStore,
  getProviderHealthSummary: () => providerHealthService.agentSummary(),
  getProviderHealthOverview: () => providerHealthService.overview(),
  getIncidentOverview: () => ({ reconciliation: reconcileBillingReservations({ dataDir: DATA_DIR, userStore: adminUsers, jobs: readJobs(), apply: false }) }),
  applyMaintenance: (payload, context) => applyMaintenanceChange(payload, { ...context, source: "agent" }),
  updateModelFlags: (payload, context) => updateModelFlags(payload, { ...context, source: "agent" }),
  executeRepairPlaybook: (payload, context) => executeAgentRepairPlaybook(payload, context),
  executeProviderRecovery: (payload, context) => executeAgentProviderRecovery(payload, context),
  executeProviderProbe: (payload, context) => executeAgentProviderProbe(payload, context),
  executeRuntimeIsolation: (payload, context) => executeAgentRuntimeIsolation(payload, context),
  executeRuntimeRecovery: (payload, context) => executeAgentRuntimeRecovery(payload, context),
});
const openClawAgentBridge = createOpenClawAgentBridge({
  getConfig: options => adminAgentService.getConfig(options),
  adminAgentService,
});
const clawBotAgentChannel = createClawBotAgentChannel({
  dataDir: DATA_DIR,
  adminAgentService,
});

function publicClawBotAgentStatus() {
  const status = clawBotAgentChannel.status();
  const credentialsReady = Boolean(status.apiReady && status.authorizedSenderBound);
  // Auth-file fields alone can remain after QR-login loop; only mark online when session not known offline.
  const loggedIn = credentialsReady && status.sessionAlive !== false;
  const sendReady = status.sendReady;
  const canSend = loggedIn && status.contextReady && sendReady !== false;
  const message = status.primaryMessage
    || (status.sessionAlive === false
      ? (status.sessionMessage || "ClawBot 已掉线，需要重新登录")
      : (status.sendMessage || status.sessionMessage || ""));
  return {
    autoDiscovered: status.configured,
    loggedIn,
    contextReady: Boolean(status.contextReady && status.sessionAlive !== false),
    listening: status.listening,
    incomingCount: status.incomingCount,
    blockedCount: status.blockedCount,
    lastIncomingAt: status.lastIncomingAt,
    lastSentAt: status.lastSentAt,
    hasError: Boolean(status.hasError || status.sessionAlive === false || sendReady === false),
    sessionState: status.sessionState || "unknown",
    sendReady: sendReady == null ? null : Boolean(sendReady),
    sendState: status.sendState || "unknown",
    canSend: Boolean(canSend),
    selfHealCount: Number(status.selfHealCount || 0),
    lastSelfHealAt: status.lastSelfHealAt || null,
    message,
    hasLoginQr: Boolean(status.hasLoginQr),
    loginQrUpdatedAt: status.loginQrUpdatedAt || null,
    loginQrExpired: Boolean(status.loginQrExpired),
  };
}
// ������ Auth Middleware ������
async function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return res.status(401).json({ error: "Missing token" });
  try {
    const jwt = await import("jsonwebtoken");
    const payload = jwt.default.verify(auth.slice(7), env.JWT_ACCESS_SECRET);
    // 角色以数据库最新值为准：token 里的 roles 可能是被授权之前签发的，
    // 按 token 判定会让已经是管理员的账号被 requireRole / 维护模式挡住
    req.user = { id: payload.sub, roles: liveRolesFor(payload.sub, payload.roles) };
    next();
  } catch { return res.status(401).json({ error: "Invalid token" }); }
}

// ������ JWT Auth Middleware ������
// 校验 Authorization: Bearer <JWT>，走用户积分系统
function keyAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "缺少登录凭证，请先登录" });
  }
  const token = authHeader.slice(7);
  try {
    const payload = verifyAccessToken(token);
    const userId = payload.sub;

    const userRecord = adminUsers.findById(userId);
    if (!userRecord) return res.status(401).json({ error: "用户不存在" });
    // 以数据库里的最新角色为准：token 里的角色可能在授权之前签发，按 token 判定会把管理员挡在维护模式之外
    req.user = { id: userId, roles: liveRolesFor(userId, payload.roles) };
    req.keyId = "user:" + userId;
    req.keyData = { credits: userRecord.credits || 0, totalUsed: 0, userId };
    req._directUserCredit = true;
    return next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({ error: "登录已过期，请重新登录", code: "TOKEN_EXPIRED" });
    }
    return res.status(401).json({ error: "无效的登录凭证" });
  }
}

// ������ Credit Pricing ������
const CREDIT_PRICING = { "1K": 5, "2K": 11, "4K": 15 };

function resourcePricingCategoryForModel(model = {}) {
  const role = String(model.role || "").toLowerCase();
  if (role === VIDEO_GENERATE_ROLE) return "video";
  if ([VIDEO_UNDERSTANDING_ROLE, "vision", "ocr", "multimodal"].includes(role)) return "multimodal";
  if (["text", "selling-points"].includes(role)) return "reasoning";
  return "image";
}

function buildResourcePricingBreakdown(modelId, model, input = {}) {
  if (!model?.resourcePricing) return null;
  const category = model.resourcePricing.category || resourcePricingCategoryForModel(model);
  const size = String(input.resolution || input.size || "");
  const dimensions = size.match(/^(\d+)x(\d+)$/i);
  const width = dimensions ? Number(dimensions[1]) : Number(input.width || 0);
  const height = dimensions ? Number(dimensions[2]) : Number(input.height || 0);
  const referenceImageCount = [input.images, input.referenceImages, input.imageIds, input.fileIds, input.referenceImageUrls]
    .reduce((total, rows) => total + (Array.isArray(rows) ? rows.filter(Boolean).length : 0), 0);
  const referenceVideoRows = Array.isArray(input.referenceVideoUrls)
    ? input.referenceVideoUrls.filter(Boolean)
    : Array.isArray(input.reference_video_urls) ? input.reference_video_urls.filter(Boolean) : [];
  const referenceVideoAssetIds = Array.isArray(input.referenceVideoAssetIds) ? input.referenceVideoAssetIds : [];
  const referenceVideoInputs = referenceVideoRows.length ? referenceVideoRows : referenceVideoAssetIds;
  const suppliedReferenceVideoDurations = Array.isArray(input.referenceVideoDurations)
    ? input.referenceVideoDurations
    : Array.isArray(input.reference_video_durations) ? input.reference_video_durations : [];
  const referenceVideoDurations = suppliedReferenceVideoDurations.length || !input.userId
    ? suppliedReferenceVideoDurations
    : referenceVideoInputs.map((urlOrId, index) => {
      const imageId = referenceVideoAssetIds[index] || extractCanvasImageId(urlOrId);
      const stored = imageId ? getCanvasImage(imageId) : null;
      return stored && String(stored.userId) === String(input.userId)
        ? Math.max(0, Number(stored.layout?._duration) || 0)
        : 0;
    });
  const fallbackReferenceVideoSeconds = 15;
  const referenceVideoSeconds = referenceVideoInputs.reduce((total, _row, index) => {
    const duration = Number(referenceVideoDurations[index]);
    return total + (Number.isFinite(duration) && duration > 0 ? Math.min(3600, Math.ceil(duration)) : fallbackReferenceVideoSeconds);
  }, 0);
  const mediaType = String(input.mediaType || "").trim().toLowerCase();
  const duration = Math.max(1, Math.ceil(Number(input.duration || input.durationSeconds || 0) || 1));
  const normalizedResolution = category === "image" ? normalizeResolutionKey(input.resolution || input.size || "") : String(input.resolution || input.size || "");
  const quote = quotePricingRule(model.resourcePricing, {
    count: 1,
    width,
    height,
    pixels: width * height,
    megapixels: width && height ? (width * height) / 1_000_000 : 0,
    quality: input.quality || "",
    resolution: normalizedResolution,
    ratio: input.ratio || input.aspect_ratio || "",
    duration,
    referenceImageCount,
    referenceVideoCount: referenceVideoInputs.length,
    referenceVideoSeconds,
    inputTokens: input.inputTokens || 0,
    outputTokens: input.outputTokens || 0,
    cachedTokens: input.cachedTokens || 0,
    imageCount: mediaType === "image" ? 1 : referenceImageCount,
    videoSeconds: mediaType === "video" ? duration : (input.videoSeconds || input.duration || 0),
    audioSeconds: input.audioSeconds || 0,
  });
  return {
    modelId,
    requestedModelId: modelId,
    globalBase: 0,
    modelExtra: 0,
    resolutionSurcharge: 0,
    total: quote.amount,
    resolutionKey: category === "video"
      ? String(input.resolution || input.size || "")
      : normalizeResolutionKey(input.resolution || input.size || ""),
    quality: String(input.quality || ""),
    resourcePricing: { category: quote.category, mode: quote.mode },
  };
}

function creditPreCheck(modelId) {
  return (req, res, next) => {
    const billingModelId = resolveRoutedBillingModelId(modelId, modelStore);
    const requestedQuality = String(req.body?.quality || "").trim().toLowerCase();
    if (isGptImage2ModelId(billingModelId, modelStore[billingModelId]) && requestedQuality && requestedQuality !== "low") {
      const referenceImageCount = [req.body?.referenceImages, req.body?.images, req.body?.imageIds, req.body?.fileIds]
        .reduce((count, entries) => count + (Array.isArray(entries) ? entries.filter(Boolean).length : 0), 0);
      const routeConfig = resolveApiConfig(req.keyData, billingModelId, {
        operation: referenceImageCount > 0 ? "image-to-image" : "text-to-image",
        resolution: req.body?.resolution || req.body?.size || "",
        quality: requestedQuality,
        ratio: req.body?.ratio || "",
        referenceImageCount,
      });
      if (!routeConfig || routeConfig.routeBlocked) {
        const error = { code: "QUALITY_ROUTE_UNAVAILABLE", message: `当前没有支持 ${requestedQuality} 质量的可用线路` };
        req._onPrecheckFailed?.(error);
        return res.status(503).json({ error: error.message, code: error.code, quality: requestedQuality });
      }
    }
    const userRecord = req.user?.id ? adminUsers.findById(req.user.id) : null;
    const tier = userRecord ? resolveMembershipTier(userRecord) : getUserTier(req.user?.roles || []);
    const n = parseInt((req.body && (req.body.n ?? req.body.count)) || 1);
    if (!enforceModelAccess(req, res, billingModelId, { count: n })) {
      req._onPrecheckFailed?.({ code: "MEMBERSHIP_ACCESS_DENIED", message: "会员权限不足" });
      return;
    }
    const reso = req.body.resolution || "1024x1024";
    const billingModel = modelStore[billingModelId] || {};
    const resourcePricingBreakdown = buildResourcePricingBreakdown(billingModelId, billingModel, { ...(req.body || {}), userId: req.user?.id });
    if (billingModel.role === "generate" && !resourcePricingBreakdown) {
      req._onPrecheckFailed?.({ code: "IMAGE_PRICING_UNAVAILABLE", message: "当前图片模型尚未配置用户收费模板" });
      return res.status(400).json({ error: "当前图片模型尚未配置用户收费模板", code: "IMAGE_PRICING_UNAVAILABLE" });
    }
    if ([VIDEO_UNDERSTANDING_ROLE, "multimodal"].includes(billingModel.role) && !resourcePricingBreakdown) {
      req._onPrecheckFailed?.({ code: "MEDIA_PRICING_UNAVAILABLE", message: "当前视觉推理模型尚未配置用户收费模板" });
      return res.status(400).json({ error: "当前视觉推理模型尚未配置用户收费模板", code: "MEDIA_PRICING_UNAVAILABLE" });
    }
    if (billingModel.role === VIDEO_GENERATE_ROLE && !resourcePricingBreakdown) {
      req._onPrecheckFailed?.({ code: "VIDEO_PRICING_UNAVAILABLE", message: "当前视频模型尚未配置用户收费模板" });
      return res.status(400).json({ error: "当前视频模型尚未配置用户收费模板", code: "VIDEO_PRICING_UNAVAILABLE" });
    }
    const costBreakdown = resourcePricingBreakdown || getModelCostBreakdown(billingModelId, tier, reso, requestedQuality, req.body || {});
    if (!costBreakdown) {
      req._onPrecheckFailed?.({ code: "MODEL_PRICING_UNAVAILABLE", message: "当前模型尚未配置显性用户收费模板" });
      return res.status(400).json({ error: "当前模型尚未配置显性用户收费模板", code: "MODEL_PRICING_UNAVAILABLE" });
    }
    const perImage = costBreakdown.total;
    const resolutionKey = resourcePricingBreakdown?.resourcePricing?.category === "video"
      ? String(req.body?.resolution || "")
      : normalizeResolutionKey(reso) || "1K";
    if (req._directUserCredit && userRecord) {
      const hasReference = [
        req.body?.images,
        req.body?.referenceImages,
        req.body?.imageIds,
        req.body?.fileIds,
        req.body?.referenceImageUrls,
      ].some(value => Array.isArray(value) && value.length > 0);
      const workflow = resourcePricingBreakdown?.resourcePricing?.category === "video"
        ? "video-generate"
        : resourcePricingBreakdown?.resourcePricing?.category === "multimodal"
          ? "media-description"
          : (hasReference ? "image-to-image" : "text-to-image");
      const operation = String(req._billingOperation || req.body?.billingOperation || workflow).trim().toLowerCase();
      const jobId = String(req.body?._taskId || req.body?.idempotencyKey || req._quotaIdempotencyKey || crypto.randomUUID());
      req.body._taskId ||= jobId;
      try {
        const reservation = reserveBilling({
          dataDir: DATA_DIR,
          user: userRecord,
          userStore: adminUsers,
          jobId,
          request: {
            billingModelId,
            workflow,
            operation,
            resolution: resourcePricingBreakdown?.resourcePricing?.category === "multimodal" ? "" : reso,
            resolutionKey,
            quality: costBreakdown.quality || requestedQuality || "default",
            durationSeconds: resourcePricingBreakdown?.resourcePricing?.category === "video" ? Number(req.body?.duration || 0) : 0,
            count: n,
            unitCost: perImage,
          },
        });
        const currentUser = adminUsers.findById(req.user.id) || userRecord;
        req.keyData.credits = Number(currentUser.credits || 0);
        req._billingReservation = reservation;
        req._creditCost = {
          modelId: billingModelId,
          requestedModelId: modelId,
          perImage,
          totalCost: reservation.totals.promoCredits + reservation.totals.monthlyCredits + reservation.totals.permanentCredits,
          count: n,
          paidCount: n,
          freeCount: reservation.totals.timesCardUses,
          resolution: resourcePricingBreakdown?.resourcePricing?.category === "multimodal" ? "" : reso,
          resolutionKey,
          quality: costBreakdown.quality,
          costBreakdown,
          settlement: reservation.totals,
        };
        logApiCall("[BILLING/RESERVE]", { userId: req.user.id, jobId, model: billingModelId, resolutionKey, summary: reservation.summaryText });
        return next();
      } catch (error) {
        const currentUser = adminUsers.findById(req.user.id) || userRecord;
        req._onPrecheckFailed?.({ code: "INSUFFICIENT_CREDITS", billingCode: error.code || "INSUFFICIENT_BILLING_RESOURCES", message: error.message, needed: error.needed, remaining: error.remaining });
        return res.status(402).json({
          error: "积分或次数不足",
          code: "INSUFFICIENT_CREDITS",
          billingCode: error.code || "INSUFFICIENT_BILLING_RESOURCES",
          needed: error.needed || 0,
          remaining: error.remaining ?? Number(currentUser.credits || 0),
        });
      }
    }
    const quotaBefore = userRecord
      ? getModelQuotaSnapshot(DATA_DIR, userRecord, billingModelId, resolutionKey)
      : { workflowId: `channel:${billingModelId}:${resolutionKey}`, remaining: 0, source: "resolution" };
    const workflowId = quotaBefore.workflowId;
    const freeCount = Math.min(n, Math.max(0, Number(quotaBefore.remaining || 0)));
    const paidCount = Math.max(0, n - freeCount);
    const totalCost = perImage * paidCount;
    const remaining = req.keyData.credits - req.keyData.totalUsed;
    if (remaining < totalCost) {
      logApiCall("[CREDIT/PRE-CHECK/FAIL]", { keyId: req.keyId, model: billingModelId, requestedModel: modelId, needed: totalCost, remaining, resolution: reso, costBreakdown });
      req._onPrecheckFailed?.({ code: "INSUFFICIENT_CREDITS", message: "积分不足", needed: totalCost, remaining });
      return res.status(402).json({ error: "Insufficient credits", needed: totalCost, remaining });
    }
    if (freeCount > 0 && userRecord) {
      const idempotencyKey = req._quotaIdempotencyKey || req.body?.idempotencyKey || req.body?._taskId || `${billingModelId}:${Date.now()}`;
      const quota = consumeFreeQuota(DATA_DIR, userRecord, workflowId, idempotencyKey, freeCount);
      req._channelFreeQuota = { workflowId, idempotencyKey, date: quota.date, count: quota.consumedCount || 0 };
    }
    req._creditCost = { modelId: billingModelId, requestedModelId: modelId, perImage, totalCost, count: n, paidCount, freeCount, resolution: reso, resolutionKey, quality: costBreakdown.quality, quotaWorkflowId: workflowId, costBreakdown };
    logApiCall("[CREDIT/PRE-CHECK/PASS]", { keyId: req.keyId, model: billingModelId, requestedModel: modelId, needed: totalCost, remaining, resolution: reso, costBreakdown });
    next();
  };
}

// ═══ Tiered Pricing ═══
function getUserTier(roles) {
  return "free";
}

function normalizeResolutionKey(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^(?:1|2|3|4)\s*k$/i.test(raw) || /\d{3,5}\s*[x×]\s*\d{3,5}/i.test(raw)) {
    return normalizeImageResolutionTier(raw);
  }
  return raw.toUpperCase();
}

function getModelCostBreakdown(modelId, _userTier, resolution, quality = "low", input = {}) {
  const requestedModelId = modelId;
  modelId = resolveRoutedBillingModelId(modelId, modelStore);
  const model = modelStore[modelId];
  const resourcePricing = buildResourcePricingBreakdown(modelId, model, {
    count: 1,
    ...input,
    resolution: input.resolution ?? resolution,
    quality: input.quality ?? quality,
  });
  return resourcePricing ? { ...resourcePricing, requestedModelId } : null;
}

function normalizeVideoCapabilities(input = {}, fallback = {}) {
  const source = input && typeof input === "object" ? input : {};
  const durationOptionsSource = Array.isArray(source.durationOptions) ? source.durationOptions : fallback.durationOptions;
  const durationOptions = Array.isArray(durationOptionsSource)
    ? [...new Set(durationOptionsSource.map(Number).filter(value => Number.isFinite(value) && value >= 1 && value <= 60).map(Math.round))].sort((left, right) => left - right)
    : [];
  const rawMin = Number(source.durationMin ?? fallback.durationMin ?? durationOptions[0] ?? 1);
  const rawMax = Number(source.durationMax ?? fallback.durationMax ?? durationOptions.at(-1) ?? 15);
  const durationMin = Math.min(60, Math.max(1, Number.isFinite(rawMin) ? Math.round(rawMin) : 1));
  const durationMax = Math.max(durationMin, Math.min(60, Number.isFinite(rawMax) ? Math.round(rawMax) : 15));
  const rawStep = Number(source.durationStep ?? fallback.durationStep ?? 1);
  const durationStep = Math.min(durationMax - durationMin || 1, Math.max(1, Number.isFinite(rawStep) ? Math.round(rawStep) : 1));
  return {
    ...fallback,
    ...source,
    resolutions: normalizeVideoResolutionList(source.resolutions, fallback.resolutions || VIDEO_RESOLUTION_KEYS),
    durationMin,
    durationMax,
    durationStep,
    ...(durationOptions.length ? { durationOptions } : {}),
  };
}

function getTieredCost(modelId, userTier, resolution = "") {
  const breakdown = getModelCostBreakdown(modelId, userTier, resolution);
  if (!breakdown) throw new Error("当前模型尚未配置显性用户收费模板");
  return breakdown.total;
}

const TIER_RANK = { free: 0, silver: 1, gold: 2, diamond: 3 };
function resolveParamAdapter(modelId, model = {}) {
  return {
    ...getModelParamMap(modelId),
    ...(model?.paramAdapter || {}),
  };
}
function pickFirstDefined(source, keys) {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== "") return source[key];
  }
  return undefined;
}
function normalizeGenerationParams(modelId, raw = {}) {
  const model = modelStore[modelId] || {};
  const count = pickFirstDefined(raw, ["count", "n"]);
  const resolution = pickFirstDefined(raw, ["resolution", "size", "imageSize"]);
  const negativePrompt = pickFirstDefined(raw, ["negativePrompt", "negative_prompt"]);
  const cfg = pickFirstDefined(raw, ["cfg", "cfgScale", "true_cfg_scale"]);
  const steps = pickFirstDefined(raw, ["steps", "num_inference_steps"]);
  const images = pickFirstDefined(raw, ["images", "referenceImages", "image"]);
  const standard = {
    prompt: pickFirstDefined(raw, ["prompt", "text"]),
    negativePrompt,
    images,
    ratio: pickFirstDefined(raw, ["ratio", "aspectRatio"]),
    resolution,
    seed: pickFirstDefined(raw, ["seed"]),
    steps,
    cfg,
    quality: pickFirstDefined(raw, ["quality"]),
    count,
  };
  const adapter = resolveParamAdapter(modelId, model);
  const adapted = {};
  for (const [standardKey, modelKey] of Object.entries(adapter)) {
    if (!modelKey || standard[standardKey] === undefined) continue;
    adapted[modelKey] = standard[standardKey];
  }
  return { standard, adapter, adapted };
}
function applyGenerationParamAdapter(req, modelId) {
  if (!req.body || !modelId) return;
  const normalized = normalizeGenerationParams(modelId, req.body);
  req._standardParams = normalized.standard;
  req._paramAdapter = normalized.adapter;
  req.body = { ...normalized.adapted, ...req.body };
  if (normalized.standard.count !== undefined && req.body.n === undefined) req.body.n = normalized.standard.count;
  if (normalized.standard.resolution !== undefined && req.body.resolution === undefined) req.body.resolution = normalized.standard.resolution;
  if (normalized.standard.prompt !== undefined && req.body.prompt === undefined) req.body.prompt = normalized.standard.prompt;
  if (normalized.standard.ratio !== undefined && req.body.ratio === undefined) req.body.ratio = normalized.standard.ratio;
  if (normalized.standard.steps !== undefined && req.body.steps === undefined) req.body.steps = normalized.standard.steps;
  if (normalized.standard.cfg !== undefined && req.body.cfg === undefined) req.body.cfg = normalized.standard.cfg;
  if (normalized.standard.negativePrompt !== undefined && req.body.negativePrompt === undefined) req.body.negativePrompt = normalized.standard.negativePrompt;
}
function getModelAccess(user, modelId) {
  const model = modelStore[modelId];
  if (!model || !model.active) return { allowed: false, status: 400, code: "MODEL_UNAVAILABLE", reason: "模型不可用或未启用" };
  const membership = effectiveMembership(user || {}, getMembershipBenefits());
  return { allowed: true, membership, minTier: "free", requiredFeature: "" };
}

function enforceModelAccess(req, res, modelId, { count = 1 } = {}) {
  const user = req.user?.id ? adminUsers.findById(req.user.id) : null;
  const access = getModelAccess(user || req.user || {}, modelId);
  if (!access.allowed) {
    res.status(access.status).json({ error: access.reason, code: access.code, modelId, minTier: access.minTier, requiredFeature: access.requiredFeature });
    return null;
  }
  return access;
}

function applyModelInputConstraints(req, modelId) {
  const model = modelStore[modelId] || {};
  const minPixels = Math.max(0, Number(model.minPixels || 0));
  const defaultResolution = String(model.defaultResolution || "").trim();
  const requested = String(req.body?.resolution || "").trim();
  const match = requested.match(/^(\d+)\s*[xX×]\s*(\d+)$/);
  if (minPixels > 0 && match && Number(match[1]) * Number(match[2]) < minPixels && defaultResolution) {
    req.body.resolution = defaultResolution;
    req._resolutionAdjusted = { requested, applied: defaultResolution, minPixels };
  }
  return req.body?.resolution || requested;
}

function enforceModelResolutionSupport(req, res, modelId) {
  const model = modelStore[modelId] || {};
  const configured = Array.isArray(model.supportedResolutions) && model.supportedResolutions.length > 0;
  if (!configured) return true;
  const requested = normalizeImageResolutionOption(req.body?.resolution || req.body?.size || "");
  const supported = supportedImageResolutions(model);
  if (!requested || supported.includes(requested)) return true;
  res.status(400).json({
    error: `该模型不支持 ${requested}，请选择 ${supported.join(" / ")}`,
    code: "UNSUPPORTED_MODEL_RESOLUTION",
    modelId,
    requestedResolution: requested,
    supportedResolutions: supported,
  });
  return false;
}

function enforceModelQualitySupport(req, res, modelId) {
  const model = modelStore[modelId] || {};
  const supported = modelQualityCapabilities(model);
  if (!supported.length) return true;
  const requested = String(req.body?.quality || '').trim().toLowerCase();
  if (!requested) {
    req.body.quality = normalizeImageQualityForModel(model.defaultQuality, model);
    return true;
  }
  if (supported.includes(requested)) {
    req.body.quality = requested;
    return true;
  }
  res.status(400).json({
    error: `该模型不支持 ${requested} 质量，请选择 ${supported.join(" / ")}`,
    code: "UNSUPPORTED_MODEL_QUALITY",
    modelId,
    requestedQuality: requested,
    supportedQualities: supported,
  });
  return false;
}

function normalizeModelQualityCapabilityInput(supportedQualities, defaultQuality, currentModel = {}) {
  const hasSupported = supportedQualities !== undefined;
  if (hasSupported && !Array.isArray(supportedQualities)) {
    throw new Error("supportedQualities 必须是数组");
  }
  const supported = hasSupported
    ? supportedImageQualities({ supportedQualities }, [])
    : supportedImageQualities(currentModel);
  if (!supported.length) throw new Error("请至少保留一个质量档位");
  const preferred = defaultQuality === undefined ? currentModel.defaultQuality : defaultQuality;
  return {
    supportedQualities: supported,
    defaultQuality: normalizeImageQualityForModel(preferred, { supportedQualities: supported }),
  };
}

function normalizeChannelKey(value = "") {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function loadImageProviderConfig() {
  const data = loadJSON(IMAGE_PROVIDERS_FILE, { schemaVersion: 1, defaultProfileId: "", profiles: [] });
  return {
    schemaVersion: 1,
    defaultProfileId: String(data.defaultProfileId || "").trim(),
    profiles: Array.isArray(data.profiles) ? data.profiles : [],
  };
}

function loadImageProviderSecrets() {
  return loadJSON(IMAGE_PROVIDER_SECRETS_FILE, { schemaVersion: 1, credentials: {} });
}

function inferModelChannelId(modelId, model = {}) {
  const explicit = model.channelId || model.providerId || model.imageProviderId || model.channel;
  if (explicit) return String(explicit).trim();
  const candidates = [modelId, model.name, model.api?.model, ...(Array.isArray(model.models) ? model.models : [])]
    .map(item => String(item || ""));
  if (candidates.some(item => /^image2$/i.test(item) || /(?:^|[-_\s])gpt[-_\s]?image2(?:$|[-_\s])/i.test(item))) {
    return "gpt-image2";
  }
  if (candidates.some(item => /(?:^|[-_\s])nano[-_\s]?banana[-_\s]?2(?:$|[-_\s])/i.test(item))) {
    return "banana2-router";
  }
  return "";
}

function isGptImage2Model(modelId, model = {}) {
  const candidates = [modelId, model.name, model.api?.model, ...(Array.isArray(model.models) ? model.models : [])]
    .map(normalizeChannelKey);
  return candidates.some(value => value === "image2" || value.includes("gptimage2"));
}

function isNanoBanana2Model(modelId, model = {}) {
  const candidates = [modelId, model.name, model.api?.model, ...(Array.isArray(model.models) ? model.models : [])]
    .map(normalizeChannelKey);
  return candidates.some(value => ["nanobanana2", "nanobanana2new", "nanobanana2newedit"].includes(value));
}

function routedImageChannelId(modelId, model = {}) {
  if (isGptImage2Model(modelId, model)) return "image-router";
  if (isNanoBanana2Model(modelId, model)) return "banana2-router";
  return "";
}

function publicModelRouteTopology() {
  const routing = modelRoutingService.listAdmin();
  const publicModelIds = new Set(Object.keys(routing.bindings || {}));
  const internalConnectionIds = new Set();
  for (const group of routing.routeGroups || []) {
    for (const member of group.members || []) {
      if (member.channelModelId) internalConnectionIds.add(member.channelModelId);
    }
  }
  for (const [publicModelId, binding] of Object.entries(routing.bindings || {})) {
    if (binding?.mode === "direct" && binding.channelModelId && binding.channelModelId !== publicModelId) {
      internalConnectionIds.add(binding.channelModelId);
    }
  }
  return { publicModelIds, internalConnectionIds };
}

function modelQualityCapabilities(model = {}) {
  const declared = model?.capabilities?.controls?.quality?.values
    ?? model?.parameterCapabilities?.quality?.values
    ?? model?.parameterCapabilities?.quality?.options
    ?? model?.supportedQualities;
  return supportedImageQualities({ capabilities: { controls: { quality: { enabled: true, values: declared } } }, supportedQualities: declared }, []);
}

function modelSupportsQuality(model = {}) {
  return modelQualityCapabilities(model).length > 0;
}

function isPublicModelRoute(modelId, model = {}, topology = publicModelRouteTopology()) {
  if (topology.publicModelIds.has(modelId)) return true;
  if (topology.internalConnectionIds.has(modelId)) return false;
  // 路由体系已启用（存在发布绑定）时，公开面以绑定集合为准：
  // 未绑定的渠道镜像条目与已下线模型不再外显，保证前端列表与实际发布一致
  if (topology.publicModelIds.size > 0) return false;
  return true;
}

const IMAGE_GENERATE_MODEL_ROLES = new Set(["generate", "cross-border", "domestic"]);
const USER_SELECTABLE_MODEL_ROLES = new Set([...IMAGE_GENERATE_MODEL_ROLES, VIDEO_GENERATE_ROLE]);
function isUserSelectableModel(modelId, model = {}, topology = publicModelRouteTopology()) {
  return isPublicModelRoute(modelId, model, topology) && USER_SELECTABLE_MODEL_ROLES.has(model.role || "generate");
}

function publicModelOrder(store = modelStore) {
  const topology = publicModelRouteTopology();
  return sortedModelEntries(store)
    .filter(([id, model]) => isUserSelectableModel(id, model, topology))
    .map(([id]) => id);
}

function publicModelLabel(modelId, model = {}) {
  return sharedPublicModelLabel(modelId, model);
}

function inferImageProviderTemplate(profile = {}) {
  if (profile.template) return String(profile.template).trim();
  const generationPath = String(profile.generationPath || "").toLowerCase();
  if (generationPath.includes("/v1/api/generate")) return "grsai-generate";
  if (generationPath.includes("/images/generations")) return "openai-images";
  const protocol = String(profile.protocol || "").toLowerCase();
  if (protocol === "openaiimages" || protocol === "openaicompatible") return "openai-images";
  return "";
}

const imageProviderRoundRobin = new Map();

function findImageProviderProfiles(channelId, model = {}) {
  const config = loadImageProviderConfig();
  const profiles = config.profiles.filter(profile => profile && profile.enabled !== false);
  if (!profiles.length) return [];
  const wanted = normalizeChannelKey(channelId);
  const modelNames = [model.name, model.api?.model, ...(Array.isArray(model.models) ? model.models : [])].map(normalizeChannelKey).filter(Boolean);
  const matches = profiles.filter(profile => {
    const keys = [
      profile.id,
      profile.displayName,
      profile.model,
      profile.channelId,
      profile.providerId,
      profile.alias,
      ...(Array.isArray(profile.aliases) ? profile.aliases : []),
    ].map(normalizeChannelKey).filter(Boolean);
    return (wanted && keys.includes(wanted)) || modelNames.some(name => keys.includes(name));
  });
  if (matches.length < 2) return matches;

  const routeKey = `${wanted}:${modelNames.join(",")}`;
  const startAt = imageProviderRoundRobin.get(routeKey) || 0;
  imageProviderRoundRobin.set(routeKey, (startAt + 1) % matches.length);
  return matches.slice(startAt).concat(matches.slice(0, startAt));
}

function resolveImageProviderApiConfig(modelId, model = {}) {
  const candidates = isGptImage2Model(modelId, model)
    ? buildGptImage2DirectCandidates(modelStore, model)
    : isNanoBanana2Model(modelId, model)
      ? buildNanoBanana2DirectCandidates(modelStore, model)
      : [];
  if (!candidates.length) return null;
  const [primary, ...fallbacks] = candidates;
  return { ...primary, fallbacks, routeSkipReasons: [] };
}

function resolveApiConfig(keyData, modelId, routeRequest = {}) {
  const model = modelStore[modelId];
  if (!model || !model.active) return null;
  const routed = modelRoutingService.resolveCandidates(modelId, routeRequest);
  if (routed.candidates.length) {
    const routeSkipReasons = [...(routed.skipped || [])];
      const available = routed.candidates.map(candidate => ({ ...candidate }));
    if (!available.length) return { routeBlocked: true, routeSkipReasons };
    const [primary, ...fallbacks] = available;
    return { ...primary, fallbacks, routeSkipReasons };
  }
  if (routed.binding?.mode === "group") {
    return { routeBlocked: true, routeSkipReasons: routed.skipped || [{ reason: "route_group_has_no_eligible_connection" }] };
  }
  if (routed.skipped?.length) {
    return { routeBlocked: true, routeSkipReasons: routed.skipped };
  }
  const api = model.api || {};
  const endpoint = api.endpoint || model.endpoint || "https://api.openai.com/v1";
  const apiKey = api.apiKey || model.apiKey || env.GRSAI_API_KEY || env.DASHSCOPE_API_KEY || "";
  const modelName = api.model || model.name;
  return {
    modelId,
    providerId: `model:${modelId}`,
    adapterId: modelId,
    model: modelName,
    endpoint,
    apiKey,
    authMode: api.authMode || model.authMode || "bearer",
    template: model.template || "",
    refTemplate: model.refTemplate || "",
    channelId: inferModelChannelId(modelId, model),
  };
}

// ������ API Routes ������
app.use("/auth", authRoutes);
app.use("/crypto", cryptoRoutes);
app.use("/api-keys", requireAuth, apiKeyRoutes);
app.use("/api/user/software-key", rpaSoftwareKeyRoutes);
app.use("/api/service-access", rpaServiceAccessRoutes);
app.use("/api/desktop-auth/device", desktopDeviceAuthRoutes);
app.use("/api/admin", rpaAdminServiceRoutes);
app.use("/api/admin/agent-runtime", adminAgentRuntimeRoutes);
app.use("/api/agent", agentRuntimeRoutes);
app.use("/api/agent-runtime-images", agentRuntimeImageRoutes);
app.use("/api/verify", verifyRoutes);
app.use("/api/credits", creditsRoutes);
app.use("/api/cases", casesRoutes);
app.use("/api/prompts", promptsRoutes);
app.use('/api/me/custom-api', createUserCustomApiRoutes({ service: userCustomApiService, media: userCustomApiMedia, confirmationGuard: maintenanceGuard("generate") }));
app.get('/api/admin/custom-api-config', requireAuth, requireRole('admin'), (req, res) => res.json({ ok: true, config: userCustomApiService.settings() }));
app.put('/api/admin/custom-api-config', requireAuth, requireRole('admin'), (req, res) => {
  try { res.json({ ok: true, config: userCustomApiService.saveSettings(req.body, req.user.id) }); }
  catch (error) { res.status(error.status || 400).json({ error: error.code ? error.message : '配置保存失败', code: error.code || 'CUSTOM_API_CONFIG_INVALID' }); }
});
app.post('/api/admin/custom-api-revoke', requireAuth, requireRole('admin'), (req,res) => {
  try { res.json({ok:true,entitlement:userCustomApiService.revokeWeekly(String(req.body.userId),String(req.body.orderId))}); }
  catch(error){res.status(error.status||400).json({error:'撤销自定义 API 权益失败'});}
});
app.use("/api/chat", (req, res, next) => {
  if (req.method !== "POST") return next();
  return requireAuth(req, res, () => {
    if (req.path === "/" && (isChatBalanceRequest(req.body) || isChatRechargeRequest(req.body) || isCustomApiRequest(req.body))) return next();
    return maintenanceGuard("model_call")(req, res, next);
  });
}, chatRoutes);
app.use("/api/lalang", lalangInputPresetRoutes);
app.use("/api", uiThemeRoutes);
app.use("/api/lalang", createLalangInstanceRoutes({
  service: createLalangInstanceService(),
  resolveSkillSelection: debugResolveLalangSkillSelection,
  describeModelRoute: debugDescribeLalangModelRoute,
}));
app.use("/api/image-to-prompt", requireAuth, maintenanceGuard("model_call"), imageToPromptRoutes);

app.get("/api/system/maintenance", (req, res) => { const cfg = getMaintenanceConfig(); res.json({ enabled: !!cfg.enabled, message: cfg.message, expectedResumeAt: cfg.expectedResumeAt || null }); });
app.get("/api/admin/provider-health", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, ...providerHealthService.overview() });
});
app.put("/api/admin/provider-health/:modelId", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const provider = providerHealthService.saveProbe(req.params.modelId, req.body?.probe || req.body || {});
    logApiCall("[PROVIDER_HEALTH/CONFIG]", { adminId: req.user.id, providerModelId: req.params.modelId, enabled: provider.probe.enabled, scheduleEnabled: provider.probe.scheduleEnabled });
    res.json({ ok: true, provider });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post("/api/admin/provider-health/:modelId/run", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const record = await providerHealthService.execute(req.params.modelId, "manual", { actorUserId: req.user.id });
    logApiCall("[PROVIDER_HEALTH/RUN]", { adminId: req.user.id, providerModelId: req.params.modelId, status: record?.status || "skipped", category: record?.category || "" });
    res.json({ ok: true, record });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get("/api/admin/provider-runtime", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, ...providerRuntimePolicy.getOverview() });
});
app.put("/api/admin/provider-runtime/policy", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const policy = providerRuntimePolicy.savePolicy(req.body || {});
    logApiCall("[PROVIDER_RUNTIME/POLICY]", { adminId: req.user.id, policy });
    res.json({ ok: true, policy });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post("/api/admin/provider-runtime/:modelId/isolate", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const provider = providerHealthService.overview().providers.find(item => item.id === req.params.modelId);
    if (!provider) return res.status(404).json({ error: "供应商模型不存在" });
    const result = providerRuntimePolicy.openCircuit(req.params.modelId, {
      category: "manual_isolation",
      cooldownMinutes: req.body?.cooldownMinutes,
      reason: req.body?.reason || "管理员临时隔离",
      source: `admin:${req.user.id}`,
    });
    logApiCall("[PROVIDER_RUNTIME/ISOLATE]", { adminId: req.user.id, providerModelId: req.params.modelId, retryAt: result.retryAt });
    res.json({ ok: true, result, runtime: providerRuntimePolicy.getOverview() });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post("/api/admin/provider-runtime/:modelId/recover", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const claim = providerRuntimePolicy.claimRecovery(req.params.modelId, { force: true, source: `admin:${req.user.id}` });
    const recovery = await executeProviderRuntimeClaim(claim, "admin");
    res.json({ ok: true, ...recovery, runtime: providerRuntimePolicy.getOverview() });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get("/api/admin/incidents", requireAuth, requireRole("admin"), (req, res) => {
  const reconciliation = reconcileBillingReservations({ dataDir: DATA_DIR, userStore: adminUsers, jobs: readJobs(), apply: false });
  res.json({
    ok: true,
    providerRuntime: providerRuntimePolicy.getOverview(),
    reconciliation,
    reconciliationHistory: getBillingReconciliationHistory(DATA_DIR, 20),
    recoveredInterruptedJobCount,
  });
});
app.post("/api/admin/incidents/reconcile", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = reconcileBillingReservations({ dataDir: DATA_DIR, userStore: adminUsers, jobs: readJobs(), apply: true, source: `admin:${req.user.id}` });
    logApiCall("[BILLING/RECONCILE]", { adminId: req.user.id, ...result.summary, runId: result.runId || "" });
    res.json({ ok: true, ...result });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get("/api/admin/agent/config", requireAuth, requireRole("admin"), (req, res) => {
  try { res.json({ ok: true, config: adminAgentService.getConfig() }); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put("/api/admin/agent/config", requireAuth, requireRole("admin"), (req, res) => {
  try { res.json({ ok: true, config: adminAgentService.saveConfig(req.body || {}) }); } catch (e) { res.status(500).json({ error: e.message }); }
});
function lalangChatModelConfigResponse() {
  const options = listLalangChatModels({
    modelStore,
    resolveRoute: (modelId, request) => modelRoutingService.resolveCandidates(modelId, request),
  });
  const effective = resolveLalangChatModel({
    dataDir: DATA_DIR,
    modelStore,
    resolveRoute: (modelId, request) => modelRoutingService.resolveCandidates(modelId, request),
  });
  const configuredId = String(adminAgentService.getConfig({ redacted: false }).chatModelId || DEFAULT_LALANG_CHAT_MODEL_ID);
  return {
    modelId: configuredId,
    effectiveModelId: effective.id,
    fallbackUsed: effective.fallbackUsed,
    models: options,
  };
}

// 功能路由：前台功能 → 已发布模型的唯一绑定处（管理端「资源管理 · 功能路由」）
const functionRouteService = createFunctionRouteService({
  dataDir: DATA_DIR,
  getModelStore: () => modelStore,
  previewRoute: (modelId, request) => modelRoutingService.preview(modelId, request),
  getLalangChatModelId: () => String(adminAgentService.getConfig({ redacted: false }).chatModelId || DEFAULT_LALANG_CHAT_MODEL_ID),
  saveLalangChatModelId: modelId => adminAgentService.saveConfig({ chatModelId: modelId }),
});

app.locals.desktopLalangChatRouting = (user, store = modelStore) => {
  const topology = publicModelRouteTopology();
  return desktopLalangChatRouting({
    dataDir: DATA_DIR,
    modelStore: store,
    authorize: id => isPublicModelRoute(id, store[id], topology) && getModelAccess(user, id).allowed,
    resolveRoute: (id, request) => modelRoutingService.resolveCandidates(id, request),
  });
};

// AI 描述可用的模型：多模态分类（历史 vision / video-understanding 角色一并视为多模态）
function isMediaDescriptionModel(model) {
  return Boolean(model) && profileOfModel(model) === "multimodal";
}

// 显式指定的模型必须真的适合 AI 描述；否则一律按「功能路由」里管理员指定的模型走
function resolveMediaDescriptionModelId(requested) {
  const id = String(requested || "").trim();
  if (id && modelStore[id] && modelStore[id].active !== false && isMediaDescriptionModel(modelStore[id])) return id;
  return functionRouteService.resolve("media-description").modelId;
}

// 把画布图片 / 外链图片转成内联 data URL：Gemini 等协议不会替我们去取需要登录的站内地址
async function materializeDescriptionMedia(mediaUrl, userId) {
  return materializeMediaDescriptionSource(mediaUrl, { userId, getCanvasImage, materializeImageToBase64 });
}

const ROUTE_SKIP_REASON_TEXT = Object.freeze({
  channel_model_missing: "渠道模型不存在",
  channel_or_model_disabled: "渠道或模型已停用",
  configuration_incomplete: "连接配置不完整（缺 Endpoint 或上游模型）",
  video_capability_unconfigured: "供应商未配置视频能力",
  video_capability_mismatch: "视频请求参数超出供应商能力",
  request_constraints_mismatch: "请求操作、分辨率、比例、时长或参考媒体超出供应商能力",
  quality_capability_mismatch: "画质能力不匹配",
  quality_capability_unconfigured: "供应商未配置画质能力",
  route_group_disabled_or_missing: "路由组不存在或已停用",
  route_group_has_no_eligible_connection: "路由组没有可用连接",
  circuit_open: "供应商熔断中（冷却期内）",
  cooldown_elapsed_waiting_probe: "供应商冷却期已结束，等待探活恢复",
  recovery_in_progress: "供应商正在恢复验证",
});

function routeBlockedErrorText(modelId, routeConfig) {
  const reasons = Array.isArray(routeConfig?.routeSkipReasons) ? routeConfig.routeSkipReasons : [];
  if (!reasons.length) return `模型 ${modelId} 没有可用供应商线路`;
  const parts = reasons.map((item) => {
    const channel = item.channelModelId || item.providerId || "";
    const reason = ROUTE_SKIP_REASON_TEXT[item.reason] || item.reason || "unknown";
    const detail = item.detail ? `：${item.detail}` : "";
    return channel ? `${channel}（${reason}${detail}）` : `${reason}${detail}`;
  });
  return `模型 ${modelId} 没有可用供应商线路：${parts.join("；")}`;
}
app.get("/api/admin/lalang/chat-config", requireAuth, requireRole("admin"), (_req, res) => {
  try { res.json({ ok: true, ...lalangChatModelConfigResponse() }); } catch (error) { res.status(500).json({ error: error.message || "浪浪模型配置读取失败" }); }
});
app.put("/api/admin/lalang/chat-config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const selected = validateLalangChatModel(req.body?.modelId, {
      modelStore,
      resolveRoute: (modelId, request) => modelRoutingService.resolveCandidates(modelId, request),
    });
    functionRouteService.set('lalang-chat', selected.id, req.user?.id);
    res.json({ ok: true, ...lalangChatModelConfigResponse() });
  } catch (error) {
    res.status(400).json({ error: error.message || "浪浪模型配置保存失败" });
  }
});
app.get("/api/admin/function-routes", requireAuth, requireRole("admin"), (_req, res) => {
  try {
    res.json({ ok: true, functions: functionRouteService.list(), destinations: functionRouteService.destinations() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message || "功能路由读取失败" });
  }
});
app.put("/api/admin/function-routes/:key", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const selection = Object.hasOwn(req.body || {}, 'modelIds') ? { modelIds: req.body.modelIds, defaultModelId: req.body.defaultModelId } : req.body?.modelId;
    const result = functionRouteService.set(req.params.key, selection, req.user?.id);
    logApiCall("[ADMIN/FUNCTION_ROUTE]", { adminId: req.user?.id, key: req.params.key, modelIds: result.configuredModelIds, defaultModelId: result.configuredDefaultModelId });
    res.json({ ok: true, function: result, destinations: functionRouteService.destinations() });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "功能路由保存失败" });
  }
});
// 前台只读：每个功能当前实际使用的模型 ID（不含线路、域名与密钥）
app.get("/api/function-routes", requireAuth, (req, res) => {
  const routes = {};
  for (const key of Object.keys(FUNCTION_ROUTES)) {
    try {
      const resolved = functionRouteService.resolve(key);
      routes[key] = { modelId: resolved.modelId, source: resolved.source, ready: Boolean(resolved.modelId) };
      if (key === 'lalang-chat') {
        routes[key].options = app.locals.desktopLalangChatRouting(req.user).options();
      }
      if (['image-edit', 'image-local-edit', 'image-compose', 'video-generate'].includes(key)) {
        const topology = publicModelRouteTopology();
        const description = functionRouteService.describe(key);
        const available = new Set(description.availableModelIds);
        routes[key].options = description.options
          .filter(option => available.has(option.id) && isPublicModelRoute(option.id, modelStore[option.id], topology) && (modelStore[option.id]?.visible !== false || option.id === resolved.modelId) && getModelAccess(req.user, option.id).allowed)
          .map(option => ({ id: option.id, label: option.label }));
      }
    } catch {
      routes[key] = { modelId: "", source: "none", ready: false };
    }
  }
  res.json({ ok: true, routes });
});
app.get("/api/admin/oss-storage/config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, config: getOssStorageConfig(), validation: validateOssStorageConfig() });
  } catch (error) {
    res.status(500).json({ error: error?.message || "OSS 配置读取失败" });
  }
});
app.put("/api/admin/oss-storage/config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const config = saveOssStorageConfig(req.body || {});
    logApiCall("[ADMIN/OSS_CONFIG]", {
      adminId: req.user.id,
      enabled: config.enabled,
      region: config.region,
      bucket: config.bucket,
      accessKeyIdSet: config.accessKeyIdSet,
      accessKeySecretSet: config.accessKeySecretSet,
    });
    res.json({ ok: true, config, validation: validateOssStorageConfig() });
  } catch (error) {
    const status = error?.code === "OSS_CONFIG_INCOMPLETE" ? 400 : 500;
    res.status(status).json({ error: error?.message || "OSS 配置保存失败", code: error?.code || "OSS_CONFIG_SAVE_FAILED" });
  }
});
app.delete("/api/admin/oss-storage/config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, config: clearOssStorageConfig(), validation: validateOssStorageConfig() });
  } catch (error) {
    res.status(500).json({ error: error?.message || "OSS 配置清除失败" });
  }
});
app.post("/api/admin/oss-storage/validate", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const validation = validateOssStorageConfig();
    if (!validation.ok) return res.status(400).json({ ok: false, validation });
    Promise.resolve(testOssStorageConnection()).then((result) => {
      res.status(result.ok ? 200 : 502).json({ ok: result.ok, validation: result.validation, connection: result });
    }).catch((error) => {
      res.status(502).json({ ok: false, validation, error: error?.message || "OSS 连接测试失败" });
    });
  } catch (error) {
    res.status(500).json({ error: error?.message || "OSS 配置检查失败" });
  }
});
app.get("/api/admin/local-data-backups", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, backup: localDataBackupService.status() });
});
app.post("/api/admin/local-data-backups", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const snapshot = await localDataBackupService.createSnapshot({ reason: `admin:${req.user.id}`, forceArchive: true });
    res.json({ ok: true, snapshot, backup: localDataBackupService.status() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error?.message || "本地数据备份失败" });
  }
});
app.get("/api/admin/local-data-backups/:id/preview", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const preview = await localDataBackupService.previewSnapshot(req.params.id, String(req.query.source || "auto"));
    res.json({ ok: true, preview });
  } catch (error) {
    res.status(400).json({ ok: false, error: error?.message || "备份预览失败" });
  }
});
app.post("/api/admin/local-data-backups/:id/restore", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const result = await localDataBackupService.restoreSnapshot(req.params.id, {
      source: String(req.body?.source || "auto"),
      confirmation: String(req.body?.confirmation || ""),
    });
    logApiCall("[ADMIN/LOCAL_DATA_RESTORE]", { adminId: req.user.id, snapshotId: req.params.id, ...result });
    res.json({ ok: true, result, backup: localDataBackupService.status() });
  } catch (error) {
    res.status(400).json({ ok: false, error: error?.message || "本地数据恢复失败" });
  }
});
app.get("/api/admin/oss-storage/migration-preview", requireAuth, requireRole("admin"), async (req, res) => {
  res.json({
    ok: true,
    storage: getOssStorageConfig(),
    validation: validateOssStorageConfig(),
    source: { provider: "local-and-oss", assetCount: null },
    migration: { mode: "disabled", destructiveDelete: false, status: "historical-supabase-media-not-managed" },
  });
});
app.get("/api/admin/agent/skills", requireAuth, requireRole("admin"), (req, res) => {
  try { res.json({ ok: true, skills: adminAgentService.listSkills() }); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/admin/skills", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const domain = String(req.query.domain || "frontend");
    res.json({ ok: true, domain, skills: agentSkillStore.list(domain) });
  } catch (e) {
    res.status(e.statusCode || 400).json({ error: e.message });
  }
});
app.post("/api/admin/skills/upload", requireAuth, requireRole("admin"), adminUpload.single("file"), async (req, res) => {
  try {
    const result = await agentSkillStore.upload(req.body?.domain, req.file);
    logApiCall("[ADMIN/SKILL/UPLOAD]", { userId: req.user.id, domain: result.domain, name: result.skill.name, replaced: result.replaced });
    res.json({ ok: true, ...result, skills: agentSkillStore.list(result.domain) });
  } catch (e) {
    res.status(e.statusCode || 400).json({ error: e.message || "Skill ZIP 安装失败" });
  }
});
app.patch("/api/admin/skills/:domain/:name/public-config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const config = agentSkillStore.savePublicConfig(req.params.domain, req.params.name, req.body || {});
    logApiCall("[ADMIN/SKILL/PUBLIC_CONFIG]", {
      userId: req.user.id,
      domain: req.params.domain,
      name: req.params.name,
      enabledForUsers: config.enabledForUsers,
      autoTrigger: config.autoTrigger,
      requiredForImageGeneration: config.requiredForImageGeneration,
    });
    res.json({
      ok: true,
      domain: req.params.domain,
      config,
      skills: agentSkillStore.list(req.params.domain),
    });
  } catch (e) {
    res.status(e.statusCode || 400).json({ error: e.message || "Skill 运行配置保存失败" });
  }
});
app.delete("/api/admin/skills/:domain/:name", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = agentSkillStore.remove(req.params.domain, req.params.name);
    logApiCall("[ADMIN/SKILL/REMOVE]", { userId: req.user.id, domain: result.domain, name: result.name });
    res.json({ ok: true, ...result, skills: agentSkillStore.list(result.domain) });
  } catch (e) {
    res.status(e.statusCode || 400).json({ error: e.message || "Skill 删除失败" });
  }
});
app.post("/api/admin/agent/chat", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const message = String(req.body?.message || "").trim();
    if (!message) return res.status(400).json({ error: "Message required" });
    res.json({ ok: true, ...(await adminAgentService.chat({ message, userId: req.user.id })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/internal/openclaw/command", openClawBridgeLimiter, async (req, res) => {
  try {
    openClawAgentBridge.verifyRequest({
      method: req.method,
      path: req.path,
      headers: req.headers,
      body: req.body || {},
    });
    const result = await openClawAgentBridge.command(req.body || {});
    logApiCall("[OPENCLAW/COMMAND]", {
      actor: String(req.body?.actor || "openclaw").slice(0, 80),
      mode: result.mode,
      actionId: result.action?.id || "",
    });
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || "OpenClaw bridge failed" });
  }
});
app.post("/api/admin/agent/ping", requireAuth, requireRole("admin"), async (req, res) => {
  try { res.json(await adminAgentService.pingTextModel()); } catch (e) { res.status(500).json({ ok: false, error: "Internal Error" }); }
});
app.post("/api/admin/agent/web-search/ping", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const query = String(req.body?.query || "latest ecommerce trend").trim();
    res.json(await adminAgentService.pingWebSearch({ query, userId: req.user.id }));
  } catch (e) {
    res.status(500).json({ ok: false, error: "Internal Error" });
  }
});
app.get("/api/admin/agent/diary", requireAuth, requireRole("admin"), (req, res) => {
  try { res.json({ ok: true, diary: adminAgentService.listDiary(Math.min(parseInt(req.query.limit) || 50, 200)) }); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/admin/agent/actions", requireAuth, requireRole("admin"), (req, res) => {
  try { res.json({ ok: true, actions: adminAgentService.listActions() }); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post("/api/admin/agent/actions/:id/confirm", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const result = await adminAgentService.executeAction(req.params.id, req.user.id);
    if (!result) return res.status(404).json({ error: "Action not found" });
    res.json({ ok: true, action: result.action, message: result.message });
  } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});
app.post("/api/admin/agent/actions/:id/reject", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = adminAgentService.updateAction(req.params.id, "rejected", req.user.id);
    if (!result) return res.status(404).json({ error: "Action not found" });
    res.json({ ok: true, action: result.action, message: result.message });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/admin/notify/config", requireAuth, requireRole("admin"), (req, res) => {
  const config = getNotifyConfig();
  res.json({ ok: true, config: publicNotifyConfig(config) });
});
app.put("/api/admin/notify/config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const body = req.body || {};
    const current = getNotifyConfig();
    const next = { ...body };
    if (body.webhookUrl === "***" || body.webhookUrl === undefined) next.webhookUrl = current.webhookUrl;
    if (typeof next.dailyReportTimes === "string") {
      next.dailyReportTimes = next.dailyReportTimes.split(/[,\n]/).map(v => v.trim()).filter(Boolean);
    }
    const requestedClawbot = { ...(body.clawbot || {}) };
    const token = String(requestedClawbot.apiToken || "").trim();
    delete requestedClawbot.apiToken;
    delete requestedClawbot.hasApiToken;
    delete requestedClawbot.apiTokenEncrypted;
    if (requestedClawbot.baseUrl !== undefined) requestedClawbot.baseUrl = normalizeClawbotBaseUrl(requestedClawbot.baseUrl);
    if (requestedClawbot.botId !== undefined) requestedClawbot.botId = String(requestedClawbot.botId || "").trim().slice(0, 240);
    requestedClawbot.apiTokenEncrypted = token && token !== "***"
      ? encryptData(token)
      : current.clawbot?.apiTokenEncrypted || null;
    next.clawbot = requestedClawbot;
    const config = saveNotifyConfig(next);
    res.json({ ok: true, config: publicNotifyConfig(config) });
  } catch (e) {
    res.status(e.statusCode || 400).json({ error: e.message || "Invalid notification config" });
  }
});
app.get("/api/admin/notify/records", requireAuth, requireRole("admin"), (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
  const type = String(req.query.type || "");
  let records = readNotifyRecords();
  if (type) records = records.filter(row => row.type === type);
  res.json({ ok: true, records: records.slice(0, limit), total: records.length });
});
app.post("/api/admin/notify/test", requireAuth, requireRole("admin"), async (req, res) => {
  const content = String(req.body?.content || "浪浪后台通知测试").trim();
  const result = await recordAndDeliverNotify({
    type: "test",
    level: "info",
    title: "测试通知",
    content,
    meta: { userId: req.user.id },
    force: true,
    dedupeKey: `test:${Date.now()}`,
  });
  res.json(result);
});
app.post("/api/admin/notify/send-inspect-report", requireAuth, requireRole("admin"), async (req, res) => {
  const cfg = getNotifyConfig();
  const summary = summarizeNotifyContent("inspect", cfg);
  const result = await recordAndDeliverNotify({
    type: "inspect",
    level: summary.counts.redModels ? "warning" : "info",
    title: "巡检报告",
    content: buildNotifyMessage(summary),
    meta: summary,
    force: !!req.body?.force,
    dedupeKey: req.body?.dedupeKey || `manual-inspect:${Date.now()}`,
  });
  res.json(result);
});
app.post("/api/admin/notify/send-daily-report", requireAuth, requireRole("admin"), async (req, res) => {
  const cfg = getNotifyConfig();
  const summary = summarizeNotifyContent("daily", cfg);
  const result = await recordAndDeliverNotify({
    type: "daily",
    level: summary.counts.redModels ? "warning" : "info",
    title: "每日巡检报告",
    content: buildNotifyMessage(summary),
    meta: summary,
    force: !!req.body?.force,
    dedupeKey: req.body?.dedupeKey || `manual-daily:${Date.now()}`,
  });
  res.json(result);
});
app.get("/api/admin/wechat/status", requireAuth, requireRole("admin"), (req, res) => {
  const config = getNotifyConfig();
  const clawbot = publicClawBotAgentStatus();
  res.json({
    ok: true,
    channel: config.channel,
    enabled: !!config.enabled,
    bound: notifyDeliveryConfigured(config),
    contactName: config.contactName || "",
    webhookUrlSet: !!config.webhookUrl,
    clawbotConfigured: String(config.channel || "").toLowerCase() === "clawbot" && notifyDeliveryConfigured(config),
    clawbot,
  });
});
app.get("/api/admin/clawbot/status", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, status: publicClawBotAgentStatus() });
});
app.post("/api/admin/clawbot/probe-send", requireAuth, requireRole("admin"), async (req, res) => {

  try {

    const force = req.body?.force !== false;

    const probe = await clawBotAgentChannel.probeSendReady({ force });

    res.json({ ok: true, probe, status: publicClawBotAgentStatus() });

  } catch {

    res.status(500).json({ ok: false, error: "clawbot_probe_failed" });

  }

});

app.post("/api/admin/clawbot/self-heal", requireAuth, requireRole("admin"), async (req, res) => {

  try {

    const heal = await clawBotAgentChannel.selfHealBotMap({ reason: String(req.body?.reason || "manual") });

    res.json({ ok: true, heal, status: publicClawBotAgentStatus() });

  } catch {

    res.status(500).json({ ok: false, error: "clawbot_self_heal_failed" });

  }

});
app.post("/api/admin/wechat/save-credentials", requireAuth, requireRole("admin"), (req, res) => {
  const config = saveNotifyConfig({
    channel: "wechat",
    webhookUrl: req.body?.webhookUrl || getNotifyConfig().webhookUrl,
    targetId: req.body?.targetId || getNotifyConfig().targetId,
    contactName: req.body?.contactName || getNotifyConfig().contactName,
    enabled: req.body?.enabled !== undefined ? !!req.body.enabled : getNotifyConfig().enabled,
  });
  res.json({ ok: true, status: { channel: config.channel, enabled: !!config.enabled, bound: !!(config.webhookUrl || config.targetId), contactName: config.contactName || "", webhookUrlSet: !!config.webhookUrl } });
});
app.post("/api/admin/wechat/test-message", requireAuth, requireRole("admin"), async (req, res) => {
  const content = String(req.body?.content || "微信通知测试").trim();
  const result = await recordAndDeliverNotify({ type: "test", level: "info", title: "微信测试", content, force: true, dedupeKey: `wechat-test:${Date.now()}` });
  res.json(result);
});
app.post("/api/admin/wechat/channel-reset", requireAuth, requireRole("admin"), (req, res) => {
  const config = saveNotifyConfig({
    webhookUrl: "",
    targetId: "",
    contactName: "",
    enabled: false,
    clawbot: { ...DEFAULT_NOTIFY_CONFIG.clawbot },
  });
  res.json({ ok: true, status: { channel: config.channel, enabled: false, bound: false, contactName: "", webhookUrlSet: false } });
});
app.post("/api/admin/wechat/qrcode", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const qr = await clawBotAgentChannel.refreshLoginQrFromLogs({ tail: Number(req.body?.tail) || 160 });
    res.json({ ok: true, qr, status: publicClawBotAgentStatus() });
  } catch (error) {
    res.status(500).json({ ok: false, error: "clawbot_qr_refresh_failed" });
  }
});
app.post("/api/admin/wechat/qrcode/status", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, status: publicClawBotAgentStatus(), qr: clawBotAgentChannel.getLoginQr() });
});
app.get("/api/admin/clawbot/login-qr", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, qr: clawBotAgentChannel.getLoginQr(), status: publicClawBotAgentStatus() });
});
app.post("/api/admin/clawbot/login-qr/refresh", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const qr = await clawBotAgentChannel.refreshLoginQrFromLogs({ tail: Number(req.body?.tail) || 160 });
    res.json({ ok: true, qr, status: publicClawBotAgentStatus() });
  } catch (error) {
    res.status(500).json({ ok: false, error: "clawbot_qr_refresh_failed" });
  }
});

app.get("/api/admin/maintenance", requireAuth, requireRole("admin"), (req, res) => { const jobs = readAdminJobs(); const running = jobs.filter(j => ["queued", "running", "validating", "model_call", "recovering"].includes(j.status)); res.json({ maintenance: getMaintenanceConfig(), runningJobs: running.map(publicJob).slice(0, 200) }); });
app.post("/api/admin/maintenance", requireAuth, requireRole("admin"), (req, res) => {
  const result = applyMaintenanceChange(req.body || {}, { userId: req.user.id, source: "admin" });
  res.json({ ok: true, ...result });
});
app.get("/api/admin/release-reports", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, ...releaseReportService.list() });
});
app.post("/api/admin/release-reports/draft", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const report = releaseReportService.createDraft({ ...req.body, sourceAgent: req.body?.sourceAgent || `admin:${req.user.id}` });
    res.status(201).json({ ok: true, report });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "发布摘要保存失败" });
  }
});
app.put("/api/admin/release-reports/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const report = releaseReportService.updateDraft(req.params.id, req.body || {});
    res.json({ ok: true, report });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "发布摘要更新失败" });
  }
});
app.put("/api/admin/release-reports/:id/failure-note", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const report = releaseReportService.updateFailureNote(req.params.id, req.body?.failureNote);
    res.json({ ok: true, report });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "失败说明更新失败" });
  }
});
app.put("/api/admin/release-digests/:dateKey", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const digest = releaseReportService.updateDailyDigest(req.params.dateKey, req.body?.userSummary);
    res.json({ ok: true, digest });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "每日摘要更新失败" });
  }
});
app.delete("/api/admin/release-digests/:dateKey", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const digest = releaseReportService.deleteDailyDigest(req.params.dateKey);
    res.json({ ok: true, digest });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "每日摘要删除失败" });
  }
});
app.post("/api/admin/release-reports/:id/publish-product-announcement", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const report = releaseReportService.get(req.params.id);
    if (!report) return res.status(404).json({ ok: false, error: "发布摘要不存在" });
    if (report.status !== "verified" || !report.userSummary) return res.status(400).json({ ok: false, error: "仅已验证且有用户摘要的记录可以发布公告" });
    const announcement = { text: report.userSummary, align: "left", height: "auto", updatedAt: new Date().toISOString() };
    fs.writeFileSync(ANNOUNCEMENT_FILE, JSON.stringify(announcement, null, 2), "utf8");
    const published = releaseReportService.publishProductAnnouncement(req.params.id, announcement.updatedAt);
    logApiCall("[RELEASE_REPORT/PUBLISH]", { reportId: published.id, userId: req.user.id });
    res.json({ ok: true, report: published, announcement });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "产品公告发布失败" });
  }
});
app.post("/api/admin/release-reports/:id/withdraw", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const report = releaseReportService.get(req.params.id);
    if (!report) return res.status(404).json({ ok: false, error: "发布摘要不存在" });
    if (report.status !== "published") return res.status(400).json({ ok: false, error: "当前记录尚未发布产品公告" });
    const announcement = loadJSON(ANNOUNCEMENT_FILE, null);
    if (!announcement || announcement.text !== report.userSummary) return res.status(409).json({ ok: false, error: "产品公告已被其他内容更新，未自动覆盖；请手动处理后再撤回记录。" });
    const cleared = { ...announcement, text: "", updatedAt: new Date().toISOString() };
    fs.writeFileSync(ANNOUNCEMENT_FILE, JSON.stringify(cleared, null, 2), "utf8");
    const withdrawn = releaseReportService.withdraw(req.params.id);
    logApiCall("[RELEASE_REPORT/WITHDRAW]", { reportId: withdrawn.id, userId: req.user.id });
    res.json({ ok: true, report: withdrawn });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "公告撤回失败" });
  }
});
app.get("/api/admin/jobs", requireAuth, requireRole("admin"), (req, res) => {
  const status = String(req.query.status || "");
  const userId = String(req.query.userId || "");
  const workflowId = String(req.query.workflowId || "");
  const modelId = String(req.query.modelId || "");
  const search = String(req.query.search || "").trim().toLowerCase();
  let jobs = readAdminJobs();
  if (status) jobs = jobs.filter(j => j.status === status);
  if (userId) jobs = jobs.filter(j => j.userId === userId);
  if (workflowId) jobs = jobs.filter(j => j.workflowId === workflowId);
  if (modelId) jobs = jobs.filter(j => j.modelId === modelId);
  if (search) jobs = jobs.filter(j => [
    j.jobId,
    j.userId,
    j.workflowId,
    j.modelId,
    j.providerId,
    j.providerModelId,
    j.upstreamTaskId,
    j.idempotencyKey,
    j.error?.code,
    j.error?.message,
    ...(Array.isArray(j.routePlan) ? j.routePlan : []),
    ...(Array.isArray(j.routeAttempts) ? j.routeAttempts.map(item => item?.providerId) : []),
  ].some(v => String(v || "").toLowerCase().includes(search)));
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = Math.max(0, parseInt(req.query.offset) || ((page - 1) * limit));
  res.json({ jobs: jobs.slice(offset, offset + limit).map(publicJob), total: jobs.length, page, limit, totalPages: Math.max(1, Math.ceil(jobs.length / limit)) });
});
app.get("/api/admin/jobs/:jobId", requireAuth, requireRole("admin"), (req, res) => {
  const found = findAdminJob(req.params.jobId);
  if (!found) return res.status(404).json({ error: "任务不存在" });
  const { job, videoTask } = found;
  const user = adminUsers.findById(job.userId, { decryptFields: ["email"] });
  const ledger = sanitizeAdminValue(readCreditLedger().filter(row => row.jobId === job.jobId));
  const safeSnapshot = job.requestSnapshot
    ? sanitizeAdminValue(job.requestSnapshot)
    : videoTask ? sanitizeAdminValue({
        protocol: videoTask.executionSnapshot?.protocol || "",
        videoMode: videoTask.executionSnapshot?.videoMode || "",
        videoCapabilities: videoTask.executionSnapshot?.videoCapabilities || null,
      })
    : sanitizeAdminValue(job.requestSnapshot || {});
  const outputs = sanitizeAdminValue(job.outputs || []);
  const ledgerCharged = ledger.filter(x => x.type === "debit").reduce((sum, x) => sum + Number(x.amount || 0), 0);
  const ledgerRefunded = ledger.filter(x => x.type === "refund").reduce((sum, x) => sum + Number(x.amount || 0), 0);
  res.json({
    job: { ...publicJob(job), outputs, requestSummary: safeSnapshot, requestSnapshot: undefined },
    user: user ? { id: user.id, email: user.email, name: user.name, tier: resolveMembershipTier(user) } : { id: job.userId },
    ledger,
    summary: {
      durationMs: job.completedAt ? Math.max(0, new Date(job.completedAt).getTime() - new Date(job.createdAt).getTime()) : null,
      outputCount: outputs.length,
      charged: videoTask ? Number(videoTask.totalCost || 0) : ledgerCharged,
      refunded: videoTask?.refunded ? Number(videoTask.totalCost || 0) : ledgerRefunded,
    },
  });
});

const RESOURCE_DASHBOARD_RANGES = {
  "24h": { milliseconds: 24 * 60 * 60 * 1000, bucket: "hour", count: 24 },
  "7d": { milliseconds: 7 * 24 * 60 * 60 * 1000, bucket: "day", count: 7 },
  "30d": { milliseconds: 30 * 24 * 60 * 60 * 1000, bucket: "day", count: 30 },
};

function dashboardNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function dashboardTimestamp(value) {
  const time = Date.parse(value || "");
  return Number.isFinite(time) ? time : 0;
}

function dashboardBucketStart(timestamp, bucket) {
  const date = new Date(timestamp);
  if (bucket === "hour") date.setUTCMinutes(0, 0, 0);
  else date.setUTCHours(0, 0, 0, 0);
  return date.toISOString();
}

function dashboardBucketLabel(key, bucket) {
  const date = new Date(key);
  return date.toLocaleString("zh-CN", bucket === "hour"
    ? { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }
    : { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" });
}

function dashboardModelLabel(modelId) {
  const model = modelStore[modelId] || {};
  return publicModelLabel(modelId, model);
}

function dashboardJobSucceeded(job) {
  return ["completed", "succeeded", "success", "done"].includes(String(job?.status || "").toLowerCase());
}

function dashboardOutputCount(job) {
  if (!dashboardJobSucceeded(job)) return 0;
  if (Array.isArray(job?.outputs) && job.outputs.length) return job.outputs.length;
  return 1;
}

function dashboardJobType(job) {
  const workflow = String(job?.workflowId || job?.requestSnapshot?.workflow || "").toLowerCase();
  const role = String(job?.requestSnapshot?.role || "").toLowerCase();
  return workflow.includes("video") || role.includes("video") ? "video" : "image";
}

function buildResourceDashboard({ range = "24h", bucket = "" } = {}) {
  const config = RESOURCE_DASHBOARD_RANGES[range] || RESOURCE_DASHBOARD_RANGES["24h"];
  const now = Date.now();
  const from = now - config.milliseconds;
  const bucketMode = bucket === "hour" || bucket === "day" ? bucket : config.bucket;
  const count = bucketMode === "hour" ? (range === "24h" ? 24 : Math.ceil(config.milliseconds / (60 * 60 * 1000))) : config.count;
  const buckets = [];
  const bucketMs = bucketMode === "hour" ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const first = new Date(now - (count - 1) * bucketMs);
  const firstStart = dashboardBucketStart(first.getTime(), bucketMode);
  for (let index = 0; index < count; index += 1) {
    const key = new Date(new Date(firstStart).getTime() + index * bucketMs).toISOString();
    buckets.push({ key, label: dashboardBucketLabel(key, bucketMode), activeUserIds: new Set(), newUsers: 0, generationJobs: 0, generatedOutputs: 0, grantedCredits: 0, rechargeFen: 0 });
  }
  const bucketMap = new Map(buckets.map(item => [item.key, item]));
  const bucketFor = timestamp => bucketMap.get(dashboardBucketStart(timestamp, bucketMode));
  const users = adminUsers.find(() => true, { decryptFields: ["email"] });
  const jobs = readJobs().filter(job => dashboardTimestamp(job.createdAt) >= from && dashboardTimestamp(job.createdAt) <= now);
  const transactions = getAllTransactions({ limit: Number.MAX_SAFE_INTEGER }).transactions.filter(row => dashboardTimestamp(row.createdAt) >= from && dashboardTimestamp(row.createdAt) <= now);
  const orders = listAllPaymentOrders(DATA_DIR).filter(order => order.status === "paid" && dashboardTimestamp(order.paidAt || order.createdAt) >= from && dashboardTimestamp(order.paidAt || order.createdAt) <= now);
  const walletState = loadJSON(billingWalletFiles(DATA_DIR).wallets, { users: {} });
  const activeUserIds = new Set();
  const userStats = new Map(users.map(user => [String(user.id), { id: user.id, name: user.name || "未命名用户", email: user.email || "", credits: dashboardNumber(user.credits), requests: 0, outputs: 0, consumedCredits: 0 }]));
  const modelStats = new Map();
  let imageGenerationJobs = 0;
  let videoGenerationJobs = 0;
  let imageGeneratedOutputs = 0;
  let videoGeneratedOutputs = 0;
  const ensureModel = modelId => {
    const id = String(modelId || "unknown");
    if (!modelStats.has(id)) modelStats.set(id, { id, label: dashboardModelLabel(id), requests: 0, outputs: 0, consumedCredits: 0, failed: 0 });
    return modelStats.get(id);
  };
  const touchUser = userId => {
    const id = String(userId || "");
    if (!id) return null;
    activeUserIds.add(id);
    return userStats.get(id) || null;
  };

  for (const user of users) {
    const createdAt = dashboardTimestamp(user.createdAt);
    if (createdAt >= from && createdAt <= now) {
      const item = bucketFor(createdAt);
      if (item) item.newUsers += 1;
    }
  }
  for (const job of jobs) {
    const timestamp = dashboardTimestamp(job.createdAt);
    const item = bucketFor(timestamp);
    const user = touchUser(job.userId);
    const outputs = dashboardOutputCount(job);
    if (dashboardJobType(job) === "video") {
      videoGenerationJobs += 1;
      videoGeneratedOutputs += outputs;
    } else {
      imageGenerationJobs += 1;
      imageGeneratedOutputs += outputs;
    }
    if (item) {
      item.activeUserIds.add(String(job.userId || ""));
      item.generationJobs += 1;
      item.generatedOutputs += outputs;
    }
    if (user) {
      user.requests += 1;
      user.outputs += outputs;
    }
    const model = ensureModel(job.modelId);
    model.requests += 1;
    model.outputs += outputs;
    if (!dashboardJobSucceeded(job)) model.failed += 1;
  }

  let promoGranted = 0;
  let monthlyGranted = 0;
  let timesCardGranted = 0;
  for (const row of transactions) {
    const user = touchUser(row.userId);
    const amount = dashboardNumber(row.amount);
    const timestamp = dashboardTimestamp(row.createdAt);
    const item = bucketFor(timestamp);
    if (amount < 0) {
      const cost = Math.abs(amount);
      if (user) user.consumedCredits += cost;
      const modelId = row.meta?.modelId || row.meta?.billingModelId;
      if (modelId) ensureModel(modelId).consumedCredits += cost;
    }
    if (amount > 0 && ["daily_checkin", "register_bonus", "invite_reward", "redeem_code"].includes(String(row.type || "").toLowerCase())) {
      promoGranted += amount;
      if (item) item.grantedCredits += amount;
    }
  }
  for (const [userId, wallet] of Object.entries(walletState.users || {})) {
    for (const [type, lots] of [["promo", wallet?.promoLots], ["monthly", wallet?.monthlyLots], ["times_card", wallet?.timesCardLots]]) {
      for (const lot of Array.isArray(lots) ? lots : []) {
        const granted = dashboardNumber(lot.granted);
        const timestamp = dashboardTimestamp(lot.purchasedAt || lot.grantedAt || lot.createdAt);
        if (timestamp >= from && timestamp <= now) {
          const item = bucketFor(timestamp);
          if (item) item.grantedCredits += granted;
          if (type === "promo") promoGranted += granted;
          if (type === "monthly") monthlyGranted += granted;
          if (type === "times_card") timesCardGranted += granted;
        }
      }
    }
  }

  let rechargeFen = 0;
  const rechargeProducts = new Map();
  for (const order of orders) {
    const timestamp = dashboardTimestamp(order.paidAt || order.createdAt);
    const amount = Math.max(0, dashboardNumber(order.schedPriceFen));
    rechargeFen += amount;
    const productKey = String(order.skuId || order.productName || "unknown");
    const product = rechargeProducts.get(productKey) || { id: productKey, name: order.productName || productKey, orders: 0, rechargeFen: 0 };
    product.orders += 1;
    product.rechargeFen += amount;
    rechargeProducts.set(productKey, product);
    const item = bucketFor(timestamp);
    if (item) item.rechargeFen += amount;
  }

  let remainingPromoCredits = 0;
  let remainingMonthlyCredits = 0;
  let remainingTimesCards = 0;
  for (const wallet of Object.values(walletState.users || {})) {
    for (const lot of Array.isArray(wallet?.promoLots) ? wallet.promoLots : []) remainingPromoCredits += Math.max(0, dashboardNumber(lot.remaining) - dashboardNumber(lot.reserved));
    for (const lot of Array.isArray(wallet?.monthlyLots) ? wallet.monthlyLots : []) remainingMonthlyCredits += Math.max(0, dashboardNumber(lot.remaining) - dashboardNumber(lot.reserved));
    for (const lot of Array.isArray(wallet?.timesCardLots) ? wallet.timesCardLots : []) remainingTimesCards += Math.max(0, dashboardNumber(lot.remaining) - dashboardNumber(lot.reserved));
  }
  const permanentCredits = users.reduce((sum, user) => sum + Math.max(0, dashboardNumber(user.credits)), 0);
  const generatedOutputs = jobs.reduce((sum, job) => sum + dashboardOutputCount(job), 0);
  const failedJobs = jobs.filter(job => !dashboardJobSucceeded(job)).length;
  const consumedCredits = [...userStats.values()].reduce((sum, user) => sum + user.consumedCredits, 0);
  const models = [...modelStats.values()].map(model => ({ ...model, successRate: model.requests ? Math.round((model.requests - model.failed) / model.requests * 1000) / 10 : 0 })).sort((a, b) => b.requests - a.requests || b.consumedCredits - a.consumedCredits).slice(0, 12);
  const totalModelRequests = models.reduce((sum, model) => sum + model.requests, 0);
  models.forEach(model => { model.share = totalModelRequests ? Math.round(model.requests / totalModelRequests * 1000) / 10 : 0; });
  const rankedUsers = [...userStats.values()].filter(user => activeUserIds.has(String(user.id))).sort((a, b) => b.consumedCredits - a.consumedCredits || b.requests - a.requests).slice(0, 10);
  return {
    ok: true,
    range: Object.prototype.hasOwnProperty.call(RESOURCE_DASHBOARD_RANGES, range) ? range : "24h",
    bucket: bucketMode,
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    generatedAt: new Date().toISOString(),
    summary: {
      activeUsers: activeUserIds.size,
      newUsers: users.filter(user => { const timestamp = dashboardTimestamp(user.createdAt); return timestamp >= from && timestamp <= now; }).length,
      generationJobs: jobs.length,
      generatedOutputs,
      imageGenerationJobs,
      videoGenerationJobs,
      imageGeneratedOutputs,
      videoGeneratedOutputs,
      failedJobs,
      promoGranted,
      monthlyGranted,
      permanentGranted: 0,
      timesCardGranted,
      consumedCredits,
      rechargeFen,
      rechargeOrders: orders.length,
      remainingCredits: permanentCredits + remainingPromoCredits + remainingMonthlyCredits,
      remainingPromoCredits,
      remainingMonthlyCredits,
      remainingTimesCards,
      permanentCredits,
    },
    series: buckets.map(item => ({ ...item, activeUsers: item.activeUserIds.size, activeUserIds: undefined })),
    models,
    rechargeProducts: [...rechargeProducts.values()].sort((a, b) => b.rechargeFen - a.rechargeFen).slice(0, 8),
    users: rankedUsers,
  };
}

app.get("/api/admin/resource-dashboard", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json(buildResourceDashboard({ range: String(req.query.range || "24h"), bucket: String(req.query.bucket || "") }));
  } catch (error) {
    console.error("[ADMIN/RESOURCE-DASHBOARD]", error);
    res.status(500).json({ ok: false, error: "资源仪表盘加载失败" });
  }
});

app.get("/api/jobs/:jobId/failure-advice", requireAuth, (req, res) => {
  const job = findUserJobByRef(req.user.id, req.params.jobId);
  if (!job) return res.status(404).json({ error: "任务不存在" });
  const userRecord = adminUsers.findById(req.user.id) || { roles: req.user.roles || [] };
  res.json({
    ok: true,
    job: publicJob(job),
    ...buildFailureAdvice(job, userRecord),
  });
});
app.post("/api/jobs/:jobId/stop-refund", requireAuth, maintenanceGuard("credit_charge"), (req, res) => {
  const job = findUserJobByRef(req.user.id, req.params.jobId);
  if (!job) return res.status(404).json({ error: "任务不存在" });
  if (!String(job.status || "").startsWith("failed") && job.status !== "paused" && job.status !== "queued" && job.status !== "running") {
    return res.status(400).json({ error: "当前任务状态不支持停止退款" });
  }
  const ledger = readCreditLedger().filter(row => row.jobId === job.jobId);
  const charged = ledger.filter(row => row.type === "debit").reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const refundedAlready = ledger.filter(row => row.type === "refund").reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const existingStopRefund = ledger.find(row => row.chargeType === "user_stop_refund" && row.type === "refund");
  const refundable = Math.max(0, charged - refundedAlready);
  const reason = String(req.body?.reason || "用户选择停止生成并退款").trim();
  let refunded = 0;
  let reused = false;
  if (existingStopRefund || refundable <= 0 && charged > 0) {
    reused = Boolean(existingStopRefund);
    refunded = existingStopRefund ? Number(existingStopRefund.amount || 0) : 0;
    updateJob(job.jobId, {
      status: "failed",
      costStatus: "refunded",
      userAction: "stopped_and_refunded",
      error: { code: "USER_STOPPED", message: reason },
    });
  } else if (refundable > 0) {
    const refund = recordCreditLedgerOnce({
      userId: job.userId,
      jobId: job.jobId,
      chargeType: "user_stop_refund",
      type: "refund",
      amount: refundable,
      reason: "user_stop_refund",
      idempotencyKey: job.idempotencyKey || job.jobId,
      meta: { source: "user_stop_refund", reason },
    });
    reused = Boolean(refund.reused);
    refunded = Number(refund.entry.amount || refundable) || refundable;
    if (!refund.reused && refunded > 0) {
      const currentUser = adminUsers.findById(job.userId) || {};
      const nextCredits = Number(currentUser.credits || 0) + refunded;
      adminUsers.update(job.userId, { credits: nextCredits });
      recordTransaction(job.userId, refunded, "refund", "用户停止生成退款", { jobId: job.jobId, idempotencyKey: job.idempotencyKey || job.jobId });
    }
    updateJob(job.jobId, {
      status: "failed",
      costStatus: "refunded",
      userAction: "stopped_and_refunded",
      error: { code: "USER_STOPPED", message: reason },
    });
  } else {
    updateJob(job.jobId, {
      status: "failed",
      userAction: "stopped",
      error: { code: "USER_STOPPED", message: reason },
    });
  }
  const updated = readJobs().find(j => j.jobId === job.jobId) || job;
  res.json({
    ok: true,
    reused,
    alreadyRefunded: reused || refundedAlready + refunded >= charged && charged > 0,
    refunded,
    charged,
    job: publicJob(updated),
    advice: buildFailureAdvice(updated, adminUsers.findById(req.user.id) || { roles: req.user.roles || [] }),
  });
});
app.get("/api/admin/credit-ledger", requireAuth, requireRole("admin"), (req, res) => { const userId = req.query.userId ? String(req.query.userId) : ""; let rows = readCreditLedger(); if (userId) rows = rows.filter(r => r.userId === userId); const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100)); res.json({ entries: rows.slice(0, limit), total: rows.length }); });
app.get("/api/membership/me", requireAuth, (req, res) => {
  const user = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
  if (!user) return res.status(404).json({ error: "User not found" });
  const benefits = getMembershipBenefits();
  const membership = effectiveMembership(user, benefits);
  const quotas = quotaWorkflowIds(benefits).map(workflowId => getQuotaSnapshot(DATA_DIR, user, workflowId));
  const quotaSummary = Object.fromEntries(quotas.map(item => [item.workflowId, {
    used: item.used,
    total: item.total,
    remaining: item.remaining,
    date: item.date,
  }]));
  res.json({
    ok: true,
    tier: membership.tier,
    currentTier: membership.tier,
    membership,
    effectiveMembership: membership,
    credits: user.credits || 0,
    quotas,
    quotaSummary,
    benefitsCatalog: { features: benefits.features, workflows: benefits.workflows, tiers: benefits.tiers },
  });
});

function redeemVoucherForIdentity(req, res, { userId, entrypoint, clientId = "" }) {
  const result = redeemCode(DATA_DIR, req.body?.code, { id: userId }, adminUsers, {
    entrypoint,
    clientId,
    requestId: req.get("Idempotency-Key") || "",
  });
  if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
  const grant = result.record?.grant || {};
  if (!result.reused) {
    recordCreditLedgerOnce({
      userId,
      jobId: result.record.id,
      chargeType: "redeem_code",
      type: grant.credits > 0 ? "credit" : "redeem",
      amount: grant.credits || 0,
      reason: grant.credits > 0 ? "卡密兑换积分" : "卡密兑换权益",
      idempotencyKey: result.record.codeId,
      meta: { redeemRecordId: result.record.id, codeId: result.record.codeId, grant },
    });
  }
  if (result.grantApplied && grant.credits > 0) {
  }
  if (result.grantApplied && result.record?.commissionable && Number(result.record?.salePriceFen || 0) > 0) {
    try {
      const affiliateResult = ingestAffiliateCommerceEvent(DATA_DIR, {
        eventId: `redeem:${result.record.id}`,
        buyerId: userId,
        source: "voucher_redeem",
        skuCode: result.record.skuCode,
        skuType: result.record.skuType,
        paidFen: result.record.salePriceFen,
        commissionable: true,
      }, adminUsers);
      logApiCall("[AFFILIATE/INGEST/REDEEM]", {
        eventId: affiliateResult.event?.eventId,
        status: affiliateResult.event?.status,
        commissionId: affiliateResult.commission?.id || "",
      });
    } catch (error) {
      // 发货不能因分销附属账本异常而失败；事件可由后台按 redeem id 补录。
      logApiCall("[AFFILIATE/INGEST/REDEEM/ERR]", { redeemId: result.record.id, error: error.message });
    }
  }
  logApiCall("[MEMBERSHIP/REDEEM]", { userId, entrypoint, reused: !!result.reused, codeId: result.record?.codeId, campaignId: result.record?.campaignId, grant });
  const user = result.user || adminUsers.findById(userId, { decryptFields: ["email"] });
  if (result.grantApplied && grant.membershipTier === "member") {
  }
  const benefits = getMembershipBenefits();
  const membership = effectiveMembership(user, benefits);
  const quotas = quotaWorkflowIds(benefits).map(workflowId => getQuotaSnapshot(DATA_DIR, user, workflowId));
  const quotaSummary = Object.fromEntries(quotas.map(item => [item.workflowId, {
    used: item.used,
    total: item.total,
    remaining: item.remaining,
    date: item.date,
  }]));
  res.json({
    ok: true,
    reused: !!result.reused,
    record: result.record,
    user,
    tier: membership.tier,
    currentTier: membership.tier,
    membership,
    effectiveMembership: membership,
    credits: user?.credits || 0,
    quotas,
    quotaSummary,
  });
}

app.post("/api/membership/redeem", requireAuth, membershipRedeemLimiter, (req, res) => {
  return redeemVoucherForIdentity(req, res, { userId: req.user.id, entrypoint: "web" });
});

app.post("/api/rpa/membership/redeem", requireSoftwareKeyIdentity, membershipRedeemLimiter, (req, res) => {
  return redeemVoucherForIdentity(req, res, {
    userId: req.softwareKey.userId,
    entrypoint: "rpa",
    clientId: req.softwareKey.id,
  });
});

app.post("/api/agent/membership/redeem", requireAuth, membershipRedeemLimiter, (req, res) => {
  return redeemVoucherForIdentity(req, res, { userId: req.user.id, entrypoint: "agent" });
});

app.post("/api/membership/free-quota/consume", requireAuth, (req, res) => {
  const workflowId = String(req.body?.workflowId || "");
  const user = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
  if (!user) return res.status(404).json({ error: "User not found" });
  const benefits = getMembershipBenefits();
  if (!benefits.workflows?.[workflowId]) return res.status(400).json({ error: "invalid workflowId" });
  const result = consumeFreeQuota(DATA_DIR, user, workflowId, req.body?.idempotencyKey || "");
  if (result.consumed) {
    const quotaKey = req.body?.idempotencyKey || "free_quota_" + result.date + "_" + workflowId + "_" + result.used;
    recordCreditLedgerOnce({
      userId: user.id,
      jobId: "quota_" + result.date + "_" + workflowId + "_" + user.id,
      chargeType: quotaKey,
      type: "free",
      amount: 0,
      reason: "免费额度消耗",
      idempotencyKey: req.body?.idempotencyKey || "",
      meta: { workflowId, date: result.date, period: result.period, freeRound: true, used: result.used, total: result.total },
    });
  }
  res.json({ ok: true, ...result });
});

app.get("/api/membership-benefits", (req, res) => {
  res.json({ ok: true, benefits: getMembershipBenefits() });
});

app.get("/api/admin/membership-benefits", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, benefits: getMembershipBenefits() });
});

app.post("/api/admin/membership-benefits", requireAuth, requireRole("admin"), (req, res) => {
  const benefits = saveBenefits(DATA_DIR, req.body?.benefits || req.body || {});
  logApiCall("[ADMIN/MEMBERSHIP_BENEFITS]", { adminId: req.user.id });
  res.json({ ok: true, benefits });
});

app.post("/api/admin/users/:id/membership", requireAuth, requireRole("admin"), (req, res) => {
  const { id } = req.params;
  const { quotaBonus, expiresAt } = req.body || {};
  const user = adminUsers.findById(id, { decryptFields: ["email"] });
  if (!user) return res.status(404).json({ error: "User not found" });
  const tier = String(req.body?.tier || "free").toLowerCase() === "member" ? "member" : "free";
  const membershipRoles = new Set(["free", "member", "silver", "gold", "diamond"]);
  const roles = new Set(Array.isArray(user.roles) ? user.roles.filter(r => !membershipRoles.has(String(r).toLowerCase())) : ["user"]);
  if (tier === "member") roles.add("member");
  const status = ["active", "disabled"].includes(String(req.body?.status || "active").toLowerCase())
    ? String(req.body?.status || "active").toLowerCase()
    : "active";
  const membership = tier === "member"
    ? { tier: "member", status, expiresAt: expiresAt || null, updatedAt: new Date().toISOString() }
    : null;
  const patch = { membership, roles: [...roles] };
  if (quotaBonus && typeof quotaBonus === "object") patch.quotaBonus = quotaBonus;
  adminUsers.update(id, patch);
  const updated = adminUsers.findById(id, { decryptFields: ["email"] });
  logApiCall("[ADMIN/USER_MEMBERSHIP]", { adminId: req.user.id, userId: id, tier });
  res.json({ ok: true, membership, roles: updated.roles, effective: membershipSummary(updated) });
});

app.get("/api/admin/voucher-templates", requireAuth, requireRole("admin"), (req, res) => {
  const templates = listVoucherTemplates(DATA_DIR, { includeArchived: req.query.includeArchived !== "false" });
  res.json({ ok: true, templates });
});

app.post("/api/admin/voucher-templates", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const template = saveVoucherTemplate(DATA_DIR, req.body || {}, req.user.id);
    logApiCall("[ADMIN/VOUCHER_TEMPLATE/SAVE]", { adminId: req.user.id, templateId: template.id, version: template.version });
    res.json({ ok: true, template });
  } catch (error) {
    res.status(400).json({ error: error.message || "模板保存失败" });
  }
});

app.get("/api/admin/voucher-campaigns", requireAuth, requireRole("admin"), (req, res) => {
  const allCampaigns = listVoucherCampaigns(DATA_DIR);
  const allRedemptions = listVoucherRedemptions(DATA_DIR);
  const stats = allCampaigns.reduce((summary, campaign) => {
    summary.issued += Number(campaign.stats?.issued || 0);
    summary.redeemed += Number(campaign.stats?.redeemed || 0);
    return summary;
  }, { issued: 0, redeemed: 0, users: new Set() });
  for (const record of allRedemptions) {
    if (record.userId) stats.users.add(record.userId);
  }
  let campaigns = allCampaigns;
  const q = String(req.query.q || "").trim().toLowerCase();
  const status = String(req.query.status || "").trim().toLowerCase();
  const entrypoint = String(req.query.entrypoint || "").trim().toLowerCase();
  if (q) campaigns = campaigns.filter(item => [item.name, item.note, item.description, item.id].some(value => String(value || "").toLowerCase().includes(q)));
  if (status) campaigns = campaigns.filter(item => item.status === status);
  if (entrypoint) campaigns = campaigns.filter(item => item.allowedEntrypoints?.includes(entrypoint));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = (page - 1) * limit;
  res.json({
    ok: true,
    campaigns: campaigns.slice(offset, offset + limit),
    entrypoints: VOUCHER_ENTRYPOINTS,
    stats: { issued: stats.issued, redeemed: stats.redeemed, users: stats.users.size },
    total: campaigns.length,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(campaigns.length / limit)),
  });
});

app.post("/api/admin/voucher-campaigns", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = createVoucherCampaign(DATA_DIR, req.body || {}, req.user.id);
    logApiCall("[ADMIN/VOUCHER_CAMPAIGN/CREATE]", { adminId: req.user.id, campaignId: result.campaign.id, count: result.codes.length, entrypoints: result.campaign.allowedEntrypoints });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message || "批次创建失败" });
  }
});

app.post("/api/admin/voucher-campaigns/:id/generate", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const codes = generateVoucherCampaignCodes(DATA_DIR, req.params.id, req.body?.count || 1, req.user.id);
    logApiCall("[ADMIN/VOUCHER_CAMPAIGN/GENERATE]", { adminId: req.user.id, campaignId: req.params.id, count: codes.length });
    res.json({ ok: true, codes });
  } catch (error) {
    res.status(400).json({ error: error.message || "卡密生成失败" });
  }
});

app.post("/api/admin/voucher-campaigns/:id/status", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const campaign = setVoucherCampaignStatus(DATA_DIR, req.params.id, req.body?.status, req.user.id);
    if (!campaign) return res.status(404).json({ error: "批次不存在" });
    logApiCall("[ADMIN/VOUCHER_CAMPAIGN/STATUS]", { adminId: req.user.id, campaignId: campaign.id, status: campaign.status });
    res.json({ ok: true, campaign });
  } catch (error) {
    res.status(400).json({ error: error.message || "状态更新失败" });
  }
});

app.delete("/api/admin/voucher-campaigns/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = deleteVoucherCampaign(DATA_DIR, req.params.id, req.user.id);
    if (!result) return res.status(404).json({ error: "批次不存在或已删除" });
    logApiCall("[ADMIN/VOUCHER_CAMPAIGN/DELETE]", {
      adminId: req.user.id,
      campaignId: result.campaignId,
      disabledCodes: result.disabledCodes,
      preservedRedemptions: result.preservedRedemptions,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message || "批次删除失败" });
  }
});

app.get("/api/admin/voucher-campaigns/:id/codes", requireAuth, requireRole("admin"), (req, res) => {
  let codes = listVoucherCampaignCodes(DATA_DIR, req.params.id);
  const status = String(req.query.status || "").trim().toLowerCase();
  if (status) codes = codes.filter(item => item.status === status);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = (page - 1) * limit;
  res.json({ ok: true, codes: codes.slice(offset, offset + limit), total: codes.length, page, limit, totalPages: Math.max(1, Math.ceil(codes.length / limit)) });
});

app.get("/api/admin/voucher-redemptions", requireAuth, requireRole("admin"), (req, res) => {
  let records = listVoucherRedemptions(DATA_DIR);
  const userId = String(req.query.userId || "").trim();
  const campaignId = String(req.query.campaignId || "").trim();
  const entrypoint = String(req.query.entrypoint || "").trim().toLowerCase();
  if (userId) records = records.filter(item => item.userId === userId);
  if (campaignId) records = records.filter(item => item.campaignId === campaignId);
  if (entrypoint) records = records.filter(item => item.entrypoint === entrypoint);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = (page - 1) * limit;
  res.json({ ok: true, records: records.slice(offset, offset + limit), total: records.length, page, limit, totalPages: Math.max(1, Math.ceil(records.length / limit)) });
});

app.get("/api/admin/redeem-codes", requireAuth, requireRole("admin"), (req, res) => {
  let codes = listRedeemCodes(DATA_DIR);
  const q = String(req.query.q || "").trim();
  const status = String(req.query.status || "");
  if (q) codes = codes.filter(c => redeemCodeMatchesQuery(c, q));
  if (status) codes = codes.filter(c => c.status === status);
  codes = codes.map(c => sanitizeCode(c));
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = Math.max(0, parseInt(req.query.offset) || ((page - 1) * limit));
  res.json({ ok: true, codes: codes.slice(offset, offset + limit), total: codes.length, page, limit, totalPages: Math.max(1, Math.ceil(codes.length / limit)) });
});

app.post("/api/admin/redeem-codes/generate", requireAuth, requireRole("admin"), (req, res) => {
  const created = generateRedeemCodes(DATA_DIR, req.body || {}, req.user.id)
    .map(code => sanitizeCode(code, { revealCode: true }));
  logApiCall("[ADMIN/REDEEM_CODE/GENERATE]", { adminId: req.user.id, count: created.length });
  res.json({ ok: true, codes: created });
});

app.post("/api/admin/redeem-codes/:id/disable", requireAuth, requireRole("admin"), (req, res) => {
  const code = disableRedeemCode(DATA_DIR, req.params.id, req.user.id);
  if (!code) return res.status(404).json({ error: "Redeem code not found" });
  res.json({ ok: true, code: sanitizeCode(code) });
});

app.get("/api/admin/redeem-records", requireAuth, requireRole("admin"), (req, res) => {
  let records = listRedeemRecords(DATA_DIR);
  const userId = String(req.query.userId || "");
  if (userId) records = records.filter(r => r.userId === userId);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const offset = Math.max(0, parseInt(req.query.offset) || ((page - 1) * limit));
  res.json({ ok: true, records: records.slice(offset, offset + limit), total: records.length, page, limit, totalPages: Math.max(1, Math.ceil(records.length / limit)) });
});

app.get("/api/admin/model-routing", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, ...modelRoutingService.listAdmin() });
});

app.get("/api/admin/model-capability-profiles", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, profiles: Object.values(MODEL_CAPABILITY_PROFILES) });
});

app.get("/api/admin/provider-presets", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, presets: modelRoutingService.listAdmin().presets });
});

app.post("/api/admin/provider-presets", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, preset: modelRoutingService.savePreset(req.body || {}) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.delete("/api/admin/provider-presets/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    if (SYSTEM_PROVIDER_PRESETS[req.params.id] && req.body?.confirmationId !== req.params.id) {
      return res.status(400).json({ ok: false, error: "永久删除系统协议需要确认具体协议 ID" });
    }
    modelRoutingService.deletePreset(req.params.id);
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/model-capability-catalog", requireAuth, requireRole("admin"), (_req, res) => {
  res.json({ ok: true, schemaVersion: 1, templates: Object.values(MODEL_CAPABILITY_TEMPLATES) });
});

app.get("/api/admin/resources/workspace", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, workspace: adminResourceWorkspaceService.workspace() });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message || "资源工作区读取失败" });
  }
});

app.post("/api/admin/resources/suppliers/:supplierId/discover-models", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const workspace = adminResourceWorkspaceService.workspace();
    const supplier = workspace.suppliers.find(item => item.id === req.params.supplierId);
    if (!supplier) return res.status(404).json({ ok: false, error: "供应商不存在" });
    const requestedChannelId = String(req.body?.channelId || "").trim();
    if (requestedChannelId && !supplier.channelIds.includes(requestedChannelId)) {
      return res.status(400).json({ ok: false, error: "所选渠道不属于当前供应商" });
    }
    const channelIds = requestedChannelId ? [requestedChannelId] : supplier.channelIds;
    const connections = channelIds.map(id => modelRoutingService.channelForServer(id)).filter(Boolean);
    const result = await discoverSupplierModels({
      supplierId: supplier.id,
      connections,
      presets: modelRoutingService.presets(),
    });
    res.json({ ok: true, channelId: requestedChannelId || "", ...result });
  } catch (error) {
    res.status(502).json({ ok: false, error: error.message || "供应商模型发现失败" });
  }
});

app.post("/api/admin/resources/pricing/validate", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, rule: validatePricingRule(req.body || {}) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/resources/pricing/quote", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, quote: quotePricingRule(req.body?.rule || {}, req.body?.parameters || {}) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/resources/pricing/llm-prompt", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, prompt: buildPricingLlmPrompt(req.body?.category) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.put("/api/admin/resources/models/:modelId/pricing", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const modelId = String(req.params.modelId || "");
    const model = modelStore[modelId];
    if (!model || modelId.startsWith("_")) return res.status(404).json({ ok: false, error: "逻辑模型不存在" });
    const rule = validatePricingRule(req.body?.rule || {});
    const expectedCategory = resourcePricingCategoryForModel(model);
    if (rule.category !== expectedCategory) {
      return res.status(400).json({ ok: false, error: `该模型必须使用 ${expectedCategory} 分类计价模板` });
    }
    model.resourcePricing = rule;
    modelStore[modelId] = model;
    saveJSON(MODELS_FILE, modelStore);
    res.json({ ok: true, modelId, rule });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/provider-connections", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const connection = modelRoutingService.saveConnection(req.body || {});
    res.json({ ok: true, connection });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.put("/api/admin/provider-connections/:id/enabled", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const connection = modelRoutingService.saveConnection({ id: req.params.id, enabled: req.body?.enabled === true });
    res.json({ ok: true, connection });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.delete("/api/admin/provider-connections/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    modelRoutingService.deleteConnection(req.params.id);
    res.json({ ok: true });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.post("/api/admin/provider-connections/:id/test", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const workspace = adminResourceWorkspaceService.workspace();
    const channel = modelRoutingService.channelForServer(req.params.id)
      || workspace.channels.find(item => item.id === req.params.id);
    if (!channel) return res.status(404).json({ ok: false, error: "供应商渠道不存在" });
    const preset = modelRoutingService.presets()[channel.presetId];
    if (!preset) return res.status(400).json({ ok: false, error: "来源渠道协议不存在" });
    const result = await discoverProviderModels({ connection: channel, preset, timeoutMs: 12000 });
    res.json({ ok: true, tested: true, modelCount: result.candidates?.count || 0 });
  } catch (error) { res.status(400).json({ ok: false, error: error.message || "供应商连接测试失败" });
  }
});

// 发布前连接测试：按渠道模型「声明的能力」逐项发真实请求（chat / 图片 / 视频 / PDF / OCR）
app.post("/api/admin/channel-models/:id/test-connection", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    // 渠道模型来自路由服务（workspace 快照里没有 channelModels 字段）；未发布候选按请求体临时构造
    const channelModel = resolveProbeTarget({
      channelModels: modelRoutingService.listAdmin().channelModels,
      id: req.params.id,
      draft: req.body?.channelModel,
    });
    if (!channelModel) return res.status(404).json({ ok: false, error: "渠道模型不存在" });
    const channel = modelRoutingService.channelForServer(channelModel.channelId);
    if (!channel) return res.status(404).json({ ok: false, error: "供应商渠道不存在" });
    const preset = modelProtocolPreset(channelModel, channel, modelRoutingService.presets());
    const inheritChannel = preset.id === channel.presetId;
    const capabilitySpec = req.body?.capabilitySpec || channelModel.capabilitySpec || channelModel.capabilities || {};
    const result = await probeChannelConnection({
      channel,
      channelModel,
      capabilitySpec,
      operations: req.body?.operations || [],
      preset: {
        ...preset,
        authMode: channel.authMode || preset.authMode,
        // 与线上同路：模型级协议覆盖 / 端口覆盖优先，其次渠道，再次协议预设
        requestTemplate: resolveRequestTemplate({
          requestTemplate: channelModel.requestTemplate || (inheritChannel ? channel.requestTemplate : undefined),
          requestPath: channelModel.requestPath,
        }, preset),
        responseTemplate: channelModel.responseTemplate || (inheritChannel ? channel.responseTemplate : undefined) || preset.responseTemplate,
      },
    });
    res.json({ ok: result.ok, result });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "连接测试失败" });
  }
});

app.post("/api/admin/resources/supplier-flow/publish", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = modelRoutingService.publishSupplierFlow(req.body || {});
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = Number(error.statusCode || error.status || 400);
    res.status(status >= 500 ? 400 : status).json({ ok: false, error: error.message || "供应商配置发布失败", code: error.code || "SUPPLIER_FLOW_PUBLISH_FAILED" });
  }
});

app.post("/api/admin/provider-connections/:id/import-models", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = modelRoutingService.importModelsFromConnection(req.params.id, req.body?.modelIds);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "上游模型导入失败" });
  }
});

app.put("/api/admin/channel-models/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const channelModel = modelRoutingService.saveChannelModel({ ...(req.body || {}), id: req.params.id });
    res.json({ ok: true, channelModel });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "渠道模型保存失败" });
  }
});

app.delete("/api/admin/channel-models/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = modelRoutingService.deleteChannelModel(req.params.id);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "渠道模型删除失败" });
  }
});

app.put("/api/admin/channel-models/:id/cost", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const current = modelRoutingService.listAdmin().channelModels.find(item => item.id === req.params.id);
    if (!current) return res.status(404).json({ ok: false, error: "渠道模型不存在" });
    const rule = validatePricingRule(req.body?.rule || {});
    const channelModel = modelRoutingService.saveChannelModel({ ...current, supplierPricing: rule });
    res.json({ ok: true, channelModel, rule });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "供应商成本保存失败" });
  }
});

app.post("/api/admin/channel-models/map", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const channelModelIds = [...new Set((Array.isArray(req.body?.channelModelIds) ? req.body.channelModelIds : [])
      .map(value => String(value || "").trim()).filter(Boolean))];
    if (!channelModelIds.length) return res.status(400).json({ ok: false, error: "请至少选择一个渠道模型" });
    const routing = modelRoutingService.listAdmin();
    const byId = new Map((routing.channelModels || []).map(item => [item.id, item]));
    const targetModelId = String(req.body?.logicalModelId || "").trim();
    const createDrafts = req.body?.createDrafts === true;
    const mapped = [];
    for (const channelModelId of channelModelIds) {
      const channelModel = byId.get(channelModelId);
      if (!channelModel) throw new Error(`渠道模型不存在：${channelModelId}`);
      const logicalModelId = targetModelId || String(channelModel.upstreamModel || channelModel.id)
        .replace(/[^a-zA-Z0-9._:\/-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);
      if (!logicalModelId) throw new Error(`无法为 ${channelModel.id} 生成逻辑模型 ID`);
      if (!modelStore[logicalModelId]) {
        if (!createDrafts) throw new Error(`逻辑模型不存在：${logicalModelId}`);
        const profile = MODEL_CAPABILITY_PROFILES[channelModel.capabilityProfileId] || MODEL_CAPABILITY_PROFILES["image-generation"];
        modelStore[logicalModelId] = {
          name: logicalModelId,
          label: channelModel.upstreamModel || logicalModelId,
          type: channelModel.capabilityProfileId === "video-generation" ? "video" : channelModel.capabilityProfileId === "text-generation" ? "reasoning" : ["multimodal", "media-understanding", "vision", "video-understanding", "ocr"].includes(channelModel.capabilityProfileId) ? "multimodal" : "custom",
          role: profile.role,
          capabilityProfileId: channelModel.capabilityProfileId,
          active: false,
          visible: false,
          minTier: "free",
        };
        modelStore._modelOrder ||= [];
        if (!modelStore._modelOrder.includes(logicalModelId)) modelStore._modelOrder.push(logicalModelId);
      }
      const saved = modelRoutingService.saveChannelModel({ ...channelModel, logicalModelId });
      const currentBinding = modelRoutingService.listAdmin().bindings[logicalModelId];
      if (!currentBinding) modelRoutingService.saveBinding(logicalModelId, { mode: "direct", channelModelId: saved.id });
      mapped.push({ channelModelId: saved.id, logicalModelId });
    }
    saveJSON(MODELS_FILE, modelStore);
    res.json({ ok: true, mapped });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "渠道模型映射失败" });
  }
});

app.post("/api/admin/route-groups", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const group = modelRoutingService.saveRouteGroup(req.body || {});
    res.json({ ok: true, group });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.delete("/api/admin/route-groups/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    modelRoutingService.deleteRouteGroup(req.params.id);
    res.json({ ok: true });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.put("/api/admin/model-route-bindings/:modelId", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const binding = modelRoutingService.saveBinding(req.params.modelId, req.body || {});
    res.json({ ok: true, binding });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

app.post("/api/admin/route-groups/:id/preview", requireAuth, requireRole("admin"), (req, res) => {
  try {
    res.json({ ok: true, ...modelRoutingService.previewRouteGroup(req.params.id, req.body || {}) });
  } catch (error) {
    res.status(404).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/models", requireAuth, requireRole("admin"), (req, res) => {
  const routing = modelRoutingService.listAdmin();
  const connectionById = new Map(routing.connections.map(item => [item.id, item]));
  const safe = {};
  for (const [id, m] of sortedModelEntries(modelStore)) {
    const {
      cost: _cost,
      costPerImage: _costPerImage,
      costTiers: _costTiers,
      pricingFeature: _pricingFeature,
      pricingMode: _pricingMode,
      pricingAuthority: _pricingAuthority,
      resolutionSurcharges: _resolutionSurcharges,
      qualityResolutionSurcharges: _qualityResolutionSurcharges,
      mediaPricing: _mediaPricing,
      videoCapabilities: _videoCapabilities,
      ...masked
    } = m;
    const billingModelId = resolveRoutedBillingModelId(id, modelStore);
    if (modelSupportsQuality(modelStore[billingModelId] || m)) {
      const billingModel = modelStore[billingModelId] || m;
      masked.supportedQualities = modelQualityCapabilities(billingModel);
      if (billingModel.parameterCapabilities) masked.parameterCapabilities = billingModel.parameterCapabilities;
      masked.defaultQuality = normalizeImageQualityForModel(billingModel.defaultQuality, billingModel);
    }
    if (masked.api?.apiKey) masked.api = { ...masked.api, apiKey: "***" };
    if (masked.apiKey) masked.apiKey = "***";
    const routeChannelId = routedImageChannelId(id, m);
    const requestAdapter = getModelRequestAdapter(id);
    const adminCapabilities = modelRoutingService.publicCapabilities?.(id)
      || effectiveCapabilities({ ...m, id });
    const adapterState = {
      adapterReady: !!requestAdapter && requestAdapter.role === m.role,
      adapterProtocol: requestAdapter?.protocol || "",
    };
    if (routeChannelId) {
      const { api, apiKey, endpoint, baseUrl, ...routedModel } = masked;
      safe[id] = { ...routedModel, ...adapterState, channelId: routeChannelId, billingModelId, inheritsPricing: billingModelId !== id };
    } else {
      safe[id] = { ...masked, ...adapterState, billingModelId, inheritsPricing: billingModelId !== id };
    }
    if (safe[id]?.role === VIDEO_GENERATE_ROLE) {
      const routedVideoCapabilities = modelRoutingService.publicVideoCapabilities(id);
      if (routedVideoCapabilities) safe[id].videoCapabilities = routedVideoCapabilities;
      else delete safe[id].videoCapabilities;
    }
    safe[id].capabilities = adminCapabilities;
    safe[id].capabilitySummary = capabilitySummary(adminCapabilities);
    if (connectionById.has(id)) safe[id].capabilityProfileId = connectionById.get(id).capabilityProfileId;
  }
  res.json({ models: safe, modelOrder: getModelOrder(modelStore), publicModelOrder: publicModelOrder(modelStore), routeBindings: routing.bindings });
});
app.post("/api/admin/models", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId, config } = req.body;
  if (!modelId || !config) return res.status(400).json({ error: "Missing modelId or config" });
  if (Object.prototype.hasOwnProperty.call(config, "videoCapabilities")) {
    return res.status(400).json({ error: "视频能力已迁移到供应商模型，请在供应商中心编辑", code: "VIDEO_CAPABILITIES_MOVED_TO_CHANNEL_MODEL" });
  }
  if (Object.prototype.hasOwnProperty.call(config, "videoPricing")) {
    return res.status(400).json({ error: "视频价格已迁移到定价模板，请在定价模板中编辑", code: "VIDEO_PRICING_MOVED_TO_RESOURCE_TEMPLATE" });
  }
  const deprecatedPricingFields = ["cost", "costPerImage", "costTiers", "pricingFeature", "pricingMode", "pricingAuthority", "resolutionSurcharges", "qualityResolutionSurcharges", "mediaPricing"];
  const deprecatedPricingField = deprecatedPricingFields.find(field => Object.prototype.hasOwnProperty.call(config, field));
  if (deprecatedPricingField) return res.status(400).json({ error: `字段 ${deprecatedPricingField} 已移除，请在定价模板中编辑显式价格规则`, code: "LEGACY_PRICING_FIELD_REJECTED" });
  if (isGptImage2Model(modelId, config) && config.supportedQualities !== undefined) {
    if (!Array.isArray(config.supportedQualities) || !supportedImageQualities({ supportedQualities: config.supportedQualities }, []).length) {
      return res.status(400).json({ error: "请至少保留一个质量档位", code: "INVALID_MODEL_QUALITY_CAPABILITY" });
    }
  }
  // 如果模型已存在，仍用合并更新（兼容编辑）；不存在则创建
  const defaults = {
    name: modelId,
    label: config.label || modelId,
    type: config.type || "custom",
    active: true,
    role: config.role || "generate",
    channelId: config.channelId || config.providerId || config.imageProviderId || config.channel || "",
    api: {
      endpoint: config.apiEndpoint || config.api?.endpoint || "",
      apiKey: config.apiKey || config.api?.apiKey || "",
      model: config.model || config.api?.model || modelId,
      authMode: config.authMode || config.api?.authMode || "bearer",
    },
  };
  if (config.template) defaults.template = config.template;
  if (config.refTemplate) defaults.refTemplate = config.refTemplate;
  modelStore[modelId] = { ...defaults, ...config };
  if (config.supportedResolutions !== undefined) {
    modelStore[modelId].supportedResolutions = supportedImageResolutions({ supportedResolutions: config.supportedResolutions });
  }
  if (modelStore[modelId].role === "generate") {
    const supported = supportedImageResolutions(modelStore[modelId]);
    const preferred = normalizeImageResolutionOption(modelStore[modelId].defaultResolution);
    modelStore[modelId].defaultResolution = supported.includes(preferred) ? preferred : supported[0];
  }
  // 追加到排序列表末尾
  if (!modelStore._modelOrder) modelStore._modelOrder = [];
  if (!modelStore._modelOrder.includes(modelId)) modelStore._modelOrder.push(modelId);
  saveJSON(MODELS_FILE, modelStore);
  res.json({ ok: true, modelId });
});

// 模型排序持久化（必须在 :modelId 参数路由之前定义，否则 /reorder 会被 :modelId 捕获）
app.post("/api/admin/models/reorder", requireAuth, requireRole("admin"), (req, res) => {
  const { order, publicOnly = false } = req.body;
  if (!Array.isArray(order)) return res.status(400).json({ error: "order must be an array" });
  if (new Set(order).size !== order.length) return res.status(400).json({ error: "order contains duplicate model IDs" });
  if (publicOnly) {
    const expected = publicModelOrder(modelStore);
    const expectedSet = new Set(expected);
    if (order.length !== expected.length || order.some(id => !expectedSet.has(id))) {
      return res.status(400).json({ error: "public order must contain every user-selectable model exactly once" });
    }
    let cursor = 0;
    modelStore._modelOrder = getModelOrder(modelStore).map(id => (
      expectedSet.has(id) ? order[cursor++] : id
    ));
    saveJSON(MODELS_FILE, modelStore);
    return res.json({ ok: true, publicModelOrder: publicModelOrder(modelStore) });
  }
  // 验证 ID 都在 modelStore 中
  for (const id of order) {
    if (id.startsWith('_')) continue;
    if (!modelStore[id]) return res.status(400).json({ error: `Model ${id} not found` });
  }
  modelStore._modelOrder = order;
  saveJSON(MODELS_FILE, modelStore);
  res.json({ ok: true, modelOrder: getModelOrder(modelStore), publicModelOrder: publicModelOrder(modelStore) });
});

app.post("/api/admin/models/:modelId", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  if (!modelStore[modelId]) return res.status(404).json({ error: "Model not found" });
  if (Object.prototype.hasOwnProperty.call(req.body || {}, "videoCapabilities")) {
    return res.status(400).json({ error: "视频能力已迁移到供应商模型，请在供应商中心编辑", code: "VIDEO_CAPABILITIES_MOVED_TO_CHANNEL_MODEL" });
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, "videoPricing")) {
    return res.status(400).json({ error: "视频价格已迁移到定价模板，请在定价模板中编辑", code: "VIDEO_PRICING_MOVED_TO_RESOURCE_TEMPLATE" });
  }
  const deprecatedPricingFields = ["cost", "costPerImage", "costTiers", "pricingFeature", "pricingMode", "pricingAuthority", "resolutionSurcharges", "qualityResolutionSurcharges", "mediaPricing"];
  const deprecatedPricingField = deprecatedPricingFields.find(field => Object.prototype.hasOwnProperty.call(req.body || {}, field));
  if (deprecatedPricingField) return res.status(400).json({ error: `字段 ${deprecatedPricingField} 已移除，请在定价模板中编辑显式价格规则`, code: "LEGACY_PRICING_FIELD_REJECTED" });
  const { apiKey, baseUrl, model, authMode, protocol, role, channelId, providerId, imageProviderId, channel, billingModelId: requestedBillingModelId, template, refTemplate, label, reqTemplate, resTemplate, models, active, visible, healthProbe, minTier, requiredFeature, minPixels, defaultResolution, supportedResolutions, supportedQualities, defaultQuality, type, paramAdapter } = req.body;
  if (active !== undefined && typeof active !== "boolean") return res.status(400).json({ error: "active must be boolean" });
  if (visible !== undefined && typeof visible !== "boolean") return res.status(400).json({ error: "visible must be boolean" });
  const api = modelStore[modelId].api || {};
  if (apiKey !== undefined && apiKey !== "***" && apiKey.trim()) api.apiKey = apiKey;
  if (baseUrl !== undefined) api.endpoint = baseUrl;
  if (model !== undefined) api.model = model;
  if (authMode !== undefined) api.authMode = authMode === "xApiKey" ? "xApiKey" : "bearer";
  if (protocol !== undefined) api.protocol = String(protocol || "").trim();
  const nextChannelId = channelId ?? providerId ?? imageProviderId ?? channel;
  const nextBillingModelId = requestedBillingModelId === undefined
    ? modelStore[modelId].billingModelId
    : String(requestedBillingModelId || '').trim();
  if (requestedBillingModelId !== undefined && nextBillingModelId && nextBillingModelId !== 'self' && nextBillingModelId !== modelId && !modelStore[nextBillingModelId]) {
    return res.status(400).json({ error: "计费归属模型不存在", code: "INVALID_BILLING_MODEL" });
  }
  if (nextChannelId !== undefined) modelStore[modelId].channelId = String(nextChannelId || "").trim();
  if (requestedBillingModelId !== undefined) {
    if (nextBillingModelId) modelStore[modelId].billingModelId = nextBillingModelId === 'self' ? modelId : nextBillingModelId;
    else delete modelStore[modelId].billingModelId;
  }
  if (template !== undefined) modelStore[modelId].template = template;
  if (refTemplate !== undefined) modelStore[modelId].refTemplate = refTemplate;
  if (label !== undefined) modelStore[modelId].label = label;
  if (role !== undefined) modelStore[modelId].role = String(role || "generate").trim() || "generate";
  if (type !== undefined) modelStore[modelId].type = type;
  if (reqTemplate !== undefined) modelStore[modelId].reqTemplate = reqTemplate;
  if (resTemplate !== undefined) modelStore[modelId].resTemplate = resTemplate;
  if (models !== undefined) modelStore[modelId].models = models;
  if (paramAdapter !== undefined) modelStore[modelId].paramAdapter = paramAdapter && typeof paramAdapter === "object" && !Array.isArray(paramAdapter) ? paramAdapter : {};
  if (active !== undefined) modelStore[modelId].active = active;
  if (visible !== undefined) modelStore[modelId].visible = visible;
  if (healthProbe !== undefined) modelStore[modelId].healthProbe = healthProbe;
  if (minTier !== undefined) modelStore[modelId].minTier = TIER_RANK[minTier] === undefined ? "free" : minTier;
  if (requiredFeature !== undefined) modelStore[modelId].requiredFeature = requiredFeature || "";
  if (minPixels !== undefined) modelStore[modelId].minPixels = Math.max(0, parseInt(minPixels) || 0);
  if (defaultResolution !== undefined) modelStore[modelId].defaultResolution = String(defaultResolution || "").trim();
  if (supportedResolutions !== undefined) {
    modelStore[modelId].supportedResolutions = supportedImageResolutions({ supportedResolutions });
  }
  if (supportedQualities !== undefined || defaultQuality !== undefined) {
    if (supportedQualities !== undefined && (!Array.isArray(supportedQualities) || supportedQualities.length === 0)) {
      return res.status(400).json({ error: "请至少保留一个质量档位", code: "INVALID_MODEL_QUALITY_CAPABILITY" });
    }
    const qualityCapability = normalizeModelQualityCapabilityInput(supportedQualities, defaultQuality, modelStore[modelId]);
    modelStore[modelId].supportedQualities = qualityCapability.supportedQualities;
    modelStore[modelId].defaultQuality = qualityCapability.defaultQuality;
  }
  if (modelStore[modelId].role === "generate") {
    const supported = supportedImageResolutions(modelStore[modelId]);
    const preferred = normalizeImageResolutionOption(modelStore[modelId].defaultResolution);
    modelStore[modelId].defaultResolution = supported.includes(preferred) ? preferred : supported[0];
  }
  modelStore[modelId].api = api;
  saveJSON(MODELS_FILE, modelStore);
  res.json({
    ok: true,
    modelId,
    active: modelStore[modelId].active !== false,
    visible: modelStore[modelId].visible !== false,
  });
});

app.delete("/api/admin/models/:modelId", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  if (!modelStore[modelId]) return res.status(404).json({ error: "Model not found" });
  try {
    const result = modelRoutingService.deleteModel(modelId, { modelsFile: MODELS_FILE });
    delete modelStore[modelId];
    if (modelStore._modelOrder) {
      modelStore._modelOrder = modelStore._modelOrder.filter(id => id !== modelId);
    }
    logApiCall("[ADMIN/MODEL_DELETE]", { adminId: req.user.id, modelId, deleted: result.deleted });
    res.json({ ok: true, deleted: result.deleted, dependencies: result.dependencies });
  } catch (error) {
    const status = Number(error.statusCode || 409);
    if (error.code === "MODEL_DELETE_DEPENDENCY") {
      return res.status(status).json({ error: error.message, code: error.code, dependencies: error.details || [] });
    }
    console.warn("[ADMIN/MODEL_DELETE]", error?.message || error);
    res.status(500).json({ error: error?.message || "模型删除失败", code: "MODEL_DELETE_FAILED" });
  }
});

// 获取可用模板列表
app.get("/api/admin/model-templates", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { BUILTIN_TEMPLATES } = await import("./utils/model-template.js");
    const list = Object.entries(BUILTIN_TEMPLATES).map(([key, tpl]) => ({
      key, label: tpl.label, description: tpl.description
    }));
    res.json({ templates: list });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Script routes
app.get("/api/admin/models/:modelId/script", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  res.json({ ok: true, hasScript: hasScript(modelId) });
});
app.post("/api/admin/models/:modelId/script", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  const { content, script, ext } = req.body;
  const scriptContent = content || script;
  if (!scriptContent) return res.status(400).json({ error: "Missing script content" });
  try {
    saveScript(modelId, scriptContent, ext || '.js');
    // 从脚本首行注释提取模型名
    let label = null;
    const titleMatch = scriptContent.match(/\/\*{2,}\s*\n\s+\*\s+(.+)/) || scriptContent.match(/#\s*(.+)/);
    if (titleMatch) label = titleMatch[1].trim();
    if (label) {
      const store = loadJSON(MODELS_FILE, {});
      if (store[modelId]) { store[modelId].label = label; saveJSON(MODELS_FILE, store); }
    }
    res.json({ ok: true, label });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.delete("/api/admin/models/:modelId/script", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  deleteScript(modelId);
  res.json({ ok: true });
});

// 模型模板测试 API
app.post("/api/admin/models/:modelId/test-template", requireAuth, requireRole("admin"), async (req, res) => {
  const { modelId } = req.params;
  const model = modelStore[modelId];
  if (!model) return res.status(404).json({ error: "模型不存在" });
  try {
    const adapter = getModelRequestAdapter(modelId);
    if (!adapter) return res.json({ ok: false, error: "模型未配置独立适配器" });
    if (adapter.role !== "generate") return res.json({ ok: false, error: `该测试入口不支持 ${adapter.role} 模型` });
    const images = await adminGenerateImage({ resolveApiConfig, modelStore }, modelId, req.body || {});
    res.json({
      ok: true,
      status: 200,
      adapter: modelId,
      protocol: adapter.protocol,
      imagesExtracted: images,
    });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// API 文档 (.md) 路由
app.get("/api/admin/models/:modelId/api-doc", requireAuth, requireRole("admin"), (req, res) => {
  const store = loadJSON(MODELS_FILE, {});
  const model = store[req.params.modelId];
  if (!model) return res.status(404).json({ error: "模型不存在" });
  res.json({ content: model.apiDoc || '' });
});

app.post("/api/admin/models/:modelId/api-doc", requireAuth, requireRole("admin"), (req, res) => {
  const store = loadJSON(MODELS_FILE, {});
  const model = store[req.params.modelId];
  if (!model) return res.status(404).json({ error: "模型不存在" });
  model.apiDoc = req.body.content || '';
  // 从 .md 文档提取标题作为模型名
  if (req.body.content) {
    const titleMatch = req.body.content.match(/^#\s+(.+)/m)
    if (titleMatch) model.label = titleMatch[1].trim()
  }
  saveJSON(MODELS_FILE, store);
  res.json({ ok: true, label: model.label });
});

// OpenAPI routes
app.post("/api/admin/models/:modelId/openapi/parse", requireAuth, requireRole("admin"), async (req, res) => {
  const { modelId } = req.params;
  const { spec } = req.body;
  if (!spec) return res.status(400).json({ error: "Missing OpenAPI spec" });
  try {
    const parsed = parseOpenApiSpec(spec);
    const cfg = saveOpenApiConfig(modelId, parsed);
    // 自动更新模型名
    let title = null;
    try {
      const raw = typeof spec === 'string' ? spec : JSON.stringify(spec);
      const infoMatch = raw.match(/title:\s*(.+)/) || raw.match(/"title"\s*:\s*"([^"]+)"/);
      if (infoMatch) title = infoMatch[1].replace(/['"]/g, '').trim();
    } catch {}
    if (title) {
      const store = loadJSON(MODELS_FILE, {});
      if (store[modelId]) { store[modelId].label = title; saveJSON(MODELS_FILE, store); }
    }
    res.json({ ok: true, config: cfg, detectedTitle: title });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.post("/api/admin/models/:modelId/openapi/fetch", requireAuth, requireRole("admin"), async (req, res) => {
  const { modelId } = req.params;
  const { body, params } = req.body;
  try {
    const cfg = loadOpenApiConfig(modelId);
    if (!cfg) return res.status(404).json({ error: "No OpenAPI config for model" });
    const result = await executeOpenApi(cfg, { body, params });
    res.json({ ok: true, result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.get("/api/admin/models/:modelId/openapi", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  const cfg = loadOpenApiConfig(modelId);
  res.json({ ok: true, config: cfg || null });
});
app.post("/api/admin/models/:modelId/openapi", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  const { spec } = req.body;
  if (!spec) return res.status(400).json({ error: "Missing OpenAPI spec" });
  try {
    const parsed = parseOpenApiSpec(spec);
    saveOpenApiConfig(modelId, parsed);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.delete("/api/admin/models/:modelId/openapi", requireAuth, requireRole("admin"), (req, res) => {
  const { modelId } = req.params;
  deleteOpenApiConfig(modelId);
  res.json({ ok: true });
});

// Dev-mode routes
app.get("/api/admin/dev-mode", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, devMode: true });
});
app.post("/api/admin/dev-mode", requireAuth, requireRole("admin"), (req, res) => {
  const { enabled } = req.body;
  res.json({ ok: true, devMode: !!enabled });
});

// AI编辑图片模型预设管理
const PRESETS_FILE = join(DATA_DIR, "model-presets.json");
app.get("/api/admin/model-presets", requireAuth, (req, res) => {
  res.json({ presets: loadJSON(PRESETS_FILE, []) });
});
app.post("/api/admin/model-presets", requireAuth, requireRole("admin"), (req, res) => {
  const { presets } = req.body;
  if (!Array.isArray(presets)) return res.status(400).json({ error: "presets must be array" });
  saveJSON(PRESETS_FILE, presets);
  res.json({ ok: true });
});

app.post("/api/admin/create-key", requireAuth, requireRole("admin"), (req, res) => {
  const { name, credits, expiresAt, models, userId } = req.body;
  const keyId = crypto.randomUUID();
  const key = generateKey();
  keyStore[keyId] = {
    key, name: name || "unnamed", credits: credits || 0, totalUsed: 0,
    createdAt: new Date().toISOString(), expiresAt: expiresAt || null,
    lastRotatedAt: new Date().toISOString(), keyVersion: "v1", boundIp: null,
    userId: userId || null,
    models: models || Object.keys(modelStore).filter(k => modelStore[k].active && modelStore[k].role !== "selling-points"),
  };
  saveJSON(KEYS_FILE, keyStore);
  res.json({ ok: true, keyId, key, name: name || "unnamed", credits: credits || 0 });
});
function usageSlotsForModel(model = {}) {
  const profileId = String(model.capabilityProfileId || (model.role === "text" ? "text-generation" : model.role === "video-generate" ? "video-generation" : model.role === "multimodal" ? "multimodal" : model.role === "segment" ? "segmentation" : "image-generation"));
  return normalizeUsageSlots(model.usageSlots, profileId);
}

app.get("/api/models", (req, res) => {
  // 可选解析用户 token 确定会员等级
  let userTier = 'free'
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const payload = verifyAccessToken(authHeader.slice(7))
      // 优先从数据库读最新角色，token 可能过期
      const user = adminUsers.findById(payload.sub) || { roles: payload.roles || [] }
      userTier = resolveMembershipTier(user)
    } catch {}
  }
  const tiers = ['free','silver','gold','diamond']
  const userIdx = tiers.indexOf(userTier)
  let accessUser = { roles: [] }
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try { const p = verifyAccessToken(authHeader.slice(7)); accessUser = adminUsers.findById(p.sub) || { roles: p.roles || [] } } catch {}
  }
  const filterRole = req.query.role || null
   const usageSlot = String(req.query.usageSlot || "").trim();
   if (usageSlot && !Object.prototype.hasOwnProperty.call(MODEL_USAGE_SLOTS, usageSlot)) return res.status(400).json({ error: "未知模型使用位置" });
  const latestByModel = latestJobsByModel(readJobs())
  const publicationTopology = publicModelRouteTopology()
  const list = sortedModelEntries(modelStore)
    .filter(([id, m]) => {
      if (!isPublicModelRoute(id, m, publicationTopology)) return false
       if (usageSlot && !usageSlotsForModel(m).includes(usageSlot)) return false
      if (!m.active) return false
      // 当指定 role 查询时（如 ?role=segment），绕过 visible 过滤，允许隐藏的工具模型被查询到
      if (filterRole) return m.role === filterRole
      return m.visible !== false
    })
    .map(([id, m]) => {
      const access = getModelAccess(accessUser, id)
      const configOk = !!resolveApiConfig(null, id)
      const health = classifyModelHealth(id, latestByModel[id], configOk)
      if (health.notifyAdmin) {
        adminAgentService.createHealthAlert({ modelId: id, jobId: health.jobId || "", level: health.level, reason: health.reason })
      }
       const routedVideoCapabilities = m.role === VIDEO_GENERATE_ROLE || m.role === VIDEO_UNDERSTANDING_ROLE
         ? modelRoutingService.publicVideoCapabilities(id)
         : null
       const publicVideo = m.role === VIDEO_GENERATE_ROLE || m.role === VIDEO_UNDERSTANDING_ROLE
         ? publicVideoModelConfig(id, routedVideoCapabilities ? { ...m, videoCapabilities: routedVideoCapabilities } : m)
         : null
      const billingModelId = resolveRoutedBillingModelId(id, modelStore)
      const billingModel = modelStore[billingModelId] || m
      const routedCapabilities = modelRoutingService.publicCapabilities?.(id)
       const effectiveModelCapabilities = routedCapabilities || effectiveCapabilities({ ...billingModel, id, role: m.role })
       const modelCapabilityConfigured = Boolean(routedCapabilities)
         || (m.capabilityStatus !== "unconfigured" && m.requiresReview !== true)
        // 前端质量挡位只认“模型自身”的质量配置（模型编辑器里的质量开关写入的
        // supportedQualities / parameterCapabilities.quality / 模型级能力声明），
        // 不再由渠道模型与路由档案的能力交集推导——否则模型没开质量也会被
        // 上游档案默认值带出 Low/Medium/High。此处的口径与 enforceModelQualitySupport 一致。
        const modelQualities = modelQualityCapabilities(billingModel)
      const modelQualityConfigured = modelQualities.length > 0
      const qualityRouting = modelSupportsQuality(billingModel)
         ? modelRoutingService.qualityCapabilities(id)
         : { configured: false, qualities: [] }
      // 可用性字典按"声明档位 ∪ 路由档位"建键：只按默认三档建键会让 auto / xhigh / max 被前端过滤掉
      const qualityKeys = [...new Set([...modelQualities, ...qualityRouting.qualities])]
      const qualityAvailability = modelSupportsQuality(billingModel) && qualityKeys.length
         ? Object.fromEntries(qualityKeys.map((key) => [key, {
             available: modelQualities.includes(key) && qualityRouting.configured && qualityRouting.qualities.includes(key),
             reason: !modelQualities.includes(key)
               ? "当前模型档案未启用该质量"
               : (qualityRouting.configured
                 ? (qualityRouting.qualities.includes(key) ? "当前路由可用" : "当前路由没有支持该质量的启用线路")
                 : "尚未配置供应商或路由成员质量能力"),
           }]))
         : null
      return {
        id,
        label: publicModelLabel(id, m),
        shortLabel: modelShortLabel(id, m),
        role: m.role || 'generate',
        usageSlots: usageSlotsForModel(m),
        minTier: 'free',
        requiredFeature: '',
        available: access.allowed,
        unavailableReason: '',
        ...(billingModel.resourcePricing ? { resourcePricing: billingModel.resourcePricing } : {}),
        supportedResolutions: effectiveModelCapabilities.outputs?.resolution?.values || supportedImageResolutions(m),
        defaultResolution: effectiveModelCapabilities.outputs?.resolution?.default || normalizeImageResolutionOption(m.defaultResolution) || supportedImageResolutions(m)[0],
        ...(billingModel.parameterCapabilities ? { parameterCapabilities: billingModel.parameterCapabilities } : {}),
         ...(modelQualityConfigured ? {
          supportedQualities: modelQualities,
          defaultQuality: normalizeImageQualityForModel(
            billingModel.defaultQuality,
            billingModel,
          ),
          qualityAvailability,
          qualityAvailabilityConfigured: qualityRouting.configured,
        } : {}),
        configOk,
        health,
                 capabilities: { ...effectiveModelCapabilities, configured: modelCapabilityConfigured, summary: capabilitySummary(effectiveModelCapabilities) },
         capabilityStatus: m.capabilityStatus || (modelCapabilityConfigured ? "declared" : "unconfigured"),
         capabilitySource: m.capabilitySource || (routedCapabilities ? "route" : "legacy"),
         ...(publicVideo?.videoCapabilities ? { videoCapabilities: publicVideo.videoCapabilities } : {}),
      }
    })
  const defaultModelId = list.find(model => IMAGE_GENERATE_MODEL_ROLES.has(model.role || "generate"))?.id || ""
  res.json({ models: list, defaultModelId })
})

// AI 聊天权益管理。价格只从全局 pricing.json 读取，这里仅维护免费轮次。
function buildAdminChatConfig(store = loadJSON(MODELS_FILE, {})) {
  const configuredRounds = Number(store._chat?.dailyFreeRounds);
  return {
    dailyFreeRounds: Number.isFinite(configuredRounds) ? Math.max(0, configuredRounds) : 3,
    ...resolveChatPricing(loadPricing()),
  };
}

app.get("/api/admin/chat-config", requireAuth, requireRole("admin"), (req, res) => {
  const store = loadJSON(MODELS_FILE, {})
  res.json(buildAdminChatConfig(store))
})

app.post("/api/admin/chat-config", requireAuth, requireRole("admin"), (req, res) => {
  const store = loadJSON(MODELS_FILE, {})
  const current = buildAdminChatConfig(store)
  const requestedRounds = req.body?.dailyFreeRounds
  if (requestedRounds !== undefined && !Number.isFinite(Number(requestedRounds))) {
    return res.status(400).json({ error: "dailyFreeRounds 必须是数字" })
  }
  const dailyFreeRounds = requestedRounds === undefined
    ? current.dailyFreeRounds
    : Math.min(1000, Math.max(0, Math.floor(Number(requestedRounds))))
  store._chat = { dailyFreeRounds }
  saveJSON(MODELS_FILE, store)
  res.json({ ok: true, config: buildAdminChatConfig(store) })
})

app.get("/api/admin/keys", requireAuth, requireRole("admin"), (req, res) => {
  const list = Object.entries(keyStore).map(([id, k]) => ({
    keyId: id, key: k.key, name: k.name,
    credits: k.credits, totalUsed: k.totalUsed, remaining: k.credits - k.totalUsed,
    createdAt: k.createdAt, expiresAt: k.expiresAt, lastUsedAt: k.lastUsedAt, lastRotatedAt: k.lastRotatedAt,
    boundIp: k.boundIp, models: k.models, keyVersion: k.keyVersion || "v1",
    keyPrefix: k.key ? k.key.substring(0, 12) : "",
    userId: k.userId || null,  }));
  res.json({ keys: list });
});
app.post("/api/admin/keys/:keyId/credits", requireAuth, requireRole("admin"), (req, res) => {
  const { keyId } = req.params; const { amount } = req.body;
  if (!keyStore[keyId]) return res.status(404).json({ error: "Key not found" });
  keyStore[keyId].credits += amount || 0;
  saveJSON(KEYS_FILE, keyStore);
  res.json({ ok: true, remaining: keyStore[keyId].credits - keyStore[keyId].totalUsed });
});
app.delete("/api/admin/keys/:keyId", requireAuth, requireRole("admin"), (req, res) => {
  const { keyId } = req.params;
  if (!keyStore[keyId]) return res.status(404).json({ error: "Key not found" });
  const keyPrefix = keyStore[keyId].key ? keyStore[keyId].key.substring(0, 12) : ""; delete keyStore[keyId]; saveJSON(KEYS_FILE, keyStore); res.json({ ok: true, keyPrefix });
});
app.post("/api/admin/keys/:keyId/rotate", requireAuth, requireRole("admin"), (req, res) => {
  const { keyId } = req.params;
  if (!keyStore[keyId]) return res.status(404).json({ error: "Key not found" });
  const oldKeyPrefix = keyStore[keyId].key ? keyStore[keyId].key.substring(0, 12) : "";
  const newKey = generateKey();
  keyStore[keyId].key = newKey; keyStore[keyId].lastRotatedAt = new Date().toISOString(); keyStore[keyId].keyVersion = "v1";
  saveJSON(KEYS_FILE, keyStore);
  res.json({ ok: true, key: newKey, oldKeyPrefix });
});
app.get("/api/verify-key", (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (!apiKey) return res.status(401).json({ error: "Missing key" });
  if (!verifyKeyIntegrity(apiKey)) return res.status(401).json({ error: "Invalid format" });
  const entry = Object.values(keyStore).find(k => k.key === apiKey);
  if (!entry) return res.status(401).json({ error: "Unknown key" });
  res.json({ ok: true, credits: entry.credits, used: entry.totalUsed, remaining: entry.credits - entry.totalUsed, name: entry.name, models: entry.models });
});

const UPLOAD_DIR = join(DATA_DIR, "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// 管理员图片上传
app.post("/api/admin/upload-image", requireAuth, requireRole("admin"), adminUpload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "未选择文件" });
  const ext = extname(req.file.originalname) || ".png";
  const safeName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`;
  try {
    fs.writeFileSync(join(UPLOAD_DIR, safeName), req.file.buffer);
    res.json({ url: "/data/uploads/" + safeName });
  } catch (e) {
    res.status(500).json({ error: "上传失败: " + e.message });
  }
});

app.post("/api/encrypt-file", keyAuth, (req, res) => {
  const filename = req.headers["x-filename"] || "upload.bin";
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const buf = Buffer.concat(chunks);
    const enc = encryptData(buf.toString("base64"));
    const fileId = crypto.randomUUID();
    fs.writeFileSync(join(UPLOAD_DIR, fileId + ".enc"), JSON.stringify({ filename, ...enc }));
    res.json({ ok: true, fileId, filename });
  });
});
app.get("/api/decrypt-file/:fileId", (req, res) => {
  const filePath = join(UPLOAD_DIR, req.params.fileId + ".enc");
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Not found" });
  const enc = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const buf = Buffer.from(decryptData(enc), "base64");
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", 'attachment; filename="' + enc.filename + '"');
  res.send(buf);
});

// ������ Image Temp Upload ������
// 前端先上传参考图，获得 ID 后生成请求只传 ID，避免 base64 撑爆内存
const TEMP_IMG_DIR = join(DATA_DIR, "temp-imgs");
fs.mkdirSync(TEMP_IMG_DIR, { recursive: true });
try { cleanupExpiredCanvasImages(); } catch {}
setInterval(() => { try { cleanupExpiredCanvasImages(); } catch {} }, 30 * 60 * 1000);
// GET /api/temp-images — 根据 IDs 取回临时图片 base64（30分钟内有效）
app.post("/api/temp-images", keyAuth, express.json({ limit: "1mb" }), (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: "No ids" });
  const images = [];
  for (const id of ids) {
    try {
      const fp = join(TEMP_IMG_DIR, id + ".json");
      if (fs.existsSync(fp)) {
        const data = JSON.parse(fs.readFileSync(fp, "utf8"));
        if (data.base64) images.push({ id, base64: data.base64, name: data.name, type: data.type });
      }
    } catch {}
  }
  res.json({ ok: true, images });
});

app.post("/api/upload/images", (req, res) => {
  const list = req.body.images;
  if (!Array.isArray(list) || list.length === 0) return res.status(400).json({ error: "No images" });
  if (list.length > 10) return res.status(400).json({ error: "Too many images, max 10" });
  for (const img of list) {
    const validation = validateTemporaryImageReference(img);
    if (!validation.ok) {
      return res.status(validation.status || 400).json({ error: validation.error, code: validation.code });
    }
  }
  const ids = [];
  for (const img of list) {
    const id = crypto.randomUUID();
    const data = { base64: img.base64 || "", name: img.name || "ref.png", type: img.type || "reference", ts: Date.now() };
    fs.writeFileSync(join(TEMP_IMG_DIR, id + ".json"), JSON.stringify(data));
    ids.push(id);
  }
  // 清理 30 分钟前的过期图片
  try {
    const files = fs.readdirSync(TEMP_IMG_DIR);
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const f of files) {
      const fp = join(TEMP_IMG_DIR, f);
      try {
        const stat = fs.statSync(fp);
        if (stat.mtimeMs < cutoff) fs.unlinkSync(fp);
      } catch {}
    }
  } catch {}
  res.json({ ok: true, ids });
});

// Canvas projects: Supabase-backed project documents with revision checks.
app.use("/api/canvas/projects", keyAuth, createCanvasProjectRoutes({
  service: canvasProjectService,
  deleteAsset: (id, userId) => deleteCanvasImage(id, { userId }),
}));

// Canvas-import: authenticated, ownership-scoped import tasks (upload + extension screenshot).
const canvasImportRoutes = createCanvasImportRoutes({
  taskService: canvasImportTaskService,
  decompositionService: canvasImportDecompositionService,
  canvasImageStore: {
    getCanvasImage,
    saveCanvasImage,
  },
  canvasProjectService,
  ossStorage: { getOssObjectBuffer: getOssObjectBuffer, getOssSignedObjectUrl },
  authenticate: keyAuth,
  logger: console,
  dataDir: DATA_DIR,
});
app.use("/api/canvas", canvasImportRoutes.router);
process.on("exit", () => { try { canvasImportRoutes.stopWorker(); } catch {} });

// Canvas user media (drag-drop / generated output, user-bound)
app.post("/api/canvas/images/direct-upload/init", keyAuth, express.json({ limit: "32kb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const upload = await initializeCanvasDirectUpload({
      userId: req.user.id,
      name: req.body?.name,
      mime: req.body?.mime,
      size: req.body?.size,
    });
    res.json({ ok: true, upload });
  } catch (error) {
    const message = error?.message || "直传初始化失败";
    const status = /格式|为空|过大|无效/i.test(message) ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

// OSS 主存储使用服务器代理的原始二进制 PUT，避免要求用户额外配置 OSS CORS。
app.put("/api/canvas/images/direct-upload/blob/:id/:slot", keyAuth, async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const slot = req.params.slot === "preview" ? "preview" : "original";
    const result = await uploadCanvasDirectObject({ userId: req.user.id, id: req.params.id, slot, stream: req });
    res.json({ ok: true, ...result });
  } catch (error) {
    const message = error?.message || "OSS 二进制上传失败";
    const status = /过大|为空|不完整|过期|大小|校验|尚未启用|时长|最长/i.test(message) ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

app.post("/api/canvas/images/direct-upload/complete", keyAuth, express.json({ limit: "32kb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const item = await completeCanvasDirectUpload({
      userId: req.user.id,
      id: req.body?.id,
      name: req.body?.name,
      mime: req.body?.mime,
      size: req.body?.size,
      previewUploaded: req.body?.previewUploaded === true,
      layout: req.body?.layout,
    });
    res.json({ ok: true, item, persistent: true });
  } catch (error) {
    const message = error?.message || "直传确认失败";
    const status = /格式|为空|过大|无效|校验|不一致|尚未上传/i.test(message) ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

app.post("/api/canvas/images/direct-upload/cancel", keyAuth, express.json({ limit: "32kb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const result = await cancelCanvasDirectUpload({
      userId: req.user.id,
      id: req.body?.id,
      name: req.body?.name,
      mime: req.body?.mime,
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error?.message || "未完成文件清理失败" });
  }
});

app.post("/api/canvas/images", keyAuth, async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const list = req.body?.images;
    if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: "No images" });
    if (list.length > canvasImageLimits.MAX_BATCH) {
      return res.status(400).json({ error: `Too many images, max ${canvasImageLimits.MAX_BATCH}` });
    }
    const items = await saveCanvasImagesBatch({ userId: req.user.id, images: list });
    res.json({
      ok: true,
      items,
      persistent: true,
      ttlHours: null,
      maxBytes: canvasImageLimits.MAX_BYTES,
      maxVideoBytes: canvasImageLimits.MAX_VIDEO_BYTES,
    });
  } catch (e) {
    const msg = e?.message || "upload failed";
    const code = /too large|Too many|No images|empty|invalid|unsupported/i.test(msg) ? 400 : 500;
    res.status(code).json({ error: msg });
  }
});
// Public-by-unguessable-id fetch (UUID); metadata still user-bound server-side
app.get("/api/canvas/images/mine", keyAuth, (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const items = listUserCanvasImages(req.user.id, { limit });
    res.json({
      ok: true,
      items,
      total: items.length,
      maxCards: 70,
      persistent: true,
      ttlHours: null,
    });
  } catch (e) {
    res.status(500).json({ error: e?.message || "list failed" });
  }
});
// Legacy video assets did not have a browser-compatible preview. This starts
// a single shared background conversion and never consumes generation slots.
app.post("/api/canvas/images/:id/ensure-preview", keyAuth, (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const id = extractCanvasImageId(req.params.id) || req.params.id;
    const result = ensureCanvasVideoPreview(id, { userId: req.user.id });
    if (!result.ok) {
      if (result.reason === "not_found") return res.status(404).json({ error: "未找到视频资源" });
      if (result.reason === "forbidden") return res.status(403).json({ error: "无权处理该视频" });
      if (result.reason === "not_video") return res.status(400).json({ error: "该资源不是视频" });
      return res.status(503).json({ error: result.item?.previewError || "兼容预览暂不可用" });
    }
    res.json({ ok: true, queued: result.queued, item: result.item });
  } catch (error) {
    res.status(500).json({ error: error?.message || "兼容预览创建失败" });
  }
});
app.patch("/api/canvas/images/:id/layout", keyAuth, express.json({ limit: "32kb" }), (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const id = extractCanvasImageId(req.params.id) || req.params.id;
    const result = updateCanvasImageLayout(id, req.user.id, req.body || {});
    if (!result.ok) {
      if (result.reason === "not_found" || result.reason === "expired") return res.status(404).json({ error: "Not found or expired" });
      if (result.reason === "forbidden") return res.status(403).json({ error: "Forbidden" });
      return res.status(400).json({ error: result.reason || "update failed" });
    }
    res.json({ ok: true, item: result.item });
  } catch (e) {
    res.status(500).json({ error: e?.message || "update failed" });
  }
});
app.post("/api/canvas/images/import-urls", keyAuth, async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "请先登录" });
    const sources = Array.isArray(req.body?.items) ? req.body.items.slice(0, 10) : [];
    if (!sources.length) return res.status(400).json({ error: "没有需要迁移的媒体" });
    const items = [];
    const errors = [];
    for (const source of sources) {
      const sourceUrl = String(source?.url || "");
      try {
        const materialized = await materializeImageToBase64(sourceUrl);
        if (!materialized?.base64) throw new Error("历史媒体读取失败");
        const saved = await saveCanvasImage({
          userId: req.user.id,
          base64: materialized.base64,
          name: source?.name || materialized.name,
          mime: source?.mime || materialized.mime,
          source: "project-migration",
          persistent: true,
        });
        items.push({ ...saved, sourceUrl });
      } catch (error) {
        errors.push({ sourceUrl, error: error?.message || "历史媒体迁移失败" });
      }
    }
    res.json({ ok: true, partial: errors.length > 0, items, errors });
  } catch (error) {
    res.status(502).json({ error: error?.message || "历史媒体迁移失败" });
  }
});
async function streamCanvasOssMedia(req, res, { data, objectPath, contentType, cacheControl = "private, max-age=3600" }) {
  const mediaType = contentType || data.mime || "application/octet-stream";
  const isVideo = String(mediaType).startsWith("video/");
  let upstream;
  try {
    upstream = await getOssObjectResponse(objectPath, {
      range: isVideo ? String(req.headers.range || "") : "",
    });
  } catch {
    return res.status(502).json({ error: "OSS 媒体读取失败" });
  }

  res.setHeader("Content-Type", mediaType);
  res.setHeader("Cache-Control", cacheControl);
  if (isVideo) res.setHeader("Accept-Ranges", "bytes");
  for (const name of ["content-range", "content-length", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (upstream.status === 416) {
    return res.status(416).end();
  }
  res.status(upstream.status === 206 ? 206 : 200);
  if (!upstream.body) return res.end(Buffer.from(await upstream.arrayBuffer()));
  const body = Readable.fromWeb(upstream.body);
  body.on("error", () => {
    if (!res.headersSent) res.status(502).json({ error: "OSS 媒体读取失败" });
    else res.destroy();
  });
  res.on("close", () => body.destroy());
  return body.pipe(res);
}

// Canvas cards use lightweight previews. Original bytes stay available through
// the base route for downloads, edits, and model-reference requests.

/**
 * Read a user canvas image's original bytes from OSS (preferred) or the local
 * record's base64. Returns null when neither source is readable.
 */
function readCanvasImageBytes(asset) {
  if (!asset) return null
  try {
    if (asset?.ossPath && typeof getOssObjectBuffer === "function") {
      const fromOss = getOssObjectBuffer(asset.ossPath)
      if (fromOss && typeof fromOss.then === "function") return fromOss
    }
    if (asset?.base64) return Buffer.from(String(asset.base64), "base64")
    return null
  } catch {
    return null
  }
}

function streamDesktopSyncAsset(req, res, data) {
  if (!data.base64) {
    if (!data.ossPath) return res.status(404).json({ ok: false, error: "素材原件不可用" });
    return streamCanvasOssMedia(req, res, { data, objectPath: data.ossPath, contentType: data.mime, cacheControl: "private, no-store" });
  }

  const bytes = Buffer.from(data.base64, "base64");
  res.type(data.mime);
  if (data.mime.startsWith("video/")) {
    res.setHeader("Accept-Ranges", "bytes");
    const range = parseByteRange(req.headers.range, bytes.length);
    if (range?.unsatisfiable) return res.status(416).set("Content-Range", `bytes */${bytes.length}`).end();
    if (range) return res.status(206).set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.length}`).send(bytes.subarray(range.start, range.end + 1));
  }
  return res.send(bytes);
}

/** Detect a supported image MIME from leading magic bytes. */
function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return ""
  const head = buffer.subarray(0, 16).toString("hex").toLowerCase()
  if (head.startsWith("89504e470d0a1a0a")) return "image/png"
  if (head.startsWith("ffd8")) return "image/jpeg"
  if (head.startsWith("52494646") && head.slice(8, 16) === "57454250") return "image/webp"
  if (head.startsWith("47494638")) return "image/gif"
  if (head.startsWith("424d")) return "image/bmp"
  return ""
}

/** Crop one rectangle out of a canvas image and return PNG bytes (or null). */
async function cropCanvasImageRegion(asset, rect) {
  let bytes = null
  try {
    const read = await readCanvasImageBytes(asset)
    bytes = read && Buffer.isBuffer(read) && read.length ? read : null
  } catch {
    bytes = null
  }
  if (!bytes) return null
  const left = Math.max(0, Math.round(Number(rect?.x) || 0))
  const top = Math.max(0, Math.round(Number(rect?.y) || 0))
  const width = Math.max(1, Math.round(Number(rect?.width || rect?.w) || 0))
  const height = Math.max(1, Math.round(Number(rect?.height || rect?.h) || 0))
  try {
    const meta = await sharp(bytes).metadata()
    const sw = Math.max(1, Math.round(Number(meta?.width) || width))
    const sh = Math.max(1, Math.round(Number(meta?.height) || height))
    const crop = {
      left: Math.min(Math.max(0, left), sw - 1),
      top: Math.min(Math.max(0, top), sh - 1),
      width: Math.min(width, Math.max(1, sw - left)),
      height: Math.min(height, Math.max(1, sh - top)),
    }
    return await sharp(bytes).extract(crop).png().toBuffer()
  } catch {
    return null
  }
}

// ─── 画布参考图专用公网出口（外部 AI 拉取参考图：无鉴权 + capability token + 限流 + 审计） ───
app.get("/api/public/canvas-ref/:id", canvasRefLimiter, async (req, res) => {
  const id = String(req.params.id || "");
  const token = String(req.query.tk || "");
  if (!canvasRefTokenValid(id, token)) {
    // 不泄露资源是否存在
    return res.status(404).json({ error: "Not found" });
  }
  const data = getCanvasImage(id);
  if (!data) return res.status(404).json({ error: "Not found" });
  logApiCall("[PUBLIC/CANVAS_REF]", { id, ip: req.ip, mime: data.mime || "", kind: data.kind || "" });
  if (!data?.base64) {
    if (data?.ossPath) {
      return streamCanvasOssMedia(req, res, { data, objectPath: data.ossPath, contentType: data.mime, cacheControl: "public, max-age=86400" });
    }
    return res.status(404).json({ error: "Not found or expired" });
  }
  try {
    const buf = Buffer.from(data.base64, "base64");
    res.setHeader("Content-Type", data.mime || "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Length", String(buf.length));
    res.send(buf);
  } catch {
    res.status(500).json({ error: "decode failed" });
  }
});

app.get("/api/canvas/images/:id/preview", (req, res) => {
  const data = getCanvasImage(req.params.id);
  if (data?.ossPreviewPath) {
    return streamCanvasOssMedia(req, res, {
      data,
      objectPath: data.ossPreviewPath,
      contentType: data.kind === "video" ? "video/mp4" : "image/webp",
    });
  }
  return res.redirect(302, `/api/canvas/images/${encodeURIComponent(req.params.id)}`);
});

app.get("/api/canvas/images/:id", (req, res) => {
  const data = getCanvasImage(req.params.id);
  if (!data?.base64) {
    if (data?.ossPath) {
      return streamCanvasOssMedia(req, res, { data, objectPath: data.ossPath, contentType: data.mime });
    }
    const cloudUrl = data?.originalUrl || data?.supabaseOriginalUrl || data?.supabasePublicUrl;
    if (/^https?:\/\//i.test(String(cloudUrl || ""))) return res.redirect(302, cloudUrl);
    return res.status(404).json({ error: "Not found or expired" });
  }
  try {
    const buf = Buffer.from(data.base64, "base64");
    res.setHeader("Content-Type", data.mime || "image/png");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (data.expiresAt) res.setHeader("X-Canvas-Image-Expires", String(data.expiresAt));
    if (String(data.mime || "").startsWith("video/")) {
      res.setHeader("Accept-Ranges", "bytes");
      const range = parseByteRange(req.headers.range, buf.length);
      if (range?.unsatisfiable) {
        res.setHeader("Content-Range", `bytes */${buf.length}`);
        return res.status(416).end();
      }
      if (range) {
        const chunk = buf.subarray(range.start, range.end + 1);
        res.status(206);
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${buf.length}`);
        res.setHeader("Content-Length", String(chunk.length));
        return res.end(chunk);
      }
    }
    res.setHeader("Content-Length", String(buf.length));
    res.send(buf);
  } catch {
    res.status(500).json({ error: "decode failed" });
  }
});
/**
 * On-demand rectangle crop of a canvas image (source-rect / sprite-sheet
 * slices). Same-origin proxy so result nodes never write one OSS object per
 * rectangle; the atlas bytes stay the single source of truth.
 */
app.get("/api/canvas/images/:id/crop", canvasCropLimiter, async (req, res) => {
  try {
    const data = getCanvasImage(req.params.id)
    if (!data) return res.status(404).json({ error: "Not found or expired" })
    const cropInput = {
      x: Number(req.query.x),
      y: Number(req.query.y),
      width: Number(req.query.w || req.query.width),
      height: Number(req.query.h || req.query.height),
    }
    const normalized = normalizeCanvasCropRect(cropInput)
    if (!normalized.ok) return res.status(400).json({ error: normalized.message, code: normalized.code })
    const rect = normalized.rect
    const bytes = await readCanvasImageBytes(data)
    if (!bytes || bytes.length > 32 * 1024 * 1024) return res.status(413).json({ error: "源图片过大，暂不支持在线裁剪" })
    const meta = await sharp(bytes).metadata().catch(() => null)
    const sw = Math.max(1, Math.round(Number(meta?.width) || rect.width))
    const sh = Math.max(1, Math.round(Number(meta?.height) || rect.height))
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > sw || rect.y + rect.height > sh) {
      return res.status(400).json({ error: "裁剪区域超出图片范围" })
    }
    const png = await cropCanvasImageRegion(data, rect)
    if (!png) return res.status(502).json({ error: "裁剪失败" })
    res.setHeader("Content-Type", "image/png")
    res.setHeader("Cache-Control", "private, max-age=3600")
    res.setHeader("Content-Length", String(png.length))
    return res.end(png)
  } catch (error) {
    logApiCall("[CANVAS/IMAGE/CROP/ERR]", { error: error?.message || String(error) })
    if (!res.headersSent) res.status(500).json({ error: "裁剪失败" })
  }
});

// Owner-only delete: local file + oss storage
app.delete("/api/canvas/images/:id", keyAuth, async (req, res) => {  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const id = extractCanvasImageId(req.params.id) || req.params.id;
    const result = await deleteCanvasImage(id, { userId: req.user.id });
    if (!result.ok) {
      if (result.reason === "not_found") return res.status(404).json({ error: "Not found or already deleted" });
      if (result.reason === "forbidden") return res.status(403).json({ error: "Forbidden" });
      return res.status(400).json({ error: result.reason || "delete failed" });
    }
    res.json({ ok: true, id: result.id });
  } catch (e) {
    res.status(500).json({ error: e?.message || "delete failed" });
  }
});
// batch delete (manual multi-select)
app.post("/api/canvas/images/delete-batch", keyAuth, express.json({ limit: "64kb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = raw.map(extractCanvasImageId).filter(Boolean).slice(0, 50);
    if (!ids.length) return res.status(400).json({ error: "No ids" });
    const results = [];
    for (const id of ids) {
      results.push(await deleteCanvasImage(id, { userId: req.user.id }));
    }
    res.json({
      ok: true,
      deleted: results.filter(r => r.ok).length,
      results,
    });
  } catch (e) {
    res.status(500).json({ error: e?.message || "delete failed" });
  }
});
app.post("/api/canvas/images/cleanup", keyAuth, express.json({ limit: "32kb" }), (req, res) => {
  const result = cleanupExpiredCanvasImages();
  res.json({ ok: true, ...result });
});
// purge all canvas images owned by current user (UI clear / residual cleanup)
app.post("/api/canvas/images/purge-mine", keyAuth, express.json({ limit: "32kb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const result = await purgeUserCanvasImages(req.user.id);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e?.message || "purge failed" });
  }
});

function readVideoTasks() {
  const value = loadJSON(VIDEO_TASKS_FILE, []);
  return Array.isArray(value) ? value : [];
}
function saveVideoTasks(tasks) {
  saveJSON(VIDEO_TASKS_FILE, (tasks || []).slice(0, 500));
}
function upsertVideoTask(task) {
  const tasks = readVideoTasks().filter((item) => item.taskId !== task.taskId);
  tasks.unshift({ ...task, updatedAt: new Date().toISOString() });
  saveVideoTasks(tasks);
  return task;
}
function releaseVideoQuota(task) {
  const quota = task?.quota;
  if (!quota?.count || task.quotaReleased) return false;
  releaseFreeQuota(DATA_DIR, task.userId, quota.workflowId, quota.idempotencyKey, quota.date);
  task.quotaReleased = true;
  return true;
}
function reservationCreditTotals(reservation) {
  const totals = { promoCredits: 0, monthlyCredits: 0, permanentCredits: 0, timesCardUses: 0 };
  for (const output of reservation?.outputs || []) {
    if (output.status !== "committed") continue;
    for (const source of output.sources || []) {
      if (source.type === "promo") totals.promoCredits += Number(source.amount || 0);
      if (source.type === "monthly") totals.monthlyCredits += Number(source.amount || 0);
      if (source.type === "permanent") totals.permanentCredits += Number(source.amount || 0);
      if (source.type === "times_card") totals.timesCardUses += Number(source.units || 1);
    }
  }
  return totals;
}

function commitMediaBillingReservation({ userId, reservationId, modelId, reason, taskId = "" }) {
  if (!reservationId) return null;
  const committed = commitBillingOutput({
    dataDir: DATA_DIR,
    userId,
    userStore: adminUsers,
    jobId: reservationId,
    outputIndex: 0,
  });
  const totals = reservationCreditTotals(committed.reservation);
  const totalCost = totals.promoCredits + totals.monthlyCredits + totals.permanentCredits;
  const currentUser = adminUsers.findById(userId);
  if (!committed.reused && totalCost > 0) {
    recordTransaction(userId, -totalCost, "consume", reason, { modelId, taskId, settlement: totals });
  }
  const overview = currentUser ? getUserBillingOverview(DATA_DIR, currentUser, adminUsers) : null;
  const remaining = Number(overview?.promo?.totalRemaining || 0)
    + Number(overview?.monthly?.totalRemaining || 0)
    + Number(overview?.permanent?.remaining || 0);
  return { totalCost, remaining, settlement: totals, reused: committed.reused };
}

function releaseMediaBillingReservation({ userId, reservationId, reason }) {
  if (!userId || !reservationId) return null;
  return releaseBillingReservation({ dataDir: DATA_DIR, userId, userStore: adminUsers, jobId: reservationId, reason });
}

function parseVideoEvidenceJson(text) {
  const source = String(text || '').trim()
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] || source
  const start = fenced.indexOf('{')
  const end = fenced.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(fenced.slice(start, end + 1)) } catch { return null }
}

const VIDEO_ANALYSIS_UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000
const VIDEO_ANALYSIS_NETWORK_RETRY_DELAY_MS = 800

function isRetryableVideoAnalysisNetworkError(error) {
  const message = String(error?.message || '').trim()
  const causeCode = String(error?.cause?.code || '').trim().toUpperCase()
  return /^fetch failed$/i.test(message) || [
    'EAI_AGAIN',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_SOCKET',
    'ENETUNREACH',
    'EHOSTUNREACH',
  ].includes(causeCode)
}
const VIDEO_ANALYSIS_PREVIEW_TIMEOUT_MS = 90 * 1000

async function analyzeWalangxVideoAsset({ job, signal, update }) {
  update('extracting')
  const record = await waitForVideoPreviewAsset({
    assetId: job.assetId,
    userId: job.userId,
    resolveAsset: getCanvasImage,
    ensurePreview: ensureCanvasVideoPreview,
    signal,
    timeoutMs: VIDEO_ANALYSIS_PREVIEW_TIMEOUT_MS,
  })
  const previewPath = String(record.ossPreviewPath || '').trim()
  const providerVideoUrl = previewPath
    ? String(getOssSignedObjectUrl(previewPath, { expiresInSeconds: 3600 }) || '').trim()
    : String(record.supabasePreviewUrl || record.previewUrl || '').trim()
  if (!/^https?:\/\//i.test(providerVideoUrl)) throw new Error('视频兼容格式暂时无法提供给分析线路，请重新上传后再试')
  const routeConfig = resolveApiConfig(null, job.modelId, { operation: 'video-understanding', duration: job.source?.analyzedDuration || 15 })
  if (!routeConfig || routeConfig.routeBlocked) throw new Error(routeBlockedErrorText(job.modelId, routeConfig))
  const candidates = [routeConfig, ...(routeConfig.fallbacks || [])]
  const healthStore = modelRoutingService.healthModelStore(modelStore)
  const duration = Math.max(0.1, Number(job.source?.analyzedDuration) || 15)
  let responseText = ''
  let lastError = null
  for (const candidate of candidates) {
    if (signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' })
    try {
      const candidateModel = healthStore[candidate.modelId] || modelStore[job.modelId]
      const protocol = resolveVideoProtocol(candidateModel)
      if (![OPENAI_VIDEO_UNDERSTANDING_PROTOCOL, GRSAI_MEDIA_UNDERSTANDING_PROTOCOL].includes(protocol)) throw new Error('当前线路不支持视频分析')
      const request = buildMediaDescriptionRequest(candidate.modelId || job.modelId, candidateModel, {
        mediaType: 'video',
        mediaUrl: providerVideoUrl,
        prompt: [
          `读取这段实际时长 ${duration.toFixed(2)} 秒的视频。分别记录画面、原声/口播、屏幕文字和声音事件；无法读取的维度必须明确标记，不得猜测。`,
          '只输出 JSON 对象，字段为 shots、transcript、ocr、audioFacts、dimensionsRead、qualityWarnings。不要输出总结、改写稿或生成提示词。',
          'shots 每项字段为 id,start,end,visualFacts,composition,camera,action,lighting,confidence,evidenceIds；镜头时间线必须从 0 开始连续覆盖到片段结束，confidence 仅 high/medium/low。',
          'transcript 和 ocr 每项字段为 id,start,end,text,confidence；audioFacts 每项字段为 id,start,end,fact,confidence。',
          'dimensionsRead 必须分别给出 video/audio/transcript/ocr 布尔值。无法确认的内容写入 qualityWarnings，不得猜测人物身份、品牌或台词。',
        ].join('\n'),
      })
      update('transcribing')
      let payload
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          payload = await requestJson(fetch, { ...request, signal }, VIDEO_ANALYSIS_UPSTREAM_TIMEOUT_MS)
          break
        } catch (error) {
          if (signal.aborted || attempt === 2 || !isRetryableVideoAnalysisNetworkError(error)) throw error
          await waitForPreviewPoll(VIDEO_ANALYSIS_NETWORK_RETRY_DELAY_MS, signal)
        }
      }
      responseText = stripVideoUnderstandingMarker(extractVideoUnderstandingText(payload))
      if (isVideoUnderstandingUnreadable(responseText)) throw new Error('供应商未能读取视频内容，请确认视频编码或切换支持视频理解的线路')
      if (responseText) break
      throw new Error('视频分析模型未返回可用内容')
    } catch (error) {
      lastError = error
      if (signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' })
    }
  }
  if (!responseText) throw lastError || new Error('视频分析供应商未返回结果')
  const parsed = parseVideoEvidenceJson(responseText)
  if (!parsed) throw new Error('视频分析供应商返回的证据 JSON 无法解析')
  update('reading_text')
  update('understanding')
  const dimensionsRead = {
    video: parsed.dimensionsRead?.video === true,
    audio: parsed.dimensionsRead?.audio === true,
    transcript: parsed.dimensionsRead?.transcript === true,
    ocr: parsed.dimensionsRead?.ocr === true,
  }
  if (!dimensionsRead.video) throw new Error('视频分析供应商未确认读取实际画面')
  if (!Array.isArray(parsed.shots) || !parsed.shots.length) throw new Error('视频分析供应商未返回有效镜头证据')
  const dimensionWarnings = [
    !dimensionsRead.audio ? '当前视频理解线路未确认读取原声音轨；不得生成确定的音乐、音效或说话人结论。' : '',
    !dimensionsRead.transcript ? '当前视频理解线路未返回可靠转录；不得把画面推测写成原片台词。' : '',
    !dimensionsRead.ocr ? '当前视频理解线路未确认屏幕文字读取；无法辨认的字幕或品牌文字必须标记待确认。' : '',
  ].filter(Boolean)
  return {
    shots: parsed.shots,
    transcript: Array.isArray(parsed.transcript) ? parsed.transcript : [],
    ocr: Array.isArray(parsed.ocr) ? parsed.ocr : [],
    audioFacts: Array.isArray(parsed.audioFacts) ? parsed.audioFacts : [],
    qualityWarnings: [
      ...(Array.isArray(parsed.qualityWarnings) ? parsed.qualityWarnings : []),
      ...dimensionWarnings,
    ],
    dimensionsRead,
  }
}

const walangxVideoReportProvider = createWalangxVideoReportProvider({
  dataDir: DATA_DIR,
  getModelStore: () => modelStore,
  resolveRoute: (modelId, request, store) => modelRoutingService.resolveCandidates(modelId, request, store),
  fallbackApiKey: env.DASHSCOPE_API_KEY || env.GRSAI_API_KEY || '',
})
const walangxVideoReportService = createWalangxVideoReportService({
  dataDir: DATA_DIR,
  skillRoot: join(root, 'server', 'skills', 'frontend', 'walangx-video-pp'),
  generate: input => walangxVideoReportProvider.generate(input),
})

const walangxVideoAnalysisService = createWalangxVideoAnalysisService({
  dataDir: DATA_DIR,
  resolveAsset: async assetId => getCanvasImage(assetId),
  validateModel: async modelId => {
    const model = modelStore[modelId]
    if (modelId !== 'gemini-3.1-pro' || !model || model.active === false || model.role !== VIDEO_UNDERSTANDING_ROLE) throw new Error('视频分析仅支持 3.1 Pro，当前模型不可用或未配置')
    const route = resolveApiConfig(null, modelId, { operation: 'video-understanding', duration: 15 })
    if (!route || route.routeBlocked) throw new Error(routeBlockedErrorText(modelId, route))
  },
  analyze: analyzeWalangxVideoAsset,
  compose: input => walangxVideoReportService.compose(input),
  billing: {
    reserve: async ({ id, userId, modelId, duration }) => {
      const userRecord = adminUsers.findById(userId)
      if (!userRecord) throw new Error('用户不存在')
      const billingModelId = resolveRoutedBillingModelId(modelId, modelStore)
      const model = modelStore[billingModelId]
      const resourcePricing = buildResourcePricingBreakdown(billingModelId, model, { mediaType: 'video', duration })
      const unitCost = resourcePricing?.total
      if (!Number.isFinite(unitCost)) throw new Error('当前视频分析模型尚未配置视频价格')
      const reservation = reserveBilling({
        dataDir: DATA_DIR,
        user: userRecord,
        userStore: adminUsers,
        jobId: id,
        request: { billingModelId, workflow: 'media-description', operation: 'video-analysis', count: 1, unitCost },
      })
      const currentUser = adminUsers.findById(userId) || userRecord
      const overview = getUserBillingOverview(DATA_DIR, currentUser, adminUsers)
      return {
        reservationId: reservation.id,
        totalCost: reservation.totals.promoCredits + reservation.totals.monthlyCredits + reservation.totals.permanentCredits,
        remaining: Number(overview?.promo?.totalRemaining || 0) + Number(overview?.monthly?.totalRemaining || 0) + Number(overview?.permanent?.remaining || 0),
      }
    },
    commit: async job => commitMediaBillingReservation({ userId: job.userId, reservationId: job.billing.reservationId, modelId: job.modelId, reason: '视频分析', taskId: job.id }),
    release: async (job, reason) => releaseMediaBillingReservation({ userId: job.userId, reservationId: job.billing.reservationId, reason: `video-analysis-${reason}` }),
  },
})

app.use('/api/chat/video-analysis', createVideoAnalysisRoutes({ service: walangxVideoAnalysisService, authenticate: keyAuth }))

function availableBillingCredits(userRecord) {
  if (!userRecord) return 0;
  const overview = getUserBillingOverview(DATA_DIR, userRecord, adminUsers);
  return Number(overview.promo.totalRemaining || 0)
    + Number(overview.monthly.totalRemaining || 0)
    + Number(overview.permanent.remaining || 0);
}

function chargeVideoRequest(req, modelId, reason, { deferSettlement = false } = {}) {
  const totalCost = Math.max(0, Number(req._creditCost?.totalCost || 0));
  const userRecord = adminUsers.findById(req.user.id);
  if (!userRecord) throw new Error("用户不存在");
  const reservationId = String(req._billingReservation?.id || "");
  if (reservationId) {
    if (deferSettlement) {
      return {
        totalCost,
        remaining: Math.max(0, Number(userRecord.credits || 0)),
        quota: req._channelFreeQuota ? { ...req._channelFreeQuota } : null,
        billingReservationId: reservationId,
      };
    }
    const billing = commitMediaBillingReservation({
      userId: req.user.id,
      reservationId,
      modelId,
      reason,
      taskId: String(req.body?._taskId || req.body?.idempotencyKey || reservationId),
    });
    return { ...billing, quota: req._channelFreeQuota ? { ...req._channelFreeQuota } : null, billingReservationId: reservationId };
  }
  const current = Math.max(0, Number(userRecord.credits || 0));
  if (current < totalCost) throw new Error("积分不足");
  const remaining = current - totalCost;
  if (totalCost > 0) {
    adminUsers.update(req.user.id, { credits: remaining });
    recordTransaction(req.user.id, -totalCost, "consume", reason, { modelId, resolution: req.body?.resolution || "" });
  }
  return { totalCost, remaining, quota: req._channelFreeQuota ? { ...req._channelFreeQuota } : null };
}
function refundVideoTask(task, reason = "AI 视频生成失败退款") {
  if (!task || task.refunded) return task;
  releaseVideoQuota(task);
  if (task.billingReservationId) {
    releaseMediaBillingReservation({ userId: task.userId, reservationId: task.billingReservationId, reason });
    task.refunded = true;
    return task;
  }
  const amount = Math.max(0, Number(task.totalCost || 0));
  if (amount > 0) {
    const userRecord = adminUsers.findById(task.userId);
    if (userRecord) {
      const restored = Math.max(0, Number(userRecord.credits || 0)) + amount;
      adminUsers.update(task.userId, { credits: restored });
      recordTransaction(task.userId, amount, "refund", reason, { modelId: task.modelId, taskId: task.taskId });
    }
  }
  task.refunded = true;
  return task;
}

async function handleMediaDescription(req, res, { forceVideo = false, semanticLabels = false } = {}) {
  let mediaType = forceVideo ? "video" : (String(req.body?.mediaType || "").toLowerCase() === "image" ? "image" : "video");
  const mediaUrl = String(req.body?.mediaUrl || req.body?.imageUrl || req.body?.videoUrl || "").trim();
  const modelId = resolveMediaDescriptionModelId(req.body?.modelId);
  const model = modelStore[modelId];
  if (!modelId || !model || !model.active || !isMediaDescriptionModel(model)) {
    return res.status(400).json({ error: "AI 描述模型不可用或未配置，请在后台「资源管理 · 功能路由」指定模型" });
  }
  if (!mediaUrl) return res.status(400).json({ error: mediaType === "image" ? "缺少图片地址" : "缺少视频地址" });
  const mediaId = extractCanvasImageId(mediaUrl);
  const storedMedia = mediaId ? getCanvasImage(mediaId) : null;
  if (storedMedia && String(storedMedia.userId) === String(req.user?.id)) {
    const storedMime = String(storedMedia.mime || storedMedia.contentType || "").toLowerCase();
    const storedName = String(storedMedia.name || storedMedia.filename || "").toLowerCase();
    mediaType = storedMime.startsWith("video/") || /\.(?:mp4|webm|mov|m4v)$/i.test(storedName) ? "video" : "image";
  } else if (/\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i.test(mediaUrl)) {
    mediaType = "video";
  }
  const requestedDuration = Number(req.body?.duration);
  let verifiedDuration = Number.isFinite(requestedDuration) && requestedDuration > 0
    ? Math.max(1, Math.min(3600, Math.ceil(requestedDuration)))
    : 5;
  if (mediaType === "video") {
    if (storedMedia && String(storedMedia.userId) === String(req.user?.id)) {
      const storedDuration = Number(storedMedia.layout?._duration);
      if (Number.isFinite(storedDuration) && storedDuration > 0) {
        verifiedDuration = Math.max(1, Math.min(3600, Math.ceil(storedDuration)));
      }
    }
  }
  req.body = { ...req.body, mediaType, mediaUrl, ...(mediaType === "video" ? { duration: verifiedDuration } : {}) };
  creditPreCheck(modelId)(req, res, async () => {
    const startedAt = Date.now();
    try {
      let descriptionInput = { ...req.body, mediaType, mediaUrl };
      if (mediaType === "video" && storedMedia && String(storedMedia.userId) === String(req.user?.id)) {
        try {
          const storyboard = await createCanvasVideoDescriptionStoryboard(mediaId, { userId: req.user.id });
          const requestedPrompt = String(req.body?.prompt || "").trim();
          descriptionInput = {
            ...descriptionInput,
            mediaUrl: storyboard.dataUrl,
            prompt: [
              "输入图片是同一视频按时间顺序排列的 3x2 关键帧故事板，请按从左到右、从上到下分析。只描述实际可见内容，不得声称听到音频；镜头运动只能依据相邻关键帧变化谨慎判断。若可读取，第一行只输出 VIDEO_OK。",
              requestedPrompt,
            ].filter(Boolean).join("\n"),
          };
        } catch (storyboardError) {
          console.warn("[MEDIA/DESCRIBE/STORYBOARD/FAILED]", {
            modelId,
            message: String(storyboardError?.message || "视频故事板生成失败").slice(0, 240),
          });
          throw new Error("本站暂时无法提取视频画面，请稍后重试或重新上传 3 分钟内片段");
        }
      }
      // 时长只属于视频；图片请求带上 duration 会被渠道能力校验判为「不支持 duration」而选不到线路
      const routeConfig = resolveApiConfig(null, modelId, mediaType === "video"
        ? { operation: "video-understanding", duration: verifiedDuration }
        : { operation: "image-understanding", referenceImageCount: 1 });
      if (!routeConfig || routeConfig.routeBlocked) throw new Error(routeBlockedErrorText(modelId, routeConfig));
      const candidates = [routeConfig, ...(routeConfig.fallbacks || [])];
      const healthStore = modelRoutingService.healthModelStore(modelStore);
      // 图片只读取一次，所有候选复用内联输入，避免上游访问需要本站认证的地址。
      let templateDescriptionInput = descriptionInput;
      let templateDescriptionInputPromise = null;
      if (mediaType === "image" || descriptionInput.mediaUrl.startsWith("data:")) {
        const sourceSummary = mediaDescriptionSourceSummary(descriptionInput.mediaUrl);
        templateDescriptionInput = { ...descriptionInput, mediaUrl: await materializeDescriptionMedia(descriptionInput.mediaUrl, req.user?.id) };
        if (mediaType === "image") descriptionInput = templateDescriptionInput;
        console.info("[MEDIA/DESCRIBE/SOURCE]", { modelId, mediaType, inputSourceKind: sourceSummary.sourceKind, materialized: true, ...mediaDescriptionSourceSummary(templateDescriptionInput.mediaUrl) });
      }
      // 候选已包含协议模板；使用同一次路由解析的结果，逐个验证正文后再收口。
      const { payload, prompt, candidate: selectedCandidate } = await requestMediaDescriptionWithFallback(candidates, {
        mediaType,
        requestCandidate: async candidate => {
          if (candidate.requestTemplate) {
            // 外链视频保留旧协议的直接 URL 输入；模板取源结果（含失败）只计算一次。
            if (mediaType === "video" && !descriptionInput.mediaUrl.startsWith("data:")) {
              templateDescriptionInputPromise ||= materializeDescriptionMedia(descriptionInput.mediaUrl, req.user?.id)
                .then(mediaUrl => ({ ...descriptionInput, mediaUrl }));
              templateDescriptionInput = await templateDescriptionInputPromise;
            }
            const described = await requestTemplateMediaDescription(candidate, templateDescriptionInput);
            return { id: String(described.payload?.id || ""), choices: [{ message: { content: described.text } }] };
          }
          const candidateModel = healthStore[candidate.modelId] || model;
          const protocol = resolveVideoProtocol(candidateModel);
          if (![OPENAI_VIDEO_UNDERSTANDING_PROTOCOL, GRSAI_MEDIA_UNDERSTANDING_PROTOCOL].includes(protocol)) throw new Error(`暂不支持的 AI 描述协议：${protocol || "未配置"}`);
          const request = buildMediaDescriptionRequest(candidate.modelId || modelId, candidateModel, descriptionInput);
          return requestJson(fetch, request, 180000);
        },
        onFailure: (candidate, error, elapsedMs) => console.warn("[MEDIA/DESCRIBE/ATTEMPT/FAILED]", { modelId, mediaType, ...mediaDescriptionAttemptSummary(candidate, error, elapsedMs) }),
      });
      const selectedModelId = selectedCandidate.modelId || modelId;
      console.info("[MEDIA/DESCRIBE/SUCCESS]", {
        modelId: selectedModelId,
        mediaType,
        upstreamRequestId: String(payload?.id || "").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 120),
        streamEvents: Number(payload?.streamEvents || 0),
        promptLength: prompt.length,
        elapsedMs: Date.now() - startedAt,
      });
      const tags = semanticLabels ? parseSemanticLabels(prompt) : null;
      if (semanticLabels && !tags.length) throw new Error("未识别到有效对象标签，请重试或手填英文标签");
      const billing = chargeVideoRequest(req, modelId, semanticLabels ? "语义标签识别" : "AI 描述");
      res.json({ ok: true, prompt, modelId, mediaType, remaining: billing.remaining, totalCost: billing.totalCost,
        ...(semanticLabels ? { text: prompt, tags, cost: billing.totalCost } : {}) });
    } catch (error) {
      console.warn("[MEDIA/DESCRIBE/FAILED]", {
        modelId,
        mediaType,
        code: error?.code || "MEDIA_DESCRIPTION_REQUEST_FAILED",
        ...(Number.isFinite(error?.upstreamStatus) ? { upstreamStatus: error.upstreamStatus } : {}),
        elapsedMs: Date.now() - startedAt,
      });
      releaseVideoQuota({ userId: req.user.id, quota: req._channelFreeQuota });
      releaseMediaBillingReservation({ userId: req.user.id, reservationId: req._billingReservation?.id, reason: "media-description-failed" });
      res.status(502).json({ error: error?.message || "AI 描述失败" });
    }
  });
}

app.post("/api/media/describe", keyAuth, maintenanceGuard("model_call"), async (req, res) => {
  return handleMediaDescription(req, res);
});

app.post("/api/video/understand", keyAuth, maintenanceGuard("model_call"), async (req, res) => {
  req.body = { ...req.body, mediaType: "video", mediaUrl: req.body?.mediaUrl || req.body?.videoUrl };
  return handleMediaDescription(req, res, { forceVideo: true });
});

function hasLocalVideoGenerationMedia(body = {}) {
  return ["imageUrls", "referenceImageUrls", "referenceVideoUrls"]
    .flatMap((key) => Array.isArray(body?.[key]) ? body[key] : [])
    .some((value) => /^(?:blob:|data:)/i.test(String(value || "").trim()));
}

function videoGenerationRouteRequest(body = {}) {
  const referenceImageCount = [...(body.imageUrls || []), ...(body.referenceImageUrls || [])].length;
  const referenceVideoCount = (body.referenceVideoUrls || []).length;
  return {
    operation: referenceVideoCount ? "reference-to-video" : referenceImageCount ? "image-to-video" : "text-to-video",
    referenceImageCount,
    referenceVideoCount,
    resolution: body.resolution || "",
    ratio: body.ratio || "",
    duration: body.duration || 0,
  };
}

app.post("/api/generate/video", keyAuth, maintenanceGuard("generate"), async (req, res) => {
  const routeRequest = videoGenerationRouteRequest(req.body || {});
  let modelId;
  try {
    modelId = functionRouteService.resolveRequest("video-generate", req.body?.modelId, routeRequest.referenceImageCount, routeRequest);
  } catch (error) {
    return res.status(error?.status || 400).json({ error: error?.message || "视频功能路由不可用", code: error?.code || "VIDEO_ROUTE_UNAVAILABLE" });
  }
  req.body = { ...(req.body || {}), modelId };
  const model = modelStore[modelId];
  if (!model || !model.active || model.role !== VIDEO_GENERATE_ROLE) {
    return res.status(400).json({ error: "视频生成模型不可用或未配置" });
  }
  if (!String(req.body?.prompt || "").trim()) return res.status(400).json({ error: "缺少视频提示词" });
  if (hasLocalVideoGenerationMedia(req.body)) {
    return res.status(400).json({ error: "参考媒体仍在本地处理中，请等待上传完成后重试" });
  }
  creditPreCheck(modelId)(req, res, async () => {
    try {
      const routeConfig = resolveApiConfig(null, modelId, {
        operation: Array.isArray(req.body?.referenceVideoUrls) && req.body.referenceVideoUrls.length ? "reference-to-video" : Array.isArray(req.body?.imageUrls) && req.body.imageUrls.length ? "image-to-video" : "text-to-video",
        prompt: String(req.body?.prompt || "").trim(),
        resolution: req.body?.resolution || "",
        ratio: req.body?.ratio || "",
        duration: req.body?.duration || 0,
        referenceImageCount: [...(req.body?.imageUrls || []), ...(req.body?.referenceImageUrls || [])].length,
        referenceVideoCount: (req.body?.referenceVideoUrls || []).length,
      });
      if (!routeConfig || routeConfig.routeBlocked) throw new Error(routeBlockedErrorText(modelId, routeConfig));
      const providerInput = await resolveVideoGenerationMediaUrls(req.body || {}, async (value) => {
        const resolved = await ensurePublicImageUrl(value, {
          userId: req.user.id,
          forceRefresh: true,
          ossExpiresInSeconds: 3600,
        });
        if (resolved?.source === "forbidden") {
          throw new Error("参考媒体不存在、已过期或无权访问，请重新上传后再试");
        }
        return resolved;
      });
      const candidates = [routeConfig, ...(routeConfig.fallbacks || [])];
      const healthStore = modelRoutingService.healthModelStore(modelStore);
      let selected = null;
      let selectedModel = null;
      let upstreamTaskId = "";
      let selectedRequestSummary = null;
      let lastError = null;
      for (const candidate of candidates) {
        try {
          const candidateModel = healthStore[candidate.modelId] || model;
          if (candidateModel.capabilitySpec) {
            const operation = providerInput.referenceVideoUrls?.length
              ? "reference-to-video"
              : providerInput.imageUrls?.length
                ? "image-to-video"
                : "text-to-video";
            const capabilityResult = validateModelRequest(candidateModel.capabilitySpec, { ...providerInput, operation });
            if (!capabilityResult.ok) {
              const detail = capabilityResult.errors[0]?.message || "视频模型能力不匹配";
              const error = new Error(detail);
              error.code = "MODEL_CAPABILITY_UNSUPPORTED";
              throw error;
            }
          }
          const request = buildVideoGenerationRequest(candidate.modelId || modelId, candidateModel, providerInput);
          const payload = await requestJson(fetch, request, 180000);
          upstreamTaskId = parseVideoGenerationSubmit(candidateModel, payload);
          selected = candidate;
          selectedModel = candidateModel;
          selectedRequestSummary = summarizeVideoGenerationRequest(request, providerInput, {
            source: "user",
            protocol: candidateModel.protocol || candidateModel.api?.protocol || candidate.protocol || "",
            providerModelId: candidate.modelId || modelId,
            upstreamModel: candidateModel.api?.model || candidateModel.name || candidate.model || candidate.modelId || modelId,
          });
          break;
        } catch (error) {
          lastError = error;
          logApiCall("[VIDEO/ROUTE/FAILED]", { modelId, providerId: candidate.providerId || candidate.modelId || "", error: sanitizeRouteAttemptError(error?.message || error, 240) });
        }
      }
      if (!selected || !upstreamTaskId) throw lastError || new Error("视频供应商均未接受任务");
      const billing = chargeVideoRequest(req, modelId, "AI 视频生成", { deferSettlement: true });
      const taskId = "video_" + Date.now().toString(36) + "_" + crypto.randomBytes(5).toString("hex");
      upsertVideoTask({
        taskId, upstreamTaskId, userId: req.user.id, modelId, status: "processing", totalCost: billing.totalCost,
        providerModelId: selected.modelId || modelId,
        providerId: selected.providerId || `model:${selected.modelId || modelId}`,
        taskSource: "user",
        requestSnapshot: selectedRequestSummary,
        executionSnapshot: {
          name: selectedModel.name || selected.model || selected.modelId,
          role: selectedModel.role,
          protocol: selectedModel.protocol || selectedModel.api?.protocol || selected.protocol || "",
          videoMode: selectedModel.videoMode || selectedModel.api?.videoMode || "",
          videoCapabilities: selectedModel.videoCapabilities || null,
          api: {
            endpoint: selected.endpoint,
            model: selected.model,
            authMode: selected.authMode,
            timeoutSeconds: selected.timeoutSeconds || 0,
            pollIntervalMs: selected.pollIntervalMs || 0,
          },
        },
        quota: billing.quota, billingReservationId: billing.billingReservationId || "", refunded: false, createdAt: new Date().toISOString(),
      });
      res.json({ ok: true, taskId, status: "processing", remaining: billing.remaining, totalCost: billing.totalCost });
    } catch (error) {
      releaseVideoQuota({ userId: req.user.id, quota: req._channelFreeQuota });
      releaseMediaBillingReservation({ userId: req.user.id, reservationId: req._billingReservation?.id, reason: "video-submit-failed" });
      res.status(502).json({ error: error?.message || "视频生成提交失败" });
    }
  });
});

app.get("/api/generate/video/:taskId", keyAuth, async (req, res) => {
  const tasks = readVideoTasks();
  const task = tasks.find((item) => item.taskId === req.params.taskId);
  if (!task || task.userId !== req.user.id) return res.status(404).json({ error: "视频任务不存在" });
  const durableAssetId = String(task.item?.assetId || extractCanvasImageId(task.item?.url) || "");
  const hasDurableResult = Boolean(durableAssetId);
  const repairingFinishedResult = task.status === "finished" && task.item && !hasDurableResult;
  if (task.status === "finished" && task.item && hasDurableResult) {
    const liveItem = liveVideoOutput(task.item);
    return res.json(liveItem
      ? { ok: true, status: "finished", item: liveItem }
      : { ok: true, status: "finished", item: null, deleted: true });
  }
  if (["failed", "cancelled"].includes(task.status)) {
    return res.json({
      ok: false,
      status: task.status,
      error: task.status === "cancelled"
        ? "视频任务已取消"
        : localizedVideoGenerationError(task.error, { refunded: !!task.refunded }),
      refunded: !!task.refunded,
    });
  }
  try {
    const configured = modelRoutingService.healthModelStore(modelStore)[task.providerModelId || task.modelId];
    const model = task.executionSnapshot ? {
      ...(configured || {}),
      ...task.executionSnapshot,
      api: { ...(configured?.api || {}), ...(task.executionSnapshot.api || {}), apiKey: configured?.api?.apiKey || configured?.apiKey || "" },
    } : configured;
    if (!model || !resolveVideoProtocol(model)) throw new Error("视频模型配置已失效")
    const statusRequest = buildVideoGenerationStatusRequest(task.providerModelId || task.modelId, model, task.upstreamTaskId);
    const payload = await requestJson(fetch, statusRequest, 120000);
    const state = parseVideoGenerationStatus(model, payload);
    if (state.status === "failed") {
      task.status = "failed";
      task.error = state.error;
      refundVideoTask(task);
      upsertVideoTask(task);
      return res.json({ ok: false, status: "failed", error: localizedVideoGenerationError(task.error, { refunded: true }), refunded: true });
    }
    if (state.status !== "finished") {
      task.status = "processing";
      task.progress = state.progress;
      upsertVideoTask(task);
      return res.json({ ok: true, status: "processing", progress: state.progress });
    }
    const stored = await persistResultImagesForUser(
      task.userId,
      state.urls.map((url) => ({ url, kind: "video", mime: "video/mp4" })),
      {
        requireStored: true,
        remoteRequestForUrl: (url) => buildVideoGenerationResultRequest(
          task.providerModelId || task.modelId,
          model,
          task.upstreamTaskId,
          url,
        ),
      },
    );
    const item = stored[0] || { url: state.urls[0], kind: "video", mime: "video/mp4" };
    if (!item?.id) throw new Error("视频结果未能写入站内存储，系统将继续重试");
    const billing = !repairingFinishedResult && task.billingReservationId
      ? commitMediaBillingReservation({
          userId: task.userId,
          reservationId: task.billingReservationId,
          modelId: task.modelId,
          reason: "AI 视频生成",
          taskId: task.taskId,
        })
      : null;
    task.totalCost = billing?.totalCost ?? task.totalCost;
    task.status = "finished";
    task.item = { ...item, kind: "video", mime: item.mime || "video/mp4", name: item.name || "generated-video.mp4" };
    upsertVideoTask(task);
    return res.json({ ok: true, status: "finished", item: task.item });
  } catch (error) {
    logApiCall("[VIDEO/STATUS/RETRY]", { taskId: task.taskId, error: sanitizeRouteAttemptError(error?.message || "", 360) });
    return res.json({
      ok: true,
      status: "processing",
      progress: Math.max(0, Number(task.progress) || 0),
      transient: true,
      message: "供应商状态查询暂时中断，系统将继续查询。",
    });
  }
});

app.delete("/api/generate/video/:taskId", keyAuth, async (req, res) => {
  const tasks = readVideoTasks();
  const task = tasks.find((item) => item.taskId === req.params.taskId);
  if (!task || task.userId !== req.user.id) return res.status(404).json({ error: "视频任务不存在" });
  if (task.status === "finished") return res.status(409).json({ error: "已完成的视频任务不能取消" });
  if (["failed", "cancelled"].includes(task.status)) {
    return res.json({ ok: true, status: task.status, refunded: !!task.refunded });
  }
  try {
    const configured = modelRoutingService.healthModelStore(modelStore)[task.providerModelId || task.modelId];
    const model = task.executionSnapshot ? {
      ...(configured || {}),
      ...task.executionSnapshot,
      api: { ...(configured?.api || {}), ...(task.executionSnapshot.api || {}), apiKey: configured?.api?.apiKey || configured?.apiKey || "" },
    } : configured;
    if (!model || !resolveVideoProtocol(model)) throw new Error("视频模型配置已失效");
    const cancelRequest = buildVideoGenerationCancelRequest(task.providerModelId || task.modelId, model, task.upstreamTaskId);
    const payload = await requestJson(fetch, cancelRequest, 120000);
    parseVideoGenerationCancel(model, payload);
    task.status = "cancelled";
    task.error = "视频任务已取消";
    refundVideoTask(task, "AI 视频任务取消退款");
    upsertVideoTask(task);
    return res.json({ ok: true, status: "cancelled", refunded: true });
  } catch (error) {
    return res.status(502).json({ error: error?.message || "取消视频任务失败" });
  }
});

app.use('/api/generate', (req, res, next) => {
  if (req.body && req.body.count && !req.body.n) req.body.n = req.body.count;
  const modelId = req.body?.modelId || (req.path.includes("Lang-v2") ? req.body?.modelId : "");
  if (modelId) applyGenerationParamAdapter(req, modelId);
  next();
});

app.post("/api/generate/image2", keyAuth, maintenanceGuard("generate"), async (req, res) => {
  const generationSkills = prepareGenerationSkillContext(req);
  const mId = req.body.modelId || resolveRecommendedModelId({ userRecord: req.user || { roles: [] }, role: "generate", fallbackRole: "generate" });
  if (!mId) return res.status(503).json({ error: "暂无可用生成模型", code: "NO_RECOMMENDED_MODEL" });
  const finalMid = resolveRoutedBillingModelId(mId, modelStore);
  applyModelInputConstraints(req, finalMid);
  if (!enforceModelResolutionSupport(req, res, finalMid)) return;
  if (!enforceModelQualitySupport(req, res, finalMid)) return;
  const preflightAudit = prepareGenerationSubmission(req, {
    modelId: finalMid,
    prompt: req.body?.prompt,
    referenceCount: generationRequestReferenceCount(req.body),
  });
  if (!isSubmitAuditDecision(preflightAudit.decision)) {
    return res.status(422).json({
      error: preflightAudit.userMessage || "图片审查未通过，请调整后重试。",
      code: preflightAudit.code || "IMAGE_AUDIT_BLOCKED",
      audit: { decision: preflightAudit.decision, mode: preflightAudit.mode, matchedRuleRefs: preflightAudit.matchedRuleRefs },
    });
  }
  const taskId = req.body._taskId || 'gen_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  const imageJobState = ensureJob({
    userId: req.user.id,
    workflowId: "image_generate",
    modelId: finalMid,
    idempotencyKey: req.body.idempotencyKey || req.body._taskId || taskId,
    inputsHash: hashObject({ modelId: finalMid, body: req.body }),
    status: "validating",
     requestSnapshot: { modelId: finalMid, requestedModelId: String(req.body.modelId || finalMid), count: req.body.n || req.body.count || 1, resolution: req.body.resolution || "", quality: isGptImage2Model(finalMid, modelStore[finalMid] || {}) ? normalizeImageQualityForModel(req.body.quality, modelStore[finalMid] || {}) : "", ratio: req.body.ratio || "", operation: generationRequestReferenceCount(req.body) > 0 ? "image-to-image" : "text-to-image", referenceCount: generationRequestReferenceCount(req.body), ...generationRouteSnapshot(finalMid), resolutionAdjusted: req._resolutionAdjusted || null, appliedSkills: generationSkills.names, ...generationAuditSnapshot(preflightAudit) },
  });
  if (imageJobState.reused) {
    return res.status(imageJobState.job.status === "completed" ? 200 : 202).json({ reused: true, taskId: imageJobState.job.resultTaskId || taskId, job: publicJob(imageJobState.job) });
  }
  const imageJob = imageJobState.job;
  req._quotaIdempotencyKey = imageJob.idempotencyKey;
  const lifecycle = generationLifecycle(imageJob, finalMid, req);
  req._onPrecheckFailed = (error) => updateJob(imageJob.jobId, { status: "failed", error });
  console.log('[ASYNC/TASK]', JSON.stringify({ taskId, modelId: mId, hasBody: !!req.body }));
  creditPreCheck(finalMid)(req, res, async () => {
    // 写入 pending 标记缓存，防早期退出时无缓存
    if (taskId) {
      const dir = join(DATA_DIR, "gen-cache");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(join(dir, taskId.replace(/[^a-zA-Z0-9_-]/g, '') + ".json"),
        JSON.stringify({ id: taskId, status: "pending" }));
    }
    // 立即返回，不等待生成
    updateJob(imageJob.jobId, {
      status: "running",
      resultTaskId: taskId,
      billingReservationId: req._billingReservation?.id || "",
      quotaReservation: req._channelFreeQuota || null,
    });
    res.json({ taskId, jobId: imageJob.jobId, status: "pending" });
    // Proxy 拦截 generateImage 内部的 res.json()，全部写入缓存
    const cacheRes = new Proxy(res, {
      get(t, p) {
        if (p === 'json') return (d) => {
          if (taskId && d) {
            const st = d.error ? 'failed' : 'done';
            try {
              const dir = join(DATA_DIR, "gen-cache");
              const f = join(dir, taskId.replace(/[^a-zA-Z0-9_-]/g, '') + ".json");
              const technicalError = d.error ? sanitizeRouteAttemptError(d.error, 360) : "";
              fs.writeFileSync(f, JSON.stringify({
                id: taskId,
                status: st,
                ...d,
                ...(d.error ? { error: localizedGenerationError(d.error, d.code), technicalError } : {}),
              }));
            } catch {}
          }
        };
        if (p === 'status') return () => cacheRes;
        if (p === 'headersSent') return true;
        return typeof t[p] === 'function' ? t[p].bind(t) : t[p];
      }
    });
    setTimeout(async () => {
      try {
        await generateImage({logApiCall,logPrompt,env,KEYS_FILE,keyStore,saveJSON,enqueueAppend,buildRow,updateCell,resolveApiConfig,recordTransaction,adminUsers,modelStore}, finalMid, req, cacheRes, {
          getFeishuModelName: () => finalMid,
          buildSubmission: (input) => prepareGenerationSubmission(req, input),
          onAudit: (audit) => recordGenerationAudit(imageJob, audit),
          ...lifecycle,
        });
      } catch (e) {
        lifecycle.onFailed({ modelId: finalMid, error: e.message, refunded: false });
        logApiCall("[ASYNC/ERR]", { taskId, error: e.message });
        if (taskId) try {
          writeGenerationCache(taskId, {
            status: "failed",
            error: localizedGenerationError(e.message),
            code: e.code || "UPSTREAM_FAILED",
            technicalError: sanitizeRouteAttemptError(e.message, 360),
            jobId: imageJob.jobId,
          });
        } catch {}
      }
    }, 0);
  });
});

app.post("/api/generate/Lang-v2", keyAuth, maintenanceGuard("generate"), async (req, res) => {
  const generationSkills = prepareGenerationSkillContext(req);
  const _trace = startTrace(req.body._taskId, req);
  req._trace = _trace;
  addStage(_trace, "Lang-v2 接收", 0, "ok");
  const referenceMode = req.body.referenceMode;
  const templateModelId = req.body.modelId || resolveRecommendedModelId({ userRecord: req.user || { roles: [] }, role: "generate", fallbackRole: "generate" });
  if (!templateModelId) {
    finishTrace(_trace, "error");
    return res.status(503).json({ error: "暂无可用生成模型", code: "NO_RECOMMENDED_MODEL" });
  }
  applyModelInputConstraints(req, templateModelId);
  if (!enforceModelResolutionSupport(req, res, templateModelId)) {
    finishTrace(_trace, "error");
    return;
  }
  if (!enforceModelQualitySupport(req, res, templateModelId)) {
    finishTrace(_trace, "error");
    return;
  }
  // 模型配置通过独立字段传入，不污染 req.body
  const targetModel = modelStore[templateModelId];
  const modelApi = targetModel?.api || {};

  // Script branch: run script if exists (向后兼容)
  const batchN = parseInt((req.body && (req.body.n ?? req.body.count)) || 1);
  if (!enforceModelAccess(req, res, templateModelId, { count: batchN })) {
    finishTrace(_trace, "error");
    return;
  }
  const preflightAudit = prepareGenerationSubmission(req, {
    modelId: templateModelId,
    prompt: req.body?.prompt,
    referenceCount: generationRequestReferenceCount(req.body),
  });
  if (!isSubmitAuditDecision(preflightAudit.decision)) {
    finishTrace(_trace, "error");
    return res.status(422).json({
      error: preflightAudit.userMessage || "图片审查未通过，请调整后重试。",
      code: preflightAudit.code || "IMAGE_AUDIT_BLOCKED",
      audit: { decision: preflightAudit.decision, mode: preflightAudit.mode, matchedRuleRefs: preflightAudit.matchedRuleRefs },
    });
  }
  const langJobState = ensureJob({
    userId: req.user.id,
    workflowId: "image_generate",
    modelId: templateModelId,
    idempotencyKey: req.body.idempotencyKey || req.body._taskId || "",
    inputsHash: hashObject({ modelId: templateModelId, body: req.body }),
    status: "validating",
      requestSnapshot: { modelId: templateModelId, requestedModelId: String(req.body.modelId || templateModelId), count: batchN, resolution: req.body.resolution || "", quality: isGptImage2Model(templateModelId, modelStore[templateModelId] || {}) ? normalizeImageQualityForModel(req.body.quality, modelStore[templateModelId] || {}) : "", ratio: req.body.ratio || "", operation: generationRequestReferenceCount(req.body) > 0 ? "image-to-image" : "text-to-image", referenceCount: generationRequestReferenceCount(req.body), ...generationRouteSnapshot(templateModelId), resolutionAdjusted: req._resolutionAdjusted || null, referenceMode: !!referenceMode, appliedSkills: generationSkills.names, ...generationAuditSnapshot(preflightAudit) },
  });
  if (langJobState.reused) {
    finishTrace(_trace, "ok");
    return res.status(langJobState.job.status === "completed" ? 200 : 202).json({ reused: true, job: publicJob(langJobState.job) });
  }
  const langJob = langJobState.job;
  req._quotaIdempotencyKey = langJob.idempotencyKey;
  const langLifecycle = generationLifecycle(langJob, templateModelId, req);
  updateJob(langJob.jobId, {
    status: "running",
    resultTaskId: req.body._taskId || req.body.idempotencyKey || langJob.resultTaskId || "",
    billingReservationId: req._billingReservation?.id || "",
    quotaReservation: req._channelFreeQuota || null,
  });
  req._onPrecheckFailed = (error) => updateJob(langJob.jobId, { status: "failed", error });
  if (batchN <= 1 && hasScript(templateModelId)) {
    try {
    const audit = prepareGenerationSubmission(req, {
      modelId: templateModelId,
      prompt: req.body.prompt,
      referenceCount: generationRequestReferenceCount(req.body),
    });
    recordGenerationAudit(langJob, audit);
    if (!isSubmitAuditDecision(audit.decision)) {
      const error = audit.userMessage || "图片审查未通过，请调整后重试。";
      updateJob(langJob.jobId, { status: "failed", error: { code: audit.code || "IMAGE_AUDIT_BLOCKED", message: error } });
      finishTrace(_trace, "error");
      return res.status(422).json({ error, code: audit.code || "IMAGE_AUDIT_BLOCKED", jobId: langJob.jobId });
    }
    const scriptInput = { ...req.body, prompt: formatImageGenerationSubmission(audit.submission), _apiKey: modelApi.apiKey || "", _endpoint: modelApi.endpoint || "", _model: modelApi.model || templateModelId };
      const result = await runScript(templateModelId, scriptInput);
      let data = [];
      if (typeof result === 'string') data = result.trim() ? [{ url: result.trim() }] : [];
      else if (result?.images) data = result.images;
      else if (result?.data) data = result.data;
      else if (result?.url) data = [{ url: result.url }];
      if (data.length > 0) {
        let outData = data;
        try {
          if (req.user?.id) outData = await persistResultImagesForUser(req.user.id, data);
        } catch (storeErr) {
          console.warn("[CANVAS/STORE/SCRIPT/ERR]", storeErr?.message || storeErr);
          outData = data;
        }
        updateJob(langJob.jobId, { status: "completed", outputs: outData, completedAt: new Date().toISOString() });
        finishTrace(_trace, "ok");
        return res.json({ ok: true, data: outData, jobId: langJob.jobId });
      }
    } catch (e) {
      logApiCall("[SCRIPT/ERR]", { templateModelId, error: e.message });
      updateJob(langJob.jobId, { status: "failed", error: { code: "SCRIPT_FAILED", message: e.message } });
      finishTrace(_trace, "error");
      return res.status(500).json({ error: "Script execution failed", jobId: langJob.jobId });
    }
  }
  // 如果指定的模型不存在或未激活，直接返回错误
  if (!targetModel || !targetModel.active) {
    finishTrace(_trace, "error");
    return res.status(400).json({ error: "模型不可用或不存在: " + templateModelId });
  }
  creditPreCheck(templateModelId)(req, res, async () => {
    try {
    updateJob(langJob.jobId, { status: "running" });
    addStage(_trace, "creditPreCheck", 3, "ok");
    // 拦截 res.json 以记录完成时间
    const _origJson = res.json.bind(res);
    res.json = function(body) {
      const status = res.statusCode >= 400 ? "error" : "ok";
      finishTrace(_trace, status);
      return _origJson(body);
    };
    await generateImage({
      logApiCall, logPrompt, env, KEYS_FILE, keyStore, saveJSON,
      enqueueAppend, buildRow, updateCell, resolveApiConfig, recordTransaction, adminUsers,
      modelStore
    }, templateModelId, req, res, {
      getFeishuModelName: () => templateModelId,
      buildSubmission: (input) => prepareGenerationSubmission(req, input),
      onAudit: (audit) => recordGenerationAudit(langJob, audit),
      ...langLifecycle
    });
    } catch (e) {
      langLifecycle.onFailed({ modelId: templateModelId, error: e.message, refunded: false });
      console.error("[LANG-V2/ERR]", e);
      finishTrace(_trace, "error");
      if (!res.headersSent) res.status(500).json({ error: e.message, jobId: langJob.jobId });
    }
  });
});

// 查询已缓存的结果（先存后返，防止掉结果）
// 鉴权与归属：必须登录，且任务（job 或缓存中的 userId）必须属于当前用户，防止枚举他人结果。
function generationRunningPhase(job) {
  const status = String(job?.status || "");
  if (status === "recovering") return "恢复中";
  if (status === "model_call") return "生成中";
  if (status === "validating") return "校验中";
  if (status === "paused") return "已暂停";
  if (["queued", "running"].includes(status)) return "排队中";
  return "生成中";
}
app.get("/api/generate/result/:taskId", (req, res) => {
  const { taskId } = req.params;
  if (!taskId || !/^[a-zA-Z0-9_-]+$/.test(taskId)) return res.status(400).json({ error: "Invalid taskId" });
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return res.status(401).json({ error: "缺少登录凭证，请先登录" });
  let userId = "";
  try {
    const payload = verifyAccessToken(authHeader.slice(7));
    userId = String(payload?.sub || "");
  } catch {
    return res.status(401).json({ error: "无效的登录凭证" });
  }
  if (!userId) return res.status(401).json({ error: "请先登录" });
  const job = readJobs().find(item => item && (item.resultTaskId === taskId || item.idempotencyKey === taskId));
  if (job && String(job.userId || "") !== String(userId)) {
    return res.status(403).json({ error: "无权查看该任务" });
  }
  const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
  const paths = [
    join(DATA_DIR, "gen-cache", taskId + ".json"),
    join(PROJECT_ROOT, "data", "gen-cache", taskId + ".json"),
  ];
  for (const cacheFile of paths) {
    if (fs.existsSync(cacheFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (data.userId != null && String(data.userId || "") !== String(userId)) {
          return res.status(403).json({ error: "无权查看该任务" });
        }
        if (data.status === 'pending' || data.status === 'queued' || data.status === 'running') {
          if (job && String(job.status || '').startsWith('failed')) {
            return res.json({
              status: 'failed',
              error: localizedGenerationError(job.error?.message, job.error?.code),
              code: job.error?.code || 'GENERATION_FAILED',
              jobId: job.jobId,
            });
          }
          // 运行阶段用真实状态表达，不再一律 404；百分比仅在供应商提供时透传。
          return res.json({
            status: 'running',
            phase: generationRunningPhase(job),
            taskId,
            jobId: job?.jobId || "",
            modelId: job?.modelId || data.model || "",
            count: Math.max(1, Number(job?.requestSnapshot?.count || data.count || 1)),
            progress: job?.providerStatus && /percent/i.test(String(job.providerStatus)) ? job.providerStatus : undefined,
          });
        }
        if (data.status === 'failed') return res.json({ status: 'failed', error: data.error || '生成失败' });
        return res.json({ data: (data.images || []).map(url => ({ url })), cached: true, ...data });
      } catch (e) {
        return res.status(500).json({ error: e.message });
      }
    }
  }
  // Synchronous local edits persist their outputs on the job rather than in gen-cache.
  if (job?.workflowId === "ai_edit") {
    if (job.status === "completed") {
      const data = (Array.isArray(job.outputs) ? job.outputs : [])
        .filter(item => item?.type === "image" && typeof item.url === "string" && item.url.trim())
        .map(item => ({ url: item.url }));
      if (data.length) return res.json({ status: "completed", data, taskId, jobId: job.jobId, modelId: job.modelId });
      return res.json({ status: "failed", error: "编辑结果缺失，请联系管理员", jobId: job.jobId });
    }
    if (String(job.status || "").startsWith("failed")) {
      return res.json({ status: "failed", error: localizedGenerationError(job.error?.message, job.error?.code), jobId: job.jobId });
    }
    return res.json({ status: "running", phase: generationRunningPhase(job), taskId, jobId: job.jobId, modelId: job.modelId });
  }
  res.status(404).json({ error: "任务不存在或尚未完成" });
});

// 获取可用模型列表（供前端动态加载）
app.get("/api/models/available", (req, res) => {
  // 解析用户 tier（可选，未登录则按 free）
  let userTier = "free";
  let userRecord = { roles: [] };
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    try {
      const payload = verifyAccessToken(authHeader.slice(7));
      userRecord = adminUsers.findById(payload.sub) || { roles: payload.roles || [] };
      userTier = resolveMembershipTier(userRecord);
    } catch { /* 解析失败按 free */ }
  }
  const list = sortedModelEntries(modelStore)
    .filter(([id, m]) => isPublicModelRoute(id, m) && m.active && (m.role === "generate" || m.role === "text" || m.role === "ai-edit"))
    .map(([id, m]) => {
      const access = getModelAccess(userRecord, id);
      const billingModelId = resolveRoutedBillingModelId(id, modelStore);
      const billingModel = modelStore[billingModelId] || m;
      return ({
      id,
      label: publicModelLabel(id, m),
      shortLabel: modelShortLabel(id, m),
      type: m.type,
      role: m.role,
      ...(billingModel.resourcePricing ? { resourcePricing: billingModel.resourcePricing } : {}),
      supportedResolutions: supportedImageResolutions(m),
      defaultResolution: normalizeImageResolutionOption(m.defaultResolution) || supportedImageResolutions(m)[0],
      ...(billingModel.parameterCapabilities ? { parameterCapabilities: billingModel.parameterCapabilities } : {}),
       ...(modelSupportsQuality(billingModel) ? {
        supportedQualities: modelQualityCapabilities(billingModel),
        defaultQuality: normalizeImageQualityForModel(
          billingModel.defaultQuality,
          billingModel,
        ),
      } : {}),
      template: m.template || null,
      minTier: "free",
      requiredFeature: "",
      available: access.allowed,
      unavailableReason: access.allowed ? "" : access.reason,
    });
    });
  res.json({ models: list });
});

app.get("/api/models/recommend", (req, res) => {
  let userTier = "free";
  let userRecord = { roles: [] };
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    try {
      const payload = verifyAccessToken(authHeader.slice(7));
      userRecord = adminUsers.findById(payload.sub) || { roles: payload.roles || [] };
      userTier = resolveMembershipTier(userRecord);
    } catch {}
  }
  const role = String(req.query.role || "generate").trim() || "generate";
  const resolution = String(req.query.resolution || req.query.size || "").trim();
  const candidates = buildModelRecommendationList({ userRecord, role, resolution });
  const recommended = candidates[0] || null;
  res.json({
    ok: true,
    role,
    tier: userTier,
    resolution,
    recommendedModelId: recommended?.id || "",
    recommended,
    candidates: candidates.slice(0, 12),
    checkedAt: Date.now(),
  });
});

// ������ Task Results ������
const TASK_RESULTS_FILE = join(DATA_DIR, "task-results.json");
const DELETED_IDS_FILE = join(DATA_DIR, "deleted-task-ids.json");
function loadTaskResults() { return loadJSON(TASK_RESULTS_FILE, {}); }
function saveTaskResults(data) { saveJSON(TASK_RESULTS_FILE, data); }
function loadDeletedTaskIds() { return loadJSON(DELETED_IDS_FILE, []); }
function markTaskDeleted(taskId) {
  let ids = loadDeletedTaskIds();
  if (!ids.includes(taskId)) { ids.push(taskId); if (ids.length > 1000) ids = ids.slice(-1000); saveJSON(DELETED_IDS_FILE, ids); }
}
app.post("/api/task-results", requireAuth, (req, res) => {
  try {
    const { taskId, result } = req.body;
    if (!taskId) return res.status(400).json({ error: "Missing taskId" });
    const data = loadTaskResults();
    data[taskId] = { ...result, userId: req.user.id, updatedAt: new Date().toISOString() };
    saveTaskResults(data);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/task-results", requireAuth, requireRole("admin"), (req, res) => {
  const data = loadTaskResults();
  for (const tid of loadDeletedTaskIds()) { delete data[tid]; }
  res.json({ ok: true, results: data });
});
app.get("/api/task-results/:taskId", requireAuth, (req, res) => {
  const result = loadTaskResults()[req.params.taskId];
  if (!result) return res.status(404).json({ error: "Not found or expired" });
  if (!isAdminUser(req) && result.userId !== req.user.id) return res.status(403).json({ error: "Forbidden" });
  res.json({ ok: true, result });
});
app.delete("/api/task-results/:taskId", requireAuth, (req, res) => {
  try {
    const result = loadTaskResults()[req.params.taskId];
    if (!result) return res.status(404).json({ error: "Not found or expired" });
    if (!isAdminUser(req) && result.userId !== req.user.id) return res.status(403).json({ error: "Forbidden" });
    markTaskDeleted(req.params.taskId);
    const data = loadTaskResults(); delete data[req.params.taskId]; saveTaskResults(data);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ������ Server Restart ������
// ─── Admin Stats API ───
app.get("/api/user/overview", requireAuth, (req, res) => {
  try {
    const userRecord = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
    if (!userRecord) return res.status(404).json({ error: "用户不存在" });
    const membership = effectiveMembership(userRecord, getMembershipBenefits());
    const billing = getUserBillingOverview(DATA_DIR, userRecord, adminUsers);
    const tasks = readJobs()
      .filter(job => String(job.userId) === String(req.user.id))
      .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime());
    const recentTasks = tasks.slice(0, 20).map(job => ({
      id: job.resultTaskId || job.jobId,
      prompt: String(job.requestSnapshot?.prompt || "").slice(0, 160),
      type: job.workflowId || "image_generate",
      resolution: job.requestSnapshot?.resolution || "",
      status: job.status,
      at: job.updatedAt || job.createdAt,
    }));
    const redemptionRecords = listRedeemRecords(DATA_DIR)
      .filter(record => String(record.userId) === String(req.user.id))
      .slice(0, 20)
      .map(record => ({ id: record.id, source: "redeem", codePreview: record.codePreview, grant: record.grant, status: "completed", createdAt: record.createdAt }));
    const paymentOrders = listUserPaymentOrders(DATA_DIR, req.user.id, 20)
      .map(order => ({ ...order, source: "payment" }));
    res.json({
      ok: true,
      membership: {
        tier: membership.tier,
        label: membership.label,
        planId: membership.planId,
        status: membership.status,
        expiresAt: membership.expiresAt,
        maxConcurrentJobs: membership.maxConcurrentJobs,
      },
      ledgers: billing,
      checkin: {
        checkedIn: userRecord.lastCheckin === todayKey(),
        streak: Number(userRecord.checkinStreak || 0),
        lastCheckin: userRecord.lastCheckin || null,
        config: getCheckinConfig(userRecord),
      },
      invite: {
        inviteCode: userRecord.inviteCode || "",
        inviteCount: Number(userRecord.inviteCount || 0),
        inviteRewards: Number(userRecord.inviteRewards || 0),
        invitedBy: userRecord.invitedBy || "",
      },
      orders: [...paymentOrders, ...redemptionRecords]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 20),
      tasks: {
        today: tasks.filter(job => job.createdAt && todayKey(new Date(job.createdAt)) === todayKey()).length,
        pending: tasks.filter(job => ["queued", "validating", "running", "model_call"].includes(job.status)).length,
        total: tasks.length,
        recent: recentTasks,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error?.message || "用户权益加载失败" });
  }
});

function paymentSkuType(order) {
  if (order.skuId === "member_trial") return "trial_pass";
  if (order.skuType === "points") return "points_pack";
  if (order.skuType === "times") return "times_card";
  return "membership";
}

async function completePaymentSideEffects(orderId) {
  const order = findPaymentOrder(DATA_DIR, orderId);
  if (!order || order.status !== "paid") return;
  const grant = order.grant || {};
  const amount = Number(grant.permanentCredits || 0) + Number(grant.monthlyCredits || 0) + Number(grant.promoCredits || 0);
  const marker = recordCreditLedgerOnce({
    userId: order.userId,
    jobId: order.id,
    chargeType: "subscription_payment",
    type: amount > 0 ? "credit" : "purchase",
    amount,
    reason: `订阅中心购买：${order.productName}`,
    idempotencyKey: order.id,
    meta: { skuId: order.skuId, skuType: order.skuType, paidFen: order.schedPriceFen, grant },
  });
  if (marker.reused) return;
  const user = adminUsers.findById(order.userId, { decryptFields: ["email"] });
  if (user) {
    if (Number(grant.permanentCredits || 0) > 0) {
      recordTransaction(order.userId, Number(grant.permanentCredits), "subscription_purchase", order.productName, { orderId: order.id, skuId: order.skuId });
    }
    if (Number(grant.permanentCredits || 0) > 0) {
    }
  }
  try {
    ingestAffiliateCommerceEvent(DATA_DIR, {
      eventId: `payment:${order.id}`,
      buyerId: order.userId,
      source: "subscription_payment",
      skuCode: order.skuId,
      skuType: paymentSkuType(order),
      paidFen: order.schedPriceFen,
      commissionable: true,
    }, adminUsers);
  } catch (error) {
    logApiCall("[PAYMENT/AFFILIATE/ERR]", { orderId: order.id, error: error.message });
  }
}

function paymentErrorResponse(res, error) {
  return res.status(Number(error?.status || 500)).json({
    error: error?.message || "支付服务异常",
    code: error?.code || "PAYMENT_ERROR",
  });
}

app.get("/api/subscription/catalog", requireAuth, (req, res) => {
  const user = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
  if (!user) return res.status(404).json({ error: "用户不存在" });
  const image2Pricing = getModelCostBreakdown("image2", resolveMembershipTier(user), "1K", "low");
  res.json({
    ok: true,
    products: getSubscriptionCatalog(DATA_DIR, user),
    pricing: { image2_1k_credits: image2Pricing?.total ?? null },
  });
});

app.get("/api/admin/subscription-products", requireAuth, requireRole("admin"), (req, res) => {
  const revealFinancials = String(req.query?.revealFinancials || "") === "1";
  res.json({ ok: true, products: getAdminSubscriptionProducts(DATA_DIR, { revealFinancials }) });
});

app.put("/api/admin/subscription-products", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const products = saveSubscriptionProducts(DATA_DIR, req.body?.products, req.user.id);
    logApiCall("[ADMIN/SUBSCRIPTION_PRODUCTS]", { adminId: req.user.id, productCount: products.length });
    res.json({ ok: true, products: getAdminSubscriptionProducts(DATA_DIR, { revealFinancials: req.body?.revealFinancials === true }) });
  } catch (error) {
    res.status(Number(error?.status || 400)).json({ error: error?.message || "套餐配置无效", code: error?.code || "INVALID_SUBSCRIPTION_CATALOG" });
  }
});

app.get("/api/pay/orders", requireAuth, (req, res) => {
  res.json({ ok: true, orders: listUserPaymentOrders(DATA_DIR, req.user.id, req.query.limit) });
});

app.post("/api/pay/orders", requireAuth, paymentOrderLimiter, async (req, res) => {
  try {
    const user = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "用户不存在" });
    let order = await createSubscriptionPaymentOrder({
      dataDir: DATA_DIR,
      user,
      skuId: req.body?.skuId,
      method: req.body?.method,
      idempotencyKey: req.get("Idempotency-Key") || req.body?.idempotencyKey || "",
      payserverBaseUrl: env.PAYSERVER_BASE_URL,
      payserverAppId: env.PAYSERVER_APP_ID,
      requireDynamicQr: env.PAYSERVER_REQUIRE_DYNAMIC_QR,
      publicAppUrl: env.PUBLIC_APP_URL,
    });
    if (order.status === "paid") {
      order = markPaymentOrderPaid(DATA_DIR, order.id, { amount: order.schedPriceFen, payType: order.method }, adminUsers).order;
      await completePaymentSideEffects(order.id);
    }
    logApiCall("[PAYMENT/CREATE]", { orderId: order.id, userId: req.user.id, skuId: order.skuId, method: order.method, amount: order.schedPriceFen });
    res.status(201).json({ ok: true, order });
  } catch (error) {
    paymentErrorResponse(res, error);
  }
});

app.get("/api/pay/orders/:id", requireAuth, async (req, res) => {
  try {
    const before = findPaymentOrder(DATA_DIR, req.params.id);
    const order = await refreshPaymentOrder({
      dataDir: DATA_DIR,
      orderId: req.params.id,
      userId: req.user.id,
      userStore: adminUsers,
      payserverBaseUrl: env.PAYSERVER_BASE_URL,
    });
    if (before?.status !== "paid" && order.status === "paid") await completePaymentSideEffects(order.id);
    res.json({ ok: true, order });
  } catch (error) {
    paymentErrorResponse(res, error);
  }
});

app.post("/api/pay/orders/:id/cancel", requireAuth, async (req, res) => {
  try {
    const order = await cancelPaymentOrder({
      dataDir: DATA_DIR,
      orderId: req.params.id,
      userId: req.user.id,
      payserverBaseUrl: env.PAYSERVER_BASE_URL,
    });
    res.json({ ok: true, order });
  } catch (error) {
    paymentErrorResponse(res, error);
  }
});

app.post("/api/pay/orders/:id/refresh", requireAuth, paymentOrderLimiter, async (req, res) => {
  try {
    const user = adminUsers.findById(req.user.id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "用户不存在" });
    const order = await recreateSubscriptionPaymentOrder({
      dataDir: DATA_DIR,
      orderId: req.params.id,
      user,
      userStore: adminUsers,
      idempotencyKey: req.get("Idempotency-Key") || req.body?.idempotencyKey || "",
      payserverBaseUrl: env.PAYSERVER_BASE_URL,
      payserverAppId: env.PAYSERVER_APP_ID,
      requireDynamicQr: env.PAYSERVER_REQUIRE_DYNAMIC_QR,
      publicAppUrl: env.PUBLIC_APP_URL,
    });
    logApiCall("[PAYMENT/REFRESH]", { orderId: order.id, userId: req.user.id, skuId: order.skuId, method: order.method, amount: order.schedPriceFen });
    res.status(201).json({ ok: true, order });
  } catch (error) {
    paymentErrorResponse(res, error);
  }
});

app.post("/api/pay/webhook", async (req, res) => {
  try {
    const payload = normalizeWebhookPayload(req.body || {});
    const localOrder = getPaymentOrderForWebhook(DATA_DIR, payload);
    if (!localOrder) return res.status(404).json({ error: "支付订单不存在" });
    if (String(payload.number || localOrder.number) !== String(localOrder.number)) {
      return res.status(409).json({ error: "支付订单号不一致" });
    }
    const signature = req.get("X-Signature") || "";
    const timestamp = req.get("X-Timestamp") || "";
    const signed = Boolean(signature && timestamp && env.PAYSERVER_APP_SECRET);
    let order;
    if (signed) {
      const verified = verifyPayserverWebhook({
        rawBody: req.rawBody?.toString("utf8") || "",
        signature,
        timestamp,
        secret: env.PAYSERVER_APP_SECRET,
      });
      if (!verified) return res.status(401).json({ error: "支付回调验签失败" });
      if (String(payload.status || "").toLowerCase() !== "paid") return res.json({ ok: true, ignored: true });
      order = markPaymentOrderPaid(DATA_DIR, localOrder.id, payload, adminUsers).order;
    } else {
      order = await refreshPaymentOrder({
        dataDir: DATA_DIR,
        orderId: localOrder.id,
        userId: localOrder.userId,
        userStore: adminUsers,
        payserverBaseUrl: env.PAYSERVER_BASE_URL,
      });
      if (order.status !== "paid") return res.status(202).json({ ok: true, pending: true });
    }
    await completePaymentSideEffects(order.id);
    logApiCall("[PAYMENT/PAID]", { orderId: order.id, number: order.number, amount: order.schedPriceFen, signed });
    res.json({ ok: true });
  } catch (error) {
    paymentErrorResponse(res, error);
  }
});

app.get("/api/admin/stats", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const fs = await import("fs");
    const path = await import("path");
    const userRecord = adminUsers.findById(req.user.id);
    const credits = userRecord?.credits ?? 0;
    
    // 统计 gen-cache 文件
    const cacheDir = join(DATA_DIR, "gen-cache");
    let todayGen = 0, pending = 0, totalGen = 0;
    const today = new Date().toISOString().slice(0, 10);
    try {
      const files = fs.readdirSync(cacheDir);
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const fp = join(cacheDir, f);
        try {
          const stat = fs.statSync(fp);
          if (stat.size === 0) { fs.unlinkSync(fp); continue; } // 跳过并清理空文件
          const raw = fs.readFileSync(fp, 'utf8');
          if (!raw.trim()) { fs.unlinkSync(fp); continue; }
          const d = JSON.parse(raw);
          if (d.status === 'pending') pending++;
          else if (d.status === 'done') totalGen++;
          if (stat.mtime.toISOString().slice(0, 10) === today) todayGen++;
        } catch { /* 损坏文件跳过，下次会被清理 */ }
      }
    } catch {}
    
    // 最近任务 (包含 gen-cache + segment)
    const recentFiles = [];
    
    // 扫 segment 任务
    const segDir = join(DATA_DIR, "temp-segment");
    const segTasks = {};
    try {
      const segFiles = fs.readdirSync(segDir);
      for (const sf of segFiles) {
        const tid = sf.split('_').slice(0, 3).join('_');
        if (!segTasks[tid]) {
          try {
            const stat = fs.statSync(join(segDir, sf));
            segTasks[tid] = { id: tid, type: 'segment', count: 0, at: stat.mtimeMs };
          } catch {}
        }
        segTasks[tid].count++;
        try {
          const s = fs.statSync(join(segDir, sf));
          if (s.mtimeMs > segTasks[tid].at) segTasks[tid].at = s.mtimeMs;
        } catch {}
      }
    } catch {}
    for (const [tid, t] of Object.entries(segTasks)) {
      recentFiles.push({
        id: tid,
        prompt: '',
        type: '图层分解',
        status: 'done',
        at: new Date(t.at).toLocaleTimeString()
      });
    }
    try {
      const files = fs.readdirSync(cacheDir).filter(f => f.endsWith('.json'));
      files.sort((a, b) => {
        try { return fs.statSync(join(cacheDir, b)).mtimeMs - fs.statSync(join(cacheDir, a)).mtimeMs; }
        catch { return 0; }
      });
      for (const f of files.slice(0, 5)) {
        try {
          const fp = join(cacheDir, f);
          if (fs.statSync(fp).size === 0) continue; // 跳过空文件
          const raw = fs.readFileSync(fp, 'utf8');
          if (!raw.trim()) continue;
          const d = JSON.parse(raw);
          recentFiles.push({ id: d.id || f.replace('.json',''), prompt: d.prompt || '', type: d.type || '', status: d.status || '?', resolution: d.resolution || d.size || '', at: new Date(fs.statSync(fp).mtimeMs).toLocaleTimeString() });
        } catch {}
      }
    } catch {}
    
    res.json({
      credits,
      todayGen,
      pending,
      totalGen,
      recentTasks: recentFiles,
      inviteCode: userRecord?.inviteCode || "",
      inviteCount: userRecord?.inviteCount || 0,
      inviteRewards: userRecord?.inviteRewards || 0,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


app.post("/api/restart", requireAuth, requireRole("admin"), async (req, res) => {
  res.json({ ok: true, message: "Server restarting..." });
  const { spawn } = await import("child_process");
  setTimeout(() => {
    const child = spawn(process.argv[0], process.argv.slice(1), {
      detached: true, stdio: "ignore", cwd: process.cwd()
    });
    child.unref();
    process.exit(0);
  }, 500);
});

// ������ Log Viewer ������
app.get("/api/logs/requests", (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  res.json({ traces: getTraces(limit) });
});
app.get("/api/logs/:type", (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  const logFile = req.params.type === "prompts" ? PROMPT_LOG : API_LOG;
  try {
    if (!fs.existsSync(logFile)) return res.json({ ok: true, lines: [] });
    const content = fs.readFileSync(logFile, "utf8");
    const lines = content.trim().split("\n").filter(Boolean).slice(-limit).reverse();
    res.json({ ok: true, lines, total: content.trim().split("\n").filter(Boolean).length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/logs/clear/:type", (req, res) => {
  const logFile = req.params.type === "prompts" ? PROMPT_LOG : API_LOG;
  try { fs.writeFileSync(logFile, ""); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); }
});


// ������ Custom API per Key ������
const CUSTOM_API_FILE = join(DATA_DIR, "custom-api.json");
function loadCustomApi() { return loadJSON(CUSTOM_API_FILE, {}); }
function saveCustomApi(data) { saveJSON(CUSTOM_API_FILE, data); }

app.get("/api-keys/:keyId/custom-api", requireAuth, (req, res) => {
  const { keyId } = req.params;
  const all = loadCustomApi();
  res.json({ customApi: all[keyId] || {} });
});
app.put("/api-keys/:keyId/custom-api/:modelId", requireAuth, (req, res) => {
  const { keyId, modelId } = req.params;
  const all = loadCustomApi();
  if (!all[keyId]) all[keyId] = {};
  all[keyId][modelId] = req.body;
  saveCustomApi(all);
  res.json({ ok: true });
});
app.delete("/api-keys/:keyId/custom-api/:modelId", requireAuth, (req, res) => {
  const { keyId, modelId } = req.params;
  const all = loadCustomApi();
  if (all[keyId]) { delete all[keyId][modelId]; saveCustomApi(all); }
  res.json({ ok: true });
});
app.post("/api-keys/:keyId/custom-api/test", requireAuth, async (req, res) => {
  const { endpoint, apiKey, model } = req.body;
  if (!endpoint) return res.status(400).json({ error: "Missing endpoint" });
  try {
    const start = Date.now();
    const r = await fetch(endpoint + "/models", { headers: { "Authorization": "Bearer " + (apiKey || "") }, signal: AbortSignal.timeout(10000) });
    const ms = Date.now() - start;
    res.json({ ok: r.ok, status: r.status, ms });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ������ Key Integrity Check ������
app.get("/api/admin/keys/:keyId/integrity", requireAuth, requireRole("admin"), (req, res) => {
  const { keyId } = req.params;
  const entry = keyStore[keyId];
  if (!entry) return res.status(404).json({ error: "Key not found" });
  const valid = verifyKeyIntegrity(entry.key);
  res.json({ ok: true, valid, keyVersion: entry.keyVersion || "legacy" });
});

// ������ Detect Models ������
app.post("/api/admin/detect-models", requireAuth, requireRole("admin"), async (req, res) => {
  const { endpoint, apiKey } = req.body;
  if (!endpoint) return res.status(400).json({ error: "Missing endpoint" });
  try {
    const r = await fetch(endpoint + "/models", { headers: { "Authorization": "Bearer " + (apiKey || "") }, signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    const models = (d.data || []).map(m => ({ id: m.id, owned_by: m.owned_by }));
    res.json({ ok: true, models });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});


// ������ Ping Model (test connectivity) ������
app.get("/api/ping-model/:id", requireAuth, async (req, res) => {
  const modelId = req.params.id;
  const m = modelStore[modelId];
  const apiCfg = resolveApiConfig(null, modelId);
  if (!m || !apiCfg) return res.json({ ok: false, msg: "Model not configured" });
  const start = Date.now();
  try {
    // Try /models first (OpenAI-compatible APIs)
    let r;
    const authHeaders = apiCfg.authMode === "xApiKey"
      ? { "X-API-Key": apiCfg.apiKey || "" }
      : { "Authorization": "Bearer " + (apiCfg.apiKey || "") };
    const baseEndpoint = String(apiCfg.endpoint || "").replace(/\/+$/, "");
    try {
      r = await fetch(baseEndpoint + "/models", {
        headers: authHeaders,
        signal: AbortSignal.timeout(10000)
      });
    } catch(e1) {
      // If /models fails, try the base endpoint
      r = await fetch(baseEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ model: apiCfg.model || m.name, messages: [{ role: "user", content: "hi" }], max_tokens: 1 }),
        signal: AbortSignal.timeout(10000)
      });
    }
    const ms = Date.now() - start;
    // ok if status 200, or 401 (key issue but endpoint reachable), or 4xx (API format mismatch but reachable)
    const reachable = r.status < 500;
    res.json({ ok: reachable, status: r.status, ms, msg: r.status === 401 ? "reachable_bad_key" : (reachable ? "" : "Server error") });
  } catch (e) { res.json({ ok: false, msg: e.message || "Connection failed" }); }
});

// ������ Test Model (generate a test image) ������
app.get("/api/test-model/:id", requireAuth, async (req, res) => {
  const modelId = req.params.id;
  const m = modelStore[modelId];
  const apiCfg = resolveApiConfig(null, modelId);
  if (!m || !apiCfg) return res.json({ ok: false, error: "Model not configured" });
  const start = Date.now();
  try {
    const authHeaders = apiCfg.authMode === "xApiKey"
      ? { "X-API-Key": apiCfg.apiKey || "" }
      : { "Authorization": "Bearer " + (apiCfg.apiKey || "") };
    const generationPath = apiCfg.generationPath || "/images/generations";
    const r = await fetch(String(apiCfg.endpoint || "").replace(/\/+$/, "") + generationPath, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ model: apiCfg.model || m.name, prompt: "A simple red circle on white background", n: 1, size: "256x256", quality: "low", background: "white", output_format: "png" }),
      signal: AbortSignal.timeout(60000)
    });
    const ms = Date.now() - start;
    const d = await r.json();
    const hasImage = d.data && d.data.length > 0 && (d.data[0].url || d.data[0].b64_json);
    if (r.ok && hasImage) {
      res.json({ ok: true, status: r.status, ms, hasImage: true });
    } else {
      res.json({ ok: false, status: r.status, ms, error: d.error?.message || "No image returned" });
    }
  } catch (e) { res.json({ ok: false, error: e.message || "Connection failed" }); }
});

// ������ Health Check ������
app.get("/health", (req, res) => { res.json({ ok: true, status: "运行中", timestamp: new Date().toISOString(), uptime: process.uptime(), encrypted: "AES-256-GCM" }); });

// ������ Per-Model Health Check (三层红绿灯) ������
const healthCache = new Map();
const HEALTH_TTL = 15000;

app.get("/api/health/models", requireAuth, async (req, res) => {
  const now = Date.now();
  const results = {};
  const probes = Object.entries(modelStore)
    .filter(([id, m]) => id[0] !== '_' && (m.api || m.role))
    .map(async ([id, m]) => {
    const cached = healthCache.get(id);
    if (cached && now - cached.ts < HEALTH_TTL) {
      results[id] = cached.result;
      return;
    }
    // Layer 2: 后端/服务 — resolveApiConfig returns valid config
    const apiCfg = resolveApiConfig(null, id);
    // Layer 1: 前端/配置 — model config is valid
    const configOk = !!(apiCfg?.endpoint && m?.active !== false);
    const frontend = { ok: configOk, msg: configOk ? "正常" : (!m?.active ? "已禁用" : "缺少 endpoint") };
    const backend = { ok: !!apiCfg, msg: apiCfg ? "正常" : "API 配置无效" };
    // Layer 3: 供应商 — 模板/模型专用探针（优先），降级到通用 OpenAI 探针链
    let provider = { ok: false, msg: "未检测", ms: 0 };
    if (apiCfg?.endpoint) {
      const key = apiCfg.apiKey || "";
      const start = Date.now();
      const baseUrl = String(apiCfg.endpoint || "").replace(/\/+$/, "");
      // 读取探针配置：模型级覆盖 > 模板默认 > 通用 OpenAI 链路
      const tmpl = BUILTIN_TEMPLATES[m.template];
      const probeCfg = m.healthProbe || tmpl?.healthProbe || null;
      const probeBase = (probeCfg?.baseUrl || tmpl?.baseUrl || baseUrl).replace(/\/+$/, "");
      const probePaths = (probeCfg?.urls && probeCfg.urls.length) ? probeCfg.urls : ["/v1/models", "/models", "/"];
      const okStatuses = probeCfg?.okStatus || [200, 401, 403];
      const probeUrls = probePaths.map(p => probeBase + (p.startsWith('/') ? '' : '/') + p.replace(/^\//, ''));
      const probeHeaders = apiCfg.authMode === "xApiKey" ? { "X-API-Key": key } : { Authorization: "Bearer " + key };
      if (probeCfg?.headers) Object.assign(probeHeaders, probeCfg.headers);
      for (const url of probeUrls) {
        try {
          const r = await fetch(url, {
            headers: probeHeaders,
            signal: AbortSignal.timeout(5000)
          });
          const ms = Date.now() - start;
          if (r.ok) { provider = { ok: true, msg: "API 可达", ms }; break; }
          if (okStatuses.includes(r.status)) { provider = { ok: true, msg: r.status + " 响应", ms }; break; }
          if (r.status === 404) { continue; }  // 此路径不存在，试下一个 URL
          if (r.status < 500) { provider = { ok: true, msg: r.status + " 响应", ms }; break; }
          // 5xx → 继续试下一个 URL
        } catch { /* try next URL */ }
      }
      if (!provider.ok && provider.msg === "未检测") {
        provider = { ok: false, msg: "不可达", ms: Date.now() - start };
      }
    }
    const result = { frontend, backend, provider };
    healthCache.set(id, { result, ts: Date.now() });
    results[id] = result;
  });
  await Promise.allSettled(probes);
  res.json({ ok: true, models: results, checkedAt: Date.now() });
});

// ������ Model Config Validity (for frontend model modal, no provider info) ������
app.get("/api/health/models/minimal", async (req, res) => {
  const result = {};
  for (const [id, m] of Object.entries(modelStore)) {
    if (id[0] === '_' || m?.active === false || m?.visible === false) continue;
    const apiCfg = resolveApiConfig(null, id);
    result[id] = { ok: !!apiCfg };
  }
  res.json({ ok: true, models: result });
});

// ������ Auto-Auth (IP-based) ������
app.get("/api/auto-auth", (req, res) => {
  const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
  const entry = Object.entries(keyStore).find(([, k]) => k.boundIp === clientIp);
  if (entry) {
    const [keyId, keyData] = entry;
    const remaining = keyData.credits - keyData.totalUsed;
    return res.json({ ok: true, key: keyData.key, remaining, name: keyData.name, keyId });
  }
  res.json({ ok: false });
});

// ������ Bind IP to Key ������
app.post("/api/bind-ip", (req, res) => {
  const { key } = req.body;
  if (!key) return res.status(400).json({ error: "Missing key" });
  const entry = Object.entries(keyStore).find(([, k]) => k.key === key);
  if (!entry) return res.status(401).json({ error: "Invalid key" });
  const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "";
  entry[1].boundIp = clientIp;
  saveJSON(KEYS_FILE, keyStore);
  const remaining = entry[1].credits - entry[1].totalUsed;
  res.json({ ok: true, remaining, name: entry[1].name, keyId: entry[0] });
});



// ������ 请求链路追踪 ������
app.get("/api/logs/requests", keyAuth, (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  res.json({ traces: getTraces(limit) });
});

// ������ Admin: SMTP Status & Test ������
app.get("/api/admin/smtp-status", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ host: env.SMTP_HOST || "", port: env.SMTP_PORT || "587" });
});

app.post("/api/admin/smtp-test", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { host, port, user, pass, from } = req.body;
    const testHost = host || env.SMTP_HOST;
    const testPort = port || env.SMTP_PORT;

    if (!testHost || testHost === "smtp.example.com" || testHost.includes("example.com")) {
      return res.status(400).json({ error: "������ SMTP ��������д��ʵ�ķ�������ַ" });
    }

    const nodemailer = await import("nodemailer");
    const isSecure = String(testPort) === "465";
    const transporter = nodemailer.createTransport({
      host: testHost,
      port: parseInt(testPort, 10),
      secure: isSecure,
      requireTLS: !isSecure,
      tls: {
        rejectUnauthorized: env.NODE_ENV === "production",
        minVersion: "TLSv1.2",
      },
      auth: (user && pass) ? { user, pass } : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    await transporter.verify();
    transporter.close();
    res.json({ ok: true, message: "SMTP \u8FDE\u63A5\u6210\u529F" });
  } catch (err) {
    const msg = err.message || "";
    if (msg.includes("ENOTFOUND") || msg.includes("ECONNREFUSED")) {
      res.status(500).json({ error: "\u65E0\u6CD5\u8FDE\u63A5\u5230 SMTP \u670D\u52A1\u5668\uFF0C\u8BF7\u68C0\u67E5\u5730\u5740\u548C\u7AEF\u53E3" });
    } else if (msg.includes("auth") || msg.includes("Authentication")) {
      res.status(500).json({ error: "SMTP \u8BA4\u8BC1\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8D26\u53F7\u548C\u5BC6\u7801" });
    } else if (msg.includes("Greeting")) {
      res.status(500).json({ error: "SMTP \u63E1\u624B\u5931\u8D25\uFF0C\u8BF7\u786E\u8BA4\u662F\u5426\u4E3A SSL \u7AEF\u53E3\uFF08465\uFF09\u5E76\u5DF2\u5F00\u542F SMTP \u670D\u52A1" });
    } else {
      res.status(500).json({ error: msg });
    }
  }
});

// ������ Prompts Config ������
const PROMPTS_FILE = join(DATA_DIR, "prompts.json");
const AI_PROMPTS_FILE = join(DATA_DIR, "ai-prompt-templates.json");

function loadAiPromptTemplates() {
  const defaults = {
    systemExtract: "你是一个专业的电商提示词工程师。根据用户提供的产品描述和参考图，生成高质量的AI图像生成提示词。提示词需包含产品外观、场景、灯光、风格、构图等要素。用{lang}语言回复。\n\n当前参数：比例 {ratio}，分辨率 {resolution}",
    systemEdit: "你是一个专业的AI图像编辑助手。根据用户的编辑指令和参考图，给出详细的图像编辑方案，包括修改内容、参数建议和预期效果。用{lang}语言回复。",
    systemDetail: "你是一个专业的电商详情页策划专家。根据用户提供的产品信息，生成结构化的详情页卖点拆分模板，包括：产品亮点、功能价值、使用场景、材质工艺、情感共鸣、信任信号等模块。用{lang}语言回复。\n\n当前参数：比例 {ratio}，图数量 {count}张",
    systemReplace: ""
  };
  const saved = loadJSON(AI_PROMPTS_FILE, {});
  return { ...defaults, ...saved };
}

// 提示词库由 ./routes/prompts.js 提供；这里保留 PROMPTS_FILE 供管理员模板接口使用.

const adminUsers = createCollection("users");
registerAccountCardRoutes(app, { dataDir: DATA_DIR, users: adminUsers, requireAuth, requireAdmin: requireRole("admin") });

// 角色判定统一走数据库最新值：token 里的 roles 可能是授权之前签发的
setRoleResolver(userId => {
  try { return adminUsers.findById(userId)?.roles || [] } catch { return [] }
});

if (process.env.NODE_ENV !== 'test') {
  setTimeout(() => walangxVideoAnalysisService.recover(), 1500)
}

try {
  const startupReconciliation = reconcileBillingReservations({ dataDir: DATA_DIR, userStore: adminUsers, jobs: readJobs(), apply: true, source: "startup" });
  if (startupReconciliation.summary.committed || startupReconciliation.summary.released || startupReconciliation.summary.orphanReservations) {
    logApiCall("[BILLING/STARTUP_RECONCILE]", { recoveredInterruptedJobCount, ...startupReconciliation.summary, runId: startupReconciliation.runId || "" });
  }
} catch (error) {
  console.warn("[BILLING/STARTUP_RECONCILE]", error?.message || error);
}
if (process.env.NODE_ENV !== "test") {
  setTimeout(() => {
    resumeInterruptedUpstreamJobs().catch(error => console.warn("[GENERATION/RECOVERY]", error?.message || error));
  }, 1000);
}


const PRICING_FILE = join(DATA_DIR, "pricing.json");

let featureCosts = {};

function loadPricing() {
  const defaults = { "text-to-image": 15, "image-to-image": 25, "ai-edit": 50, "ai-edit-max": 200, "layer-decompose": 60, "gpt-vision": 0 };
  const store = loadJSON(PRICING_FILE, defaults);
  const chatPricing = resolveChatPricing(store);
  return {
    ...store,
    "chat-short": chatPricing.tier1Cost,
    "chat-mid": chatPricing.tier2Cost,
    "chat-long": chatPricing.tier3Cost,
  };
}

function getCost(feature) {
  return featureCosts[feature] ?? featureCosts["text-to-image"] ?? 30;
}

function getFeatureTierCost(feature, userTier = "free") {
  const pricing = loadPricing();
  const config = FEATURE_PRICING[feature];
  return Math.max(0, Number(pricing[feature] ?? config?.credits ?? getCost(feature)) || 0);
}

function reloadPricing() {
  featureCosts = loadPricing();
}

reloadPricing();

// AI 智能对讲提词 API
app.post("/api/ai-prompt", requireAuth, async (req, res) => {
  try {
    const { mode, prompt, ratio, resolution, lang, count, referenceImages, modelName, modelCost, apiKey: presetApiKey, endpoint: presetEndpoint } = req.body;

    // 如果预设传了 API Key 直接用（不走 models.json 查）
    let aiModel, modelKey
    if (presetApiKey) {
      modelKey = modelName || "qwen-3.7-plus"
      aiModel = { api: { apiKey: presetApiKey, endpoint: presetEndpoint || 'https://grsai.dakka.com.cn', model: modelName || 'gpt-image-2' } }
    } else {
      // 1) 先查 model-presets.json（AI编辑图片的预设配置）
      if (modelName) {
        const presets = loadJSON(PRESETS_FILE, [])
        const preset = presets.find(p => p.model === modelName || p.key === modelName)
        if (preset?.apiKey) {
          aiModel = { api: { apiKey: preset.apiKey, endpoint: preset.apiEndpoint || 'https://grsai.dakka.com.cn', model: preset.model } }
          modelKey = preset.key
        }
      }
      // 2) 没在预设中找到，回退到 models.json
      if (!aiModel) {
        const models = loadJSON(MODELS_FILE, {})
        if (modelName) {
          const candidate = models[modelName]
          if (candidate) {
            aiModel = candidate; modelKey = modelName
          } else {
            modelKey = "qwen-3.7-plus"
            aiModel = models[modelKey]
          }
        } else {
          modelKey = "qwen-3.7-plus"
          aiModel = models[modelKey]
        }
      }
      // 兜底：从 env 补 apiKey
      if (aiModel?.api && !aiModel.api.apiKey) {
        if (/grsai|dakka/i.test(aiModel.api.endpoint || "")) aiModel.api.apiKey = env.GRSAI_API_KEY;
        else if (/dashscope/i.test(aiModel.api.endpoint || "")) aiModel.api.apiKey = env.DASHSCOPE_API_KEY;
      }
      if (!aiModel || !aiModel?.api?.apiKey) {
        logApiCall("[AI/PROMPT/FAIL/KEY]", { modelKey, reason: "no api key configured" });
        return res.status(500).json({ error: "AI 模型未配置，请在管理后台配置 " + modelKey + " 模型" });
      }
    }

    const scriptLookupKey = modelName || modelKey
    if (hasScript(scriptLookupKey)) {
      try {
        const scriptResult = await runScript(scriptLookupKey, { prompt, mode, ratio, resolution, lang, count, referenceImages, apiKey: aiModel.api.apiKey, endpoint: aiModel.api.endpoint, model: aiModel.api.model });
        const cost = mode === "extract" ? getCost("ai-extract") : 0;
        if (cost > 0) {
          const userRecord = adminUsers.findById(req.user.id);
          if (userRecord) {
            const newCredits = Math.max(0, (userRecord.credits || 0) - cost);
            adminUsers.update(req.user.id, { credits: newCredits });
            recordTransaction(req.user.id, -cost, "consume", "AI 参考图分析(脚本)", { mode });
          }
        }
        return res.json({ ok: true, text: scriptResult.text || scriptResult, cost });
      } catch (e) {
        logApiCall("[AI/SCRIPT/ERR]", { modelKey, error: e.message });
      }
    }

    if (!prompt && (!referenceImages || !referenceImages.length)) return res.status(400).json({ error: "请输入内容或上传参考图" });

    // Determine cost per mode
    const imgCount = (referenceImages || []).length;
    let costPerCall = 0;
    if (mode === "extract") {
      if (imgCount > 25) return res.status(400).json({ error: "最多支持 25 张参考图", maxRefs: 25 });
      if (imgCount > 20) costPerCall = 80;
      else if (imgCount > 12) costPerCall = 50;
      else costPerCall = modelCost || getCost("ai-extract");
    }

    // 🔴 积分预检查
    if (costPerCall > 0) {
      const userRecord = adminUsers.findById(req.user.id);
      const userCredits = userRecord?.credits ?? 0;
      if (userCredits < costPerCall) {
        logApiCall("[CREDIT/AI-PROMPT/FAIL]", { userId: req.user.id, needed: costPerCall, remaining: userCredits });
        return res.status(402).json({ error: "积分不足", needed: costPerCall, remaining: userCredits, used: 0 });
      }
    }

    const templates = loadAiPromptTemplates();
    let systemMessage = "";
    if (mode === "extract") systemMessage = templates.systemExtract
      .replace("{ratio}", ratio || "1:1")
      .replace("{resolution}", resolution || "1024x1024")
      .replace("{lang}", lang === "en-US" ? "English" : lang === "ja-JP" ? "日本語" : lang === "ko-KR" ? "한국어" : "中文");
    else if (mode === "detail") systemMessage = templates.systemDetail
      .replace("{ratio}", ratio || "1:1")
      .replace("{count}", String(count || 1))
      .replace("{lang}", lang === "en-US" ? "English" : "中文");
    else if (mode === "replace") systemMessage = templates.systemReplace
      .replace("{lang}", lang === "en-US" ? "English" : "中文");
    else return res.status(400).json({ error: "未知模式" });

    const refImages = (referenceImages || []).filter(img => img.base64).map(img => ({ base64: img.base64, name: img.name }));

    // 把 systemMessage 约束指令拼进 prompt
    let finalPrompt = prompt;
    if (mode === "replace" && prompt) {
      finalPrompt = systemMessage + "\n\n待替换的原始提示词：\n" + prompt;
    } else if (systemMessage && prompt) {
      finalPrompt = systemMessage + "\n\n用户产品信息：\n" + prompt;
    }

    const requestPrompt = finalPrompt || systemMessage.replace(/\{[^}]+\}/g, "").trim() || "请分析";
    const registeredAdapter = getModelRequestAdapter(modelKey);
    let tplResult;
    if (registeredAdapter && ["text", "vision"].includes(registeredAdapter.role)) {
      tplResult = buildChatRequestForModel(modelKey, {
        upstream: aiModel.api,
        prompt: requestPrompt,
        refImages,
        maxTokens: 4096,
      });
    } else {
      const templateKey = aiModel?.template || "dashscope-compat";
      const tpl = BUILTIN_TEMPLATES[templateKey];
      if (!tpl) return res.status(500).json({ error: "模板不存在: " + templateKey });
      tplResult = buildRequest(tpl, {
        prompt: requestPrompt,
        size: resolution || ratio || "1024x1024",
      }, refImages, {
        endpoint: aiModel.api.endpoint,
        apiKey: aiModel.api.apiKey,
        model: aiModel.api.model,
      });
    }

    logApiCall("[AI/PROMPT]", { mode, promptLen: (prompt || "").length, images: refImages.length });

    const response = await fetch(tplResult.url, {
      method: "POST",
      headers: tplResult.headers,
      body: JSON.stringify(tplResult.body),
      signal: AbortSignal.timeout(600000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      logApiCall("[AI/PROMPT/ERR]", { status: response.status, error: errText.substring(0, 300) });
      return res.status(502).json({ error: "生成错误，请联系管理员" });
    }

    const rawText = await response.text();
    let parsed;
    try { parsed = JSON.parse(rawText); } catch { parsed = rawText; }
    // ai-prompt 是文字分析，直接取文本内容，不用 extractImages
    console.log('[AI/PROMPT/RAW]', rawText.substring(0, 1000));
    let text = parsed?.choices?.[0]?.message?.content
      || parsed?.output?.choices?.[0]?.message?.content
      || parsed?.output?.text
      || parsed?.output?.choices?.[0]?.text
      || parsed?.text
      || (typeof parsed === 'string' ? parsed : JSON.stringify(parsed))
      || "";
    if (typeof text !== 'string') text = String(text);
    let imgUrl = "";
    if (!text) return res.status(502).json({ error: "生成错误，请联系管理员" });

    // ✅ AI API 调用成功 → 扣除积分
    if (costPerCall > 0) {
      const userRecord = adminUsers.findById(req.user.id);
      if (userRecord) {
        const newCredits = Math.max(0, (userRecord.credits || 0) - costPerCall);
        adminUsers.update(req.user.id, { credits: newCredits });
        recordTransaction(req.user.id, -costPerCall, "consume", "AI 参考图分析", { mode, images: (referenceImages || []).length });
        logApiCall("[CREDIT/AI-PROMPT/DEDUCT]", { userId: req.user.id, cost: costPerCall, remaining: newCredits });
      }
    }

    logApiCall("[AI/PROMPT/RESP]", { contentLen: text.length });
    res.json({ ok: true, text: text.trim(), imgUrl, cost: costPerCall > 0 ? costPerCall : 0 });
  } catch (e) {
    console.error("[AI/PROMPT]", e);
    res.status(500).json({ error: e.message });
  }
});

// ====== 公告系统 ======
const ANNOUNCEMENT_FILE = join(DATA_DIR, "announcement.json");

app.get("/api/announcement", (req, res) => {
  try {
    if (fs.existsSync(ANNOUNCEMENT_FILE)) {
      const data = JSON.parse(fs.readFileSync(ANNOUNCEMENT_FILE, "utf8"));
      return res.json({ ok: true, announcement: data });
    }
    res.json({ ok: true, announcement: null });
  } catch (e) {
    res.json({ ok: true, announcement: null });
  }
});

app.post("/api/admin/announcement", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { text, align, height } = req.body;
    const data = { text: text || "", align: align || "center", height: height || "auto", updatedAt: new Date().toISOString() };
    fs.writeFileSync(ANNOUNCEMENT_FILE, JSON.stringify(data, null, 2), "utf8");
    logApiCall("[ANNOUNCEMENT/SAVE]", { textLen: (text || "").length, align });
    res.json({ ok: true });
  } catch (e) {
    logApiCall("[ANNOUNCEMENT/ERR]", { error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ====== 冒泡提示管理 ======
const BUBBLES_FILE = join(DATA_DIR, "bubbles.json");

function loadBubbles({ persistNormalized = false } = {}) {
  const bubbles = loadJSON(BUBBLES_FILE, []);
  let changed = false;
  for (const bubble of bubbles) {
    if (bubble.collapseAfterSec === undefined) {
      bubble.collapseAfterSec = 3;
      changed = true;
    }
  }
  if (changed && persistNormalized) saveJSON(BUBBLES_FILE, bubbles);
  return bubbles;
}

app.get("/api/bubbles", (req, res) => {
  try {
    const bubbles = loadBubbles();
    res.json({ ok: true, bubbles: bubbles.filter(b => b.enabled !== false) });
  } catch (e) {
    res.json({ ok: true, bubbles: [] });
  }
});

app.get("/api/admin/bubbles", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const bubbles = loadBubbles({ persistNormalized: true });
    res.json({ ok: true, bubbles });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/bubbles", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const bubbles = loadBubbles({ persistNormalized: true });
    const { id, title, content, imageUrl, conditionTab, position, conditions, enabled, collapseAfterSec, autoCollapseSec } = req.body;
    if (!id) return res.status(400).json({ error: "id 不能为空" });
    const existing = bubbles.find(b => b.id === id);
    const bubble = {
      id, title: title || '', content: content || '', imageUrl: imageUrl || '',
      conditions: conditionTab !== undefined ? { tab: conditionTab } : (conditions || {}),
      position: position || 'right',
      collapseAfterSec: Math.max(0, Number.parseFloat(collapseAfterSec ?? autoCollapseSec ?? 3) || 0),
      enabled: enabled !== false,
      createdAt: existing ? existing.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (existing) {
      Object.assign(existing, bubble);
    } else {
      bubbles.push(bubble);
    }
    saveJSON(BUBBLES_FILE, bubbles);
    logApiCall("[BUBBLES/SAVE]", { id });
    res.json({ ok: true, bubble });
  } catch (e) {
    logApiCall("[BUBBLES/ERR]", { error: e.message });
    res.status(500).json({ error: e.message });
  }
});

app.put("/api/admin/bubbles/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const bubbles = loadBubbles({ persistNormalized: true });
    const idx = bubbles.findIndex(b => b.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: "冒泡不存在" });
    const { title, content, imageUrl, conditionTab, position, conditions, enabled, collapseAfterSec, autoCollapseSec } = req.body;
    if (title !== undefined) bubbles[idx].title = title;
    if (content !== undefined) bubbles[idx].content = content;
    if (imageUrl !== undefined) bubbles[idx].imageUrl = imageUrl;
    if (conditionTab !== undefined) {
      bubbles[idx].conditions = bubbles[idx].conditions || {};
      bubbles[idx].conditions.tab = conditionTab;
    }
    if (conditions !== undefined) bubbles[idx].conditions = conditions;
    if (position !== undefined) bubbles[idx].position = position;
    if (collapseAfterSec !== undefined || autoCollapseSec !== undefined) bubbles[idx].collapseAfterSec = Math.max(0, Number.parseFloat(collapseAfterSec ?? autoCollapseSec ?? 3) || 0);
    if (enabled !== undefined) bubbles[idx].enabled = enabled;
    bubbles[idx].updatedAt = new Date().toISOString();
    saveJSON(BUBBLES_FILE, bubbles);
    logApiCall("[BUBBLES/UPDATE]", { id: req.params.id });
    res.json({ ok: true, bubble: bubbles[idx] });
  } catch (e) {
    logApiCall("[BUBBLES/ERR]", { error: e.message });
    res.status(500).json({ error: e.message });
  }
});

app.delete("/api/admin/bubbles/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    let bubbles = loadJSON(BUBBLES_FILE, []);
    const len = bubbles.length;
    bubbles = bubbles.filter(b => b.id !== req.params.id);
    if (bubbles.length === len) return res.status(404).json({ error: "冒泡不存在" });
    saveJSON(BUBBLES_FILE, bubbles);
    logApiCall("[BUBBLES/DELETE]", { id: req.params.id });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ====== 内容管理（标签+图片） ======
const CONTENTS_FILE = join(DATA_DIR, "contents.json");

app.get("/api/contents", (req, res) => {
  try {
    const contents = loadJSON(CONTENTS_FILE, []);
    const { tag, search } = req.query;
    let filtered = contents;
    if (tag) filtered = filtered.filter(c => (c.tags || []).includes(tag));
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(c =>
        (c.title || '').toLowerCase().includes(q) ||
        (c.content || '').toLowerCase().includes(q)
      );
    }
    res.json({ ok: true, contents: filtered, total: filtered.length });
  } catch (e) {
    res.json({ ok: true, contents: [], total: 0 });
  }
});

app.get("/api/admin/contents", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const contents = loadJSON(CONTENTS_FILE, []);
    res.json({ ok: true, contents, total: contents.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/contents", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const contents = loadJSON(CONTENTS_FILE, []);
    const { title, content, tags, images } = req.body;
    if (!title) return res.status(400).json({ error: "标题不能为空" });
    const entry = {
      id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      title: title.trim(),
      content: content || '',
      tags: Array.isArray(tags) ? tags : [],
      images: Array.isArray(images) ? images : [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    contents.push(entry);
    saveJSON(CONTENTS_FILE, contents);
    logApiCall("[CONTENTS/CREATE]", { id: entry.id, title: entry.title });
    res.json({ ok: true, content: entry });
  } catch (e) {
    logApiCall("[CONTENTS/ERR]", { error: e.message });
    res.status(500).json({ error: e.message });
  }
});

app.put("/api/admin/contents/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const contents = loadJSON(CONTENTS_FILE, []);
    const idx = contents.findIndex(c => c.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: "内容不存在" });
    const { title, content, tags, images } = req.body;
    if (title !== undefined) contents[idx].title = title.trim();
    if (content !== undefined) contents[idx].content = content;
    if (tags !== undefined) contents[idx].tags = Array.isArray(tags) ? tags : [];
    if (images !== undefined) contents[idx].images = Array.isArray(images) ? images : [];
    contents[idx].updatedAt = new Date().toISOString();
    saveJSON(CONTENTS_FILE, contents);
    logApiCall("[CONTENTS/UPDATE]", { id: req.params.id });
    res.json({ ok: true, content: contents[idx] });
  } catch (e) {
    logApiCall("[CONTENTS/ERR]", { error: e.message });
    res.status(500).json({ error: e.message });
  }
});

app.delete("/api/admin/contents/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    let contents = loadJSON(CONTENTS_FILE, []);
    const len = contents.length;
    contents = contents.filter(c => c.id !== req.params.id);
    if (contents.length === len) return res.status(404).json({ error: "内容不存在" });
    saveJSON(CONTENTS_FILE, contents);
    logApiCall("[CONTENTS/DELETE]", { id: req.params.id });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ====== AI 编辑图片（独立路由） ======
// 后端控模型：前端只传 tier 偏好，不传 API Key / endpoint / modelName
function gcd(a, b) { return b ? gcd(b, a % b) : a; }
function resolveAiEditModelId(requestedModelId, tier, editMode = 'full', operation = '', referenceImageCount) {
  const key = operation === 'compose' ? 'image-compose' : ['brush', 'bbox'].includes(editMode) ? 'image-local-edit' : 'image-edit';
  return functionRouteService.resolveRequest(key, requestedModelId, referenceImageCount);
}

function billingPreviewResult({ key, kind, modelId = "", resolution = "", quality = "", unitCost = 0, count = 1, quota = null, additionalCost = 0 }) {
  const safeCount = Math.min(100, Math.max(1, Number.parseInt(count, 10) || 1));
  const freeAvailable = Math.max(0, Number(quota?.remaining || 0));
  const freeCount = Math.min(safeCount, freeAvailable);
  const paidCount = Math.max(0, safeCount - freeCount);
  const normalizedUnitCost = Math.max(0, Number(unitCost) || 0);
  const normalizedAdditionalCost = Math.max(0, Number(additionalCost) || 0);
  return {
    key: String(key || kind || "billing"),
    kind,
    modelId,
    resolution,
    quality,
    workflowId: quota?.workflowId || "",
    count: safeCount,
    unitCost: normalizedUnitCost,
    additionalCost: normalizedAdditionalCost,
    freeCount,
    paidCount,
    freeRemaining: freeAvailable,
    freeRemainingAfter: Math.max(0, freeAvailable - freeCount),
    cost: normalizedAdditionalCost + normalizedUnitCost * paidCount,
  };
}

function resolveSegmentPreviewModel(toolId) {
  const wantsSam = toolId === "sam3-cut";
  const hit = Object.entries(modelStore).find(([id, model]) => {
    if (!model || model.active === false || model.role !== "segment") return false;
    return wantsSam ? isSam3SegmentModel(id, model) : !isSam3SegmentModel(id, model);
  });
  return hit?.[0] || (wantsSam ? "sam3" : "qwen-image-layered");
}

function buildBillingPreviewItem(userRecord, item = {}) {
  const kind = String(item.kind || "").trim();
  const userTier = resolveMembershipTier(userRecord);
  const resolution = normalizeResolutionKey(item.resolution || "") || "1K";
  if (kind === "model-quote") {
    const modelId = resolveRoutedBillingModelId(String(item.modelId || ""), modelStore);
    const model = modelStore[modelId];
    if (!model || !model.resourcePricing) throw new Error("当前逻辑模型尚未配置显性定价模板");
    const breakdown = buildResourcePricingBreakdown(modelId, model, { ...item, userId: userRecord.id });
    return {
      key: item.key,
      kind,
      modelId,
      requestedModelId: String(item.modelId || ""),
      resolution: breakdown.resolutionKey || String(item.resolution || ""),
      quality: breakdown.quality,
      count: Math.max(1, Number(item.count || 1)),
      unitCost: breakdown.total,
      cost: breakdown.total,
      pricingSource: "model-template",
      resourcePricing: breakdown.resourcePricing,
    };
  }
  if (kind === "video-generate") {
    const routeRequest = {
      operation: item.operation || (Number(item.referenceVideoCount || 0) ? "reference-to-video" : Number(item.referenceImageCount || 0) ? "image-to-video" : "text-to-video"),
      referenceImageCount: Number(item.referenceImageCount || 0),
      referenceVideoCount: Number(item.referenceVideoCount || 0),
      resolution: item.resolution || "",
      ratio: item.ratio || "",
      duration: item.duration || 0,
    };
    const routedModelId = functionRouteService.resolveRequest("video-generate", item.modelId, routeRequest.referenceImageCount, routeRequest);
    const billingModelId = resolveRoutedBillingModelId(routedModelId, modelStore);
    const model = modelStore[billingModelId] || {};
    const resourceQuote = buildResourcePricingBreakdown(billingModelId, model, { ...item, userId: userRecord.id });
    if (!resourceQuote) throw new Error("当前视频模型尚未配置用户收费模板");
    const breakdown = resourceQuote;
    const preview = previewBilling({
      dataDir: DATA_DIR,
      user: userRecord,
      request: {
        billingModelId: billingModelId,
        workflow: "video-generate",
        operation: "video-generate",
        resolution: breakdown.resolutionKey || resolution,
        resolutionKey: breakdown.resolutionKey || resolution,
        quality: "default",
        durationSeconds: breakdown.outputSeconds || Number(item.duration || 0),
        count: 1,
        unitCost: breakdown.total,
      },
    });
    return {
      key: item.key,
      kind,
      modelId: billingModelId,
      requestedModelId: String(item.modelId || ""),
      resolution: breakdown.resolutionKey || resolution,
      count: 1,
      unitCost: breakdown.total,
      resourcePricing: resourceQuote.resourcePricing,
      ...preview,
    };
  }
  if (kind === "generate") {
    const modelId = resolveRoutedBillingModelId(String(item.modelId || ""), modelStore);
    const costBreakdown = buildResourcePricingBreakdown(modelId, modelStore[modelId] || {}, { ...item, userId: userRecord.id });
    if (!costBreakdown) throw new Error("当前图片模型尚未配置用户收费模板");
    const workflow = item.hasReference ? "image-to-image" : "text-to-image";
    const preview = previewBilling({
      dataDir: DATA_DIR,
      user: userRecord,
      request: {
        billingModelId: modelId,
        workflow,
        operation: item.operation || workflow,
        resolution,
        quality: costBreakdown.quality || item.quality || "default",
        count: item.count,
        unitCost: costBreakdown.total,
      },
    });
    if (!preview.affordable) return { key: item.key, kind, modelId, resolution, quality: costBreakdown.quality, count: Math.max(1, Number(item.count) || 1), unitCost: costBreakdown.total, cost: costBreakdown.total * Math.max(1, Number(item.count) || 1), ...preview };
    return {
      key: item.key,
      kind,
      modelId,
      resolution,
      quality: costBreakdown.quality,
      freeCount: preview.timesCardUses,
      paidCount: preview.count - preview.timesCardUses,
      freeRemaining: getUserBillingOverview(DATA_DIR, userRecord, adminUsers).timesCards.totalRemaining,
      freeRemainingAfter: Math.max(0, getUserBillingOverview(DATA_DIR, userRecord, adminUsers).timesCards.totalRemaining - preview.timesCardUses),
      ...preview,
    };
  }
  if (kind === "ai-edit") {
    const editMode = String(item.editMode || "full").toLowerCase();
    const requestedModelId = String(item.modelId || "").trim();
    const modelId = resolveAiEditModelId(requestedModelId, item.tier, editMode, item.operation, item.referenceImageCount);
    const quota = getModelQuotaSnapshot(DATA_DIR, userRecord, modelId, resolution);
    const modelCost = getModelCostBreakdown(modelId, userTier, resolution, "low", item);
    if (!modelCost) throw new Error("当前编辑模型尚未配置显性用户收费模板");
    const unitCost = modelCost.total;
    if (Number(quota?.remaining || 0) > 0) return billingPreviewResult({ key: item.key, kind, modelId, resolution, unitCost, count: 1, quota });
    const operation = item.operation === "upscale-4k" ? "upscale_4k" : editMode === "bbox" ? "bbox-edit" : "ai-edit";
    const preview = previewBilling({
      dataDir: DATA_DIR,
      user: userRecord,
      request: {
        billingModelId: resolveRoutedBillingModelId(modelId, modelStore),
        workflow: "image-to-image",
        operation,
        resolution,
        quality: "default",
        count: 1,
        unitCost,
      },
    });
    return { key: item.key, kind, modelId, resolution, unitCost, count: 1, freeCount: 0, paidCount: 1, ...preview };
  }
  if (kind === "image-to-prompt") {
    const quota = getQuotaSnapshot(DATA_DIR, userRecord, "image_to_prompt");
    const unitCost = resolveChatPricing(loadPricing()).tier1Cost;
    return billingPreviewResult({ key: item.key, kind, unitCost, count: 1, quota });
  }
  if (kind === "media-description") {
    const requestedModelId = resolveMediaDescriptionModelId(item.modelId);
    const modelId = resolveRoutedBillingModelId(requestedModelId, modelStore);
    const model = modelStore[requestedModelId];
    if (!requestedModelId || !model || model.active === false || !isMediaDescriptionModel(model)) {
      throw new Error("AI 描述模型不可用或未配置");
    }
    const resourceQuote = buildResourcePricingBreakdown(modelId, model, { ...item, userId: userRecord.id });
    const unitCost = resourceQuote?.total;
    if (!Number.isFinite(unitCost)) throw new Error("当前视觉推理模型尚未配置用户收费模板");
    const count = Math.min(100, Math.max(1, Number.parseInt(item.count, 10) || 1));
    const preview = previewBilling({
      dataDir: DATA_DIR,
      user: userRecord,
      request: {
        billingModelId: modelId,
        workflow: "media-description",
        operation: "media-description",
        resolution: "",
        quality: "default",
        count,
        unitCost,
      },
    });
    return {
      key: item.key,
      kind,
      modelId,
      resolution: "",
      unitCost,
      count,
      quality: item.mediaType === "video" ? `${Math.max(1, Math.ceil(Number(item.duration) || 1))}秒` : "图片",
      cost: unitCost * count,
      ...preview,
    };
  }
  if (kind === "segment") {
    const toolId = item.toolId === "sam3-cut" ? "sam3-cut" : "layer-decompose";
    const modelId = resolveSegmentPreviewModel(toolId);
    const workflowId = toolId === "sam3-cut" ? "sam3_segment" : "qwen_layer";
    const quota = getQuotaSnapshot(DATA_DIR, userRecord, workflowId);
    const unitCost = getTieredCost(modelId, userTier, item.resolution || "");
    const additionalCost = item.semanticAnalysis === false ? 0 : getCost("gpt-vision");
    return billingPreviewResult({ key: item.key, kind, modelId, resolution, unitCost, count: 1, quota, additionalCost });
  }
  if (kind === "upscale") {
    const billing = resolveUpscaleBilling(modelStore, item.modelId);
    const quota = getQuotaSnapshot(DATA_DIR, userRecord, billing.workflowId);
    return billingPreviewResult({ key: item.key, kind, ...billing, count: 1, quota });
  }
  throw new Error("不支持的计费预览类型");
}

app.get("/api/upscale/config", (req, res) => {
  res.json({ ok: true, config: publicUpscaleConfig(modelStore) });
});

app.get("/api/admin/upscale-config", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, config: normalizeUpscaleConfig(modelStore) });
});

app.post("/api/admin/upscale-config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const config = saveUpscaleConfig(modelStore, req.body?.config || req.body || {});
    saveJSON(MODELS_FILE, modelStore);
    logApiCall("[ADMIN/UPSCALE_CONFIG]", {
      adminId: req.user.id,
      modelCount: config.modelIds.length,
      defaultModelId: config.defaultModelId,
      modelCosts: config.modelCosts,
    });
    res.json({ ok: true, config });
  } catch (error) {
    res.status(400).json({ error: error?.message || "4K 超分配置无效" });
  }
});

app.post("/api/billing/preview", requireAuth, (req, res) => {
  const userRecord = adminUsers.findById(req.user.id);
  if (!userRecord) return res.status(401).json({ error: "用户不存在" });
  try {
    const isBatch = Array.isArray(req.body?.items);
    const items = isBatch ? req.body.items.slice(0, 100) : [req.body || {}];
    if (!isBatch) {
      return res.json({ ok: true, previews: [buildBillingPreviewItem(userRecord, items[0])], credits: Number(userRecord.credits || 0) });
    }
    const previews = items.map(item => {
      try {
        return buildBillingPreviewItem(userRecord, item);
      } catch (error) {
        return {
          key: item?.key,
          kind: String(item?.kind || ""),
          modelId: String(item?.modelId || ""),
          unavailable: true,
          error: error?.message || "计费预览参数无效",
        };
      }
    });
    res.json({ ok: true, partial: previews.some(item => item.unavailable === true), previews, credits: Number(userRecord.credits || 0) });
  } catch (error) {
    res.status(400).json({ error: error?.message || "计费预览参数无效" });
  }
});

app.get("/api/admin/billing-policy", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, timesCardPolicy: loadTimesCardPolicy(DATA_DIR) });
});

app.post("/api/admin/billing-policy", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const timesCardPolicy = saveTimesCardPolicy(DATA_DIR, req.body?.timesCardPolicy || req.body || {});
    res.json({ ok: true, timesCardPolicy });
  } catch (error) {
    res.status(400).json({ error: error?.message || "次数卡策略无效" });
  }
});

app.post("/api/ai-edit", requireAuth, async (req, res) => {
  let quotaReservation = null;
  let billingReservation = null;
  let editJob = null;
  try {
    const {
      prompt,
      ratio,
      resolution,
      lang,
      count,
      referenceImages,
      tier: reqTier,
      modelName,
      imageUrl,
      editMode: rawEditMode,
      mask: rawMask,
      selection: rawSelection,
      annotations: rawAnnotations,
      operation: rawOperation,
      modelId: requestedModelId,
    } = req.body;
    const tier = reqTier || modelName;
    const modeInput = String(rawEditMode || "full").toLowerCase();
    const requestedEditMode = ["brush", "bbox"].includes(modeInput) ? modeInput : "full";
    const operation = String(rawOperation || "").toLowerCase();
    const isUpscaleOperation = operation === "upscale-4k";
    const referenceCount = Math.max(1, (referenceImages || []).filter(img => (img?.base64 || img?.url) && img.type !== 'layout').length);
    const upscaleConfig = isUpscaleOperation ? normalizeUpscaleConfig(modelStore) : null;
    const requestedUpscaleModel = String(requestedModelId || "").trim();
    if (isUpscaleOperation && requestedUpscaleModel && !upscaleConfig.modelIds.includes(requestedUpscaleModel)) return res.status(400).json({ error: "所选 4K 超分模型不在管理员模型池中" });
    let apiModel;
    try {
      apiModel = isUpscaleOperation ? (requestedUpscaleModel || upscaleConfig.defaultModelId)
        : resolveAiEditModelId(requestedModelId, tier, req.body?.editSelection ? 'brush' : requestedEditMode, operation, referenceCount);
    } catch (error) { return res.status(error.status || 400).json({ error: error.message, code: error.code || 'EDIT_MODEL_UNAVAILABLE' }); }
    if (!apiModel) return res.status(503).json({ error: "管理员尚未配置可用的 4K 超分模型" });
    const wantsSeedreamEdit = apiModel === "seedream-5.0-pro";

    // ── 结构化选区契约（walangx-edit-selection-v1）────────────────────────────
    // 客户端可传归一化选区而不是像素遮罩：服务端按模型能力自行选择通道 ——
    //   模型原生支持 bbox（seedream）且选区是单个矩形 → 走 <bbox> 令牌；
    //   其余情况（椭圆 / 涂抹 / 多区域 / 其它编辑模型）→ 服务端栅格化出白=编辑的遮罩走遮罩通道。
    // 因此「框选局部编辑」不再被绑定在 seedream 上；旧的裸 editMode='bbox' 兼容路径保持不变。
    const rawEditSelection = req.body?.editSelection;
    let structuredSelection = null;
    if (rawEditSelection !== undefined && rawEditSelection !== null) {
      try {
        structuredSelection = normalizeEditSelection(rawEditSelection, {
          imageCount: Math.max(1, (referenceImages || []).length),
        });
      } catch (selectionErr) {
        logApiCall("[AI/EDIT/SELECTION/REJECT]", { code: selectionErr?.code || "", field: selectionErr?.field || "" });
        return res.status(400).json({
          error: selectionErr?.message || "选区无效",
          code: selectionErr?.code || "edit_selection_invalid",
          field: selectionErr?.field || "",
        });
      }
    }
    const structuredNativeBBox = !!structuredSelection
      && wantsSeedreamEdit
      && editSelectionSupportsNativeBBox(structuredSelection);
    const resolvedEditMode = structuredSelection
      ? (structuredNativeBBox ? "bbox" : "brush")
      : requestedEditMode;

    if (requestedEditMode === "bbox" && !wantsSeedreamEdit && !structuredSelection) {
      return res.status(400).json({ error: "此模型的框选编辑需要结构化选区，请重新提交选区", code: "EDIT_SELECTION_REQUIRED" });
    }

    // 支持通过 imageUrl 传参，服务端自动下载并转为 base64（避免浏览器 CORS 问题）
    let refImages = (referenceImages || []).filter(img => img?.base64 || img?.url);
    const layoutReferenceCount = refImages.filter(img => typeof img === "object" && String(img.type || "").toLowerCase() === "layout").length;
    if (layoutReferenceCount) {
      refImages = refImages.filter(img => !(img && typeof img === "object" && String(img.type || "").toLowerCase() === "layout"));
      logApiCall("[AI/EDIT/LAYOUT-REF-SKIP]", { count: layoutReferenceCount });
    }
    if (imageUrl && !refImages.length) {
      try {
        const imgResp = await fetch(imageUrl, { signal: AbortSignal.timeout(30000) });
        if (imgResp.ok) {
          const imgBuf = Buffer.from(await imgResp.arrayBuffer());
          const base64 = imgBuf.toString('base64');
          refImages.push({ base64, name: 'src', type: 'reference' });
        } else {
          logApiCall("[AI/EDIT/IMG_FETCH_FAIL]", { url: imageUrl, status: imgResp.status });
        }
      } catch (e) {
        logApiCall("[AI/EDIT/IMG_FETCH_ERR]", { url: imageUrl, error: e.message });
      }
    }
    if (!refImages.length) return res.status(400).json({ error: "请上传参考图" });

    let bboxInput = null;
    if (resolvedEditMode === "bbox") {
      try {
        bboxInput = structuredSelection
          ? buildEditSelectionBBoxPrompt(structuredSelection, prompt)
          : (Array.isArray(rawAnnotations) && rawAnnotations.length
            ? buildSeedreamAnnotationPrompt(prompt, rawAnnotations, refImages.length, rawOperation)
            : buildSeedreamBBoxPrompt(prompt, rawSelection));
      } catch (selectionError) {
        return res.status(400).json({ error: selectionError?.message || "框选区域无效" });
      }
      refImages = refImages.slice(0, 10);
    }

    // 提示词含 1k/2k/4k 时自动设置分辨率
    let imageSize = isUpscaleOperation ? "4K" : (normalizeResolutionKey(resolution) || ((resolvedEditMode === "bbox" || wantsSeedreamEdit) ? "2K" : ''));
    if (!imageSize && prompt && resolvedEditMode !== "bbox" && !wantsSeedreamEdit && !isUpscaleOperation) {
      if (/4k/i.test(prompt)) imageSize = '4K';
      else if (/2k/i.test(prompt)) imageSize = '2K';
      else if (/1k/i.test(prompt)) imageSize = '1K';
    }

    // The selected published model is authoritative; retired IDs never fall back to another model.
    const userRecord = adminUsers.findById(req.user.id);
    if (!userRecord) return res.status(401).json({ error: "用户不存在" });
    const userTier = resolveMembershipTier(userRecord);
    const modelCostBreakdown = buildResourcePricingBreakdown(apiModel, modelStore[apiModel] || {}, {
      count: 1,
      resolution: imageSize || resolution || "",
      quality: req.body?.quality || "low",
      referenceImageCount: refImages.length,
      userId: userRecord.id,
    });
    if (!isUpscaleOperation && !modelCostBreakdown) {
      return res.status(400).json({ error: "当前图片模型尚未配置用户收费模板", code: "IMAGE_PRICING_UNAVAILABLE" });
    }
    const unifiedUpscaleBilling = isUpscaleOperation ? resolveUpscaleBilling(modelStore, apiModel) : null;
    const costBreakdown = isUpscaleOperation
      ? {
          modelId: apiModel,
          requestedModelId: requestedUpscaleModel || apiModel,
          globalBase: 0,
          modelExtra: 0,
          resolutionSurcharge: 0,
          total: unifiedUpscaleBilling.unitCost,
          resolutionKey: unifiedUpscaleBilling.resolution,
          pricingFeature: UPSCALE_WORKFLOW_ID,
          workflowId: unifiedUpscaleBilling.workflowId,
          pricingSource: "upscale-config",
          configuredUpscaleCost: true,
        }
      : modelCostBreakdown;
    const costPerCall = costBreakdown.total;

    // 从 models.json 动态读取模型配置（API Key / Endpoint）
    const modelCfg = modelStore[apiModel];
    const routeConfig = resolveApiConfig(null, apiModel, {
      operation: resolvedEditMode === "brush" ? "masked-edit" : "image-to-image",
      resolution: imageSize || resolution || "",
      ratio: ratio || "",
      referenceImageCount: refImages.length,
    });
    const upstreams = routeConfig ? [routeConfig, ...(routeConfig.fallbacks || [])] : [];
    if (!upstreams.length) {
      logApiCall("[AI/EDIT/FAIL/KEY]", { model: apiModel, reason: "no api key configured" });
      return res.status(500).json({ error: `AI 模型 ${apiModel} 未配置 API Key，请在 models.json 中配置` });
    }

    // 积分检查
    const resolutionKey = normalizeResolutionKey(imageSize || resolution || "") || "2K";
    const quotaBefore = isUpscaleOperation
      ? getQuotaSnapshot(DATA_DIR, userRecord, UPSCALE_WORKFLOW_ID)
      : getModelQuotaSnapshot(DATA_DIR, userRecord, apiModel, resolutionKey);
    const freeCount = quotaBefore && Number(quotaBefore.remaining || 0) > 0 ? 1 : 0;
    let chargeCost = freeCount ? 0 : costPerCall;

    const images = refImages.map(img => img.base64).filter(Boolean);
    // 结构化选区需要底图字节来栅格化遮罩。调用方只给了 URL 时按 URL 兜底取回，
    // 并把它补进参考图，否则这次局部编辑既没有遮罩也没有底图。
    let maskSourceBase64 = images[0] || "";
    if (structuredSelection && !maskSourceBase64) {
      const fallbackUrl = String(
        refImages.find(img => !img?.base64 && (img?.url || img?.originalUrl))?.url
        || refImages.find(img => !img?.base64 && (img?.url || img?.originalUrl))?.originalUrl
        || imageUrl
        || "",
      ).trim();
      if (fallbackUrl) {
        try {
          // 站内画布资源按 id 走存储层读取（绝对 URL 直连会因为没有鉴权头而失败）
          const fallbackImageId = extractCanvasImageId(fallbackUrl);
          const materialized = await materializeImageToBase64(
            fallbackImageId ? `/api/canvas/images/${fallbackImageId}` : fallbackUrl,
          );
          if (materialized?.base64) {
            maskSourceBase64 = materialized.base64;
            // 让后续请求也有底图可用（images 为空会让上游拿不到原图）
            refImages = [{ base64: materialized.base64, name: materialized.name || "src", type: "reference" }, ...refImages.filter(img => img.base64)];
            images[0] = materialized.base64;
          }
        } catch (sourceErr) {
          logApiCall("[AI/EDIT/SELECTION/SOURCE_ERR]", { error: String(sourceErr?.message || sourceErr).slice(0, 160) });
        }
      }
    }
    // 结构化选区的逐条批注指令合并进提示词（遮罩通道靠它告诉模型要改什么）
    let selectionInstruction = "";
    if (structuredSelection && !structuredNativeBBox) {
      try {
        selectionInstruction = buildEditSelectionInstruction(structuredSelection, prompt);
      } catch (instructionErr) {
        return res.status(400).json({
          error: instructionErr?.message || "请输入区域编辑要求",
          code: instructionErr?.code || "edit_selection_prompt_required",
        });
      }
    }
    let genPrompt = bboxInput?.prompt || selectionInstruction || prompt || "请根据编辑指令修改图片";

    // Normalize optional brush mask (white=edit). Empty brush => full edit.
    let activeMask = null;
    let activeOpenAiMask = null;
    let maskCoverage = 0;
    let maskBounds = null;
    let maskNormalizedBounds = null;
    let maskSize = null;
    let effectiveEditMode = resolvedEditMode;
    // 结构化选区 + 非原生 bbox 通道：服务端按底图尺寸把归一化选区栅格化成遮罩，
    // 客户端不需要（也无法伪造）像素遮罩。
    let maskPayload = rawMask;
    if (structuredSelection && !structuredNativeBBox) {
      try {
        const derived = await buildEditSelectionMaskForSource(structuredSelection, maskSourceBase64);
        maskPayload = { base64: derived.mask.base64, mime: derived.mask.mime };
        logApiCall("[AI/EDIT/SELECTION/MASK]", {
          coverage: Number(derived.coverage.toFixed(4)),
          width: derived.width,
          height: derived.height,
          annotations: structuredSelection.annotations.length,
        });
      } catch (deriveErr) {
        logApiCall("[AI/EDIT/SELECTION/MASK_ERR]", { code: deriveErr?.code || "", error: deriveErr?.message || String(deriveErr) });
        return res.status(400).json({
          error: deriveErr?.message || "选区遮罩生成失败",
          code: deriveErr?.code || "edit_selection_mask_failed",
        });
      }
    }
    const parsedMask = resolvedEditMode === "brush" ? parseMaskPayload(maskPayload) : null;
    if (parsedMask) {
      try {
        // 结构化选区带 feather 时必须保留软边，否则二值化会把柔化全部吃掉
        const preserveSoftEdges = !!structuredSelection && Number(structuredSelection.feather) > 0;
        const normalized = await normalizeEditMask(parsedMask, maskSourceBase64, { preserveSoftEdges });
        if (!normalized.empty && normalized.mask) {
          activeMask = normalized.mask;
          activeOpenAiMask = normalized.openAiMask || normalized.mask;
          maskCoverage = Number(normalized.coverage || 0);
          maskBounds = normalized.bounds || null;
          maskNormalizedBounds = normalized.normalizedBounds || null;
          maskSize = normalized.width && normalized.height ? { width: normalized.width, height: normalized.height } : null;
          effectiveEditMode = "brush";
        } else {
          effectiveEditMode = "full";
          logApiCall("[AI/EDIT/MASK/EMPTY]", { requestedEditMode, coverage: normalized.coverage || 0 });
        }
      } catch (maskErr) {
        logApiCall("[AI/EDIT/MASK/NORM_ERR]", { error: maskErr?.message || String(maskErr) });
        effectiveEditMode = "full";
      }
    } else if (resolvedEditMode === "brush") {
      // brush requested but no mask payload -> full edit
      effectiveEditMode = "full";
    }
    if (resolvedEditMode !== "bbox") genPrompt = withLocalEditPrompt(genPrompt, !!activeMask);

    // auto 比例：优先从参考图原比例推断，其次从提示词解析
    let resolvedRatio = ratio && ratio !== 'auto' ? ratio : null;
    if (!resolvedRatio && images.length) {
      try {
        const buf = Buffer.from(images[0], 'base64');
        const meta = await sharp(buf).metadata();
        if (meta.width && meta.height) {
          const g = gcd(meta.width, meta.height);
          resolvedRatio = `${meta.width / g}:${meta.height / g}`;
        }
      } catch (e) {
        logApiCall("[AI/EDIT/RATIO_PARSE_ERR]", { error: e.message });
      }
    }
    if (!resolvedRatio && prompt) {
      const m = prompt.match(/(\d+)\s*[:：]\s*(\d+)/);
      if (m) resolvedRatio = `${m[1]}:${m[2]}`;
    }
    resolvedRatio = resolvedRatio || "1:1";

    if (freeCount > 0) {
      const idempotencyKey = String(req.body?.idempotencyKey || `ai-edit:${apiModel}:${req.user.id}:${Date.now()}`);
      const quota = consumeFreeQuota(DATA_DIR, userRecord, quotaBefore.workflowId, idempotencyKey, 1);
      if (quota.consumedCount > 0) {
        quotaReservation = {
          userId: req.user.id,
          workflowId: quotaBefore.workflowId,
          idempotencyKey,
          date: quota.date,
          count: quota.consumedCount,
        };
      } else {
        chargeCost = costPerCall;
      }
    }

    if (chargeCost > 0) {
      const billingModelId = resolveRoutedBillingModelId(apiModel, modelStore);
      const billingOperation = isUpscaleOperation ? "upscale_4k" : requestedEditMode === "bbox" ? "bbox-edit" : "ai-edit";
      const billingJobId = String(req.body?.idempotencyKey || `ai-edit:${req.user.id}:${crypto.randomUUID()}`);
      try {
        billingReservation = reserveBilling({
          dataDir: DATA_DIR,
          user: userRecord,
          userStore: adminUsers,
          jobId: billingJobId,
          request: {
            billingModelId,
            workflow: "image-to-image",
            operation: billingOperation,
            resolution: imageSize || resolution || resolutionKey,
            resolutionKey,
            quality: costBreakdown.quality || "default",
            count: 1,
            unitCost: chargeCost,
          },
        });
      } catch (billingError) {
        const currentUser = adminUsers.findById(req.user.id) || userRecord;
        const remaining = availableBillingCredits(currentUser);
        logApiCall("[AI/EDIT/FAIL/CREDIT]", { userId: req.user.id, needed: chargeCost, remaining, costBreakdown });
        return res.status(402).json({ error: "积分不足", code: "INSUFFICIENT_CREDITS", needed: chargeCost, remaining });
      }
    }

    // 遮罩通道由渠道协议决定，适用于所有声明了局部编辑能力的图片模型。
    const maskUpstreams = activeMask
      ? upstreams.filter(isOpenAiImageEditRoute)
      : [];
    const poyoUpstream = activeMask
      ? upstreams.find(candidate => String(candidate.adapterId || candidate.modelId || "") === "poyo-gpt-image2") || null
      : null;

    const editProviderPlan = requestedEditMode === "bbox" || (requestedEditMode === "brush" && wantsSeedreamEdit)
      ? [{ providerId: routeConfig?.providerId || `model:${apiModel}`, strategy: requestedEditMode === "bbox" ? "seedream-bbox" : "seedream-edit" }]
      : [
          ...(activeMask ? maskUpstreams.map(upstream => ({ providerId: upstream.providerId || "model-config", strategy: "openai-mask" })) : []),
          ...(poyoUpstream ? [{ providerId: poyoUpstream.providerId, strategy: "poyo-4o-mask" }] : []),
          ...upstreams.filter(upstream => !activeMask || !isOpenAiImageEditRoute(upstream)).map(upstream => ({ providerId: upstream.providerId || "model-config", strategy: isVelApiBananaEditRoute(upstream) ? activeMask ? "velapi-banana-local" : "velapi-banana-edit" : isOpenAiImageEditRoute(upstream) ? "openai-edit" : activeMask ? "prompt-mask-fallback" : "full-edit" })),
        ];
    const editJobState = ensureJob({
      userId: req.user.id,
      workflowId: "ai_edit",
      modelId: apiModel,
      idempotencyKey: req.body?.idempotencyKey || "",
      inputsHash: "",
      status: "running",
      requestSnapshot: {
        requestedModelId: String(requestedModelId || ""),
        resolvedModelId: apiModel,
        editMode: effectiveEditMode,
        operation: operation || "replace",
        ratio: resolvedRatio,
        resolution: imageSize || resolution || "",
        referenceCount: refImages.length,
        hasMask: !!activeMask,
        maskCoverage: activeMask ? Number(maskCoverage.toFixed(6)) : 0,
        maskBounds,
        maskNormalizedBounds,
        maskSize,
        providerPlan: editProviderPlan,
      },
    });
    editJob = editJobState.job;
    updateJob(editJob.jobId, {
      routePlan: editProviderPlan.map(item => item.providerId),
      providerPlan: editProviderPlan,
      providerStatus: "pending",
      billingReservationId: billingReservation?.id || "",
      costStatus: billingReservation ? "reserved" : "free",
      settlement: billingReservation?.totals || null,
    });
    const trackEditAttempt = (attempt = {}) => {
      const providerId = attempt.providerId || "model-config";
      if (attempt.status === "requesting") {
        updateJob(editJob.jobId, {
          status: "model_call",
          providerId,
          providerStatus: "requesting",
          adapterId: attempt.strategy || attempt.adapterId || "",
          submittedAt: attempt.attemptedAt || new Date().toISOString(),
        });
        return;
      }
      recordJobRouteAttempt(editJob.jobId, { ...attempt, providerId });
      updateJob(editJob.jobId, {
        providerId,
        providerStatus: attempt.status === "success" ? "completed" : "failed",
        adapterId: attempt.strategy || attempt.adapterId || "",
      });
    };

    logApiCall("[AI/EDIT]", {
      jobId: editJob.jobId,
      promptLen: genPrompt.length,
      images: images.length,
      tier,
      model: apiModel,
      ratio: resolvedRatio,
      costBreakdown,
      editMode: effectiveEditMode,
      hasMask: !!activeMask,
      maskCoverage: activeMask ? Number(maskCoverage.toFixed(4)) : 0,
      maskCandidates: maskUpstreams.length,
      poyo4o: !!poyoUpstream,
      ...(imageSize ? { imageSize } : {}),
    });

    let routedEdit;
    if (requestedEditMode === "bbox" || (requestedEditMode === "brush" && wantsSeedreamEdit)) {
      const providerId = routeConfig?.providerId || `model:${apiModel}`;
      const strategy = requestedEditMode === "bbox" ? "seedream-bbox" : "seedream-edit";
      trackEditAttempt({ status: "requesting", providerId, strategy, index: 0 });
      routedEdit = requestedEditMode === "bbox"
        ? await requestSeedreamBBoxEdit({
          upstream: routeConfig,
          prompt: genPrompt,
          size: imageSize || resolution || "2K",
          refImages,
        })
        : await requestSeedreamEdit({
            upstream: routeConfig,
            prompt: genPrompt,
            size: imageSize || resolution || "2K",
            refImages,
          });
      trackEditAttempt({
        status: routedEdit.url ? "success" : "failed",
        providerId: routedEdit.providerId || providerId,
        strategy,
        index: 0,
        errorCode: routedEdit.error?.code || "",
        error: routedEdit.error?.message || "",
      });
    } else {
      routedEdit = await requestAiEditCandidates({
          modelId: apiModel,
          upstreams,
          maskUpstreams,
          poyoUpstream,
          prompt: genPrompt,
          ratio: resolvedRatio,
          size: imageSize || resolution || "1024x1024",
          imageSize,
          refImages,
          mask: activeMask,
          openAiMask: activeOpenAiMask,
          userId: req.user?.id,
          onAttempt: trackEditAttempt,
          onFallback: (step, err) => {
            logApiCall("[AI/EDIT/FALLBACK]", {
              jobId: editJob.jobId,
              model: apiModel,
              strategy: step?.kind || "",
              failedProviderId: step?.upstream?.providerId || "model-config",
              error: String(err?.message || err || "").slice(0, 180),
            });
          },
        });
    }
    const imgUrl = routedEdit.url;
    if (!imgUrl) {
      if (quotaReservation?.count > 0) {
        releaseFreeQuota(DATA_DIR, quotaReservation.userId, quotaReservation.workflowId, quotaReservation.idempotencyKey, quotaReservation.date);
        quotaReservation = null;
      }
      if (billingReservation?.id) {
        releaseMediaBillingReservation({ userId: req.user.id, reservationId: billingReservation.id, reason: "ai-edit-provider-failed" });
        billingReservation = null;
      }
      logApiCall("[AI/EDIT/ERR]", {
        jobId: editJob.jobId,
        model: apiModel,
        strategy: routedEdit.strategy || "",
        error: String(routedEdit.error?.message || "all providers failed").slice(0, 300),
      });
      updateJob(editJob.jobId, {
        status: "failed",
        providerStatus: "failed",
        error: {
          code: routedEdit.error?.code || "AI_EDIT_FAILED",
          message: "AI 编辑供应商均不可用",
          technicalMessage: sanitizeRouteAttemptError(routedEdit.error?.message || "all providers failed", 360),
        },
      });
      return res.status(502).json({
        error: "编辑失败，请稍后重试",
        detail: requestedEditMode === "bbox" ? "既梦框选编辑渠道不可用" : activeMask ? "局部编辑渠道均不可用" : "所有 Banana 2 渠道均不可用",
        jobId: editJob.jobId,
      });
    }

    let finalUrl = imgUrl;
    try {
      let outputUrl = imgUrl;
      if (routedEdit.strategy === "velapi-banana-local" && activeMask?.base64) {
        const generated = await materializeImageToBase64(imgUrl);
        if (!generated?.base64) throw new Error("局部编辑结果未能读取，任务未结算");
        const [width, height] = resolveGenerationImageSize(imageSize || resolution || "1K", resolvedRatio).split("x").map(Number);
        const composed = await compositeLocalEdit(maskSourceBase64, generated.base64, activeMask.base64, { width, height });
        outputUrl = `data:image/png;base64,${composed.base64}`;
      }
      const stored = await persistResultImagesForUser(req.user.id, [{ url: outputUrl }]);
      if (!stored?.[0]?.stored || !stored?.[0]?.url) throw new Error("AI 编辑结果未完成持久化");
      finalUrl = stored[0].url;
      logApiCall("[CANVAS/STORE/EDIT]", { userId: String(req.user.id).slice(0, 8), stored: !!stored?.[0]?.stored });
    } catch (storeErr) {
      if (billingReservation?.id) {
        releaseMediaBillingReservation({ userId: req.user.id, reservationId: billingReservation.id, reason: "ai-edit-persist-failed" });
        billingReservation = null;
      }
      throw storeErr;
    }
    const chargeReason = isUpscaleOperation ? "4K 超分" : "AI 编辑图片";
    const billing = billingReservation?.id
      ? commitMediaBillingReservation({ userId: req.user.id, reservationId: billingReservation.id, modelId: apiModel, reason: chargeReason, taskId: editJob.jobId })
      : { totalCost: 0, remaining: availableBillingCredits(adminUsers.findById(req.user.id) || userRecord), settlement: { promoCredits: 0, monthlyCredits: 0, permanentCredits: 0, timesCardUses: 0 } };
    const actualCost = billing.totalCost;
    logApiCall("[AI/EDIT/OK]", { jobId: editJob.jobId, cost: actualCost, remaining: billing.remaining, settlement: billing.settlement, strategy: routedEdit.strategy || "", providerId: routedEdit.providerId || "", editMode: effectiveEditMode });
    updateJob(editJob.jobId, {
      status: "completed",
      providerId: routedEdit.providerId || "",
      providerStatus: "completed",
      adapterId: routedEdit.strategy || "",
      billingReservationId: billingReservation?.id || "",
      costStatus: actualCost > 0 ? "charged" : "free",
      cost: actualCost,
      settlement: billing.settlement,
      outputs: [{ index: 0, type: "image", url: finalUrl }],
      error: null,
      completedAt: new Date().toISOString(),
      recoveryMode: "none",
    });
    res.json({
      ok: true,
      jobId: editJob.jobId,
      data: [{ url: finalUrl }],
      imgUrl: finalUrl,
      cost: actualCost,
      remaining: billing.remaining,
      settlement: billing.settlement,
      usedFreeQuota: !!quotaReservation,
      modelId: apiModel,
      freeRemaining: Math.max(0, Number(quotaBefore?.remaining || 0) - (quotaReservation?.count || 0)),
      route: {
        strategy: routedEdit.strategy || (activeMask ? "mask" : "full-edit"),
        editMode: effectiveEditMode,
        hasMask: !!activeMask,
        providerId: routedEdit.providerId || "",
      },
    });
  } catch (e) {
    if (quotaReservation?.count > 0) {
      releaseFreeQuota(DATA_DIR, quotaReservation.userId, quotaReservation.workflowId, quotaReservation.idempotencyKey, quotaReservation.date);
      quotaReservation = null;
    }
    if (billingReservation?.id) {
      releaseMediaBillingReservation({ userId: req.user.id, reservationId: billingReservation.id, reason: "ai-edit-failed" });
      billingReservation = null;
    }
    if (editJob?.jobId) {
      updateJob(editJob.jobId, {
        status: "failed",
        providerStatus: "failed",
        error: {
          code: e?.code || "AI_EDIT_ERROR",
          message: "AI 编辑处理失败",
          technicalMessage: sanitizeRouteAttemptError(e?.message || e, 360),
        },
      });
    }
    logApiCall("[AI/EDIT/ERR]", { jobId: editJob?.jobId || "", error: e.message });
    res.status(500).json({ error: e.message, jobId: editJob?.jobId || null });
  }
});

// 管理员：用户管理
app.get("/api/admin/users", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const results = adminUsers.find(() => true, { decryptFields: ["email"] });
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 5));
    const total = results.length;
    const start = (page - 1) * limit;
    const pageResults = results.slice(start, start + limit);
    const billingSummaries = getUsersBillingSummaries(DATA_DIR, pageResults, adminUsers);
    const users = pageResults.map(u => {
      let inviterName = '', inviterEmail = '';
      if (u.invitedBy) {
        const inviter = results.find(x => x.id === u.invitedBy);
        if (inviter) {
          inviterName = inviter.name || '';
          inviterEmail = inviter.email || '';
        }
      }
      const effective = membershipSummary(u);
      return {
        id: u.id,
        email: u.email,
        name: u.name,
        roles: u.roles,
        credits: u.credits,
        billingOverview: billingSummaries[String(u.id)] || {
          promoCredits: 0,
          monthlyCredits: 0,
          timesCardUses: 0,
          permanentCredits: Number(u.credits || 0),
        },
        features: u.features || [],
        featureOverrides: u.featureOverrides || {},
        quotaBonus: u.quotaBonus || {},
        membership: u.membership || { tier: resolveMembershipTier(u), status: "active", expiresAt: null },
        effectiveMembership: effective,
        emailVerified: u.emailVerified,
        createdAt: u.createdAt,
        inviteCode: u.inviteCode || '',
        inviteCount: u.inviteCount || 0,
        inviteRewards: u.inviteRewards || 0,
        invitedBy: u.invitedBy || '',
        inviterName,
        inviterEmail,
      };
    });
    res.json({ users, total, page, limit, totalPages: Math.ceil(total / limit) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/users/:id/credits", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { id } = req.params;
    const { credits } = req.body;
    if (typeof credits !== "number") return res.status(400).json({ error: "credits must be a number" });
    const user = adminUsers.findById(id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "User not found" });
    adminUsers.update(id, { credits });
    // 记录管理员调整积分
    const diff = credits - (user.credits || 0);
    if (diff !== 0) {
    }
    res.json({ ok: true, credits });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/users/:id/roles", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { id } = req.params;
    const { roles } = req.body;
    if (!Array.isArray(roles)) return res.status(400).json({ error: "roles must be an array" });
    const user = adminUsers.findById(id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "User not found" });
    adminUsers.update(id, { roles });
    res.json({ ok: true, roles });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/users/:id/features", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { id } = req.params;
    const { features } = req.body;
    if (!Array.isArray(features)) return res.status(400).json({ error: "features must be an array" });
    const user = adminUsers.findById(id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "User not found" });
    adminUsers.update(id, { features });
    res.json({ ok: true, features });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete("/api/admin/users/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { id } = req.params;
    const user = adminUsers.findById(id, { decryptFields: ["email"] });
    if (!user) return res.status(404).json({ error: "User not found" });
    adminUsers.delete(id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 用户管理：修改密码、创建、导出、导入
app.post("/api/admin/users/:id/password", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body;
    if (!password || password.length < 6) return res.status(400).json({ error: "密码至少6位" });
    const user = adminUsers.findById(id);
    if (!user) return res.status(404).json({ error: "User not found" });
    const passwordHash = await bcrypt.hash(password, 12);
    adminUsers.update(id, { passwordHash });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/users", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { email, name, password, credits, roles, membership } = req.body;
    if (!email) return res.status(400).json({ error: "Missing email" });
    const existing = adminUsers.find(() => true, { decryptFields: ["email"] });
    if (existing.find(u => u.email === email)) return res.status(409).json({ error: "Email already exists" });
    const tempPwd = crypto.randomBytes(4).toString("hex");
    const passwordHash = password ? await bcrypt.hash(password, 12) : await bcrypt.hash(tempPwd, 12);
    const initialTier = membership?.tier === "member" ? "member" : "free";
    const membershipRoles = new Set(["free", "member", "silver", "gold", "diamond"]);
    const userRoles = Array.isArray(roles) ? roles.filter(r => !membershipRoles.has(String(r).toLowerCase())) : ["user"];
    if (initialTier !== "free") userRoles.push(initialTier);
    const user = adminUsers.insert({
      email, name: name || email.split("@")[0],
      passwordHash, roles: [...new Set(userRoles)],
      membership: { tier: initialTier, status: membership?.status || "active", expiresAt: membership?.expiresAt || null, createdAt: new Date().toISOString() },
      credits: typeof credits === "number" ? credits : 0,
      emailVerified: true,
      createdAt: new Date().toISOString()
    }, { encryptFields: ["email"] });
    res.json({ ok: true, user: { id: user.id, email, name: user.name, roles: user.roles, credits: user.credits, emailVerified: true, createdAt: user.createdAt } });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/admin/users/export", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const results = adminUsers.find(() => true, { decryptFields: ["email"] });
    res.json({ ok: true, users: results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/users/import", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const { users } = req.body;
    if (!Array.isArray(users)) return res.status(400).json({ error: "users must be an array" });
    let imported = 0;
    let skipped = 0;
    let passwordResetRequired = 0;
    const existing = adminUsers.find(() => true, { decryptFields: ["email"] });
    const existingEmails = new Set(existing.map(user => String(user.email || "").trim().toLowerCase()).filter(Boolean));
    const existingIds = new Set(existing.map(user => String(user.id || "")).filter(Boolean));
    for (const u of users) {
      const email = String(u?.email || "").trim().toLowerCase();
      if (!email || existingEmails.has(email)) { skipped++; continue; }
      const randomPwd = crypto.randomBytes(4).toString("hex");
      const hasPassword = Boolean(u.passwordHash || u.password);
      const passwordHash = u.passwordHash || await bcrypt.hash(u.password || randomPwd, 12);
      const sourceId = /^[0-9a-f]{8}-[0-9a-f-]{27,35}$/i.test(String(u.id || "")) && !existingIds.has(String(u.id)) ? String(u.id) : undefined;
      const needsReset = hasPassword ? false : u.passwordResetRequired !== false;
      const newUser = adminUsers.insert({
        ...(sourceId ? { id: sourceId } : {}),
        email, name: u.name || email.split("@")[0],
        passwordHash, roles: u.roles || ["user"],
        credits: typeof u.credits === "number" ? u.credits : 0,
        emailVerified: u.emailVerified !== false,
        createdAt: u.createdAt || new Date().toISOString(),
        inviteCode: String(u.inviteCode || "").slice(0, 32),
        inviteCount: Number(u.inviteCount || 0),
        inviteRewards: Number(u.inviteRewards || 0),
        lastCheckin: u.lastCheckin || null,
        checkinStreak: Number(u.checkinStreak || 0),
        features: u.features && typeof u.features === "object" ? u.features : {},
        passwordResetRequired: needsReset,
      }, { encryptFields: ["email"] });
      existingEmails.add(email);
      existingIds.add(newUser.id);
      if (needsReset) passwordResetRequired++;
      imported++;
    }
    res.json({ ok: true, imported, skipped, passwordResetRequired });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/admin/prompts", requireAuth, requireRole("admin"), (req, res) => {
  const prompts = loadJSON(PROMPTS_FILE, {});
  res.json({ ok: true, prompts });
});

const SELL_POINT_PROMPTS_FILE = join(DATA_DIR, "sell-point-prompts.json");
app.get("/api/admin/sell-point-prompts", requireAuth, (req, res) => {
  res.json({ ok: true, presets: loadJSON(SELL_POINT_PROMPTS_FILE, {}) });
});
app.post("/api/admin/sell-point-prompts", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { presets } = req.body;
    saveJSON(SELL_POINT_PROMPTS_FILE, presets);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// AI Prompt templates management (admin)
app.get("/api/admin/ai-prompt-templates", requireAuth, requireRole("admin"), (req, res) => {
  const templates = loadAiPromptTemplates();
  res.json({ ok: true, templates });
});

app.post("/api/admin/ai-prompt-templates", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { templates } = req.body;
    if (!templates) return res.status(400).json({ error: "Missing templates" });
    saveJSON(AI_PROMPTS_FILE, templates);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── 每日签到 ───
const getCheckinConfig = (user = {}) => {
  const benefits = getMembershipBenefits()
  const tier = resolveMembershipTier(user)
  return benefits.checkinByTier?.[tier] || benefits.checkinByTier?.free
}
const getCheckinDay = () => {
  const d = new Date(Date.now() - 6 * 60 * 60 * 1000)
  return d.toISOString().slice(0, 10)
}
const checkinIps = new Map()
setInterval(() => {
  const today = getCheckinDay()
  for (const key of checkinIps.keys()) {
    if (!key.endsWith("_" + today)) checkinIps.delete(key)
  }
}, 60 * 60 * 1000)
setInterval(() => {
  try { notifySchedulerTick() } catch (e) { console.error("[NOTIFY/TICK]", e.message) }
}, 5 * 60 * 1000)

app.get("/api/user/checkin", requireAuth, (req, res) => {
  const user = adminUsers.findById(req.user.id)
  if (!user) return res.status(404).json({ error: "用户不存在" })
  const day = getCheckinDay()
  res.json({ ok: true, checkedIn: user.lastCheckin === day, streak: user.checkinStreak || 0 })
})

app.post("/api/user/checkin", requireAuth, async (req, res) => {
  try {
    const day = getCheckinDay()
    const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.ip || req.connection.remoteAddress
    const ipKey = (ip + "_" + day).replace(/:/g, "-")
    if (checkinIps.has(ipKey)) {
      return res.status(429).json({ error: "该 IP 今天已签到" })
    }
    const user = adminUsers.findById(req.user.id)
    if (!user) return res.status(404).json({ error: "用户不存在" })
    if (user.lastCheckin === day) {
      return res.json({ ok: true, already: true, streak: user.checkinStreak || 0 })
    }
    // 计算连续天数
    const yesterday = new Date(Date.now() - 6 * 60 * 60 * 1000 - 86400000).toISOString().slice(0, 10)
    let streak = (user.lastCheckin === yesterday) ? (user.checkinStreak || 0) : 0
    const checkinConfig = getCheckinConfig(user)
    streak = (streak % checkinConfig.resetAfter) + 1
    // 计算奖励
    let awarded
    if (!user.lastCheckin) {
      // 首次签到奖励
      awarded = checkinConfig.firstReward
    } else if (streak === 7) {
      awarded = checkinConfig.day7 + checkinConfig.day7Bonus
    } else {
      awarded = Number(checkinConfig.base[streak - 1] ?? checkinConfig.base.at(-1) ?? 0)
    }
    const newCredits = (user.credits || 0) + awarded
    adminUsers.update(req.user.id, { credits: newCredits, lastCheckin: day, checkinStreak: streak })
    checkinIps.set(ipKey, true)
    recordTransaction(req.user.id, awarded, "daily_checkin", "每日签到奖励", { day, streak })
    res.json({ ok: true, awarded, total: newCredits, streak })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

// 管理员：读取签到配置
app.get("/api/admin/checkin-config", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, config: getMembershipBenefits().checkinByTier })
})

// 管理员：更新签到配置
app.post("/api/admin/checkin-config", requireAuth, requireRole("admin"), (req, res) => {
  const benefits = getMembershipBenefits()
  const incoming = req.body?.checkinByTier || req.body || {}
  benefits.checkinByTier = {
    free: { ...benefits.checkinByTier?.free, ...(incoming.free || {}) },
    member: { ...benefits.checkinByTier?.member, ...(incoming.member || {}) },
  }
  const saved = saveBenefits(DATA_DIR, benefits)
  res.json({ ok: true, config: saved.checkinByTier })
})

// ─── 邀请配置 ───
const INVITE_CONFIG_FILE = join(DATA_DIR, "collection-invite_config.json");
function loadInviteConfig() {
  return loadJSON(INVITE_CONFIG_FILE, { baseReward: 100, inviteeReward: 100, monthlyLimit: 50 });
}
function saveInviteConfig(cfg) {
  saveJSON(INVITE_CONFIG_FILE, cfg);
}

// ─── 平台风格配置 ───
const PLATFORM_STYLES_FILE = join(DATA_DIR, "platform-styles.json");

// 前台读取（无需登录）
app.get("/api/platform-styles", (req, res) => {
  const styles = loadJSON(PLATFORM_STYLES_FILE, {});
  res.json({ ok: true, styles });
});

app.get("/api/admin/platform-styles", requireAuth, requireRole("admin"), (req, res) => {
  const styles = loadJSON(PLATFORM_STYLES_FILE, {});
  res.json({ ok: true, styles });
});

app.post("/api/admin/platform-styles", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { styles } = req.body;
    if (!styles) return res.status(400).json({ error: "Missing styles" });
    saveJSON(PLATFORM_STYLES_FILE, styles);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const FEATURE_PRICING = {
  "text-to-image": { label: "文生图（每张）", credits: 15 },
  "image-to-image": { label: "图生图（每张）", credits: 25 },
  "layer-decompose": { label: "PSD拆分工具（每次）", credits: 60 },
  "ai-edit": { label: "AI编辑 banana基础（每次）", credits: 50 },
  "ai-edit-max": { label: "AI编辑 banana最高（每次）", credits: 200 },
  ...Object.fromEntries(CHAT_PRICING_TIERS.map((tier, index) => {
    const previousMax = CHAT_PRICING_TIERS[index - 1]?.max
    const range = index === 0 ? `≤${tier.max}` : `${previousMax}-${tier.max}`
    return [tier.feature, { label: `AI聊天 ${range}字（每轮）`, credits: tier.defaultCost }]
  })),
};

function buildPricingList(store = loadPricing()) {
  return Object.entries(FEATURE_PRICING).map(([feature, config]) => {
    const credits = Math.max(0, Number(store[feature] ?? config.credits) || 0);
    const tierCosts = { free: credits, silver: credits, gold: credits, diamond: credits };
    return { feature, label: config.label, credits, tierCosts, minTier: "free" };
  });
}

// 全局积分定价管理
app.get("/api/pricing", (req, res) => {
  res.json({ ok: true, pricing: buildPricingList(loadPricing()) });
});

app.post("/api/admin/pricing", requireAuth, requireRole("admin"), (req, res) => {
  res.status(410).json({ ok: false, error: "旧全局定价接口已移除，请使用资源工作区的显式定价模板", code: "LEGACY_PRICING_API_REMOVED" });
});

app.get("/api/admin/pricing", requireAuth, requireRole("admin"), (req, res) => {
  res.status(410).json({ ok: false, error: "旧全局定价接口已移除，请使用资源工作区的显式定价模板", code: "LEGACY_PRICING_API_REMOVED" });
});

// ������ Announcements ������
// ������ Save Image ������
const SAVED_DIR = join(DATA_DIR, "saved-images");
fs.mkdirSync(SAVED_DIR, { recursive: true });
app.post("/api/save-image", (req, res) => {
  const { filename, data } = req.body;
  if (!filename || !data) return res.status(400).json({ error: "Missing filename or data" });
  try {
    const b64 = data.replace(/^data:image\/\w+;base64,/, "");
    const buf = Buffer.from(b64, "base64");
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    fs.writeFileSync(join(SAVED_DIR, safeName), buf);
    res.json({ ok: true, path: "/data/saved-images/" + safeName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.use("/data/saved-images", express.static(SAVED_DIR));

// ─── 案例图片（本地存储，cases 路由写入） ───
const CASES_IMAGES_DIR = join(DATA_DIR, "cases-images");
fs.mkdirSync(CASES_IMAGES_DIR, { recursive: true });
app.use("/data/cases", express.static(CASES_IMAGES_DIR, { setHeaders: (res) => { res.setHeader("Cache-Control", "public, max-age=86400"); } }));

// ─── 图层分解 API ───
const SEGMENT_TEMP_DIR = join(DATA_DIR, "temp-segment");
fs.mkdirSync(SEGMENT_TEMP_DIR, { recursive: true });
const SEGMENT_DL_DIR = join(DATA_DIR, "segment-dl");
fs.mkdirSync(SEGMENT_DL_DIR, { recursive: true });

// 每层对应的去底模式
const LAYER_BG_MODES = {
  '背景纹理': 'none',
  'background': 'none',
  '商品主图': 'corner',
  'product': 'corner',
  '标题文字': 'white-preserve',
  'title': 'white-preserve',
  '功能卖点': 'white-preserve',
  'features': 'white-preserve',
};

// 每层的默认命名
const LAYER_NAMES = ['背景纹理', '商品主图', '标题文字', '功能卖点'];

function resolveMaskSize(maskSize, imageWidth, imageHeight) {
  if (!Array.isArray(maskSize) || maskSize.length < 2) {
    return { width: imageWidth, height: imageHeight, order: "image" };
  }

  const first = Number(maskSize[0]);
  const second = Number(maskSize[1]);
  if (!Number.isFinite(first) || !Number.isFinite(second)) {
    return { width: imageWidth, height: imageHeight, order: "image" };
  }

  // COCO/SAM convention is [height, width]. Some wrappers return [width, height].
  if (first === imageHeight && second === imageWidth) {
    return { width: second, height: first, order: "height,width" };
  }
  if (first === imageWidth && second === imageHeight) {
    return { width: first, height: second, order: "width,height" };
  }

  return { width: second, height: first, order: "height,width" };
}

function clampBbox(bbox, imageWidth, imageHeight) {
  if (!Array.isArray(bbox) || bbox.length < 4) {
    return [0, 0, imageWidth, imageHeight];
  }

  let [x1, y1, x2, y2] = bbox.map((v) => Math.round(Number(v)));
  x1 = Math.max(0, Math.min(imageWidth - 1, x1));
  y1 = Math.max(0, Math.min(imageHeight - 1, y1));
  x2 = Math.max(x1 + 1, Math.min(imageWidth, x2));
  y2 = Math.max(y1 + 1, Math.min(imageHeight, y2));
  return [x1, y1, x2, y2];
}

function bboxArea(bb) {
  if (!Array.isArray(bb) || bb.length < 4) return 0;
  const [x1, y1, x2, y2] = bb.map(Number);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

function bboxIou(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4) return 0;
  const ax1 = Number(a[0]), ay1 = Number(a[1]), ax2 = Number(a[2]), ay2 = Number(a[3]);
  const bx1 = Number(b[0]), by1 = Number(b[1]), bx2 = Number(b[2]), by2 = Number(b[3]);
  const ix1 = Math.max(ax1, bx1), iy1 = Math.max(ay1, by1);
  const ix2 = Math.min(ax2, bx2), iy2 = Math.min(ay2, by2);
  const iw = Math.max(0, ix2 - ix1), ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const ua = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1) + Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1) - inter;
  return ua > 0 ? inter / ua : 0;
}

function unionBbox(a, b) {
  if (!Array.isArray(a)) return b;
  if (!Array.isArray(b)) return a;
  return [
    Math.min(Number(a[0]), Number(b[0])),
    Math.min(Number(a[1]), Number(b[1])),
    Math.max(Number(a[2]), Number(b[2])),
    Math.max(Number(a[3]), Number(b[3])),
  ];
}

function orMasks(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const n = Math.min(a.length, b.length);
  const out = Buffer.alloc ? Buffer.alloc(n) : new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (a[i] || b[i]) ? 1 : 0;
  return out;
}

/** 零件词：whole 模式丢弃，避免 ear/nose 级结果 */
const SAM3_PART_TAG_RE = /^(ear|ears|nose|eye|eyes|mouth|paw|paws|tail|leg|legs|arm|arms|hand|hands|foot|feet|finger|button|buttons|icon|icons|bezel|frame|hinge|screw|wire|cable|shadow|reflection|highlight)$/i;

/**
 * whole 模式：滤小碎片 + 同 tag 高 IoU 合并，减少「扣了但不是完整个体」
 */
function mergeSam3SegmentsWhole(segments, imageW, imageH, opts = {}) {
  const minAreaRatio = Number(opts.minAreaRatio) || 0.012;
  const iouThresh = Number(opts.iouThresh) || 0.18;
  const maxOut = Math.min(12, Math.max(1, Number(opts.maxInstances) || 8));
  const imgArea = Math.max(1, imageW * imageH);
  const minArea = imgArea * minAreaRatio;

  let list = (segments || []).filter((s) => {
    const tag = String(s._tag || "").trim();
    if (tag && SAM3_PART_TAG_RE.test(tag)) return false;
    const bb = clampBbox(s.bbox, imageW, imageH);
    s.bbox = bb;
    return bboxArea(bb) >= minArea;
  });

  // 按 tag 分组合并
  const byTag = new Map();
  for (const s of list) {
    const key = String(s._tag || s.label || "obj").toLowerCase();
    if (!byTag.has(key)) byTag.set(key, []);
    byTag.get(key).push(s);
  }

  const merged = [];
  for (const [, group] of byTag) {
    group.sort((a, b) => bboxArea(b.bbox) - bboxArea(a.bbox));
    const clusters = [];
    for (const s of group) {
      let hit = null;
      for (const c of clusters) {
        if (bboxIou(c.bbox, s.bbox) >= iouThresh) {
          hit = c;
          break;
        }
      }
      if (!hit) {
        clusters.push({
          ...s,
          bbox: s.bbox.slice(),
          fullMask: s.fullMask || null,
          rawMask: s.rawMask || null,
          maskOk: !!s.maskOk,
          label: s.label,
          _tag: s._tag,
          origBuffer: s.origBuffer,
        });
      } else {
        hit.bbox = unionBbox(hit.bbox, s.bbox);
        if (s.fullMask) hit.fullMask = orMasks(hit.fullMask, s.fullMask);
        if (s.maskOk) hit.maskOk = true;
        if (s.rawMask && !hit.rawMask) hit.rawMask = s.rawMask;
      }
    }
    for (const c of clusters) {
      c.bbox = clampBbox(c.bbox, imageW, imageH);
      // 合并后优先 bbox 抠完整外接区域（mask 或框），更接近「整只」
      merged.push(c);
    }
  }

  merged.sort((a, b) => bboxArea(b.bbox) - bboxArea(a.bbox));

  // 包含合并：小块中心落在大块内（耳机在盒内）→ 并入父实例，避免「盒体挖空」
  const parents = merged.slice();
  const drop = new Set();
  for (let i = 0; i < parents.length; i++) {
    if (drop.has(i)) continue;
    const A = parents[i];
    const abb = A.bbox;
    const acx = (Number(abb[0]) + Number(abb[2])) / 2;
    const acy = (Number(abb[1]) + Number(abb[3])) / 2;
    const aArea = bboxArea(abb);
    for (let j = 0; j < parents.length; j++) {
      if (i === j || drop.has(j)) continue;
      const B = parents[j];
      const bbb = B.bbox;
      const bArea = bboxArea(bbb);
      if (bArea < aArea * 1.05) continue; // B 需明显更大才当父
      const [bx1, by1, bx2, by2] = bbb.map(Number);
      const inside = acx >= bx1 && acx <= bx2 && acy >= by1 && acy <= by2;
      const iou = bboxIou(abb, bbb);
      // 中心在父框内，或高度重叠
      if (inside || iou >= 0.35) {
        B.bbox = unionBbox(B.bbox, A.bbox);
        if (A.fullMask) B.fullMask = orMasks(B.fullMask, A.fullMask);
        if (A.maskOk) B.maskOk = true;
        drop.add(i);
        break;
      }
    }
  }
  const afterContain = parents.filter((_, idx) => !drop.has(idx));
  afterContain.sort((a, b) => bboxArea(b.bbox) - bboxArea(a.bbox));
  return afterContain.slice(0, maxOut);
}

function buildSoftMaskAlpha(maskCrop, width, height) {
  const alpha = Buffer.alloc(width * height);

  const at = (x, y) => maskCrop[y * width + x] ? 1 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (maskCrop[i]) {
        let neighborCount = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
              neighborCount += at(nx, ny);
            }
          }
        }

        alpha[i] = neighborCount >= 8 ? 255 : 224;
      } else {
        alpha[i] = 0;
      }
    }
  }

  return alpha;
}

/**
 * Parse GPT / free-text into multiple SAM3 tags (one API call per tag).
 * Object [1]: bottle ... / Object [2]: cap ... → ["bottle","cap"]
 */
function extractSam3TagsFromText(prompt) {
  const source = String(prompt || "").trim();
  if (!source) return [];
  const stripLeadingVisualModifier = (value) => {
    const modifiers = new Set([
      "black", "white", "gray", "grey", "red", "pink", "orange", "yellow",
      "green", "blue", "purple", "brown", "silver", "gold", "golden",
      "transparent", "dark", "light", "pale", "bright",
    ]);
    const words = value.split(/\s+/).filter(Boolean);
    while (words.length > 1 && modifiers.has(words[0].toLowerCase())) words.shift();
    return words.join(" ");
  };
  const out = [];
  const seen = new Set();
  const pushTag = (raw) => {
    let t = String(raw || "").replace(/^[\s`'"\-*•·]+/, "").replace(/[\s`'"]+$/, "").replace(/\s+/g, " ").trim();
    if (!t) return;
    // SAM3 prompt: English only — reject CJK / non-latin
    if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t)) return;
    const m = t.match(/^([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*){0,2})\b/i);
    if (!m) return;
    t = stripLeadingVisualModifier(m[1].trim());
    if (!t || t.length > 48) return;
    if (!/^[a-z][a-z0-9\s-]*$/i.test(t)) return;
    if (/^(object|segment|divide|split|layer|background|name|tags?)$/i.test(t)) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  const blocks = source.split(/(?=^\s*object\s*(?:\[\s*)?\d+)/im);
  let found = false;
  for (const block of blocks) {
    const head = block.match(/^\s*object\s*(?:\[\s*)?(\d+)(?:\s*\])?\s*[:：]?\s*([\s\S]*)$/i);
    if (!head) continue;
    found = true;
    const body = String(head[2] || "").trim();
    const firstLine = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || body;
    const firstTerm = firstLine.split(/[,，;；\/|]+/)[0] || firstLine.split(/\s+/)[0];
    pushTag(firstTerm || firstLine);
  }
  if (found && out.length) return out.slice(0, 12);
  for (const part of source.split(/[\r\n,，;；]+/)) {
    pushTag(part);
    if (out.length >= 12) break;
  }
  return out.slice(0, 12);
}

function formatSam3Prompt(prompt) {
  const fallback = [
    "product",
    "main object",
    "foreground",
    "body",
    "part",
    "blade",
    "switch",
    "light",
    "strap",
    "text",
    "logo",
    "background",
  ];
  const tags = extractSam3TagsFromText(prompt);
  if (tags.length) return tags.join("\n");
  return fallback.join("\n");
}

function formatSam3PromptLegacy(prompt) {
  const fallback = [
    "product",
    "main object",
    "foreground",
    "body",
    "part",
    "blade",
    "switch",
    "light",
    "strap",
    "text",
    "logo",
    "background",
  ];

  const source = String(prompt || "").trim();
  if (!source) return fallback.join("\n");

  const stripLeadingVisualModifier = (value) => {
    const modifiers = new Set([
      "black", "white", "gray", "grey", "red", "pink", "orange", "yellow",
      "green", "blue", "purple", "brown", "silver", "gold", "golden",
      "transparent", "dark", "light", "pale", "bright",
    ]);
    const words = value.split(/\s+/).filter(Boolean);
    while (words.length > 1 && modifiers.has(words[0].toLowerCase())) {
      words.shift();
    }
    return words.join(" ");
  };

  const objectLines = source.split(/\r?\n/);
  let insideFirstObject = false;
  for (const rawLine of objectLines) {
    let line = rawLine.trim()
      .replace(/^[\s`'"\-*•]+/, "")
      .replace(/[\s`'"]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;

    const objectMatch = line.match(/^object\s*(?:\[\s*)?\d+(?:\s*\])?\s*[:：]?\s*(.*)$/i);
    if (objectMatch) {
      if (insideFirstObject) break;
      insideFirstObject = true;
      line = objectMatch[1].trim();
      if (!line) continue;
    } else if (!insideFirstObject && /^object\s*(?:\[\s*)?\d+/i.test(line)) {
      continue;
    }

    if (insideFirstObject) {
      if (/^object\s*(?:\[\s*)?\d+/i.test(line)) break;
      if (/^(segment|divide|split|separate|analy[sz]e)\b/i.test(line)) continue;
      const firstShortLabel = line.match(/^([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*){0,2})\b/i)?.[1]?.trim();
      const normalizedLabel = firstShortLabel ? stripLeadingVisualModifier(firstShortLabel) : "";
      if (normalizedLabel && normalizedLabel.length <= 48) return normalizedLabel;
      if (line.length <= 48) return stripLeadingVisualModifier(line);
    }
  }

  const lines = [];
  const pushShortLine = (value) => {
    let cleaned = value.trim()
      .replace(/^[\s`'"\-*•]+/, "")
      .replace(/^layer\s*\d+\s*[:：.\)-]*/i, "")
      .replace(/^(name|tags?)\s*[:：-]*/i, "")
      .replace(/^\d+[\).、:\s-]+/, "")
      .replace(/\s+/g, " ")
      .trim();

    const colonIndex = cleaned.search(/[:：]/);
    if (colonIndex >= 0 && colonIndex < 36) {
      cleaned = cleaned.slice(0, colonIndex).trim();
    }

    if (!cleaned) return;
    if (/^object\s*\d+\s*$/i.test(cleaned)) return;
    if (/^(segment|divide|split|separate|analy[sz]e)\b/i.test(cleaned)) return;

    const words = cleaned.split(" ");
    let current = "";
    for (const word of words) {
      if (word.length > 60) {
        if (current) {
          lines.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += 60) {
          lines.push(word.slice(i, i + 60));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length > 60 && current) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  };

  for (const rawLine of source.split(/\r?\n/)) {
    for (const part of rawLine.split(/[;；。.!?？]+/)) {
      pushShortLine(part);
    }
  }

  const uniqueLines = [];
  const seen = new Set();
  for (const line of lines.length ? lines : fallback) {
    const key = String(line).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueLines.push(line);
  }

  return uniqueLines.slice(0, 30).join("\n");
}

function safeSegmentFileName(index, layerName) {
  const rawName = String(layerName || `layer ${index}`).trim();
  const hash = crypto.createHash("sha1").update(rawName).digest("hex").slice(0, 8);
  const safeName = rawName
    .replace(/[\/:*?"<>|\\]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^\w\u4e00-\u9fa5.-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "layer";
  return `layer_${index}_${safeName}_${hash}.png`;
}

async function placeSam3CropOnCanvas({ sourceBuffer, mask, bbox, canvasW, canvasH }) {
  const [x1, y1, x2, y2] = clampBbox(bbox, canvasW, canvasH);
  const cropW = Math.max(1, x2 - x1);
  const cropH = Math.max(1, y2 - y1);
  const croppedBuf = await sharp(sourceBuffer)
    .extract({ left: x1, top: y1, width: cropW, height: cropH })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = croppedBuf;
  const rgbaData = Buffer.alloc(cropW * cropH * 4);
  const alphaData = mask ? buildSoftMaskAlpha(cropMask(mask, bbox), cropW, cropH) : null;
  for (let p = 0; p < cropW * cropH; p++) {
    const srcIdx = p * info.channels;
    rgbaData[p * 4] = data[srcIdx];
    rgbaData[p * 4 + 1] = data[srcIdx + 1];
    rgbaData[p * 4 + 2] = data[srcIdx + 2];
    rgbaData[p * 4 + 3] = alphaData ? alphaData[p] : data[srcIdx + 3];
  }

  const cropLayer = await sharp(rgbaData, {
    raw: { width: cropW, height: cropH, channels: 4 },
  }).png().toBuffer();

  // SAM3 detection gives a bbox, but layer outputs must remain canvas-aligned.
  // Cropped object PNGs make previews look wrong and place PSD layers at 0,0.
  return sharp({
    create: {
      width: canvasW,
      height: canvasH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: cropLayer, left: x1, top: y1 }])
    .png()
    .toBuffer();
}

async function normalizeQwenLayerToCanvas(layerBuf, canvasW, canvasH) {
  const before = await sharp(layerBuf).metadata();
  const layerW = before.width || canvasW;
  const layerH = before.height || canvasH;
  if (layerW === canvasW && layerH === canvasH) {
    return {
      buffer: layerBuf,
      changed: false,
      before: `${layerW}x${layerH}`,
      after: `${canvasW}x${canvasH}`,
      mode: "none",
    };
  }

  const canvasRatio = canvasW / canvasH;
  const layerRatio = layerW / layerH;
  const ratioDelta = Math.abs(layerRatio - canvasRatio) / canvasRatio;
  const mode = ratioDelta <= 0.02 ? "resize-fill" : "contain-pad";
  const resized = await sharp(layerBuf)
    .resize({
      width: canvasW,
      height: canvasH,
      fit: ratioDelta <= 0.02 ? "fill" : "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  return {
    buffer: resized,
    changed: true,
    before: `${layerW}x${layerH}`,
    after: `${canvasW}x${canvasH}`,
    mode,
  };
}

function isSam3SegmentModel(modelId, modelConfig = {}) {
  const endpoint = String(modelConfig.api?.endpoint || modelConfig.endpoint || "").toLowerCase();
  const modelName = String(modelConfig.api?.model || modelConfig.name || modelId || "").toLowerCase();
  if (endpoint.includes("/images/layers")) return false;
  return (
    endpoint.includes("object-detection") ||
    endpoint.includes("segmentation") ||
    /\bsam\d*\b/.test(modelName) ||
    String(modelId || "").toLowerCase().includes("sam")
  );
}

function runSam3PythonPostprocess({ imageBuffer, layers, outputDir }) {
  if (process.env.SAM3_POSTPROCESS_ENABLED !== "true") return Promise.resolve(null);

  const pythonBin = process.env.SAM3_POSTPROCESS_PYTHON || "python3";
  const scriptPath = join(__dirname, "scripts", "sam3_postprocess.py");
  const workDir = join(outputDir, "python-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(workDir, { recursive: true });

  const imagePath = join(workDir, "input.png");
  const manifestPath = join(workDir, "manifest.json");
  fs.writeFileSync(imagePath, imageBuffer);

  const manifest = {
    image: imagePath,
    output_dir: workDir,
    feather: Number(process.env.SAM3_POSTPROCESS_FEATHER || 0.6),
    layers: layers
      .map((layer, index) => ({
        source_index: index,
        label: layer.label || `对象 ${index + 1}`,
        bbox: layer.bbox,
        mask: layer.rawMask || null,
      }))
      .filter((layer) => layer.mask),
  };

  if (manifest.layers.length === 0) return Promise.resolve(null);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  return new Promise((resolve) => {
    const child = spawn(pythonBin, [scriptPath, "--manifest", manifestPath], { windowsHide: true });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (err) => resolve({ ok: false, error: err.message }));
    child.on("close", (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: stderr || stdout || `python exited ${code}` });
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        if (!parsed.ok) {
          resolve(parsed);
          return;
        }
        resolve({
          ok: true,
          layers: (parsed.layers || []).map((layer) => ({
            ...layer,
            buffer: fs.readFileSync(layer.path),
          })),
        });
      } catch (err) {
        resolve({
          ok: false,
          error: err.message,
          stdout: stdout.substring(0, 500),
          stderr: stderr.substring(0, 500),
        });
      }
    });
  });
}
/** Recognize bilingual object labels using the current image-understanding route. */
app.post("/api/gpt-semantic", requireAuth, keyAuth, maintenanceGuard("model_call"), segmentUpload.single("image"), async (req, res) => {
  try {
    let mediaUrl = "";
    const canvasAssetId = String(req.body?.canvasAssetId || "").trim();
    if (canvasAssetId) {
      const asset = getCanvasImage(canvasAssetId);
      if (!asset) return res.status(400).json({ error: "画布图片不存在或已过期" });
      if (String(asset.userId) !== String(req.user?.id)) return res.status(403).json({ error: "无权使用该画布图片" });
      if (!String(asset.mime || "").startsWith("image/")) return res.status(400).json({ error: "请选择图片进行识别" });
      mediaUrl = "/api/canvas/images/" + encodeURIComponent(canvasAssetId);
    } else if (req.file) {
      const mime = detectImageMime(req.file.buffer) || String(req.file.mimetype || "").toLowerCase();
      if (!mime.startsWith("image/")) return res.status(400).json({ error: "请选择图片进行识别" });
      mediaUrl = "data:" + mime + ";base64," + req.file.buffer.toString("base64");
    } else {
      return res.status(400).json({ error: "请上传图片或选择画布图片" });
    }
    // Keep the recognition prompt and billing shape server-owned.
    req.body = { mediaType: "image", mediaUrl, prompt: SEMANTIC_LABEL_PROMPT, count: 1, idempotencyKey: req.body?.idempotencyKey };
    return handleMediaDescription(req, res, { semanticLabels: true });
  } catch (error) {
    console.warn("[SEMANTIC/FAILED]", { code: error?.code || "SEMANTIC_REQUEST_FAILED" });
    return res.status(502).json({ error: "标签识别失败，请稍后重试" });
  }
});
/**
 * POST /api/segment-image
 * 上传图片 → GPT 语义分析 → Qwen 拆层 / SAM3 语义切割 → 去底 → PSD/ZIP → 返回
 *
 * Canvas 透明抠图复用本路由：传入 `canvasAssetId`（并带 `persistMatting=true`）
 * 时，源图从画布资产读取而非 multipart 上传，SAM3 处理、RLE mask、alpha PNG、
 * 计费与任务日志全部沿用既有实现；每层 alpha PNG 会写回画布资产并在响应里
 * 返回 `layer.assetId`，供前端以 overrideAssetId 创建新媒体节点。
 */
async function segmentImageRoute(req, res) {
  const _trace = startTrace("segment-" + Date.now(), req);
  req._trace = _trace;
  addStage(_trace, "segment 接收", 0, "ok");
  let segmentJob = null;

  try {
    // ── 1. 解析参数 ──
    // Canvas matting: load the source from a user-owned canvas image instead of
    // a multipart upload. Everything downstream (model resolution, billing,
    // SAM3 loop, RLE masks, alpha PNG, run logs) is reused unchanged.
    const canvasAssetId = String(req.body?.canvasAssetId || "").trim();
    if (canvasAssetId && !req.file) {
      const asset = getCanvasImage(canvasAssetId);
      if (!asset) {
        finishTrace(_trace, "error");
        return res.status(400).json({ error: "画布图片不存在或已过期", code: "MATTING_ASSET_MISSING" });
      }
      if (String(asset.userId) !== String(req.user?.id)) {
        finishTrace(_trace, "error");
        return res.status(403).json({ error: "无权使用该画布图片", code: "MATTING_ASSET_FORBIDDEN" });
      }
      const bytes = await readCanvasImageBytes(asset);
      if (!bytes || !Buffer.isBuffer(bytes) || !bytes.length) {
        finishTrace(_trace, "error");
        return res.status(400).json({ error: "无法读取画布图片", code: "MATTING_ASSET_READ_FAILED" });
      }
      const detectedMime = detectImageMime(bytes) || String(asset.mime || "").toLowerCase() || "image/png";
      // source-rect 结果：先把图集按矩形裁剪出对象区域，再送入 SAM3。
      const rectInput = req.body?.canvasRect && typeof req.body.canvasRect === "object" ? req.body.canvasRect : null;
      let finalBytes = bytes;
      if (rectInput) {
        const rect = {
          x: Number(rectInput.x),
          y: Number(rectInput.y),
          width: Number(rectInput.width || rectInput.w),
          height: Number(rectInput.height || rectInput.h),
        };
        if ([rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0) {
          try {
            const cropped = await sharp(bytes).extract({
              left: Math.max(0, Math.round(rect.x)),
              top: Math.max(0, Math.round(rect.y)),
              width: Math.max(1, Math.round(rect.width)),
              height: Math.max(1, Math.round(rect.height)),
            }).png().toBuffer();
            if (cropped && cropped.length) finalBytes = cropped;
          } catch (rectErr) {
            logApiCall("[SEGMENT/MATTING/RECT/ERR]", { error: rectErr?.message || String(rectErr) });
          }
        }
      }
      req.file = {
        buffer: finalBytes,
        mimetype: detectedMime,
        size: finalBytes.length,
        originalname: asset.name || "matting.png",
        _canvasAssetId: canvasAssetId,
      };
    }

    if (!req.file) {
      finishTrace(_trace, "error");
      return res.status(400).json({ error: "请上传图片" });
    }

    let modelId = req.body.modelId || 'qwen-image-layered';
    applyGenerationParamAdapter(req, modelId);

    // 提前检测是否为 SAM3（层数/分辨率策略不同）；前端可传 sam3 别名
    let segModelPre = modelStore[modelId];
    let isSam3 = isSam3SegmentModel(modelId, segModelPre);
    let isDiff = isDiffSegmentModel(modelId, segModelPre);
    if ((!segModelPre || segModelPre.role !== 'segment') && (isSam3 || /sam/i.test(String(modelId || '')))) {
      const hit0 = Object.entries(modelStore || {}).find(([id, m]) => m && m.role === 'segment' && m.active !== false && isSam3SegmentModel(id, m));
      if (hit0) {
        modelId = hit0[0];
        segModelPre = hit0[1];
        isSam3 = true;
        logApiCall('[SEGMENT/MODEL-ALIAS-EARLY]', { to: modelId });
      } else {
        isSam3 = true; // keep SAM path; later stage may still fail with clear message
      }
    }

    // Qwen 单次最多 4 层；SAM3 对象路仍允许到 8
    const layerCap = isSam3 ? 8 : 4;
    const layers = Math.min(layerCap, Math.max(2, parseInt(req.body.layers) || 4));
    const steps = Math.min(100, Math.max(10, parseInt(req.body.steps) || 50));
    const cfg = Math.min(20, Math.max(1, parseFloat(req.body.cfg) || 10));
    const seed = parseInt(req.body.seed) || 0;
    const semantic = req.body.semantic || '';
    const skipGpt = req.body.skipGpt === 'true' || req.body.skipGpt === true;
    const autoSemantic = req.body.autoSemantic === 'true' || req.body.autoSemantic === true;
    // SAM: fine=零件级 | whole=完整个体（默认）
    const samMode = String(req.body.mode || 'whole').toLowerCase() === 'fine' ? 'fine' : 'whole';

    const toErrMsg = (x) => {
      if (x == null || x === '') return '';
      if (typeof x === 'string') return x;
      if (typeof x === 'number' || typeof x === 'boolean') return String(x);
      if (typeof x === 'object') {
        if (typeof x.message === 'string' && x.message) return x.message;
        if (typeof x.error === 'string' && x.error) return x.error;
        try { return JSON.stringify(x).slice(0, 300); } catch { return 'error'; }
      }
      return String(x);
    };

    // Zod 参数校验
    try {
      const { z } = await import("zod");
      const SegmentSchema = z.object({
        layers: z.coerce.number().int().min(2).max(layerCap).default(4),
        steps: z.coerce.number().int().min(10).max(100).default(50),
        cfg: z.coerce.number().min(1).max(20).default(10),
        seed: z.coerce.number().int().default(0),
        semantic: z.string().max(2000).default(''),
        skipGpt: z.string().optional().default('false'),
        autoSemantic: z.string().optional().default('false'),
        modelId: z.string().default('qwen-image-layered'),
      }).passthrough();
      SegmentSchema.parse(req.body);
    } catch (zodErr) {
      finishTrace(_trace, "error");
      const details = zodErr.errors || zodErr.message;
      return res.status(400).json({
        error: "参数验证失败",
        message: toErrMsg(details) || "参数验证失败",
        detail: toErrMsg(details) || "参数验证失败",
        details,
      });
    }

    // ── 2. 缩放：Qwen 最长边 1024；SAM3 最长边 2048（后续仍会 JPEG 压缩） ──
    addStage(_trace, "缩放图片", 1, "ok");
    const imgBuffer = req.file.buffer;
    const maxSide = isSam3 ? 2048 : 1024;
    const resized = await sharp(imgBuffer)
      .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();

    const meta = await sharp(resized).metadata();
    const canvasW = meta.width;
    const canvasH = meta.height;

    logApiCall("[SEGMENT/START]", {
      userId: req.user.id,
      imageSize: `${canvasW}x${canvasH}`,
      params: { layers, steps, cfg, seed, skipGpt, modelId },
    });

    const segmentInputsHash = hashObject({
      image: crypto.createHash("sha256").update(imgBuffer).digest("hex"),
      modelId, layers, steps, cfg, seed, semantic,
      tags: req.body.tags || "",
    });
    const segmentJobState = ensureJob({
      userId: req.user.id,
      workflowId: "layer_decompose",
      modelId,
      idempotencyKey: req.body.idempotencyKey || req.body._taskId || "",
      inputsHash: segmentInputsHash,
      status: "running",
      requestSnapshot: { layers, steps, cfg, seed, skipGpt, autoSemantic, modelId },
    });
    segmentJob = segmentJobState.job;
    if (segmentJobState.reused) {
      return res.status(segmentJob.status === "completed" ? 200 : 202).json({ ok: segmentJob.status === "completed", reused: true, job: publicJob(segmentJob) });
    }
    const failSegmentJob = (code, message, meta = {}) => {
      if (segmentJob) updateJob(segmentJob.jobId, { status: "failed", error: { code, message, ...meta } });
    };

    // ── 3. 积分预检查 ──
    addStage(_trace, "积分预检查", 2, "ok");
    const userRecord = adminUsers.findById(req.user.id);
    if (!userRecord) {
      finishTrace(_trace, "error");
      failSegmentJob("USER_NOT_FOUND", "用户不存在");
      return res.status(401).json({ error: "用户不存在" });
    }
    const segmentAccess = enforceModelAccess(req, res, modelId);
    if (!segmentAccess) {
      finishTrace(_trace, "error");
      failSegmentJob("MEMBERSHIP_ACCESS_DENIED", "会员权限不足");
      return;
    }
    const uploadMb = req.file.size / (1024 * 1024);
    if (uploadMb > segmentAccess.membership.maxUploadMb) {
      finishTrace(_trace, "error");
      failSegmentJob("UPLOAD_LIMIT_EXCEEDED", "图片超过会员上传上限");
      return res.status(413).json({ error: `当前会员单图最大 ${segmentAccess.membership.maxUploadMb}MB`, code: "UPLOAD_LIMIT_EXCEEDED", maxUploadMb: segmentAccess.membership.maxUploadMb });
    }

    const gptCost = (skipGpt && !autoSemantic) ? 0 : getCost("gpt-vision");
    const segmentWorkflowId = isDiff ? "diff_layers" : isSam3 ? "sam3_segment" : "qwen_layer";
    const quotaBefore = getQuotaSnapshot(DATA_DIR, userRecord, segmentWorkflowId);
    const rawSegmentCost = getTieredCost(modelId, resolveMembershipTier(userRecord), req.body?.resolution || "");
    const segmentFree = quotaBefore.remaining > 0;
    const segmentCost = segmentFree ? 0 : rawSegmentCost;
    const totalCost = gptCost + segmentCost;
    const userCredits = userRecord.credits || 0;

    if (userCredits < totalCost) {
      logApiCall("[SEGMENT/CREDIT/FAIL]", {
        userId: req.user.id,
        needed: totalCost,
        remaining: userCredits,
      });
      finishTrace(_trace, "error");
      failSegmentJob("INSUFFICIENT_CREDITS", "积分不足", { needed: totalCost, remaining: userCredits });
      return res.status(402).json({
        error: "积分不足",
        needed: totalCost,
        remaining: userCredits,
        detail: `需要 ${totalCost} 积分（GPT ${gptCost} + 分解 ${segmentCost}${segmentFree ? "，免费额度已抵扣分解费用" : ""}），当前 ${userCredits} 积分`,
      });
    }

    // ── 4. (可选) GPT-5.5 语义分析 ──
    let exclusionPrompt = semantic;
    if (!isDiff && (!skipGpt || autoSemantic) && (!exclusionPrompt || autoSemantic)) {
      addStage(_trace, "GPT 语义分析", 3, "ok");
      try {
        const gptModel = modelStore["gpt-5.5-vision"];
        if (gptModel?.api?.endpoint) {
          const gptApiKey = gptModel.api.apiKey || env.GRSAI_API_KEY || "";
          const imgBase64 = req.file.buffer.toString("base64");
          const mime = req.file.mimetype || "image/jpeg";

          const segmentSemanticPrompt = autoSemantic
            ? (isSam3
              ? "分析图片内容，识别图片中的所有可独立分割视觉对象（Visual Concepts）。\n\n对于每个对象，生成该目标的多个同义视觉标签（Synonyms），包括：\n- 常见名称\n- 专业名称\n- 数据集常见类别名称\n- 英文类别名称\n- 简写（如存在）\n\n要求：纯文本 英语输出\n1. 每个目标输出 3~8 个可用于视觉分割模型（SAM3）的语义标签。\n1.1.每个对象前缀：Object [序号]:\n2. 仅输出可见实体，不输出动作、方位、图层、功能描述。\n3. 不输出完整句子，仅输出标签。\n4. 按目标分组输出。\n5. 不添加逗号、不添加符号、不添加解释。"
              : "你在为「图层分解」模型写 negative_prompt（排除语义）。\n用中文自然语言，按层描述「不要/拒绝/删除什么」，禁止只输出单词标签。\n建议 3~5 层，每层 1~2 句完整排除句。\n格式示例：\n背景层：不要商品主体，不要标题与价格文字，不要图标按钮\n商品层：不要背景场景，不要大标题与卖点文案\n文字层：不要完整商品外形，不要复杂背景纹理\n装饰层：不要主商品与主标题，拒绝与商品层重复的主体轮廓\n最后补一句：拒绝各层内容互相重复，删除串层与污染。\n只输出排除句正文，不要解释。")
            : "";
          const segmentSemanticRequest = buildChatRequestForModel("gpt-5.5-vision", {
            upstream: {
              endpoint: gptModel.api.endpoint,
              apiKey: gptApiKey,
              model: gptModel.api.model || "gpt-5.5",
            },
            prompt: segmentSemanticPrompt,
            refImages: [{ base64: imgBase64, mime }],
            maxTokens: 512,
          });
          const gptResp = await fetch(segmentSemanticRequest.url, {
            method: "POST",
            headers: segmentSemanticRequest.headers,
            body: JSON.stringify(segmentSemanticRequest.body),
            signal: AbortSignal.timeout(30000),
          });

          if (gptResp.ok) {
            const gptData = await gptResp.json();
            const gptText = gptData?.choices?.[0]?.message?.content || "";
            exclusionPrompt = gptText.trim();
            logApiCall("[SEGMENT/GPT]", {
              status: "ok",
              semantics: exclusionPrompt.substring(0, 200),
            });
          } else {
            logApiCall("[SEGMENT/GPT]", { status: "fail", code: gptResp.status });
          }
        }
      } catch (gptErr) {
        logApiCall("[SEGMENT/GPT/ERR]", { error: gptErr.message });
        // GPT 失败不阻断流程，使用默认排除语义
      }
    }

    // 构建排除语义：Qwen 用自然语言排除句；SAM3 路径仍可用 exclusion 作 prompt 素材
    const negativePrompt = exclusionPrompt || (
      isSam3
        ? "background, product body, title text, icons"
        : (
          "拒绝各层内容互相重复。" +
          "不要在背景层出现商品主体与标题文字。" +
          "不要在商品层混入背景纹理与场景。" +
          "不要在文字层出现完整商品外形。" +
          "删除串层与污染。"
        )
    );

    // ── 5. 模型调用：SAM3 语义切割 / Qwen 图层分解 ──
    addStage(_trace, isSam3 ? "SAM3 语义切割" : "Qwen 图层分解", 4, "ok");
    // 前端可能传 sam3 / sam-3 / 具体 store key；做别名解析
    let resolvedModelId = modelId;
    let segModel = modelStore[modelId];
    if ((!segModel || segModel.role !== "segment") && (isSam3 || /sam/i.test(String(modelId || "")))) {
      const hit = Object.entries(modelStore || {}).find(([id, m]) => {
        if (!m || m.role !== "segment" || m.active === false) return false;
        return isSam3SegmentModel(id, m);
      });
      if (hit) {
        resolvedModelId = hit[0];
        segModel = hit[1];
        logApiCall("[SEGMENT/MODEL-ALIAS]", { from: modelId, to: resolvedModelId });
      }
    }
    if (!segModel || !segModel.active || segModel.role !== 'segment') {
      finishTrace(_trace, "error");
      failSegmentJob("MODEL_UNAVAILABLE", "所选模型不可用或未激活", { modelId: resolvedModelId });
      return res.status(400).json({
        error: "所选模型不可用或未激活",
        message: `模型 ${resolvedModelId} 不存在或未启用（语义切割请配置 role=segment 的 SAM 模型）`,
        detail: `模型 ${resolvedModelId} 不存在或未启用`,
      });
    }
    modelId = resolvedModelId;
    isSam3 = isSam3SegmentModel(modelId, segModel);
    isDiff = isDiffSegmentModel(modelId, segModel);
    if (!isDiff && (!segModel?.api?.endpoint || !segModel?.api?.apiKey)) {
      finishTrace(_trace, "error");
      failSegmentJob("MODEL_CONFIG_INCOMPLETE", "模型 API 配置不完整", { modelId });
      return res.status(500).json({ error: "模型 API 配置不完整", detail: "缺少 endpoint 或 apiKey" });
    }

    let segModelName = segModel.api?.model || "Qwen-Image-Layered";

    let layerImages;

    // ── 本地无损拆解（taozui-diff）：原图 + 修改图，纯服务端计算，不走上游 ──
    if (isDiff) {
      let origBytes = null;
      const origAssetId = String(req.body?.origCanvasAssetId || "").trim();
      if (origAssetId) {
        const origAsset = getCanvasImage(origAssetId);
        if (origAsset && String(origAsset.userId) === String(req.user?.id)) {
          origBytes = await readCanvasImageBytes(origAsset);
        }
      }
      if ((!origBytes || !origBytes.length) && String(req.body?.origBase64 || "").startsWith("data:image")) {
        origBytes = Buffer.from(String(req.body.origBase64).replace(/^data:[^;]+;base64,/, ""), "base64");
      }
      if (!origBytes || !origBytes.length) {
        finishTrace(_trace, "error");
        failSegmentJob("DIFF_ORIGINAL_MISSING", "无损拆解需要原图");
        return res.status(400).json({ error: "无损拆解需要原图", detail: "请传 origCanvasAssetId（画布资产）或 origBase64（data URL）", code: "DIFF_ORIGINAL_MISSING" });
      }
      try {
        layerImages = await buildLosslessDiffLayers({
          originalBuffer: origBytes,
          editedBuffer: imgBuffer,
          log: (tag, payload) => logApiCall(tag, payload),
        });
      } catch (diffErr) {
        logApiCall("[DIFF/ERR]", { error: diffErr?.message || String(diffErr) });
        finishTrace(_trace, "error");
        failSegmentJob("DIFF_FAILED", "无损拆解计算失败");
        return res.status(500).json({ error: "无损拆解计算失败", detail: diffErr?.message || String(diffErr) });
      }
      if (!layerImages || !layerImages.length) {
        finishTrace(_trace, "error");
        failSegmentJob("DIFF_NO_CHANGE", "未检测到改动区域");
        return res.status(400).json({ error: "未检测到改动区域", detail: "原图与修改图对齐后没有显著差异", code: "DIFF_NO_CHANGE" });
      }
    }

    // ── SAM3 per-tag 循环 ──
    // 优先前端 tags[]；否则从 GPT 多 Object 文本解析出多个 tag；每 tag 单独调 SAM3 并累加结果。
    let sam3Tags = null;
    try {
      if (req.body.tags) {
        sam3Tags = JSON.parse(req.body.tags);
        if (!Array.isArray(sam3Tags) || sam3Tags.length === 0) sam3Tags = null;
      }
    } catch { sam3Tags = null; }
    if ((!sam3Tags || !sam3Tags.length) && isSam3) {
      const fromGpt = extractSam3TagsFromText(exclusionPrompt || semantic || "");
      if (fromGpt.length) {
        sam3Tags = fromGpt;
        logApiCall("[SEGMENT/SAM3/TAGS-FROM-GPT]", { count: sam3Tags.length, tags: sam3Tags.slice(0, 12) });
      }
    }

    if (isSam3 && !layerImages) {
      // ── SAM3 图像分割流程 ──
      // SAM3 limits: 3MB, <=4096px; convert to JPEG, dynamic quality
      let sam3Image = await sharp(imgBuffer)
        .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
      for (let q = 75; q >= 40 && sam3Image.length > 3 * 1024 * 1024; q -= 10) {
        sam3Image = await sharp(imgBuffer)
          .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: q })
          .toBuffer();
      }

      const imgMeta = await sharp(resized).metadata();
      const imgH = imgMeta.height || canvasH;
      const imgW = imgMeta.width || canvasW;

      // 每 tag 一轮；无 tag 时用兜底词表（不再把整段 GPT 文本塞进单次 prompt）
      const enOnlyTag = (s) => {
        const t = String(s || "").replace(/\n/g, " ").trim();
        if (!t || /[\u3400-\u9fff]/.test(t)) return "";
        if (!/^[a-z][a-z0-9\s-]{0,47}$/i.test(t)) return "";
        return t.replace(/\s+/g, " ");
      };
      let prompts = (sam3Tags && sam3Tags.length)
        ? sam3Tags.map(enOnlyTag).filter(Boolean).slice(0, 12)
        : extractSam3TagsFromText(exclusionPrompt || "");
      prompts = prompts.map(enOnlyTag).filter(Boolean);
      if (!prompts.length) {
        prompts = samMode === 'fine'
          ? ["product", "text", "logo", "background"]
          : ["product", "dog", "cat", "person", "phone", "earbuds", "bottle"];
      }
      // whole：丢掉零件词标签
      if (samMode === 'whole') {
        prompts = prompts.filter((t) => !SAM3_PART_TAG_RE.test(String(t)));
        if (!prompts.length) prompts = ["product", "dog", "phone"];
      }
      let allSegments = [];
      let anySuccess = false;
      logApiCall("[SEGMENT/SAM3/MODE]", { mode: samMode, prompts: prompts.slice(0, 12) });

      for (let pIdx = 0; pIdx < prompts.length; pIdx++) {
        const tag = prompts[pIdx];

        const promptText = String(tag).replace(/\n/g, " ").trim();
        const s3Request = buildSam3Request({
          upstream: { ...segModel.api, model: segModelName },
          imageBuffer: sam3Image,
          prompt: promptText,
        });

        logApiCall("[SEGMENT/SAM3/REQ]", {
          model: segModelName,
          tag: tag || "(default)",
          prompt: promptText.substring(0, 200),
          imageBytes: resized.length,
          round: pIdx + 1,
          totalRounds: prompts.length,
        });

        const s3Resp = await fetch(s3Request.url, {
          method: "POST",
          headers: s3Request.headers,
          body: s3Request.body,
          signal: AbortSignal.timeout(180000),
        });

        let sam3Data;
        try { sam3Data = await s3Resp.json(); } catch { sam3Data = null; }

        const segments = sam3Data?.segments || sam3Data?.objects || [];

        // 单个 tag 失败不中断，继续下一个
        if (!s3Resp.ok) {
          logApiCall("[SEGMENT/SAM3/FAIL]", {
            status: s3Resp.status,
            tag: tag || "(default)",
            error: sam3Data?.error || "SAM3 request failed",
            response: JSON.stringify(sam3Data).substring(0, 500),
          });
          continue;
        }

        if (segments.length === 0) {
          logApiCall("[SEGMENT/SAM3/EMPTY]", {
            tag: tag || "(default)",
            note: "0 objects returned for this tag",
          });
          continue;
        }

        anySuccess = true;
        const numSegments = sam3Data?.num_segments || sam3Data?.num_objects || segments.length;
        logApiCall("[SEGMENT/SAM3/OK]", {
          tag: tag || "(default)",
          status: "ok",
          num_segments: numSegments,
        });

        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          const prefix = tag ? tag + " / " : "";
          const entry = {
            label: prefix + (seg.label || `对象 ${allSegments.length + 1}`),
            bbox: seg.bbox,
            origBuffer: resized,
            _tag: tag || "(default)",
          };

          if (seg.mask && seg.mask.counts) {
            const { width: maskW, height: maskH, order: maskOrder } = resolveMaskSize(seg.mask.size, imgW, imgH);
            try {
              entry.rawMask = seg.mask;
              entry.fullMask = rleDecode(seg.mask.counts, maskH, maskW);
              entry.maskOk = true;
            } catch (maskErr) {
              logApiCall("[SEGMENT/SAM3/MASK/ERR]", { segment: allSegments.length + 1, tag, error: maskErr.message });
              entry.maskOk = false;
            }
          } else {
            entry.maskOk = false;
          }

          allSegments.push(entry);
        }
      }

      if (!anySuccess) {
        logApiCall("[SEGMENT/SAM3/ALL_FAIL]", {
          tagsAttempted: prompts.length,
          totalSegments: allSegments.length,
        });
        finishTrace(_trace, "error");
        failSegmentJob("SAM3_NO_OBJECTS", "SAM3 未检测到对象", { tagsAttempted: prompts.length });
        return res.status(502).json({
          error: "SAM3 对象检测失败",
          detail: sam3Tags
            ? "所有标签均未检测到对象，请尝试更精确的英文语义标签"
            : "未检测到任何对象，请尝试更换图片或降低图层数",
        });
      }

      if (samMode === 'whole' && allSegments.length) {
        const before = allSegments.length;
        allSegments = mergeSam3SegmentsWhole(allSegments, imgW, imgH, {
          minAreaRatio: 0.012,
          iouThresh: 0.15,
          maxInstances: 8,
        });
        logApiCall("[SEGMENT/SAM3/WHOLE-MERGE]", { before, after: allSegments.length });
      }
      layerImages = allSegments;
    }
    if (!isSam3 && !layerImages) {
      // ── 原有 Qwen 图层分解流程 ──
      // Qwen protocol:
      // - prompt: short positive layering goal (NOT object tags)
      // - negative_prompt: natural-language EXCLUSION sentences (不要/拒绝/删除…)
      // Do NOT dump GPT tags into prompt (that is SAM3 style).
      const QWEN_POSITIVE_PROMPT =
        "Split into distinct non-overlapping design layers for editing. " +
        "Each layer holds different content; avoid repeating the same object across layers.";
      const qwenPrompt = QWEN_POSITIVE_PROMPT;
      const qwenNegative =
        (exclusionPrompt && String(exclusionPrompt).trim())
        || (negativePrompt && String(negativePrompt).trim())
        || (
          "拒绝各层内容互相重复。" +
          "不要在背景层出现商品主体与标题文字。" +
          "不要在商品层混入背景纹理与场景。" +
          "不要在文字层出现完整商品外形。" +
          "删除串层与污染。"
        );
      const qwenRequest = buildQwenLayeredRequest({
        upstream: { ...segModel.api, model: segModelName },
        imageBuffer: resized,
        prompt: qwenPrompt,
        negativePrompt: qwenNegative,
        layers,
        steps,
        cfg,
        seed,
      });

      logApiCall("[SEGMENT/QWEN/REQ]", {
        model: segModelName,
        endpoint: segModel.api.endpoint,
        inputSize: `${canvasW}x${canvasH}`,
        maxSide: 1024,
        imageBytes: resized.length,
        params: { layers, steps, cfg, seed },
        prompt: qwenPrompt.substring(0, 200),
        negativePrompt: qwenNegative.substring(0, 300),
        negativeStyle: "nl_exclusion",
      });

      const qwenResp = await fetch(qwenRequest.url, {
        method: "POST",
        headers: qwenRequest.headers,
        body: qwenRequest.body,
        signal: AbortSignal.timeout(180000),
      });

      let qwenData;
      try {
        qwenData = await qwenResp.json();
      } catch {
        const text = await qwenResp.text();
        qwenData = { error: text.substring(0, 500) };
      }

      if (!qwenResp.ok || !qwenData?.images || qwenData.images.length === 0) {
        const failMsg = toErrMsg(qwenData?.error) || toErrMsg(qwenData?.message) || "上游模型返回异常";
        logApiCall("[SEGMENT/QWEN/FAIL]", {
          status: qwenResp.status,
          error: failMsg,
          response: JSON.stringify(qwenData).substring(0, 500),
        });
        try {
          appendSegmentRunLog({
            ok: false,
            kind: "qwen",
            userId: req.user?.id,
            modelId,
            inputSize: `${canvasW}x${canvasH}`,
            maxSide: 1024,
            imageBytes: resized.length,
            params: { layers, steps, cfg, seed },
            prompt: qwenPrompt,
            negativePrompt: qwenNegative,
            negativeStyle: "nl_exclusion",
            upstreamStatus: qwenResp.status,
            error: failMsg,
            errorFamily: qwenResp.status >= 500 ? "UPSTREAM_5xx" : (qwenResp.status ? "UPSTREAM_4xx" : "EMPTY_LAYERS"),
          });
        } catch {}
        finishTrace(_trace, "error");
        failSegmentJob("QWEN_UPSTREAM_FAILED", failMsg, { upstreamStatus: qwenResp.status });
        return res.status(502).json({
          error: "图层分解失败",
          message: failMsg,
          detail: failMsg,
        });
      }

      layerImages = qwenData.images;
      logApiCall("[SEGMENT/QWEN]", {
        status: "ok",
        layers: layerImages.length,
        sizes: layerImages.map((img) => `${img.width}x${img.height}`),
      });
    }

    // ── 6. 下载并处理每层图片 ──
    const stageLabel = isSam3 ? "mask 提取/裁剪" : "去底优化";
    addStage(_trace, stageLabel, 5, "ok");
    const taskId = "seg_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    const processedLayers = [];
    let pythonLayersByIndex = new Map();

    if (isSam3) {
      const pythonResult = await runSam3PythonPostprocess({
        imageBuffer: resized,
        layers: layerImages,
        outputDir: SEGMENT_TEMP_DIR,
      });

      if (pythonResult?.ok) {
        pythonLayersByIndex = new Map(
          pythonResult.layers.map((layer, fallbackIndex) => [
            Number.isInteger(layer.source_index) ? layer.source_index : fallbackIndex,
            layer,
          ]),
        );
        logApiCall("[SEGMENT/SAM3/PY_POSTPROCESS]", {
          status: "ok",
          layers: pythonResult.layers.length,
        });
      } else if (pythonResult) {
        logApiCall("[SEGMENT/SAM3/PY_POSTPROCESS/ERR]", {
          error: pythonResult.error || "unknown python postprocess error",
        });
      }
    }

    for (let i = 0; i < layerImages.length; i++) {
      const layerInfo = layerImages[i];
      let layerName, bgMode, layerBuf;

      if (isSam3) {
        layerName = layerInfo.label || `对象 ${i + 1}`;
        bgMode = 'white-preserve';
        const pythonLayer = pythonLayersByIndex.get(i);
        if (pythonLayer?.buffer) {
          layerBuf = pythonLayer.buffer;
        }

        if (!layerBuf && layerInfo.maskOk && layerInfo.fullMask && layerInfo.bbox) {
          // ── SAM3: mask 像素级提取（alpha 抠图）──
          try {
            layerBuf = await placeSam3CropOnCanvas({
              sourceBuffer: layerInfo.origBuffer,
              mask: layerInfo.fullMask,
              bbox: layerInfo.bbox,
              canvasW,
              canvasH,
            });
          } catch (maskErr) {
            logApiCall("[SEGMENT/SAM3/MASK/APPLY_ERR]", { layer: i + 1, error: maskErr.message });
            layerBuf = null; // 触发降级
          }
        }

        if (!layerBuf) {
          // ── SAM3: bbox 提取兜底，也必须贴回完整画布，避免结果图/PSD 坐标丢失 ──
          try {
            layerBuf = await placeSam3CropOnCanvas({
              sourceBuffer: layerInfo.origBuffer,
              mask: null,
              bbox: layerInfo.bbox,
              canvasW,
              canvasH,
            });
          } catch (cropErr) {
            logApiCall("[SEGMENT/SAM3/CROP/ERR]", { layer: i + 1, bbox: layerInfo.bbox, error: cropErr.message });
            layerBuf = layerInfo.origBuffer; // 降级：使用完整原图
          }
        }
      } else if (layerInfo.localDiffBuffer) {
        // ── 本地无损拆解：层已是全画布 RGBA，不再下载/去底/二次对齐 ──
        layerName = layerInfo.label || `图层 ${i + 1}`;
        bgMode = "keep";
        layerBuf = layerInfo.localDiffBuffer;
      } else {
        // ── Qwen: 下载 + 去底 ──
        layerName = LAYER_NAMES[i] || `图层 ${i + 1}`;
        bgMode = LAYER_BG_MODES[layerName] || LAYER_BG_MODES[Object.keys(LAYER_BG_MODES).find(k => layerName.includes(k))] || 'white-preserve';

        // 下载图层
        try {
          const dlResp = await fetch(layerInfo.url, { signal: AbortSignal.timeout(30000) });
          if (!dlResp.ok) throw new Error(`Download failed: ${dlResp.status}`);
          layerBuf = Buffer.from(await dlResp.arrayBuffer());
        } catch (dlErr) {
          logApiCall("[SEGMENT/DL/ERR]", { layer: i + 1, error: dlErr.message });
          continue;
        }

        // 去底优化
        try {
          layerBuf = await removeBackground(layerBuf, bgMode);
        } catch (bgErr) {
          logApiCall("[SEGMENT/BG/ERR]", { layer: i + 1, mode: bgMode, error: bgErr.message });
          // 降级：使用原图
        }
        try {
          const normalized = await normalizeQwenLayerToCanvas(layerBuf, canvasW, canvasH);
          layerBuf = normalized.buffer;
          if (normalized.changed) {
            logApiCall("[SEGMENT/QWEN/NORMALIZE]", {
              layer: i + 1,
              name: layerName,
              before: normalized.before,
              after: normalized.after,
              mode: normalized.mode,
            });
          }
        } catch (normalizeErr) {
          logApiCall("[SEGMENT/QWEN/NORMALIZE/ERR]", { layer: i + 1, error: normalizeErr.message });
        }
      }

      // 保存到临时目录
      const layerFileName = safeSegmentFileName(i + 1, layerName);
      const layerPath = join(SEGMENT_TEMP_DIR, `${taskId}_${layerFileName}`);
      fs.writeFileSync(layerPath, layerBuf);

      const layerMeta = await sharp(layerBuf).metadata();
      // full-canvas aligned layers: PSD top/left lock at 0 so open-in-PS stays on original frame
      const bb = Array.isArray(layerInfo?.bbox) ? layerInfo.bbox : null;
      processedLayers.push({
        index: i,
        name: layerName,
        fileName: layerFileName,
        filePath: `/data/temp-segment/${taskId}_${layerFileName}`,
        buffer: layerBuf,
        width: layerMeta.width || canvasW,
        height: layerMeta.height || canvasH,
        left: 0,
        top: 0,
        bbox: bb,
        bgMode,
      });
    }

    // ── 7. 组装 PSD（始终尝试生成；图层已 canvas 对齐，top/left=0 避免偏位） ──
    addStage(_trace, "PSD 组装", 6, "ok");
    let psdBuf = null;
    let psdFileName = '';
    try {
      psdBuf = await buildPsd({
        width: canvasW,
        height: canvasH,
        layers: processedLayers.map((l) => ({
          name: l.name,
          buffer: l.buffer,
          // full-canvas aligned RGBA：坐标锁在原图框内
          top: Number.isFinite(l.top) ? l.top : 0,
          left: Number.isFinite(l.left) ? l.left : 0,
        })),
      });
      psdFileName = `${taskId}_output.psd`;
      fs.writeFileSync(join(SEGMENT_DL_DIR, psdFileName), psdBuf);
      logApiCall("[SEGMENT/PSD]", {
        status: "ok",
        sizeKB: (psdBuf.length / 1024).toFixed(1),
        membershipPsd: !!segmentAccess.membership.features?.psdExport,
      });
    } catch (psdErr) {
      logApiCall("[SEGMENT/PSD/ERR]", { error: psdErr.message });
      psdBuf = null;
      psdFileName = '';
      // PSD 失败不阻断，仍可提供 ZIP
    }

    // ── 8. 打包 ZIP ──
    addStage(_trace, "ZIP 打包", 7, "ok");
    let zipFileName = '';
    try {
      const { ZipArchive } = await import("archiver");
      zipFileName = `${taskId}_layers.zip`;
      const zipPath = join(SEGMENT_DL_DIR, zipFileName);
      const output = fs.createWriteStream(zipPath);
      const archive = new ZipArchive();
      archive.pipe(output);

      for (const layer of processedLayers) {
        archive.append(layer.buffer, { name: layer.fileName });
      }

      await new Promise((resolve, reject) => {
        output.on('close', resolve);
        output.on('error', reject);
        archive.finalize();
      });

      logApiCall("[SEGMENT/ZIP]", { status: "ok", sizeKB: (fs.statSync(zipPath).size / 1024).toFixed(1) });
    } catch (zipErr) {
      logApiCall("[SEGMENT/ZIP/ERR]", { error: zipErr.message });
    }

    // ── 9. 扣除积分 ──
    addStage(_trace, "扣除积分", 8, "ok");
    const newCredits = Math.max(0, userCredits - totalCost);
    adminUsers.update(req.user.id, { credits: newCredits });
    if (segmentJob && totalCost > 0) {
      recordCreditLedgerOnce({
        userId: req.user.id,
        jobId: segmentJob.jobId,
        chargeType: "layer_decompose_total",
        type: "debit",
        amount: totalCost,
        reason: "layer_decompose",
        idempotencyKey: segmentJob.idempotencyKey,
        meta: { modelId, gptCost, segmentCost, rawSegmentCost, segmentFree, taskId },
      });
      updateJob(segmentJob.jobId, { costStatus: "charged", cost: totalCost });
    }

    if (gptCost > 0) {
      recordTransaction(req.user.id, -gptCost, "consume", "GPT 语义分析(图层分解)", {
        modelId: "gpt-5.5-vision",
        taskId,
        imageSize: `${canvasW}x${canvasH}`,
      });
    }

    const segDesc = isSam3 ? "SAM3 对象检测" : "图层分解";
    const segMeta = isSam3
      ? { modelId, taskId }
      : { modelId, taskId, layers, steps, cfg, seed };
    if (segmentFree) {
      const quotaResult = consumeFreeQuota(DATA_DIR, userRecord, segmentWorkflowId, segmentJob?.idempotencyKey || taskId);
      if (quotaResult.consumed || quotaResult.reused) {
        recordCreditLedgerOnce({
          userId: req.user.id,
          jobId: segmentJob?.jobId || taskId,
          chargeType: "segment_free_quota",
          type: "free",
          amount: 0,
          reason: segDesc + "免费额度",
          idempotencyKey: segmentJob?.idempotencyKey || taskId,
          meta: { ...segMeta, workflowId: segmentWorkflowId, period: quotaResult.period, freeRound: true, reused: !!quotaResult.reused, used: quotaResult.used, total: quotaResult.total, rawCost: rawSegmentCost },
        });
        recordTransaction(req.user.id, 0, "consume", segDesc + "(免费额度)", { ...segMeta, freeRound: true, reused: !!quotaResult.reused, rawCost: rawSegmentCost });
      } else {
        recordTransaction(req.user.id, 0, "consume", segDesc + "(免费额度未消耗)", { ...segMeta, quotaExhausted: true, rawCost: rawSegmentCost });
      }
    } else {
      recordTransaction(req.user.id, -segmentCost, "consume", segDesc, segMeta);
    }

    const doneDuration = Date.now() - (_trace?.startTime || Date.now());
    logApiCall("[SEGMENT/DONE]", {
      userId: req.user.id,
      totalCost,
      remaining: newCredits,
      layers: processedLayers.length,
      hasPsd: !!psdBuf,
      hasZip: !!zipFileName,
      duration: doneDuration,
      modelId,
      isSam3,
      inputSize: `${canvasW}x${canvasH}`,
      params: { layers, steps, cfg, seed },
    });
    try {
      appendSegmentRunLog({
        ok: true,
        kind: isSam3 ? "sam3" : "qwen",
        userId: req.user.id,
        modelId,
        inputSize: `${canvasW}x${canvasH}`,
        maxSide: isSam3 ? 2048 : 1024,
        imageBytes: resized?.length || req.file?.size || 0,
        params: { layers, steps, cfg, seed },
        promptMode: isSam3 ? "sam3_tags_or_exclusion" : "positive_template",
        negativeStyle: isSam3 ? "n/a_or_prompt" : "nl_exclusion",
        negativePrompt: String(negativePrompt || "").slice(0, 500),
        layerCountOut: processedLayers.length,
        totalCost,
        durationMs: doneDuration,
        taskId,
        errorFamily: null,
      });
    } catch {}

    finishTrace(_trace, "ok");

    // ── 9.5 Canvas 抠图：把 alpha PNG 层写回画布资产 ──
    if (String(req.body?.persistMatting) === "true") {
      for (let i = 0; i < processedLayers.length; i += 1) {
        const layer = processedLayers[i];
        try {
          const saved = await saveCanvasImage({
            userId: req.user.id,
            base64: layer.buffer.toString("base64"),
            name: `matting-${taskId}-${i + 1}.png`,
            mime: "image/png",
            source: "canvas-matting",
          });
          if (saved?.id) layer.assetId = saved.id;
        } catch (matErr) {
          logApiCall("[SEGMENT/MATTING/SAVE/ERR]", { index: i, error: matErr?.message || String(matErr) });
        }
      }
    }

    // ── 10. 返回结果 ──
    if (segmentJob) {
      updateJob(segmentJob.jobId, {
        status: "completed",
        outputs: processedLayers.map((l) => ({ name: l.name, index: l.index, url: l.filePath, bgMode: l.bgMode })),
        result: { psd: psdFileName ? "/data/segment-dl/" + psdFileName : null, zip: zipFileName ? "/data/segment-dl/" + zipFileName : null, layerCount: processedLayers.length },
      });
    }
    const matting = String(req.body?.persistMatting) === "true" || Boolean(req.file?._canvasAssetId);
    res.json({
      ok: true,
      taskId,
      jobId: segmentJob?.jobId || null,
      cost: totalCost,
      remaining: newCredits,
      matting,
      canvas: { width: canvasW, height: canvasH },
      group: {
        id: taskId,
        kind: isSam3 ? "sam3-cut" : "layer-decompose",
        sourceName: req.file?.originalname || "source",
      },
      layers: processedLayers.map((l) => ({
        name: l.name,
        index: l.index,
        url: l.filePath,
        bgMode: l.bgMode,
        assetId: l.assetId || null,
        // 画布/原图坐标系：全画布对齐图 left/top 为 0；bbox 供前端组布局参考
        left: Number.isFinite(l.left) ? l.left : 0,
        top: Number.isFinite(l.top) ? l.top : 0,
        width: l.width || canvasW,
        height: l.height || canvasH,
        bbox: l.bbox || null,
      })),
      psd: psdFileName ? `/data/segment-dl/${psdFileName}` : null,
      zip: zipFileName ? `/data/segment-dl/${zipFileName}` : null,
    });
  } catch (e) {
    logApiCall("[SEGMENT/ERR]", { error: e.message, stack: e.stack?.substring(0, 300) });
    finishTrace(_trace, "error");
    if (segmentJob) updateJob(segmentJob.jobId, { status: "failed", error: { code: "SEGMENT_PROCESSING_ERROR", message: e.message || "图层分解处理异常" } });
    res.status(500).json({ error: e.message || "图层分解处理异常" });
  }
}

// Canvas 透明抠图复用 /api/segment-image：canvasAssetId 请求进入独立串行限流队列，
// 其余逻辑与上传路径完全一致（不复制第二套 SAM3 路由）。
app.post("/api/segment-image", requireAuth, maintenanceGuard("model_call"), segmentUpload.single("image"), (req, res) => {
  const isCanvasMatting = Boolean(String(req.body?.canvasAssetId || "").trim());
  const run = () => segmentImageRoute(req, res);
  if (!isCanvasMatting) return run();
  mattingQueue.run(run).catch((err) => {
    logApiCall("[SEGMENT/MATTING/QUEUE/ERR]", { error: err?.message || String(err) });
    if (!res.headersSent) res.status(500).json({ error: err?.message || "抠图任务异常", code: "MATTING_QUEUE_ERROR" });
  });
});

// 提供临时文件下载
app.use("/data/temp-segment", express.static(SEGMENT_TEMP_DIR, { maxAge: "30m" }));
app.use("/data/segment-dl", express.static(SEGMENT_DL_DIR, { maxAge: "30m" }));

// ─── ZIP 打包下载 ───
app.post("/api/zip-download", zipUpload.array("files", 30), async (req, res) => {
  try {
    const entries = [];
    // 1) multipart 上传的文件
    if (req.files?.length) {
      for (const f of req.files) {
        entries.push({ buf: f.buffer, name: f.originalname });
      }
    }
    // 2) meta 中的远程 URL / 本地路径
    let meta = [];
    try { meta = JSON.parse(req.body.meta || "[]"); } catch {}
    // 3) 兼容旧版 JSON 格式
    if (!entries.length && !meta.length && req.body.images?.length) {
      meta = req.body.images;
    }
    for (const item of meta) {
      try {
        if (item.url.startsWith("data:")) {
          const b64 = item.url.replace(/^data:[^;]+;base64,/, "");
          entries.push({ buf: Buffer.from(b64, "base64"), name: item.filename });
        } else {
          let fetchUrl = item.url;
          if (fetchUrl.startsWith("/")) {
            fetchUrl = "http://127.0.0.1:" + (env.PORT || 3001) + fetchUrl;
          }
          const resp = await fetch(fetchUrl);
          if (!resp.ok) continue;
          entries.push({ buf: Buffer.from(await resp.arrayBuffer()), name: item.filename });
        }
      } catch (e) {
        console.error("[ZIP/FETCH]", item.filename, e.message);
      }
    }
    if (!entries.length) return res.status(500).json({ error: "所有图片下载失败" });
    if (entries.length > 50) return res.status(400).json({ error: "Too many images" });
    // 在内存中构建完整 ZIP
    const { Writable, pipeline } = await import("stream");
    const chunks = [];
    const writer = new Writable({
      write(chunk, _enc, cb) { chunks.push(chunk); cb(); }
    });
    writer.on("finish", () => {
      const buf = Buffer.concat(chunks);
      const tmpPath = join(DATA_DIR, "tmp-" + Date.now() + ".zip");
      fs.writeFileSync(tmpPath, buf);
      res.attachment("images.zip");
      res.sendFile(tmpPath, { headers: { "Content-Length": buf.length } }, () => {
        fs.unlink(tmpPath, () => {});
      });
    });
    const archive = new ZipArchive({ zlib: { level: 5 } });
    for (const e of entries) archive.append(e.buf, { name: e.name });
    pipeline(archive, writer, (err) => {
      if (err && !res.headersSent) res.status(500).json({ error: err.message });
    });
    archive.finalize();
  } catch (e) {
    try { res.status(500).json({ error: e.message }); } catch {}
  }
});

/**
 * POST /api/canvas/import-export
 * 按需导出拆解切图包（ZIP 只用于归档下载，不作为画布 assetUrl）。导出最终
 * 结果、manifest、sourceRect、坐标、层级与任务来源。source-rect 模式在此按
 * 矩形实时裁剪原图（shared atlas 不写 OSS 派生对象）；individual 模式直接
 * 复用已保存的派生资产。复用现有 archiver（已在生产运行），不新增依赖。
 */
app.post("/api/canvas/import-export", keyAuth, express.json({ limit: "2mb" }), async (req, res) => {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Please login" });
    const sourceAssetId = String(req.body?.sourceAssetId || "").trim();
    const atlasAssetId = String(req.body?.atlasAssetId || sourceAssetId).trim();
    if (!sourceAssetId) return res.status(400).json({ error: "缺少 sourceAssetId", code: "EXPORT_SOURCE_REQUIRED" });
    const nodes = Array.isArray(req.body?.nodes) ? req.body.nodes.slice(0, 200) : [];
    if (!nodes.length) return res.status(400).json({ error: "没有可导出的拆解结果", code: "EXPORT_NODES_REQUIRED" });

    const atlas = getCanvasImage(atlasAssetId);
    if (!atlas) return res.status(400).json({ error: "源图集不存在或已过期", code: "EXPORT_ATLAS_MISSING" });
    if (String(atlas.userId) !== String(req.user.id)) {
      return res.status(403).json({ error: "无权导出该图集", code: "EXPORT_FORBIDDEN" });
    }
    let atlasBytes = null;
    try {
      const bytes = await readCanvasImageBytes(atlas);
      atlasBytes = bytes && Buffer.isBuffer(bytes) && bytes.length ? bytes : null;
    } catch {}
    if (!atlasBytes) return res.status(400).json({ error: "无法读取源图集", code: "EXPORT_ATLAS_READ_FAILED" });

    const safeName = (value) => String(value || "slice")
      .replace(/[\/:*?"<>|\\]/g, "_")
      .replace(/\s+/g, "_")
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "slice";

    const entries = [];
    const manifestNodes = [];
    const meta = await sharp(atlasBytes).metadata().catch(() => null);
    const sourceWidth = Math.max(1, Math.round(Number(meta?.width) || Number(req.body?.sourceWidth) || 1));
    const sourceHeight = Math.max(1, Math.round(Number(meta?.height) || Number(req.body?.sourceHeight) || 1));

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i] || {};
      const rect = node.sourceRect && typeof node.sourceRect === "object" ? node.sourceRect : null;
      let png = null;
      if (node.type === "image") {
        if (rect) {
          png = await cropCanvasImageRegion(atlas, rect);
        } else if (node.assetId && String(node.assetId) !== sourceAssetId) {
          const derived = getCanvasImage(String(node.assetId));
          if (derived && String(derived.userId) === String(req.user.id)) {
            png = await readCanvasImageBytes(derived);
          }
        }
      }
      const fileName = `slice_${String(i + 1).padStart(3, "0")}_${safeName(node.label || `region_${i + 1}`)}.png`;
      if (png && Buffer.isBuffer(png) && png.length) {
        entries.push({ buf: png, name: fileName });
      }
      manifestNodes.push({
        id: String(node.id || `slice_${i + 1}`),
        type: String(node.type || "image"),
        label: String(node.label || ""),
        text: String(node.text || ""),
        groupId: String(node.groupId || ""),
        x: Number(node.x) || 0,
        y: Number(node.y) || 0,
        width: Number(node.width) || 0,
        height: Number(node.height) || 0,
        zIndex: Number(node.zIndex) || 0,
        sourceRect: rect || null,
        assetId: node.sourceRect ? null : String(node.assetId || ""),
        atlasAssetId,
        fileName: png ? fileName : null,
      });
    }

    if (!entries.length) return res.status(400).json({ error: "没有可导出的图片区域", code: "EXPORT_EMPTY" });

    const manifest = {
      schemaVersion: 2,
      kind: "canvas-import-export",
      mode: String(req.body?.mode || "source-rect"),
      importTaskId: String(req.body?.importTaskId || ""),
      canvasId: String(req.body?.canvasId || ""),
      toolNodeId: String(req.body?.toolNodeId || ""),
      provenance: req.body?.provenance && typeof req.body.provenance === "object" ? req.body.provenance : null,
      exportedAt: new Date().toISOString(),
      source: { assetId: sourceAssetId, atlasAssetId, width: sourceWidth, height: sourceHeight, mime: atlas.mime || "image/png" },
      nodes: manifestNodes,
    };
    entries.push({ buf: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"), name: "manifest.json" });

    const { Writable, pipeline } = await import("stream");
    const chunks = [];
    const writer = new Writable({ write(chunk, _enc, cb) { chunks.push(chunk); cb(); } });
    writer.on("finish", () => {
      const buf = Buffer.concat(chunks);
      const tmpPath = join(DATA_DIR, "tmp-import-export-" + Date.now() + ".zip");
      fs.writeFileSync(tmpPath, buf);
      res.attachment(`import-slices-${String(req.body?.importTaskId || sourceAssetId).slice(0, 24) || "export"}.zip`);
      res.sendFile(tmpPath, { headers: { "Content-Length": String(buf.length) } }, () => {
        fs.unlink(tmpPath, () => {});
      });
    });
    const archive = new ZipArchive({ zlib: { level: 5 } });
    for (const e of entries) archive.append(e.buf, { name: e.name });
    pipeline(archive, writer, (err) => {
      if (err && !res.headersSent) res.status(500).json({ error: err.message });
    });
    archive.finalize();
    logApiCall("[CANVAS/IMPORT-EXPORT]", { userId: req.user.id.slice(0, 8), nodes: manifestNodes.length, mode: manifest.mode, importTaskId: manifest.importTaskId });
  } catch (e) {
    logApiCall("[CANVAS/IMPORT-EXPORT/ERR]", { error: e?.message || String(e) });
    try {
      if (!res.headersSent) res.status(500).json({ error: e?.message || "切图包导出失败", code: "EXPORT_FAILED" });
    } catch {}
  }
});

// ������ Save Config ������
app.post("/api/save-config", (req, res) => {
  const { key, config } = req.body;
  if (!key || !config) return res.status(400).json({ error: "Missing key or config" });
  const entry = Object.entries(keyStore).find(([, k]) => k.key === key);
  if (!entry) return res.status(401).json({ error: "Invalid key" });
  entry[1].config = { ...entry[1].config, ...config };
  saveJSON(KEYS_FILE, keyStore);
  res.json({ ok: true });
});


// --- Invite Admin Config ---

app.get("/api/admin/invite-config", requireAuth, requireRole("admin"), (req, res) => { res.json({ ok: true, config: loadInviteConfig() }); });

app.post("/api/admin/invite-config", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const { baseReward, inviteeReward, monthlyLimit } = req.body;
    const cfg = loadInviteConfig();
    if (baseReward !== undefined) cfg.baseReward = Math.max(0, Math.min(1000, parseInt(baseReward)));
    if (inviteeReward !== undefined) cfg.inviteeReward = Math.max(0, Math.min(1000, parseInt(inviteeReward)));
    if (monthlyLimit !== undefined) cfg.monthlyLimit = Math.max(0, Math.min(500, parseInt(monthlyLimit)));
    saveInviteConfig(cfg);
    res.json({ ok: true, config: cfg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Invite Stats API ---
app.get("/api/invite/stats", requireAuth, (req, res) => {
  try {
    // 直接从磁盘读取，绕过内存缓存
    const raw = JSON.parse(fs.readFileSync(join(DATA_DIR, "collection-users.json"), "utf8"));
    const user = raw.find(u => u.id === req.user.id);
    res.json({ ok: true, inviteCode: user?.inviteCode || "", inviteCount: user?.inviteCount || 0, inviteRewards: user?.inviteRewards || 0, invitedBy: user?.invitedBy || "" });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/invite/leaderboard", requireAuth, (req, res) => {
  try {
    const all = adminUsers.find(() => true, { decryptFields: ["email"] });
    const list = all.filter(u => (u.inviteCount || 0) > 0).sort((a, b) => (b.inviteCount || 0) - (a.inviteCount || 0)).slice(0, 50).map((u, i) => ({ rank: i + 1, name: u.name || "Anon", inviteCount: u.inviteCount || 0, inviteRewards: u.inviteRewards || 0 }));
    res.json({ ok: true, leaderboard: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ������ Logs API ������
app.get("/api/logs", requireAuth, requireRole("admin"), (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  try {
    if (!fs.existsSync(API_LOG)) return res.json({ ok: true, lines: [] });
    const content = fs.readFileSync(API_LOG, "utf8");
    const lines = content.trim().split("\n").filter(Boolean).slice(-limit).reverse();
    res.json({ ok: true, lines, total: content.trim().split("\n").filter(Boolean).length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 静态文件与融合式 SPA 入口
export function setDistCacheHeaders(res, filePath) {
  const normalizedPath = String(filePath || "").replace(/\\/g, "/");
  if (normalizedPath.endsWith("/index.html") || extname(normalizedPath).toLowerCase() === ".html") {
    res.setHeader("Cache-Control", "no-store");
  } else if (normalizedPath.includes("/assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("Cache-Control", "public, max-age=300");
  }
}
if (env.NODE_ENV === "production" && !fs.existsSync(join(DIST_DIR, "index.html"))) {
  throw new Error(`FATAL: production frontend build is missing: ${join(DIST_DIR, "index.html")}`);
}
app.use("/pages", express.static(join(root, "src/views"), { setHeaders: (res, p) => { if (p.endsWith(".html")) res.setHeader("Content-Type", "text/html; charset=utf-8"); } }));
app.use("/docs", express.static(join(dirname(fileURLToPath(import.meta.url)), "docs"), { setHeaders: (res) => { res.setHeader("Cache-Control", "no-store"); } }));
app.use("/data/uploads", express.static(UPLOAD_DIR));
app.use(express.static(DIST_DIR, { index: "index.html", dotfiles: "deny", setHeaders: setDistCacheHeaders }));
app.get("/api-panel", (req, res) => { res.set("Content-Type", "text/html; charset=utf-8"); res.sendFile(join(root, "docs", "api-test-panel.html")); });
// 供应商链路架构图（自包含单文件，保留原样；同源服务以便 /api/dev/arch-graph 状态回写）
app.get("/arch-workflow", (req, res) => {
  res.sendFile(join(root, "docs", "lalang-rebuild", "arch-workflow.html"), (err) => {
    if (err) { res.status(404).set("Content-Type", "text/plain; charset=utf-8").send("架构图不存在：docs/lalang-rebuild/arch-workflow.html"); }
  });
});

// ── 架构图状态回写（仅本地开发：需 WALANGX_ALLOW_DEV_TOOLS=1）──
const ARCH_GRAPH_STATE_FILE = join(dirname(fileURLToPath(import.meta.url)), "docs", "arch-graph-state.json");
app.get("/api/dev/arch-graph", (req, res) => {
  try { res.json(JSON.parse(fs.readFileSync(ARCH_GRAPH_STATE_FILE, "utf8"))); } catch { res.json(null); }
});
app.post("/api/dev/arch-graph", (req, res) => {
  if (process.env.WALANGX_ALLOW_DEV_TOOLS !== "1") return res.status(403).json({ error: "dev tools disabled" });
  try {
    fs.mkdirSync(dirname(ARCH_GRAPH_STATE_FILE), { recursive: true });
    fs.writeFileSync(ARCH_GRAPH_STATE_FILE, JSON.stringify(req.body || {}, null, 2));
    res.json({ ok: true, path: ARCH_GRAPH_STATE_FILE });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 深度/MediaPipe 模型同源代理（Depth Studio 用）──────────────────────
// hf-mirror.com 对浏览器请求不返回 Access-Control-Allow-Origin（直连必被 CORS 拦截），
// huggingface.co / storage.googleapis.com 又经常被阻断或只有几十 KB/s。
// 统一由服务端代取并落盘缓存，前端全部改成同源地址，浏览器侧只访问 localhost。
const DEPTH_CACHE_DIR = join(DATA_DIR, "depth-model-cache");

const DEPTH_PROXY_ROUTES = [
  {
    mount: "/api/depth/model-proxy",
    upstream: process.env.DEPTH_MODEL_UPSTREAM || "https://hf-mirror.com",
    allow: rel => rel.startsWith("onnx-community/depth-anything-v2-small/"),
    key: rel => rel,
  },
  {
    mount: "/api/depth/mp-wasm",
    upstream: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm",
    allow: rel => /^(vision_wasm_internal|vision_wasm_nosimd_internal)\.(js|wasm)$/.test(rel),
  },
  {
    mount: "/api/depth/mp-model",
    upstream: "https://storage.googleapis.com/mediapipe-models",
    allow: rel => rel === "pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task"
      || rel === "face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  },
];

function proxyMime(rel) {
  if (rel.endsWith(".json")) return "application/json; charset=utf-8";
  if (rel.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (rel.endsWith(".wasm")) return "application/wasm";
  if (rel.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

async function serveModelProxy(req, res, route) {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ error: "method not allowed" });
  const rel = decodeURIComponent(String(req.path || "")).replace(/^\/+/, "");
  if (!rel || rel.includes("..") || !route.allow(rel)) return res.status(403).json({ error: "path not allowed" });
  const cacheKey = route.key ? route.key(rel) : `${route.mount}/${rel}`;
  const cacheFile = join(DEPTH_CACHE_DIR, crypto.createHash("sha256").update(cacheKey).digest("hex"));
  try {
    if (req.method === "GET" && !req.headers.range && fs.existsSync(cacheFile)) {
      const size = fs.statSync(cacheFile).size;
      res.setHeader("Content-Type", proxyMime(rel));
      res.setHeader("Content-Length", String(size));
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("Access-Control-Allow-Origin", "*");
      return fs.createReadStream(cacheFile).pipe(res);
    }
    const upstream = await fetch(`${route.upstream}/${rel}`, {
      method: req.method,
      redirect: "follow",
      headers: req.headers.range ? { range: req.headers.range } : undefined,
    });
    if (!upstream.ok) return res.status(upstream.status).json({ error: `upstream ${upstream.status}` });
    res.setHeader("Content-Type", upstream.headers.get("content-type") || proxyMime(rel));
    for (const h of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(upstream.status);
    if (req.method === "HEAD" || !upstream.body) return res.end();
    const body = Readable.fromWeb(upstream.body);
    body.on("error", () => { try { res.destroy(); } catch { /* ignore */ } });
    if (upstream.status === 200 && !req.headers.range) {
      fs.mkdirSync(DEPTH_CACHE_DIR, { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.part`;
      const sink = fs.createWriteStream(tmp);
      sink.on("finish", () => fs.rename(tmp, cacheFile, () => { /* ignore */ }));
      sink.on("error", () => { try { fs.unlink(tmp, () => { /* ignore */ }); } catch { /* ignore */ } });
      body.pipe(sink);
    }
    body.pipe(res);
  } catch (e) {
    res.status(502).json({ error: `模型代理失败：${e.message}` });
  }
}

for (const proxyRoute of DEPTH_PROXY_ROUTES) {
  app.use(proxyRoute.mount, (req, res) => serveModelProxy(req, res, proxyRoute));
}


// ������ 图片代理——绕过本地代理干扰 ������
const imageProxyCache = new Map();
const IMAGE_PROXY_TTL = 5 * 60 * 1000; // 5 分钟
const IMAGE_PROXY_MAX = 100; // 最多缓存 100 张图片

// 定期清理过期和超出上限的缓存条目
setInterval(() => {
  const now = Date.now();
  const entries = [...imageProxyCache.entries()];
  // 移除过期条目
  for (const [key, val] of entries) {
    if (now - val.ts > IMAGE_PROXY_TTL) imageProxyCache.delete(key);
  }
  // 如果仍然超出上限，按时间排序移除最旧的
  if (imageProxyCache.size > IMAGE_PROXY_MAX) {
    const sorted = [...imageProxyCache.entries()].sort((a, b) => a[1].ts - b[1].ts);
    const toDelete = sorted.slice(0, imageProxyCache.size - IMAGE_PROXY_MAX);
    for (const [key] of toDelete) imageProxyCache.delete(key);
  }
}, IMAGE_PROXY_TTL);

app.get("/api/image-proxy", async (req, res) => {
  const { url } = req.query;
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "Missing url parameter" });
  }
  // 域名白名单安全检查
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith("aitohumanize.com")) {
      return res.status(403).json({ error: "Domain not allowed" });
    }
  } catch {
    return res.status(400).json({ error: "Invalid url" });
  }

  // 缓存检查（5 分钟 TTL）
  const cached = imageProxyCache.get(url);
  if (cached && Date.now() - cached.ts < IMAGE_PROXY_TTL) {
    res.set("Content-Type", cached.type);
    return res.send(cached.buf);
  }

  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": "walangx-proxy/1.0" },
    });
    if (!resp.ok) {
      return res.status(resp.status).json({ error: "Upstream fetch failed" });
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const type = resp.headers.get("content-type") || "image/png";

    // 写入缓存（超过上限时移除最旧条目）
    if (imageProxyCache.size >= IMAGE_PROXY_MAX) {
      const oldest = [...imageProxyCache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
      if (oldest) imageProxyCache.delete(oldest[0]);
    }
    imageProxyCache.set(url, { buf, type, ts: Date.now() });

    res.set("Content-Type", type);
    res.set("Cache-Control", "public, max-age=300");
    res.send(buf);
  } catch (e) {
    res.status(502).json({ error: "Proxy fetch error: " + e.message });
  }
});

// 同源 SPA fallback：只接管页面导航，不吞掉 API、文档、上传和静态资源 404。
const SPA_FALLBACK_EXCLUDED_PREFIXES = [
  "/api", "/auth", "/crypto", "/api-keys", "/health", "/assets", "/data",
  "/pages", "/docs", "/api-panel", "/arch-workflow", "/qrcodes", "/agent", "/model-icons", "/toolbox",
];
export function shouldServeSpaFallback(req) {
  if (!(["GET", "HEAD"].includes(req.method) && req.accepts("html"))) return false;
  return !SPA_FALLBACK_EXCLUDED_PREFIXES.some(prefix => req.path === prefix || req.path.startsWith(`${prefix}/`));
}
app.use((req, res, next) => {
  if (shouldServeSpaFallback(req)) {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(join(DIST_DIR, "index.html"), (err) => {
      if (err) {
        console.error("[SPA] sendFile error:", err.message);
        if (!res.headersSent) res.status(err.code === "ENOENT" ? 503 : 500).json({ error: "Frontend build is unavailable" });
      }
    });
  } else {
    next();
  }
});

// 全局未捕获异常处理：客户端断连的 EPIPE 不崩进程
process.on('uncaughtException', (e) => {
  if (e.code === 'EPIPE' || e.code === 'ECONNRESET') return;
  console.error('[FATAL]', e);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED_REJECTION]', reason);
});

function createUniqueInviteCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const users = adminUsers.find(() => true);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let code = "";
    for (let i = 0; i < 6; i += 1) code += alphabet[crypto.randomInt(0, alphabet.length)];
    if (!users.some(user => String(user.inviteCode || "").toUpperCase() === code)) return code;
  }
  throw new Error("无法生成唯一代理码");
}

function publicAppOrigin(req) {
  return String(process.env.PUBLIC_APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
}

app.get("/api/affiliate/me", requireAuth, (req, res) => {
  const dashboard = affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) });
  if (!dashboard) return res.status(404).json({ error: "用户不存在" });
  res.json({ ok: true, ...dashboard });
});

app.post("/api/affiliate/apply", requireAuth, (req, res) => {
  const profile = applyForAffiliate(DATA_DIR, req.user.id, req.body || {});
  logApiCall("[AFFILIATE/APPLY]", { userId: req.user.id, status: profile.status });
  res.json({ ok: true, profile });
});

app.get("/api/affiliate/team", requireAuth, (req, res) => {
  const dashboard = affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) });
  if (!dashboard?.eligible) return res.status(403).json({ error: "代理身份未认证", status: dashboard?.profile?.status || "none" });
  res.json({ ok: true, team: dashboard.team });
});

app.get("/api/affiliate/commissions", requireAuth, (req, res) => {
  const dashboard = affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) });
  if (!dashboard?.eligible) return res.status(403).json({ error: "代理身份未认证", status: dashboard?.profile?.status || "none" });
  res.json({ ok: true, commissions: dashboard.commissions, wallet: dashboard.wallet });
});

app.get("/api/affiliate/withdrawals", requireAuth, (req, res) => {
  const dashboard = affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) });
  if (!dashboard?.eligible) return res.status(403).json({ error: "代理身份未认证", status: dashboard?.profile?.status || "none" });
  res.json({ ok: true, withdrawals: dashboard.withdrawals, wallet: dashboard.wallet });
});

app.post("/api/affiliate/withdrawals", requireAuth, (req, res) => {
  try {
    const dashboard = affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) });
    if (!dashboard?.eligible) return res.status(403).json({ error: "代理身份未认证", status: dashboard?.profile?.status || "none" });
    const withdrawal = createAffiliateWithdrawal(DATA_DIR, req.user.id, req.body || {});
    logApiCall("[AFFILIATE/WITHDRAWAL/CREATE]", { userId: req.user.id, withdrawalId: withdrawal.id, amountFen: withdrawal.amountFen });
    res.json({ ok: true, withdrawal, wallet: affiliateDashboard(DATA_DIR, req.user.id, adminUsers, { origin: publicAppOrigin(req) }).wallet });
  } catch (error) {
    res.status(400).json({ error: error.message || "提现申请失败" });
  }
});

app.get("/api/admin/affiliate", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, ...listAffiliateAdminData(DATA_DIR, adminUsers) });
});

app.get("/api/admin/affiliate/rules", requireAuth, requireRole("admin"), (req, res) => {
  res.json({ ok: true, config: getAffiliateConfig(DATA_DIR) });
});

app.put("/api/admin/affiliate/rules", requireAuth, requireRole("admin"), (req, res) => {
  const config = saveAffiliateConfig(DATA_DIR, req.body || {});
  logApiCall("[ADMIN/AFFILIATE/RULES]", { adminId: req.user.id });
  res.json({ ok: true, config });
});

app.post("/api/admin/users/:id/affiliate", requireAuth, requireRole("admin"), (req, res) => {
  const user = adminUsers.findById(req.params.id, { decryptFields: ["email"] });
  if (!user) return res.status(404).json({ error: "User not found" });
  const profile = upsertAffiliateProfile(DATA_DIR, user.id, req.body || {}, req.user.id);
  const roles = new Set(Array.isArray(user.roles) ? user.roles : ["user"]);
  if (profile.status === "active") roles.add("affiliate");
  else roles.delete("affiliate");
  const inviteCode = profile.status === "active" && !user.inviteCode ? createUniqueInviteCode() : (user.inviteCode || "");
  adminUsers.update(user.id, { roles: [...roles], inviteCode });
  logApiCall("[ADMIN/AFFILIATE/PROFILE]", { adminId: req.user.id, userId: user.id, status: profile.status });
  res.json({ ok: true, profile, roles: [...roles], inviteCode });
});

app.post("/api/admin/affiliate/withdrawals/:id", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const withdrawal = reviewAffiliateWithdrawal(DATA_DIR, req.params.id, req.body?.status, req.user.id, req.body?.note);
    if (!withdrawal) return res.status(404).json({ error: "提现申请不存在" });
    logApiCall("[ADMIN/AFFILIATE/WITHDRAWAL]", { adminId: req.user.id, withdrawalId: withdrawal.id, status: withdrawal.status });
    res.json({ ok: true, withdrawal });
  } catch (error) {
    res.status(400).json({ error: error.message || "提现审核失败" });
  }
});

app.post("/api/admin/affiliate/commerce-events", requireAuth, requireRole("admin"), (req, res) => {
  try {
    const result = ingestAffiliateCommerceEvent(DATA_DIR, req.body || {}, adminUsers);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message || "成交事件写入失败" });
  }
});

app.post("/api/admin/affiliate/reverse", requireAuth, requireRole("admin"), (req, res) => {
  const commission = reverseAffiliateCommerceEvent(DATA_DIR, String(req.body?.eventId || ""), req.user.id, req.body?.reason);
  if (!commission) return res.status(404).json({ error: "佣金事件不存在" });
  res.json({ ok: true, commission });
});

app.use((req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, _next) => {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    console.warn("[PAYLOAD/TOO_LARGE]", { path: req.path, limit: err?.limit, length: err?.length });
    return res.status(413).json({ error: "图片数据过大，请减少参考图或压缩后重试", code: "PAYLOAD_TOO_LARGE" });
  }
  console.error("[ERROR]", err);
  return res.status(500).json({ error: "Internal server error" });
});

// HTTP/HTTPS 单服务入口：dev 保留双协议便利，proxy 仅监听内部 HTTP，direct 直接监听 HTTPS。
if (env.NODE_ENV !== "test") {
  (async () => {
    const transport = env.TRANSPORT;
    if (!["dev", "proxy", "direct"].includes(transport)) {
      throw new Error(`Unsupported SERVER_TRANSPORT: ${transport}`);
    }
    const keyPath = env.TLS_KEY_PATH;
    const certPath = env.TLS_CERT_PATH;
    const needsCertificate = transport === "dev" || transport === "direct";
    if (needsCertificate && (!fs.existsSync(keyPath) || !fs.existsSync(certPath))) {
      if (transport === "direct") {
        throw new Error(`FATAL: TLS certificate is missing: ${keyPath} / ${certPath}`);
      }
      const { default: selfsigned } = await import("selfsigned");
      const pems = await selfsigned.generate([{ name: "commonName", value: "localhost" }], { days: 365, keySize: 2048, algorithm: "sha256" });
      fs.mkdirSync(dirname(keyPath), { recursive: true });
      fs.writeFileSync(keyPath, pems.private);
      fs.writeFileSync(certPath, pems.cert);
    }
    startFeishuFlush();
    clawBotAgentChannel.start();
    // Keep optional Feishu synchronization out of the request process when disabled.
    if (env.FEISHU_LOG_ENABLED) {
      import("./utils/feishu-observer.js").then(m => m.startObserver()).catch(() => {});
    }
    const { createServer } = await import("http");
    const { createServer: createHttps } = await import("https");
    const listen = (server, port, protocol) => server.listen(Number(port), env.HOST, () => {
      console.log(`[${protocol}] Server: ${protocol.toLowerCase()}://${env.HOST}:${port}`);
      if (env.FEISHU_LOG_ENABLED && protocol === "HTTP") console.log("[FEISHU] 飞书同步已启动");
    });
    if (transport !== "direct") listen(createServer(app), env.PORT, "HTTP");
    if (transport === "direct") {
      listen(createHttps({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }), env.PORT, "HTTPS");
    } else if (transport === "dev") {
      listen(createHttps({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }), Number(env.PORT) + 1, "HTTPS");
    }
    process.on("SIGTERM", () => { clawBotAgentChannel.stop(); stopFeishuFlush(); process.exit(0); });
    process.on("SIGINT", () => { clawBotAgentChannel.stop(); stopFeishuFlush(); process.exit(0); });
  })();
}

export default app;
