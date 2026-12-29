import { desktopError } from './store.js';

// One model-authored plan stays unified in the UI. Execution queues items
// internally under the configured worker limit; no user-side splitting is needed.
export const IMAGE_BATCH_CHUNK_SIZE = 128;
// A parent plan may be much larger than one internal execution partition.
// Targets remain logical tasks; children only group those same task IDs.
export const IMAGE_BATCH_LIMIT = 512;
export const TASK_PLAN_TOOLS = Object.freeze(['generate_image', 'generate_video']);
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const validCount = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
const check = (ok, msg, code = 'DESKTOP_TASK_PLAN_INVALID') => { if (!ok) throw desktopError(msg, code, 400); };

function validateDependencies(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    check(!visiting.has(id), `任务依赖形成循环：${tasks.filter(task => visiting.has(task.id)).map(task => task.id).join(' → ')} → ${id}`, 'DESKTOP_TASK_PLAN_CYCLE');
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const task of tasks) visit(task.id);
}

// Compile a model-authored delivery plan. Only resource, reference and graph
// integrity are enforced here. Object identity, semantic grouping, prompt
// wording and the number of outputs remain decisions made by the model.
export function compileMediaPlan(args, book, body = {}, context = {}) {
  context ||= {};
  check(args && typeof args === 'object' && !Array.isArray(args), '任务计划必须是一个对象');
  check(Array.isArray(args.tasks) && args.tasks.length >= 1 && args.tasks.length <= IMAGE_BATCH_LIMIT, `任务计划需包含 1–${IMAGE_BATCH_LIMIT} 项任务`);
  check(!body.editSelection && book.scoped, '批量任务计划只能从当前已核验的对话发起');
  const goal = String(args.goal || '').trim().slice(0, 2000);
  const ids = new Set();
  const tasks = args.tasks.map((raw, index) => {
    const at = `tasks[${index}]`;
    check(raw && typeof raw === 'object' && !Array.isArray(raw), `${at} 必须是任务对象`);
    const id = raw.id === undefined || raw.id === '' ? `task_${index + 1}` : text(raw.id, 64);
    check(/^[A-Za-z0-9_-]{1,64}$/.test(id) && !ids.has(id), `${at}.id 需为唯一的短标识，可包含字母、数字、下划线和连字符`);
    ids.add(id);
    const tool = String(raw.tool || '').trim();
    check(TASK_PLAN_TOOLS.includes(tool), `${at}.tool 仅支持 ${TASK_PLAN_TOOLS.join(' / ')}`);
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    check(prompt && prompt.length <= 32000, `${at}.prompt 需为可执行的文字提示词，最多 32000 字符`);
    const title = text(raw.title, 120) || text(raw.description, 160) || text(prompt.replace(/\s+/g, ' '), 80) || `任务 ${index + 1}`;
    const description = text(raw.description, 500) || title;
    const count = raw.count === undefined ? 1 : raw.count;
    check(validCount(count, 4) && (tool !== 'generate_video' || count === 1), `${at}.count 图片任务需为 1–4 的整数，视频任务为 1`);
    const references = raw.references === undefined ? [] : raw.references;
    check(Array.isArray(references) && references.length <= 8 && references.every(number => Number.isInteger(number) && number >= 1),
      `${at}.references 需为目录中的参考图编号数组，最多 8 张`);
    const picked = book.picked(references, 8);
    check(picked.every(entry => entry.usable !== false && entry.input?.assetId && text(entry.label, 200)),
      `${at}.references 包含无法从资产库读取的素材，请只使用当前来源目录中的可用编号`);
    const roles = raw.roles === undefined ? [] : raw.roles;
    const allowedRoles=['base','current','structure','color','style','reference'];
    check(Array.isArray(roles)&&roles.every(role=>allowedRoles.includes(role))&&(!roles.length||roles.length===references.length),`${at}.roles 需为空或与 references 一一对应，可选：${allowedRoles.join('、')}`);
    const dependsOn = raw.dependsOn === undefined ? [] : raw.dependsOn;
    check(Array.isArray(dependsOn) && dependsOn.length <= IMAGE_BATCH_LIMIT && dependsOn.every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) && new Set(dependsOn).size === dependsOn.length),
      `${at}.dependsOn 需为同一计划中不重复的任务编号数组`);
    const operation = raw.operation === undefined ? undefined : String(raw.operation);
    check(operation === undefined || (tool === 'generate_image' && ['edit', 'compose'].includes(operation)), `${at}.operation 仅图片任务可用 edit 或 compose`);
    check(operation !== 'edit' || references.length > 0 || dependsOn.length > 0, `${at} 指定 edit 时需要参考图或前置任务`);
    check(operation !== 'compose' || references.length + dependsOn.length >= 2, `${at} 指定 compose 时至少需要两组参考输入`);
    return {
      id, tool, kind: tool === 'generate_video' ? 'video' : 'image', title, description, prompt, count,
      referenceNumbers: references, references: picked, roles, dependsOn, operation,
      ...(typeof raw.region === 'string' && text(raw.region, 160) ? { region: text(raw.region, 160) } : {}),
      ...(raw.ratio === undefined ? {} : { ratio: String(raw.ratio).trim().slice(0, 24) }),
      ...(raw.resolution === undefined ? {} : { resolution: String(raw.resolution).trim().slice(0, 24) }),
      ...(tool === 'generate_video' && raw.duration !== undefined ? { duration: raw.duration } : {}),
    };
  });
  for (const [index, task] of tasks.entries()) for (const dependency of task.dependsOn) {
    check(dependency !== task.id && ids.has(dependency), `tasks[${index}].dependsOn 引用了不存在的任务 ${dependency}`);
  }
  validateDependencies(tasks);
  const rows = tasks.map(task => {
    const bindings = task.references.map((entry, i) => ({ number: task.referenceNumbers[i], assetId: entry.input.assetId, sha256: entry.input.expectedOriginalSha256 || null, role: task.roles[i] || 'reference' }));
    const markerInputs = task.dependsOn.map(id => ({ dependencyPlanId: id }));
    const inputs = [...task.references.map((entry, i) => ({ ...entry.input, role: task.roles[i] || 'reference' })), ...markerInputs];
    // Prompts stay task-local. The model decides which shared constraints are
    // applicable and writes them into each task instead of a global tail being
    // copied blindly onto every independent deliverable.
    const prompt = task.prompt;
    const bodyForTask = task.kind === 'video'
      ? { chatSession: body.sessionId, prompt, count: task.count, ...(inputs.length ? { imageUrls: inputs } : {}), ...(task.ratio ? { ratio: task.ratio } : {}), ...(task.resolution ? { resolution: task.resolution } : {}), ...(task.duration === undefined ? {} : { duration: task.duration }), ...(inputs.length ? { useAgentOriginals: true } : {}) }
      : { chatSession: body.sessionId, prompt, count: task.count, ...(inputs.length ? { referenceImages: inputs } : {}), ...(task.ratio ? { ratio: task.ratio } : {}), ...(task.resolution ? { resolution: task.resolution } : {}), ...(task.operation ? { operation: task.operation } : {}), ...(inputs.length ? { useAgentOriginals: true } : {}) };
    return {
      planId: task.id, targetKey: task.id, tool: task.tool, title: task.title, description: task.description, product: task.title,
      prompt, count: task.count, dependsOn: task.dependsOn, ...(task.region ? { region: task.region } : {}), bindings,
      draft: { kind: inputs.length ? (task.kind === 'video' ? 'video' : 'edit') : task.kind, body: bodyForTask },
    };
  });
  return { version:2, goal, tasksCount:tasks.length, confirmedTargetCount:rows.length, rows };
}

// Descriptive input names for the language model. Counts describe output
// capacity, never a required number of recognized products or input regions.
export const mediaTasksTool = {
  name: 'plan_media_tasks',
  description: '把独立媒体交付需求整理成一份待用户确认的任务计划；只规划，不执行、不提交、不扣费。由你理解对话和参考图后决定 tool、拆分粒度、提示词、每项数量及 dependsOn 依赖。每个任务可独立生成 1–4 个候选；同一参考可被任意多个任务使用，多个参考可合并进同一任务。dependsOn 中的前置任务完成后，其成图会自动加入本任务的参考图。单份父计划最多512项目标，超过128项时自动分批但只需一次确认。看不清或缺少关键信息时先向用户询问，不编造。',
  parameters: { type: 'object', required: ['goal', 'tasks'], properties: {
    goal: { type: 'string', description: '这次计划要完成的最终交付目标' },
    tasks: { type: 'array', minItems: 1, maxItems: IMAGE_BATCH_LIMIT, items: {
      type: 'object', required: ['tool', 'title', 'prompt'], properties: {
        id: { type: 'string', description: '可选的任务短标识，同一计划内唯一；被 dependsOn 引用时填写' },
        tool: { type: 'string', enum: TASK_PLAN_TOOLS, description: '执行此任务的实际工具' },
        title: { type: 'string', description: '面向用户的简要任务名' },
        description: { type: 'string', description: '可选的具体交付说明' },
        prompt: { type: 'string', description: '这条任务自包含的完整提示词；只写本目标需要的对象、参考、限制和适用的公共风格，不要把无关的全局要求复制给所有任务' },
        references: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 8, description: '来源目录里的参考图编号；可复用、可多图合并；空数组表示纯文本生成' },
        roles: { type: 'array', items: { type: 'string', enum: ['base','current','structure','color','style','reference'] }, description: '可选：与 references 按位置对应，说明每张参考在本任务中的作用。base/current为编辑底图，structure结构、color颜色、style风格、reference普通辅助' },
        count: { type: 'integer', minimum: 1, maximum: 4, description: '此任务希望生成的候选结果数，默认 1；各任务独立，不代表识别了多少对象' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: '必须先完成的同计划任务 id；这些任务的成图会作为本任务的参考输入' },
        operation: { type: 'string', enum: ['edit', 'compose'], description: '图片任务的编辑方式：edit 修改参考，compose 融合多个来源；普通生成可省略' },
        region: { type: 'string', description: '可选：该任务关注参考图中的局部位置或对象，供提示词理解与界面展示，不要求先做观察清单' },
        ratio: { type: 'string' }, resolution: { type: 'string' }, duration: { type: 'integer', minimum: 1, maximum: 60, description: '仅视频任务，按所选模型的时长范围填写秒数' },
      },
    } },
  } },
};

// Expand a repeated per-target template into ordinary logical plan rows. The
// template has no permission to create a task for a reference that is absent
// from the verified catalogue. Complex many-to-many graphs still use
// plan_media_tasks; this tool only removes repetitive JSON from the model.
export function expandBatchTransform(args = {}, book, body = {}, context = {}) {
  context ||= {};
  check(args && typeof args === 'object' && !Array.isArray(args), '批处理模板必须是一个对象');
  const topFields=new Set(['goal','prompt','targets','operation','mapping','references','countPerTarget','titleTemplate','ratio','resolution','duration','taskOperation','overrides']);
  const unknownTop=Object.keys(args).find(key=>!topFields.has(key));check(!unknownTop,`plan_batch_transform 不支持字段 ${unknownTop||''}`,'DESKTOP_TEMPLATE_UNKNOWN_FIELD');
  const targets = args.targets;
  check(targets && typeof targets === 'object' && !Array.isArray(targets), 'targets 需描述目标集合');
  const targetFields=new Set(['source','selection','numbers']),unknownTarget=Object.keys(targets).find(key=>!targetFields.has(key));check(!unknownTarget,`targets 不支持字段 ${unknownTarget||''}`,'DESKTOP_TEMPLATE_UNKNOWN_FIELD');
  const source = targets.source;
  check(['current_submission', 'available'].includes(source), 'targets.source 仅支持 current_submission 或 available');
  // Scope selection uses the live public directory. compileMediaPlan then binds
  // the same numbers via book.picked, just like a non-template plan.
  const directory = book.input;
  check(['all','listed'].includes(targets.selection),'targets.selection 必须明确为 all 或 listed','DESKTOP_TEMPLATE_SELECTION_REQUIRED');
  if(targets.selection==='all')check(!Object.hasOwn(targets,'numbers'),'selection=all 不能同时携带 targets.numbers，请删除编号或改用 listed','DESKTOP_TEMPLATE_SELECTION_CONFLICT');
  if(targets.selection==='listed'){
    check(Array.isArray(targets.numbers)&&targets.numbers.length>0,'selection=listed 必须提供非空 numbers 数组','DESKTOP_TEMPLATE_SELECTION_EMPTY');
    check(targets.numbers.length<=IMAGE_BATCH_LIMIT,'targets.numbers 数量超过父计划容量','DESKTOP_TEMPLATE_SELECTION_CONFLICT');
    check(targets.numbers.every(n=>Number.isInteger(n)&&n>=1&&n<=directory.length),'targets.numbers 含类型错误或超出当前目录范围的编号','DESKTOP_TEMPLATE_SELECTION_INVALID');
    check(new Set(targets.numbers).size===targets.numbers.length,'targets.numbers 含重复编号，请去重后再提交','DESKTOP_TEMPLATE_SELECTION_INVALID');
  }
  const available = new Map();
  for (const [index, entry] of directory.entries()) {
    if (entry.removed || (source === 'current_submission' && entry.origin !== 'current')) continue;
    const number = entry.number || index + 1;
    available.set(number, {number, label:entry.label, usable:entry.usable});
  }
  const selected = targets.selection === 'all' ? [...available.values()] : targets.numbers.map(n=>available.get(n));
  check(selected.length > 0 && selected.every(Boolean), '所选范围没有可用目标或包含范围外素材，未创建任何计划','DESKTOP_TEMPLATE_SELECTION_INVALID');
  check(selected.length <= IMAGE_BATCH_LIMIT, `单份父计划最多展开 ${IMAGE_BATCH_LIMIT} 个目标；超出总容量时不会截断，请明确拆分多个父计划`);
  check(selected.every(entry => entry.usable !== false), '目标目录包含失效素材，请先核对素材有效性');
  const tool = args.operation || 'generate_image';
  check(TASK_PLAN_TOOLS.includes(tool), 'operation 仅支持 generate_image 或 generate_video');
  check(args.mapping === undefined || args.mapping === 'each', 'mapping 仅支持 each；多对一、多对多或任意依赖请使用 plan_media_tasks');
  check(typeof args.prompt === 'string' && args.prompt.trim(), '缺少公共任务提示词');
  const commonRefs = args.references === undefined ? [] : args.references;
  const validRefs = refs => Array.isArray(refs) && refs.every(n => Number.isInteger(n) && n >= 1 && n <= directory.length);
  check(validRefs(commonRefs) && commonRefs.length <= 7, 'references 需为已核验目录编号；因每个目标会占用1个主体槽位，公共附加参考最多7项');
  const count = args.countPerTarget === undefined ? 1 : args.countPerTarget;
  const rawOverrides = args.overrides === undefined ? [] : args.overrides;
  check(Array.isArray(rawOverrides), 'overrides 需为按目标覆盖项的数组');
  const selectedNumbers = new Set(selected.map(entry => entry.number)), overrides = new Map();
  const overrideFields = new Set(['number','title','description','prompt','references','count','ratio','resolution','duration','taskOperation','region']);
  const sameValue = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [position, row] of rawOverrides.entries()) {
    check(row && typeof row === 'object' && !Array.isArray(row) && Number.isInteger(row.number), `overrides[${position}] 缺少有效目标编号`, 'DESKTOP_TEMPLATE_OVERRIDE_TARGET');
    check(selectedNumbers.has(row.number), `overrides[${position}] 指向的素材 ${row.number} 不在本次展开目标集合中`, 'DESKTOP_TEMPLATE_OVERRIDE_TARGET');
    const unknownField = Object.keys(row).find(key => !overrideFields.has(key));
    check(!unknownField, `overrides[${position}] 含不支持的字段 ${unknownField || ''}`, 'DESKTOP_TEMPLATE_OVERRIDE_FIELD');
    if (row.references !== undefined) check(validRefs(row.references) && row.references.length <= 7, `overrides[${position}].references 需为已核验目录编号，附加参考最多7项`, 'DESKTOP_TEMPLATE_REFERENCE_LIMIT');
    const previous = overrides.get(row.number) || { number: row.number };
    for (const [field, value] of Object.entries(row)) {
      if (field === 'number' || value === undefined) continue;
      if (Object.hasOwn(previous, field) && !sameValue(previous[field], value)) check(false, `素材 ${row.number} 的覆盖字段 ${field} 发生冲突，请合并后只保留一个明确要求`, 'DESKTOP_TEMPLATE_OVERRIDE_CONFLICT');
      previous[field] = value;
    }
    overrides.set(row.number, previous);
  }
  const tasks = selected.map((target, index) => {
    const override = overrides.get(target.number) || {};
    // The mapped target is always first. Additional common or per-target
    // references may follow, but duplicates do not multiply attachments.
    const references = [...new Set([target.number, ...commonRefs, ...(override.references || [])])];
    check(references.length <= 8, `素材 ${target.number} 的主体、公共参考与单项覆盖参考去重后共 ${references.length} 项，超过单任务8项输入上限；未创建计划，请减少参考后重试`, 'DESKTOP_TEMPLATE_REFERENCE_LIMIT');
    const title = override.title === undefined ? entryTitle(target,args.titleTemplate,index) : override.title;
    return { id:`target_${target.number}`, tool, title, description:override.description, prompt:override.prompt ?? args.prompt,
      references, count:override.count ?? count, ...((override.ratio ?? args.ratio) === undefined ? {} : { ratio:override.ratio ?? args.ratio }),
      ...((override.resolution ?? args.resolution) === undefined ? {} : { resolution:override.resolution ?? args.resolution }),
      ...((override.duration ?? args.duration) === undefined ? {} : { duration:override.duration ?? args.duration }),
      ...((override.taskOperation ?? args.taskOperation) === undefined ? {} : { operation:override.taskOperation ?? args.taskOperation }),
      ...(override.region === undefined ? {} : { region:override.region }) };
  });
  const plan = compileMediaPlan({ goal:args.goal, tasks }, book, body, context);
  return { ...plan, version:3, expansion:{ mapping:'each', targets:selected.map(entry => entry.number), template:true, commonReferences:commonRefs } };
}
function entryTitle(entry, template, index) {
  if (typeof template !== 'string' || !template.trim()) return `目标 ${entry.number}`;
  return template.trim().replaceAll('{number}',String(entry.number)).replaceAll('{label}',entry.label || '').replaceAll('{index}',String(index+1)).slice(0,120);
}

// Semantic review receives the original compact template, never defaults
// inferred from an expanded row (the first row may be an override).
export function templateAuditEvidence(args, plan) {
  return {
    kind:'repeated-template',
    template:JSON.parse(JSON.stringify(args)),
    programFacts:{
      expandedTargets:plan.rows.length,
      expectedOutputs:plan.rows.reduce((sum,row)=>sum+Number(row.count||1),0),
      firstTargetIds:plan.rows.slice(0,3).map(row=>row.planId),
      lastTargetIds:plan.rows.slice(-3).map(row=>row.planId),
      dependencies:'each target is independent; no generated dependency edges',
    },
  };
}

export const batchTransformTool = {
  name:'plan_batch_transform',
  description:`把一份重复处理模板按已核验素材集合自动展开成独立的待确认任务；只规划，不执行、不提交、不扣费。适合多个目标分别做相同处理时使用，每个目标独立计数和重试。映射 each 表示一个目标对应一个逻辑任务，仍可附加公共参考；多对一、多对多、不同子任务模型或依赖图请用 plan_media_tasks。单份父计划最多 ${IMAGE_BATCH_LIMIT} 个目标，超过 ${IMAGE_BATCH_CHUNK_SIZE} 项自动分区但仍统一确认和汇总；超过总容量不得截断。`,
  parameters:{ type:'object', required:['goal','targets','prompt'], properties:{
    goal:{type:'string',description:'统一批处理目标'}, prompt:{type:'string',description:'适用于每个映射目标的完整局部提示词，只描述本目标需要的创作要求'},
    targets:{type:'object',required:['source','selection'],properties:{source:{type:'string',enum:['current_submission','available']},selection:{type:'string',enum:['all','listed']},numbers:{type:'array',items:{type:'integer',minimum:1},description:'selection 为 listed 时指定目标编号'}}},
    operation:{type:'string',enum:TASK_PLAN_TOOLS},mapping:{type:'string',enum:['each']},
    references:{type:'array',items:{type:'integer',minimum:1},maxItems:7,description:'所有任务共享的附加参考编号；与主体及单项附加去重后总计最多8项'},
    countPerTarget:{type:'integer',minimum:1,maximum:4},titleTemplate:{type:'string',description:'可选标题模板，支持 {number} {label} {index}'},
    ratio:{type:'string'},resolution:{type:'string'},duration:{type:'integer',minimum:1,maximum:60},taskOperation:{type:'string',enum:['edit','compose']},
    overrides:{type:'array',items:{type:'object',required:['number'],properties:{number:{type:'integer',minimum:1},title:{type:'string'},prompt:{type:'string'},references:{type:'array',items:{type:'integer',minimum:1},maxItems:7,description:'附加到此目标的参考；与主体及公共参考去重后总计最多8项'},count:{type:'integer',minimum:1,maximum:4},ratio:{type:'string'},resolution:{type:'string'},duration:{type:'integer'},taskOperation:{type:'string',enum:['edit','compose']},region:{type:'string'}}}},
  }},
};
