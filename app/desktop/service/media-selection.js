import { randomUUID } from 'node:crypto';
import { desktopError } from './store.js';

const fail = (message, code = 'DESKTOP_PLAN_MODEL_INVALID', status = 409) => desktopError(message, code, status);
const optionId = row => row.source === 'custom' && !String(row.value).startsWith('desktop:') ? `desktop:${row.value}` : row.value;
const selectedId = task => task.selection?.source === 'custom' ? `desktop:${task.selection.modelId}` : task.selection?.modelId;
const publicModel = row => ({
  source: row.source,
  provider: row.provider || '未知供应商',
  modelName: row.modelName || row.label || row.value,
  label: row.label || row.modelName,
  limits: row.limits || {},
  billing: row.billing?.price === undefined || row.billing?.price === null
    ? { unit: row.billing?.unit || '计费单位未知', price: null, display: '价格未知' }
    : row.billing,
});
const compatible = (row, task) => {
  const limits = row.limits || {}, p = task.parameters || {};
  if (Array.isArray(limits.ratios) && limits.ratios.length && p.ratio && !limits.ratios.includes(p.ratio)) return false;
  if (Array.isArray(limits.resolutions) && limits.resolutions.length && p.resolution && !limits.resolutions.includes(p.resolution)) return false;
  const c = limits.counts;
  if (c && Number.isFinite(Number(p.count)) && (Number(p.count) < Number(c.min ?? 1) || Number(p.count) > Number(c.max ?? 4))) return false;
  return true;
};
const intersect = (acc, values) => {
  if (!acc) return [...new Set(values)];
  return acc.filter(value => values.includes(value));
};
const dimensions = { ratio: 'ratios', resolution: 'resolutions' };
const labels = { ratio: '比例', resolution: '分辨率' };

export function createMediaSelectionService({ store, models }) {
  const planOf = id => {
    const batch = store.read('imageBatch', id);
    if (batch) {
      const tasks = batch.items.map(item => store.read('task', item.taskId)).filter(Boolean);
      return { kind: 'batch', id, plan: batch, tasks, scope: batch.key, locked: Boolean(batch.confirmed) };
    }
    const task = store.read('task', id);
    if(task?.pluginMedia)throw fail('插件任务请通过原确认卡操作','PERMISSION_DENIED',403);
    if (task) return { kind: 'single', id, plan: task, tasks: [task], scope: task.batchProposalId || '', locked: task.status !== 'confirmation_required' };
    throw fail('生成计划不存在', 'DESKTOP_PLAN_MISSING', 404);
  };
  const savePlan = (found, patch) => {
    const key = found.kind === 'batch' ? 'imageBatch' : 'task';
    return store.write(key, found.id, { ...found.plan, ...patch });
  };
  function safeSnapshot(snapshot) {
    return {
      snapshotId: snapshot.id,
      createdAt: snapshot.createdAt,
      groups: snapshot.groups.map(group => ({
        key: group.key, features: group.features, taskCount: group.tasks.length, taskIds: group.tasks,
        selectedRef: group.selectedRef,
        candidates: group.candidates.map(c => c.public || {
          ref: c.ref, value: c.value || c.optionId, optionId: c.optionId || c.value, source: c.source, provider: c.provider, modelName: c.modelName, label: c.label, limits: c.limits, billing: c.billing,
        }),
      })),
    };
  }
  // Only dimensions with a common nonempty choice set are offered. A mixed
  // initial value is represented as empty; selecting a value applies to the
  // whole still-pending plan after each task's actual model is checked.
  async function parameterSummary(found) {
    const tasks = found?.tasks.filter(task => task.status === 'confirmation_required') || [];
    if (!tasks.length) return null;
    const cache = new Map();
    const limits = {};
    for (const key of Object.keys(dimensions)) limits[key] = null;
    const current = { ratio: new Set(), resolution: new Set() };
    let supported = true;
    for (const task of tasks) {
      current.ratio.add(task.parameters?.ratio ?? '');
      current.resolution.add(task.parameters?.resolution ?? '');
      if (!cache.has(task.feature)) cache.set(task.feature, await models.generationOptions(task.feature));
      const live = cache.get(task.feature).find(row => optionId(row) === selectedId(task));
      if (!live) { supported = false; continue; }
      for (const [key, field] of Object.entries(dimensions)) {
        const values = live.limits?.[field];
        if (!Array.isArray(values) || !values.length) { limits[key] = []; continue; }
        const usable = values.filter(value => typeof value === 'string' && value);
        if (!usable.length) { limits[key] = []; continue; }
        limits[key] = intersect(limits[key], [...new Set(usable)]);
      }
    }
    const result = { taskCount: tasks.length };
    for (const key of Object.keys(dimensions)) {
      const available = supported && Array.isArray(limits[key]) ? limits[key] : [];
      const value = current[key].size === 1 ? [...current[key]][0] : '';
      result[key] = { options: available, value: available.includes(value) ? value : '', mixed: current[key].size > 1 };
    }
    return result;
  }
  async function discover({ planId = '', feature = 'text-to-image', features = [], parameters = {} } = {}) {
    let found = planId ? planOf(planId) : null;
    if (found?.locked) throw fail('计划已确认，模型选择已锁定', 'DESKTOP_PLAN_MODEL_LOCKED');
    const tasks = found ? found.tasks.filter(task => task.status === 'confirmation_required') : [{
      id: 'inspect', feature, parameters: parameters || {}, selection: null, status: 'confirmation_required', kind: feature?.includes('video') ? 'video' : 'image',
    }];
    if (!tasks.length) throw fail('没有待确认任务，无法更改模型', 'DESKTOP_PLAN_MODEL_LOCKED');
    const cache = new Map();
    const optionsFor = async task => {
      if (!cache.has(task.feature)) cache.set(task.feature, await models.generationOptions(task.feature));
      return cache.get(task.feature).filter(row => compatible(row, task));
    };
    const buckets = new Map();
    for (const task of tasks) {
      const feature = task.feature;
      if (!buckets.has(feature)) buckets.set(feature, []);
      buckets.get(feature).push(task);
    }
    const rawGroups = [];
    let index = 0;
    for (const [feature, bucket] of buckets) {
      const sets = await Promise.all(bucket.map(optionsFor));
      const intersection = sets[0].filter(row => sets.every(set => set.some(other => other.value === row.value)));
      const parts = [];
      if (intersection.length) parts.push({ features: [feature], tasks: bucket, options: intersection });
      else {
        const split = new Map();
        for (let i = 0; i < bucket.length; i++) {
          const signature = sets[i].map(row => row.value).sort().join('|');
          if (!split.has(signature)) split.set(signature, { features: [feature], tasks: [], options: sets[i] });
          split.get(signature).tasks.push(bucket[i]);
        }
        parts.push(...split.values());
      }
      for (const part of parts) rawGroups.push({ ...part, key: `g${++index}` });
    }
    let defaultOption = null;
    try {
      const selected = await models.select(tasks[0].feature);
      defaultOption = selected.source === 'custom' ? `desktop:${selected.modelId}` : selected.modelId;
    } catch {}
    const previous = found?.plan.modelSelection || {};
    const previousSnapshot = store.read('mediaModelSnapshot', found?.plan.modelSnapshotId || '');
    const candidates = [], groups = [], byOption = new Map();
    const addOption = row => {
      const value = optionId(row);
      if (byOption.has(value)) return byOption.get(value);
      const ref = `M${candidates.length + 1}`;
      const record = { ref, optionId: value, ...publicModel(row), featureOptions: {} };
      candidates.push({ ref, value, source: row.source, provider: record.provider, modelName: record.modelName, label: record.label, limits: record.limits, billing: record.billing });
      byOption.set(value, record);
      return record;
    };
    for (const group of rawGroups) {
      const opts = group.options.map(addOption);
      const existing = previous[group.key];
      let selectedRef = existing && existing.snapshotId === found?.plan.modelSnapshotId ? existing.ref : '';
      if (!selectedRef && opts.length === 1) selectedRef = opts[0].ref;
      if (!selectedRef) {
        const bound = bucketModel(group.tasks);
        selectedRef = opts.find(opt => opt.optionId === bound)?.ref || '';
        if (!selectedRef) {
          const savedDefault = previousSnapshot?.groups?.find(g => g.key === group.key)?.candidates?.find(c => c.optionId === defaultOption);
          selectedRef = savedDefault?.ref || '';
        }
        if (!selectedRef) selectedRef = opts.find(opt => opt.optionId === defaultOption)?.ref || '';
      }
      groups.push({ key: group.key, features: group.features, tasks: group.tasks.map(t => t.id), options: opts.map(opt => opt.ref), selectedRef });
    }
    const snapshot = {
      id: randomUUID(), planId: found?.id || '', scope: found?.scope || '', createdAt: Date.now(), candidates,
      groups: groups.map(g => ({ ...g, candidates: g.options.map(ref => candidates.find(c => c.ref === ref)) })),
    };
    store.write('mediaModelSnapshot', snapshot.id, snapshot);
    if (found) savePlan(found, { revision: Number(found.plan.revision) || 0, modelSnapshotId: snapshot.id });
    const result = safeSnapshot(snapshot);
    result.currentDefault = defaultOption
      ? publicModel((await models.generationOptions(tasks[0].feature)).find(row => optionId(row) === defaultOption) || {})
      : null;
    result.planId = found?.id || null;
    result.revision = Number(found?.plan.revision) || 0;
    result.priceNotice = '价格未知；不按零元计算';
    if (found) result.parameters = await parameterSummary(planOf(planId));
    return { result, snapshot };
  }
  function bucketModel(tasks) {
    if (!tasks.length) return '';
    const value = selectedId(tasks[0]);
    return tasks.every(t => selectedId(t) === value) ? value : '';
  }
  async function update({ planId, revision, snapshotId, candidateRef, groupKey = '', taskIds = [], account = '' } = {}) {
    const found = planOf(planId);
    if (found.locked) throw fail('计划已确认，模型选择已锁定；后续执行与重试继续使用原选择', 'DESKTOP_PLAN_MODEL_LOCKED');
    let planAccount = '';
    try { planAccount = found.kind === 'batch' ? JSON.parse(found.scope)[0] : found.plan.attachmentAccount; } catch {}
    if (account && planAccount && String(account) !== String(planAccount)) throw fail('账号已切换，不能修改该计划的模型', 'DESKTOP_AGENT_ACCOUNT_CHANGED');
    if (Number(revision) !== Number(found.plan.revision)) throw fail('计划版本已变化，请刷新最新选择器', 'DESKTOP_PLAN_REVISION_CONFLICT');
    const snapshot = store.read('mediaModelSnapshot', snapshotId || found.plan.modelSnapshotId || '');
    if (!snapshot) throw fail('候选快照已失效，请重新查询', 'DESKTOP_MODEL_SNAPSHOT_STALE');
    const candidate = snapshot.candidates?.find(row => row.ref === candidateRef);
    if (!candidate) throw fail('候选短编号不在最近一次快照中，请重新查询', 'DESKTOP_MODEL_SNAPSHOT_STALE');
    const matching = snapshot.groups.filter(group => group.candidates.some(c => c.ref === candidateRef));
    const group = groupKey ? matching.find(g => g.key === groupKey) : matching.length === 1 ? matching[0] : null;
    if (!group) throw fail('该候选无法唯一确定要修改的能力组，请说明组别', 'DESKTOP_MODEL_CHOICE_AMBIGUOUS');
    const subset = Array.isArray(taskIds) && taskIds.length ? [...new Set(taskIds)] : [];
    if (taskIds !== undefined && !Array.isArray(taskIds)) throw fail('taskIds 必须是任务编号数组', 'DESKTOP_PLAN_MODEL_TARGET');
    if (subset.length && (subset.length !== taskIds.length || subset.some(taskId => !group.tasks.includes(taskId)))) throw fail('所选任务不属于这个模型能力组，未修改任何任务', 'DESKTOP_PLAN_MODEL_TARGET');
    const targets = subset.length ? subset : group.tasks, wholeGroup = targets.length === group.tasks.length;
    const chosen = [];
    for (const taskId of targets) {
      const task = store.read('task', taskId);
      if (!task || task.status !== 'confirmation_required') throw fail('任务已不再等待确认', 'DESKTOP_PLAN_MODEL_LOCKED');
      const live = (await models.generationOptions(task.feature)).find(row => optionId(row) === candidate.value);
      if (!live || !compatible(live, task)) throw fail('候选模型已下线或不兼容当前任务参数', 'DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
      const selection = await models.select(task.feature, candidate.value);
      if (selection.source === 'platform' && !selection.accountId) throw fail('平台账号已切换或失效', 'DESKTOP_AGENT_ACCOUNT_CHANGED');
      chosen.push({ task, selection });
    }
    const planRevision = (Number(found.plan.revision) || 0) + 1;
    const record = { ref: candidate.ref, snapshotId: snapshot.id, optionId: candidate.value, provider: candidate.provider, modelName: candidate.modelName, label: candidate.label, billing: candidate.billing, revision: planRevision };
    store.transaction(() => {
      for (const { task, selection } of chosen) store.write('task', task.id, {
        ...task, selection, platformAccount: selection.source === 'platform' ? selection.accountId || '' : '',
        modelSelection: record, revision: planRevision, updatedAt: Date.now(),
      });
      const modelSelection = { ...(found.plan.modelSelection || {}) };
      if (wholeGroup) for (const taskId of group.tasks) delete modelSelection[`task:${taskId}`];
      for (const { task } of chosen) modelSelection[wholeGroup ? group.key : `task:${task.id}`] = record;
      savePlan(found, {
        revision: planRevision, modelSnapshotId: snapshot.id,
        modelSelection, updatedAt: Date.now(),
      });
    });
    const view = safeSnapshot(snapshot);
    view.revision = planRevision;
    if (wholeGroup) view.groups.find(g => g.key === group.key).selectedRef = candidate.ref;
    view.assignments = Object.fromEntries(chosen.map(({task}) => [task.id,{taskId:task.id,ref:candidate.ref,optionId:candidate.value,provider:candidate.provider,modelName:candidate.modelName,label:candidate.label,billing:candidate.billing,revision:planRevision}]));
    view.parameters = await parameterSummary(planOf(planId));
    view.pricePreview = { status: 'unknown', display: '价格未知', billing: candidate.billing, affectedTasks: targets.length };
    return view;
  }
  // A pending plan's shared ratio/resolution is an atomic edit, not a model
  // switch. Keep prompts, references, counts, dependencies and model routes.
  async function updateParameters({ planId, revision, parameters } = {}) {
    const found = planOf(planId);
    if (found.locked) throw fail('计划已确认，规格选择已锁定', 'DESKTOP_PLAN_MODEL_LOCKED');
    if (Number(revision) !== Number(found.plan.revision)) throw fail('计划版本已变化，请刷新最新规格', 'DESKTOP_PLAN_REVISION_CONFLICT');
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw fail('请选择比例或分辨率', 'DESKTOP_PLAN_PARAMETERS_INVALID', 400);
    const keys = Object.keys(parameters);
    if (!keys.length || keys.some(key => !Object.hasOwn(dimensions, key))) throw fail('仅可调整比例或分辨率', 'DESKTOP_PLAN_PARAMETERS_INVALID', 400);
    const updates = {};
    for (const key of keys) {
      const value = parameters[key];
      if (typeof value !== 'string' || !value.trim() || value.length > 32) throw fail(`${labels[key]}无效`, 'DESKTOP_PLAN_PARAMETERS_INVALID', 400);
      updates[key] = value.trim();
    }
    const pending = found.tasks.filter(task => task.status === 'confirmation_required');
    if (!pending.length) throw fail('没有待确认任务', 'DESKTOP_PLAN_MODEL_LOCKED');
    let changed = false;
    for (const task of pending) {
      if (Object.entries(updates).every(([key, value]) => task.parameters?.[key] === value)) continue;
      changed = true;
      const live = (await models.generationOptions(task.feature)).find(row => optionId(row) === selectedId(task));
      if (!live) throw fail('任务模型已失效，请刷新规格', 'DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
      for (const [key, value] of Object.entries(updates)) {
        const allowed = live.limits?.[dimensions[key]];
        if (!Array.isArray(allowed) || !allowed.includes(value)) throw fail(`所选${labels[key]}不适用于当前模型`, 'DESKTOP_PLAN_PARAMETER_UNAVAILABLE', 409);
      }
    }
    if (changed) {
      const planRevision = (Number(found.plan.revision) || 0) + 1;
      store.transaction(() => {
        const livePlan = planOf(planId);
        if (livePlan.locked) throw fail('计划已确认，规格选择已锁定', 'DESKTOP_PLAN_MODEL_LOCKED');
        if (Number(livePlan.plan.revision) !== Number(revision)) throw fail('计划版本已变化，请刷新最新规格', 'DESKTOP_PLAN_REVISION_CONFLICT');
        const now = Date.now();
        const modelSelection = Object.fromEntries(Object.entries(livePlan.plan.modelSelection || {}).map(([key, record]) => [key, { ...record, revision: planRevision }]));
        for (const task of pending) {
          if (Object.entries(updates).every(([key, value]) => task.parameters?.[key] === value)) continue;
          store.write('task', task.id, {
            ...task, parameters: { ...task.parameters, ...updates }, revision: planRevision,
            ...(task.modelSelection ? { modelSelection: { ...task.modelSelection, revision: planRevision } } : {}), updatedAt: now,
          });
        }
        savePlan(livePlan, { revision: planRevision, modelSelection, updatedAt: now });
      });
    }
    return (await discover({ planId })).result;
  }
  async function validateForConfirm(planId, expectedRevision) {
    const found = planOf(planId);
    if (found.locked) return true;
    if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== Number(found.plan.revision)) throw fail('确认卡版本已过期，请刷新后再确认', 'DESKTOP_PLAN_REVISION_CONFLICT');
    if (!found.plan.modelSnapshotId) return true;
    const snapshot = store.read('mediaModelSnapshot', found.plan.modelSnapshotId);
    const liveOption=async(feature,option)=> (await models.generationOptions(feature)).find(row => optionId(row) === option)
      || await models.configuredGenerationOption?.(option,feature);
    for (const [key,selected] of Object.entries(found.plan.modelSelection || {})) {
      if (key.startsWith('task:') || !selected) continue;
      const group = snapshot?.groups?.find(row => row.key === key),feature = group?.candidates?.[0]?.feature || found.tasks.find(t => group?.tasks?.includes(t.id))?.feature || found.tasks[0]?.feature || 'text-to-image';
      const current = await liveOption(feature,selected.optionId);
      if (!current) throw fail('已选模型候选已失效，请刷新选择器后再确认', 'DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
      if ((current.billing?.price ?? null) !== (selected.billing?.price ?? null)) throw fail('模型价格已变化，请刷新后再确认', 'DESKTOP_PLAN_PRICE_CHANGED');
    }
    for (const task of found.tasks.filter(task=>task.status==='confirmation_required')) {
      // A task-level override is stored as {groupKey:{optionId,...}}, while
      // plans also have per-task keys. Normalize both shapes before reading
      // optionId; treating the map itself as a selection silently skipped the
      // declared-model fallback below.
      const taskOverrides=task.modelSelection&&typeof task.modelSelection==='object'&&task.modelSelection.optionId===undefined?Object.values(task.modelSelection):[task.modelSelection].filter(Boolean);
      const planSelected=found.plan.modelSelection?.[`task:${task.id}`] || found.plan.modelSelection?.[Object.keys(found.plan.modelSelection||{}).find(key=>snapshot?.groups?.find(group=>group.key===key)?.tasks.includes(task.id))];
      const selected=taskOverrides.find(row=>row?.optionId) || planSelected;
      if (!selected?.optionId || !taskOverrides.length) continue;
      const feature = task.feature || found.tasks[0]?.feature;
      const current = await liveOption(feature,selected.optionId);
      if (!current) throw fail('任务已选模型候选已失效，请刷新选择器后再确认', 'DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
      if ((current.billing?.price ?? null) !== (selected.billing?.price ?? null)) throw fail('任务模型价格已变化，请刷新后再确认', 'DESKTOP_PLAN_PRICE_CHANGED');
      // A task-level or group override supersedes the original base model in
      // task.selection; never compare the new override to that stale base.
      const overridden=Boolean(taskOverrides.length||planSelected);
      if (!compatible(current, task) || (!overridden && selectedId(task) !== selected.optionId)) throw fail('任务选择与计划不一致，请刷新后再确认', 'DESKTOP_PLAN_MODEL_STALE');
    }
    return true;
  }
  // A replay is valid only while the exact pending selection is still live.
  function isPendingRevision(planId, revision, snapshotId) {
    const batch = store.read('imageBatch', planId);
    const plan = batch || store.read('task', planId);
    return Boolean(plan && (batch ? !plan.confirmed : plan.status === 'confirmation_required') &&
      plan.revision === revision && plan.modelSnapshotId === snapshotId);
  }
  async function resolveCandidate(candidateRef, snapshotId) {
    const snapshot=snapshotId && store.read('mediaModelSnapshot',snapshotId);
    if(snapshot && !snapshot.planId){
      const candidate=snapshot.candidates?.find(row=>row.ref===candidateRef);
      if(!candidate)throw fail('候选不属于本轮模型快照','DESKTOP_MODEL_SNAPSHOT_STALE');
      const optionIdValue=String(candidate.value||candidate.optionId||'');
      const feature=snapshot.groups.find(g=>g.options.includes(candidateRef))?.features?.[0] || 'image-to-image';
      const live=(await models.generationOptions(feature)).find(row=>optionId(row)===optionIdValue);
      if(!live)throw fail('候选模型已失效，请重新查询可用模型', 'DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');
      const id=optionIdValue;
      return {...live,id,ref:candidate.ref,snapshotId:snapshot.id,label:live.label||id,modelName:live.modelName||id,limits:{features:[feature],...live.limits,maxReferenceImages:live.capabilities?.inputs?.referenceImages?.max ?? live.limits?.maxReferenceImages}};
    }
    throw fail('候选编号不存在或已失效，请先调用 list_media_models', 'DESKTOP_MODEL_SNAPSHOT_STALE');
  }
  return { discover, update, updateParameters, validateForConfirm, isPendingRevision, resolveCandidate };
}
