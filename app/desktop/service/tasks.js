import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pluginRouteDigest } from './plugins/media-routes.mjs';
import { dataMedia, mediaId } from './assets.js';
import { formatFromBytes, readRemoteMediaResponse } from './media-proxy.js';
import { validateSvg } from './svg-result.js';
import { imageReturnSource } from '../../server/services/custom-api-media.js';
import { desktopError } from './store.js';
import { agentAccountChanged, resolveAgentAccount } from './agent-image-context.js';
import { referenceSizeMessage } from './reference-images.js';
import { desktopVideoProfile } from './video-profiles.js';
import { videoDeclaration } from '../../shared/video-model-declarations.js';
import { defaultResultPreferences, resultFormat } from '../../shared/canvas-result-preferences.js';
import { geminiSvgLayering } from '../../shared/image-output-fields.js';
import { desktopGptImageProfile, STANDARD_IMAGE_QUALITIES } from '../../shared/image-size-presets.js';

const active = new Set(['submitting', 'processing']);
const keyPattern = /^[A-Za-z0-9_-]{1,160}$/;
export const taskRequestId = task => task.batchAttempt > 1 ? `${task.id}-attempt-${task.batchAttempt}` : task.id;
const array = value => Array.isArray(value) ? value.filter(Boolean) : [];
export const TASK_CONCURRENCY_DEFAULT = 20;
export const TASK_CONCURRENCY_MAX = 64;
const TASK_CONCURRENCY_LEGACY_MAX = 16;
/** Old runtime preferences capped concurrency at 16; raise them once when loading. */
export function upgradeTaskRuntimeConfig(input) {
  if (!input || typeof input !== 'object') return null;
  let changed = false;
  const next = { ...input };
  for (const key of ['maxConcurrentTasks', 'maxConcurrentPerChannel', 'maxConcurrentPerModel']) {
    const value = Number(next[key]);
    if (Number.isInteger(value) && value >= 1 && value <= TASK_CONCURRENCY_LEGACY_MAX) {
      next[key] = TASK_CONCURRENCY_DEFAULT;
      changed = true;
    }
  }
  return changed ? next : null;
}
export function taskRuntimeConfig(input = {}) {
  const requested = Number(input?.maxConcurrentTasks);
  const positive = (value, max = 10000, fallback = null) => Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  return { maxConcurrentTasks: Number.isInteger(requested) && requested >= 1 && requested <= TASK_CONCURRENCY_MAX ? requested : TASK_CONCURRENCY_DEFAULT,
    maxConcurrentPerChannel:positive(input?.maxConcurrentPerChannel,TASK_CONCURRENCY_MAX),maxConcurrentPerModel:positive(input?.maxConcurrentPerModel,TASK_CONCURRENCY_MAX),
    requestsPerMinute:positive(input?.requestsPerMinute),channelRequestsPerMinute:positive(input?.channelRequestsPerMinute),modelRequestsPerMinute:positive(input?.modelRequestsPerMinute) };
}

export function referenceInputs(body) {
  const structured = array(body.referenceImages);
  const ids = array(body.imageIds);
  const legacy = array(body.images).map(value => typeof value === 'string' && !/^(?:data:|https?:|\/)/i.test(value) ? { base64: value } : value);
  const first = [...structured, ...ids];
  return first.length ? first : legacy.length ? legacy : body.imageUrl ? [body.imageUrl] : [];
}

function videoInputs(body) {
  const direct = array(body.imageUrls);
  const references = array(body.referenceImageUrls);
  let firstFrame = body.firstFrame || null;
  const lastFrame = body.lastFrame || null;
  const extras = [...new Set([...references, ...direct])].filter(item => item !== firstFrame && item !== lastFrame);
  if (lastFrame && !firstFrame && extras.length === 1) firstFrame = extras.shift();
  const videoReferences = array(body.referenceVideoUrls);
  const audioReferences = array(body.referenceAudioUrls);
  if (extras.length + Number(Boolean(firstFrame)) + Number(Boolean(lastFrame)) + videoReferences.length + audioReferences.length > 20) throw desktopError('参考素材最多 20 项');
  return { references: extras, videoReferences, audioReferences, firstFrame, lastFrame };
}

function classify(kind, body) {
  if (kind === 'video') {
    const inputs = videoInputs(body);
    const hasFrames = inputs.firstFrame || inputs.lastFrame;
    const usesReferences = inputs.videoReferences.length || inputs.audioReferences.length || inputs.references.length > (hasFrames ? 0 : 1) || body.feature === 'reference-to-video';
    return { ...inputs, feature: usesReferences ? 'reference-to-video' : hasFrames || inputs.references.length ? 'image-to-video' : 'text-to-video' };
  }
  const references = referenceInputs(body);
  const selectionInput = body.editSelection || body.selection || body.annotations;
  const local = body.mask || selectionInput || ['brush', 'bbox', 'local'].includes(body.editMode);
  const compose = body.operation === 'compose' || body.feature === 'image-compose';
  const feature = local ? 'masked-edit' : compose ? 'image-compose' : references.length ? 'image-to-image' : 'text-to-image';
  if ((local || compose || kind === 'edit') && !references.length) throw desktopError('请先选择要编辑的图片');
  return { feature, references, videoReferences: [], selectionInput, mask: body.mask };
}

function parametersFor(task, values = {}) {
  const video = task.kind === 'video';
  const isCustomVideo = video && task.selection?.source === 'custom';
  const defaults = isCustomVideo ? desktopVideoProfile(task.selection.model).outputs : {};
  const ratio = String(values.ratio || values.aspectRatio || values.aspect_ratio || task.parameters?.ratio || defaults.ratio?.default || (video ? '16:9' : '1:1'));
  const rawResolution = String(values.resolution || task.parameters?.resolution || defaults.resolution?.default || (video ? '720p' : '1K'));
  const resolution = video ? rawResolution.toLowerCase().replace(/^[24]k$/, value => value.toUpperCase()) : rawResolution;
  const count = Number(values.count ?? values.n ?? task.parameters?.count ?? 1);
  const duration = Number(values.duration ?? task.parameters?.duration ?? defaults.duration?.default ?? 8);
  const quality = String(values.quality || task.parameters?.quality || '');
  const profile = !video && task.selection?.source === 'custom' ? desktopGptImageProfile(task.selection.model) : null;
  const qualities = profile?.qualities ?? STANDARD_IMAGE_QUALITIES;
  if (profile && quality && !qualities.includes(quality)) throw desktopError('所选图片模型未开放该质量档位');
  const background = !video ? (values.background ?? task.parameters?.background) : undefined;
  const acceptSvg = !video && (values.acceptSvg ?? task.parameters?.acceptSvg) === true;
  const resolutionPattern = video ? /^(?:2K|4K|360p|480p|512p|540p|720p|768p|1080p)$/ : /^(?:1K|2K|4K|480p|720p|1080p)$/;
  if (!/^(?:\d{1,2}:\d{1,2}|auto|adaptive)$/.test(ratio) || !resolutionPattern.test(resolution)) throw desktopError('比例或分辨率无效');
  if (!Number.isInteger(count) || count < 1 || count > 4 || (video && count !== 1)) throw desktopError('生成数量无效');
  const declaredVideo=isCustomVideo && videoDeclaration(task.selection.model.model);
  if (video && (!Number.isInteger(duration) || duration < (declaredVideo?.spec?.duration.min??1) || duration > (declaredVideo?.spec?.duration.max??45))) throw desktopError(declaredVideo?`视频时长应为 ${declaredVideo.spec.duration.min}–${declaredVideo.spec.duration.max} 秒的整数`:'视频时长无效');
  const generateAudio = values.generateAudio ?? task.parameters?.generateAudio;
  return { ratio, resolution, count, duration, ...(video && typeof generateAudio === 'boolean' ? { generateAudio } : {}), ...(qualities.includes(quality) ? { quality } : {}), ...(['auto', 'opaque', 'transparent'].includes(background) ? { background } : {}), ...(acceptSvg ? { acceptSvg: true } : {}) };
}

async function cloudJson(response) {
  const data = await response.json().catch(() => ({}));
  if (response.status === 413) throw desktopError('平台请求体积超限（HTTP 413），请减小上传内容。', 'DESKTOP_PLATFORM_413', 413);
  if (!response.ok) throw desktopError(String(data.error || data.message || '平台请求失败').slice(0, 350), String(data.code || `DESKTOP_PLATFORM_${response.status}`), response.status);
  return data;
}

export function createTaskService({ store, assets, models, upstream, platform, recordUsage = () => {}, resultPreferences = defaultResultPreferences, referencePreferences = () => null, runtimePreferences = () => null }) {
  const submissions = new Map();
  const imageAdmission = new Map();
  const admissionHistory = new Map();
  for (const row of store.list('rateAdmission')) if (row?.key && Array.isArray(row.times)) { const recent = row.times.filter(time => Number(time) > Date.now() - 60_000); if (recent.length) admissionHistory.set(row.key, recent); }
  const resourceCooldowns = new Map();
  for (const row of store.list('resourceCooldown')) if (row?.key && Number(row.until) > Date.now()) resourceCooldowns.set(row.key,Number(row.until));
  const taskResourceKeys = task => {
    const selection=task.selection||{};
    return {channel:`${selection.source||'custom'}:${selection.connection?.channelId||selection.connection?.baseUrl||selection.adapter||'default'}`,model:`${selection.source||'custom'}:${selection.modelId||selection.connection?.model||'unknown'}`};
  };
  const retryAfterMs = error => {
    const raw=error?.retryAfter??error?.retry_after??error?.response?.headers?.get?.('retry-after')??error?.headers?.get?.('retry-after');
    if(raw!==undefined&&raw!==null&&String(raw).trim()){
      const seconds=Number(raw);if(Number.isFinite(seconds)&&seconds>0)return Math.min(3_600_000,Math.ceil(seconds*1000));
      const date=Date.parse(String(raw));if(Number.isFinite(date))return Math.min(3_600_000,Math.max(0,date-Date.now()));
    }
    // Many gateways omit Retry-After. Use a short local cool-down; batches also
    // retain their explicit, receipt-gated automatic retry policy.
    return 1_000;
  };
  const polls = new Map();
  const controllers = new Map();
  let stopping = false;
  const get = id => store.read('task', id);
  const requireTask = id => {
    const row = get(id);
    if (!row) throw desktopError('任务不存在', 'DESKTOP_TASK_MISSING', 404);
    return row;
  };
  const update = (task, fields) => store.write('task', task.id, { ...task, ...fields, updatedAt: Date.now() });
  const view = task => ({ id: task.id, taskId: task.id, ownerUserId: 'desktop', kind: task.kind, feature: task.feature, status: task.status, prompt: task.prompt, parameters: task.parameters, source: task.selection.source, model: task.selection.model?.label || task.selection.modelId, modelId: task.selection.modelId, ...(task.revision !== undefined ? {revision:task.revision} : {}), ...(task.modelSelection ? {modelSelection:task.modelSelection} : {}), progress: task.progress || 0, outputs: task.outputs || [], error: task.error, pollError: task.pollError, submission: task.submission || null, ...(task.delivery ? {delivery:task.delivery} : {}) });
  async function account() {
    const status = await platform?.status?.();
    return status?.connected ? status.account?.id || '' : '';
  }
  for (const row of store.list('task')) {
    if (row.status === 'submitting' && !row.upstreamTaskId) {
      if (row.selection.source === 'platform' && row.kind === 'image' && row.entry === 'image' && !['masked-edit', 'image-compose'].includes(row.feature)) update(row, { status: 'processing', upstreamTaskId: taskRequestId(row) });
      else update(row, { status: 'failed', error: { code: 'DESKTOP_SUBMISSION_UNKNOWN', message: '上一次提交中断，上游状态未知。请先核对上游记录。' }, submission:{ ...(row.submission||{}), outcome:'unknown', state:'unknown', reason:'process_interrupted', updatedAt:Date.now() } });
    }
    if (row.counted) queueUsage(row.id);
  }
  function queueUsage(id) {
    try { Promise.resolve(recordUsage(id)).catch(() => {}); } catch { /* Existing task will be checked again on startup. */ }
  }
  function promptText(value) {
    const prompt = String(value || '').trim();
    if (!prompt || prompt.length > 32000) throw desktopError('提示词需为 1 到 32000 字符');
    return prompt;
  }
  const pluginLocked = () => desktopError('请在原项目的插件生图确认卡上操作', 'DESKTOP_PLUGIN_MEDIA_REQUIRED', 409);
  function guardPlugin(task, scopeKey) {
    if (!task.pluginMedia || !scopeKey || scopeKey !== task.pluginMedia.scopeKey) throw pluginLocked();
  }
  function checkRoute(selection, media) {
    if (selection.source !== 'custom' || selection.callScript || selection.model?.adapter !== 'openai-images' ||
        `desktop:${selection.modelId}` !== media.modelId || !media.routeDigest || pluginRouteDigest(selection) !== media.routeDigest) {
      throw desktopError('所选路由已变化或不支持原生透明 PNG 图生图，请重新核对', 'DESKTOP_PLUGIN_MEDIA_ROUTE', 409);
    }
  }
  async function verifyPlugin(task, assertCurrent) {
    const { pluginMedia: media, references, parameters } = task;
    if (task.revision || task.feature !== 'image-to-image' || references.length !== 1 || parameters.count !== 1 ||
        parameters.background !== 'transparent' || parameters.output_format !== 'png' || parameters.acceptSvg) throw pluginLocked();
    checkRoute(task.selection, media);
    const source = await upstream.readMedia(references[0], undefined, 'image');
    if (!['image/jpeg','image/png','image/webp'].includes(source.mime) || formatFromBytes(source.bytes) !== source.mime ||
        createHash('sha256').update(source.bytes).digest('hex') !== media.sourceSha256) {
      throw desktopError('参考原件已变化或格式不支持', 'DESKTOP_PLUGIN_MEDIA_SOURCE', 409);
    }
    checkRoute(await models.select(task.feature, media.modelId), media);
    if (await assertCurrent(task) === false) throw pluginLocked();
    return source;
  }
  async function create(kind, body = {}, { canvas = false, pluginMedia } = {}) {
    if (!['image', 'edit', 'video'].includes(kind)) throw desktopError('未知任务类型');
    if (Object.hasOwn(body, 'pluginMedia')) throw pluginLocked();
    if (pluginMedia) {
      const { scopeKey, modelId, sourceSha256, routeDigest } = pluginMedia;
      const { references, feature } = classify(kind, body);
      const assetId = references[0]?.assetId;
      if (!canvas || kind !== 'image' || feature !== 'image-to-image' || references.length !== 1 || !assetId ||
          mediaId(assetId) !== assetId || assetId.startsWith('temp-') || !/^[a-f0-9]{64}$/.test(sourceSha256) ||
          !scopeKey || typeof scopeKey !== 'string' || !modelId || modelId !== body.modelId) throw pluginLocked();
      pluginMedia = { scopeKey, modelId, sourceSha256, routeDigest };
      body = { ...body, referenceImages:[{ assetId, expectedOriginalSha256:sourceSha256 }], imageIds:[], count:1, background:'transparent', acceptSvg:false };
    }
    const keyed = String(body._taskId || body.idempotencyKey || '');
    if (keyed && !keyPattern.test(keyed)) throw desktopError('请求标识无效');
    const checkExisting = existing => {
      if (pluginMedia) {
        guardPlugin(existing, pluginMedia.scopeKey);
        if (Object.keys(pluginMedia).some(key => existing.pluginMedia[key] !== pluginMedia[key]) ||
            existing.references[0]?.assetId !== body.referenceImages[0].assetId || existing.prompt !== promptText(body.prompt) ||
            existing.parameters.ratio !== (body.ratio || body.aspectRatio || body.aspect_ratio || '1:1') ||
            existing.parameters.resolution !== (body.resolution || '1K')) throw pluginLocked();
      } else lockBatchMutation(existing);
      return existing;
    };
    const existing = keyed && get(keyed);
    if (existing) return checkExisting(existing);
    const task = await prepare(kind, body, keyed || randomUUID(), canvas);
    if (pluginMedia) {
      checkRoute(task.selection, pluginMedia);
      task.pluginMedia = pluginMedia;
      task.parameters.output_format = 'png';
    }
    return checkExisting(store.once('task', keyed, task.id, () => store.write('task', task.id, task)).value || requireTask(task.id));
  }
  async function prepare(kind, body, id, canvas, useAgentOriginals = false) {
    const operation = classify(kind, body);
    const route = await models.select(operation.feature, body.modelId);
    if (operation.feature === 'masked-edit' && route.model?.adapter === 'gemini-image' && !operation.mask && !operation.selectionInput) {
      throw desktopError('请先框选或涂抹需要修改的区域。', 'DESKTOP_INVALID_REQUEST', 400);
    }
    const platformAccount = route.source === 'platform' ? route.accountId || await account() : '';
    if (route.source === 'platform' && !platformAccount) throw desktopError('请先连接平台账号', 'PLATFORM_LOGIN_REQUIRED', 401);
    const title = typeof body.title==='string' && body.title.trim() ? body.title.trim().slice(0,120) : '';
    const task = { ...operation, id, ...(typeof body.chatSession==='string'?{chatSession:body.chatSession}:{}), ...(body.delivery&&typeof body.delivery.requestRef==='string'?{delivery:{requestRef:body.delivery.requestRef.slice(0,160),revision:Math.max(1,Number(body.delivery.revision)||1),targetRef:String(body.delivery.targetRef||id).slice(0,160)}}:{}), ...(title?{title}:{}), kind: kind === 'edit' ? 'image' : kind, entry: kind, prompt: promptText(body.prompt), selection: route, platformAccount, status: 'confirmation_required', createdAt: Date.now(), revision:0, modelSelection:null, parameters: parametersFor({ kind, selection: route }, body), original: route.source === 'platform' ? body : undefined };
    if (canvas && task.kind === 'image') task.canvasResult = true;
    if (useAgentOriginals) task.useAgentOriginals = true;
    return task;
  }
  async function prepareBatchImages(entries, proofs, signal) {
    return Promise.all(entries.map(async ({ kind, body }, index) => {
      const proof = proofs[index];
      const { useAgentOriginals, ...proposal } = body;
      const task = await prepare(kind, proposal, proof.taskId, false, useAgentOriginals === true);
      if (task.selection.source === 'platform' && task.platformAccount !== proof.account) throw desktopError('平台账号已切换', 'DESKTOP_AGENT_ACCOUNT_CHANGED', 409);
      signal.throwIfAborted();
      return { ...task, batchProposalId: proof.batchProposalId, batchTargetId: proof.targetId, batchAttempt: 1, revision:0 };
    }));
  }
  async function verifyBatchSources(ids, assertCurrent) {
    const refs = new Map();
    for (const id of ids) for (const row of requireTask(id).references) if (!row?.dependencyTaskId) refs.set(row.assetId, row);
    for (const row of refs.values()) {
      assertCurrent();
      await upstream.readMedia(row, undefined, 'image');
    }
    assertCurrent();
  }
  // Replace dependency markers in a confirmed-but-not-yet-submitted task with
  // the immutable asset-library records produced by its prerequisite tasks.
  function bindDependencyOutputs(id, dependencyOutputs) {
    const row = requireTask(id);
    if (row.pluginMedia) throw pluginLocked();
    if (!['confirmation_required','failed','cancelled'].includes(row.status)) throw desktopError('任务已提交，不能更改依赖素材', 'DESKTOP_TASK_ALREADY_STARTED', 409);
    const references = [];
    for (const input of row.references || []) {
      if (!input?.dependencyTaskId) {
        if (!references.some(ref=>ref.assetId===input?.assetId)) references.push(input);
        continue;
      }
      const outputs = dependencyOutputs.get(input.dependencyTaskId) || [];
      if (!outputs.length) throw desktopError('前置任务没有可用的成图', 'DESKTOP_TASK_DEPENDENCY_OUTPUT', 409);
      for (const output of outputs) {
        if (!output?.id) continue;
        if (!references.some(ref=>ref.assetId===output.id)) references.push({ assetId:output.id, name:output.name || '前置任务结果' });
      }
    }
    if (references.length > 8) throw desktopError('前置结果与参考图合计超过 8 张，请拆分此任务', 'DESKTOP_TASK_REFERENCE_LIMIT', 422);
    if (!row.references?.some(input=>input?.dependencyTaskId)) return row;
    return update(row, { references });
  }
  function guardBatch(task, batchProposalId, assertCurrent) {
    if (!task.batchProposalId) return;
    if (task.batchProposalId !== batchProposalId || typeof assertCurrent !== 'function') throw desktopError('请在当前批量任务总卡上操作', 'DESKTOP_BATCH_REQUIRED', 409);
    assertCurrent();
  }
  function lockBatchMutation(task) {
    if (task.pluginMedia) throw pluginLocked();
    if (task.batchProposalId) throw desktopError('请在当前批量任务总卡上操作', 'DESKTOP_BATCH_REQUIRED', 409);
  }
  function failBatchAdmission(id, batchProposalId, error) {
    const task = requireTask(id);
    if (task.pluginMedia) throw pluginLocked();
    if (task.batchProposalId === batchProposalId && ['confirmation_required', 'processing'].includes(task.status)) {
      return update(task, { status: 'failed', error: errorFields(error) });
    }
    return task;
  }
  async function retryBatchImage(id, batchProposalId, attempt, assertCurrent) {
    const task = requireTask(id);
    if (task.pluginMedia) throw pluginLocked();
    guardBatch(task, batchProposalId, assertCurrent);
    if (task.status !== 'failed' || task.batchAttempt !== attempt) return task;
    if (task.submission?.outcome === 'unknown') {
      if (task.upstreamTaskId) return task;
      // Manual reconciliation reuses the same logical operation and provider
      // idempotency key. Only an explicit human retry can leave an unknown state.
      update(task, { status:'confirmation_required', error:undefined, pollError:undefined, progress:0,
        submission:{ ...task.submission, state:'reconciling', updatedAt:Date.now() } });
      return confirm(id, true, { waitForImageSlot:true, batchProposalId, assertCurrent });
    }
    // Keep route, sources and storage identity. Change only the upstream deduplication key.
    update(task, { status: 'confirmation_required', batchAttempt: attempt + 1, error: undefined, upstreamTaskId: undefined, pollError: undefined, progress: 0 });
    return confirm(id, true, { waitForImageSlot: true, batchProposalId, assertCurrent });
  }
  // Resolve the entire proposal before storing any cards. No generation or billing here.
  async function draftBatch(entries, signal, attachmentAccount, assertClarificationCurrent) {
    if (!entries.length || entries.length > 4 || entries.some(e=>!['image','edit','video'].includes(e.kind))) throw desktopError('任务明细无效');
    const drafts = await Promise.all(entries.map(({kind, body}) => {
      const { useAgentOriginals, ...proposal } = body;
      return prepare(kind, proposal, randomUUID(), false, useAgentOriginals === true);
    }));
    signal.throwIfAborted();
    attachmentAccount?.assertCurrent();
    if (attachmentAccount) for (const task of drafts) {
      if (task.platformAccount && task.platformAccount !== attachmentAccount.account) throw agentAccountChanged();
      task.attachmentAccount = attachmentAccount.account;
    }
    assertClarificationCurrent?.();
    return store.transaction(() => drafts.map(task => view(store.write('task', task.id, task))));
  }
  async function verifyAttachmentAccount(task) {
    if (task.attachmentAccount === undefined && !task.useAgentOriginals) return;
    const scope = await resolveAgentAccount(platform);
    if (scope.account !== task.attachmentAccount || (task.platformAccount && task.platformAccount !== scope.account)) throw agentAccountChanged();
    return scope.assertCurrent;
  }
  async function edit(id, body) {
    const row = requireTask(id);
    if(row.batchProposalId){
      if(body.batchProposalId!==row.batchProposalId)throw desktopError('请在当前批量任务总卡上操作','DESKTOP_BATCH_REQUIRED',409);
      if(Object.keys(body).some(key=>!['title','prompt','batchProposalId'].includes(key)))throw desktopError('批量任务卡仅支持修改标题和提示词，模型或参数请使用计划控件','DESKTOP_BATCH_EDIT_FIELD',400);
    } else lockBatchMutation(row);
    if (row.status !== 'confirmation_required') throw desktopError('任务已确认，无法修改', 'DESKTOP_TASK_ALREADY_STARTED', 409);
    const assertAttachmentAccount = await verifyAttachmentAccount(row);
    let selection=row.selection, platformAccount=row.platformAccount;
    if (body.modelId !== undefined) {
      if (typeof body.modelId !== 'string' || !body.modelId.trim()) throw desktopError('请选择生成模型');
      selection=await models.select(row.feature,body.modelId);
      platformAccount=selection.source==='platform' ? selection.accountId || await account() : '';
      if(selection.source==='platform' && !platformAccount) throw desktopError('请先连接平台账号','PLATFORM_LOGIN_REQUIRED',401);
      if(row.platformAccount && platformAccount && row.platformAccount!==platformAccount) throw desktopError('平台账号已更换，请重新创建任务');
    }
    assertAttachmentAccount?.();
    if (platformAccount && row.attachmentAccount !== undefined && platformAccount !== row.attachmentAccount) throw agentAccountChanged();
    const current=requireTask(id);
    if(current.status!=='confirmation_required'||current.updatedAt!==row.updatedAt) throw desktopError('任务状态已变化，请刷新后重试','TASK_CHANGED',409);
    let title=row.title;
    if(body.title!==undefined){
      if(typeof body.title!=='string'||!body.title.trim())throw desktopError('任务标题不能为空','DESKTOP_TASK_TITLE_INVALID',422);
      title=body.title.trim().slice(0,120);
    }
    return update(row, { selection,platformAccount, title, prompt: promptText(body.prompt ?? row.prompt), parameters: parametersFor({...row,selection}, body.parameters || body) });
  }

  async function platformRequest(task, path, body, signal) {
    if (!platform?.request || task.platformAccount !== await account()) throw desktopError('请连接提交此任务的平台账号', 'PLATFORM_ACCOUNT_CHANGED', 401);
    task.assertAttachmentAccount?.();
    task.assertCurrent?.();
    return cloudJson(await platform.request(path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal, expectedAccountId: task.platformAccount, assertAttachmentAccount:task.assertAttachmentAccount || task.assertCurrent }));
  }
  async function uploadPlatformReferences(task, input, signal, video = false) {
    const urls = [];
    for (const image of input) {
      const item = await upstream.platformInput(image, signal);
      if (video ? !item.mime.startsWith('video/') : !item.mime.startsWith('image/')) throw desktopError(video ? '请选择视频参考素材' : '请选择图片参考素材');
      const result = await platformRequest(task, '/api/desktop-studio/assets', item, signal);
      const saved = result.item;
      if (!saved?.id && !saved?.url) throw desktopError('平台未确认参考素材上传', 'DESKTOP_PLATFORM_REFERENCE', 502);
      urls.push(saved.url || `/api/canvas/images/${encodeURIComponent(saved.id)}`);
    }
    return urls;
  }
  async function platformGenerate(task, signal) {
    const requestId = taskRequestId(task);
    const body = { ...task.original, ...task.parameters, n: task.parameters.count, aspectRatio: task.parameters.ratio, prompt: task.prompt, modelId: task.selection.modelId, idempotencyKey: requestId };
    if (!task.parameters.acceptSvg) delete body.acceptSvg;
    delete body.referenceImages;
    delete body.imageIds;
    delete body.images;
    delete body.imageUrl;
    delete body.imageUrls;
    delete body.referenceImageUrls;
    delete body.referenceVideoUrls;
    delete body.referenceVideoAssetIds;
    if (task.kind === 'video') {
      const urls = await uploadPlatformReferences(task, task.references, signal);
      body.imageUrls = urls;
      if (task.feature === 'reference-to-video') {
        body.referenceImageUrls = urls;
        body.referenceVideoUrls = await uploadPlatformReferences(task, task.videoReferences, signal, true);
      }
    } else {
      body.referenceImages = await upstream.platformImages(task, signal);
      body.referenceMode = body.referenceImages.length > 0;
      if (task.mask) body.mask = task.mask;
      if (task.feature === 'image-compose') body.operation = 'compose';
      if (task.selectionInput?.contract) body.editSelection = task.selectionInput;
    }
    const path = task.kind === 'video' ? '/api/generate/video' : task.entry === 'edit' || ['masked-edit', 'image-compose'].includes(task.feature) ? '/api/ai-edit' : '/api/generate/image2';
    if (path === '/api/generate/image2') body._taskId = requestId;
    const result = await platformRequest(task, path, body, signal);
    if (Array.isArray(result.data) && result.data.length) return { status: 'completed', outputs: result.data };
    if (task.kind === 'video' && result.taskId) return { status: 'processing', upstreamTaskId: result.taskId };
    if (result.status === 'pending' && path === '/api/generate/image2') return { status: 'processing', upstreamTaskId: requestId };
    throw desktopError(String(result.error || '平台未返回生成结果'), 'DESKTOP_PLATFORM_GENERATION', 502);
  }
  async function pollPlatform(task, signal) {
    const id = encodeURIComponent(task.upstreamTaskId);
    const result = await platformRequest(task, task.kind === 'video' ? `/api/generate/video/${id}` : `/api/generate/result/${id}`, undefined, signal);
    if (['failed', 'cancelled'].includes(result.status)) throw desktopError(String(result.error || '平台生成失败'), 'DESKTOP_PLATFORM_GENERATION', 502);
    const outputs = Array.isArray(result.data) ? result.data : result.item ? [result.item] : [];
    if (outputs.length) return { status: 'completed', outputs };
    if (result.status === 'finished' || result.status === 'completed') throw desktopError('平台生成结果已经移除', 'DESKTOP_PLATFORM_GENERATION', 404);
    return { status: 'processing', progress: Number(result.progress) || 0 };
  }
  async function persistPlatformOutput(task, value, signal) {
    const url = imageReturnSource(value, task.imagePreferences?.transport);
    if (typeof url === 'string' && url.startsWith('data:')) return dataMedia(url, undefined, task.kind === 'image');
    const assetId = mediaId(url) || mediaId(value?.assetId) || (!/^https?:/i.test(url || '') && mediaId(value?.id));
    if (assetId) {
      if (task.platformAccount !== await account()) throw desktopError('请连接提交此任务的平台账号', 'PLATFORM_ACCOUNT_CHANGED', 401);
      task.assertCurrent?.();
      const response = await platform.request(`/api/canvas/images/${encodeURIComponent(assetId)}`, { signal, expectedAccountId: task.platformAccount, redirect: 'manual', assertAttachmentAccount: task.assertCurrent || task.assertAttachmentAccount });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location) throw desktopError('平台素材地址不可用', 'DESKTOP_PLATFORM_ASSET', 502);
        // Download the public/signed CDN target without the platform bearer token.
        return upstream.download(new URL(location, response.url || undefined).href, undefined, signal, false, task.kind, task.assertCurrent);
      }
      return readRemoteMediaResponse(response, { kind: task.kind, imageResult: task.kind === 'image' });
    }
    return upstream.download(url, undefined, signal, false, task.kind, task.assertCurrent);
  }
  async function applyResult(task, result, signal) {
    const current = requireTask(task.id);
    if (!active.has(current.status) || stopping) return current;
    task.assertCurrent?.();
    const accepted=result.status==='processing';
    const fields = { status: result.status, progress: result.progress || 0, upstreamTaskId: result.upstreamTaskId || current.upstreamTaskId, pollError: undefined,
      submission:{ ...(current.submission||{operationId:taskRequestId(current)}), state:result.status==='completed'?'completed':accepted?'accepted':result.status, outcome:result.status==='completed'?'completed':accepted?'accepted':'failed_after_accept', updatedAt:Date.now() } };
    if (result.status !== 'completed') return update(current, fields);
    const inputs = result.outputs || result.urls || [];
    if (task.pluginMedia && inputs.length !== 1) throw desktopError('生图渠道必须只返回一张 PNG', 'DESKTOP_PLUGIN_MEDIA_COUNT', 502);
    if (!inputs.length) throw desktopError('上游未返回可保存的文件', 'DESKTOP_OUTPUT_EMPTY', 502);
    const layered = task.kind === 'image' && task.selection.source === 'custom' && task.selection.model?.adapter === 'gemini-image' &&
      geminiSvgLayering(task.selection.model.model, task.parameters.acceptSvg);
    const decoded = [];
    const outputs = [];
    const skipped = new Set();
    let svgError;
    const formats = task.imagePreferences?.formats;
    const referenceRecords=(task.references||[]).flatMap(input=>{const record=input?.assetId?assets.get(input.assetId):null;return record?[{input,record}]:[]});
    const generatedInputs=referenceRecords.filter(({record})=>record.provenance?.sourceTaskId),directInputs=referenceRecords.filter(({record})=>!record.provenance?.sourceTaskId);
    const inheritedTargets=[...new Set(generatedInputs.map(({record})=>record.provenance.creativeTargetId).filter(Boolean))];
    const inheritedRevisions=generatedInputs.map(({record})=>Number(record.provenance.revision)||0);
    const originalReferences=[...directInputs.map(({input,record})=>({assetId:record.id,role:input.role||'reference'})),...generatedInputs.flatMap(({record})=>(record.provenance.originalReferences||record.provenance.originalRefIds?.map(id=>({assetId:id,role:'reference'}))||[]))];
    const lineage={creativeTargetId:inheritedTargets.length===1?inheritedTargets[0]:`target_${task.id}`,parentOutputIds:generatedInputs.map(({record})=>record.id),originalRefIds:[...new Set([...directInputs.map(({record})=>record.id),...generatedInputs.flatMap(({record})=>record.provenance.originalRefIds||[])])],originalReferences:[...new Map(originalReferences.map(item=>[`${item.assetId}:${item.role}`,item])).values()],revision:generatedInputs.length?Math.max(...inheritedRevisions)+1:1,sourceTaskId:task.id,sourceBatchId:task.batchProposalId||null,sourceTargetId:task.batchTargetId||null,revisionRequest:String(task.prompt||'').slice(0,4000),createdAt:Date.now()};
    for (const [index, value] of inputs.entries()) {
      if (signal.aborted) throw signal.reason;
      const data = task.selection.source === 'platform'
        ? await persistPlatformOutput(task, value, signal)
        : /^data:/i.test(value)
          ? dataMedia(value, undefined, task.kind === 'image')
          : await upstream.download(value, task.selection, signal, result.authorize, task.kind, task.assertCurrent);
      if (!data.mime.startsWith(`${task.kind}/`)) throw desktopError('上游结果类型与任务不匹配');
      if (task.kind === 'image') {
        // b64_json may label every file as PNG regardless of its actual encoding.
        const format = resultFormat(formatFromBytes(data.bytes));
        if (task.pluginMedia && format?.id !== 'png') throw desktopError('渠道未返回原始 PNG，已停止接收', 'DESKTOP_PLUGIN_MEDIA_FORMAT', 415);
        if (!format) throw desktopError('渠道未返回可识别的图片格式。', 'DESKTOP_IMAGE_FORMAT', 415);
        if (format.id === 'svg') {
          let info;
          try { info = validateSvg(data.bytes, { layered }); }
          catch (error) {
            if (!layered) throw error;
            svgError = error;
            continue;
          }
          data.svgInfo = { layered, layerCount: info.layers.length, embeddedImages: info.embeddedImages };
        }
        data.mime = format.mime;
        data.name = `image.${format.id}`;
      }
      if (layered) decoded.push({ data, index });
      else await saveResult(data, index);
    }
    if (layered) {
      const svgs = decoded.filter(({ data }) => data.mime === 'image/svg+xml');
      const preview = decoded.find(({ data }) => data.mime === 'image/png');
      // This endpoint generates one native result. Its PNG is a companion of the SVG, not a second canvas node.
      if (svgs.length === 1 && preview) {
        await saveResult({ ...svgs[0].data, previewBytes: preview.data.bytes, previewMime: 'image/png' }, svgs[0].index);
        for (const { data, index } of decoded) if (index !== svgs[0].index && index !== preview.index) await saveResult(data, index);
      } else {
        for (const { data, index } of decoded) await saveResult(data, index);
      }
      if (svgs.length === 0) {
        for (const asset of outputs) asset.resultNotice = svgError ? '渠道返回的 SVG 未通过文件校验，已保留位图预览。' : '渠道仅返回位图，未返回分层 SVG。';
      }
    }
    async function saveResult(data, index) {
      signal.throwIfAborted();
      task.assertCurrent?.();
      const asset = await assets.save({ ...data, id: `${task.id.slice(0, 100)}-output-${index + 1}`, source: 'generated' });
      const provenance={...lineage,outputId:asset.id,outputIndex:index+1};
      const dimensions={};
      if(task.kind==='image' && result.requestedSize && data.mime!=='image/svg+xml'){
        const info=await sharp(data.bytes).metadata().catch(()=>null);
        const {width,height}=info?.autoOrient||info||{};
        if(width&&height){
          const actualSize=`${width}x${height}`;
          Object.assign(dimensions,{requestedSize:result.requestedSize,originalWidth:width,originalHeight:height});
          if(actualSize!==result.requestedSize) dimensions.sizeNotice=`请求 ${task.parameters.resolution}（${result.requestedSize.replace('x',' × ')}），渠道原图 ${width} × ${height}。已保留原图，未缩放或重试。`;
          Object.assign(asset,dimensions);
        }
      }
      store.write('asset',asset.id,{...store.read('asset',asset.id),...dimensions,provenance});
      const format = resultFormat(asset.mime);
      if (formats && !formats.includes(format.id)) skipped.add(format.label);
      else outputs.push({...asset,provenance});
    }
    if (stopping || !active.has(requireTask(task.id).status)) return requireTask(task.id);
    task.assertCurrent?.();
    if (!outputs.length && skipped.size) {
      const reason = svgError ? 'SVG 未通过文件校验，' : '渠道返回 ';
      throw desktopError(`${reason}${[...skipped].join('、')} 未被设为接收格式，已保存至资产库。`, 'DESKTOP_RESULT_EXCLUDED', 422);
    }
    if (!outputs.length && svgError) throw svgError;
    if (task.parameters.acceptSvg) outputs.sort((a, b) => Number(b.mime === 'image/svg+xml') - Number(a.mime === 'image/svg+xml'));
    if(outputs.length){
      const targetId=lineage.creativeTargetId,previous=store.read('creativeTarget',targetId),inheritsCurrent=Boolean(previous?.currentOutputId&&generatedInputs.some(({record})=>record.id===previous.currentOutputId));
      const versions=[...(previous?.versions||[])],key=versions.findIndex(row=>row.taskId===task.id);
      const record={revision:lineage.revision,outputIds:outputs.map(output=>output.id),taskId:task.id,parentOutputIds:lineage.parentOutputIds,createdAt:Date.now()};
      if(key>=0)versions[key]=record;else versions.push(record);
      const currentOutputId=previous?.currentOutputId
        ? ((!previous.currentOutputId||inheritsCurrent)&&outputs.length===1?outputs[0].id:previous.currentOutputId)
        : (outputs.length===1?outputs[0].id:null);
      const target={id:targetId,originalRefIds:lineage.originalRefIds,currentOutputId,versions,updatedAt:Date.now()};
      store.write('creativeTarget',targetId,target);
      for(const output of outputs){output.provenance={...output.provenance,current:output.id===currentOutputId};store.write('asset',output.id,{...store.read('asset',output.id),provenance:output.provenance});}
      for(const version of versions)for(const outputId of version.outputIds){if(outputs.some(output=>output.id===outputId))continue;const asset=store.read('asset',outputId);if(asset?.provenance)store.write('asset',outputId,{...asset,provenance:{...asset.provenance,current:outputId===currentOutputId}});}
    }
    return update(current, { ...fields, status: 'completed', progress: 100, outputs });
  }
  function getCreativeTarget(targetId){return store.read('creativeTarget',String(targetId||''))}
  function adoptOutput(targetId,outputId){
    const target=getCreativeTarget(targetId);if(!target||!target.versions.some(version=>version.outputIds.includes(outputId)))throw desktopError('成图版本不属于该创作目标','DESKTOP_CREATIVE_VERSION',404);
    const updated=store.write('creativeTarget',target.id,{...target,currentOutputId:outputId,updatedAt:Date.now()});
    for(const version of updated.versions)for(const id of version.outputIds){const asset=store.read('asset',id);if(asset?.provenance)store.write('asset',id,{...asset,provenance:{...asset.provenance,current:id===outputId}});}
    return updated;
  }
  const errorFields = error => ({ code: error?.code || 'DESKTOP_GENERATION_FAILED', message: error?.status || error?.httpStatus ? error.message : '处理生成任务失败，请检查模型和参数' });
  function submissionOutcome(task,error) {
    const state=task.submission?.state, code=error?.code || '';
    if (task.pluginMedia && ['DESKTOP_PLUGIN_MEDIA_FORMAT','DESKTOP_PLUGIN_MEDIA_COUNT'].includes(code)) return 'failed_after_accept';
    if (task.pluginMedia && ['DESKTOP_IMAGE_TIMEOUT','DESKTOP_IMAGE_INTERRUPTED'].includes(code)) return 'unknown';
    // The HTTP response itself is authoritative for an explicit rejection.
    if (state==='http_error' && /^CUSTOM_API_UPSTREAM_\d+$/.test(code)) {
      const status=Number(code.slice('CUSTOM_API_UPSTREAM_'.length));
      if ([408,500,502,503,504,520,521,522,523,524,529].includes(status)) return 'unknown';
      return 'rejected';
    }
    if (state==='http_ok') return 'unknown';
    if (/^CUSTOM_API_UPSTREAM_\d+$/.test(code)) return 'unknown';
    if (state==='sent' || state==='reconciling') return 'unknown';
    if (task.selection.source==='platform') return 'unknown';
    return 'pre_submit';
  }
  function launch(task) {
    const controller = new AbortController();
    controllers.set(task.id, controller);
    const reportSubmission=patch=>{
      const current=requireTask(task.id);
      if (!active.has(current.status)) return;
      update(current,{ submission:{ ...(current.submission||{operationId:taskRequestId(current)}), ...patch, updatedAt:Date.now() } });
    };
    const running = (async () => {
      try {
        const result = await (task.selection.source === 'platform' ? platformGenerate(task, controller.signal) : upstream.generate({ ...task, onSubmission:reportSubmission }, controller.signal));
        return await applyResult(task, result, controller.signal);
      } catch (error) {
        const current = requireTask(task.id);
        if (stopping || !active.has(current.status)) return current;
        const fields = errorFields(error);
        const prefs = task.imagePreferences?.referenceImages;
        if (prefs && ['CUSTOM_API_UPSTREAM_413', 'DESKTOP_PLATFORM_413'].includes(fields.code)) fields.message = referenceSizeMessage(prefs);
        const outcome=submissionOutcome(current,error);
        if((error?.retryAfter!==undefined||error?.retry_after!==undefined||fields.code==='CUSTOM_API_UPSTREAM_429'||fields.httpStatus===429)){
          const keys=taskResourceKeys(current),until=Date.now()+retryAfterMs(error);
          for(const key of [`channel:${keys.channel}`,`model:${keys.model}`]){const effective=Math.max(resourceCooldowns.get(key)||0,until);resourceCooldowns.set(key,effective);store.write('resourceCooldown',key,{key,until:effective,updatedAt:Date.now()});}
        }
        if (outcome==='unknown' && current.upstreamTaskId) {
          // An already accepted asynchronous operation is polled, never sent again.
          return update(current, { status:'processing', pollError:fields.message, submission:{ ...(current.submission||{}),state:'accepted',outcome:'accepted',updatedAt:Date.now() } });
        }
        return update(current, { status: 'failed', error: fields, submission:{ ...(current.submission||{operationId:taskRequestId(current)}), state:outcome==='unknown'?'unknown':outcome, outcome, reason:fields.code, updatedAt:Date.now() } });
      } finally { submissions.delete(task.id); controllers.delete(task.id); }
    })();
    submissions.set(task.id, running);
    return running;
  }
  const busy = () => desktopError('执行任务过多，请稍后重试', 'DESKTOP_TASK_LIMIT', 429);
  const serviceStopping = () => desktopError('本地服务正在停止，尚未提交的任务已保留等待恢复', 'DESKTOP_SERVER_STOPPING', 503);
  async function confirm(id, wait, options) {
    return admit(id, wait, options);
  }
  async function confirmPlugin(id, scopeKey, assertCurrent) {
    guardPlugin(requireTask(id), scopeKey);
    if (typeof assertCurrent !== 'function') throw pluginLocked();
    return admit(id, false, { waitForImageSlot:true }, assertCurrent);
  }
  async function admit(id, wait = false, { waitForImageSlot = false, batchProposalId, assertCurrent, gate } = {}, verifyCurrent) {
    const before = requireTask(id);
    if (Boolean(before.pluginMedia) !== Boolean(verifyCurrent)) throw pluginLocked();
    guardBatch(before,batchProposalId,assertCurrent);
    if (before.status !== 'confirmation_required') return wait && submissions.has(id) ? submissions.get(id) : before;
    if (stopping) throw serviceStopping();
    const assertAttachmentAccount = before.batchProposalId ? assertCurrent
      : before.attachmentAccount !== undefined || before.useAgentOriginals ? await verifyAttachmentAccount(before) : undefined;
    assertAttachmentAccount?.();
    const task = requireTask(id);
    if (task.status !== 'confirmation_required') return wait && submissions.has(id) ? submissions.get(id) : task;
    if (stopping) throw serviceStopping();
    if (gate && !gate.isOpen()) {
      await gate.waitUntilOpen();
      if (stopping) throw serviceStopping();
      const latest = requireTask(id);
      if (latest.status !== 'confirmation_required') return wait && submissions.has(id) ? submissions.get(id) : latest;
    }
    const config = taskRuntimeConfig(runtimePreferences()), submissionLimit = config.maxConcurrentTasks;
    const resourceKeys = taskResourceKeys;
    const capacity = () => {
      const keys=resourceKeys(task),now=Date.now(),active=[...submissions.keys()].map(id=>{try{return resourceKeys(requireTask(id))}catch{return null}}).filter(Boolean);
      if((resourceCooldowns.get(`channel:${keys.channel}`)||0)>now||(resourceCooldowns.get(`model:${keys.model}`)||0)>now)return false;
      if(submissions.size>=submissionLimit)return false;
      if(config.maxConcurrentPerChannel&&active.filter(x=>x.channel===keys.channel).length>=config.maxConcurrentPerChannel)return false;
      if(config.maxConcurrentPerModel&&active.filter(x=>x.model===keys.model).length>=config.maxConcurrentPerModel)return false;
      for(const [windowKey,limit] of [['all',config.requestsPerMinute],[`channel:${keys.channel}`,config.channelRequestsPerMinute],[`model:${keys.model}`,config.modelRequestsPerMinute]]){
        if(!limit)continue;
        const recent=(admissionHistory.get(windowKey)||[]).filter(time=>time>now-60_000);admissionHistory.set(windowKey,recent);
        if(recent.length>=limit)return false;
      }
      return true;
    };
    const recordAdmission = () => {const keys=resourceKeys(task),now=Date.now();for(const key of ['all',`channel:${keys.channel}`,`model:${keys.model}`]){const recent=[...(admissionHistory.get(key)||[]).filter(time=>time>now-60_000),now];admissionHistory.set(key,recent);store.write('rateAdmission',key,{key,times:recent,updatedAt:now});}};
    // Plans may be much larger than the worker pool. Queue overflow waits for
    // a worker instead of rejecting the plan or asking the user to split it.
    const backlogLimit = waitForImageSlot ? Math.max(256, submissionLimit * 4) : Math.max(16, submissionLimit * 4);
    if (verifyCurrent || !capacity()) {
      if (!waitForImageSlot) throw busy();
      const existing = imageAdmission.get(id);
      if (existing) return existing;
      if (imageAdmission.size >= backlogLimit) throw busy();
      const admission = (async () => {
        try {
          while (!stopping && requireTask(id).status === 'confirmation_required') {
            if (gate && !gate.isOpen()) { await gate.waitUntilOpen(); continue; }
            if (capacity()) {
              if (!verifyCurrent) break;
              const source = await verifyPlugin(task, verifyCurrent);
              if (stopping) throw serviceStopping();
              const latest = requireTask(id);
              if (latest.status !== 'confirmation_required') return latest;
              if (latest.updatedAt !== task.updatedAt || latest.revision !== task.revision) throw pluginLocked();
              // Another admission can win the slot while async checks run.
              if (capacity()) return submit(task, recordAdmission, { pluginOriginal:source }, false);
            }
            await Promise.race([...submissions.values(), ...(gate ? [gate.waitUntilClosed()] : []), new Promise(resolve=>setTimeout(resolve,250))]);
          }
          if(stopping)return null;
          if (verifyCurrent) return requireTask(id);
          assertAttachmentAccount?.();
          return await confirm(id, wait, {batchProposalId,assertCurrent,gate});
        } finally { imageAdmission.delete(id); }
      })();
      imageAdmission.set(id, admission);
      return admission;
    }
    return submit(task, recordAdmission, { assertAttachmentAccount, assertCurrent }, wait);
  }
  function submit(task, recordAdmission, runtime, wait) {
    const submitted = { status: 'submitting', counted: true, submission:{ operationId:taskRequestId(task), state:'pending', outcome:'pending', attempt:task.batchAttempt||1, updatedAt:Date.now() } };
    if (task.pluginMedia) {
      submitted.imagePreferences = { timeoutSeconds:resultPreferences().timeoutSeconds, formats:['png'], transport:'auto' };
    } else if (task.kind === 'image') {
      const { formats, timeoutSeconds, transport } = resultPreferences();
      submitted.imagePreferences = task.batchAttempt > 1 && task.imagePreferences ? task.imagePreferences : { timeoutSeconds, ...(task.canvasResult ? { formats, transport } : {}) };
      // Freeze the preference at confirmation. Mask coordinates require the original source pixels.
      if (!(task.batchAttempt > 1 && task.imagePreferences) && task.references.length && task.feature !== 'masked-edit' && !task.mask && !task.selectionInput) {
        const prefs = referencePreferences();
        // A plan-bound reference is sent as verified bytes, not a transcode or a hosted URL.
        submitted.imagePreferences.referenceImages = task.useAgentOriginals && prefs ? { ...prefs, compress:false, hostEnabled:false } : prefs;
      }
      const svg = task.parameters.acceptSvg || (task.canvasResult && formats.length === 1 && formats[0] === 'svg');
      const parameters = { ...task.parameters };
      if (svg && (!task.canvasResult || formats.includes('svg'))) parameters.acceptSvg = true;
      else delete parameters.acceptSvg;
      submitted.parameters = parameters;
    }
    const row = update(task, submitted);
    recordAdmission();
    if (!task.counted) queueUsage(row.id);
    const promise = launch({ ...row, ...runtime });
    return wait ? promise : row;
  }
  function cancel(id) {
    const task = requireTask(id);
    lockBatchMutation(task);
    return cancelTask(task);
  }
  function cancelPlugin(id, scopeKey) {
    const task = requireTask(id);
    guardPlugin(task, scopeKey);
    // Once handed to a provider, cancellation cannot prove it was not billed.
    if (task.status !== 'confirmation_required') return task;
    return cancelTask(task);
  }
  function cancelTask(task) {
    const id = task.id;
    if (task.status === 'confirmation_required' || active.has(task.status)) {
      const result = update(task, { status: 'cancelled', modelSelection:null, error: { message: '本地任务已停止。已提交的上游任务由服务商处理。' } });
      controllers.get(id)?.abort();
      return result;
    }
    return task;
  }
  // Plan controllers may cancel only work that has not crossed the submission
  // boundary. Already dispatched tasks remain owned by their real receipts.
  function cancelQueued(id, batchProposalId) {
    const task = requireTask(id);
    if (task.pluginMedia) throw pluginLocked();
    if (task.batchProposalId !== batchProposalId) throw desktopError('任务不属于该计划', 'DESKTOP_BATCH_TARGET', 409);
    if (task.status !== 'confirmation_required' || submissions.has(id)) return task;
    return update(task, {status:'cancelled',modelSelection:null,error:{message:'已取消尚未提交的任务。'}});
  }
  async function status(id, { batchProposalId, assertCurrent } = {}) {
    const task = requireTask(id);
    if (task.pluginMedia) throw pluginLocked();
    guardBatch(task, batchProposalId, assertCurrent);
    return pollStatus(task, assertCurrent);
  }
  async function statusPlugin(id, scopeKey) {
    const task = requireTask(id);
    guardPlugin(task, scopeKey);
    return pollStatus(task);
  }
  async function pollStatus(task, assertCurrent) {
    const id = task.id;
    const row = assertCurrent ? { ...task, assertCurrent } : task;
    if (row.status !== 'processing' || !row.upstreamTaskId || stopping) return row;
    if (polls.has(id)) return polls.get(id);
    const controller = new AbortController();
    controllers.set(id, controller);
    const pending = (async () => {
      try {
        const result = await (row.selection.source === 'platform' ? pollPlatform(row, controller.signal) : upstream.poll(row, controller.signal));
        return await applyResult(row, result, controller.signal);
      } catch (error) {
        const current = requireTask(id);
        if (stopping || !active.has(current.status)) return current;
        const terminal = ['CUSTOM_API_GENERATION_FAILED', 'DESKTOP_VIDEO_FAILED', 'DESKTOP_VIDEO_ID', 'DESKTOP_PLATFORM_GENERATION', 'DESKTOP_AGENT_ACCOUNT_CHANGED', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE'].includes(error?.code);
        return terminal ? update(current, { status: 'failed', error: errorFields(error), submission:{ ...(current.submission||{}), state:'failed', outcome:'failed_after_accept', reason:error?.code, updatedAt:Date.now() } }) : update(current, { pollError: errorFields(error).message });
      } finally { polls.delete(id); controllers.delete(id); }
    })();
    polls.set(id, pending);
    return pending;
  }
  async function close() {
    stopping = true;
    for (const controller of controllers.values()) controller.abort();
    await Promise.allSettled([...submissions.values(), ...imageAdmission.values(), ...polls.values()]);
  }
  const runtimeInfo = () => ({ ...taskRuntimeConfig(runtimePreferences()), active: submissions.size, queued: imageAdmission.size, cooldowns:Object.fromEntries([...resourceCooldowns].filter(([,until])=>until>Date.now())) });
  return { create, draftBatch, prepareBatchImages, verifyBatchSources, bindDependencyOutputs, retryBatchImage, failBatchAdmission, edit, confirm, confirmPlugin, statusPlugin, cancelPlugin, status, get, cancel, cancelQueued, view, close, queueUsage, runtimeInfo, getCreativeTarget, adoptOutput };
}
