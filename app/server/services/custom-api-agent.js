import crypto from 'node:crypto';
import { customApiEndpointPath, joinCustomApiUrl } from '../../shared/user-custom-api.js';
import { customApiRequest, customApiUpstreamError } from './custom-api-http.js';
import { customApiError } from './user-custom-api-service.js';

const toolDefinitions = [
  { name: 'generate_image', description: '准备用户明确要求的图片生成或编辑任务，返回待确认卡片；不直接生成。', parameters: { type: 'object', properties: { prompt: { type: 'string' }, ratio: { type: 'string' }, resolution: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 4 } }, required: ['prompt'] } },
  { name: 'generate_video', description: '准备用户明确要求的视频生成任务，返回待确认卡片；不直接生成。', parameters: { type: 'object', properties: { prompt: { type: 'string' }, ratio: { type: 'string' }, resolution: { type: 'string' }, duration: { type: 'integer' } }, required: ['prompt'] } },
];
function blocks(content) { return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []; }
function textOf(content) { return blocks(content).filter(part => part.type === 'text' || part.type === 'input_text' || part.type === 'output_text').map(part => part.text || '').join(''); }
function anthropicContent(content) {
  return blocks(content).flatMap(part => {
    if (part.type === 'text') return [{ type: 'text', text: part.text || '' }];
    const url = part.image_url?.url;
    if (!url) return [];
    const data = url.match(/^data:([^;]+);base64,(.+)$/s);
    return [{ type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } }];
  });
}
function geminiParts(content) {
  return blocks(content).flatMap(part => {
    if (part.type === 'text') return [{ text: part.text || '' }];
    if (part.type === 'video_url' && part.video_url?.url) {
      const data = part.video_url.url.match(/^data:([^;]+);base64,(.+)$/s);
      return data ? [{ inlineData: { mimeType: data[1], data: data[2] } }] : [];
    }
    const url = part.image_url?.url; if (!url) return [];
    const data = url.match(/^data:([^;]+);base64,(.+)$/s);
    return [data ? { inlineData: { mimeType: data[1], data: data[2] } } : { fileData: { mimeType: 'image/jpeg', fileUri: url } }];
  });
}

export function buildCustomAgentRequest(config, apiKey, messages, { stream = true, tools = toolDefinitions, messagesMaxTokens = 8192, requestSummary = false, reasoningLevel = '' } = {}) {
  const model = config.agent.model;
  const url = joinCustomApiUrl(config.baseUrl, customApiEndpointPath(config, 'agent'), { model });
  const headers = { 'Content-Type': 'application/json' };
  const system = messages.filter(message => message.role === 'system').map(message => textOf(message.content)).join('\n\n');
  const turns = messages.filter(message => message.role !== 'system');
  let body;
  if (config.protocol === 'anthropic') {
    headers['x-api-key'] = apiKey; headers['anthropic-version'] = '2023-06-01';
    body = { model, system, max_tokens: messagesMaxTokens, stream, messages: turns.map(message => {
      if (message.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: textOf(message.content) }] };
      const content = anthropicContent(message.content);
      for (const call of message.tool_calls || []) content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments || '{}') });
      return { role: message.role === 'assistant' ? 'assistant' : 'user', content };
    }), tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) };
  } else if (config.protocol === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
    body = { systemInstruction: { parts: [{ text: system }] }, contents: turns.map(message => {
      if (message.role === 'tool') return { role: 'user', parts: [{ functionResponse: { name: message.name, response: JSON.parse(textOf(message.content) || '{}') } }] };
      const parts = geminiParts(message.content);
      for (const call of message.tool_calls || []) parts.push({ functionCall: { name: call.function.name, args: JSON.parse(call.function.arguments || '{}') }, ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}) });
      return { role: message.role === 'assistant' ? 'model' : 'user', parts };
    }), generationConfig: { maxOutputTokens: 8192 }, tools: [{ functionDeclarations: tools }] };
  } else {
    headers.Authorization = 'Bearer ' + apiKey;
    if (config.agent.endpointMode === 'responses') {
      const input = turns.flatMap(message => {
        if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: textOf(message.content) }];
        const entries = [];
        if (textOf(message.content) || blocks(message.content).some(part => part.image_url || part.video_url)) entries.push({ role: message.role, content: blocks(message.content).flatMap(part => part.image_url ? [{ type: 'input_image', image_url: part.image_url.url }] : part.video_url?.url ? [{ type: 'input_video', video_url: part.video_url.url }] : [{ type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text || '' }]) });
        for (const call of message.tool_calls || []) entries.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
        return entries;
      });
      body = { model, instructions: system, input, max_output_tokens: 8192, stream, tools: tools.map(tool => ({ type: 'function', ...tool, strict: false })) };
    } else body = { model, messages, max_tokens: 8192, stream, tools: tools.map(tool => ({ type: 'function', function: tool })) };
  }
  // Request only the provider's optional display summary. Do not change the
  // reasoning budget/effort, or send Responses parameters to Chat Completions.
  if (requestSummary && config.protocol === 'openai' && config.agent.endpointMode === 'responses') {
    body.reasoning = { summary: 'auto' };
  } else if (requestSummary && config.protocol === 'gemini' && config.agent.endpointMode === 'generate_content') {
    body.generationConfig.thinkingConfig = { includeThoughts: true };
  }
  // Apply an explicitly selected level only to the matching provider protocol.
  // "auto" is omitted by the caller and keeps provider defaults untouched.
  if (reasoningLevel && reasoningLevel !== 'auto') {
    if (config.protocol === 'openai' && config.agent.endpointMode === 'responses') {
      body.reasoning = { ...(body.reasoning || {}), effort: reasoningLevel === 'off' ? 'none' : reasoningLevel === 'minimal' ? 'minimal' : reasoningLevel === 'max' ? 'high' : reasoningLevel };
    } else if (config.protocol === 'openai') {
      body.reasoning_effort = reasoningLevel === 'off' ? 'none' : reasoningLevel === 'max' || reasoningLevel === 'minimal' ? (reasoningLevel === 'max' ? 'high' : 'low') : reasoningLevel;
    } else if (config.protocol === 'gemini' && config.agent.endpointMode === 'generate_content') {
      const thinkingConfig = { ...(body.generationConfig.thinkingConfig || {}) };
      if (reasoningLevel === 'off') { delete thinkingConfig.thinkingLevel; thinkingConfig.thinkingBudget = 0; }
      else { delete thinkingConfig.thinkingBudget; thinkingConfig.thinkingLevel = ['minimal','low','medium','high','xhigh','max'].includes(reasoningLevel) ? reasoningLevel.toUpperCase() : 'HIGH'; }
      body.generationConfig.thinkingConfig = thinkingConfig;
    } else if (config.protocol === 'anthropic') {
      if (reasoningLevel === 'off') delete body.thinking;
      else {
        const budgets = { minimal:1024, low:1024, medium:4096, high:8192, xhigh:12288, max:16000 };
        const budget_tokens = Math.min(budgets[reasoningLevel] || 4096, Math.max(1024, messagesMaxTokens - 1024));
        body.max_tokens = Math.max(Number(body.max_tokens) || messagesMaxTokens, budget_tokens + 1024);
        body.thinking = { type:'enabled', budget_tokens };
      }
    }
  }
  return { url: config.protocol === 'gemini' && stream ? url.replace(':generateContent', ':streamGenerateContent') + '?alt=sse' : url, headers, body };
}

export function createCustomAgentCollector(protocol, endpointMode, onEvent = () => {}, { completedReply = false } = {}) {
  const calls = new Map(); let content = ''; let ended = false;
  let usage;
  const number = value => Number.isFinite(Number(value)) ? Number(value) : undefined;
  const mergeUsage = raw => {
    if (!raw || typeof raw !== 'object') return;
    const input=number(raw.prompt_tokens??raw.input_tokens??raw.promptTokenCount??raw.inputTokens);
    const output=number(raw.completion_tokens??raw.output_tokens??raw.candidatesTokenCount??raw.outputTokens);
    const cached=number(raw.prompt_tokens_details?.cached_tokens??raw.input_tokens_details?.cached_tokens??raw.cache_read_input_tokens??raw.cachedContentTokenCount??raw.cacheReadInputTokens);
    const cacheMiss=number(raw.cache_creation_input_tokens??raw.cacheCreationInputTokens);
    const total=number(raw.total_tokens??raw.totalTokenCount??raw.totalTokens);
    const next={...(usage||{}),...(input!==undefined?{inputTokens:input}:{}) ,...(output!==undefined?{outputTokens:output}:{}) ,...(cached!==undefined?{cachedInputTokens:cached}:{}) ,...(cacheMiss!==undefined?{cacheCreationInputTokens:cacheMiss}:{}) ,...(total!==undefined?{totalTokens:total}:{})};
    if(next.inputTokens!==undefined)next.contextInputTokens=next.inputTokens+(protocol==='anthropic'?(next.cachedInputTokens||0)+(next.cacheCreationInputTokens||0):0);
    if(Object.keys(next).length)usage=next;
  };
  const emitText = text => { if (text) { content += text; onEvent({ content: text }); } };
  // The provider's display channel is separate from assistant text and calls.
  // Some endpoints repeat streamed text in a terminal snapshot. Only emit the
  // new suffix, independently for each Responses summary part.
  const summaries = new Map();
  let summaryLength = 0;
  function displaySummary(value, key = 'chat', snapshot = false) {
    if (typeof value !== 'string' || !value || summaryLength >= 16384) return;
    const previous = summaries.get(key) || '';
    if (snapshot && !value.startsWith(previous)) return;
    const suffix = value.slice(snapshot ? previous.length : 0);
    if (!suffix) return;
    const separator = !previous && summaries.size ? '\n\n' : '';
    const text = (separator + suffix).slice(0, 16384 - summaryLength);
    summaryLength += text.length;
    summaries.set(key, previous + text.slice(separator.length));
    onEvent({ _thinking: { text } });
  }
  function responseSummary(item, outputIndex) {
    if (item?.type !== 'reasoning' || !Array.isArray(item.summary)) return;
    item.summary.forEach((part, i) => {
      if (part?.type === 'summary_text') displaySummary(part.text, `${outputIndex}:${i}`, true);
    });
  }
  function call(index, values = {}, append = false) {
    const old = calls.get(index) || { id: '', name: '', arguments: '' };
    calls.set(index, { ...old, ...values, arguments: append ? old.arguments + (values.arguments || '') : values.arguments ?? old.arguments });
  }
  function event(payload) {
    if(protocol==='anthropic')mergeUsage(payload.message?.usage||payload.usage);
    else if(protocol==='gemini')mergeUsage(payload.usageMetadata);
    else mergeUsage(payload.usage);
    if (payload.type === 'message_stop' || payload.type === 'response.completed' || payload.candidates?.[0]?.finishReason || payload.choices?.[0]?.finish_reason) ended = true;
    if (payload.error || payload.type === 'error' || payload.type === 'response.failed') throw customApiError('上游返回请求失败，请检查模型与接口配置', 'CUSTOM_API_STREAM_FAILED', 502);
    const stopReason=payload.choices?.[0]?.finish_reason || payload.candidates?.[0]?.finishReason || payload.delta?.stop_reason || payload.stop_reason;
    if (completedReply && (payload.type==='response.incomplete' || payload.status==='incomplete' ||
        ['length','content_filter','MAX_TOKENS','SAFETY','RECITATION','max_tokens','refusal'].includes(stopReason))) {
      throw customApiError('上游回复未完整结束，未执行工具。','CUSTOM_API_STREAM_INTERRUPTED',502);
    }
    if (protocol === 'anthropic') {
      if (payload.type === 'content_block_start' && payload.content_block?.type === 'tool_use') call(payload.index, { id: payload.content_block.id, name: payload.content_block.name, arguments: Object.keys(payload.content_block.input || {}).length ? JSON.stringify(payload.content_block.input) : '' });
      if (payload.delta?.type === 'text_delta') emitText(payload.delta.text);
      if (payload.delta?.type === 'thinking_delta') displaySummary(payload.delta.thinking, payload.index ?? 0);
      if (payload.delta?.type === 'input_json_delta') call(payload.index, { arguments: payload.delta.partial_json }, true);
      if (Array.isArray(payload.content)) payload.content.forEach((part, index) => {
        if (part.type === 'text') emitText(part.text);
        if (part.type === 'thinking') displaySummary(part.thinking, index, true);
        if (part.type === 'tool_use') call(part.id, { id: part.id, name: part.name, arguments: JSON.stringify(part.input || {}) });
      });
    } else if (protocol === 'gemini') {
      for (const part of payload.candidates?.[0]?.content?.parts || []) { if (part.thought) displaySummary(part.text); else if (part.text) emitText(part.text); if (part.functionCall) call(calls.size, { id: 'gemini_' + crypto.randomUUID(), name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}), thoughtSignature: part.thoughtSignature }); }
    } else if (endpointMode === 'responses') {
      const outputIndex = payload.output_index ?? 0;
      const key = `${outputIndex}:${payload.summary_index ?? 0}`;
      if (payload.type === 'response.reasoning_summary_text.delta') displaySummary(payload.delta, key);
      if (payload.type === 'response.reasoning_summary_text.done') displaySummary(payload.text, key, true);
      if (payload.type === 'response.reasoning_summary_part.done' && payload.part?.type === 'summary_text') displaySummary(payload.part.text, key, true);
      if (payload.type === 'response.output_item.done') responseSummary(payload.item, outputIndex);
      const output = payload.type === 'response.completed' ? payload.response?.output : payload.output;
      if (Array.isArray(output)) output.forEach(responseSummary);
      if (payload.type === 'response.output_text.delta') emitText(payload.delta);
      if (payload.type === 'response.output_item.added' && payload.item?.type === 'function_call') call(payload.output_index, { id: payload.item.call_id, name: payload.item.name, arguments: payload.item.arguments || '' });
      if (payload.type === 'response.function_call_arguments.delta') call(payload.output_index, { arguments: payload.delta }, true);
      if (payload.type === 'response.output_item.done' && payload.item?.type === 'function_call') call(payload.output_index, { id: payload.item.call_id, name: payload.item.name, arguments: payload.item.arguments || '' });
      if ((!payload.type || payload.type === 'response') && payload.output) for (const item of payload.output) { if (item.type === 'function_call') call(item.call_id, { id: item.call_id, name: item.name, arguments: item.arguments }); for (const part of item.content || []) if (part.type === 'output_text') emitText(part.text); }
    } else {
      const choice=payload.choices?.[0];
      const message=choice?.message;
      const delta=choice?.delta || message || {};
      const text=typeof delta.content==='string' ? delta.content : textOf(delta.content);
      if (completedReply && message && !choice.delta && choice.finish_reason) {
        // A terminal message is a full snapshot, not another delta. Use its
        // explicit fields once, without appending them to already accumulated data.
        if (typeof message.content==='string' || Array.isArray(message.content)) {
          // The completed snapshot is authoritative. Append only its extension;
          // the desktop text consumer checks that already displayed text agrees.
          if (text.startsWith(content)) emitText(text.slice(content.length));
          else content=text;
        }
        if (Array.isArray(message.tool_calls)) calls.clear();
      } else emitText(text);
      const snapshot = Boolean(message && !choice.delta);
      if (typeof delta.reasoning_summary === 'string') {
        displaySummary(delta.reasoning_summary, 'chat', snapshot);
      } else if (Array.isArray(delta.reasoning_details)) {
        for (const part of delta.reasoning_details) {
          if (part?.type === 'reasoning.summary') displaySummary(part.summary, `summary:${part.index ?? 0}`, snapshot);
        }
      }
      for (const item of delta.tool_calls || []) call(item.index ?? item.id ?? calls.size, { ...(item.id ? { id: item.id } : {}), ...(item.function?.name ? { name: item.function.name } : {}), arguments: item.function?.arguments || '' }, true);
    }
  }
  function result() { return { content, toolCalls: [...calls.values()].filter(item => item.name).map(item => ({ id: item.id || 'tool_' + crypto.randomUUID(), type: 'function', ...(item.thoughtSignature ? { thoughtSignature: item.thoughtSignature } : {}), function: { name: item.name, arguments: item.arguments || '{}' } })),...(usage?{usage}:{}) }; }
  return { event, result, ended: () => ended, completedReply };
}

export async function readCustomAgentResponse(response, collector, signal) {
  if (!response.ok) {
    // 把上游错误体的一小段带进提示，才能分辨是协议不兼容还是模型名不对。
    let diagnostic = '';
    try { diagnostic = (await response.text()).slice(0, 2048); } catch { /* 读不到就只报状态码 */ }
    throw customApiUpstreamError(response.status, diagnostic);
  }
  if (!String(response.headers.get('content-type')).includes('text/event-stream')) { collector.event(await response.json()); return collector.result(); }
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let bytes = 0; let done = false;
  try {
    while (true) {
      if (signal?.aborted) throw customApiError('请求已停止', 'ABORT_ERR');
      const chunk = await reader.read(); if (chunk.done) break;
      bytes += chunk.value.length; if (bytes > 16 * 1024 * 1024) throw customApiError('上游响应过大', 'CUSTOM_API_RESPONSE_TOO_LARGE');
      buffer += decoder.decode(chunk.value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data === '[DONE]') {
          if (collector.completedReply) return collector.result();
          done = true;
          continue;
        }
        // A desktop reply is dispatched only once. Ignore late content and calls
        // after the provider commits it, while leaving other consumers unchanged.
        if (!data || (collector.completedReply && collector.ended())) continue;
        let payload; try { payload = JSON.parse(data); } catch { throw customApiError('上游流格式错误', 'CUSTOM_API_STREAM_INVALID', 502); }
        collector.event(payload);
      }
    }
    if (buffer.trim() || (!done && !collector.ended())) throw customApiError('上游流未完整结束，请重试', 'CUSTOM_API_STREAM_INTERRUPTED', 502);
    return collector.result();
  } finally { await reader.cancel().catch(() => {}); }
}

export async function runCustomApiAgent({ service, snapshot, messages, onEvent, signal, requestImpl = customApiRequest, imageUrls = [], editSelection = null }) {
  const history = [...messages];
  for (let round = 0; round < 6; round++) {
    const spec = buildCustomAgentRequest(snapshot.config, service.credential(snapshot), history);
    const response = await requestImpl(spec.url, { method: 'POST', headers: spec.headers, body: JSON.stringify(spec.body), signal });
    const collector = createCustomAgentCollector(snapshot.config.protocol, snapshot.config.agent.endpointMode, onEvent);
    const result = await readCustomAgentResponse(response, collector, signal);
    if (!result.toolCalls.length) return result;
    if (result.toolCalls.length > 4) throw customApiError('一次最多准备四个任务，请拆分请求', 'CUSTOM_API_TOOL_LIMIT');
    history.push({ role: 'assistant', content: result.content, tool_calls: result.toolCalls });
    for (const call of result.toolCalls) {
      let output;
      try {
        const kind = call.function.name === 'generate_image' ? 'image' : call.function.name === 'generate_video' ? 'video' : '';
        if (!kind) throw customApiError('该工具不可用');
        const parameters = JSON.parse(call.function.arguments);
        const draft = service.createDraft(snapshot.ownerUserId, snapshot.sessionId, kind, { ...parameters, imageUrls, editSelection, ...(kind === 'video' ? { ratio: parameters.ratio || '16:9', resolution: parameters.resolution || '720p' } : {}) }, snapshot);
        const task = service.publicTask(draft); onEvent({ _customApiTask: task });
        output = { taskId: task.id, status: 'confirmation_required', message: '已生成待确认卡，等待用户确认后调用自己的上游服务。' };
      } catch (error) { output = { error: error.code || 'CUSTOM_API_TOOL_ERROR', message: error.message }; }
      history.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: JSON.stringify(output) });
    }
  }
  throw customApiError('工具调用次数已达到上限，请继续发送消息', 'CUSTOM_API_TOOL_LIMIT');
}
