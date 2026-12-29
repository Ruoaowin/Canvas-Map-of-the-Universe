import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { AGENT_IMAGE_MISSING } from '../../shared/agent-image-context.js';
import { buildCustomAgentRequest, createCustomAgentCollector, readCustomAgentResponse } from '../../server/services/custom-api-agent.js';
import { customApiRequest } from '../../server/services/custom-api-http.js';
import { buildCustomMediaRequest, limitedResponse, parseCustomMediaResult } from '../../server/services/custom-api-media.js';
import { normalizeEditMask } from '../../server/utils/ai-edit-mask.js';
import { buildEditSelectionMaskForSource, normalizeEditSelection, EDIT_SELECTION_CONTRACT } from '../../server/utils/edit-selection.js';
import { joinCustomApiUrl } from '../../shared/user-custom-api.js';
import { imageSizeForRatio, desktopGptImageProfile } from '../../shared/image-size-presets.js';
import { IMAGE_TIMEOUT_DEFAULT } from '../../shared/canvas-result-preferences.js';
import { geminiSvgLayering, imageBackgroundMode, resolveImageOutputFields, withPromptHints } from '../../shared/image-output-fields.js';
import { LOOPBACK } from './models.js';
import { dataMedia, mediaId } from './assets.js';
import { downloadRemoteMedia, resolveRemoteMediaUrl } from './media-proxy.js';
import { invokeModelScript, scriptMediaResult, scriptOptions, scriptPrompt } from './call-script-broker.js';
import { generateAudioPreview } from './audio-adapters.js';
import { generateExtraImage, isExtraImageAdapter } from './extra-image-adapters.js';
import { desktopError } from './store.js';
import { taskRequestId } from './tasks.js';
import { runVideoRead, usesVideoRead } from './video-read.mjs';
import { prepareReferences } from './reference-images.js';
import { isExtraVideoAdapter, runExtraVideo, videoReferences, videoResultAuthScheme, videoTaskId } from './video-adapters.js';

const remoteError = () => desktopError('上游请求失败，请检查服务地址及网络', 'DESKTOP_UPSTREAM_CONNECTION', 502);
// Only probe the compatibility endpoint for unsupported request/endpoint responses.
// Transient gateway errors must reach the model queue without a second call to the same provider.
const RESPONSES_COMPAT_STATUS = new Set([400, 404, 405, 415, 422, 501]);
// Only an explicit rejection of the optional parameter is retryable. A
// successful reply without a summary, transport error or partial stream isn't.
function summaryRejected(mode, diagnostic) {
  const field = mode === 'responses' ? /\breasoning(?:[. _-]summary)?\b/i : /\b(?:include_?thoughts|thinking_?config)\b/i;
  return field.test(diagnostic) && /unsupported|not (?:supported|allowed|permitted|available)|unknown (?:name|field|parameter)|unrecognized|invalid (?:parameter|field)|extra_forbidden|不支持|未知参数|不允许/i.test(diagnostic);
}
const isData = value => /^data:/i.test(String(value || ''));
const withDeadline = (signal, deadline) => signal ? AbortSignal.any([signal, deadline]) : deadline;

export async function desktopRequest(urlValue, options = {}, expectedOrigin = '') {
  const url = new URL(urlValue);
  if (url.username || url.password || (expectedOrigin && url.origin !== expectedOrigin)) throw remoteError();
  const { timeout = 180_000, deadline = AbortSignal.timeout(timeout), assertAttachmentAccount, ...init } = options;
  const signal = withDeadline(init.signal, deadline);
  if (!LOOPBACK.has(url.hostname)) return customApiRequest(url, { ...init, signal, beforeSend:assertAttachmentAccount });
  if (!expectedOrigin || !['http:', 'https:'].includes(url.protocol)) throw remoteError();
  assertAttachmentAccount?.();
  try { return await fetch(url, { ...init, signal, redirect: 'error' }); }
  catch { throw remoteError(); }
}

const urlAdapters = new Set(['openai-chat', 'openai-responses-image', 'gemini-image', 'grok-image']);
const dataUri = row => `data:${row.mime};base64,${row.bytes.toString('base64')}`;
const platformImage = row => ({ base64: row.bytes.toString('base64'), mime: row.mime, name: row.name || 'reference', type: 'reference' });

export function createUpstream({ assets, credentials, store, referenceHost }) {
  const summaryCooldown = new Map();
  async function download(value, selection, signal, authorize = false, kind, assertCurrent) {
    const { baseUrl, protocol } = selection?.connection || {};
    const url = resolveRemoteMediaUrl(value, baseUrl);
    const useKey = authorize && baseUrl && url.origin === new URL(baseUrl).origin;
    const key = useKey ? await getKey(selection) : '';
    const headers = key && (protocol === 'gemini' ? { 'x-goog-api-key': key }
      : protocol === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
        : { Authorization: `${videoResultAuthScheme(selection.model?.adapter)} ${key}` });
    return downloadRemoteMedia(url.href, { baseUrl, headers, signal, kind, imageResult: kind === 'image', assertCurrent });
  }

  async function readMedia(input, signal, kind) {
    const row = typeof input === 'object' && input !== null ? input : { url: input };
    const id = mediaId(row.assetId || row.id || row.imageId || row.url || row.ossUrl || row.originalUrl);
    if (id) {
      const record = assets.get(id);
      const temporary = id.startsWith('temp-') ? store.read('tempImage', id) : null;
      if (temporary) return { ...dataMedia(temporary.base64, temporary.mime), name: temporary.name };
      if (row.expectedOriginalSha256) {
        const unavailable = () => Object.assign(desktopError(AGENT_IMAGE_MISSING,'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE',409), { unavailableEntry: row.entryKey });
        if (record?.sha256 !== row.expectedOriginalSha256) throw unavailable();
        let bytes;
        try { bytes = await readFile(assets.locate(record).path,{signal}); }
        catch (error) { signal?.throwIfAborted(); throw unavailable(); }
        if (bytes.length !== record.size || createHash('sha256').update(bytes).digest('hex') !== record.sha256) throw unavailable();
        return { bytes, mime:record.mime, name:record.name };
      }
      if (!record) throw desktopError('参考素材已删除或不存在', 'DESKTOP_ASSET_MISSING', 404);
      return { bytes: await readFile(assets.locate(record).path), mime: record.mime, name: record.name };
    }
    const value = row.originalUrl || row.url || row.ossUrl || row.dataUrl || row.base64 || row.data;
    if (isData(value) || row.base64 || row.data) return { ...dataMedia(value, row.mime || 'image/png'), name: row.name };
    if (!/^https:\/\//i.test(String(value || ''))) throw desktopError('请先将参考素材保存到资产库');
    return { ...await download(value, undefined, signal, false, kind), name: row.name };
  }

  async function readImages(input, signal) {
    const images = [];
    if (input.length > 8) throw desktopError('参考图最多 8 张');
    let bytes = 0;
    for (const item of input) {
      signal?.throwIfAborted();
      const data = await readMedia(item, signal);
      if (!data.mime.startsWith('image/')) throw desktopError('参考素材必须为图片');
      bytes += data.bytes.length;
      if (bytes > 80 * 1024 * 1024) throw desktopError('参考图合计超过 80 MB', 'DESKTOP_ASSET_SIZE', 413);
      images.push(data);
    }
    return images;
  }

  async function inputImages(input, signal) {
    return (await readImages(input, signal)).map(dataUri);
  }
  async function inputVideos(input, signal) {
    const videos = []
    for (const item of input || []) {
      signal?.throwIfAborted()
      const data = await readMedia(item, signal, 'video')
      if (!String(data.mime || '').startsWith('video/')) throw desktopError('全模态视频输入需要有效的视频文件', 'DESKTOP_VIDEO_INPUT_INVALID', 400)
      if (data.bytes.length > 24 * 1024 * 1024) throw desktopError('视频输入压缩后不得超过 24 MB', 'DESKTOP_VIDEO_INPUT_SIZE', 413)
      videos.push({ mime: data.mime, url: dataUri(data) })
    }
    return videos
  }

  async function platformImages(task, signal) {
    const prefs = task.imagePreferences?.referenceImages;
    if (!prefs?.compress) return Promise.all(task.references.map(row => platformInput(row, signal)));
    const rows = await readImages(task.references, signal);
    return (await prepareReferences(rows, prefs, { signal })).map(platformImage);
  }

  async function getKey(selection) {
    const { credential, baseUrl } = selection.connection;
    const key = credential ? await credentials.get(credential) : '';
    if (!key && !LOOPBACK.has(new URL(baseUrl).hostname)) throw desktopError('请填写连接的 API Key', 'DESKTOP_KEY_REQUIRED', 409);
    return key || '';
  }

  async function discover({ baseUrl, protocol, key }, signal) {
    const origin = new URL(baseUrl).origin;
    if (!key && !LOOPBACK.has(new URL(baseUrl).hostname)) throw desktopError('请填写连接的 API Key', 'DESKTOP_KEY_REQUIRED', 409);
    const headers = key ? (protocol === 'gemini' ? { 'x-goog-api-key': key } : protocol === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` }) : {};
    const catalogUrl = joinCustomApiUrl(baseUrl, protocol === 'gemini' ? '/v1beta/models' : '/v1/models');
    const deadline = withDeadline(signal, AbortSignal.timeout(25_000));
    let nextPage = '';
    const models = new Map();
    for (let page = 0; page < 10; page++) {
      const url = new URL(catalogUrl);
      if (nextPage) url.searchParams.set(protocol === 'gemini' ? 'pageToken' : 'after_id', nextPage);
      const response = await desktopRequest(url, { headers, signal: deadline, timeout: 20_000 }, origin);
      if ([404, 405, 501].includes(response.status)) { await response.body?.cancel().catch(() => {}); break; }
      const data = JSON.parse(await limitedResponse(response, 4 * 1024 * 1024));
      const source = protocol === 'gemini' ? data?.models : data?.data;
      for (const value of Array.isArray(source) ? source : []) {
        const id = (value?.id || value?.name || '');
        if (typeof id !== 'string') continue;
        const model = id.trim().replace(/^models\//, '');
        if (model && model.length <= 200) models.set(model, { id: model, label: String(value.displayName || value.display_name || model).slice(0, 120) });
        if (models.size === 2000) return [...models.values()];
      }
      const following = protocol === 'gemini' ? data?.nextPageToken : protocol === 'anthropic' && data?.has_more ? data.last_id : '';
      if (!following || following === nextPage) break;
      nextPage = following;
    }
    return [...models.values()];
  }

  function requestFor(selection, path, options) {
    const origin = new URL(selection.connection.baseUrl).origin;
    return desktopRequest(path, options, origin);
  }

  async function generate(task, signal) {
    const guardedSend = (selection, url, options) => requestFor(selection, url, { ...options, assertAttachmentAccount:task.assertCurrent || task.assertAttachmentAccount });
    if (task.kind !== 'image') return generateMedia(task, signal, guardedSend);
    const seconds = task.imagePreferences?.timeoutSeconds ?? IMAGE_TIMEOUT_DEFAULT;
    const timeout = seconds * 1000;
    // One deadline across script calls, builtin requests and response-body reads.
    const deadline = AbortSignal.timeout(timeout);
    let response;
    const send = async (selection, url, options) => {
      response = undefined;
      const keyed = task.batchProposalId || task.pluginMedia;
      const headers = keyed ? new Headers(options.headers) : options.headers;
      if (keyed) headers.set('Idempotency-Key', taskRequestId(task));
      task.onSubmission?.({ state:'sent' });
      response = await guardedSend(selection, url, { ...options, headers, deadline });
      task.onSubmission?.({ state:response.ok ? 'http_ok' : 'http_error', httpStatus:response.status });
      return response;
    };
    try {
      return await generateMedia(task, withDeadline(signal, deadline), send, timeout);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (deadline.aborted) {
        const stage = response ? '接收图片' : '等待渠道响应';
        throw desktopError(`${stage}超时（${seconds} 秒），请先核对渠道记录再重试。`, 'DESKTOP_IMAGE_TIMEOUT', 504);
      }
      if (response?.ok && ['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_SOCKET', 'EPIPE'].includes(error?.cause?.code || error?.code)) {
        throw desktopError('图片传输中断，未收到完整结果。请先核对渠道记录再重试。', 'DESKTOP_IMAGE_INTERRUPTED', 502);
      }
      throw error;
    }
  }

  function modelConfig(selection) {
    const { connection, model } = selection;
    const binding = { model: model.model, endpointMode: model.adapter === 'agnes-chat' ? 'chat_completions' : model.adapter };
    return { baseUrl: connection.baseUrl, protocol: connection.protocol, agent: binding,
      image: { ...binding, generationPath: '/v1/images/generations', editPath: '/v1/images/edits' },
      video: { ...binding, createPath: '/v1/videos', statusPath: '/v1/videos/{task_id}', contentPath: '/v1/videos/{task_id}/content' } };
  }

  async function agentBuiltin(selection, messages, { signal, onEvent, tools = [], maxTokens = 16_384, assertAttachmentAccount, requestSummary = false, reasoningLevel = '' } = {}) {
    const config = modelConfig(selection);
    const hasNativeVideo = messages.some(message => Array.isArray(message.content) && message.content.some(part => part?.type === 'video_url'));
    if (hasNativeVideo && config.protocol === 'anthropic') throw desktopError('当前 Anthropic 消息协议不接受原生视频输入', 'DESKTOP_VIDEO_INPUT_UNSUPPORTED', 400);
    const key = await getKey(selection);
    if(hasNativeVideo&&config.protocol==='openai'&&usesVideoRead(config.agent.model)){
      const url=joinCustomApiUrl(config.baseUrl,'/v1/responses');
      const headers={'Content-Type':'application/json',...(key?{Authorization:`Bearer ${key}`}:{})};
      return runVideoRead({model:config.agent.model,messages,reasoningLevel,signal,onEvent,
        send:(body,deadline)=>requestFor(selection,url,{method:'POST',headers,body,signal:deadline,assertAttachmentAccount})});
    }
    const build = (endpointMode, withSummary) => {
      const request = buildCustomAgentRequest({ ...config, agent: { ...config.agent, endpointMode } }, key, messages, { tools, messagesMaxTokens:maxTokens, requestSummary:withSummary, reasoningLevel });
      if (!tools.length) delete request.body.tools;
      if (maxTokens<16_384) {
        if (config.protocol==='gemini') request.body.generationConfig={...request.body.generationConfig,maxOutputTokens:maxTokens};
        else if (endpointMode==='responses') request.body.max_output_tokens=maxTokens;
        else if (config.protocol!=='anthropic') request.body.max_tokens=maxTokens;
      }
      for (const header of ['Authorization', 'x-api-key', 'x-goog-api-key']) {
        if (['', 'Bearer '].includes(request.headers[header])) delete request.headers[header];
      }
      return request;
    };
    const send = async (endpointMode, withSummary = false) => {
      const request = build(endpointMode, withSummary);
      const response = await requestFor(selection, request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal, assertAttachmentAccount });
      return { response, collector: createCustomAgentCollector(config.protocol, endpointMode, onEvent, { completedReply:true }) };
    };
    // Multimodal relays reliably pass native video through Chat Completions
    // video_url parts; several Responses translators silently drop input_video.
    const mode = config.protocol === 'openai' && hasNativeVideo ? 'chat_completions' : config.agent.endpointMode;
    const route = JSON.stringify([selection.connection.id, config.baseUrl, mode, config.agent.model]);
    const withSummary = requestSummary && (mode === 'responses' || mode === 'generate_content') &&
      (summaryCooldown.get(route) || 0) <= Date.now();
    let attempt = await send(mode, withSummary);
    let retriedSummary = false;
    if (withSummary && [400,422].includes(attempt.response.status) && !signal?.aborted) {
      // limitedResponse consumes a bounded error diagnostic. No successful
      // provider output has been read or dispatched at this point.
      try { await limitedResponse(attempt.response); }
      catch (error) {
        signal?.throwIfAborted();
        if (summaryRejected(mode, error.message)) {
          if (summaryCooldown.size >= 256) summaryCooldown.delete(summaryCooldown.keys().next().value);
          summaryCooldown.set(route, Date.now() + 10 * 60_000);
          retriedSummary = true;
          attempt = await send(mode);
        } else if (mode !== 'responses') throw error;
      }
    }
    // 不少中转只实现了 /v1/chat/completions：Responses 端点报错时按同一模型自动降级重试一次。
    if (!retriedSummary && mode === 'responses' && RESPONSES_COMPAT_STATUS.has(attempt.response.status) && !signal?.aborted) {
      try { await attempt.response.body?.cancel?.() } catch { /* 丢弃失败响应体 */ }
      attempt = await send('chat_completions');
    }
    const result = await readCustomAgentResponse(attempt.response, attempt.collector, signal);
    if (!result.content && !result.toolCalls.length) throw desktopError('上游未返回回复', 'DESKTOP_AGENT_EMPTY', 502);
    return result;
  }

  async function agent(selection, messages, { signal, onEvent, tools = [], maxTokens, assertAttachmentAccount, requestSummary = false, reasoningLevel = '' } = {}) {
    if (!selection.callScript) return agentBuiltin(selection, messages, { signal, onEvent, tools, maxTokens, assertAttachmentAccount, requestSummary, reasoningLevel });
    const latest = messages.findLast(message => message.role === 'user');
    const content = latest?.content;
    const parts = Array.isArray(content) ? content : [];
    const prompt = typeof content === 'string' ? content : parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const images = parts.map(part => part.image_url?.url).filter(Boolean);
    let nativeResult;
    const result = await invokeModelScript(selection, { capability: 'text', feature: images.length ? 'vision' : 'agent', messages, prompt, images }, {
      request: (route, url, options) => requestFor(route, url, { ...options, assertAttachmentAccount }), getKey, signal,
      native: async (overrides, requestSignal) => {
        const next = scriptPrompt(overrides?.prompt, prompt);
        const turns = next === prompt ? messages : messages.map(message => message === latest
          ? { ...message, content: parts.length ? [{ type: 'text', text: next }, ...parts.filter(part => part.type !== 'text')] : next }
          : message);
        nativeResult = await agentBuiltin(selection, turns, { signal: requestSignal, tools, assertAttachmentAccount, requestSummary, reasoningLevel });
        return { content: nativeResult.content };
      },
    });
    const reply = typeof result === 'string' ? result : result?.content;
    const toolCalls = nativeResult?.toolCalls || [];
    if (typeof reply !== 'string' || reply.length > 128_000 || (!reply && !toolCalls.length)) throw desktopError('调用脚本没有返回有效的对话内容。', 'DESKTOP_CALL_SCRIPT_RESULT', 502);
    if (reply) onEvent?.({ content: reply });
    return { content: reply, toolCalls };
  }

  async function platformInput(input, signal) {
    return platformImage(await readMedia(input, signal));
  }

  async function editMask(task,source) {
    let mask = task.mask;
    if (!mask && task.selectionInput) {
      const structured = normalizeEditSelection(task.selectionInput.contract || task.selectionInput.contractVersion ? task.selectionInput : { contract: EDIT_SELECTION_CONTRACT, selectionMode: 'local', annotations: Array.isArray(task.selectionInput) ? task.selectionInput : [task.selectionInput] });
      const derived = await buildEditSelectionMaskForSource(structured, source);
      mask = derived.mask;
    }
    return normalizeEditMask(mask, source, { preserveSoftEdges: true });
  }

  async function generateMedia(task, signal, send, timeout) {
    const { selection, parameters, kind, feature } = task;
    // Only the original bytes checked at queue admission may cross this boundary.
    // Skip reference preferences, hosting, user scripts and prompt fallbacks.
    if (task.pluginMedia) {
      if (kind !== 'image' || feature !== 'image-to-image' || selection.source !== 'custom' || selection.callScript ||
          selection.model?.adapter !== 'openai-images' || imageBackgroundMode('openai-images', selection.model.model) !== 'images' ||
          task.pluginMedia.modelId !== `desktop:${selection.modelId}` || !task.pluginOriginal || parameters.acceptSvg ||
          parameters.background !== 'transparent' || parameters.output_format !== 'png' || parameters.count !== 1) {
        throw desktopError('当前路由不支持原生透明 PNG 图生图', 'DESKTOP_PLUGIN_MEDIA_ROUTE', 409);
      }
      return generateBuiltin(task, signal, [task.pluginOriginal], send);
    }
    let prompt = task.prompt;
    const extraVideo = kind === 'video' && isExtraVideoAdapter(selection.model.adapter);
    const refs = kind === 'video' ? videoReferences(task) : null;
    const legacyInputs = refs ? [refs.firstFrame, ...refs.images].filter(Boolean) : task.references;
    if (refs && !extraVideo && (refs.lastFrame || refs.videos.length || refs.audios.length)) {
      throw desktopError('当前视频协议仅支持图片参考');
    }
    let imageUrls = [], hosted = null;
    const prefs = task.imagePreferences?.referenceImages;
    if (kind === 'image' && prefs && legacyInputs.length && feature !== 'masked-edit') {
      const adapter = selection.model.adapter;
      const rows = await prepareReferences(await readImages(legacyInputs, signal), prefs, {
        signal, multipart: !selection.callScript && adapter === 'openai-images',
      });
      // A URL is meaningful only to adapters which understand it. Arbitrary scripts
      // retain their data URI contract, and multipart edits always get file bytes.
      if (prefs.hostEnabled && !selection.callScript && urlAdapters.has(adapter) && referenceHost) {
        const remote = !LOOPBACK.has(new URL(selection.connection.baseUrl).hostname);
        hosted = await referenceHost.publish(rows, prefs, { remote, signal });
      }
      imageUrls = hosted ? hosted.map(link => link.url) : rows.map(dataUri);
    } else if (!extraVideo) imageUrls = await inputImages(legacyInputs, signal);
    if (kind === 'image' && feature === 'masked-edit' && selection.model.adapter === 'gemini-image') {
      const normalized = await editMask(task, imageUrls[0]);
      if (!normalized.mask?.base64) throw desktopError('局部编辑需要有效选区或遮罩');
      imageUrls = [...imageUrls, 'data:image/png;base64,' + normalized.mask.base64];
      prompt += '\n\n[局部编辑] 第一张图是原图，最后一张是与原图对齐的遮罩，中间图片仅作参考。只修改白色区域，黑色区域保持原样，灰色边缘平滑过渡。保持原图构图和比例，不要输出遮罩。';
      task = { ...task, prompt };
    }
    if (!selection.callScript) {
      try { return await generateBuiltin(task, signal, imageUrls, send, hosted); }
      catch (error) {
        // Provider diagnostics can echo input URLs. Do not store temporary links in task history.
        if (hosted && typeof error?.message === 'string') {
          error.message = error.message.replace(/\/r\/[A-Za-z0-9_-]{16,}(?:\.[a-z]+)?/g, '/r/[临时图片]');
          if (error.code === 'CUSTOM_API_UPSTREAM_400' && /file_?data|file_?uri|image_url/i.test(error.message)) {
            error.message = '渠道未接受参考图链接（HTTP 400）。请在偏好设置中关闭「本地 URL 图床」后重试。';
          }
        }
        throw error;
      }
    }
    let nativeResult;
    const received = new Set();
    const result = await invokeModelScript(selection, { capability: kind, feature, prompt, images: imageUrls, options: parameters, ...(extraVideo ? { references: refs } : {}) }, {
      request: send, getKey, signal, received, timeout,
      native: async (overrides, requestSignal) => {
        nativeResult = await generateBuiltin({ ...task,
          prompt: scriptPrompt(overrides?.prompt, prompt),
          parameters: scriptOptions(overrides?.options, parameters, kind, selection.model),
        }, requestSignal, imageUrls, send);
        const { authorize, ...result } = nativeResult;
        return result;
      },
    });
    const media = scriptMediaResult(result, kind, nativeResult, selection, received, task.imagePreferences?.transport);
    if (media.status === 'processing' && !media.upstreamTaskId) throw desktopError('调用脚本未返回视频任务编号。', 'DESKTOP_VIDEO_ID', 502);
    return media;
  }

  async function generateBuiltin(task, signal, imageUrls, send, hosted = null) {
    const { selection, parameters, kind, prompt } = task;
    const transport = task.imagePreferences?.transport || 'auto';
    const config = modelConfig(selection);
    const key = await getKey(selection);
    const model = selection.model;
    if (kind === 'video' && isExtraVideoAdapter(model.adapter)) {
      return runExtraVideo(task, { request: (url, options) => send(selection, url, options), key, readMedia, signal });
    }
    if (kind === 'image' && isExtraImageAdapter(model.adapter)) {
      return generateExtraImage(model.adapter, {
        model: model.model, prompt, parameters, imageUrls, transport,
        request: (path, options) => send(selection, joinCustomApiUrl(config.baseUrl, path), {
          ...options, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, signal,
        }),
      });
    }
    if (kind === 'video' && model.adapter === 'gemini-video') {
      const videoImage = value => {
        const { bytes, mime } = dataMedia(value);
        return { bytesBase64Encoded: bytes.toString('base64'), mimeType: mime };
      };
      if (imageUrls.length > 3) throw desktopError('Gemini 视频模板最多支持 3 张参考图');
      const instance = { prompt };
      if (task.feature === 'image-to-video' && imageUrls[0]) instance.image = videoImage(imageUrls[0]);
      if (task.feature === 'reference-to-video') instance.referenceImages = imageUrls.map(value => ({ image: videoImage(value), referenceType: 'asset' }));
      const url = joinCustomApiUrl(config.baseUrl, '/v1beta/models/{model}:predictLongRunning', { model: model.model });
      const response = await send(selection, url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ instances: [instance], parameters: { aspectRatio: parameters.ratio, durationSeconds: parameters.duration, resolution: parameters.resolution } }), signal });
      const payload = JSON.parse(await limitedResponse(response, 1024 * 1024));
      if (!/^models\/[A-Za-z0-9._-]+\/operations\/[A-Za-z0-9._-]+$/.test(payload.name || '')) throw desktopError('Gemini 未返回视频任务编号', 'DESKTOP_VIDEO_ID', 502);
      return { status: 'processing', upstreamTaskId: payload.name, urls: [] };
    }
    if (model.adapter === 'openai-images') {
      const profile = desktopGptImageProfile(model);
      const resolutions = profile?.resolutions ?? ['1K'];
      if (!resolutions.includes(parameters.resolution)) throw desktopError(`该 Images 模型可用分辨率：${resolutions.join('、')}`);
      let reference;
      if (parameters.ratio === 'auto' && parameters.resolution !== '1K' && imageUrls.length && !task.pluginMedia && !selection.callScript) {
        const info = await sharp(dataMedia(imageUrls[0]).bytes).metadata();
        reference = info.autoOrient || info;
      }
      const size = imageSizeForRatio(parameters.ratio, parameters.resolution, reference);
      if (!size) throw desktopError('请选择当前模型支持的宽高比和分辨率');
      const multipart = imageUrls.length > 0;
      const url = joinCustomApiUrl(config.baseUrl, multipart ? config.image.editPath : config.image.generationPath);
      const headers = key ? { Authorization: `Bearer ${key}` } : {};
      // 透明背景与 SVG 按协议落到不同字段：OpenAI 走 background / output_format。
      const output = resolveImageOutputFields('openai-images', { background: parameters.background, acceptSvg: parameters.acceptSvg === true });
      const fields = { model: model.model, prompt: withPromptHints(prompt, output.promptHints), size, n: parameters.count, ...(parameters.quality ? { quality: parameters.quality } : {}) };
      if (imageBackgroundMode(model.adapter, model.model) === 'images' && ['opaque', 'transparent'].includes(parameters.background)) {
        Object.assign(fields, output.fields);
      }
      // Native GPT Image has a fixed base64 transport; compatible gateways may offer a choice.
      if (transport !== 'auto' && !(profile && new URL(config.baseUrl).hostname === 'api.openai.com')) {
        fields.response_format = transport === 'url' ? 'url' : 'b64_json';
      }
      let body;
      if (multipart) {
        body = new FormData();
        for (const [name, value] of Object.entries(fields)) body.set(name, String(value));
        for (const [index, value] of imageUrls.entries()) {
          const { bytes, mime } = task.pluginMedia ? value : dataMedia(value);
          const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
          if (!extension) throw desktopError('OpenAI Images 编辑模板支持 PNG、JPEG 和 WebP');
          body.append('image[]', new Blob([bytes], { type: mime }), `reference-${index}.${extension}`);
        }
        if (task.feature === 'masked-edit') {
          const normalized = await editMask(task,imageUrls[0]);
          if (!normalized.openAiMask) throw desktopError('局部编辑需要有效选区或遮罩');
          body.set('mask', new Blob([Buffer.from(normalized.openAiMask.base64, 'base64')], { type: 'image/png' }), 'mask.png');
        }
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(fields);
      }
      const result = parseCustomMediaResult(JSON.parse(await limitedResponse(await send(selection, url, { method: 'POST', body, headers, signal }), 128 * 1024 * 1024)), kind, { svg: true, transport });
      return !task.pluginMedia && !selection.callScript && size !== 'auto' ? {...result,requestedSize:size} : result;
    }
    const layered = kind === 'image' && model.adapter === 'gemini-image' && geminiSvgLayering(model.model, parameters.acceptSvg);
    const imagePrompt = kind === 'image' && parameters.acceptSvg && !layered
      ? withPromptHints(prompt, ['优先返回可编辑的静态 SVG 源码，使用独立的 <svg xmlns="http://www.w3.org/2000/svg"> 和分组路径，不嵌入位图。若渠道不支持 SVG，请返回原始图片。'])
      : prompt;
    const request = buildCustomMediaRequest({ kind, prompt: imagePrompt, parameters: { ...parameters, imageUrls }, snapshot: { config } }, key, hosted);
    if (!key) delete request.headers.Authorization;
    const response = await send(selection, request.url, { method: 'POST', headers: request.headers, body: request.body, signal });
    const result = parseCustomMediaResult(JSON.parse(await limitedResponse(response, 128 * 1024 * 1024)), kind, { svg: kind === 'image', transport });
    if (kind === 'video') {
      if (result.urls.length) return { ...result, authorize: true };
      const id = videoTaskId(result.upstreamTaskId);
      if (result.status === 'completed') {
        return { ...result, urls: [joinCustomApiUrl(config.baseUrl, config.video.contentPath, { task_id: id })], authorize: true };
      }
    }
    return result;
  }

  async function poll(task, signal) {
    const { selection, upstreamTaskId, parameters, feature } = task;
    if (!selection.callScript) return pollBuiltin(task, signal);
    let nativeResult;
    const received = new Set();
    const result = await invokeModelScript(selection, { capability: 'video', feature, taskId: upstreamTaskId, options: parameters }, {
      request: requestFor, getKey, signal, received,
      native: async (_overrides, requestSignal) => {
        nativeResult = await pollBuiltin(task, requestSignal);
        const { authorize, ...result } = nativeResult;
        return result;
      },
    });
    return scriptMediaResult(result, 'video', nativeResult, selection, received);
  }

  async function pollBuiltin(task, signal) {
    const { selection, upstreamTaskId } = task;
    const config = modelConfig(selection);
    const key = await getKey(selection);
    if (isExtraVideoAdapter(selection.model.adapter)) {
      return runExtraVideo(task, { request: (url, options) => requestFor(selection, url, options), key, readMedia, signal }, true);
    }
    if (selection.model.adapter === 'gemini-video') {
      const path = joinCustomApiUrl(config.baseUrl, `/v1beta/${upstreamTaskId}`);
      const result = JSON.parse(await limitedResponse(await requestFor(selection, path, { headers: { 'x-goog-api-key': key }, signal }), 1024 * 1024));
      if (result.error) throw desktopError('Gemini 视频生成失败', 'DESKTOP_VIDEO_FAILED', 502);
      if (!result.done) return { status: 'processing', progress: Number(result.metadata?.progressPercent) || 0 };
      const urls = (result.response?.generateVideoResponse?.generatedSamples || []).map(sample => sample.video?.uri).filter(Boolean);
      if (!urls.length) throw desktopError('Gemini 未返回视频文件', 'DESKTOP_VIDEO_MISSING', 502);
      return { status: 'completed', urls, authorize: true };
    }
    const id = videoTaskId(upstreamTaskId);
    const url = joinCustomApiUrl(config.baseUrl, config.video.statusPath, { task_id: id });
    const result = parseCustomMediaResult(JSON.parse(await limitedResponse(await requestFor(selection, url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal }), 1024 * 1024)), 'video');
    if (result.status === 'completed' && !result.urls.length) {
      result.urls = [joinCustomApiUrl(config.baseUrl, config.video.contentPath, { task_id: id })];
    }
    if (result.status === 'completed') result.authorize = true;
    return result;
  }

  async function probe(selection, signal) {
    const { connection, model } = selection;
    const config = modelConfig(selection);
    const key = await getKey(selection);
    const headers = key ? (connection.protocol === 'gemini' ? { 'x-goog-api-key': key } : connection.protocol === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` }) : {};
    const suffix = connection.protocol === 'gemini' ? '/v1beta/models/{model}' : `/v1/models/${encodeURIComponent(model.model)}`;
    const endpoint = joinCustomApiUrl(config.baseUrl, suffix, { model: model.model });
    let response = await requestFor(selection, endpoint, { headers, signal, timeout: 20_000 });
    if ([404, 405].includes(response.status) && connection.protocol !== 'gemini') {
      await response.body?.cancel().catch(() => {});
      response = await requestFor(selection, joinCustomApiUrl(config.baseUrl, '/v1/models'), { headers, signal, timeout: 20_000 });
      const catalog = JSON.parse(await limitedResponse(response, 4 * 1024 * 1024));
      if (!(catalog.data || []).some(row => row.id === model.model)) throw desktopError('此连接的模型目录中未找到该模型', 'DESKTOP_MODEL_NOT_LISTED', 404);
      return { model: model.model, verification: 'catalog' };
    }
    await limitedResponse(response, 4 * 1024 * 1024);
    return { model: model.model, verification: 'catalog' };
  }
  const previewAudio = (selection, input, signal) => generateAudioPreview(selection, input, {
    request: requestFor, getKey, download, signal,
  });
  return { generate, poll, agent, probe, discover, download, inputImages, inputVideos, platformInput, platformImages, readMedia, previewAudio };
}
