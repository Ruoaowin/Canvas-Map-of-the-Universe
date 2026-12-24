import { createHash } from 'node:crypto';
import { imageBackgroundMode, resolveImageOutputFields } from '../../../shared/image-output-fields.js';
import { IMAGE_RATIO_CHOICES, desktopGptImageProfile } from '../../../shared/image-size-presets.js';

const feature = 'image-to-image';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const includes = (values, value) => Array.isArray(values) && values.includes(value);
const supports = (field, value) => field?.enabled === true && includes(field.values, value);
const unavailable = () => Object.assign(new Error('透明 PNG 图生图路由不可用或已变更，请重新选择模型。'), { code: 'MODEL_UNSUPPORTED' });

// Check the actual task selection, not the public label or a plugin capability claim.
export function pluginRouteDigest(selection) {
  const { source, modelId, model, connection, callScript } = selection || {};
  if (source !== 'custom' || callScript || model?.callScriptId || !modelId || model?.id !== modelId ||
      !includes(model.capabilities, feature) || !connection?.id || !connection.baseUrl ||
      model.adapter !== 'openai-images' || imageBackgroundMode(model.adapter, model.model) !== 'images') return '';
  const { fields } = resolveImageOutputFields('openai-images', { background: 'transparent' });
  if (fields.background !== 'transparent' || fields.output_format !== 'png') return '';
  return digest(['media-route/1', source, modelId, model.model, model.adapter, connection.id,
    connection.channelId, connection.baseUrl, connection.protocol, connection.credential]);
}

function labelFor(row) {
  const label = String(row.label || '').trim();
  return /^[\p{L}\p{N} _().+（）-]{1,80}$/u.test(label) && !/sk-|bearer|api[ _-]?key|\.[a-z]{2,}$/i.test(label)
    ? label : '图片模型';
}

function describe(row, selection, canEstimate) {
  const spec = row.capabilities;
  const { inputs, outputs, controls } = spec || {};
  const ref = inputs?.referenceImages;
  const imageToImage = includes(spec?.operations, feature) && ref?.enabled === true &&
    Number.isInteger(ref.max) && ref.max >= 1 && !(ref.min > 1);
  const matches = row.source === selection?.source && row.value === `desktop:${selection?.modelId}` &&
    row.modelName === selection?.model?.model;
  const routeDigest = matches ? pluginRouteDigest(selection) : '';
  const nativeTransparent = !!routeDigest && supports(controls?.background, 'transparent');
  const png = supports(controls?.outputFormat, 'png') && [outputs?.format, outputs?.outputFormat]
    .every(field => field === undefined || supports(field, 'png'));
  const profile = desktopGptImageProfile(selection?.model);
  const sizes = {
    ratios: IMAGE_RATIO_CHOICES.filter(value => supports(outputs?.ratio, value)),
    resolutions: (profile?.resolutions || ['1K']).filter(value => supports(outputs?.resolution, value)),
  };
  const count = outputs?.count;
  const single = count?.enabled === true && count.min <= 1 && count.max >= 1 &&
    (!count.options?.length || includes(count.options, 1));
  const reason = !imageToImage || (spec.capabilityStatus && spec.capabilityStatus !== 'verified') ? '图生图能力未确认'
    : selection.callScript || selection.model?.callScriptId ? '脚本路由不支持原生透明传输校验'
    : selection.source !== 'custom' || selection.model?.adapter !== 'openai-images' ? '此路由尚未完成透明 PNG 传输校验'
    : !nativeTransparent ? '未确认可原生传输透明背景参数'
    : !png ? '未声明支持 PNG'
    : !single || !sizes.ratios.length || !sizes.resolutions.length ? '单张输出或尺寸未确认' : '';
  return { modelId: row.value, label: labelFor(row), source: row.source, imageToImage, nativeTransparent,
    png, eligible: !reason, sizes, reason, quoteSupported: !reason && canEstimate, routeDigest };
}

function displayEstimate(result, modelId) {
  const line = result?.lines?.[0];
  if (result?.error || line?.compatibility === 'incompatible') throw unavailable();
  if (result?.status !== 'estimated' || line?.modelRef !== modelId || line.quantity !== 1 ||
      line.price?.state !== 'known' || !Number.isFinite(result.total) || result.total < 0 ||
      line.knownSubtotal !== result.total) {
    return { status: 'partiallyUnknown', total: null, unit: '', display: '价格未知，以实际账单为准' };
  }
  const unit = ['平台积分', '积分', 'CNY', 'USD', '元', '美元'].includes(line.price.unit) ? line.price.unit : '上游供应商计量单位';
  return { status: 'estimated', total: result.total, unit, display: `预计 ${result.total} ${unit}` };
}

export function createMediaRoutes({ models, awareness }) {
  const canEstimate = typeof awareness?.estimate === 'function';
  async function candidates(requested) {
    const routes = [];
    for (const row of await models.generationOptions(feature)) {
      if (requested !== undefined && row.value !== requested) continue;
      if (!['custom', 'platform'].includes(row.source) || typeof row.value !== 'string' ||
          !/^[a-zA-Z0-9_.:-]{1,200}$/.test(row.value) || /(?:^|:)sk-/i.test(row.value)) continue;
      let selection;
      try { selection = await models.select(feature, row.value); } catch { continue; }
      if (!selection || selection.source !== row.source) continue;
      routes.push(describe(row, selection, canEstimate));
    }
    return routes;
  }

  async function quote(modelId, options) {
    const { ratio, resolution, count } = options || {};
    if (typeof modelId !== 'string' || !modelId) throw unavailable();
    const [route] = await candidates(modelId);
    if (!route?.eligible) throw unavailable();
    if (count !== 1 || !route.sizes.ratios.includes(ratio) || !route.sizes.resolutions.includes(resolution)) {
      throw Object.assign(new Error('请选择该模型支持的比例、分辨率，且一次只生成一张。'), { code: 'INVALID_ARGUMENT' });
    }
    const parameters = { ratio, resolution, count, referenceImageCount: 1, background: 'transparent' };
    let result;
    if (canEstimate) {
      try { result = await awareness.estimate({ items: [{ modelRef: modelId, feature, parameters, count }] }); }
      catch { throw unavailable(); }
      // Estimation re-reads the catalogue asynchronously; never pair an old route with a new price.
      const [current] = await candidates(modelId);
      if (!current?.eligible || current.routeDigest !== route.routeDigest ||
          !current.sizes.ratios.includes(ratio) || !current.sizes.resolutions.includes(resolution)) throw unavailable();
    }
    const estimate = displayEstimate(result, modelId);
    const quoteDigest = digest(['media-quote/1', route.routeDigest, parameters, estimate]);
    return { route, estimate, quoteDigest };
  }
  return { list: async () => candidates(), quote };
}
