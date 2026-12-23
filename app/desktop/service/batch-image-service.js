import { randomUUID } from 'node:crypto';
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises';
import { desktopError } from './store.js';
import { taskRequestId } from './tasks.js';
import { programAcceptanceFacts } from './batch-acceptance.js';
import { IMAGE_BATCH_CHUNK_SIZE } from './batch-image-plan.js';

const id = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const fail = (message, code = 'DESKTOP_BATCH_SCOPE', status = 409) => desktopError(message, code, status);
const category = 'imageBatch';
const scopeKey = scope => JSON.stringify([scope.account, scope.project, scope.session, scope.thread]);
const active = new Set(['submitting', 'processing']);
const inFlight = new Set(['queued', 'submitting', 'processing']);
// Only an explicit rate-limit rejection is retryable without querying. Timeouts,
// resets, malformed successes and uncertain gateway errors are outcomes unknown.
const retryableRejectedCodes = new Set(['CUSTOM_API_UPSTREAM_429']);
const REVIEW_TIMEOUT_MS = 30_000;
const MONITOR_INTERVAL_MS = 80;
export function autoRetryEligible(task) {
  return task?.status === 'failed' && task.batchAttempt === 1 && !task.outputs?.length && !task.upstreamTaskId
    && task.submission?.outcome === 'rejected' && retryableRejectedCodes.has(task.error?.code);
}

export function createImageBatchService({ store, tasks, resolveAccount, reviewCompletion }) {
  const running = new Map();
  const reviews = new Map();
  const guards = new Map();
  const refreshing = new Map();
  const monitors = new Map();
  const monitorTimers = new Map();
  const gates = new Map();
  function gateFor(batchId) {
    if (gates.has(batchId)) return gates.get(batchId);
    let paused = false;
    const openWaiters = new Set(), closeWaiters = new Set();
    const wake = set => { for (const resolve of [...set]) resolve(); set.clear(); };
    const gate = {
      isOpen: () => !paused,
      waitUntilOpen: () => paused ? new Promise(resolve => openWaiters.add(resolve)) : Promise.resolve(),
      waitUntilClosed: () => paused ? Promise.resolve() : new Promise(resolve => closeWaiters.add(resolve)),
      setPaused: value => { paused = value === true; if (paused) wake(closeWaiters); else wake(openWaiters); },
      wakeWaiters: () => wake(openWaiters),
    };
    gates.set(batchId, gate);
    return gate;
  }
  let stopping = false;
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
  function startTurn(context, taskId, principal) {
    if (taskId !== null && !id(taskId)) throw fail('任务计划缺少已核验的会话来源');
    const scope = { ...validateScope(context), account: principal.account };
    principal.assertCurrent();
    const key = scopeKey(scope), existing = store.read('imageBatchRevision', key);
    // Follow-up turns (model questions, read-only queries, plan-scoped model
    // selection) must not invalidate a pending confirmation card. A newly
    // compiled plan rotates the revision atomically when it is published.
    const revision = existing?.revision || randomUUID();
    if (!existing) store.write('imageBatchRevision', key, { revision, taskId });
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
    const expired = !batch.confirmed && revision?.revision !== batch.turnRevision;
    const partitionByTarget = new Map((batch.children || []).flatMap(child => (child.targetIds || []).map(targetId => [targetId, child.id])));
    const items = batch.items.map(({ targetId, taskId, dependencies, ...target }) => {
      const task = tasks.get(taskId);
      const status = expired ? 'expired' : batch.confirmed && task?.status === 'confirmation_required' ? 'queued' : task?.status || 'failed';
      const receipt = task ? tasks.view(task) : {};
      const progress = Math.max(0, Math.min(100, Number(receipt.progress) || 0));
      const expected = Math.max(1, Number(target.count) || 1);
      return { targetId, taskId, ...target, ...(task?.title ? {title:task.title} : {}), ...(task?.prompt ? {prompt:task.prompt} : {}), ...(partitionByTarget.has(targetId) ? { childId:partitionByTarget.get(targetId) } : {}), status, progress: status === 'completed' ? 100 : progress,
        attempt: task?.batchAttempt || 1, requestId: task ? taskRequestId(task) : taskId,
        expectedOutputs: expected, returnedOutputs: receipt.outputs?.length || 0, outputs: receipt.outputs || [], error: receipt.error, pollError: receipt.pollError, submission: receipt.submission || null, model: receipt.model, modelId: receipt.modelId };
    });
    const completed = items.filter(item => item.status === 'completed').length;
    const failed = items.filter(item => item.status === 'failed' || item.status === 'cancelled').length;
    const expectedOutputs = items.reduce((sum,item)=>sum+item.expectedOutputs,0);
    const returnedOutputs = items.reduce((sum,item)=>sum+item.returnedOutputs,0);
    const fulfilled = items.filter(item=>item.status==='completed' && item.returnedOutputs>=item.expectedOutputs).length;
    const shortfallOutputs = items.filter(item=>item.status==='completed').reduce((sum,item)=>sum+Math.max(0,item.expectedOutputs-item.returnedOutputs),0);
    const progressing = items.some(item => inFlight.has(item.status));
    const terminal = completed === items.length && fulfilled === items.length;
    const paused = batch.confirmed && batch.paused === true && !terminal;
    const status = expired ? 'expired' : !batch.confirmed ? 'confirmation_required' : paused ? 'paused' : progressing ? 'running'
      : completed === items.length && fulfilled === items.length ? 'completed' : deliveredOutputs(items) > 0 || completed > 0 ? 'partial' : 'failed';
    const children = (batch.children || []).map(child => {
      const owned = items.filter(item => child.targetIds?.includes(item.targetId));
      const done = owned.filter(item => item.status === 'completed');
      const good = done.filter(item => item.returnedOutputs >= item.expectedOutputs);
      const bad = owned.filter(item => ['failed','cancelled'].includes(item.status));
      const delivered = deliveredOutputs(owned), running = owned.some(item => inFlight.has(item.status));
      const childPaused = batch.confirmed && batch.paused === true && owned.some(item => ['confirmation_required','queued'].includes(item.status));
      const status = expired ? 'expired' : !batch.confirmed ? 'confirmation_required' : childPaused ? 'paused' : running ? 'running'
        : done.length === owned.length && good.length === owned.length ? 'completed' : delivered > 0 || done.length > 0 ? 'partial' : 'failed';
      return { childId:child.id, index:child.index, itemCount:owned.length, expectedOutputs:owned.reduce((sum,item)=>sum+item.expectedOutputs,0),
        completed:done.length, fulfilled:good.length, failed:bad.length, returnedOutputs:owned.reduce((sum,item)=>sum+item.returnedOutputs,0), deliveredOutputs:delivered,
        status, progress:owned.length ? Math.round(owned.reduce((sum,item)=>sum+item.progress,0)/owned.length) : 0 };
    });
    return { batchProposalId: batch.id, goal: batch.goal || '', version: batch.version || 2, revision:Number(batch.revision)||0, scope: { project: batch.scope.project, session: batch.scope.session, thread: batch.scope.thread },
      requestedCount: items.length, confirmedTargetCount: items.length, completed, failed, fulfilled, expectedOutputs, returnedOutputs, shortfallOutputs, status,
      progress: items.length ? Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length) : 0, paused, items,
      ...(children.length ? { children, childCapacity:IMAGE_BATCH_CHUNK_SIZE } : {}),
      ...(batch.acceptance ? { acceptance:batch.acceptance } : {}),
      ...(batch.autoRetries?.length ? { autoRetries:batch.autoRetries } : {}),
      ...(tasks.runtimeInfo ? { concurrency: tasks.runtimeInfo() } : {}) };
  };
  function deliveredOutputs(items) { return items.reduce((sum,item)=>sum+(item.status==='completed'?Math.min(item.expectedOutputs,item.returnedOutputs):0),0); }
  async function prepare(turn, plan, signal) {
    current(turn);
    if (!plan.rows.length) throw fail('没有可执行的任务目标', 'DESKTOP_TASK_PLAN_INVALID', 400);
    const batchProposalId = randomUUID();
    const items = plan.rows.map(({ draft, ...row }) => ({ ...row, targetId:randomUUID(), taskId:randomUUID() }));
    const taskByPlanId = new Map(items.map(item => [item.planId, item.taskId]));
    const children = [];
    if (items.length > IMAGE_BATCH_CHUNK_SIZE) {
      for (let start = 0; start < items.length; start += IMAGE_BATCH_CHUNK_SIZE) children.push({
        id:randomUUID(), index:children.length + 1, targetIds:items.slice(start,start+IMAGE_BATCH_CHUNK_SIZE).map(item=>item.targetId),
      });
    }
    for (const item of items) item.dependencies = (item.dependsOn || []).map(planId => taskByPlanId.get(planId)).filter(Boolean);
    const drafts = plan.rows.map(row => {
      const draft = JSON.parse(JSON.stringify(row.draft));
      const resolve = input => input?.dependencyPlanId ? { dependencyTaskId:taskByPlanId.get(input.dependencyPlanId) } : input;
      for (const field of ['referenceImages','imageUrls']) if (Array.isArray(draft.body[field])) draft.body[field] = draft.body[field].map(resolve);
      draft.body.title = row.title;
      if(plan.deliveryContext?.requestRef)draft.body.delivery={...plan.deliveryContext,targetRef:row.targetKey||row.planId};
      return draft;
    });
    const proofs = items.map(item => ({ batchProposalId, targetId:item.targetId, taskId:item.taskId, account:turn.scope.account }));
    const prepared = await tasks.prepareBatchImages(drafts, proofs, signal);
    current(turn);
    const batch = { id:batchProposalId, key:turn.key, turnRevision:turn.revision, scope:turn.scope, taskId:turn.taskId,
      revision:0, modelSelection:{}, ...(children.length ? { children } : {}),
      version:plan.version || 2, goal:plan.goal || '', confirmed:false, items, createdAt:Date.now() };
    let publishedBatch=batch;
    store.transaction(() => {
      current(turn);
      const publishedRevision=randomUUID();
      for (const draft of prepared) store.write('task', draft.id, draft);
      publishedBatch=store.write(category, batch.id, { ...batch, turnRevision:publishedRevision });
      store.write('imageBatchRevision', turn.key, { revision:publishedRevision, taskId:turn.taskId, batchProposalId:batch.id });
    });
    return view(publishedBatch);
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
  function reconcileRetryLog(batch) {
    if (!Array.isArray(batch.autoRetries) || !batch.autoRetries.length) return batch;
    let changed=false;
    const autoRetries=batch.autoRetries.map(entry=>{
      if (entry.state && entry.state !== 'reserved') return entry;
      const task=tasks.get(entry.taskId);
      if (!task || task.batchAttempt>entry.fromAttempt) {
        changed=true;
        return { ...entry, state:task?.batchAttempt>entry.fromAttempt ? 'started' : 'abandoned', reconciledAt:Date.now() };
      }
      return entry;
    });
    return changed ? store.write(category,batch.id,{ ...batch, autoRetries }) : batch;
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
      if (!retryAttempt) return tasks.confirm(taskId, true, { waitForImageSlot:true, batchProposalId:batch.id, assertCurrent:principal.assertCurrent, gate:gateFor(batch.id) });
      const result=await tasks.retryBatchImage(taskId, batch.id, retryAttempt, principal.assertCurrent);
      reconcileRetryLog(get(batch.id));
      return result;
    })().catch(error => { if(error?.code!=='DESKTOP_SERVER_STOPPING') tasks.failBatchAdmission(taskId, batch.id, error); }).finally(() => {
      running.delete(taskId);
      if (tasks.get(taskId)?.status !== 'processing') guards.delete(taskId);
      try { reconcileRetryLog(get(batch.id)); } catch { /* Batch may be gone during shutdown. */ }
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
  function startReview(currentBatch,snapshot) {
    if (reviews.has(currentBatch.id)) return reviews.get(currentBatch.id);
    const runId=randomUUID(), startedAt=Date.now();
    store.write(category,currentBatch.id,{ ...get(currentBatch.id), acceptance:{ status:'reviewing', startedAt, runId } });
    let pending;
    pending=(async()=>{
      let result;
      try { result=await reviewCompletion(currentBatch,snapshot); }
      catch { result={ status:'ready',source:'program',...programAcceptanceFacts(snapshot),retryTaskIds:[],analysis:'' }; }
      const latest=get(currentBatch.id);
      // A retry or a recovered review invalidates this run's right to publish.
      if (latest.acceptance?.runId!==runId) return;
      store.write(category,currentBatch.id,{ ...latest, acceptance:{ ...result, status:'ready', startedAt, reviewedAt:Date.now() } });
    })().finally(()=>{ if (reviews.get(currentBatch.id)===pending) reviews.delete(currentBatch.id); });
    reviews.set(currentBatch.id,pending);
    return pending;
  }
  function scheduleRecovery(reviewed,principal) {
    if (!reviewed.acceptance || reviewed.acceptance.status!=='ready') return false;
    const already=new Set((reviewed.autoRetries||[]).map(entry=>entry.taskId));
    const eligible=reviewed.items.filter(item=>!already.has(item.taskId)&&autoRetryEligible(tasks.get(item.taskId)));
    if (!eligible.length) return false;
    const reservations=eligible.map(item=>{
      const task=tasks.get(item.taskId);
      return { taskId:item.taskId, fromAttempt:task.batchAttempt, operationId:taskRequestId(task), state:'reserved', at:Date.now() };
    });
    store.write(category,reviewed.id,{ ...reviewed, acceptance:undefined, autoRetries:[...(reviewed.autoRetries||[]),...reservations] });
    for(const entry of reservations) launch(reviewed.items.find(item=>item.taskId===entry.taskId),get(reviewed.id),principal,entry.fromAttempt);
    return true;
  }
  async function refresh(batchProposalId,principal,{waitReview=false}={}) {
    if (refreshing.has(batchProposalId)) return refreshing.get(batchProposalId);
    const pending=(async()=>{
      let batch=get(batchProposalId);
      if(batch.confirmed) await Promise.all(batch.items.map(async item=>{
        const task=tasks.get(item.taskId);
        if(task?.status!=='processing') return;
        const fence=guards.get(item.taskId)||principal;
        try { fence.assertCurrent(); await tasks.status(item.taskId,{ batchProposalId, assertCurrent:fence.assertCurrent }); }
        catch(error) { tasks.failBatchAdmission(item.taskId,batch.id,error); }
        finally { if(tasks.get(item.taskId)?.status!=='processing') guards.delete(item.taskId); }
      }));
      principal.assertCurrent();
      let current=reconcileRetryLog(get(batchProposalId));
      let snapshot=view(current);
      if(reviewCompletion && ['completed','partial','failed'].includes(snapshot.status)){
        const acc=current.acceptance;
        const timedOut=acc?.status==='reviewing' && Date.now()-Number(acc.startedAt||0)>=REVIEW_TIMEOUT_MS;
        const orphaned=acc?.status==='reviewing' && !reviews.has(current.id);
        if(!acc || orphaned || timedOut){
          if(timedOut && reviews.has(current.id)) reviews.delete(current.id);
          startReview(current,snapshot);
        }
        if(waitReview && reviews.has(current.id)) await reviews.get(current.id);
      }
      current=reconcileRetryLog(get(batchProposalId));
      scheduleRecovery(current,principal);
      return view(get(batchProposalId));
    })().finally(()=>{ if(refreshing.get(batchProposalId)===pending) refreshing.delete(batchProposalId); });
    refreshing.set(batchProposalId,pending);
    return pending;
  }
  function monitor(batchProposalId,principal) {
    if (stopping || monitors.has(batchProposalId)) return;
    const work=(async()=>{
      while(!stopping){
        let snapshot;
        try { snapshot=await refresh(batchProposalId,principal,{waitReview:false}); }
        catch(error) { if(error?.code==='DESKTOP_AGENT_ACCOUNT_CHANGED'||error?.code==='DESKTOP_AGENT_ACCOUNT_UNAVAILABLE') break; if(!get(batchProposalId)) break; }
        if(snapshot && snapshot.status!=='running' && !snapshot.paused && !reviews.has(batchProposalId)) break;
        await new Promise(resolve=>{
          const done=()=>{ monitorTimers.delete(batchProposalId); resolve(); };
          const timer=setTimeout(done,MONITOR_INTERVAL_MS);
          monitorTimers.set(batchProposalId,{timer,done});
        });
      }
    })().finally(()=>monitors.delete(batchProposalId));
    monitors.set(batchProposalId,work);
  }
  async function confirm(batchProposalId, scope) {
    const principal = await scoped(batchProposalId, scope);
    principal.assertCurrent();
    const batch = get(batchProposalId);
    if (batch.confirmed) { monitor(batch.id,principal); return view(batch); }
    const validate = () => {
      const latest = store.read('imageBatchRevision', batch.key);
      if (latest?.revision !== batch.turnRevision || latest.batchProposalId !== batch.id) throw fail('这张计划确认卡已过期', 'DESKTOP_BATCH_STALE');
    };
    validate();
    await tasks.verifyBatchSources(batch.items.map(item => item.taskId), principal.assertCurrent);
    const fresh = get(batchProposalId);
    if (fresh.confirmed) return view(fresh);
    validate();
    const confirmed = store.write(category, batch.id, { ...batch, confirmed: true, confirmedAt: Date.now() });
    for (const item of dependencyOrder(confirmed.items)) launch(item, confirmed, principal);
    monitor(confirmed.id,principal);
    return view(confirmed);
  }
  async function status(batchProposalId, scope) {
    const principal=await scoped(batchProposalId,scope);
    monitor(batchProposalId,principal);
    return refresh(batchProposalId,principal,{waitReview:true});
  }
  async function pendingForScope(scope) {
    const principal=await authorize();principal.assertCurrent();
    const normalized={...validateScope(scope),account:principal.account},key=scopeKey(normalized);
    const revision=store.read('imageBatchRevision',key);
    const batches=store.list(category).filter(batch=>batch.key===key&&!batch.confirmed&&batch.turnRevision===revision?.revision)
      .sort((a,b)=>(Number(b.createdAt)||0)-(Number(a.createdAt)||0));
    return batches[0]?view(batches[0]):null;
  }
  async function control(batchProposalId, scope, action) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (!batch.confirmed) throw fail('请先确认任务计划');
    if (!['pause','resume','cancel_queued'].includes(action)) throw fail('不支持的调度操作');
    principal.assertCurrent();
    const gate = gateFor(batch.id);
    if (action === 'pause') {
      if (batch.paused) return view(batch);
      store.write(category,batch.id,{...get(batch.id),paused:true,pausedAt:Date.now()});
      gate.setPaused(true);
      monitor(batch.id,principal);
      return view(get(batch.id));
    }
    if (action === 'resume') {
      if (!batch.paused) return view(batch);
      const resumed=store.write(category,batch.id,{...get(batch.id),paused:false,resumedAt:Date.now()});
      gate.setPaused(false);
      for (const item of dependencyOrder(resumed.items)) {
        if (!running.has(item.taskId) && tasks.get(item.taskId)?.status==='confirmation_required') launch(item,resumed,principal);
      }
      monitor(batch.id,principal);
      return view(get(batch.id));
    }
    for (const item of batch.items) if (tasks.get(item.taskId)?.status==='confirmation_required') tasks.cancelQueued(item.taskId,batch.id);
    store.write(category,batch.id,{...get(batch.id),paused:false,cancelledQueuedAt:Date.now(),acceptance:undefined});
    gate.setPaused(false);
    gate.wakeWaiters();
    monitor(batch.id,principal);
    return view(get(batch.id));
  }
  async function manifest(batchProposalId, scope) {
    const principal=await scoped(batchProposalId,scope);principal.assertCurrent();
    const batch=get(batchProposalId);
    const snapshot=view(batch);
    return {schemaVersion:1,generatedAt:Date.now(),batchId:snapshot.batchProposalId,goal:snapshot.goal,status:snapshot.status,revision:snapshot.revision,
      counts:{plannedTasks:snapshot.confirmedTargetCount,expectedOutputs:snapshot.expectedOutputs,returnedOutputs:snapshot.returnedOutputs,fulfilledTasks:snapshot.fulfilled,completedTasks:snapshot.completed,failedTasks:snapshot.failed,shortfallOutputs:snapshot.shortfallOutputs},
      items:snapshot.items.map(item=>({targetId:item.targetId,taskId:item.taskId,title:item.title,childId:item.childId||null,status:item.status,expectedOutputs:item.expectedOutputs,returnedOutputs:item.returnedOutputs,tool:item.tool||'generate_image',model:item.model||'',outputs:(item.outputs||[]).map((output,index)=>({index:index+1,id:String(output.assetId||output.id||''),name:output.name||'',mime:output.mime||'',kind:output.kind||'',...output.duration?{duration:output.duration}:{}})).filter(output=>/^[A-Za-z0-9_-]{1,160}$/.test(output.id)),...(item.error?{error:{code:item.error.code||'',message:item.error.message||''}}:{})})),
      ...(snapshot.acceptance?{acceptance:snapshot.acceptance}:{})};
  }
  async function retry(batchProposalId, scope, targetId, attempt) {
    const principal = await scoped(batchProposalId, scope);
    const batch = get(batchProposalId);
    if (!batch.confirmed) throw fail('请先确认任务计划');
    if (batch.paused) throw fail('任务计划已暂停调度，请先恢复后再重试','DESKTOP_BATCH_PAUSED');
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
    launch(item, get(batchIdOr(batch)), principal, attempt);
    monitor(batch.id,principal);
    await nextTurn();
    return view(get(batchProposalId));
  }
  const batchIdOr=batch=>batch.id;
  for (const batch of store.list(category).filter(row => row.confirmed)) {
    if (batch.paused) { gateFor(batch.id).setPaused(true); continue; }
    // confirmation_required is a durable, never-submitted state. It is safe
    // to enqueue again after restart; ambiguous submitting states remain
    // owned by tasks.js and are never resent here.
  }
  // Resume durable recovery without any renderer polling. Persisted reviewing
  // runs from an old process are orphans and are reviewed again, never re-executed.
  for (const initial of store.list(category).filter(row => row.confirmed)) {
    reconcileRetryLog(initial);
    void (async()=>{
      try {
        const principal=await authorize();
        const batch=get(initial.id);
        if(!batch.paused) for(const item of dependencyOrder(batch.items)) if(tasks.get(item.taskId)?.status==='confirmation_required'&&!running.has(item.taskId)) launch(item,batch,principal);
        for(const entry of batch.autoRetries||[]){
          if(entry.state!=='reserved') continue;
          const task=tasks.get(entry.taskId);
          if(autoRetryEligible(task) && task.batchAttempt===entry.fromAttempt) launch(batch.items.find(item=>item.taskId===entry.taskId),batch,principal,entry.fromAttempt);
        }
        const snapshot=view(get(batch.id));
        if(snapshot.status==='running'||snapshot.paused||!snapshot.acceptance||snapshot.acceptance.status==='reviewing') monitor(batch.id,principal);
      } catch { /* Account unavailable: keep durable batch untouched for later access. */ }
    })();
  }
  return { authorize, startTurn, stage, confirm, status, control, manifest, pendingForScope, retry, hasWork: () => running.size > 0 || reviews.size > 0 || monitors.size > 0 || refreshing.size > 0,
    close: async()=>{
      stopping=true;
      for(const gate of gates.values())gate.setPaused(false);
      for(const entry of monitorTimers.values()){ clearTimeout(entry.timer); entry.done(); }
      monitorTimers.clear();
      await Promise.allSettled([...running.values(),...reviews.values(),...refreshing.values(),...monitors.values()]);
    } };
}
