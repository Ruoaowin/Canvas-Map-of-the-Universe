import { randomUUID } from 'node:crypto';
import { desktopError } from './store.js';
import { taskRequestId } from './tasks.js';

const id = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const fail = (message, code = 'DESKTOP_BATCH_SCOPE', status = 409) => desktopError(message, code, status);
const category = 'imageBatch', pendingCategory = 'imageBatchPending', revisionCategory = 'imageBatchRevision';
const scopeKey = scope => JSON.stringify([scope.account, scope.project, scope.session, scope.thread]);
const active = new Set(['queued', 'submitting', 'processing']);

export function createImageBatchService({ store, tasks, resolveAccount }) {
  // A live guard is deliberately not serialized. The account identity is persisted separately.
  const running = new Map();
  const guards = new Map();
  const head = key => store.read(revisionCategory, key);
  const authorize = async account => {
    const principal = await resolveAccount();
    if (typeof principal?.account !== 'string' || typeof principal?.assertCurrent !== 'function') throw fail('请先核验当前账号', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE');
    principal.assertCurrent();
    if (account !== undefined && account !== principal.account) throw fail('账号已切换，不能操作该批次', 'DESKTOP_AGENT_ACCOUNT_CHANGED');
    return principal;
  };
  function validateScope(scope) {
    if (!id(scope?.project) || !id(scope?.session) || ![undefined, ''].includes(scope?.thread) && (!id(scope.thread) || scope.thread !== scope.session)) throw fail('批次会话不完整');
    return { project: scope.project, session: scope.session, thread: scope.thread || '' };
  }
  function startTurn(context, taskId, principal) {
    if (taskId !== null && !id(taskId)) throw fail('批次缺少已核验的任务编号');
    const scope = { ...validateScope(context), account: principal.account };
    principal.assertCurrent();
    const key = scopeKey(scope), revision = randomUUID();
    store.write(revisionCategory, key, { revision, taskId });
    return { scope, taskId, key, revision, principal };
  }
  function current(turn) {
    turn.principal.assertCurrent();
    if (head(turn.key)?.revision !== turn.revision) throw fail('这份批量计划已被更新', 'DESKTOP_BATCH_STALE');
  }
  function get(batchProposalId) {
    const batch = id(batchProposalId) && store.read(category, batchProposalId);
    if (!batch) throw fail('批次不存在', 'DESKTOP_BATCH_MISSING', 404);
    return batch;
  }
  const view = batch => {
    const expired = !batch.confirmed && head(batch.key)?.revision !== batch.revision;
    const items = batch.items.map(({ targetId, taskId, ...target }) => {
      const task = tasks.get(taskId);
      const status = expired ? 'expired' : batch.confirmed && task?.status === 'confirmation_required' ? 'queued' : task?.status || 'failed';
      const receipt = task ? tasks.view(task) : {};
      const progress = Math.max(0, Math.min(100, Number(receipt.progress) || 0));
      return { targetId, taskId, ...target, status, progress: status === 'completed' ? 100 : progress,
        attempt: task?.batchAttempt || 1, requestId: task ? taskRequestId(task) : taskId,
        outputs: receipt.outputs || [], error: receipt.error, model: receipt.model };
    });
    const completed = items.filter(item => item.status === 'completed').length;
    const failed = items.filter(item => item.status === 'failed').length;
    const inProgress = items.some(item => active.has(item.status));
    const status = expired ? 'expired' : !batch.confirmed ? 'confirmation_required' : inProgress ? 'running' : completed === items.length ? 'completed' : completed || failed < items.length ? 'partial' : 'failed';
    return { batchProposalId: batch.id, scope: { project: batch.scope.project, session: batch.scope.session, thread: batch.scope.thread },
      recognizedCount: batch.recognizedCount, requestedProductCount: batch.requestedProductCount, requestedCount: batch.requestedCount, confirmedTargetCount: items.length,
      products: batch.products, status, completed, failed, progress: Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length), items };
  };
  async function prepare(turn, plan, signal, clarificationProposalId = '') {
    current(turn);
    if (!plan.rows.length) throw fail('没有已核实的生成目标', 'DESKTOP_BATCH_PLAN');
    const batchProposalId = randomUUID();
    const items = plan.rows.map(({ draft, ...row }) => ({ ...row, targetId: randomUUID(), taskId: randomUUID() }));
    const proofs = items.map(item => ({ batchProposalId, targetId: item.targetId, taskId: item.taskId, account: turn.scope.account }));
    const drafts = await tasks.prepareBatchImages(plan.rows.map(row => row.draft), proofs, signal);
    current(turn);
    const batch = { id: batchProposalId, key: turn.key, revision: turn.revision, scope: turn.scope, taskId: turn.taskId,
      ...(clarificationProposalId ? { clarificationProposalId } : {}), confirmed: false, items,
      recognizedCount: plan.recognizedCount, requestedProductCount: plan.requestedProductCount, requestedCount: plan.requestedCount, products: plan.products };
    store.transaction(() => {
      current(turn);
      if (head(turn.key)?.batchProposalId) throw fail('该范围已经生成总确认卡', 'DESKTOP_BATCH_STALE');
      for (const draft of drafts) store.write('task', draft.id, draft);
      store.write(category, batch.id, batch);
      store.write(revisionCategory, turn.key, { revision: turn.revision, batchProposalId: batch.id });
    });
    return view(batch);
  }
  async function stage(turn, plan, signal, {forcePending,assertCurrent} = {}) {
    if (!id(turn.taskId)) throw fail('批次缺少已核验的任务编号');
    signal.throwIfAborted();
    current(turn);
    assertCurrent?.();
    if (!forcePending && !plan.missingCount && !plan.uncertain.length) return { batch: await prepare(turn, plan, signal) };
    const pendingPlanId = randomUUID();
    store.write(pendingCategory, pendingPlanId, { pendingPlanId, scope: turn.scope, taskId: turn.taskId, key: turn.key, revision: turn.revision, plan });
    const { requestedCount, requestedProductCount, recognizedCount, confirmedTargetCount, missingCount, missingProductCount, uncertain, products } = plan;
    return { pending: { pendingPlanId, taskId: turn.taskId, requestedCount, requestedProductCount, recognizedCount, confirmedTargetCount, missingCount, missingProductCount, uncertain, products } };
  }
  // Internal integration only: Task 4 calls this after consuming its own current, explicit choice.
  // Never wire these parameters directly to a client route or model tool.
  async function prepareKnown({ scope, taskId, pendingPlanId, clarificationProposalId, recognizedCount }, signal, requestPrincipal, assertClarificationCurrent) {
    if (!id(clarificationProposalId)) throw fail('缺少已授权的澄清范围');
    const pending = id(pendingPlanId) && store.read(pendingCategory, pendingPlanId);
    if (!pending || pending.taskId !== taskId || typeof scope?.account !== 'string' ||
      scopeKey({ ...validateScope(scope), account: scope.account }) !== pending.key) throw fail('澄清范围已变化', 'DESKTOP_BATCH_STALE');
    const account = requestPrincipal || await authorize(pending.scope.account);
    if (account.account !== pending.scope.account || recognizedCount !== undefined && recognizedCount !== pending.plan.rows.length) throw fail('已确认范围与计划不匹配','DESKTOP_BATCH_STALE');
    const principal = {...account,assertCurrent() { account.assertCurrent(); assertClarificationCurrent?.(); }};
    const turn = { ...pending, principal };
    current(turn);
    return prepare(turn, pending.plan, signal, clarificationProposalId);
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
  function launch(taskId, batchProposalId, principal, retryAttempt) {
    guards.set(taskId, principal);
    const job = (retryAttempt ? tasks.retryBatchImage(taskId, batchProposalId, retryAttempt, principal.assertCurrent)
      : tasks.confirm(taskId, true, { waitForImageSlot: true, batchProposalId, assertCurrent: principal.assertCurrent }))
      .catch(error => tasks.failBatchAdmission(taskId, batchProposalId, error))
      .finally(() => {
        running.delete(taskId);
        if (tasks.get(taskId)?.status !== 'processing') guards.delete(taskId);
      });
    running.set(taskId, job);
    return job;
  }
  async function confirm(batchProposalId, scope) {
    const principal = await scoped(batchProposalId, scope);
    principal.assertCurrent();
    const batch = get(batchProposalId);
    if (batch.confirmed) return view(batch); // replay is a read, even after subsequent turns
    const validate = () => {
      const latest = head(batch.key);
      if (latest?.revision !== batch.revision || latest.batchProposalId !== batch.id) throw fail('这张总确认卡已过期', 'DESKTOP_BATCH_STALE');
    };
    validate();
    await tasks.verifyBatchSources(batch.items.map(item => item.taskId), principal.assertCurrent);
    const fresh = get(batchProposalId);
    if (fresh.confirmed) return view(fresh);
    validate();
    const confirmed = store.write(category, batch.id, { ...batch, confirmed: true });
    for (const item of confirmed.items) launch(item.taskId, confirmed.id, principal);
    return view(confirmed);
  }
  async function status(batchProposalId, scope) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (batch.confirmed) await Promise.all(batch.items.map(async item => {
      const task = tasks.get(item.taskId);
      if (task?.status !== 'processing') return;
      // Never replace a live submission's fence (including A→B→A). Cold-start polling has no live closure.
      const fence = guards.get(item.taskId) || principal;
      try {
        fence.assertCurrent();
        await tasks.status(item.taskId, { batchProposalId, assertCurrent: fence.assertCurrent });
      } catch (error) { tasks.failBatchAdmission(item.taskId, batch.id, error); }
      finally { if (tasks.get(item.taskId)?.status !== 'processing') guards.delete(item.taskId); }
    }));
    principal.assertCurrent();
    return view(get(batchProposalId));
  }
  async function retry(batchProposalId, scope, targetId, attempt) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (!batch.confirmed) throw fail('请先确认总卡');
    const item = batch.items.find(row => row.targetId === targetId);
    if (!item) throw fail('目标不属于该批次', 'DESKTOP_BATCH_TARGET', 404);
    principal.assertCurrent();
    const currentFailure = () => {
      const task = tasks.get(item.taskId);
      if (!task || !Number.isInteger(attempt) || attempt < 1 || attempt > task.batchAttempt) throw fail('重试回执无效');
      return attempt === task.batchAttempt && !running.has(item.taskId) && task.status === 'failed';
    };
    if (!currentFailure()) return view(batch);
    await tasks.verifyBatchSources([item.taskId], principal.assertCurrent);
    if (!currentFailure()) return view(batch);
    launch(item.taskId, batch.id, principal, attempt);
    return view(batch);
  }
  // Do not silently re-send an admitted but unsubmitted paid item after a crash.
  for (const batch of store.list(category).filter(row => row.confirmed)) for (const item of batch.items) {
    if (tasks.get(item.taskId)?.status === 'confirmation_required') tasks.failBatchAdmission(item.taskId, batch.id, fail('上次任务未提交，请核对后逐项重试', 'DESKTOP_BATCH_INTERRUPTED'));
  }
  return { authorize, startTurn, stage, prepareKnown, confirm, status, retry, hasWork: () => running.size > 0,
    close: () => Promise.allSettled(running.values()) };
}
