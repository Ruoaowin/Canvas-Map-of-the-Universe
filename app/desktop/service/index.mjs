import express from 'express';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createCanvasProjectRoutes } from '../../server/routes/canvas-projects.js';
import { createProjectArchive } from './project-archive.mjs';
import {createEditStore} from './editor.js';
import { createCanvasProjectService } from '../../server/services/canvas-project-service.js';
import { desktopAudioFeature } from '../../shared/desktop-model-config.js';
import { defaultResultPreferences, resultPreferenceError, RESULT_FORMATS } from '../../shared/canvas-result-preferences.js';
import { createDesktopPlatform } from '../platform/platform.mjs';
import { createSyncRouter } from '../platform/sync.mjs';
import { createAssetsRouter, dataMedia } from './assets.js';
import { registerChat } from './chat.js';
import { createRegistry } from './model-registry.mjs';
import * as agentImages from './agent-image-context.js';
import { createImageBatchService } from './batch-image-service.js';
import { createBatchAcceptanceReviewer } from './batch-acceptance.js';
import { createMediaSelectionService } from './media-selection.js';
import { createModelAwareness } from './model-awareness.js';
import { createAssetCatalog } from './asset-catalog.js';
import { createAssetAnalysisService } from './asset-analysis.js';
import { createLocalPathMaterials } from './local-path-materials.js';
import { connectionForModel, createModelService, normalizeBase } from './models.js';
import { createPromptLibrary } from './prompts.js';
import { createPromptCovers } from './prompt-covers.js';
import { downloadRemoteMedia } from './media-proxy.js';
import { saveVisibleOriginal } from './image-original-file.js';
import { exportAssetOriginals } from './asset-export.mjs';
import { desktopError, openAssets, openStore } from './store.js';
import { createTaskService, taskRuntimeConfig, upgradeTaskRuntimeConfig, TASK_CONCURRENCY_MAX } from './tasks.js';
import { createUpstream } from './upstream.js';
import { createReferenceHost } from './reference-host.js';
import { prepareReferences } from './reference-images.js';
import { referencePreferences, referencePreferenceError } from '../../shared/reference-preferences.js';
import { createMemoryService } from './memory.js';
import { registerMemoryRoutes } from './memory-routes.js';
import { createPluginHost } from './plugins/host.mjs';
import { proofRenderer } from '../../../plugins/tuke-1.4.2/client/render-layers.mjs';

const localUser = Object.freeze({ id: 'desktop', name: '本机用户', username: '本机用户', roles: [], desktop: true });
const json = response => response.ok ? response.json() : response.body?.cancel().then(() => ({})) || {};
const error = (message, code, status) => desktopError(message, code, status);

function openVault(store, sealSecret, openSecret) {
  return {
    get(id) {
      const sealed = store.read('encryptedSecret', id)?.sealed;
      if (!sealed) return '';
      try { return openSecret(sealed); }
      catch { throw desktopError('当前工作台环境无法解密本地凭据，请在此环境重新配置对应渠道或账号。', 'DESKTOP_VAULT_UNAVAILABLE', 409); }
    },
    set(id, value) { return store.write('encryptedSecret', id, { sealed: sealSecret(value) }); },
    delete(id) { return store.remove('encryptedSecret', id); },
  };
}

export async function startDesktopService({ dataDir, sessionToken, sealSecret, openSecret, recordCreativeTask, openExternal, cloudOrigin, platform: providedPlatform, promptLibraryFile, agentImageContracts = agentImages, pluginTrust = [], pluginWorkerPath, pluginPolicies=[], allowUnsignedPlugins=false, appVersion, modelRegistry=false }) {
  if (!dataDir || typeof sessionToken !== 'string' || sessionToken.length < 24 || typeof sealSecret !== 'function' || typeof openSecret !== 'function') throw new Error('Desktop service configuration incomplete');
  dataDir = resolve(dataDir);
  const store = openStore(dataDir);
  const credentials = openVault(store, sealSecret, openSecret);
  const assets = openAssets(dataDir, store);
  const platform = providedPlatform || createDesktopPlatform({ vault: credentials, openExternal, cloudOrigin });
  const projects = createCanvasProjectService({ dataDir, ownsAsset: (_userId, id) => Boolean(assets.get(id)) });
  const editor=createEditStore({projects,assets,store,dataDir});
  const plugins = await createPluginHost({dir:join(dataDir,'plugins-v1'),projects,assets,userId:localUser.id,trust:pluginTrust,policies:pluginPolicies,workerPath:pluginWorkerPath,appVersion,allowUnsigned:allowUnsignedPlugins,
    renderProof:proofRenderer('98679a4063626ca4a529eea08af906522c246a887a9b3f07cb521a81773b4427')});
  const prompts = createPromptLibrary({ file: promptLibraryFile });
  const covers = createPromptCovers({ dir: join(dataDir, 'prompt-covers'), allowedHosts: prompts.coverHosts });
  function originalRecord(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw error('素材标识无效。', 'DESKTOP_ASSET_INVALID', 400);
    const record = assets.get(id);
    if (!record) throw error('本机缺少该素材。', 'DESKTOP_ASSET_MISSING', 404);
    return record;
  }
  const storage = {
    async summary() { return { ...assets.folders.summary(store.gallery.totals()), coverCache: await covers.usage() }; },
    locateOriginal(id) { return assets.locate(originalRecord(id)).path; },
    exportOriginals(directory, ids) {
      return exportAssetOriginals(directory, ids, id => {
        const record = originalRecord(id);
        return { ...assets.locate(record), name: record.name, kind: record.kind };
      });
    },
    choose: assets.folders.choose,
    reveal: assets.folders.reveal,
    async prepareImageFile(assetId, picturesDir) {
      if (typeof assetId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(assetId)) {
        throw error('图片标识无效。', 'DESKTOP_ASSET_INVALID', 400);
      }
      const asset = assets.get(assetId);
      if (!asset || asset.kind !== 'image') throw error('这张图片尚未保存到本机，或原文件已移除。', 'DESKTOP_ASSET_MISSING', 404);
      return saveVisibleOriginal(asset, assets.locate(asset), picturesDir);
    },
    clearCovers: covers.clear,
  };
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const supplied = Buffer.from(req.get('x-walangx-desktop-session') || '');
    const required = Buffer.from(sessionToken);
    if (supplied.length !== required.length || !timingSafeEqual(supplied, required)) return res.status(403).json({ error: '本地会话无效' });
    req.user = localUser;
    res.set('X-Content-Type-Options', 'nosniff');
    return next();
  });
  let activeWrites = 0;
  let restartHeld = false;
  function liveUpdateBlockReason() {
    if (imageBatches?.hasWork() || store.hasActiveGeneration() || plugins.busy()) return 'generation';
    return activeWrites > 0 ? 'busy' : '';
  }
  app.use((req, res, next) => {
    if (restartHeld) return res.status(503).json({ ok: false, error: '工作台正在应用更新，请稍候', code: 'DESKTOP_UPDATING' });
    if (['GET', 'HEAD'].includes(req.method)) return next();
    activeWrites++;
    let released = false;
    const release = () => { if (!released) { released = true; activeWrites--; } };
    res.once('finish', release);
    res.once('close', release);
    return next();
  });
  const memory = createMemoryService(store);
  const resolveMemoryAccount = epoch => platform.memoryAccount ? platform.memoryAccount(epoch) : null;
  registerMemoryRoutes(app, { memory, resolveAccount:resolveMemoryAccount });
  app.post('/api/desktop/plugins/v1/rpc',express.json({limit:'1mb'}),async(req,res)=>{
    res.set('Cache-Control','no-store').json(await plugins.rpc(req.body));
  });
  app.get('/api/desktop/plugins/v1/preview/:projectId/:ref',async(req,res)=>{
    try {
      const bytes=await plugins.preview(req.params.projectId,req.params.ref);
      res.set('Cache-Control','no-store').type('image/png').send(bytes);
    }catch{res.status(404).end()}
  });
  app.use(express.json({ limit: '125mb' }));
  let cachedCatalog;
  let inFlightCatalog;
  const noPlatform = { models: [], routes: {} };
  async function signedInPlatformAccount() {
    const status = await platform.status().catch(() => null);
    return status?.connected && status.account?.id ? status.account : null;
  }
  async function loadPlatformCatalog() {
    const account = await signedInPlatformAccount();
    if (!account) return noPlatform;
    if (cachedCatalog?.id === account.id && Date.now() - cachedCatalog.time < 20_000) return cachedCatalog.data;
    if (inFlightCatalog?.id === account.id) return inFlightCatalog.promise;
    const requested = {
      id: account.id,
      promise: (async () => {
        try {
          const options = { expectedAccountId: account.id };
          const [catalog, route] = await Promise.all(['/api/models', '/api/function-routes'].map(path => platform.request(path, options).then(json)));
          if ((await signedInPlatformAccount())?.id !== account.id) return noPlatform;
          const data = { ...catalog, models: catalog.models || [], routes: route.routes || {}, accountId: account.id };
          cachedCatalog = { id: account.id, time: Date.now(), data };
          return data;
        } catch {
          if ((await signedInPlatformAccount())?.id !== account.id) return noPlatform;
          return cachedCatalog?.id === account.id ? cachedCatalog.data : { ...noPlatform, accountId: account.id };
        }
      })(),
    };
    inFlightCatalog = requested;
    try { return await requested.promise; } finally { if (inFlightCatalog === requested) inFlightCatalog = undefined; }
  }
  const registry=modelRegistry?createRegistry({store,load:typeof modelRegistry==='function'?modelRegistry:undefined}):null;
  const models = createModelService({ store, credentials, getPlatformCatalog: loadPlatformCatalog, registry });
  const refreshProfiles=()=>{if(registry)registry.schedule(store.list('connection').flatMap(c=>c.models.map(m=>m.model)))};
  const profileTimer=registry?setInterval(refreshProfiles,3600000).unref():null;
  app.post('/api/desktop/model-profile',(req,res)=>{
    const model=req.body?.model;
    if(typeof model!=='string'||!model.trim()||model.length>200)throw error('模型标识无效','INVALID_MODEL',400);
    registry?.schedule([model]);
    res.set('Cache-Control','no-store').json({ok:true,profile:registry?.lookup(model)??{status:'disabled'},registry:registry?.stats()});
  });
  const referenceHost = createReferenceHost();
  const readReferencePrefs = () => referencePreferences(store.read('preferences', 'referenceImages'));
  const upstream = createUpstream({ assets, credentials, store, referenceHost });
  const resultPreferences = () => {
    const saved = store.read('preferences', 'canvasResults');
    return resultPreferenceError(saved) ? defaultResultPreferences() : { transport: 'auto', autoExpandSvgLayers: false, ...saved };
  };
  const savedRuntime = store.read('preferences', 'runtime');
  const upgradedRuntime = upgradeTaskRuntimeConfig(savedRuntime);
  if (upgradedRuntime) store.write('preferences', 'runtime', upgradedRuntime);
  const runtimePreferences = () => taskRuntimeConfig(store.read('preferences', 'runtime'));
  const tasks = createTaskService({ store, assets, models, upstream, platform, recordUsage: recordCreativeTask, resultPreferences, referencePreferences: readReferencePrefs, runtimePreferences });
  const mediaSelection = createMediaSelectionService({ store, models });
  const modelAwareness = createModelAwareness({ models });
  plugins.attachMedia({tasks,models,awareness:modelAwareness,platform,store,upstream});
  const assetCatalog = createAssetCatalog({ store, assets });
  const localPathMaterials = createLocalPathMaterials({ store });
  // Drop only the obsolete body-copy records created by the retired API.
  // Original user files live outside the database and are never touched.
  for (const legacyDocument of store.list('documentMaterial')) store.remove('documentMaterial',legacyDocument.id);
  const assetAnalysis = createAssetAnalysisService({ store, assets, catalog:assetCatalog, analyze:async ({items,prompt,signal})=>{
    const selection=await models.select('vision');
    if(selection?.source!=='custom' || !selection.model?.capabilities?.includes('vision')) throw Object.assign(new Error('当前仅支持已配置的本机视觉模型进行分片分析'),{code:'DESKTOP_ANALYSIS_MODEL_UNAVAILABLE'});
    const urls=await upstream.inputImages(items,signal);
    const result=await upstream.agent(selection,[{role:'user',content:[{type:'text',text:`${prompt}\n请按输入顺序逐项标明素材，只报告可确认的观察。`},...urls.map(url=>({type:'image_url',image_url:{url}}))]}],{signal,onEvent:()=>{},tools:[],maxTokens:2048});
    return {text:String(result.content||'').slice(0,32000)};
  }, aggregate:async ({prompt,shards,signal})=>{
    const selection=await models.select('agent');
    if(selection?.source!=='custom') throw Object.assign(new Error('当前仅支持已配置的本机文本模型进行跨片汇总'),{code:'DESKTOP_ANALYSIS_MODEL_UNAVAILABLE'});
    const evidence=shards.map(shard=>({shard:shard.index,items:shard.items.map(item=>item.refId),observation:shard.result?.text||''}));
    const result=await upstream.agent(selection,[{role:'system',content:'你是素材观察汇总器。只依据给定分片结果，合并同类信息、标明冲突与不确定项，不补造未观察的细节。'},{role:'user',content:`原始分析要求：${prompt}\n以下是全部真实完成的分片观察，请给出跨片统一报告：\n${JSON.stringify(evidence)}`}],{signal,onEvent:()=>{},tools:[],maxTokens:4096});
    return {text:String(result.content||'').slice(0,48000)};
  }, resolveBudget:async ()=>{
    const selection=await models.select('vision');if(selection?.source!=='custom'||!selection.model?.capabilities?.includes('vision'))throw Object.assign(new Error('当前视觉路由不支持声明式分片预算'),{code:'DESKTOP_ANALYSIS_MODEL_UNAVAILABLE'});
    const declared=Number(selection.model.maxReferenceImages??selection.model.capabilitySpec?.inputs?.referenceImages?.max);
    const analyzerKey=`custom:${selection.modelId||selection.model?.id||selection.connection?.model||'vision'}:${declared||'undeclared'}`;
    if(Number.isInteger(declared)&&declared>0)return{itemsPerShard:Math.min(8,declared),limit:declared,source:'declared-vision-input-limit',analyzerKey};
    return{itemsPerShard:4,source:'conservative-default-unknown-model-limit',analyzerKey};
  }});
  // Task 1 supplies this shared production contract. No inferred account or offline fallback.
  const imageBatches = createImageBatchService({ store, tasks, reviewCompletion: createBatchAcceptanceReviewer({ models, upstream }), resolveAccount: () => {
    if (typeof agentImageContracts.resolveAgentAccount !== 'function') throw error('批量任务账号核验暂不可用', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE', 503);
    return agentImageContracts.resolveAgentAccount(platform);
  } });
  const media = await createAssetsRouter({
    assets, dataDir, readRemote: (url, { signal }) => downloadRemoteMedia(url, { signal, timeout: 30_000 }),
  });
  const janitor = setInterval(() => void models.clearUnusedCredentials().catch(() => {}), 60_000);
  janitor.unref();

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.get('/auth/me', (_req, res) => res.json(localUser));
  app.get('/api/prompts', (_req, res) => res.json({ items: [], sources: [], tags: [], total: 0, page: 1, pageSize: 24 }));
  app.use('/api/canvas/projects', createCanvasProjectRoutes({ service: projects }));
  app.use('/api/canvas/images', media.router);
  app.get('/api/desktop/projects/:id/chat', async (req, res) => {
    if (!await projects.get(localUser.id, req.params.id)) throw error('项目不存在', 'DESKTOP_PROJECT_MISSING', 404);
    res.json({ ok: true, ...store.chat(req.params.id) });
  });
  app.put('/api/desktop/projects/:id/chat', async (req, res) => {
    if (!await projects.get(localUser.id, req.params.id)) throw error('项目不存在', 'DESKTOP_PROJECT_MISSING', 404);
    const { messages, summary, sessionId } = req.body || {};
    if (!Array.isArray(messages) || messages.length > 500 || JSON.stringify(req.body).length > 10 * 1024 * 1024) throw error('项目对话过长', 'DESKTOP_CHAT_SIZE', 413);
    const tree=req.body.tree;
    if (tree && (!tree.current?.id || !Array.isArray(tree.archives) || tree.archives.length>99 || tree.archives.some(row=>!row?.id || !Array.isArray(row.messages) || row.messages.length>500))) throw error('会话树数据无效','DESKTOP_CHAT_TREE',400);
    const chat = store.saveChat(req.params.id, { ...(tree?{tree}:{}), messages, summary: String(summary || '').slice(0, 12000), sessionId: String(sessionId || '').slice(0, 120) });
    res.json({ ok: true, ...chat });
  });
  const syncProjects = {
    get: id => projects.get(localUser.id, id),
    list: () => projects.list(localUser.id),
    create: input => projects.create(localUser.id, input),
    async replace(id, input) {
      const result = await projects.save(localUser.id, id, input);
      if (!result) throw error('项目不存在', 'DESKTOP_PROJECT_MISSING', 404);
      return result.project;
    },
  };
  const sync = createSyncRouter({ store, projects: syncProjects, assets, platform });
  app.use('/api/desktop/sync', sync.router);

  app.get('/api/desktop/platform', async (_req, res) => res.json(await platform.status()));
  app.post('/api/desktop/platform/start', async (_req, res) => res.json(await platform.start()));
  app.post('/api/desktop/platform/poll', async (_req, res) => {
    const state = await platform.poll();
    if (state.status === 'connected') void sync.retry();
    res.json(state);
  });
  app.post('/api/desktop/platform/open', async (_req, res) => res.json(await platform.openApproval() || { ok: true }));
  app.post('/api/desktop/platform/logout', async (_req, res) => { cachedCatalog = undefined; res.json(await platform.disconnect()); });
  const referenceState = () => ({ referenceImages: readReferencePrefs(), referenceHost: referenceHost.status() });
  app.get('/api/desktop/settings', (_req, res) => res.json({ ok: true, ...models.settings(), canvasResults: resultPreferences(), ...referenceState() }));
  app.get('/api/desktop/settings/runtime', (_req, res) => res.json({ ok: true, ...tasks.runtimeInfo(), limits: { maxConcurrentTasks: TASK_CONCURRENCY_MAX } }));
  app.put('/api/desktop/settings/runtime', (req, res) => {
    const value = req.body?.maxConcurrentTasks;
    if (!Number.isInteger(value) || value < 1 || value > TASK_CONCURRENCY_MAX) throw error(`并发任务数需为 1–${TASK_CONCURRENCY_MAX} 的整数`, 'DESKTOP_TASK_SETTINGS_INVALID', 400);
    const runtime = { maxConcurrentTasks:value };
    for (const key of ['maxConcurrentPerChannel','maxConcurrentPerModel','requestsPerMinute','channelRequestsPerMinute','modelRequestsPerMinute']) {
      const amount=req.body?.[key];if(amount===undefined||amount===null)continue;
      const maximum=key.startsWith('maxConcurrent')?TASK_CONCURRENCY_MAX:10000;
      if(!Number.isInteger(amount)||amount<1||amount>maximum)throw error(`${key} 需为 1–${maximum} 的整数`,'DESKTOP_TASK_SETTINGS_INVALID',400);
      runtime[key]=amount;
    }
    store.write('preferences', 'runtime', runtime);
    res.json({ ok: true, ...tasks.runtimeInfo(), limits: { maxConcurrentTasks: TASK_CONCURRENCY_MAX } });
  });
  app.put('/api/desktop/settings/reference-images', async (req, res) => {
    const issue = referencePreferenceError(req.body);
    if (issue) throw error(issue, 'DESKTOP_REFERENCE_SETTINGS', 400);
    await referenceHost.configure(req.body, next => store.write('preferences', 'referenceImages', next));
    res.json({ ok: true, ...referenceState() });
  });
  app.get('/api/desktop/reference-host', (_req, res) => res.json({ ...referenceHost.status(), public: Boolean(readReferencePrefs().publicBase) }));
  app.post('/api/desktop/reference-host/check', async (_req, res) => {
    res.json({ ok: true, base: await referenceHost.check() });
  });
  app.post('/api/desktop/reference-host/link', async (req, res) => {
    const prefs = readReferencePrefs();
    if (!prefs.hostEnabled || !referenceHost.status().running) throw error('本地 URL 图床未开启。', 'DESKTOP_REFERENCE_HOST', 409);
    const id = req.body?.assetId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || assets.get(id)?.kind !== 'image') {
      throw error('请选用已保存的本机图片。', 'DESKTOP_ASSET_MISSING', 404);
    }
    const signal = AbortSignal.timeout(30_000);
    const rows = await prepareReferences([await upstream.readMedia({ assetId: id }, signal)], prefs, { signal });
    const [link] = await referenceHost.publish(rows, prefs, { manual: true, remote: Boolean(prefs.publicBase), signal });
    res.set('Cache-Control', 'no-store').json({ ok: true, ...link });
  });
  app.put('/api/desktop/settings/canvas-results', (req, res) => {
    const issue = resultPreferenceError(req.body);
    if (issue) throw error(issue, 'DESKTOP_RESULT_PREFERENCES', 400);
    const formats = RESULT_FORMATS.map(item => item.id).filter(id => req.body.formats.includes(id));
    const saved = store.write('preferences', 'canvasResults', {
      formats, transport: req.body.transport ?? 'auto', timeoutSeconds: req.body.timeoutSeconds,
      autoExpandSvgLayers: req.body.autoExpandSvgLayers ?? resultPreferences().autoExpandSvgLayers,
    });
    res.json({ ok: true, canvasResults: saved });
  });
  app.get('/api/desktop/call-scripts', (_req, res) => res.json({ ok: true, ...models.callScripts.list() }));
  app.get('/api/desktop/call-scripts/export', (req, res) => res.json(models.callScripts.export(typeof req.query.id === 'string' ? req.query.id : '')));
  app.put('/api/desktop/call-scripts/:id', async (req, res) => res.json({ ok: true, script: await models.callScripts.save(req.params.id, req.body) }));
  app.delete('/api/desktop/call-scripts/:id', async (req, res) => { await models.callScripts.remove(req.params.id); res.json({ ok: true }); });
  app.post('/api/desktop/call-scripts/import', async (req, res) => res.json({ ok: true, ...await models.callScripts.import(req.body) }));
  // 提示词封面按数据集 ID 查找，只由本机服务在指定的封面源取图。
  app.get('/api/desktop/prompts/cover/:id', async (req, res) => {
    const item = prompts.itemById(req.params.id);
    if (!item?.coverUrl) return res.status(404).json({ error: '该提示词没有封面' });
    try {
      const result = await covers.get(item.id, item.coverUrl);
      res.setHeader('Content-Type', result.mime);
      res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
      return res.send(result.bytes);
    } catch (cause) {
      const status = cause?.code === 'COVER_HOST_BLOCKED' ? 415 : 502;
      return res.status(status).json({ error: cause?.message || '封面获取失败' });
    }
  });
  app.get('/api/desktop/prompts/recommendations', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, cards: await prompts.recommendations(req.query.exclude, covers.cachedIds) });
  });
  app.get('/api/desktop/prompts/showcase', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await prompts.showcase(req.query.source, covers.cachedIds));
  });
  // 提示词库：本机 JSON（与站上同源），离线可用
  app.get('/api/desktop/prompts', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(prompts.query({
      page: req.query.page,
      pageSize: req.query.pageSize,
      q: req.query.q,
      source: req.query.source,
      tag: req.query.tag,
    }));
  });
  app.put('/api/desktop/channels/:id', async (req, res) => res.json({ ok: true, channel: await models.saveChannel(req.params.id, req.body || {}) }));
  app.delete('/api/desktop/channels/:id', async (req, res) => { await models.removeChannel(req.params.id); res.json({ ok: true }); });
  app.put('/api/desktop/connections/:id', async (req, res) => res.json({ ok: true, connection: await models.save(req.params.id, req.body || {}) }));
  app.delete('/api/desktop/connections/:id', async (req, res) => { await models.remove(req.params.id); res.json({ ok: true, routes: models.settings().routes }); });
  app.post('/api/desktop/connections/:id/discover', async (req, res) => {
    const previous = models.get(req.params.id);
    const baseUrl = normalizeBase(req.body?.baseUrl ?? previous?.baseUrl);
    const protocol = String(req.body?.protocol ?? previous?.protocol ?? '');
    if (!['openai', 'anthropic', 'gemini'].includes(protocol)) throw error('请选择模型列表格式', 'DESKTOP_MODEL_CONFIG_INVALID', 400);
    const matches = previous?.baseUrl === baseUrl && (previous.channelId || previous.protocol === protocol);
    const key = req.body?.key ?? (matches && previous.credential ? await credentials.get(previous.credential) : '');
    if (typeof key !== 'string' || key.length > 4096 || /[\r\n\0]/.test(key)) throw error('API Key 格式无效', 'DESKTOP_MODEL_CONFIG_INVALID', 400);
    const discovered=await upstream.discover({ baseUrl, protocol, key: key.trim() });
    if(registry&&discovered.length){
      if(!registry.stats().count)await Promise.race([registry.schedule([discovered[0].id]),new Promise(resolve=>setTimeout(resolve,1200).unref())]);
      for(const row of discovered){const hit=registry.match(row.id);if(hit.status==='matched')row.archive={name:hit.name,maker:hit.maker,type:hit.type}}
    }
    res.json({ ok: true, models:discovered });
  });
  app.post('/api/desktop/connections/:id/probe', async (req, res) => {
    const connection = models.get(req.params.id);
    const model = connection?.models.find(row => row.id === req.body?.modelId);
    if (!model) throw error('请保存后选择要探测的模型', 'DESKTOP_MODEL_CONFIG_INVALID', 400);
    res.json({ ok: true, ...await upstream.probe({ connection: connectionForModel(connection, model), model }) });
  });
  app.post('/api/desktop/connections/:id/audio-preview', async (req, res) => {
    const selection = models.savedModel(req.params.id, req.body?.modelId);
    if (!selection.model.capabilities.includes(desktopAudioFeature)) {
      throw error('当前模型未配置音频协议。', 'DESKTOP_AUDIO_MODEL_REQUIRED', 400);
    }
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(90_000)]);
    const audio = await upstream.previewAudio(selection, req.body, signal);
    res.set('Cache-Control', 'no-store').type(audio.mime).send(audio.bytes);
  });
  app.put('/api/desktop/routes/:feature', async (req, res) => res.json({ ok: true, route: await models.saveRoute(req.params.feature, req.body || {}) }));
  app.get(['/api/models', '/api/models/available', '/api/models/recommend'], async (req, res) => {
    const { accountId: _accountId, ...catalog } = await models.catalog();
    const filtered = req.query.role ? catalog.models.filter(row => row.role === req.query.role) : catalog.models;
    const model = filtered.find(row => row.id === catalog.defaultModelId) || filtered[0] || null;
    res.json({ ...catalog, ok: true, models: filtered, model, modelId: model?.id || '' });
  });
  app.get('/api/function-routes', async (_req, res) => res.json({ ok: true, routes: await models.functionRoutes() }));

  const taskBases = ['/api/desktop/tasks', '/api/me/custom-api/tasks'];
  app.get('/api/desktop/creative-targets/:id', (req,res)=>{const target=tasks.getCreativeTarget(req.params.id);if(!target)throw error('创作目标不存在','DESKTOP_CREATIVE_TARGET_MISSING',404);res.json({target});});
  app.post('/api/desktop/creative-targets/:id/adopt', (req,res)=>res.json({target:tasks.adoptOutput(req.params.id,req.body?.outputId)}));
  app.post(taskBases, async (req, res) => res.json({ ok: true, task: tasks.view(await tasks.create(req.body?.kind, req.body || {})) }));
  app.get(taskBases.map(path => `${path}/:id`), async (req, res) => res.json({ ok: true, task: tasks.view(await tasks.status(req.params.id)) }));
  app.get('/api/desktop/generation-plans/:id/models',async (req,res)=>{
    const {result}=await mediaSelection.discover({planId:req.params.id});res.set('Cache-Control','no-store').json({ok:true,...result});
  });
  app.put('/api/desktop/generation-plans/:id/model-selection',async (req,res)=>{
    const body=req.body||{};let account='';try{account=(await agentImageContracts.resolveAgentAccount(platform)).account}catch{}
    const result=await mediaSelection.update({planId:req.params.id,revision:body.revision,snapshotId:body.snapshotId,candidateRef:body.candidateRef,groupKey:body.groupKey||'',taskIds:body.taskIds||[],account});res.json({ok:true,...result});
  });
  app.put('/api/desktop/generation-plans/:id/parameters',async (req,res)=>{
    const body=req.body||{};res.set('Cache-Control','no-store').json({ok:true,...await mediaSelection.updateParameters({planId:req.params.id,revision:body.revision,parameters:body.parameters})});
  });
  app.get('/api/desktop/tasks/:id/models',async (req,res)=>{
    const task=tasks.get(req.params.id);
    if(!task || task.pluginMedia || task.status!=='confirmation_required')return res.json({ok:true,options:[]});
    res.json({ok:true,options:await models.generationOptions(task.feature)});
  });
  app.put(taskBases.map(path => `${path}/:id`), async (req, res) => res.json({ ok: true, task: tasks.view(await tasks.edit(req.params.id, req.body || {})) }));
  app.post(taskBases.map(path => `${path}/:id/confirm`), async (req, res) => { await mediaSelection.validateForConfirm(req.params.id,req.body?.revision); res.json({ ok: true, task: tasks.view(await tasks.confirm(req.params.id)) }); });
  app.post(taskBases.map(path => `${path}/:id/cancel`), (req, res) => res.json({ ok: true, task: tasks.view(tasks.cancel(req.params.id)) }));
  app.post('/api/generate/image2', async (req, res) => {
    const task = await tasks.create('image', req.body, { canvas: true });
    const running = await tasks.confirm(task.id, false, { waitForImageSlot: true });
    if (running.status === 'completed') return res.json({ ok: true, data: running.outputs });
    if (running.status === 'failed') throw error(running.error?.message, running.error?.code, 502);
    return res.json({ ok: true, status: 'pending', taskId: running.id });
  });
  app.post('/api/ai-edit', async (req, res) => {
    const task = await tasks.create('edit', req.body, { canvas: true });
    const asynchronous = Boolean(req.body?._taskId);
    const result = await tasks.confirm(task.id, !asynchronous);
    if (result.status === 'completed') return res.json({ ok: true, data: result.outputs });
    if (asynchronous && ['submitting', 'processing'].includes(result.status)) return res.json({ ok: true, status: 'pending', taskId: result.id });
    throw error(result.error?.message || '编辑任务未完成', result.error?.code || 'DESKTOP_EDIT_FAILED', 502);
  });
  app.post('/api/generate/video', async (req, res) => {
    const task = await tasks.create('video', req.body);
    const result = await tasks.confirm(task.id);
    res.json({ ok: true, status: result.status, taskId: result.id });
  });
  app.get('/api/generate/result/:id', async (req, res) => {
    if (!tasks.get(req.params.id)) return res.json({ ok: true, status: 'pending' });
    const row = await tasks.status(req.params.id);
    res.json({ ok: row.status !== 'failed', status: row.status === 'cancelled' ? 'failed' : row.status, data: row.outputs || [], error: row.error?.message });
  });
  app.get('/api/generate/video/:id', async (req, res) => {
    const row = await tasks.status(req.params.id);
    const state = row.status === 'completed' ? 'finished' : row.status === 'submitting' ? 'processing' : row.status;
    res.json({ ok: !['failed', 'cancelled'].includes(state), status: state, progress: row.progress || 0, item: row.outputs?.[0], error: row.error?.message, pollError: row.pollError });
  });
  const batchPath = '/api/desktop/image-batches/:id';
  app.use(['/api/desktop/asset-collections','/api/desktop/local-materials'],async (req,res,next)=>{
    const supplied=req.body?.scope ?? req.query;
    const principal=await (agentImageContracts.resolveAgentAccount || agentImages.resolveAgentAccount)(platform);
    principal.assertCurrent();
    if (supplied?.account!==undefined && supplied.account!==principal.account) throw agentImages.agentAccountChanged();
    req.materialScope={...supplied,owner:req.user.id,account:principal.account};
    req.assertMaterialAccount=principal.assertCurrent;
    next();
  });
  app.post('/api/desktop/asset-collections', (req,res)=>res.json({collection:assetCatalog.create({scope:req.materialScope,title:req.body?.title})}));
  app.get('/api/desktop/asset-collections', (req,res)=>res.json({collections:assetCatalog.list(req.materialScope)}));
  app.get('/api/desktop/asset-collections/:id', (req,res)=>res.json({collection:assetCatalog.get(req.params.id,req.materialScope)}));
  app.post('/api/desktop/asset-collections/:id/append', (req,res)=>res.json(assetCatalog.append(req.params.id,req.materialScope,req.body?.assetIds)));
  app.post('/api/desktop/asset-collections/:id/remove', (req,res)=>res.json({collection:assetCatalog.remove(req.params.id,req.materialScope,req.body?.refId)}));
  // Full-text document persistence was retired in favour of local path
  // references. Keep explicit responses so stale callers cannot silently
  // assume that a new body copy was stored.
  for (const stalePath of ['/api/desktop/document-materials','/api/desktop/document-materials/:id']) {
    app.all(stalePath, (_req,res)=>res.status(410).json({ok:false,code:'DESKTOP_DOCUMENT_STORAGE_RETIRED',error:'文档正文不再入库，请使用本地路径素材登记与按需读取接口'}));
  }
  app.post('/api/desktop/local-materials', async (req,res)=>{
    const {path,name,mime}=req.body||{};
    const material=await localPathMaterials.register({path,name,mime,scope:req.materialScope});
    req.assertMaterialAccount();res.status(201).json({material});
  });
  app.get('/api/desktop/local-materials', (req,res)=>res.json({materials:localPathMaterials.list(req.materialScope)}));
  app.get('/api/desktop/local-materials/:id', async (req,res)=>{const found=await localPathMaterials.status(req.params.id,req.materialScope);req.assertMaterialAccount();res.json({material:found.row,state:found.state,observed:found.observed});});
  app.get('/api/desktop/local-materials/:id/content', async (req,res)=>{
    const file=await localPathMaterials.resolveForRead(req.params.id,req.materialScope),info=await localPathMaterials.status(req.params.id,req.materialScope);
    req.assertMaterialAccount();
    const length=info.observed.size,range=/^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range||''));let start=0,end=Math.max(0,length-1),status=200;
    if(range){const from=range[1]===''?null:Number(range[1]),to=range[2]===''?null:Number(range[2]);if(from===null&&to!==null){start=Math.max(0,length-to);}else{start=from??0;if(to!==null)end=Math.min(length-1,to);}if(start>end||start>=length){res.status(416).set('Content-Range',`bytes */${length}`).end();return;}status=206;res.set('Content-Range',`bytes ${start}-${end}/${length}`);}
    res.status(status).set({'Content-Type':info.row.mime,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Cache-Control':'no-store'});await pipeline(createReadStream(file,{start,end}),res);
  });
  app.post('/api/desktop/local-materials/:id/relink', async (req,res)=>res.json({material:await localPathMaterials.relink(req.params.id,req.materialScope,req.body?.path)}));
  app.get(batchPath, async (req, res) => {
    const batch = await imageBatches.status(req.params.id, req.query);
    if (req.query?.pageSize !== undefined) {
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 24));
      const total = batch.items.length;
      const offset = Math.min(Math.max(0, total - 1), Math.max(0, Number.parseInt(req.query.offset, 10) || 0));
      const items = batch.items.slice(offset, offset + limit);
      return res.set('Cache-Control', 'no-store').json({ batch: { ...batch, items, itemPage: { offset, limit, total, returned: items.length } } });
    }
    res.set('Cache-Control', 'no-store').json({ batch });
  });
  app.get(`${batchPath}/manifest`, async (req, res) => res.json({manifest:await imageBatches.manifest(req.params.id,req.query)}));
  app.post(`${batchPath}/confirm`, async (req, res) => { await mediaSelection.validateForConfirm(req.params.id,req.body?.revision); res.json({ batch: await imageBatches.confirm(req.params.id, req.body?.scope) }); });
  app.post(`${batchPath}/control`, async (req, res) => res.json({ batch: await imageBatches.control(req.params.id, req.body?.scope, req.body?.action) }));
  app.post(`${batchPath}/retry`, async (req, res) => res.json({ batch: await imageBatches.retry(req.params.id, req.body?.scope, req.body?.targetId, req.body?.attempt) }));
  registerChat(app, { store, models, upstream, platform, tasks, assets, projects, plugins, memory, resolveMemoryAccount,
    selection:mediaSelection,
    awareness:modelAwareness,
    materialCatalog:assetCatalog,
    materialAnalysis:assetAnalysis,
    localPathMaterials,
    mediaDataDir:dataDir,
    imageBatches: typeof agentImageContracts.resolveAgentAccount === 'function' ? imageBatches : null,
    resolveTurnImages: agentImageContracts.resolveAgentTurnImages, resolveAccount: agentImageContracts.resolveAgentAccount });
  agentImages.registerMessageImageLookup(app, { store, assets, projects, platform });
  app.post('/api/media/describe', async (req, res) => {
    const body = req.body || {};
    const selected = await models.select('vision', body.modelId);
    if (body.mediaType === 'video') throw error('请为视频分析选择支持视频输入的工作流', 'DESKTOP_MEDIA_TYPE', 400);
    const [url] = await upstream.inputImages([body.mediaUrl], AbortSignal.timeout(30_000));
    const result = selected.source === 'platform'
      ? await platform.request('/api/media/describe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, modelId: selected.modelId, mediaUrl: url }) }).then(json)
      : await upstream.agent(selected, [{ role: 'user', content: [{ type: 'text', text: '请描述这张图片的主体、画面构图、光线、色彩和风格，写成一段可直接用于生成近似图片的中文提示词。' }, { type: 'image_url', image_url: { url } }] }]);
    const prompt = result.prompt || result.content;
    if (!prompt) throw error('模型未返回图片描述', 'DESKTOP_DESCRIPTION_MISSING', 502);
    tasks.queueUsage(`describe-${body.idempotencyKey || Date.now()}`);
    res.json({ ok: true, prompt });
  });

  app.post('/api/upload/images', (req, res) => {
    const rows = req.body?.images;
    if (!Array.isArray(rows) || !rows.length || rows.length > 10) throw error('每次上传 1 到 10 张参考图', 'DESKTOP_REFERENCE_COUNT', 400);
    const ids = rows.map(row => {
      const { bytes, mime } = dataMedia(row.base64, row.mime || 'image/png');
      const id = `temp-${randomUUID()}`;
      store.write('tempImage', id, { id, base64: bytes.toString('base64'), mime, name: row.name, type: row.type, time: Date.now() });
      return id;
    });
    res.json({ ok: true, ids });
  });
  app.post('/api/temp-images', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 10) : [];
    res.json({ ok: true, images: ids.map(id => store.read('tempImage', String(id))).filter(Boolean) });
  });
  app.post('/api/billing/preview', async (req, res) => {
    const rows = Array.isArray(req.body?.items) ? req.body.items.slice(0, 180) : [];
    const local = rows.filter(row => String(row?.modelId || '').startsWith('desktop:'));
    const cloud = rows.filter(row => !local.includes(row));
    let quotes = [];
    if (cloud.length && (await platform.status()).connected) {
      const response = await platform.request('/api/billing/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: cloud }) }).then(json).catch(() => ({}));
      quotes = response.previews || [];
    }
    res.json({ ok: true, previews: [...quotes, ...local.map(({ key, modelId, resolution, quality }) => ({ key, modelId, resolution, quality, unitCost: null, cost: null, totalCost: null, affordable: null, known: false, status: 'unknown', display: '价格未知', source: 'custom' }))] });
  });
  for (const [path, fallback] of Object.entries({
    '/api/credits': { credits: 0, recentTransactions: [] },
    '/api/membership/me': {}, '/api/membership-benefits': {}, '/api/user/overview': {},
    '/api/pricing': { pricing: [] }, '/api/upscale/config': {}, '/api/subscription/catalog': {},
    '/api/announcement': { announcement: null }, '/api/bubbles': { bubbles: [] },
  })) {
    app.get(path, async (_req, res) => {
      if ((await platform.status()).connected) {
        const result = await platform.request(path).then(json).catch(() => ({}));
        if (Object.keys(result).length) return res.json(result);
      }
      return res.json({ ok: true, ...fallback });
    });
  }
  app.use((_req, res) => res.status(404).json({ error: '桌面版未配置此接口', code: 'DESKTOP_ENDPOINT_UNAVAILABLE' }));
  app.use((reason, _req, res, next) => {
    if (res.headersSent) return next(reason);
    const status = Number(reason.status || reason.httpStatus) || 500;
    return res.status(status).json({ ok: false, code: reason.code || 'DESKTOP_ERROR', error: status === 500 ? '本地处理失败' : reason.message,
      ...(status === 409 && reason.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE' && reason.unavailableEntry ? { unavailableEntry:reason.unavailableEntry } : {}) });
  });

  const server = app.listen(0, '127.0.0.1');
  server.requestTimeout = 300_000;
  try { await once(server, 'listening'); } catch (reason) { clearInterval(profileTimer);await registry?.close();clearInterval(janitor); await sync.close(); await plugins.close(); media.close(); store.close(); throw reason; }
  refreshProfiles();
  // A busy optional image-host port must not prevent the desktop from starting.
  await referenceHost.configure(readReferencePrefs()).catch(() => {});
  void sync.retry();
  const port = server.address().port;
  let closing;
  const channelSettings = { export: models.exportChannels, import: models.importChannels };
  const { callScripts } = models;
  const projectArchive=createProjectArchive({projects,assets,userId:localUser.id});
  return { origin: `http://127.0.0.1:${port}`, port, storage, plugins, channelSettings, projectArchive, editor, callScripts, liveUpdateBlockReason, holdForLiveRestart() {
    if (restartHeld) return 'busy';
    const reason = liveUpdateBlockReason();
    if (!reason) restartHeld = true;
    return reason;
  }, releaseRestartHold() {
    if (!closing) restartHeld = false;
  }, close() {
    closing ||= (async () => {
      clearInterval(janitor);
      referenceHost.close();
      media.close();
      const closed = new Promise((fulfill, reject) => server.close(reason => reason ? reject(reason) : fulfill()));
      server.closeAllConnections();
      await sync.close();
      await assetAnalysis.close();
      await tasks.close();
      await plugins.close();
      clearInterval(profileTimer);await registry?.close();
      await imageBatches.close();
      await closed;
      await assets.wait();
      store.close();
    })();
    return closing;
  } };
}
