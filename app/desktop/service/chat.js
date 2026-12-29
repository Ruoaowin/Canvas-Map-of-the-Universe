import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopError } from './store.js';
import { videoAnalysisGuide,validateVideoAnswer } from './video-analysis-turn.mjs';
import { sourceBook, availableTools, agentGuide, runAgent } from './chat-agent.js';
import { chatExtension, professionalTurn } from './plugins/chat-context.mjs';
import { agentAccountChanged, resolveAgentAccount, resolveAgentTurnImages, verifyTurnOriginal } from './agent-image-context.js';
import { openMemoryTurn } from './memory-chat.js';
import { createTurnAssetResolver } from './turn-asset-resolver.js';
import { reconcileDelivery, renderDeliveryReceipt } from './delivery-receipt.js';
import { normalizeReasoningLevels } from '../../shared/reasoning-levels.js';
import { createTextToolScanner, parseTextToolReply } from './chat-tool-protocol.js';
import { createMediaTurn, localVideoRequested } from './media-agent/turn.mjs';

// Only display text and cost metadata are forwarded. The platform cannot supply local execution receipts.
async function cloudReply(response, onEvent) {
  if (!response.ok) {
    const error = await response.json().catch(()=>({}));
    throw desktopError(error.error || '平台对话请求失败', error.code || 'DESKTOP_PLATFORM_CHAT', response.status);
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const payload=await response.json();
    if (payload.error) throw desktopError(String(payload.error));
    const summary = payload._thinking?.text ?? payload.reasoning_summary ?? payload.thinking;
    if (typeof summary === 'string' && summary) onEvent({_thinking:{text:summary}});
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
    const summary = event._thinking?.text ?? event.reasoning_summary;
    if (typeof summary === 'string' && summary) onEvent({_thinking:{text:summary}});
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
  const data=values.map(({images,...value})=>value);
  if (reply?.native && (reply.toolCalls?.length || calls?.length)) {
    const protocol=calls?.every(call=>call?.call?.id) ? calls.map(call=>call.call) : reply.toolCalls || [];
    return [{role:'assistant',content:'',tool_calls:protocol},
      ...protocol.map((call,i)=>({role:'tool',name:call.function?.name || calls?.[i]?.name || '',tool_call_id:call.id,content:JSON.stringify({ok:true,...(typeof data[i]==='object' && data[i] ? data[i] : {result:data[i] ?? data[0]})})}))];
  }
  if (!calls) return [{role:'user',content:JSON.stringify({validation:data[0] ?? data})}];
  if (!reply.native) return [{role:'assistant',content:JSON.stringify({walangx:1,calls:calls.map(({name,args})=>({name,args}))})},
    {role:'user',content:JSON.stringify({observations:calls.map((c,i)=>({name:c.name,result:data[i]}))})}];
  return [{role:'assistant',content:'',tool_calls:calls.map(c=>c.call)},
    ...calls.map((c,i)=>({role:'tool',name:c.name,tool_call_id:c.call.id,content:JSON.stringify({ok:true,...(typeof data[i]==='object' && data[i] ? data[i] : {result:data[i]})})}))];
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

export function registerChat(app, { store, models, upstream, platform, tasks, assets, projects, plugins, memory, resolveMemoryAccount,
  imageBatches, selection: mediaSelection, awareness = null, materialCatalog = null, materialAnalysis = null, localPathMaterials = null, mediaDataDir = '', resolveAccount = resolveAgentAccount, resolveTurnImages = resolveAgentTurnImages }) {
  app.get('/api/chat/skills', (_req, res) => res.json({ ok: true, skills: [] }));
  app.get('/api/chat/config', (_req, res) => res.json({ ok: true }));
  app.post('/api/chat', async (req, res, next) => {
    const body=req.body || {};
    if (!Array.isArray(body.messages)) throw desktopError('请输入一条消息');
    const supplied=body.messages.filter(row=>['user','assistant'].includes(row?.role)).slice(-40);
    const last=supplied.findLast(row=>row.role==='user');
    if (!last) throw desktopError('请输入一条消息');
    const videoTurn=last.media?.kind==='video'&&!body.videoAnalysis&&!body.actionId;
    if(body.nativeVideoTurn&&!videoTurn)throw desktopError('未收到本轮视频附件，已停止发送纯文字请求。','DESKTOP_VIDEO_INPUT_MISSING');
    const layoutHint='\n长篇分析、对比、分镜等有重复字段时优先用紧凑 Markdown 表格（表头、分隔行、每行列数一致），概览用两列，分镜包含时间码列；表后只写新增结论，不重复逐行展开。用户指定格式优先。';
    const analysisGuide=videoTurn?videoAnalysisGuide(last.content):'';
    const videoGuide=analysisGuide?analysisGuide+layoutHint:'';
    const memoryArrival=body.creationMemory===true ? memory?.markArrival() : undefined;
    const memorySession=memoryArrival ? platform.captureMemorySession?.() : undefined;
    const messages=body.turnContext?.history===false ? [last] : supplied.slice(0,supplied.lastIndexOf(last)+1);
    let references=Array.isArray(last.images)?last.images:[];
    let scopedImages, attachmentAccount, material = null;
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
    let thinking='', lastSummaryTurn;
    function showSummary(value, turn) {
      if (typeof value !== 'string' || !value || thinking.length >= 16384) return;
      const prefix = thinking && lastSummaryTurn !== turn ? '\n\n' : '';
      const text = (prefix + value).slice(0,16384-thinking.length);
      lastSummaryTurn = turn;
      thinking += text;
      emit({_thinking:{text}});
    }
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
      if (body.stream===false) return res.json({ok:true,...result,...(thinking.trim()?{thinking}:{})});
      if (result.imageClarification || result.imageTerminal || result.workflow) emit({_agentImageState:result.imageClarification ? 'clarification' : 'terminal'});
      if (result.needsHumanAction) emit({_agentNeedsHumanAction:true});
      if (result.clarification) emit({_agentClarification:result.clarification});
      if(result.delivery)emit({_delivery:result.delivery});
      if(result.pluginJob)emit({_pluginJob:result.pluginJob});
      if (result.batch) emit({_agentBatch:result.batch});
      if (result.workflow) emit({_workflow:result.workflow,_workflowSources:result.sources});
      if (result.canvasModelChange) emit({_canvasModelChange:result.canvasModelChange});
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
      let batchTurn, collectionSnapshot;
      if (body.turnContext?.taskAttachments) {
        attachmentAccount = await resolveAccount(platform);
        scopedImages = await resolveTurnImages(req, body, {store, assets, projects, platform, attachmentAccount});
        attachmentAccount.assertCurrent();
        if (materialCatalog && scopedImages?.scope) {
          const allows=scopedImages.window?.allows;
          const collection = materialCatalog.ensure(scopedImages.scope, '工作素材', allows);
          collectionSnapshot = materialCatalog.sync(collection.id, scopedImages.scope, [...(scopedImages.references || []), ...(scopedImages.overflow || [])].map(input => input.assetId)).collection;
          const documents=localPathMaterials?.list(scopedImages.scope).filter(row=>row.kind==='file' && (!allows || allows(row.id))).map(row=>({id:row.id,name:row.name,mime:row.mime,size:row.size}))||[];
          material = { catalog:materialCatalog, analysis:materialAnalysis, reader:localPathMaterials, collectionId:collection.id, scope:scopedImages.scope, documents };
        }
        // The saved scoped binding is the only image source. Compacted, retried,
        // or bridged message payloads cannot smuggle older visual attachments.
        for (const row of messages) {
          delete row.images;
          delete row.imageMentions;
        }
        references = scopedImages.references;
        // Retain numbered slots for explicit restoration, but never transmit
        // inactive members to vision just because a saved binding mentioned them.
        const active = new Map(collectionSnapshot?.entries.filter(e=>e.active).map(e=>[e.assetId,e]));
        last.images = collectionSnapshot ? references.filter(ref=>active.has(ref.assetId)) : references;
        for (const ref of last.images) {
          const pinned=active.get(ref.assetId)?.originalSha256;
          if (pinned && pinned!==ref.expectedOriginalSha256) throw desktopError('原图版本已发生变化，请重新选择。','ASSET_CHANGED',409);
          if (assets.get(ref.assetId)?.localPath) await localPathMaterials.resolveForRead(ref.assetId,scopedImages.scope);
        }
      }
      const once=store.once('agent',requestId,requestId,()=>store.write('agent',requestId,{id:requestId}));
      if (!once.created) throw desktopError('此对话已提交','IDEMPOTENT_REQUEST_REUSED',409);
      if (imageBatches && attachmentAccount && !body.turnContext?.organize) {
        const {projectId:project, thread}=body.turnContext.taskAttachments;
        batchTurn=imageBatches.startTurn({project,session:body.sessionId,thread},scopedImages.taskId ?? null,attachmentAccount);
      }
      const feature=messages.some(row=>row.images?.length)?'vision':'agent';
      let selection=await models.select(feature,body.modelId);
      const selectedReasoning=typeof body.reasoningLevel==='string'?body.reasoningLevel.trim().toLowerCase():''
      const reasoningLevel=selectedReasoning&&selectedReasoning!=='auto'?selectedReasoning:''
      if(reasoningLevel&&(selection.source!=='custom'||!normalizeReasoningLevels(selection.model?.reasoningLevels,selection.model?.adapter).includes(reasoningLevel)))throw desktopError('当前模型不支持所选思考等级','DESKTOP_REASONING_LEVEL_UNAVAILABLE',400)
      const extension=chatExtension(plugins,body,requestId);
      const agentScope=extension&&body.creationMemory===true?await extension.memoryScope():'';
      const memoryTurn=await openMemoryTurn({memory,resolveMemoryAccount,body,last,arrival:memoryArrival,session:memorySession,agentScope});
      const cloud=selection.source==='platform';
      const accountId=cloud && (selection.accountId || (await platform.status()).account?.id);
      if (cloud && !accountId) throw desktopError('请先连接平台账号','PLATFORM_LOGIN_REQUIRED',401);
      if (cloud && attachmentAccount && accountId !== attachmentAccount.account) throw agentAccountChanged();
      // Default built-in agent: structured video analysis and creative work use real local evidence
      // and stay inside runAgent's read → review → validate loop. Generic legacy native-video
      // questions keep their existing direct route.
      let localVideoTurn = false, mediaTurn = null;
      let selectedCanvasVideo = null;
      const selectedVideoContext = Array.isArray(body.turnContext?.videos) ? body.turnContext.videos : Array.isArray(body.assistantContext?.videos) ? body.assistantContext.videos : [];
      if (!videoTurn && !last.media && !body.pluginContext && body.assistantContext?.canvasWorkflow === true && selectedVideoContext.length) {
        const valid = selectedVideoContext
          .filter(v => typeof v?.assetId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(v.assetId))
          .map(v => ({ v, record: assets.get(v.assetId) }))
          .filter(({ record }) => String(record?.mime || '').startsWith('video/'));
        if (valid.length === 1) selectedCanvasVideo = { assetId: valid[0].v.assetId, name: valid[0].record.name || valid[0].v.name || '画布视频' };
      }
      const localVideoSource = !selection.callScript && localVideoRequested(last.content)
        ? (videoTurn ? last.media : selectedCanvasVideo ? { assetId: selectedCanvasVideo.assetId } : null)
        : null;
      if (localVideoSource) {
        localVideoTurn = true;
        signal.throwIfAborted();
        stage('input','running',videoTurn ? '读取本轮视频附件' : '读取选中的画布视频');
        let media;
        try {
          media = await upstream.readMedia(localVideoSource, signal, 'video');
        } catch (error) {
          stage('input','failed',error?.message || '视频读取失败');
          throw error;
        }
        if (!String(media?.mime || '').startsWith('video/') || !media?.bytes?.length) throw desktopError('本轮附件不是可读取的视频文件。','DESKTOP_VIDEO_INPUT_INVALID',422);
        if (media.bytes.length > 64 * 1024 * 1024) throw desktopError('视频分析附件超过 64 MB 本地上限，请压缩或裁剪后重试。','DESKTOP_MEDIA_INPUT_LIMIT',413);
        stage('input','completed',`${videoTurn ? '已读取本轮视频附件' : '已读取选中的画布视频'} ${(media.bytes.length / 1024 / 1024).toFixed(2)} MB`);
        stage('analyze','running','本地实测：解码抽帧与起音周期');
        const visionCapable = Array.isArray(selection.model?.capabilities) && selection.model.capabilities.includes('vision');
        mediaTurn = createMediaTurn({
          bytes: media.bytes, filename: media.name || selectedCanvasVideo?.name || last.media?.name || '本轮视频.mp4', mime: media.mime,
          dataDir: mediaDataDir || join(tmpdir(), 'walangx-media-agent'), request: String(last.content || ''),
          keepOutro: /保留(?:片尾|尾页|品牌)|包含(?:片尾|尾页)|keep\s*outro/i.test(String(last.content || '')),
          visionCapable,
        });
        try {
          await mediaTurn.prepare(signal);
          const measured = mediaTurn.analysis;
          stage('analyze','completed',`本地实测完成：${measured.source.actualType}，约 ${measured.rhythm?.effectiveDurationS ?? measured.media?.durationS ?? ''} s；${measured.audio?.present ? `起音候选 ${measured.audio.tempo?.bpmEstimate ?? '空'}` : '无音轨，BPM 为空'}`);
        } catch (error) {
          stage('analyze','failed',error?.message || '本地媒体分析失败');
          throw desktopError(error?.message || '本地媒体分析失败', error?.code || 'DESKTOP_MEDIA_ANALYSIS_FAILED', error?.status || 422);
        }
      }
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
        const videos=row===last&&videoTurn&&!localVideoTurn?await upstream.inputVideos([row.media],signal):[];
        if(row===last&&videoTurn&&!localVideoTurn&&(!videos?.[0]?.url||!videos[0].url.startsWith('data:video/')))throw desktopError('视频数据读取失败，已停止提交。','DESKTOP_VIDEO_INPUT_MISSING');
        if (!row.images?.length&&!videos.length) return {role:row.role,content};
        if (row.images?.length&&!selection.model.capabilities.includes('vision')) throw desktopError('当前模型不支持图片输入');
        const urls=row.images?.length?await upstream.inputImages(row.images,signal):[];
        return {role:row.role,content:[{type:'text',text:content},...urls.map(url=>({type:'image_url',image_url:{url}})),...videos.map(video=>({type:'video_url',video_url:{url:video.url}}))]};
      }));
      if (scopedImages) stage('input','completed',last.images.length ? `${last.images.length} 张已核验原图` : '没有图片输入');
      const { turnContext, previousImageTaskId, branchProjectId, creationMemory: _creationMemory, pluginContext, nativeVideoTurn, ...platformBody }=body;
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
      if(extension&&(last.media||body.videoAnalysis||body.actionId))throw desktopError('专业会话不支持直接复用普通创作任务。','SCOPE_DENIED',403);
      if(videoGuide && !localVideoTurn){
        // Keep the actual media in this single turn. Generic plan/tool rounds can
        // discard it, misinterpret “脚本” as a missing document or create a task.
        const current=clean[messages.indexOf(last)];
        if(!current||(!cloud&&selection.callScript))throw desktopError('当前脚本渠道未验证原生视频透传，请选择支持视频理解的直连模型。','DESKTOP_VIDEO_INPUT_UNSUPPORTED');
        stage('input','completed','已读取本轮视频附件');
        stage('analyze','running','按时间顺序分析视频画面与脚本');
        const turns=[{role:'system',content:videoGuide},current];
        const answer=cloud?await cloudReply(await cloudRequest(turns),()=>{}):await upstream.agent(selection,turns,{signal,tools:[],reasoningLevel,onEvent:e=>{if(e._videoRead)stage('analyze','running',e._videoRead.kind==='video_metadata_call'?'正在读取视频信息':`按模型请求读取 ${e._videoRead.start}–${e._videoRead.end} 秒`)},assertAttachmentAccount:attachmentAccount?.assertCurrent});
        tasks.queueUsage(`agent-${requestId}`);
        const content=validateVideoAnswer(answer?.content);
        stage('analyze','completed','已返回视频分析');
        return finish({content,tasks:[],...(answer.videoRead?{videoRead:answer.videoRead,usage:answer.usage}:{})});
      }
      if (cloud && (last.media || body.videoAnalysis || body.actionId)) {
        const response=await cloudRequest(clean);
        res.status(response.status);
        res.set('Content-Type',response.headers.get('content-type') || 'application/json');
        if (response.ok) tasks.queueUsage(`agent-${requestId}`);
        if (response.body) await pipeline(Readable.fromWeb(response.body),res);
        else res.end();
        return;
      }
      if (body.videoAnalysis) throw desktopError('当前自有对话模板支持文字、图片与原生视频输入');
      const canvas=body.assistantContext?.canvasWorkflow===true;
      const organize=canvas && turnContext?.organize===true;
      const book=sourceBook(body,references,{tasks,assets,store,scopedImages,collection:collectionSnapshot});
      if(materialCatalog&&material?.collectionId&&scopedImages?.scope){
        material.resolver=createTurnAssetResolver({catalog:materialCatalog,collectionId:material.collectionId,scope:material.scope,assets,book,signal,
          assertCurrent:attachmentAccount.assertCurrent,
          verifyOriginal:input=>verifyTurnOriginal(input,{assets,upstream,localPathMaterials,scope:material.scope,signal})});
      }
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
      let modelRequestSequence=0;
      const factualReview=Boolean(body.turnContext?.taskAttachments && !organize);
      const ask=async options=>{
        let started=false;
        while (true) {
          const requestStartedAt=Date.now();
          signal.throwIfAborted();
          const review=options.review;
          const native=!review && !cloud && selection.model.tools===true && !selection.callScript;
          const vision=review ? false : cloud ? feature==='vision' : selection.model.capabilities.includes('vision');
          const available=review ? [] : availableTools({...options,vision,selection:mediaSelection,awareness,material,mediaTurn});
          const catalog=extension&&!review?await extension.catalog():null;
          const {tools,guide}=catalog?professionalTurn(catalog,native,available):{tools:available,guide:review?'':agentGuide({...options,tools:available,native,selection:mediaSelection,awareness,material,mediaTurn})};
          // Native text may be a preamble to a contradictory tool call. Only the
          // text protocol has a shared scanner for safe incremental display.
          const scanner=body.stream!==false && !native && !review && !factualReview && !extension ? createTextToolScanner() : null;
          preview={shown:''};
          let leading='', deltaText='',firstEventMs=null;
          const onEvent=event=>{
            attachmentAccount?.assertCurrent();
            firstEventMs??=Date.now()-requestStartedAt;
            started=true;
            if (event._cost) emit({_cost:event._cost});
            if (review || signal.aborted) return;
            if (event._thinking) showSummary(event._thinking.text, options.turn);
            if (!scanner || typeof event.content!=='string') return;
            deltaText+=event.content;
            const part=scanner.push(event.content);
            if (!preview.shown && !part.trim()) { leading+=part; return; }
            const text=leading+part;
            leading='';
            if (text) { show(text,Boolean(preview.shown)); preview.shown+=text; }
          };
          const completed=result=>{
            emit({_usage:{...result.usage,requestId:`${requestId}:model:${++modelRequestSequence}`,model:String(label()),startedAt:requestStartedAt,elapsedMs:Math.max(0,Date.now()-requestStartedAt),
              firstEventMs,contextRole:review?'review':'conversation',contextInputTokens:result.usage?.contextInputTokens??result.usage?.inputTokens}});
            const content=String(result.content || '');
            if (preview.shown && content!==deltaText) {
              throw desktopError('上游结束快照与已显示的回复冲突，未执行工具。','CUSTOM_API_STREAM_INVALID',502);
            }
            let textDecision;
            if (review) textDecision={content,calls:[]};
            else if (!native) {
              if (scanner && content===deltaText) {
                const tail=scanner.finish();
                textDecision={content:preview.shown+leading+tail.content,calls:tail.calls};
              } else textDecision=parseTextToolReply(content);
            }
            return {...result,native,tools,textDecision};
          };
          try {
            if (review) {
              const evidence=JSON.stringify(review.evidence);
              const turns=[{role:'system',content:review.system},{role:'user',content:evidence}];
              if (cloud) {
                const response=await cloudRequest(turns,options.turn || 'review');
                const result=await cloudReply(response,onEvent);
                attachmentAccount?.assertCurrent();
                return completed(result);
              }
              const result=await upstream.agent(selection,turns,{signal,tools:[],onEvent,assertAttachmentAccount:attachmentAccount?.assertCurrent});
              attachmentAccount?.assertCurrent();
              return completed(result);
            }
            const remembered=memoryTurn?.forReply(clean,inputLength-1,accountId) || { messages:clean, guide:'' };
            const summary=turnContext?.history===false ? '' : String(body.summary||'').trim().slice(0,16000);
            const systemText=guide+remembered.guide+(summary?'\n此前对话摘要（仅供参考）\n'+summary:'')+(/分析|对比|脚本|分镜|清单|排期|比较|汇总/.test(last.content)?layoutHint:'');
            if (cloud) {
              // Both transports receive the same budgeted dialogue, current
              // task state, source catalogue and summary. Tool receipts stay in
              // their original order; do not cut by a fixed message count.
              const turns=[{role:'system',content:systemText},...remembered.messages];
              const scopedUser = scopedImages && remembered.messages[inputLength - 1];
              if (scopedUser && !turns.includes(scopedUser)) turns.splice(1,0,scopedUser);
              const response=await cloudRequest(turns,options.turn);
              if (response.ok && !options.turn) tasks.queueUsage(`agent-${requestId}`);
              const result=await cloudReply(response,onEvent);
              attachmentAccount?.assertCurrent();
              return completed(result);
            }
            const system={role:'system',content:systemText};
            attachmentAccount?.assertCurrent();
            const result=await upstream.agent(selection,[system,...remembered.messages],{signal,tools:native?tools:[],onEvent,requestSummary:true,assertAttachmentAccount:attachmentAccount?.assertCurrent,reasoningLevel});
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
        const visual=[];
        for (const value of values) if (value.images) {
          const content='以下为对应编号的素材数据：'+value.numbers.join('、');
          const images=await upstream.inputImages(value.images,signal);
          visual.push(cloud ? {role:'user',content,images:images.map(url=>({url}))}
            : {role:'user',content:[{type:'text',text:content},...images.map(url=>({type:'image_url',image_url:{url}}))]});
        }
        attachmentAccount?.assertCurrent();
        clean.push(...observations(reply,calls,values),...visual);
        if (queue.length) portableReads.push(observations({native:false},calls,values).at(-1),...visual);
        // A later fact verdict may discard the entire preamble or replace it
        // with a correction. Do not stream or subtract a prefix before then.
        if (!factualReview && body.stream!==false && calls && !reply.native) {
          const prose=reply.textDecision.content;
          if (prose.trim()) {
            const shown=preview.shown;
            show(prose.slice(shown.length),Boolean(shown));
            readProseLength+=prose.length+Number(readProseLength!==0);
          }
        }
      };
      const resolvePendingPlan=scopedImages && imageBatches && !organize ? async()=>{
        const pending=await imageBatches.pendingForScope(scopedImages.scope);
        if (!pending || (scopedImages.window && !scopedImages.window.batches.has(pending.batchProposalId))) return null;
        if (pending.items?.some(item=>item.bindings?.some(b=>!book.canAccess(b.assetId)))) return null;
        return pending;
      } : null;
      body.deliveryContext={requestRef:requestId,revision:Math.max(1,Number(body.goalRevision)||1)};
      const result=await runAgent({ask,feedback,stage,body,book,capabilities,tasks,signal,canvas,organize,attachmentAccount,imageBatches,batchTurn,selection:mediaSelection,awareness,material,mediaTurn,resolvePendingPlan,invokePlugin:extension?.invoke,trace:event=>emit({_toolTrace:event})});
      attachmentAccount?.assertCurrent();
      const replay=result.restoreRef;
      if(replay){
        if(result.restoreType==='plan'){
          if(!scopedImages?.window?.batches.has(replay))throw desktopError('批次不属于当前对话');
          const record=store.read('imageBatch',replay);
          if(!record || record.items.some(item=>item.bindings?.some(b=>!book.canAccess(b.assetId))))throw desktopError('批次含本轮排除的素材');
          result.batch=await imageBatches.status(replay,scopedImages.scope);
        }else{
          const original=tasks.get(replay);
          if(!scopedImages?.window?.tasks.has(replay) || !original?.delivery || original.attachmentAccount!==attachmentAccount.account)throw desktopError('缺少可核实的原任务关联');
          result.tasks=[...scopedImages.window.tasks].map(id=>tasks.get(id)).filter(t=>t?.delivery?.requestRef===original.delivery.requestRef && t.delivery.revision===original.delivery.revision && t.attachmentAccount===attachmentAccount.account && t.chatSession===body.sessionId);
          if(result.tasks.some(t=>t.references?.some(r=>r.assetId&&!book.canAccess(r.assetId))))throw desktopError('原任务包含已排除素材');
          result.tasks=result.tasks.map(t=>tasks.view(t));
        }
      }
      if(result.tasks?.length || result.batch || result.unverifiedDelivery){
        const rows=result.batch ? result.batch.items.flatMap(item=>{
          const task=tasks.get(item.taskId);
          return task ? [{...task,status:item.status}] : [];
        }) : result.tasks;
        const link=rows[0]?.delivery;
        const context=link ? {requestRef:link.requestRef,revision:link.revision} : body.deliveryContext;
        result.delivery=await reconcileDelivery(context,rows,{assets,upstream,signal});
        if(replay || result.unverifiedDelivery)result.content=renderDeliveryReceipt(result.delivery);
        if(replay && !result.batch){
          const verified=new Set(result.delivery.verifiedOutputs.map(o=>o.assetId));
          result.tasks=result.tasks.map(t=>({...t,outputs:t.outputs.filter(o=>verified.has(o.assetId||o.id))}));
        }
        attachmentAccount?.assertCurrent();
      }
      stage('analyze','completed',result.workflow?'画布编排':result.batch || result.tasks?.length?'准备确认卡':result.error?'未执行':'文字回复');
      if (result.pluginJob) stage('reply','completed','插件作业已受理，请在对应节点检查状态。');
      else if (!result.workflow && !result.batch && !result.tasks?.length && !result.error) stage('reply','completed','本轮为对话答复，未创建节点或提交生成。');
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
