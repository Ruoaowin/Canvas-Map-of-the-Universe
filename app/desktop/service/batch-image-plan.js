import { desktopError } from './store.js';

export const IMAGE_BATCH_LIMIT = 16;
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const key = value => text(value, 120).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const validCount = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
const check = (ok, msg) => { if (!ok) throw desktopError(msg, 'DESKTOP_BATCH_PLAN'); };

// Numbers address the verified turn catalogue; model labels never select files.
export function compileImageBatch(args, book, body) {
  const { requestedCount, observations, targets } = args;
  const requestedProductCount = args.requestedProductCount ?? null;
  check(!body.editSelection, '选区底图请使用单项编辑');
  check(validCount(requestedCount, IMAGE_BATCH_LIMIT), `独立目标数必须为 1–${IMAGE_BATCH_LIMIT}`);
  check(requestedProductCount === null || validCount(requestedProductCount, IMAGE_BATCH_LIMIT), '商品身份数量无效');
  check(Array.isArray(observations) && observations.length <= 8 && Array.isArray(targets) && targets.length <= IMAGE_BATCH_LIMIT, '批量素材或目标明细无效');
  const sources = new Map(), variants = new Map(), uncertain = [];
  const sourceIssue = (number, label) => uncertain.push({ key: `source-${number}`, label });
  const required = (book.input || []).filter(row => row.number <= book.attachedCount).map(row => row.number);
  for (const obs of observations) {
    check(obs && Number.isInteger(obs.source) && !sources.has(obs.source), '素材观察编号不能重复');
    const [entry] = book.picked([obs.source]);
    check(entry.attached && entry.input?.assetId && /^[a-f0-9]{64}$/i.test(entry.input.expectedOriginalSha256 || ''), '批量规划只接受本任务已核验的原图');
    const style = key(obs.styleKey), color = key(obs.colorKey);
    const role = obs.role;
    const certain = ['subject', 'detail'].includes(role) && style && color && text(obs.evidence, 500);
    const variantKey = certain ? JSON.stringify([style, color]) : '';
    const row = { number: obs.source, assetId: entry.input.assetId, sha256: entry.input.expectedOriginalSha256, role, variantKey, input: entry.input };
    sources.set(obs.source, row);
    if (!certain) sourceIssue(obs.source, `请确认素材 ${obs.source} 的款式、配色或用途`);
    else if (role === 'subject') {
      if (!variants.has(variantKey)) variants.set(variantKey, { variantKey, styleKey: style, colorKey: color,
        label: text(obs.label, 100) || `${style} · ${color}`, sourceNumbers: [], assetIds: [] });
      const variant = variants.get(variantKey);
      variant.sourceNumbers.push(obs.source);
      if (!variant.assetIds.includes(row.assetId)) variant.assetIds.push(row.assetId);
    }
  }
  for (const number of required) if (!sources.has(number)) sourceIssue(number, `素材 ${number} 未识别，请确认归属`);
  for (const source of sources.values()) {
    if (source.variantKey && !variants.has(source.variantKey)) sourceIssue(source.number, `近照 ${source.number} 缺少同款同色主体`);
    if (source.role === 'detail' && variants.has(source.variantKey)) {
      const variant = variants.get(source.variantKey);
      variant.sourceNumbers.push(source.number);
      if (!variant.assetIds.includes(source.assetId)) variant.assetIds.push(source.assetId);
    }
  }
  // One verified original cannot attest to conflicting identities or both subject/detail roles.
  const identities = new Map();
  for (const src of sources.values()) {
    const labels = identities.get(src.sha256) || new Set();
    labels.add(JSON.stringify([src.variantKey, src.role]));
    identities.set(src.sha256, labels);
  }
  for (const source of sources.values()) if (identities.get(source.sha256).size > 1) {
    if (!uncertain.some(item => item.key === `source-${source.number}`)) sourceIssue(source.number, `素材 ${source.number} 与同一原图的其他标注冲突`);
    // An identity whose subject evidence conflicts cannot be treated as confirmed.
    if (source.role === 'subject') variants.delete(source.variantKey);
  }
  const rows = [];
  const seen = new Set();
  for (const [index, target] of targets.entries()) {
    check(target && typeof target === 'object', '批量目标格式无效');
    const { source, sources: refs, ratio, resolution } = target;
    const title = text(target.title, 120), purpose = key(target.targetKey), prompt = text(target.prompt, 32000);
    const count = target.count ?? 1;
    check(title && purpose && prompt && validCount(count, 4), '每个目标须有名称、用途、提示词及 1–4 个同目标候选');
    check(Array.isArray(refs) && refs.length > 0 && refs.length <= 8 && new Set(refs).size === refs.length, '每个目标须绑定不重复的参考图来源');
    book.picked(refs);
    book.picked([source]);
    const primary = sources.get(source);
    const variant = primary?.role === 'subject' && variants.get(primary.variantKey);
    const bindings = refs.map(number => sources.get(number));
    if (!variant || bindings.some(binding => !binding || !binding.variantKey || binding.variantKey !== variant.variantKey || identities.get(binding.sha256).size > 1) ||
      (new Set(bindings.map(binding => binding.sha256))).size !== bindings.length) {
      uncertain.push({ key: `target-${index + 1}`, label: `「${title}」的参考图未能确认同款同色` });
      continue;
    }
    const targetKey = JSON.stringify([variant.variantKey, purpose]);
    check(!seen.has(targetKey), '同款同色的同一目标不能重复计件；请使用候选数');
    seen.add(targetKey);
    rows.push({ targetKey, title, purpose, product: variant.label, styleKey: variant.styleKey, colorKey: variant.colorKey,
      prompt, count, bindings: bindings.map(({ number, assetId, sha256, role }) => ({ number, assetId, sha256, role })),
      draft: { kind: 'image', body: { chatSession: body.sessionId, prompt, count, ratio, resolution, referenceImages: bindings.map(binding => binding.input), useAgentOriginals: true } } });
  }
  check(rows.length <= requestedCount && targets.length <= requestedCount, '拟定目标多于请求数量，请重新核对');
  const missingCount = requestedCount - rows.length;
  const missingProductCount = requestedProductCount === null ? null : Math.max(0, requestedProductCount - variants.size);
  if (missingProductCount) uncertain.push({ key:'product-count', label:`还缺 ${missingProductCount} 个可以核实的款色` });
  return { requestedCount, requestedProductCount, recognizedCount: variants.size, confirmedTargetCount: rows.length, missingCount, missingProductCount,
    products: [...variants.values()], uncertain, rows };
}

export const imageBatchTool = {
  name: 'generate_image_batch',
  description: '为独立图片交付目标准备一张批量总确认卡（不执行）。以可见款式、配色和具体特征识别主体及近照；看不清标为 uncertain。每个款色/用途一个目标；多个同用途候选只写入 count。必须用本任务原图编号，不能猜测缺失目标。',
  parameters: { type: 'object', required: ['requestedCount', 'observations', 'targets'], properties: {
    requestedCount: { type: 'integer', minimum: 1, maximum: IMAGE_BATCH_LIMIT, description: '用户要求独立交付的目标数，不是上传图数或候选数' },
    requestedProductCount: { type: 'integer', minimum: 1, maximum: IMAGE_BATCH_LIMIT, description: '仅当用户另行给出要求核对的主体款色数量时填写；不把目标数或候选数抄到这里' },
    observations: { type: 'array', maxItems: 8, items: { type: 'object', required: ['source', 'role'], properties: {
      source: { type: 'integer', minimum: 1 }, role: { type: 'string', enum: ['subject', 'detail', 'uncertain'] },
      styleKey: { type: 'string', description: '无文件名的可见款式特征键，同款统一' }, colorKey: { type: 'string', description: '配色键，同色统一' },
      label: { type: 'string' }, evidence: { type: 'string', description: '为何能核实该款式/配色或与主体的关系，不能凭文件名' },
    } } },
    targets: { type: 'array', maxItems: IMAGE_BATCH_LIMIT, items: { type: 'object', required: ['source', 'targetKey', 'title', 'prompt', 'sources'], properties: {
      source: { type: 'integer', minimum: 1, description: '关联款色的主体编号；不强制作为此目标的出站参考' },
      targetKey: { type: 'string', description: '具体用途/部位；相同用途规范化为相同键' }, title: { type: 'string' }, prompt: { type: 'string' },
      sources: { type: 'array', maxItems: 8, items: { type: 'integer', minimum: 1 }, description: '同款同色，按期望发送顺序绑定的本轮原图编号' },
      count: { type: 'integer', minimum: 1, maximum: 4, description: '相同目标的候选数，默认 1' }, ratio: { type: 'string' }, resolution: { type: 'string' },
    } } },
  } },
};
