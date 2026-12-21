import { randomUUID } from 'node:crypto';
import { agentMessageMatches } from '../../shared/agent-image-context.js';
import { isAgentAffirmation, isBareAgentContinue, isUnboundPartialChoice, matchesClarificationAction, requestedProductCount } from '../../shared/agent-clarification.js';
import { desktopError } from './store.js';

const category = 'agent-clarification';
const validCount = n => Number.isSafeInteger(n) && n > 0;
const validKey = key => typeof key === 'string' && /^[\w-]{1,64}$/.test(key);
const actions = [
  {id:'accept-recognized', label:'先做已确认件'}, {id:'reidentify', label:'重新识别'},
  {id:'add-images', label:'补图'}, {id:'change-count', label:'改数量'},
];
const invalid = () => desktopError('这条澄清已失效或已处理，请查看当前任务。', 'DESKTOP_AGENT_CLARIFICATION_STALE', 409);
const unavailable = () => desktopError('暂时无法核实当前账号，未处理数量澄清。', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE', 409);
const countText = state => `已辨认 ${state.recognizedCount} 件商品，目标 ${state.requestedCount} 件。`;
const pending = state => ({content:countText(state) + '可选择先做已确认件、重新识别、补图或改数量。', tasks:[], imageClarification:true, clarification:state});

export function isLatestClarificationMessage(store, {scope, messageId, allowLegacy}) {
  return store.chat(scope.project).messages?.findLast(row => row.role === 'user' && agentMessageMatches(row,scope,allowLegacy))?.id === messageId;
}

export function hasScopedClarification(store, {scope, taskId, messageId, allowLegacy}) {
  return scope && taskId && taskId !== messageId && store.chat(scope.project).messages?.some(row => row.role === 'assistant'
    && row.status === 'completed' && row.agentClarification?.taskId === taskId && agentMessageMatches(row,scope,allowLegacy));
}

// One authoritative row per verified conversation scope; the assistant message
// is a display receipt, never a source of permission. All transitions are synchronous.
export function beginClarification({store, taskId, scope, messageId, allowLegacy, message, references, batchEnabled}, principal, action) {
  if (typeof principal?.account !== 'string' || typeof principal.assertCurrent !== 'function') throw unavailable();
  if (!taskId || (action && !references.length)) throw invalid();
  const key = JSON.stringify([principal.account,scope.owner,scope.project,scope.session,scope.thread]);
  const turn = randomUUID();
  const attached = references.map(row => row.assetId);
  const text = message.accountOperationText || message.c;
  const explicitCount = requestedProductCount(text);
  const passive = isBareAgentContinue(text) || isUnboundPartialChoice(text) || isAgentAffirmation(text);
  const continued = taskId !== messageId;
  const base = () => {
    principal.assertCurrent();
    if (!isLatestClarificationMessage(store,{scope,messageId,allowLegacy})) throw invalid();
    return store.read(category,key);
  };
  let requestedCount = explicitCount;
  let previousCount = null;
  let unanswered = [];
  const answeredKeys = new Set();
  let assessed = false;
  let inventory;
  let latestItems = [];
  let early;
  let authorizedScope;
  function save(data) { return store.write(category,key,{taskId,turn,requestedCount,attached,answered:[...answeredKeys],...data}); }
  store.transaction(() => {
    const latest = base();
    const previous = continued && latest?.taskId === taskId ? latest : null;
    if (!previous && continued && hasScopedClarification(store,{scope,taskId,messageId,allowLegacy})) throw invalid();
    if (action && (!matchesClarificationAction(previous?.proposal,action)
      || (action.action === 'add-images' && !attached.some(id => !previous.attached.includes(id))))) throw invalid();
    requestedCount ||= previous?.requestedCount ?? null;
    previousCount = previous?.proposal?.recognizedCount ?? null;
    unanswered = previous?.proposal?.unanswered || [];
    for (const key of previous?.answered || []) answeredKeys.add(key);
    if (action?.action === 'accept-recognized') {
      if (explicitCount && explicitCount !== previous.requestedCount || JSON.stringify(attached) !== JSON.stringify(previous.attached)) throw invalid();
      authorizedScope = {taskId, clarificationProposalId:previous.proposal.proposalId, requestedCount,
        recognizedCount:previousCount, pendingPlanId:previous.pendingPlanId, scope};
      save({proposal:null});
      early = {content:`已确认先做 ${previousCount} 件；尚未提交生成。`, tasks:[], imageTerminal:true};
      return;
    }
    if (action?.action === 'change-count') requestedCount = action.value;
    const changedImages = !!previous && JSON.stringify(previous.attached) !== JSON.stringify(attached);
    if (previous?.proposal && !action && !changedImages && passive) {
      save({proposal:previous.proposal,pendingPlanId:previous.pendingPlanId});
      early = pending(previous.proposal);
      return;
    }
    if (previous?.proposal && !changedImages
      && (action?.action === 'change-count' || (!action && explicitCount && requestedCount !== previous.requestedCount))) {
      if (previousCount < requestedCount) early = pending(publish(previousCount,unanswered));
      else {
        save({proposal:null});
        early = {content:`${countText({recognizedCount:previousCount,requestedCount})} 已更新目标，未提交生成。`,tasks:[],imageClarification:true};
      }
      return;
    }
    // Source/goal changes and re-identification invalidate the old proposal before any await.
    save({proposal:null});
    if (passive && !previous?.proposal) {
      early = previous?.requestedCount
        ? {content:`仍沿用目标 ${requestedCount} 件及当前素材；继续不代表确认生成。`,tasks:[],imageClarification:true}
        : {content:'当前没有可以继续的待澄清任务，未提交生成。',tasks:[],imageTerminal:true};
    }
  });
  function assertCurrent() { if (base()?.turn !== turn) throw invalid(); }
  function publish(recognizedCount, items, pendingPlanId) {
    const proposal = {taskId,proposalId:randomUUID(),requestedCount,recognizedCount,unanswered:items,
      actions:actions.filter(row => row.id !== 'accept-recognized' || recognizedCount > 0 && (!batchEnabled || pendingPlanId))
        .map(row => row.id === 'accept-recognized' ? {...row,label:`先做已确认 ${recognizedCount} 件`} : row)};
    save({proposal,pendingPlanId});
    return proposal;
  }
  return {
    early, authorizedScope, assertCurrent,
    get requiresAssessment() { return validCount(requestedCount) && !assessed; },
    get inventory() { return inventory; },
    fromBatch(plan) {
      assertCurrent();
      if (!inventory?.shortage) return null;
      const items = [...new Map([...latestItems,...plan.uncertain].filter(({key})=>!answeredKeys.has(key)).map(row=>[row.key,row])).values()].slice(0,12);
      const exact = plan.confirmedTargetCount === inventory.recognizedCount;
      return pending(publish(inventory.recognizedCount,items,exact ? plan.pendingPlanId : undefined));
    },
    get guide() { return validCount(requestedCount) ? `当前商品目标是 ${requestedCount} 件，与图片、款数、输出目标数无关。准备计划或生成卡之前，用 ask_image_details 单独报告 recognizedCount（已辨认商品件数）；不得自行将短缺视为授权。${unanswered.length ? `保留待答项：${unanswered.map(({label})=>label).join('、')}。` : ''}` : ''; },
    assess(args) {
      assertCurrent();
      if (!validCount(requestedCount) || !Number.isSafeInteger(args.recognizedCount) || args.recognizedCount < 0) return null;
      const supplied = (Array.isArray(args.unanswered) ? args.unanswered : []).slice(0,12)
        .filter(row=>validKey(row?.key) && typeof row.label==='string' && row.label.trim())
        .map(({key,label})=>({key,label:label.trim().slice(0,80)}));
      if (!action && !passive && Array.isArray(args.answered)) {
        for (const key of args.answered.slice(0,12)) if (unanswered.some(row=>row.key===key)) answeredKeys.add(key);
      }
      const items = [...new Map([...unanswered,...supplied].filter(({key})=>!answeredKeys.has(key)).map(row=>[row.key,row])).values()].slice(0,12);
      const shortage = args.recognizedCount < requestedCount;
      if (shortage && (!batchEnabled || passive && !action)) return {result:pending(publish(args.recognizedCount,items))};
      if (passive && !action) return {result:{content:`${countText({recognizedCount:args.recognizedCount,requestedCount})} 继续不代表确认生成。`,
        tasks:[], imageClarification:true}};
      assessed = true;
      latestItems = items;
      inventory = {recognizedCount:args.recognizedCount,requestedCount,shortage};
      return {observation:{...inventory,...(shortage ? {next:'只用 generate_image_batch 记录安全待确认范围，不能提交生成。'} : {})}};
    },
  };
}
