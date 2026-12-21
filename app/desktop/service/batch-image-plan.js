import { desktopError } from './store.js';

export const IMAGE_BATCH_LIMIT = 16;
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const key = value => text(value, 120).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const validCount = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
const check = (ok, msg) => { if (!ok) throw desktopError(msg, 'DESKTOP_BATCH_PLAN'); };

// The verified file number and the model's proposed region are separate coordinates.
// Regions never resolve assets. They describe where to find a style in an unchanged original.
function compileStyleSelection(args, book, body, context = {}) {
  const {observations, targets} = args;
  // The model interprets the user's request and proposes a count. The server
  // checks it against region-bound observations and one target per distinct style.
  const count = args.requestedCount;
  check(validCount(count, IMAGE_BATCH_LIMIT), `独立目标数必须为 1–${IMAGE_BATCH_LIMIT}`);
  check(!body.editSelection && book.scoped && book.attachedCount > 0, '分款方案必须引用本轮已核验的原图');
  check(args.requestedProductCount == null, '分款方案的独立目标数不能作为商品件数');
  check(Array.isArray(observations) && observations.length <= IMAGE_BATCH_LIMIT && Array.isArray(targets) && targets.length <= count, '款式观察或目标明细无效');
  const regions = new Map(), products = new Map(), annotated = new Set(), uncertain = [], rows = [];
  for (const obs of observations) {
    const {source} = obs || {};
    const [entry] = book.picked([source]);
    check(entry.attached && entry.input?.assetId && /^[a-f0-9]{64}$/i.test(entry.input.expectedOriginalSha256 || ''), '仅接受本任务已核验的原图');
    const region = key(obs.region), style = key(obs.styleKey), color = key(obs.colorKey);
    const role = obs.role;
    check(['subject','detail','uncertain'].includes(role), '款式观察角色无效');
    const certain = role !== 'uncertain' && style && color && text(obs.evidence,500);
    const location = JSON.stringify([entry.input.expectedOriginalSha256,region]);
    check(region && !regions.has(location), '同一原图区域不能被重复分配');
    annotated.add(source);
    regions.set(location,{source,style,color,role,certain,region:text(obs.region,120)});
    if (!certain) {
      uncertain.push({key:`region-${regions.size}`,label:`请确认原图 ${source}「${obs.region}」的款式`});
    } else if (role === 'subject') {
      if (!products.has(style)) products.set(style,{styleKey:style,colorKey:color,label:text(obs.label,100) || style,sourceNumbers:[],assetIds:[]});
      const product = products.get(style);
      if (!product.sourceNumbers.includes(source)) product.sourceNumbers.push(source);
      if (!product.assetIds.includes(entry.input.assetId)) product.assetIds.push(entry.input.assetId);
    }
  }
  for (let i=1;i<=book.attachedCount;i++) if (!annotated.has(i)) uncertain.push({key:`source-${i}`,label:`请核对原图 ${i}`});
  // A different number alone does not tell us which subset the user wants.
  if (products.size !== count) uncertain.push({key:'style-count',label:`辨认出 ${products.size} 款；请确认要做的 ${count} 款分别是哪几款`});
  const seen = new Set();
  for (const target of targets) {
    const {source,sources:refs,ratio,resolution} = target || {};
    const [entry] = book.picked([source]);
    const primary = regions.get(JSON.stringify([entry.input?.expectedOriginalSha256,key(target.region)]));
    const title = text(target.title,120), purpose = key(target.targetKey), prompt = text(target.prompt,32000);
    check(primary?.source === source && primary.certain && primary.role === 'subject' && products.has(primary.style), '每项必须绑定已识别款式的准确原图区域');
    check(!seen.has(primary.style) && (target.count ?? 1) === 1 && title && purpose && prompt, '每款须为一个独立目标，各仅一张，不可重复计款或改为多候选');
    check(Array.isArray(refs) && refs.includes(source), '每项必须带对应主体原图');
    const originals = book.picked(refs);
    const bindings = originals.map((original,i) => {
      const number = refs[i];
      const matching = [...regions.values()].find(row => row.certain && row.source === number && row.style === primary.style && row.color === primary.color);
      check(original.attached && matching, '辅助原图必须有同款同色证据');
      return {number,assetId:original.input.assetId,sha256:original.input.expectedOriginalSha256,role: number === source ? 'subject' : matching.role};
    });
    check(new Set(bindings.map(row=>row.sha256)).size === bindings.length, '目标引用不能重复绑定同一原图');
    seen.add(primary.style);
    const scopedPrompt = `${prompt}\n仅提取主体原图 ${source} 的「${primary.region}」款式，不合并其他款。此前用户交付要求：${String(context.brief || '').slice(0,1000)}。本轮用户要求优先：${String(context.choice || '').slice(0,500)}`;
    rows.push({targetKey:JSON.stringify([primary.style,purpose]),title,purpose,product:products.get(primary.style).label,styleKey:primary.style,colorKey:primary.color,
      prompt:scopedPrompt,count:1,bindings,draft:{kind:'image',body:{chatSession:body.sessionId,prompt:scopedPrompt,count:1,ratio,resolution,referenceImages:originals.map(row=>row.input),useAgentOriginals:true}}});
  }
  return {requestedCount:count,requestedProductCount:null,recognizedCount:products.size,confirmedTargetCount:rows.length,missingCount:count-rows.length,missingProductCount:null,
    products:[...products.values()],uncertain,rows};
}

// Numbers address the verified turn catalogue; model labels never select files.
export function compileImageBatch(args, book, body, taskContext) {
  // Region-bound observations opt into the multi-style plan. This is a tool
  // argument chosen by the model, not a classification of the user's wording.
  if (Array.isArray(args?.observations) && args.observations.some(row => text(row?.region, 120))) {
    return compileStyleSelection(args,book,body,taskContext);
  }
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
  description: '为独立图片交付目标准备一张批量总确认卡（不执行）。根据用户意图和已核验图片决定目标数。以可见款式、配色和具体特征识别主体及近照；看不清标为 uncertain。若一张原图中的不同区域含多个独立款式，对每个可辨位置分别填写 region 的 subject 观察，目标也填匹配 region 并各一张；否则每个原件一条观察。多个同用途候选只写入 count。必须用目录原图编号，不猜测缺失目标或额外款式。',
  parameters: { type: 'object', required: ['requestedCount', 'observations', 'targets'], properties: {
    requestedCount: { type: 'integer', minimum: 1, maximum: IMAGE_BATCH_LIMIT, description: '用户要求独立交付的目标数，不是上传图数或候选数' },
    requestedProductCount: { type: 'integer', minimum: 1, maximum: IMAGE_BATCH_LIMIT, description: '仅当用户另行给出要求核对的主体款色数量时填写；不把目标数或候选数抄到这里' },
    observations: { type: 'array', maxItems: IMAGE_BATCH_LIMIT, items: { type: 'object', required: ['source', 'role'], properties: {
      source: { type: 'integer', minimum: 1 }, role: { type: 'string', enum: ['subject', 'detail', 'uncertain'] },
      region: { type: 'string', description: '一张原图有多个需分别出图的款式/主体时必填：可辨别的位置或区域，例如「左上」；每个可区分位置一条 subject 观察，同一来源可有多款' },
      styleKey: { type: 'string', description: '无文件名的可见款式特征键，同款统一' }, colorKey: { type: 'string', description: '配色键，同色统一' },
      label: { type: 'string' }, evidence: { type: 'string', description: '为何能核实该款式/配色或与主体的关系，不能凭文件名' },
    } } },
    targets: { type: 'array', maxItems: IMAGE_BATCH_LIMIT, items: { type: 'object', required: ['source', 'targetKey', 'title', 'prompt', 'sources'], properties: {
      source: { type: 'integer', minimum: 1, description: '主体原图编号；分区域方案须对应某条 subject 观察的 source' },
      region: { type: 'string', description: '分区域出款时必填，须与该来源的 subject 观察区域完全对应' },
      targetKey: { type: 'string', description: '具体用途/部位；相同用途规范化为相同键' }, title: { type: 'string' }, prompt: { type: 'string' },
      sources: { type: 'array', maxItems: 8, items: { type: 'integer', minimum: 1 }, description: '同款同色，按期望发送顺序绑定的本轮原图编号' },
      count: { type: 'integer', minimum: 1, maximum: 4, description: '相同目标的候选数，默认 1' }, ratio: { type: 'string' }, resolution: { type: 'string' },
    } } },
  } },
};
