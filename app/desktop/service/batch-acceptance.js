// Deterministic delivery facts come only from persisted task receipts. A model
// may add optional analysis or suggest which failed tasks to retry, but it never
// controls the verdict, counts or summary shown to the user.
export function programAcceptanceFacts(snapshot) {
  const tasks = snapshot.items.map(item => {
    const expected = Math.max(1, Number(item.count) || 1);
    const returned = Array.isArray(item.outputs) ? item.outputs.length : 0;
    const completed = item.status === 'completed';
    const delivered = completed ? Math.min(returned, expected) : 0;
    return { taskId:item.taskId, title:item.title, status:item.status, expected, returned, delivered,
      fulfilled:completed && returned >= expected, shortfall:completed ? Math.max(0, expected - returned) : 0 };
  });
  const counts = {
    plannedTasks:tasks.length,
    expectedOutputs:tasks.reduce((sum,row)=>sum+row.expected,0),
    completedTasks:tasks.filter(row=>row.status==='completed').length,
    failedTasks:tasks.filter(row=>['failed','cancelled'].includes(row.status)).length,
    returnedOutputs:tasks.reduce((sum,row)=>sum+row.returned,0),
    deliveredOutputs:tasks.reduce((sum,row)=>sum+row.delivered,0),
    fulfilledTasks:tasks.filter(row=>row.fulfilled).length,
    shortfallTasks:tasks.filter(row=>row.shortfall>0).length,
    shortfallOutputs:tasks.reduce((sum,row)=>sum+row.shortfall,0),
  };
  const complete = counts.plannedTasks > 0 && counts.completedTasks === counts.plannedTasks && counts.fulfilledTasks === counts.plannedTasks && counts.shortfallOutputs === 0;
  const verdict = complete ? 'complete' : counts.deliveredOutputs > 0 ? 'partial' : 'failed';
  const failedTaskIds = tasks.filter(row=>['failed','cancelled'].includes(row.status)).map(row=>row.taskId);
  const shortfallTaskIds = tasks.filter(row=>row.shortfall>0).map(row=>row.taskId);
  let summary;
  if (verdict === 'complete') summary = `已核对真实回执：计划 ${counts.plannedTasks} 项，预期 ${counts.expectedOutputs} 个结果；${counts.completedTasks} 项任务完成并足额交付，实际取得 ${counts.returnedOutputs} 个结果。`;
  else if (verdict === 'partial') summary = `已核对真实回执：计划 ${counts.plannedTasks} 项，预期 ${counts.expectedOutputs} 个结果；${counts.completedTasks} 项任务结束，实际取得 ${counts.returnedOutputs} 个结果。${counts.fulfilledTasks} 项足额交付，${counts.shortfallTasks} 项数量不足，${counts.failedTasks} 项失败；尚缺 ${counts.shortfallOutputs + tasks.filter(row=>!row.fulfilled&&row.shortfall===0).reduce((sum,row)=>sum+row.expected,0)} 个结果。`;
  else summary = `已核对真实回执：计划 ${counts.plannedTasks} 项，预期 ${counts.expectedOutputs} 个结果；实际没有取得可交付结果，${counts.failedTasks} 项失败${counts.shortfallTasks ? `，${counts.shortfallTasks} 项结果数量不足` : ''}。`;
  return { verdict, summary, counts, failedTaskIds, shortfallTaskIds, tasks };
}

export function createBatchAcceptanceReviewer({ models, upstream }) {
  return async function reviewBatch(batch, snapshot) {
    const facts = programAcceptanceFacts(snapshot);
    const fallback = { status:'ready', source:'program', ...facts, retryTaskIds:[], analysis:'' };
    try {
      const selection = await models.select('agent');
      const guide = '[BATCH_ACCEPTANCE_REVIEW] 你是交付分析助手，不是计费或完成判定者。下面 facts 由程序从真实回执计算，已经是唯一事实：verdict、任务数、预期/实际/足额结果数、缺口和失败项都不得改写。请仅给出简短的自由分析，帮助用户理解下一步。retryTaskIds 只能建议 facts.failedTaskIds 中确实值得重试的项；已完成但数量不足的短交付项不得重跑原任务，也不要建议重做足额完成项。只输出 JSON：{"analysis":"简短分析","retryTaskIds":["只能来自 failedTaskIds"]}';
      const result = await upstream.agent(selection,[
        {role:'system',content:guide},
        {role:'user',content:JSON.stringify({goal:batch.goal||'',facts})},
      ],{signal:AbortSignal.timeout(25_000),tools:[],onEvent:()=>{}});
      const text=String(result.content||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
      const parsed=JSON.parse(text);
      const failed=new Set(facts.failedTaskIds);
      const suggested=Array.isArray(parsed?.retryTaskIds)?parsed.retryTaskIds.filter(id=>failed.has(id)):[];
      return { ...fallback, source:parsed?.analysis || suggested.length?'program+agent':'program', analysis:typeof parsed?.analysis==='string'?parsed.analysis.trim().slice(0,800):'', retryTaskIds:[...new Set(suggested)] };
    } catch {
      return fallback;
    }
  };
}
