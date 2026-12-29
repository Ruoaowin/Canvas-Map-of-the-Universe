import { addMemoryContext, MEMORY_CONTEXT_GUIDE } from './memory.js';

export async function openMemoryTurn({ memory, resolveMemoryAccount, body, last, arrival, session, agentScope='' }) {
  if (!memory || !Number.isSafeInteger(session) || body.creationMemory !== true || body.turnContext?.history === false || body.assistantContext?.canvasWorkflow
      || body.actionId || body.videoAnalysis || last.media || typeof last.content !== 'string') return null;
  // Use only the typed prefix, not renderer-appended document contents. Do not accept a principal from the renderer.
  const utterance = last.content.split(/\n--- [^\n]+ ---\n/u,1)[0];
  try {
    const account = await resolveMemoryAccount(session);
    if (!account?.isCurrent()) return null;
    const ticket = memory.begin(account,utterance,arrival,agentScope);
    return {
      forReply(clean, userIndex, expectedId) {
        if (!account.isCurrent() || (expectedId && expectedId!==account.id)) return { messages:clean, guide:'' };
        try {
          const rows = memory.context(account,ticket,utterance);
          return { messages:addMemoryContext(clean,rows,userIndex), guide:rows.length ? `\n${MEMORY_CONTEXT_GUIDE}` : '' };
        } catch { return { messages:clean, guide:'' }; }
      },
      async learn(ask, expectedId) {
        if (!ticket.turn || !account.isCurrent() || (expectedId && expectedId!==account.id)) return;
        try {
          const extraction = memory.extraction(account,ticket);
          if (!extraction) return;
          const content = await ask(extraction.messages);
          if (!account.isCurrent()) return;
          const renewed = await resolveMemoryAccount(session);
          if (renewed?.isCurrent()) memory.complete(renewed,ticket,content,extraction.candidates);
        } catch { /* No candidate or provider error may break the user's chat. */ }
      },
    };
  } catch { return null; }
}
