// A read-only view over the existing model catalogue and route eligibility.
// Unknown means unverified, never unlimited or free.
const featureOperations = {
  'text-to-image': ['text-to-image'], 'image-to-image': ['image-to-image', 'image-compose'],
  'image-compose': ['image-compose'], 'masked-edit': ['masked-edit'],
  'text-to-video': ['text-to-video'], 'image-to-video': ['image-to-video', 'first-last-frame'],
  'reference-to-video': ['reference-to-video', 'first-last-frame'],
};
const failure = (message, code, field) => ({ ok: false, field, error: { code, message } });
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));

export function createModelAwareness({ models }) {
  async function options(feature = 'text-to-image') {
    if (typeof feature !== 'string' || !featureOperations[feature]) return [];
    return models.generationOptions(feature);
  }
  function describe(row, feature) {
    const spec = row.capabilities;
    return {
      modelRef: row.value, source: row.source, provider: row.provider, modelName: row.modelName, label: row.label,
      feature,
      availability: { state: 'available-for-feature', reason: '通过当前功能路由与启用状态筛选' },
      operations: { state: spec?.operations ? 'known' : 'unknown', value: spec?.operations || [], source: spec?.capabilitySource || 'catalog-derived' },
      inputs: spec?.inputs ? { state: 'known', value: clone(spec.inputs), source: spec.capabilitySource || 'normalized-template' } : { state: 'unknown' },
      outputs: spec?.outputs ? { state: 'known', value: clone(spec.outputs), source: spec.capabilitySource || 'normalized-template' } : { state: 'unknown' },
      controls: spec?.controls ? { state: 'known', value: clone(spec.controls), source: spec.capabilitySource || 'normalized-template' } : { state: 'unknown' },
      runtime: { state: 'unknown', concurrency: null, rate: null, timeoutSeconds: null, reason: '当前模型目录未核实实时并发与频率限制；调度应使用保守配置和观察到的冷却期' },
      billing: row.billing?.price == null
        ? { state: 'unknown', price: null, display: '价格未知', chargeableAsZero: false }
        : { state: 'known', ...clone(row.billing) },
      note: '能力来自现有模型声明及当前功能路由；不包含密钥、渠道地址或连接配置。实时配额和真实上游行为仍需调用验证。',
    };
  }
  async function listModels({ feature = 'text-to-image' } = {}) {
    const rows = await options(feature);
    return { feature, models: rows.map(row => describe(row, feature)), note: '仅列出当前可参与该功能路由的模型；其他能力请按相应 feature 查询。' };
  }
  async function getCapabilities({ modelRef, feature = 'text-to-image' } = {}) {
    if (typeof modelRef !== 'string' || !modelRef) return failure('请提供 list_media_models 返回的 modelRef', 'MODEL_REF_REQUIRED', 'modelRef');
    const row = (await options(feature)).find(item => item.value === modelRef);
    if (!row) return failure('该模型不在当前功能路由的可用候选中', 'MODEL_NOT_AVAILABLE', 'modelRef');
    return describe(row, feature);
  }
  async function check({ modelRef, feature = 'text-to-image', parameters = {} } = {}) {
    const detail = await getCapabilities({ modelRef, feature });
    if (detail.error) return detail;
    const row = (await options(feature)).find(item => item.value === modelRef), spec = row.capabilities;
    const errors = [], unknown = [], accepted = [];
    const p = parameters && typeof parameters === 'object' && !Array.isArray(parameters) ? parameters : {};
    const operations = spec?.operations;
    if (!operations) unknown.push({ field: 'operations', message: '模型操作声明未知' });
    else if (!featureOperations[feature].some(op => operations.includes(op))) errors.push({ field: 'operations', code: 'OPERATION_UNSUPPORTED', message: `模型声明不支持 ${feature}` });
    const allowed = (field, values, value, label) => {
      if (value === undefined || value === null || value === '') return;
      if (!Array.isArray(values) || !values.length) unknown.push({ field, message: `${label}未核实` });
      else if (!values.includes(String(value))) errors.push({ field, code: 'VALUE_NOT_SUPPORTED', message: `${label}不支持 ${value}` });
      else accepted.push({ field, value: String(value) });
    };
    allowed('ratio', spec?.outputs?.ratio?.values, p.ratio, '比例');
    allowed('resolution', spec?.outputs?.resolution?.values, p.resolution, '分辨率');
    allowed('quality', spec?.controls?.quality?.values, p.quality, '质量');
    allowed('background', spec?.controls?.background?.values, p.background, '背景模式');
    if (p.generateAudio !== undefined) {
      if (spec?.controls?.generateAudio?.enabled !== true) errors.push({ field: 'generateAudio', code: 'CONTROL_UNSUPPORTED', message: '模型声明不支持声音生成控制' });
      else accepted.push({ field: 'generateAudio', value: Boolean(p.generateAudio) });
    }
    const numeric = (field, descriptor, value, label) => {
      if (value === undefined || value === null || value === '') return;
      if (descriptor?.min === undefined || descriptor?.max === undefined) { unknown.push({ field, message: `${label}范围未核实` }); return; }
      const n = Number(value);
      if (!Number.isFinite(n)) errors.push({ field, code: 'INVALID_NUMBER', message: `${label}必须为数字` });
      else if (descriptor.min > n || descriptor.max < n || descriptor.options?.length && !descriptor.options.includes(n)) errors.push({ field, code: 'VALUE_OUT_OF_RANGE', message: `${label}需在 ${descriptor.min}–${descriptor.max}${descriptor.options?.length ? `，可选 ${descriptor.options.join('、')}` : ''}` });
      else accepted.push({ field, value: n });
    };
    numeric('count', spec?.outputs?.count, p.count, '生成数量');
    numeric('duration', spec?.outputs?.duration, p.duration, '视频时长');
    for (const [field, input, label] of [['referenceImageCount', 'referenceImages', '参考图'], ['referenceVideoCount', 'referenceVideos', '参考视频'], ['referenceAudioCount', 'referenceAudios', '参考音频']]) {
      const n = p[field];
      if (n === undefined || n === null) continue;
      const d = spec?.inputs?.[input];
      if (!d || d.enabled === false) errors.push({ field, code: 'MEDIA_UNSUPPORTED', message: `模型声明不支持${label}` });
      else if (d.max === undefined) unknown.push({ field, message: `${label}数量限制未核实` });
      else if (!Number.isInteger(Number(n)) || Number(n) < 0 || Number(n) > d.max) errors.push({ field, code: 'MEDIA_LIMIT', message: `${label}最多 ${d.max} 项` });
      else accepted.push({ field, value: Number(n) });
    }
    if (p.promptLength !== undefined) {
      const max = spec?.inputs?.prompt?.maxLength;
      if (!max) unknown.push({ field: 'promptLength', message: '提示词长度限制未核实' });
      else if (Number(p.promptLength) > max) errors.push({ field: 'promptLength', code: 'TOO_LONG', message: `提示词超过声明上限 ${max}` });
      else accepted.push({ field: 'promptLength', value: Number(p.promptLength) });
    }
    return {
      ok: errors.length === 0, status: errors.length ? 'incompatible' : unknown.length ? 'unknown' : 'compatible',
      modelRef, feature, accepted, errors, unknown,
      note: errors.length ? '存在声明冲突，不能按这些参数直接执行。' : unknown.length ? '已声明的参数未冲突，但仍有未知项，不得当成完全兼容。' : '与模型声明及当前路由相容；不保证实时渠道可用性。',
    };
  }
  async function estimate({ items = [] } = {}) {
    if (!Array.isArray(items) || !items.length) return failure('请提供至少一个待估算项', 'ESTIMATE_ITEMS_REQUIRED', 'items');
    if (items.length > 1000) return failure('一次最多估算1000个执行项；更多目标请先汇总为计划', 'ESTIMATE_LIMIT', 'items');
    const lines = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index] || {}, feature = item.feature || 'text-to-image';
      const compatibility = await check({ modelRef: item.modelRef, feature, parameters: item.parameters || {} });
      if (compatibility.error) return { ...compatibility, index };
      const detail = await getCapabilities({ modelRef: item.modelRef, feature });
      const quantity = Math.max(1, Number(item.count) || 1);
      const subtotal = detail.billing.state === 'known' && detail.billing.price != null && Number.isFinite(Number(detail.billing.price)) ? quantity * Number(detail.billing.price) : null;
      lines.push({ index, modelRef: item.modelRef, feature, compatibility: compatibility.status, quantity,
        price: detail.billing, knownSubtotal: subtotal, display: subtotal ?? '价格未知' });
    }
    const allKnown = lines.every(line => line.knownSubtotal != null);
    return { status: allKnown ? 'estimated' : 'partiallyUnknown', currency: null, lines,
      total: allKnown ? lines.reduce((sum, line) => sum + line.knownSubtotal, 0) : null,
      note: allKnown ? '按模型目录中已明确的单价估算，未含未列明的分析、重试或渠道附加费用。' : '至少一项费用未知；未知金额不以0计，实际以渠道账单或平台报价为准。' };
  }
  return { listModels, getCapabilities, check, estimate };
}
