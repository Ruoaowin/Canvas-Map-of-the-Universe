const ENTRY_LIMIT = 56 // Up to eight references and 24 independent prompt/output pairs.
const nodeKinds = new Set(['info', 'image_input', 'image_prompt', 'image_output'])
const clean = (value, size) => typeof value === 'string' ? value.trim().slice(0, size) : ''

export function normalizeTaskWorkflow(input) {
  if (!input || !Array.isArray(input.nodes) || input.nodes.length < 2 || input.nodes.length > ENTRY_LIMIT) return null
  const title = clean(input.title, 60)
  if (!title) return null
  const nodes = []
  const levels = new Map()
  for (const entry of input.nodes) {
    if (!entry || typeof entry !== 'object') return null
    const id = clean(entry.id, 40)
    const title = clean(entry.title, 40)
    const goal = clean(entry.goal, 240)
    const action = clean(entry.action, 640)
    const output = clean(entry.output, 240)
    const deps = entry.dependsOn
    if (!/^[a-z][a-z0-9_-]*$/i.test(id) || levels.has(id) || !title || !goal || !action || !output || !Array.isArray(deps) || deps.length > 6 || new Set(deps).size !== deps.length || deps.some(dep => !levels.has(dep))) return null
    const kind = entry.kind ?? 'info'
    if (!nodeKinds.has(kind)) return null
    const parents = deps.map(dep => nodes.find(node => node.id === dep))
    if (kind === 'image_input' && deps.length) return null
    if (kind === 'image_output' && (parents.length !== 1 || parents[0].kind !== 'image_prompt')) return null
    if (kind === 'image_prompt' && !parents.every(parent => ['image_input', 'image_output', 'info'].includes(parent.kind))) return null
    const level = deps.length ? 1 + Math.max(...deps.map(dep => levels.get(dep))) : 0
    levels.set(id, level)
    const sourceIndex = entry.sourceIndex
    if (sourceIndex !== undefined && (kind !== 'image_input' || !Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= 8)) return null
    if (entry.pendingInput === true && (kind !== 'image_input' || sourceIndex !== undefined)) return null
    const modelRef = kind === 'image_prompt' && typeof entry.modelRef === 'string' && entry.modelRef.trim() ? entry.modelRef.trim().slice(0, 160) : undefined
    nodes.push({ id, kind, title, goal, action, output, dependsOn: deps.slice(), level,
      ...(modelRef ? {modelRef} : {}),
      ...(sourceIndex !== undefined ? {sourceIndex} : {}), ...(entry.pendingInput===true ? {pendingInput:true} : {}) })
  }
  for (const node of nodes) {
    if (node.kind === 'image_input' && !nodes.some(child => child.kind === 'image_prompt' && child.dependsOn.includes(node.id))) return null
    if (node.kind === 'image_prompt' && nodes.filter(child => child.kind === 'image_output' && child.dependsOn.includes(node.id)).length !== 1) return null
  }
  return { title, nodes }
}

export function workflowLink(source, target) {
  if (target.kind === 'image_output') return { kind: 'result-output', role: 'result_output' }
  if (target.kind === 'image_prompt') return source.kind === 'info'
    ? { kind: 'info', role: 'product_info' } : { kind: 'ref', role: 'reference_image' }
  return { kind: 'workflow', role: 'workflow_dependency' }
}

export function patternTaskWorkflow(text) {
  if (!/工作流|任务编排|workflow/i.test(text) || !/提取|抽取|还原|抠出|分离|剥离|扒出|展开|拉平|extract/i.test(text) || !/图案|印花|花纹|纹样|图样|花型|贴图|pattern/i.test(text)) return null
  if (/不要(?:创建|生成|编排)?工作流|只(?:要|写)文案|视频工作流/.test(text)) return null
  const phone = /手机壳|手机套|保护壳|phone\s*case/i.test(text)
  const subject = phone ? '手机壳背面' : '物品表面'
  const action = `提取参考图中${subject}的可见图案，校正透视并平铺为正视的二维图稿。保留原有配色、文字、线条、比例和相对位置。去除${phone ? '壳体、边框、镜头组件' : '载体轮廓'}、背景、反光和阴影。遮挡处留空，不臆造细节，不添加其他元素。`
  return normalizeTaskWorkflow({ title: phone ? '手机壳背面图案提取' : '图案提取', nodes: [
    { id: 'source', kind: 'image_input', title: '原图', goal: '指定图案来源', action: '输入原图', output: '参考图', dependsOn: [] },
    { id: 'extract', kind: 'image_prompt', title: '图案提取', goal: '提取平面图案', action, output: '平面图稿', dependsOn: ['source'] },
    { id: 'result', kind: 'image_output', title: '提取结果', goal: '核对图案', action: '接收生成图片', output: '结果图片', dependsOn: ['extract'] },
  ] })
}

export function ecommerceTaskWorkflow(text) {
  if (!/工作流|任务编排|workflow/i.test(text) || !/主图/.test(text) || !/详情页/.test(text) || !/sku/i.test(text)) return null
  const nodes = [
    ['brief', '商品资料', '确认真实商品和规格', '收集商品实拍或白底图、SKU 表、尺寸、材质及已确认卖点。缺项先标记待补。', '商品资料清单', []],
    ['style', '视觉样板确认', '统一主图、SKU 图与详情页风格', '用代表款确认机位、裁切、用光、背景及文字留白，再放行三条制作线。', '确认后的视觉样板', ['brief']],
    ['hero', '主图', '突出商品与核心卖点', '按平台要求安排首图、卖点、细节和场景；保留商品真实结构和颜色。', '主图套组', ['style']],
    ['sku', 'SKU 图', '让顾客识别各可售规格', '固定机位、裁切和用光，按已核实 SKU 替换真实差异；尺寸差异用规格标签说明。', '逐 SKU 对应的图片', ['style']],
    ['detail', '详情页', '解释细节与购买须知', '按亮点、卖点细节、使用场景、规格材质、包装与须知排版。', '详情页分区稿', ['style']],
    ['review', '统一验收', '保证三组素材一致', '对照实拍和规格表逐项核验，确认颜色、结构、配件、命名和规格。', '通过验收的素材清单', ['hero', 'sku', 'detail']],
    ['export', '导出', '交付可上架文件', '按平台尺寸、格式、命名和顺序导出三类素材。', '主图、SKU 图、详情页交付包', ['review']],
  ].map(([id, title, goal, action, output, dependsOn]) => ({ id, title, goal, action, output, dependsOn }))
  return normalizeTaskWorkflow({ title: '电商商品视觉工作流', nodes })
}
