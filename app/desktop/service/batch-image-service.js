import { randomUUID } from 'node:crypto';
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises';
import { desktopError } from './store.js';
import { taskRequestId } from './tasks.js';

const id = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const fail = (message, code = 'DESKTOP_BATCH_SCOPE', status = 409) => desktopError(message, code, status);
const category = 'imageBatch';
const scopeKey = scope => JSON.stringify([scope.account, scope.project, scope.session, scope.thread]);
const active = new Set(['submitting', 'processing']);
const inFlight = new Set(['queued', 'submitting', 'processing']);
const autoRetryCodes = new Set([
  'CUSTOM_API_CONNECTION_FAILED','DESKTOP_UPSTREAM_CONNECTION','EAI_AGAIN','ENOTFOUND','ECONNRESET','ETIMEDOUT',
  'CUSTOM_API_UPSTREAM_408','CUSTOM_API_UPSTREAM_429','CUSTOM_API_UPSTREAM_500','CUSTOM_API_UPSTREAM_502','CUSTOM_API_UPSTREAM_503','CUSTOM_API_UPSTREAM_504','CUSTOM_API_UPSTREAM_529',
]);

export function createImageBatchService({ store, tasks, resolveAccount, reviewCompletion }) {
  // Account guards are live closures. Persist only immutable scope metadata.
  const running = new Map();
  const reviews = new Map();
  const guards = new Map();
  const authorize = async account => {
    const principal = await resolveAccount();
    if (typeof principal?.account !== 'string' || typeof principal.assertCurrent !== 'function') throw fail('请先核验当前账号', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE');
    principal.assertCurrent();
    if (account !== undefined && account !== principal.account) throw fail('账号已切换，不能操作该批次', 'DESKTOP_AGENT_ACCOUNT_CHANGED');
    return principal;
  };
  function validateScope(scope) {
    if (!id(scope?.project) || !id(scope?.session) || ![undefined, ''].includes(scope?.thread) && (!id(scope.thread) || scope.thread !== scope.session)) throw fail('批次会话不完整');
    return { project: scope.project, session: scope.session, thread: scope.thread || '' };
  }
  // A turn identifies which accepted proposal is still eligible for confirmation.
  // A newer user turn rotates the revision. Runtime concurrency lives below this layer.
  function startTurn(context, taskId, principal) {
    if (taskId !== null && !id(taskId)) throw fail('任务计划缺少已核验的会话来源');
    const scope = { ...validateScope(context), account: principal.account };
    principal.assertCurrent();
    const key = scopeKey(scope), revision = randomUUID();
    store.write('imageBatchRevision', key, { revision, taskId });
    return { scope, taskId, key, revision, principal };
  }
  function current(turn) {
    turn.principal.assertCurrent();
    if (store.read('imageBatchRevision', turn.key)?.revision !== turn.revision) throw fail('这份任务计划已被更新', 'DESKTOP_BATCH_STALE');
  }
  function get(batchProposalId) {
    const batch = id(batchProposalId) && store.read(category, batchProposalId);
    if (!batch) throw fail('任务计划不存在', 'DESKTOP_BATCH_MISSING', 404);
    return batch;
  }
  const view = batch => {
    const revision = store.read('imageBatchRevision', batch.key);
    const expired = !batch.confirmed && revision?.revision !== batch.revision;
    const items = batch.items.map(({ targetId, taskId, dependencies, ...target }) => {
      const task = tasks.get(taskId);
      const status = expired ? 'expired' : batch.confirmed && task?.status === 'confirmation_required' ? 'queued' : task?.status || 'failed';
      const receipt = task ? tasks.view(task) : {};
      const progress = Math.max(0, Math.min(100, Number(receipt.progress) || 0));
      return { targetId, taskId, ...target, status, progress: status === 'completed' ? 100 : progress,
        attempt: task?.batchAttempt || 1, requestId: task ? taskRequestId(task) : taskId,
        outputs: receipt.outputs || [], error: receipt.error, model: receipt.model };
    });
    const completed = items.filter(item => item.status === 'completed').length;
    const failed = items.filter(item => item.status === 'failed' || item.status === 'cancelled').length;
    const progressing = items.some(item => inFlight.has(item.status));
    const status = expired ? 'expired' : !batch.confirmed ? 'confirmation_required' : progressing ? 'running' : completed === items.length ? 'completed' : completed || failed < items.length ? 'partial' : 'failed';
    return { batchProposalId: batch.id, goal: batch.goal || '', version: batch.version || 2, scope: { project: batch.scope.project, session: batch.scope.session, thread: batch.scope.thread },
      requestedCount: items.length, confirmedTargetCount: items.length, completed, failed, status,
      progress: items.length ? Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length) : 0, items,
      ...(batch.acceptance ? { acceptance:batch.acceptance } : {}),
      ...(batch.autoRetries?.length ? { autoRetries:batch.autoRetries } : {}),
      ...(tasks.runtimeInfo ? { concurrency: tasks.runtimeInfo() } : {}) };
  };
  async function prepare(turn, plan, signal) {
    current(turn);
    if (!plan.rows.length) throw fail('没有可执行的任务目标', 'DESKTOP_TASK_PLAN_INVALID', 400);
    const batchProposalId = randomUUID();
    const items = plan.rows.map(({ draft, ...row }) => ({ ...row, targetId:randomUUID(), taskId:randomUUID() }));
    const taskByPlanId = new Map(items.map(item => [item.planId, item.taskId]));
    for (const item of items) item.dependencies = (item.dependsOn || []).map(planId => taskByPlanId.get(planId)).filter(Boolean);
    const drafts = plan.rows.map(row => {
      const draft = JSON.parse(JSON.stringify(row.draft));
      const resolve = input => input?.dependencyPlanId ? { dependencyTaskId:taskByPlanId.get(input.dependencyPlanId) } : input;
      for (const field of ['referenceImages','imageUrls']) if (Array.isArray(draft.body[field])) draft.body[field] = draft.body[field].map(resolve);
      draft.body.title = row.title;
      return draft;
    });
    const proofs = items.map(item => ({ batchProposalId, targetId:item.targetId, taskId:item.taskId, account:turn.scope.account }));
    const prepared = await tasks.prepareBatchImages(drafts, proofs, signal);
    current(turn);
    const batch = { id:batchProposalId, key:turn.key, revision:turn.revision, scope:turn.scope, taskId:turn.taskId,
      version:plan.version || 2, goal:plan.goal || '', confirmed:false, items, createdAt:Date.now() };
    store.transaction(() => {
      current(turn);
      if (store.read('imageBatchRevision', turn.key)?.batchProposalId) throw fail('当前轮次已经生成确认卡', 'DESKTOP_BATCH_STALE');
      for (const draft of prepared) store.write('task', draft.id, draft);
      store.write(category, batch.id, batch);
      store.write('imageBatchRevision', turn.key, { revision:turn.revision, taskId:turn.taskId, batchProposalId:batch.id });
    });
    return view(batch);
  }
  async function stage(turn, plan, signal) {
    if (!id(turn.taskId)) throw fail('任务计划缺少已核验的原图来源', 'DESKTOP_TASK_PLAN_INVALID', 400);
    signal.throwIfAborted();
    current(turn);
    return { batch:await prepare(turn, plan, signal) };
  }
  async function scoped(batchProposalId, scope) {
    const principal = await authorize();
    const batch = get(batchProposalId);
    if (principal.account !== batch.scope.account) throw fail('账号已切换，不能操作该批次', 'DESKTOP_AGENT_ACCOUNT_CHANGED');
    const supplied = scopeKey({ ...validateScope(scope), account: principal.account });
    if (supplied !== batch.key) throw fail('批次不属于当前会话');
    principal.assertCurrent();
    return principal;
  }
  function launch(item, batch, principal, retryAttempt) {
    const { taskId } = item;
    guards.set(taskId, principal);
    const job = (async () => {
      if (item.dependencies?.length) {
        const outputs = new Map();
        for (const dependencyId of item.dependencies) {
          const row = await waitForTask(dependencyId, batch, principal);
          if (row?.status !== 'completed' || !row.outputs?.length) {
            const title = batch.items.find(entry => entry.taskId === dependencyId)?.title || '前置任务';
            throw fail(`「${title}」未能完成，本项未提交，可先重试前置任务后再重试本项`, 'DESKTOP_TASK_DEPENDENCY_WAIT', 409);
          }
          outputs.set(dependencyId, row.outputs);
        }
        tasks.bindDependencyOutputs(taskId, outputs);
        principal.assertCurrent();
      }
      return retryAttempt
        ? tasks.retryBatchImage(taskId, batch.id, retryAttempt, principal.assertCurrent)
        : tasks.confirm(taskId, true, { waitForImageSlot:true, batchProposalId:batch.id, assertCurrent:principal.assertCurrent });
    })().catch(error => tasks.failBatchAdmission(taskId, batch.id, error)).finally(() => {
      running.delete(taskId);
      if (tasks.get(taskId)?.status !== 'processing') guards.delete(taskId);
    });
    running.set(taskId, job);
    return job;
  }
  async function waitForTask(taskId, batch, principal) {
    const live = running.get(taskId);
    if (live) await live;
    principal.assertCurrent();
    let row = tasks.get(taskId);
    while (row && active.has(row.status)) {
      await delay(80);
      principal.assertCurrent();
      try { row = await tasks.status(taskId, { batchProposalId:batch.id, assertCurrent:principal.assertCurrent }); }
      catch (error) { tasks.failBatchAdmission(taskId, batch.id, error); row = tasks.get(taskId); }
    }
    return row || tasks.get(taskId);
  }
  function dependencyOrder(items) {
    const byId = new Map(items.map(item => [item.taskId, item]));
    const result = [], seen = new Set(), visiting = new Set();
    function visit(item) {
      if (seen.has(item.taskId)) return;
      if (visiting.has(item.taskId)) throw fail('任务依赖存在循环', 'DESKTOP_TASK_PLAN_CYCLE', 400);
      visiting.add(item.taskId);
      for (const dependency of item.dependencies || []) if (byId.has(dependency)) visit(byId.get(dependency));
      visiting.delete(item.taskId); seen.add(item.taskId); result.push(item);
    }
    for (const item of items) visit(item);
    return result;
  }
  async function confirm(batchProposalId, scope) {
    const principal = await scoped(batchProposalId, scope);
    principal.assertCurrent();
    const batch = get(batchProposalId);
    if (batch.confirmed) return view(batch);
    const validate = () => {
      const latest = store.read('imageBatchRevision', batch.key);
      if (latest?.revision !== batch.revision || latest.batchProposalId !== batch.id) throw fail('这张计划确认卡已过期', 'DESKTOP_BATCH_STALE');
    };
    validate();
    await tasks.verifyBatchSources(batch.items.map(item => item.taskId), principal.assertCurrent);
    const fresh = get(batchProposalId);
    if (fresh.confirmed) return view(fresh);
    validate();
    const confirmed = store.write(category, batch.id, { ...batch, confirmed: true, confirmedAt: Date.now() });
    for (const item of dependencyOrder(confirmed.items)) launch(item, confirmed, principal);
    return view(confirmed);
  }
  async function status(batchProposalId, scope) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (batch.confirmed) await Promise.all(batch.items.map(async item => {
      const task = tasks.get(item.taskId);
      if (task?.status !== 'processing') return;
      const fence = guards.get(item.taskId) || principal;
      try {
        fence.assertCurrent();
        await tasks.status(item.taskId, { batchProposalId, assertCurrent:fence.assertCurrent });
      } catch (error) { tasks.failBatchAdmission(item.taskId, batch.id, error); }
      finally { if (tasks.get(item.taskId)?.status !== 'processing') guards.delete(item.taskId); }
    }));
    principal.assertCurrent();
    const current = get(batchProposalId);
    const snapshot = view(current);
    if (reviewCompletion && !current.acceptance && ['completed','partial','failed'].includes(snapshot.status)) {
      if (!reviews.has(current.id)) {
        const pending = (async () => {
          store.write(category,current.id,{ ...get(current.id), acceptance:{status:'reviewing',startedAt:Date.now()} });
          let result;
          try { result = await reviewCompletion(current,snapshot); }
          catch { result = { status:'ready',source:'receipts',summary:`计划共 ${snapshot.confirmedTargetCount} 项，完成 ${snapshot.completed} 项，失败 ${snapshot.failed} 项。`,failedTaskIds:snapshot.items.filter(item=>item.status==='failed').map(item=>item.taskId),retryTaskIds:[] }; }
          store.write(category,current.id,{ ...get(current.id), acceptance:{ ...result, reviewedAt:Date.now() } });
        })().finally(()=>reviews.delete(current.id));
        reviews.set(current.id,pending);
      }
      await reviews.get(current.id);
    }
    const reviewed=get(batchProposalId);
    if (reviewed.acceptance?.status==='ready' && Array.isArray(reviewed.acceptance.retryTaskIds)) {
      // One automatic recovery attempt only for reviewer-selected failures that
      // never produced a result or an accepted upstream job. Completed items
      // are never eligible; ambiguous/paid outcomes stay for explicit retry.
      const eligible=reviewed.acceptance.retryTaskIds.map(id=>reviewed.items.find(item=>item.taskId===id)).filter(item=>{
        if(!item)return false;
        const task=tasks.get(item.taskId);
        return task?.status==='failed' && task.batchAttempt===1 && !task.outputs?.length && !task.upstreamTaskId && autoRetryCodes.has(task.error?.code);
      });
      if (eligible.length) {
        const retryLog=[...(reviewed.autoRetries||[]),...eligible.map(item=>({taskId:item.taskId,fromAttempt:1,at:Date.now()}))];
        store.write(category,reviewed.id,{ ...reviewed, acceptance:undefined, autoRetries:retryLog });
        for(const item of eligible) launch(item,get(reviewed.id),principal,1);
        return view(get(batchProposalId));
      }
    }
    return view(reviewed);
  }
  async function retry(batchProposalId, scope, targetId, attempt) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (!batch.confirmed) throw fail('请先确认任务计划');
    const item = batch.items.find(row => row.targetId === targetId);
    if (!item) throw fail('目标不属于该批次', 'DESKTOP_BATCH_TARGET', 404);
    principal.assertCurrent();
    const currentFailure = () => {
      const task = tasks.get(item.taskId);
      if (!task || !Number.isInteger(attempt) || attempt < 1 || attempt > task.batchAttempt) throw fail('重试回执无效');
      return attempt === task.batchAttempt && !running.has(item.taskId) && ['failed','cancelled'].includes(task.status);
    };
    if (!currentFailure()) return view(batch);
    store.write(category,batch.id,{ ...get(batch.id), acceptance:undefined });
    await tasks.verifyBatchSources([item.taskId], principal.assertCurrent);
    if (!currentFailure()) return view(batch);
    launch(item, batch, principal, attempt);
    // A dependent retry first resolves prerequisite asset records. Return the
    // accepted state (or immediate rejection) rather than the stale failed row.
    await nextTurn();
    return view(get(batchProposalId));
  }
  // Never auto-resubmit an uncertain paid request after restart. Successful
  // items stay complete; anything unsubmitted is individually retryable.
  for (const batch of store.list(category).filter(row => row.confirmed)) for (const item of batch.items) {
    const status = tasks.get(item.taskId)?.status;
    if (status === 'confirmation_required') tasks.failBatchAdmission(item.taskId, batch.id, fail('上次任务未提交，请核对后逐项重试', 'DESKTOP_BATCH_INTERRUPTED'));
  }
  return { authorize, startTurn, stage, confirm, status, retry, hasWork: () => running.size > 0 || reviews.size > 0,
    close: () => Promise.allSettled([...running.values(),...reviews.values()]) };
}
