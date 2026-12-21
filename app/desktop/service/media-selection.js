import { randomUUID } from 'node:crypto';
import { desktopError } from './store.js';

const fail=(message,code='DESKTOP_PLAN_MODEL_INVALID',status=409)=>desktopError(message,code,status);
const optionId=row=>row.source==='custom' && !String(row.value).startsWith('desktop:')?`desktop:${row.value}`:row.value;
const publicModel=row=>({source:row.source,provider:row.provider||'未知供应商',modelName:row.modelName||row.label||row.value,label:row.label||row.modelName,limits:row.limits||{},billing:row.billing?.price===undefined||row.billing?.price===null?{unit:row.billing?.unit||'计费单位未知',price:null,display:'价格未知'}:row.billing});
const compatible=(row,task)=>{const limits=row.limits||{},p=task.parameters||{};if(Array.isArray(limits.ratios)&&limits.ratios.length&&p.ratio&&!limits.ratios.includes(p.ratio))return false;if(Array.isArray(limits.resolutions)&&limits.resolutions.length&&p.resolution&&!limits.resolutions.includes(p.resolution))return false;const c=limits.counts;if(c&&Number.isFinite(Number(p.count))&&(Number(p.count)<Number(c.min??1)||Number(p.count)>Number(c.max??4)))return false;return true;};

export function createMediaSelectionService({store,models}) {
  const planOf=id=>{
    const batch=store.read('imageBatch',id);
    if(batch){if(!batch.confirmed)return {kind:'batch',id,plan:batch,tasks:batch.items.map(item=>store.read('task',item.taskId)).filter(Boolean),scope:batch.key};return {kind:'batch',id,plan:batch,tasks:batch.items.map(item=>store.read('task',item.taskId)).filter(Boolean),scope:batch.key,locked:true};}
    const task=store.read('task',id);if(task)return {kind:'single',id,plan:task,tasks:[task],scope:task.batchProposalId||'',locked:task.status!=='confirmation_required'};
    throw fail('生成计划不存在','DESKTOP_PLAN_MISSING',404);
  };
  const savePlan=(found,patch)=>{const key=found.kind==='batch'?'imageBatch':'task';return store.write(key,found.id,{...found.plan,...patch});};
  function safeSnapshot(snapshot){return {snapshotId:snapshot.id,createdAt:snapshot.createdAt,groups:snapshot.groups.map(group=>({key:group.key,features:group.features,taskCount:group.tasks.length,taskIds:group.tasks,selectedRef:group.selectedRef,candidates:group.candidates.map(c=>c.public||{ref:c.ref,source:c.source,provider:c.provider,modelName:c.modelName,label:c.label,limits:c.limits,billing:c.billing})}))};}
  async function discover({planId='',feature='text-to-image',features=[],parameters={}}={}) {
    let found=planId?planOf(planId):null;
    if(found?.locked)throw fail('计划已确认，模型选择已锁定','DESKTOP_PLAN_MODEL_LOCKED');
    const tasks=found?found.tasks.filter(task=>task.status==='confirmation_required'):[{id:'inspect',feature,parameters:parameters||{},selection:null,status:'confirmation_required',kind:feature?.includes('video')?'video':'image'}];
    if(!tasks.length)throw fail('没有待确认任务，无法更改模型','DESKTOP_PLAN_MODEL_LOCKED');
    const cache=new Map();const optionsFor=async task=>{if(!cache.has(task.feature))cache.set(task.feature,await models.generationOptions(task.feature));return cache.get(task.feature).filter(row=>compatible(row,task));};
    const buckets=new Map();for(const task of tasks){const feature=task.feature;if(!buckets.has(feature))buckets.set(feature,[]);buckets.get(feature).push(task);}
    const rawGroups=[];let index=0;
    for(const [feature,bucket] of buckets){const sets=await Promise.all(bucket.map(optionsFor));const intersection=sets[0].filter(row=>sets.every(set=>set.some(other=>other.value===row.value)));const parts=[];if(intersection.length)parts.push({features:[feature],tasks:bucket,options:intersection});else{const split=new Map();for(let i=0;i<bucket.length;i++){const signature=sets[i].map(row=>row.value).sort().join('|');if(!split.has(signature))split.set(signature,{features:[feature],tasks:[],options:sets[i]});split.get(signature).tasks.push(bucket[i]);}parts.push(...split.values());}for(const part of parts)rawGroups.push({...part,key:`g${++index}`});}
    let defaultOption=null;try{const selected=await models.select(tasks[0].feature);defaultOption=selected.source==='custom'?`desktop:${selected.modelId}`:selected.modelId;}catch{}
    const previous=found?.plan.modelSelection||{};const previousSnapshot=store.read('mediaModelSnapshot',found?.plan.modelSnapshotId||'');
    const candidates=[],groups=[],byOption=new Map();
    const addOption=row=>{const value=optionId(row);if(byOption.has(value))return byOption.get(value);const ref=`M${candidates.length+1}`;const record={ref,optionId:value,...publicModel(row),featureOptions:{}};candidates.push({ref,value,source:row.source,provider:record.provider,modelName:record.modelName,label:record.label,limits:record.limits,billing:record.billing});byOption.set(value,record);return record;};
    for(const group of rawGroups){const opts=group.options.map(addOption);const existing=previous[group.key];let selectedRef=existing&&existing.snapshotId===found?.plan.modelSnapshotId?existing.ref:'';if(!selectedRef&&opts.length===1)selectedRef=opts[0].ref;if(!selectedRef){const bound=bucketModel(group.tasks);selectedRef=opts.find(opt=>opt.optionId===bound)?.ref||'';if(!selectedRef){const savedDefault=previousSnapshot?.groups?.find(g=>g.key===group.key)?.candidates?.find(c=>c.optionId===defaultOption);selectedRef=savedDefault?.ref||'';}if(!selectedRef){const def=opts.find(opt=>opt.optionId===defaultOption);selectedRef=def?.ref||'';}}
      groups.push({key:group.key,features:group.features,tasks:group.tasks.map(t=>t.id),options:opts.map(opt=>opt.ref),selectedRef});}
    const snapshot={id:randomUUID(),planId:found?.id||'',scope:found?.scope||'',createdAt:Date.now(),candidates,groups:groups.map(g=>({...g,candidates:g.options.map(ref=>candidates.find(c=>c.ref===ref))}))};
    store.write('mediaModelSnapshot',snapshot.id,snapshot);
    if(found) savePlan(found,{revision:Number(found.plan.revision)||0,modelSnapshotId:snapshot.id});
    const result=safeSnapshot(snapshot);result.currentDefault=defaultOption?publicModel((await models.generationOptions(tasks[0].feature)).find(row=>optionId(row)===defaultOption)||{}):null;result.planId=found?.id||null;result.revision=Number(found?.plan.revision)||0;result.priceNotice='价格未知；不按零元计算';return {result,snapshot};
  }
  function bucketModel(tasks){if(!tasks.length)return '';const first=tasks[0].selection;const value=first?.source==='custom'?`desktop:${first.modelId}`:first?.modelId;return tasks.every(t=>(t.selection?.source==='custom'?`desktop:${t.selection.modelId}`:t.selection?.modelId)===value)?value:'';}
  async function update({planId,revision,snapshotId,candidateRef,groupKey='',account=''}={}) {
    const found=planOf(planId);if(found.locked)throw fail('计划已确认，模型选择已锁定；后续执行与重试继续使用原选择','DESKTOP_PLAN_MODEL_LOCKED');let planAccount='';try{planAccount=found.kind==='batch'?JSON.parse(found.scope)[0]:found.plan.attachmentAccount}catch{}if(account&&planAccount&&String(account)!==String(planAccount))throw fail('账号已切换，不能修改该计划的模型','DESKTOP_AGENT_ACCOUNT_CHANGED');if(Number(revision)!==Number(found.plan.revision))throw fail('计划版本已变化，请刷新最新选择器','DESKTOP_PLAN_REVISION_CONFLICT');
    const snapshot=store.read('mediaModelSnapshot',snapshotId||found.plan.modelSnapshotId||'');if(!snapshot)throw fail('候选快照已失效，请重新查询','DESKTOP_MODEL_SNAPSHOT_STALE');
    const candidate=snapshot.candidates?.find(row=>row.ref===candidateRef);if(!candidate)throw fail('候选短编号不在最近一次快照中，请重新查询','DESKTOP_MODEL_SNAPSHOT_STALE');
    const matching=snapshot.groups.filter(group=>group.candidates.some(c=>c.ref===candidateRef));const group=groupKey?matching.find(g=>g.key===groupKey):matching.length===1?matching[0]:null;if(!group)throw fail('该候选无法唯一确定要修改的能力组，请说明组别','DESKTOP_MODEL_CHOICE_AMBIGUOUS');
    const chosen=[];for(const taskId of group.tasks){const task=store.read('task',taskId);if(!task||task.status!=='confirmation_required')throw fail('任务已不再等待确认','DESKTOP_PLAN_MODEL_LOCKED');const live=(await models.generationOptions(task.feature)).find(row=>optionId(row)===candidate.value);if(!live||!compatible(live,task))throw fail('候选模型已下线或不兼容当前任务参数','DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');const selection=await models.select(task.feature,candidate.value);if(selection.source==='platform'&&!selection.accountId)throw fail('平台账号已切换或失效','DESKTOP_AGENT_ACCOUNT_CHANGED');chosen.push({task,selection});}
    const planRevision=(Number(found.plan.revision)||0)+1;const record={ref:candidate.ref,snapshotId:snapshot.id,optionId:candidate.value,provider:candidate.provider,modelName:candidate.modelName,label:candidate.label,billing:candidate.billing,revision:planRevision};
    store.transaction(()=>{for(const {task,selection} of chosen)store.write('task',task.id,{...task,selection,platformAccount:selection.source==='platform'?selection.accountId:'',modelSelection:record,revision:planRevision,updatedAt:Date.now()});savePlan(found,{revision:planRevision,modelSnapshotId:snapshot.id,modelSelection:{...(found.plan.modelSelection||{}),[group.key]:record},updatedAt:Date.now()});});
    const view=safeSnapshot(snapshot);view.revision=planRevision;view.groups.find(g=>g.key===group.key).selectedRef=candidate.ref;view.pricePreview={status:'unknown',display:'价格未知',billing:candidate.billing,affectedTasks:group.tasks.length};return view;
  }
  async function validateForConfirm(planId,expectedRevision){
    const found=planOf(planId);if(found.locked)return true;if(expectedRevision!==undefined&&expectedRevision!==null&&Number(expectedRevision)!==Number(found.plan.revision))throw fail('确认卡版本已过期，请刷新后再确认','DESKTOP_PLAN_REVISION_CONFLICT');
    if(!found.plan.modelSnapshotId)return true;const snapshot=store.read('mediaModelSnapshot',found.plan.modelSnapshotId);for(const group of snapshot?.groups||[]){const selected=found.plan.modelSelection?.[group.key];if(!selected)continue;const current=(await models.generationOptions(group.candidates[0]?.feature||found.tasks.find(t=>t.id===group.tasks[0])?.feature||'text-to-image')).find(row=>optionId(row)===selected.optionId);if(!current)throw fail('已选模型候选已失效，请刷新选择器后再确认','DESKTOP_MODEL_CANDIDATE_UNAVAILABLE');if((current.billing?.price??null)!==(selected.billing?.price??null))throw fail('模型价格已变化，请刷新后再确认','DESKTOP_PLAN_PRICE_CHANGED');for(const id of group.tasks){const task=store.read('task',id);if(!task||!compatible(current,task)||(task.selection?.source==='custom'?`desktop:${task.selection.modelId}`:task.selection?.modelId)!==selected.optionId)throw fail('任务选择与计划不一致，请刷新后再确认','DESKTOP_PLAN_MODEL_STALE');}}
    return true;
  }
  return {discover,update,validateForConfirm};
}
