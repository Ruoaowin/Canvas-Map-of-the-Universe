import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { desktopError } from './store.js';
import { sourceBook, availableTools, agentGuide, runAgent } from './chat-agent.js';
import { agentAccountChanged, resolveAgentAccount, resolveAgentTurnImages } from './agent-image-context.js';
import { openMemoryTurn } from './memory-chat.js';
import { createTextToolScanner, parseTextToolReply } from './chat-tool-protocol.js';
import { hasScopedClarification, beginClarification, isLatestClarificationMessage } from './agent-clarification.js';
import { isBareAgentContinue, isUnboundPartialChoice, requestedProductCount } from '../../shared/agent-clarification.js';
import { selectedAgentStyleCount } from '../../shared/agent-image-context.js';

// Only text and cost metadata are forwarded. The platform cannot supply local execution receipts.
async function cloudReply(response, onEvent) {
  if (!response.ok) {
    const error = await response.json().catch(()=>({}));
    throw desktopError(error.error || '平台对话请求失败', error.code || 'DESKTOP_PLATFORM_CHAT', response.status);
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const payload=await response.json();
    if (payload.error) throw desktopError(String(payload.error));
    return { content:payload.content };
  }
  const decoder=new TextDecoder();
  let tail='', content='';
  function consume(line) {
    if (!line.startsWith('data:')) return;
    const value=line.slice(5).trim();
    if (value==='[DONE]') return true;
    if (!value) return;
    const event=JSON.parse(value);
    if (event.error) throw desktopError(String(event.error));
    if (event._cost) onEvent({_cost:event._cost});
    if (typeof event.content==='string') { content+=event.content; onEvent({content:event.content}); }
    if (content.length>256000) throw desktopError('回复过长，请分批处理。');
  }
  for await (const chunk of response.body) {
    const lines=(tail+decoder.decode(chunk,{stream:true})).split(/\r?\n/);
    tail=lines.pop();
    if (tail.length>256000) throw desktopError('回复过长，请分批处理。');
    for (const line of lines) if (consume(line)) return {content};
  }
  if (!consume(tail+decoder.decode())) throw desktopError('平台回复中断，未执行工具。');
  return {content};
}

// Preserve the provider's tool_call_id / thoughtSignature across read-only tool turns.
function observations(reply, calls, values) {
  if (!calls) return [{role:'user',content:JSON.stringify({validation:values[0]})}];
  const data=values.map(({images,...value})=>value);
  if (!reply.native) return [{role:'assistant',content:JSON.stringify({walangx:1,calls:calls.map(({name,args})=>({name,args}))})},
    {role:'user',content:JSON.stringify({observations:calls.map((c,i)=>({name:c.name,result:data[i]}))})}];
  return [{role:'assistant',content:'',tool_calls:calls.map(c=>c.call)},
    ...calls.map((c,i)=>({role:'tool',name:c.name,tool_call_id:c.call.id,content:JSON.stringify(data[i])}))];
}

// The HTTP status exposed by the desktop bridge is 502 even for invalid keys and input.
// Only use the upstream code to decide whether another configured model may take over.
function fallbackReason(error) {
  const status = /^CUSTOM_API_UPSTREAM_(\d{3})$/.exec(error.code)?.[1];
  if (['408','429','500','502','503','504','529'].includes(status)) return `HTTP ${status}`;
  if (['400','404'].includes(status) && /model_not_found|model.{0,100}(does not exist|not found)|模型不存在/i.test(error.message)) return `HTTP ${status}`;
  if (['CUSTOM_API_CONNECTION_FAILED','DESKTOP_UPSTREAM_CONNECTION','EAI_AGAIN','ENOTFOUND','ECONNRESET','ETIMEDOUT'].includes(error.code)) return '连接失败';
  return '';
}

export function registerChat(app, { store, models, upstream, platform, tasks, assets, projects, memory, resolveMemoryAccount,
  imageBatches, resolveAccount = resolveAgentAccount, resolveTurnImages = resolveAgentTurnImages, prepareClarifiedRange }) {
  app.get('/api/chat/skills', (_req, res) => res.json({ ok: true, skills: [] }));
  app.get('/api/chat/config', (_req, res) => res.json({ ok: true }));
  app.post('/api/chat', async (req, res, next) => {
    const body=req.body || {};
    if (!Array.isArray(body.messages)) throw desktopError('请输入一条消息');
    const supplied=body.messages.filter(row=>['user','assistant'].includes(row?.role)).slice(-40);
    const last=supplied.findLast(row=>row.role==='user');
    if (!last) throw desktopError('请输入一条消息');
    const memoryArrival=body.creationMemory===true ? memory?.markArrival() : undefined;
    const memorySession=memoryArrival ? platform.captureMemorySession?.() : undefined;
    const messages=body.turnContext?.history===false ? [last] : supplied.slice(0,supplied.lastIndexOf(last)+1);
    let references=Array.isArray(last.images)?last.images:[];
    let scopedImages, attachmentAccount;
    const requestId=String(body.idempotencyKey || randomUUID());
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(requestId)) throw desktopError('请求标识无效');
    const controller=new AbortController();
    res.once('close',()=>controller.abort());
    const signal=controller.signal;
    const emit = event => {
      if (body.stream===false || res.destroyed) return;
      if (!res.headersSent) {
        res.set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store',Connection:'keep-alive'});
        res.flushHeaders();
      }
      res.write(`data: ${typeof event==='string'?event:JSON.stringify(event)}\n\n`);
    };
    const stage=(id,status,detail='')=>emit({_execution:{id,status,detail}});
    let displayed=false, readProseLength=0, preview;
    function show(text, continued=false) {
      if (!text) return;
      emit({content:(displayed && !continued ? '\n' : '')+text});
      displayed=true;
    }
    function finish(result) {
      const failed=Boolean(result.error);
      if (failed) {
        stage('audit','failed',result.error);
        result={content:result.error,tasks:[], imageTerminal:true};
      }
      if (body.stream===false) return res.json({ok:true,...result});
      if (result.imageClarification || result.imageTerminal || result.workflow) emit({_agentImageState:result.imageClarification ? 'clarification' : 'terminal'});
      if (result.clarification) emit({_agentClarification:result.clarification});
      if (result.batch) emit({_agentBatch:result.batch});
      if (result.workflow) emit({_workflow:result.workflow,_workflowSources:result.sources});
      for (const card of result.tasks) emit({_customApiTask:card});
      const finalText=result.content || '';
      // runAgent joins each successful reading round's prose with one newline.
      // Failed proposals have no such prefix in the result.
      const afterReads=!failed && readProseLength ? finalText.slice(readProseLength+1) : finalText;
      if (!failed && preview?.shown && afterReads.startsWith(preview.shown)) show(afterReads.slice(preview.shown.length),true);
      else show(afterReads);
      emit('[DONE]');
      res.end();
    }
    try {
      let clarification, batchTurn;
      if (body.turnContext?.taskAttachments) {
        attachmentAccount = await resolveAccount(platform);
        scopedImages = await resolveTurnImages(req, body, {store, assets, projects, platform, attachmentAccount});
        attachmentAccount.assertCurrent();
        // The saved scoped binding is the only image source. Compacted, retried,
        // or bridged message payloads cannot smuggle older visual attachments.
        for (const row of messages) {
          delete row.images;
          delete row.imageMentions;
        }
        references = last.images = scopedImages.references;
      }
      const action = body.turnContext?.clarificationAction;
      if (action !== undefined && (!scopedImages?.taskId || !action)) throw desktopError('此动作没有可校验的当前任务。','DESKTOP_AGENT_CLARIFICATION_STALE',409);
      const scopedText = scopedImages?.message?.accountOperationText || scopedImages?.message?.c;
      if (scopedImages?.scope && !isLatestClarificationMessage(store,scopedImages)) throw desktopError('当前任务已有新一轮。','DESKTOP_AGENT_CLARIFICATION_STALE',409);
      const once=store.once('agent',requestId,requestId,()=>store.write('agent',requestId,{id:requestId}));
      if (!once.created) throw desktopError('此对话已提交','IDEMPOTENT_REQUEST_REUSED',409);
      if (scopedImages && (action || (references.length && requestedProductCount(scopedText) !== null)
        || hasScopedClarification(store,scopedImages))) {
        clarification = beginClarification({store,...scopedImages,batchEnabled:Boolean(imageBatches)},attachmentAccount,action);
        if (clarification.early) {
          clarification.assertCurrent();
          const approval = clarification.authorizedScope;
          if (approval?.pendingPlanId && imageBatches) {
            const batch = await imageBatches.prepareKnown(approval,signal,attachmentAccount,clarification.assertCurrent);
            clarification.assertCurrent();
            return finish({ ...clarification.early, batch });
          }
          if (approval && prepareClarifiedRange) return finish(await prepareClarifiedRange(approval,{signal,assertCurrent:clarification.assertCurrent}));
          return finish(clarification.early);
        }
      } else if (scopedImages && selectedAgentStyleCount(scopedText) !== null && !references.length) {
        const {project,session,thread}=scopedImages.scope;
        imageBatches?.startTurn({project,session,thread},scopedImages.taskId ?? null,attachmentAccount);
        return finish({content:'当前没有可核验的参考原图，未准备或提交生成。请从原消息重新添入原图，或重新上传。',tasks:[],imageClarification:true});
      } else if (scopedImages && (isBareAgentContinue(scopedText) || isUnboundPartialChoice(scopedText))) {
        return finish(scopedImages.continued
          ? {content:'已沿用当前任务及原图；继续不代表确认生成。',tasks:[],imageClarification:true}
          : {content:'当前没有可以继续的待澄清任务，未提交生成。',tasks:[],imageTerminal:true});
      }
      if (imageBatches && attachmentAccount) {
        const {projectId:project, thread}=body.turnContext.taskAttachments;
        batchTurn=imageBatches.startTurn({project,session:body.sessionId,thread},scopedImages.taskId ?? null,attachmentAccount);
      }
      const feature=messages.some(row=>row.images?.length)?'vision':'agent';
      let selection=await models.select(feature,body.modelId);
      const memoryTurn=await openMemoryTurn({memory,resolveMemoryAccount,body,last,arrival:memoryArrival,session:memorySession});
      const cloud=selection.source==='platform';
      const accountId=cloud && (selection.accountId || (await platform.status()).account?.id);
      if (cloud && !accountId) throw desktopError('请先连接平台账号','PLATFORM_LOGIN_REQUIRED',401);
      if (cloud && attachmentAccount && accountId !== attachmentAccount.account) throw agentAccountChanged();
      const clean=await Promise.all(messages.map(async row=>{
        const content=typeof row.content==='string'?row.content.slice(0,128000):'';
        if (cloud) {
          if (!row.images?.length) return {...row,content};
          const images=await Promise.all(row.images.map(async input=>{
            const {base64,mime}=await upstream.platformInput(input,signal);
            return {url:`data:${mime};base64,${base64}`};
          }));
          return {...row,content,images};
        }
        if (!row.images?.length) return {role:row.role,content};
        if (!selection.model.capabilities.includes('vision')) throw desktopError('当前模型不支持图片输入');
        const urls=await upstream.inputImages(row.images,signal);
        return {role:row.role,content:[{type:'text',text:content},...urls.map(url=>({type:'image_url',image_url:{url}}))]};
      }));
      if (scopedImages) stage('input','completed',references.length ? `${references.length} 张已核验原图` : '没有图片输入');
      const { turnContext, previousImageTaskId, branchProjectId, creationMemory: _creationMemory, ...platformBody }=body;
      if (turnContext?.history===false) platformBody.summary='';
      const cloudRequest=(turns,turn=0)=>{
        attachmentAccount?.assertCurrent();
        return platform.request('/api/chat/desktop',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...platformBody,modelId:selection.modelId,messages:turns,idempotencyKey:turn?randomUUID():requestId}),
          signal:AbortSignal.any([signal,AbortSignal.timeout(300_000)]),expectedAccountId:accountId,
          assertAttachmentAccount:attachmentAccount?.assertCurrent,
        });
      };
      if (cloud && (last.media || body.videoAnalysis || body.actionId)) {
        const response=await cloudRequest(clean);
        res.status(response.status);
        res.set('Content-Type',response.headers.get('content-type') || 'application/json');
        if (response.ok) tasks.queueUsage(`agent-${requestId}`);
        if (response.body) await pipeline(Readable.fromWeb(response.body),res);
        else res.end();
        return;
      }
      if (last.media || body.videoAnalysis) throw desktopError('当前自有对话模板支持文字与图片输入');
      const canvas=body.assistantContext?.canvasWorkflow===true;
      const organize=canvas && turnContext?.organize===true;
      const book=sourceBook(body,references,{tasks,assets,store,scopedImages});
      const capabilities=await models.agentCapabilities();
      const queue=cloud?[]:models.fallbackFor(feature,selection);
      const attempts=[];
      const label=()=>String(selection.model?.label || selection.modelId).slice(0,64);
      const trace=()=>[...attempts,attempts.length ? `备用 ${attempts.length}：${label()}` : label()].join(' → ');
      const inputLength=clean.length;
      // Only carry verified read results between providers. Signatures and tool call IDs belong to the old model.
      const portableReads=[];
      stage('textModel',cloud?'completed':'running',label());
      stage('analyze','running','结合本轮消息和可用上下文');
      if (!cloud) tasks.queueUsage(`agent-${requestId}`);
      const ask=async options=>{
        let started=false;
        while (true) {
          signal.throwIfAborted();
          const native=!cloud && selection.model.tools===true && !selection.callScript;
          const vision=cloud ? feature==='vision' : selection.model.capabilities.includes('vision');
          const tools=availableTools({...options,vision});
          const guide=agentGuide({...options,tools,native});
          // Native text may be a preamble to a contradictory tool call. Only the
          // text protocol has a shared scanner for safe incremental display.
          const scanner=body.stream!==false && !native && !clarification ? createTextToolScanner() : null;
          preview={shown:''};
          let leading='', deltaText='';
          const onEvent=event=>{
            attachmentAccount?.assertCurrent();
            clarification?.assertCurrent();
            started=true;
            if (event._cost) emit({_cost:event._cost});
            if (!scanner || typeof event.content!=='string' || signal.aborted) return;
            deltaText+=event.content;
            const part=scanner.push(event.content);
            if (!preview.shown && !part.trim()) { leading+=part; return; }
            const text=leading+part;
            leading='';
            if (text) { show(text,Boolean(preview.shown)); preview.shown+=text; }
          };
          const completed=result=>{
            const content=String(result.content || '');
            if (preview.shown && content!==deltaText) {
              throw desktopError('上游结束快照与已显示的回复冲突，未执行工具。','CUSTOM_API_STREAM_INVALID',502);
            }
            let textDecision;
            if (!native) {
              if (scanner && content===deltaText) {
                const tail=scanner.finish();
                textDecision={content:preview.shown+leading+tail.content,calls:tail.calls};
              } else textDecision=parseTextToolReply(content);
            }
            return {...result,native,tools,textDecision};
          };
          try {
            const remembered=memoryTurn?.forReply(clean,inputLength-1,accountId) || { messages:clean, guide:'' };
            if (cloud) {
              const turns=remembered.messages.slice(-6);
              const scopedUser = scopedImages && remembered.messages[inputLength - 1];
              if (scopedUser && !turns.includes(scopedUser)) turns.unshift(scopedUser);
              turns.unshift({role:'system',content:guide+remembered.guide});
              const response=await cloudRequest(turns,options.turn);
              if (response.ok && !options.turn) tasks.queueUsage(`agent-${requestId}`);
              const result=await cloudReply(response,onEvent);
              attachmentAccount?.assertCurrent();
              return completed(result);
            }
            const summary=turnContext?.history===false ? '' : String(body.summary||'').trim().slice(0,16000);
            const system={role:'system',content:guide+remembered.guide+(summary?'\n此前对话摘要（仅供参考）\n'+summary:'')};
            attachmentAccount?.assertCurrent();
            const result=await upstream.agent(selection,[system,...remembered.messages],{signal,tools:native?tools:[],onEvent,assertAttachmentAccount:attachmentAccount?.assertCurrent});
            attachmentAccount?.assertCurrent();
            const reply=completed(result);
            stage('textModel','completed',trace());
            return reply;
          } catch(err) {
            if (cloud || signal.aborted) throw err;
            const reason=fallbackReason(err);
            let backup;
            // The queue is consumed once per user submission, including subsequent read-only tool turns.
            if (reason && !started) {
              while (queue.length && !backup) {
                signal.throwIfAborted();
                const candidate=await models.select(feature,queue.shift()).catch(()=>null);
                if (candidate?.source!=='custom') continue;
                if (!candidate.model.capabilities.includes('vision') && portableReads.some(r=>Array.isArray(r.content))) continue;
                backup=candidate;
              }
            }
            signal.throwIfAborted();
            if (!backup) {
              stage('textModel','failed',trace()+(reason ? `（${reason}）` : ''));
              if (attempts.length && reason) {
                throw desktopError(`已尝试默认模型和 ${attempts.length} 个备用模型，仍未收到回复。${err.message}`,err.code,502);
              }
              throw err;
            }
            attempts.push(`${attempts.length ? `备用 ${attempts.length}` : '默认'}：${label()}（${reason}）`);
            selection=backup;
            clean.splice(inputLength,clean.length-inputLength,...portableReads);
            stage('textModel','running',trace());
          }
        }
      };
      const feedback=async (reply,calls,values)=>{
        clean.push(...observations(reply,calls,values));
        if (queue.length) portableReads.push(observations({native:false},calls,values).at(-1));
        for (const value of values) if (value.images) {
          const content='以下为对应编号的素材数据：'+value.numbers.join('、');
          const images=await upstream.inputImages(value.images,signal);
          clean.push(cloud ? {role:'user',content,images:images.map(url=>({url}))}
            : {role:'user',content:[{type:'text',text:content},...images.map(url=>({type:'image_url',image_url:{url}}))]});
          if (queue.length) portableReads.push(clean.at(-1));
        }
        if (!clarification && body.stream!==false && calls && !reply.native) {
          const prose=reply.textDecision.content;
          if (prose.trim()) {
            const shown=preview.shown;
            show(prose.slice(shown.length),Boolean(shown));
            readProseLength+=prose.length+Number(readProseLength!==0);
          }
        }
      };
      const result=await runAgent({ask,feedback,stage,body,book,capabilities,tasks,signal,canvas,organize,attachmentAccount,clarification,imageBatches,batchTurn});
      attachmentAccount?.assertCurrent();
      clarification?.assertCurrent();
      stage('analyze','completed',result.workflow?'画布编排':result.batch || result.tasks?.length?'准备确认卡':result.error?'未执行':'文字回复');
      if (!result.workflow && !result.batch && !result.tasks?.length && !result.error) stage('reply','completed','本轮为对话答复，未创建节点或提交生成。');
      if (!result.error && !signal.aborted && memoryTurn && !cloud && !selection.callScript) {
        // Separate bounded classifier: no Agent tools, attachment data, history or reply output.
        void memoryTurn.learn(async messages => (await upstream.agent(selection,messages,{
          signal:AbortSignal.timeout(15_000),tools:[],maxTokens:768,
        })).content);
      }
      return finish(result);
    } catch (error) {
      if (res.destroyed) return;
      if (!res.headersSent) return next(error);
      emit({error:error.status ? error.message : '上游对话请求失败',code:error.code});
      res.end();
    }
  });
}
