import { desktopError } from './store.js';

// One model-authored plan stays unified in the UI. Execution queues items
// internally under the configured worker limit; no user-side splitting is needed.
export const IMAGE_BATCH_LIMIT = 128;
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
    const dependsOn = raw.dependsOn === undefined ? [] : raw.dependsOn;
    check(Array.isArray(dependsOn) && dependsOn.length <= IMAGE_BATCH_LIMIT && dependsOn.every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) && new Set(dependsOn).size === dependsOn.length),
      `${at}.dependsOn 需为同一计划中不重复的任务编号数组`);
    const operation = raw.operation === undefined ? undefined : String(raw.operation);
    check(operation === undefined || (tool === 'generate_image' && ['edit', 'compose'].includes(operation)), `${at}.operation 仅图片任务可用 edit 或 compose`);
    check(operation !== 'edit' || references.length > 0 || dependsOn.length > 0, `${at} 指定 edit 时需要参考图或前置任务`);
    check(operation !== 'compose' || references.length + dependsOn.length >= 2, `${at} 指定 compose 时至少需要两组参考输入`);
    return {
      id, tool, kind: tool === 'generate_video' ? 'video' : 'image', title, description, prompt, count,
      referenceNumbers: references, references: picked, dependsOn, operation,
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
    const bindings = task.references.map((entry, i) => ({ number: task.referenceNumbers[i], assetId: entry.input.assetId, sha256: entry.input.expectedOriginalSha256 || null, role: 'reference' }));
    const markerInputs = task.dependsOn.map(id => ({ dependencyPlanId: id }));
    const inputs = [...task.references.map(entry => entry.input), ...markerInputs];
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
  description: '把独立媒体交付需求整理成一份待用户确认的任务计划；只规划，不执行、不提交、不扣费。由你理解对话和参考图后决定 tool、拆分粒度、提示词、每项数量及 dependsOn 依赖。每个任务可独立生成 1–4 个候选；同一参考可被任意多个任务使用，多个参考可合并进同一任务。dependsOn 中的前置任务完成后，其成图会自动加入本任务的参考图。看不清或缺少关键信息时先向用户询问，不编造。',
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
        count: { type: 'integer', minimum: 1, maximum: 4, description: '此任务希望生成的候选结果数，默认 1；各任务独立，不代表识别了多少对象' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: '必须先完成的同计划任务 id；这些任务的成图会作为本任务的参考输入' },
        operation: { type: 'string', enum: ['edit', 'compose'], description: '图片任务的编辑方式：edit 修改参考，compose 融合多个来源；普通生成可省略' },
        region: { type: 'string', description: '可选：该任务关注参考图中的局部位置或对象，供提示词理解与界面展示，不要求先做观察清单' },
        ratio: { type: 'string' }, resolution: { type: 'string' }, duration: { type: 'integer', minimum: 1, maximum: 45, description: '仅视频任务的时长秒数' },
      },
    } },
  } },
};
