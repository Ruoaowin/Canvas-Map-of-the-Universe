import { createHash, randomUUID } from 'node:crypto';
import { effectiveCapabilities, normalizeCapabilitySpec } from '../../shared/model-capability-schema.js';
import { IMAGE_RATIO_CHOICES, STANDARD_IMAGE_QUALITIES, desktopGptImageProfile } from '../../shared/image-size-presets.js';
import { geminiSvgLayering, imageBackgroundMode } from '../../shared/image-output-fields.js';
import { desktopError } from './store.js';
import {
  desktopAdapters as ADAPTERS, desktopFeatureLabels, desktopListFormats,
  MAX_GROUP_MODELS, MAX_ROUTE_CANDIDATES, MAX_ROUTE_RETRIES, supportsRouteFallback,
} from '../../shared/desktop-model-config.js';
import { createCallScriptLibrary } from './call-scripts.js';
import { desktopVideoProfile } from './video-profiles.js';
import { normalizeReasoningLevels } from '../../shared/reasoning-levels.js';

export const FEATURES = Object.keys(desktopFeatureLabels);
export { ADAPTERS };
export const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export const PROVIDER_CATEGORIES = ['text', 'multimodal', 'image', 'video'];
export const THINKING_LEVELS = ['off', 'low', 'medium', 'high'];
const MAX_ADVANCED_BYTES = 20000;
const protocols = new Set(desktopListFormats.map(option => option.value));
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const text = (value, max) => String(value || '').trim().slice(0, max);
const invalid = message => desktopError(message, 'DESKTOP_MODEL_CONFIG_INVALID');

function normalizeAdvanced(value) {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('高级配置必须是 JSON 对象');
  let json;
  try { json = JSON.stringify(value); } catch { throw invalid('高级配置无法序列化'); }
  if (json.length > MAX_ADVANCED_BYTES) throw invalid('高级配置过大（上限 20KB）');
  return JSON.parse(json);
}

function providerMeta(value, previous) {
  const category = text(value.category ?? previous?.category ?? 'text', 20) || 'text';
  if (!PROVIDER_CATEGORIES.includes(category)) throw invalid('模型类别无效');
  const thinkingLevel = text(value.thinkingLevel ?? previous?.thinkingLevel ?? 'off', 20) || 'off';
  if (!THINKING_LEVELS.includes(thinkingLevel)) throw invalid('思考等级无效');
  const flag = (key, fallback) => {
    const raw = value[key] ?? previous?.[key] ?? fallback;
    return raw === true || raw === 'true';
  };
  return {
    category,
    thinkingLevel,
    supportsText: flag('supportsText', true),
    supportsImage: flag('supportsImage', true),
    advanced: value.advanced === undefined ? (previous?.advanced || {}) : normalizeAdvanced(value.advanced),
  };
}

export function normalizeBase(value) {
  if (typeof value !== 'string' || value.length > 2048) throw invalid('服务地址无效');
  let url;
  try { url = new URL(value); } catch { throw invalid('服务地址无效'); }
  if (url.username || url.password || url.hash || url.search || (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))) {
    throw invalid('请输入 HTTPS 地址或本机回环服务地址');
  }
  return url.toString().replace(/\/+$/, '');
}

function normalizedConnection(value, previous, id, channel = null, callScriptFor = () => null) {
  const protocol = text(value.protocol || previous?.protocol, 20);
  if (!protocols.has(protocol)) throw invalid('请选择模型列表格式');
  const baseUrl = channel?.baseUrl || normalizeBase(value.baseUrl ?? previous?.baseUrl);
  const sourceModels = value.models ?? previous?.models ?? [];
  if (!Array.isArray(sourceModels) || sourceModels.length > MAX_GROUP_MODELS) throw invalid(`每个分组最多配置 ${MAX_GROUP_MODELS} 个模型`);
  const ids = new Set();
  const models = sourceModels.map(row => {
    const model = text(row?.model, 200);
    const requestedAdapter = text(row?.adapter, 32);
    const adapter = { 'openai-chat-completions': 'chat_completions', 'openai-responses': 'responses', 'anthropic-messages': 'messages', 'gemini-content': 'generate_content' }[requestedAdapter] || requestedAdapter;
    const declaration = Object.hasOwn(ADAPTERS, adapter) ? ADAPTERS[adapter] : null;
    if (!model || !declaration || (!channel && declaration.protocol !== protocol)
        || (declaration.protocol === 'gemini' && !/^[A-Za-z0-9._-]+$/.test(model))) throw invalid('模型名或协议模板无效');
    const callScriptId = row.callScriptId;
    if (callScriptId !== undefined && (!safeId(callScriptId) || callScriptFor(callScriptId)?.baseAdapter !== adapter)) throw invalid('调用脚本不存在或与模型协议不匹配。');
    const capabilities = [...new Set(Array.isArray(row.capabilities) ? row.capabilities : declaration.capabilities)];
    if (!capabilities.length || capabilities.some(feature => !declaration.capabilities.includes(feature))) throw invalid('模型能力与协议模板不匹配');
    const modelId = text(row.id || randomUUID(), 128);
    if (!safeId(modelId) || ids.has(modelId)) throw invalid('模型标识重复或无效');
    ids.add(modelId);
    return { id: modelId, model, label: text(row.label || model, 120), adapter, capabilities, ...(row.reasoningLevels===undefined?{}:{reasoningLevels:normalizeReasoningLevels(row.reasoningLevels,adapter)}), ...(text(row.defaultReasoning,20)?{defaultReasoning:text(row.defaultReasoning,20)}:{}), ...(adapter==='gemini-image'?{maskCapabilityVersion:1}:{}), tools: capabilities.includes('agent') && row.tools === true, ...(callScriptId === undefined ? {} : { callScriptId }) };
  });
  return { id, name: text(value.name || previous?.name || new URL(baseUrl).hostname, 100), protocol, baseUrl, ...(channel ? { channelId: channel.id } : {}), models, ...providerMeta(value, previous) };
}

const legacyChannelId = url => `legacy_${createHash('sha256').update(url).digest('hex')}`;
const keyFormat = key => {
  if (typeof key !== 'string' || key.length > 4096 || /[\r\n\0]/.test(key)) throw invalid('API Key 格式无效');
  return key.trim();
};

export function connectionForModel(connection, model) {
  return { ...connection, protocol: ADAPTERS[model.adapter]?.protocol || connection.protocol };
}

function optionId(option) {
  return option.source === 'custom' ? `desktop:${option.modelId}` : option.modelId;
}

function customCatalog(connection, model) {
  const enabled = model.capabilities;
  const video = enabled.some(feature => feature.endsWith('video'));
  const image = enabled.some(feature => feature.startsWith('image-') || feature.endsWith('-image') || feature === 'masked-edit');
  const family = video ? 'video' : image ? 'image' : enabled.includes('vision') ? 'multimodal' : 'text';
  const operations = enabled.flatMap(feature => feature === 'agent' ? ['chat'] : feature === 'vision' ? ['image-understanding'] : feature === 'image-compose' ? ['image-compose', 'image-to-image'] : [feature]);
  const allowsReference = enabled.includes('image-to-image') || enabled.includes('image-compose') || enabled.includes('masked-edit') || enabled.includes('image-to-video') || enabled.includes('reference-to-video') || enabled.includes('vision');
  const desktop = optionId({ source: 'custom', modelId: model.id });
  const maxReferences = video ? (enabled.includes('reference-to-video') ? 3 : 1) : model.adapter === 'grok-image' ? 5 : 8;
  const gptImage = desktopGptImageProfile(model);
  const backgroundMode = image && imageBackgroundMode(model.adapter, model.model);
  const imageQuality = !!gptImage || ['grok-image', 'openai-responses-image'].includes(model.adapter);
  const supportedQualities = gptImage?.qualities ?? (model.adapter === 'grok-image' ? ['auto', 'low', 'medium'] : STANDARD_IMAGE_QUALITIES);
  const imageOutputs = model.adapter === 'openai-images'
    ? {
        ratio: { enabled: true, type: 'enum', values: ['auto', ...IMAGE_RATIO_CHOICES], default: '1:1' },
        resolution: { enabled: true, type: 'enum', values: gptImage?.resolutions ?? ['1K'], default: '1K' },
        ...(gptImage ? { count: { enabled: true, type: 'number', min: 1, max: 4, step: 1, default: 1 } } : {}),
      }
    : {};
  const videoProfile = video ? desktopVideoProfile(model) : null;
  const capabilitySpec = normalizeCapabilitySpec({ family, templateId: `generic.${family}`, operations: [...new Set(operations)], inputs: {
    referenceImages: { enabled: allowsReference, type: 'media-list', min: 0, max: allowsReference ? maxReferences : 0, roles: ['reference_image', 'edit-image'] },
    referenceVideos: { enabled: false, type: 'media-list', min: 0, max: 0 },
    mask: { enabled: enabled.includes('masked-edit'), type: 'media', mimeTypes: ['image/png'] },
    ...videoProfile?.inputs,
  }, outputs: videoProfile?.outputs ?? imageOutputs, controls: videoProfile?.controls ?? {
    ...(imageQuality ? { quality: { enabled: true, type: 'enum', values: supportedQualities, default: 'auto' } } : {}),
    ...(backgroundMode ? { background: { enabled: true, type: 'enum', values: ['auto', 'transparent', 'opaque'], default: 'auto' } } : {}),
  } });
  return { id: desktop, modelId: desktop, role: video ? 'video-generate' : image ? 'generate' : family, label: model.label, name: model.label, source: 'custom', active: true, available: true, visible: true, allowed: true, tierAllowed: true, adapterId: model.adapter, protocol: connection.protocol, desktopFeatures: enabled, reasoningLevels:normalizeReasoningLevels(model.reasoningLevels,model.adapter), ...(model.defaultReasoning?{defaultReasoning:model.defaultReasoning}:{}), supportsRefs: allowsReference, supportsMask: enabled.includes('masked-edit'), maxReferenceImages: capabilitySpec.inputs.referenceImages.max, capabilities: capabilitySpec, capabilitySpec,
    ...(backgroundMode ? { backgroundMode } : {}),
    ...(image && model.adapter === 'gemini-image' && geminiSvgLayering(model.model, true) ? { nativeSvgLayering: true } : {}),
    ...(videoProfile?.bindings ? { desktopVideoBindings: true, publicVideoReferences: videoProfile.publicReferences } : {}),
    ...(imageQuality ? { supportedQualities, defaultQuality: 'auto' } : {}) };
}

const functionFeatures = { 'image-edit': 'image-to-image', 'image-local-edit': 'masked-edit', 'image-compose': 'image-compose', 'media-description': 'vision', 'video-generate': 'text-to-video' };
const platformOperations = { 'image-compose': 'image-to-image' };

function platformSupports(model, feature, routes) {
  if (model.active === false || model.available === false || model.eligible === false || model.allowed === false || model.locked === true) return false;
  if (feature === 'agent' || feature === 'vision') return routes?.['lalang-chat']?.options?.some(item => item.id === model.id && item.features?.includes(feature)) || false;
  const key = Object.entries(functionFeatures).find(([, item]) => item === feature)?.[0];
  const options = routes?.[key]?.options;
  if (Array.isArray(options) && !options.some(item => item.id === model.id)) return false;
  return effectiveCapabilities(model).operations.includes(platformOperations[feature] || feature);
}

export function createModelService({ store, credentials, getPlatformCatalog,registry }) {
  const scriptLibrary = createCallScriptLibrary(store);
  // Only extend the former full native preset. Explicit subsets and later opt-outs stay intact.
  const withMask = row => row && ({ ...row, models: row.models.map(model => {
    if (model.adapter !== 'gemini-image' || model.maskCapabilityVersion || model.callScriptId || model.capabilities.length !== 3 ||
        !['text-to-image','image-to-image','image-compose'].every(feature=>model.capabilities.includes(feature))) return model;
    return { ...model, maskCapabilityVersion:1, capabilities:[...ADAPTERS['gemini-image'].capabilities] };
  }) });
  const all = () => store.list('connection').map(withMask);
  const channelOf = connection => connection.channelId || legacyChannelId(connection.baseUrl);
  function channels() {
    const entries = new Map(store.list('channel').map(row => [row.id, row]));
    // Project legacy connections into stable channels without rewriting saved identities or keys.
    for (const connection of all().slice().reverse()) {
      const id = channelOf(connection);
      if (!entries.has(id)) entries.set(id, { id, name: connection.name, baseUrl: connection.baseUrl });
    }
    return [...entries.values()];
  }
  const publicConnection = ({ credential, ...row }) => ({ ...row, channelId: channelOf(row), hasKey: Boolean(credential) });
  const modelRows = () => all().flatMap(connection => connection.models.map(model => ({ connection: connectionForModel(connection, model), model })));
  const backups = row => Array.isArray(row?.fallbacks) ? row.fallbacks : row?.fallback ? [row.fallback] : [];
  const route = feature => store.read('route', feature);
  const settings = () => ({
    channels: channels(),
    connections: all().map(publicConnection),
    routes: Object.fromEntries(store.list('route').map(({ feature, ...item }) => [feature, item])),
    callScriptNames: Object.fromEntries(scriptLibrary.list().scripts.map(({ id, name }) => [id, name])),
  });
  let changes = Promise.resolve();
  function change(operation) {
    const result = changes.then(operation);
    changes = result.catch(() => {});
    return result;
  }
  const get = id => withMask(store.read('connection', id));
  const getChannel = id => store.read('channel', id) || channels().find(row => row.id === id);
  const members = id => all().filter(row => channelOf(row) === id);

  async function saveChannel(id, body) {
    return change(async () => {
      if (typeof id !== 'string' || !safeId(id)) throw invalid('渠道标识无效');
      const previous = getChannel(id);
      const baseUrl = normalizeBase(body.baseUrl ?? previous?.baseUrl);
      const name = text(body.name ?? previous?.name, 100);
      if (!name) throw invalid('请填写渠道名称');
      const channel = { id, name, baseUrl };
      store.transaction(() => {
        for (const member of members(id)) {
          const next = { ...member, channelId: id, baseUrl };
          if (member.baseUrl !== baseUrl) delete next.credential;
          if (!member.channelId || member.baseUrl !== baseUrl) store.write('connection', member.id, next);
        }
        store.write('channel', id, channel);
      });
      await clearUnusedCredentials();
      return channel;
    });
  }

  async function removeChannel(id) {
    return change(async () => {
      if (!getChannel(id)) throw invalid('渠道不存在');
      store.transaction(() => {
        for (const member of members(id)) store.remove('connection', member.id);
        store.remove('channel', id);
        pruneRoutes();
      });
      await clearUnusedCredentials();
    });
  }

  async function save(id, body) {
    return change(async () => {
      if (!safeId(id)) throw invalid('连接标识无效');
      const previous = get(id);
      const requested = body.channelId ?? previous?.channelId;
      if (requested !== undefined && !safeId(requested)) throw invalid('渠道标识无效');
      const channel = requested === undefined ? null : getChannel(requested);
      if (requested !== undefined && !channel) throw invalid('请先创建或选择渠道');
      if (channel && body.baseUrl !== undefined && normalizeBase(body.baseUrl) !== channel.baseUrl) throw invalid('请在渠道中修改服务地址');
      const next = normalizedConnection(body, previous, id, channel, scriptLibrary.get);
      const occupied = new Set(all().filter(row => row.id !== id).flatMap(row => row.models.map(model => model.id)));
      if (next.models.some(model => occupied.has(model.id))) throw invalid('模型标识已用于其他分组');
      const key = body.key === undefined ? '' : keyFormat(body.key);
      if (key) next.credential = `connection:${id}:${randomUUID()}`;
      else if (body.key === undefined && previous?.baseUrl === next.baseUrl && (requested !== undefined || previous.protocol === next.protocol)) {
        next.credential = previous.credential;
      }
      store.transaction(() => {
        if (key) {
          credentials.set(next.credential, key);
          store.write('credential', next.credential, { id: next.credential });
        }
        if (channel && !store.read('channel', channel.id)) store.write('channel', channel.id, channel);
        store.write('connection', id, next);
        if (previous) pruneRoutes();
      });
      await clearUnusedCredentials();
      registry?.schedule(next.models.map(m=>m.model));
      return publicConnection(next);
    });
  }
  function clearUnusedCredentials() {
    const used = new Set(all().map(row => row.credential));
    for (const task of store.list('task')) {
      if (['confirmation_required', 'submitting', 'processing'].includes(task.status)) used.add(task.selection.connection?.credential);
    }
    const former = new Set(store.list('credential').map(row => row.id));
    for (const reference of used) {
      if (reference) store.write('credential', reference, { id: reference });
    }
    return Promise.all([...former].filter(id => !used.has(id)).map(async id => {
      await credentials.delete(id);
      store.remove('credential', id);
    }));
  }
  function pruneRoutes() {
    const models = new Map(modelRows().map(({ model }) => [model.id, model]));
    for (const row of store.list('route')) {
      const candidates = row.candidates.filter(item => item.source !== 'custom' || models.get(item.modelId)?.capabilities.includes(row.feature));
      if (candidates.length === row.candidates.length) continue;
      const selected = candidates.find(item => item.source === row.default?.source && item.modelId === row.default?.modelId) || candidates[0] || null;
      const next = { ...row, candidates, default: selected };
      delete next.fallback;
      next.fallbacks = selected?.source==='custom' ? backups(row).filter(b=>candidates.some(c=>c.source==='custom' && c.modelId===b.modelId && c!==selected)) : [];
      store.write('route', row.feature, next);
    }
  }
  async function remove(id) {
    return change(async () => {
      store.transaction(() => {
        store.remove('connection', id);
        pruneRoutes();
      });
      await clearUnusedCredentials();
    });
  }

  async function exportChannels(includeKeys = false) {
    return change(async () => {
      const snapshot = [];
      for (const channel of channels()) {
        const groups = [];
        for (const group of members(channel.id)) {
          const { name, protocol, category, thinkingLevel, supportsText, supportsImage, models, credential, advanced } = group;
          const key = includeKeys && credential ? await credentials.get(credential) : '';
          groups.push({ name, protocol, category, thinkingLevel, supportsText, supportsImage, models, ...(includeKeys ? { advanced: advanced || {} } : {}), ...(key ? { key } : {}) });
        }
        snapshot.push({ name: channel.name, baseUrl: channel.baseUrl, groups });
      }
      const scriptIds = new Set(snapshot.flatMap(channel => channel.groups.flatMap(group => group.models.map(model => model.callScriptId))).filter(Boolean));
      const callScripts = scriptLibrary.list().scripts.filter(script => scriptIds.has(script.id));
      return { format: 'walangx-studio-channels', version: 1, channels: snapshot, ...(callScripts.length ? { callScripts } : {}), routes: Object.fromEntries(store.list('route').map(row => [row.feature, {
        candidates: row.candidates.filter(item => item.source === 'custom'),
        ...(row.candidates.length === 0 ? { disabled:true } : {}),
        default: row.default?.source === 'custom' ? row.default : null,
        fallbacks: backups(row).filter(b=>b.source==='custom'),
      }])) };
    });
  }

  async function importChannels(document) {
    return change(async () => {
      if (document?.format !== 'walangx-studio-channels' || document.version !== 1 || !Array.isArray(document.channels) || document.channels.length > 128) {
        throw invalid('请选择工作台导出的渠道配置 JSON 文件');
      }
      const mapping = new Map();
      const imported = new Map();
      const scriptImport = scriptLibrary.prepareImport(document.callScripts ?? []);
      const scriptFor = new Map(scriptImport.rows.map(row => [row.id, row]));
      const oldChannels = channels();
      let groupCount = 0;
      const snapshot = document.channels.map(source => {
        if (!Array.isArray(source?.groups) || source.groups.length > 128 || typeof source.name !== 'string' || !text(source.name, 100)) throw invalid('备份中的渠道不完整');
        groupCount += source.groups.length;
        if (groupCount > 512) throw invalid('备份中的 Key 分组过多');
        const name = text(source.name, 100);
        const baseUrl = normalizeBase(source.baseUrl);
        const channel = { id: randomUUID(), baseUrl, name: oldChannels.some(item => item.name === name && item.baseUrl === baseUrl) ? `${name.slice(0, 94)}（导入）` : name };
        const groups = source.groups.map(group => {
          if (typeof group?.name !== 'string' || !group.name.trim() || !protocols.has(group.protocol) || !Array.isArray(group.models) || group.models.length > MAX_GROUP_MODELS) {
            throw invalid('备份中的 Key 分组无效');
          }
          const models = group.models.map(model => {
            if (!safeId(model?.id) || mapping.has(model.id) || typeof model.model !== 'string' || typeof model.adapter !== 'string') {
              throw invalid('备份中的模型标识重复或无效');
            }
            const id = randomUUID();
            mapping.set(model.id, id);
            if (model.callScriptId === undefined) return { ...model, id };
            const callScriptId = scriptImport.mapping.get(model.callScriptId);
            if (!callScriptId) throw invalid('渠道备份缺少模型使用的调用脚本。');
            return { ...model, id, callScriptId };
          });
          const row = normalizedConnection({ ...group, models }, null, randomUUID(), channel, id => scriptFor.get(id));
          for (const model of row.models) imported.set(model.id, model);
          return { row, key: group.key === undefined ? '' : keyFormat(group.key) };
        });
        return { channel, groups };
      });
      store.transaction(() => {
        scriptLibrary.insert(scriptImport.rows);
        for (const { channel, groups } of snapshot) {
          store.write('channel', channel.id, channel);
          for (const { row, key } of groups) {
            if (key) {
              row.credential = `connection:${row.id}:${randomUUID()}`;
              credentials.set(row.credential, key);
              store.write('credential', row.credential, { id: row.credential });
            }
            store.write('connection', row.id, row);
          }
        }
        for (const feature of FEATURES) {
          if (route(feature)) continue;
          const saved = document.routes?.[feature];
          if (!Array.isArray(saved?.candidates)) continue;
          if (saved.candidates.length > MAX_ROUTE_CANDIDATES || backups(saved).length > MAX_ROUTE_CANDIDATES) {
            throw invalid(`备份中的${desktopFeatureLabels[feature]}路由超出 ${MAX_ROUTE_CANDIDATES} 个模型上限`);
          }
          const modelIds = new Set(saved.candidates.filter(item => item?.source === 'custom').map(item => mapping.get(item.modelId)));
          const candidates = [...modelIds].filter(id => imported.get(id)?.capabilities.includes(feature)).map(modelId => ({ source: 'custom', modelId }));
          const byId = new Map(candidates.map(item => [item.modelId, item]));
          const primary = byId.get(mapping.get(saved.default?.modelId));
          const mapped = backups(saved).filter(b => b?.source === 'custom').map(b => byId.get(mapping.get(b.modelId))).filter(c => c && c !== primary);
          if (candidates.length || (!saved.candidates.length && saved.disabled === true)) store.write('route', feature, {
            feature, candidates, default: primary || candidates[0] || null,
            fallbacks: primary && supportsRouteFallback(feature) ? [...new Set(mapped)] : [],
          });
        }
      });
      registry?.schedule([...imported.values()].map(m=>m.model));
      return snapshot.length;
    });
  }
  async function saveRoute(feature, body) {
    if (!FEATURES.includes(feature)) throw invalid('未知的功能路由');
    const requested = body.candidates;
    if (!Array.isArray(requested)) throw invalid('候选模型列表无效');
    if (requested.length > MAX_ROUTE_CANDIDATES) throw invalid(`每个功能最多配置 ${MAX_ROUTE_CANDIDATES} 个候选模型`);
    if ((body.fallbacks !== undefined && !Array.isArray(body.fallbacks)) || backups(body).length > MAX_ROUTE_CANDIDATES) throw invalid('备用模型列表无效');
    const cloud = requested.some(row => row?.source === 'platform') ? await getPlatformCatalog() : null;
    const platformIds = new Set(cloud?.models?.filter(m => platformSupports(m, feature, cloud.routes)).map(m => m.id));
    // One snapshot per save, rather than re-reading the entire catalogue for every checkbox.
    const customIds = new Set(modelRows().filter(({model}) => model.capabilities.includes(feature)).map(({model}) => model.id));
    const index = new Map();
    const key = row => `${row?.source}:${text(row?.modelId, 250).replace(/^desktop:/, '')}`;
    for (const entry of requested) {
      const source = entry?.source, modelId = text(entry?.modelId, 250).replace(/^desktop:/, '');
      if (!['custom', 'platform'].includes(source) || !modelId) throw invalid('候选模型无效');
      if (!(source === 'custom' ? customIds : platformIds).has(modelId)) throw invalid('候选模型不可用或不支持此功能');
      index.set(key(entry), {source, modelId});
    }
    const candidates = [...index.values()];
    const selected = body.default ? index.get(key(body.default)) : candidates[0];
    if (body.default && !selected) throw invalid('默认模型必须来自候选列表');
    const fallbacks = backups(body).map(b => index.get(key(b)));
    if (fallbacks.length && (!supportsRouteFallback(feature) || selected?.source !== 'custom' ||
        fallbacks.some(b => b?.source !== 'custom' || b === selected) || new Set(fallbacks).size !== fallbacks.length)) {
      throw invalid('备用模型必须是不同的已启用自有候选模型');
    }
    return store.write('route',feature,{feature,candidates,default:selected || null,fallbacks});
  }
  async function eligible(feature, snapshot) {
    const local = (snapshot?.rows || modelRows()).filter(({ model }) => model.capabilities.includes(feature)).map(({ model }) => ({ source: 'custom', modelId: model.id }));
    const cloud = snapshot?.cloud || await getPlatformCatalog();
    const platform = (cloud.models || []).filter(model => platformSupports(model, feature, cloud.routes)).map(model => ({ source: 'platform', modelId: model.id, accountId: cloud.accountId }));
    const available = [...local, ...platform];
    const saved = route(feature);
    const valid = new Set(available.map(item => `${item.source}:${item.modelId}`));
    const filter = option => valid.has(`${option.source}:${option.modelId}`);
    const candidates = saved ? saved.candidates.filter(filter) : available;
    const key = feature === 'agent' || feature === 'vision' ? 'lalang-chat' : Object.entries(functionFeatures).find(([, item]) => item === feature)?.[0];
    const platformDefault = cloud.routes?.[key]?.modelId;
    const selection = candidates.find(item => item.source === 'custom') || candidates.find(item => item.modelId === platformDefault) || candidates[0];
    const selected = saved?.default && filter(saved.default) ? saved.default : selection;
    return { candidates, selected, cloud };
  }
  function bindCallScript(selection) {
    const { model, connection } = selection;
    const callScript = model.callScriptId ? scriptLibrary.get(model.callScriptId) : null;
    if (model.callScriptId && !callScript) throw invalid('模型的调用脚本已丢失，请重新选择调用方式。');
    return { ...selection, connection: { ...connection, models: undefined }, ...(callScript ? { callScript } : {}) };
  }
  function savedModel(connectionId, modelId) {
    const connection = get(connectionId);
    const model = connection?.models.find(row => row.id === modelId);
    if (!model) throw invalid('请先保存要验证的模型。');
    return bindCallScript({ model, connection: connectionForModel(connection, model) });
  }
  async function select(feature, requested) {
    if (!FEATURES.includes(feature)) throw invalid('未知的功能路由');
    const { candidates, selected, cloud } = await eligible(feature);
    const id = text(requested, 250);
    const option = id ? candidates.find(item => optionId(item) === id) : selected;
    if (!option) {
      const message = cloud.accountId
        ? '当前功能没有可用模型，请在桌面设置选择模型'
        : '未登录哇浪平台时仅使用自有模型，请在「桌面设置 → 渠道」添加，在「Agent配置」选择路由';
      throw desktopError(message, 'DESKTOP_MODEL_UNAVAILABLE', 409);
    }
    if (option.source === 'platform') return { ...option, accountId: cloud.accountId };
    const match = modelRows().find(({ model }) => model.id === option.modelId);
    if (!match) throw invalid('自有模型已移除');
    return bindCallScript({ ...option, ...match });
  }
  function fallbackFor(feature, primary) {
    const saved = route(feature);
    if (!supportsRouteFallback(feature) || primary.source !== 'custom' || saved?.default?.source !== 'custom' || saved.default.modelId !== primary.modelId) return [];
    const remaining = new Set(saved.candidates.filter(c => c.source === 'custom').map(c => c.modelId));
    remaining.delete(primary.modelId);
    const queue = [];
    for (const option of backups(saved)) {
      if (option?.source !== 'custom' || !remaining.delete(option.modelId)) continue;
      queue.push(optionId(option));
      if (queue.length === MAX_ROUTE_RETRIES) break;
    }
    return queue;
  }
  // Public capability counts only. Do not serialize credentials or the provider configuration to the LLM.
  async function agentCapabilities() {
    const features = ['text-to-image', 'image-to-image', 'masked-edit', 'image-compose', 'text-to-video', 'image-to-video', 'reference-to-video'];
    const snapshot = { rows:modelRows(), cloud:await getPlatformCatalog() };
    return Object.fromEntries(await Promise.all(features.map(async feature => {
      const { candidates } = await eligible(feature, snapshot);
      return [feature, candidates.length];
    })));
  }
  async function generationOptions(feature) {
    const { candidates, cloud } = await eligible(feature);
    const rows = new Map(modelRows().map(row => [row.model.id, row]));
    const platform = new Map((cloud.models || []).map(model => [model.id, model]));
    const names=new Map(channels().map(c=>[c.id,c.name]));
    return candidates.flatMap(option=>{
      const local=option.source==='custom' ? rows.get(option.modelId) : null;
      const model=local ? customCatalog(local.connection,local.model) : platform.get(option.modelId);
      if(!model)return [];
      const outputs=model.capabilitySpec?.outputs;
      const rawProvider=local ? (local.connection.name || names.get(channelOf(local.connection)) || '') : (model.providerName || model.provider || model.vendor || '哇浪平台');
      const provider=/^(?:\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$|^[a-z0-9-]+(?:\.[a-z0-9-]+)+$|^https?:/i.test(rawProvider) || !rawProvider ? (local?'自定义供应商':'哇浪平台') : rawProvider;
      return [{value:optionId(option),source:option.source,label:model.label || model.name || option.modelId,
        provider:String(provider),modelName:String(local ? local.model.model : (model.model || model.name || option.modelId)),
        billing:{unit:local?'上游供应商计量单位（以实际账单为准）':'平台积分',price:null,display:'价格未知'},
        limits:{features:[...(model.desktopFeatures || model.capabilities || [])],ratios:outputs?.ratio?.values,resolutions:outputs?.resolution?.values,counts:outputs?.count ? {min:outputs.count.min,max:outputs.count.max}:undefined},
        // Read-only normalized declarations. Never include connection addresses,
        // credentials or arbitrary advanced provider configuration here.
        capabilities:model.capabilitySpec ? {
          schemaVersion:model.capabilitySpec.schemaVersion,templateId:model.capabilitySpec.templateId,
          operations:[...(model.capabilitySpec.operations||[])],inputs:JSON.parse(JSON.stringify(model.capabilitySpec.inputs||{})),
          outputs:JSON.parse(JSON.stringify(model.capabilitySpec.outputs||{})),controls:JSON.parse(JSON.stringify(model.capabilitySpec.controls||{})),
          capabilitySource:model.capabilitySpec.capabilitySource||null,capabilityStatus:model.capabilitySpec.capabilityStatus||null,
        } : null,
        description:local ? [...new Set([names.get(channelOf(local.connection)),local.connection.name,'上游 Key 计费'].filter(Boolean))].join(' · ') : '平台积分计费',
        ratios:outputs?.ratio?.values,resolutions:outputs?.resolution?.values}];
    });
  }
  // A task may have frozen a model before the user changed routing. Routing
  // controls new proposals; confirmation may still use that model when its
  // connection is configured and the model itself supports the feature.
  async function configuredGenerationOption(optionIdValue, feature) {
    if (!FEATURES.includes(feature)) return null;
    const id = text(optionIdValue, 250).replace(/^desktop:/, '');
    if (String(optionIdValue).startsWith('platform:')) {
      const cloud = await getPlatformCatalog();
      const model = (cloud.models || []).find(item => item.id === id && platformSupports(item, feature, cloud.routes));
      return model ? {value:optionIdValue,source:'platform',label:model.label || model.name || id,modelName:model.name || id,billing:{unit:'平台积分',price:null,display:'价格未知'},limits:{features:[feature]}} : null;
    }
    const match = modelRows().find(({model}) => model.id === id);
    if (!match || !match.model.capabilities?.includes(feature)) return null;
    const model = customCatalog(match.connection, match.model), outputs=model.capabilitySpec?.outputs;
    return {value:`desktop:${id}`,source:'custom',label:model.label || model.name || id,modelName:model.model || id,provider:'已配置渠道',billing:{unit:'上游供应商计量单位（以实际账单为准）',price:null,display:'价格未知'},limits:{features:[...(model.desktopFeatures||model.capabilities||[])],ratios:outputs?.ratio?.values,resolutions:outputs?.resolution?.values,counts:outputs?.count?{min:outputs.count.min,max:outputs.count.max}:undefined}};
  }
  async function catalog() {
    const cloud = await getPlatformCatalog();
    const custom = modelRows().filter(({ model }) => ADAPTERS[model.adapter]?.kind !== 'audio')
      .map(({ connection, model }) => {
        const row=customCatalog(connection,model);
        if(!registry)return row;
        const {tables,parameters,...profile}=registry.lookup(model.model);
        return {...row,modelProfile:profile,...(profile.status==='matched'?{
          ...(profile.contextWindow&&!row.contextWindow?{contextWindow:profile.contextWindow}:{}),
          ...(profile.maxInput&&!row.maxInputTokens?{maxInputTokens:profile.maxInput}:{}),
          ...(profile.maxOutput&&!row.maxOutputTokens?{maxOutputTokens:profile.maxOutput}:{}),
          ...(!model.label||model.label===model.model?{label:profile.name,name:profile.name}:{})
        }:{})};
      });
    const { selected } = await eligible('text-to-image');
    const platform = (cloud.models || []).map(row => ({ ...row, source: 'platform', desktopFeatures: FEATURES.filter(feature => platformSupports(row, feature, cloud.routes)) }));
    return { ...cloud, models: [...custom, ...platform], defaultModelId: selected ? optionId(selected) : '' };
  }
  async function functionRoutes() {
    const catalogData = await catalog();
    const labels = new Map(catalogData.models.map(model => [model.id, model.label || model.id]));
    return Object.fromEntries(await Promise.all(Object.entries(functionFeatures).map(async ([key, feature]) => {
      const { candidates, selected } = await eligible(feature);
      if (key === 'video-generate') {
        const grouped = await Promise.all(['image-to-video', 'reference-to-video'].map(item => eligible(item)));
        const combined = new Map([...candidates, ...grouped.flatMap(item => item.candidates)].map(item => [optionId(item), item]));
        const defaultVideo = selected || grouped.find(item => item.selected)?.selected;
        return [key, { modelId: defaultVideo ? optionId(defaultVideo) : '', source: defaultVideo?.source || 'none', ready: Boolean(defaultVideo), options: [...combined.keys()].map(id => ({ id, label: labels.get(id) || id })) }];
      }
      return [key, { modelId: selected ? optionId(selected) : '', source: selected?.source || 'none', ready: Boolean(selected), options: candidates.map(item => ({ id: optionId(item), label: labels.get(optionId(item)) || optionId(item) })) }];
    })));
  }
  const callScripts = {
    list: scriptLibrary.list, export: scriptLibrary.exportDocument,
    save: (id, input) => change(() => scriptLibrary.save(id, input)),
    remove: id => change(() => scriptLibrary.remove(id)),
    import: document => change(() => scriptLibrary.importDocument(document)),
  };
  return { settings, get, save, remove, saveChannel, removeChannel, exportChannels, importChannels, callScripts, saveRoute, select, generationOptions, configuredGenerationOption, agentCapabilities, fallbackFor, savedModel, catalog, functionRoutes, normalizedConnection, clearUnusedCredentials: () => change(clearUnusedCredentials) };
}
