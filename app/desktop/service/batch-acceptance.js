// Evidence-only acceptance of a finished plan. The reviewer receives receipts,
// never local paths, credentials or raw task payloads. It can recommend only
// failed task IDs for retry; completed tasks are never eligible for re-execution.
export function createBatchAcceptanceReviewer({ models, upstream }) {
  return async function reviewBatch(batch, snapshot) {
    const items = snapshot.items.map(item => ({
      taskId:item.taskId, title:item.title, tool:item.tool, count:item.count || 1,
      status:item.status, returned:item.outputs?.length || 0,
      ...(item.error?.message ? { error:String(item.error.message).slice(0,300) } : {}),
    }));
    const counts = { planned:snapshot.confirmedTargetCount, completed:snapshot.completed, failed:snapshot.failed, returned:snapshot.items.reduce((sum,item)=>sum+(item.outputs?.length||0),0) };
    const fallback = { status:'ready', source:'receipts', verdict:snapshot.status, summary:`已核对：计划 ${counts.planned} 项，完成 ${counts.completed} 项，失败 ${counts.failed} 项，共取得 ${counts.returned} 个结果。`, failedTaskIds:snapshot.items.filter(item=>item.status==='failed').map(item=>item.taskId), retryTaskIds:[] };
    try {
      const selection = await models.select('agent');
      const guide = '[BATCH_ACCEPTANCE_REVIEW] 你是交付验收器。根据计划目标与真实任务回执，用简洁自然语言总结实际交付：完成了哪些目标、得到了多少结果、哪些失败或未交付。只能把 status=completed 且 returned>0 的项称为成功；失败或排队不能算完成。不要假设或声称执行了不存在的操作。retryTaskIds 只能包含 status 为 failed 的任务 ID，建议重试确实可能恢复的项；已完成项永不需要重试。不要重新生成已成功项。只输出 JSON：{"verdict":"complete"或"partial"或"failed","summary":"面向用户的验收摘要","failedTaskIds":["..."],"retryTaskIds":["..."]}';
      const result = await upstream.agent(selection,[
        {role:'system',content:guide},
        {role:'user',content:JSON.stringify({goal:batch.goal||'',counts,tasks:items})},
      ],{signal:AbortSignal.timeout(25_000),tools:[],onEvent:()=>{}});
      const text=String(result.content||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
      const parsed=JSON.parse(text);
      if (!parsed || !['complete','partial','failed'].includes(parsed.verdict) || typeof parsed.summary!=='string' || !parsed.summary.trim()) return fallback;
      const failed=new Set(items.filter(item=>item.status==='failed').map(item=>item.taskId));
      const suggested=Array.isArray(parsed.retryTaskIds)?parsed.retryTaskIds.filter(id=>failed.has(id)):[];
      // A reviewer cannot upgrade real incomplete receipts to complete.
      const verdict=snapshot.status==='completed'?'completed':snapshot.status;
      return {status:'ready',source:'agent',verdict:verdict==='completed'?'complete':parsed.verdict==='failed'?'failed':'partial',summary:parsed.summary.trim().slice(0,1200),failedTaskIds:[...failed],retryTaskIds:[...new Set(suggested)]};
    } catch {
      return fallback;
    }
  };
}
