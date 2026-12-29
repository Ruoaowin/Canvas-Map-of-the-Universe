import { customApiEndpointPath, joinCustomApiUrl } from '../../shared/user-custom-api.js';
import { videoDeclaration } from '../../shared/video-model-declarations.js';
import { geminiImageBackground, geminiSvgLayering, GEMINI_LAYERED_SVG_HINT, imageBackgroundMode, resolveImageOutputFields, withPromptHints } from '../../shared/image-output-fields.js';
import { customApiRequest, customApiUpstreamError } from './custom-api-http.js';
import { customApiError } from './user-custom-api-service.js';
export const customMediaHeaders = (config, key, gemini = false) => gemini ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key };
function dimensions(ratio, resolution) {
  const [w,h] = String(ratio).split(':').map(Number), edge = {'1K':1024,'2K':2048,'4K':4096,'720p':1280,'1080p':1920}[resolution];
  if (!w || !h || w/h > 4 || h/w > 4 || !edge) throw customApiError('不支持的比例或分辨率');
  return `${Math.round(edge*(w>=h?1:w/h))}x${Math.round(edge*(h>=w?1:h/w))}`;
}
function imageBlob(url) {
  const match=String(url).match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) throw customApiError('参考图必须先上传');
  return new Blob([Buffer.from(match[2],'base64')],{type:match[1]});
}
export function buildCustomMediaRequest(task, key, hosted = null) {
  const config=task.snapshot.config, binding=config[task.kind], p=task.parameters, edit=task.kind==='image'&&p.imageUrls.length>0;
  if (p.editSelection) throw customApiError('此模板不支持局部选区，请使用整图编辑或切回官方','CUSTOM_API_SELECTION_UNSUPPORTED');
  const url=joinCustomApiUrl(config.baseUrl,customApiEndpointPath(config,task.kind,edit?'edit':''),{model:binding.model});
  const headers=customMediaHeaders(config,key,binding.endpointMode==='gemini-image'); let body;
  if (task.kind==='image') {
    if (binding.endpointMode==='openai-chat') {
      // Chat image bridges have no standard background parameter. Preserve the original draft.
      const hints = imageBackgroundMode(binding.endpointMode, binding.model) === 'prompt'
        ? resolveImageOutputFields('gemini-images', { background: p.background }).promptHints : [];
      const content = [{ type: 'text', text: withPromptHints(task.prompt, hints) }, ...p.imageUrls.map(url => ({ type: 'image_url', image_url: { url } }))];
      body = { model: binding.model, messages: [{ role: 'user', content }], stream: false, aspect_ratio: p.ratio, resolution: p.resolution, n: p.count };
    } else if (binding.endpointMode==='gemini-image') {
      if (p.count!==1) throw customApiError('Gemini 图片模板每次生成一张，请把数量改为 1');
      const layered = geminiSvgLayering(binding.model, p.acceptSvg);
      if (layered && !['1K', '2K', '4K'].includes(p.resolution)) throw customApiError('Banana 3 分层 SVG 请使用 1K、2K 或 4K。');
      const imageConfig = {
        ...(p.ratio !== 'auto' ? { aspectRatio: p.ratio } : {}), imageSize: p.resolution,
        ...(layered ? { task: 'SVG_LAYERING' } : geminiImageBackground(binding.model, p.background)),
      };
      const hints = layered ? [GEMINI_LAYERED_SVG_HINT, ...(p.background === 'transparent' ? ['图案外和图层间的镂空保持透明。'] : [])] : [];
      const parts = [{ text: withPromptHints(task.prompt, hints) }, ...p.imageUrls.map((url, i) => {
        // Only the desktop image host supplies validated file links. Regular inputs remain inline.
        if (hosted?.[i]?.url === url) return { fileData: { fileUri: url, mimeType: hosted[i].mime } };
        const m = url.match(/^data:([^;]+);base64,(.+)$/s);
        if (!m) throw customApiError('参考图必须先上传');
        return { inlineData: { mimeType: m[1], data: m[2] } };
      })];
      body = { contents: [{ role: 'user', parts }], generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'], imageConfig, ...(layered ? { thinkingConfig: { thinkingLevel: 'HIGH' } } : {}),
      } };
    } else if (edit&&binding.endpointMode==='openai-images') {
      body=new FormData(); body.set('model',binding.model);body.set('prompt',task.prompt);body.set('n',String(p.count));body.set('size',dimensions(p.ratio,p.resolution));
      p.imageUrls.forEach((url,i)=>body.append('image[]',imageBlob(url),`reference-${i}.png`));
    } else body={model:binding.model,prompt:task.prompt,n:p.count,size:dimensions(p.ratio,p.resolution),...(binding.endpointMode==='custom'?{aspect_ratio:p.ratio,resolution:p.resolution,images:p.imageUrls}:{})};
  } else if (binding.endpointMode==='openai-videos') {
    const declared=videoDeclaration(binding.model)?.spec;
    let size={'16:9':'1280x720','9:16':'720x1280'}[p.ratio];
    if(declared){
      if(!declared.ratios.includes(p.ratio)||!declared.resolutions.includes(p.resolution)||!Number.isInteger(p.duration)||p.duration<declared.duration.min||p.duration>declared.duration.max)throw customApiError('当前视频模型不支持该时长、画幅或分辨率');
      const short={'480p':480,'720p':720,'1080p':1080,'2K':1440}[p.resolution];
      const [w,h]=p.ratio.split(':').map(Number);
      const even=n=>Math.round(n/2)*2;
      size=p.ratio==='adaptive'?'auto':`${even(short*w/Math.min(w,h))}x${even(short*h/Math.min(w,h))}`;
    }else if (!size||p.resolution!=='720p'||![4,8,12].includes(p.duration)) throw customApiError('OpenAI Videos 模板支持 16:9/9:16、720p、4/8/12 秒，其他格式请改用自定义模板');
    if(p.imageUrls.length>1)throw customApiError('此视频模板只接受一张参考图');
    body=new FormData();body.set('model',binding.model);body.set('prompt',task.prompt);body.set('size',size);body.set('seconds',String(p.duration));
    if(declared){body.set('resolution',p.resolution);body.set('aspect_ratio',p.ratio==='adaptive'?'auto':p.ratio)}
    if(p.imageUrls[0])body.set('input_reference',imageBlob(p.imageUrls[0]),'reference.png');
  } else body={model:binding.model,prompt:task.prompt,aspect_ratio:p.ratio,resolution:p.resolution,duration:p.duration,...(p.imageUrls.length===1?{image:p.imageUrls[0]}:p.imageUrls.length?{images:p.imageUrls}:{})};
  if(!(body instanceof FormData))headers['Content-Type']='application/json';
  return {url,headers,body:body instanceof FormData?body:JSON.stringify(body)};
}
// Keep a single result when a channel supplies two representations of the same image.
export function imageReturnSource(item, transport = 'auto') {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  const inline = item.inlineData || item.inline_data;
  const file = item.fileData || item.file_data;
  const links = [item.originalUrl, item.url, item.publicUrl, item.image_url?.url, item.image_url, file?.fileUri, file?.file_uri];
  const link = links.find(value => typeof value === 'string' && value.trim() && !value.startsWith('data:'));
  const encoded = [item.b64_json, item.base64, item.image_base64, inline?.data, ...links.filter(value => typeof value === 'string' && value.startsWith('data:'))]
    .find(value => typeof value === 'string' && value.trim());
  if (!encoded || (link && transport !== 'base64')) return link || '';
  if (encoded.startsWith('data:')) return encoded;
  const mime = String(inline?.mimeType || inline?.mime_type || item.mimeType || item.mime_type || item.mime || 'image/png').split(';', 1)[0].trim();
  return `data:${mime};base64,${encoded}`;
}

export function parseCustomMediaResult(data,kind,{ svg = false, transport = 'auto' } = {}) {
  const payload=data.data&&!Array.isArray(data.data)?data.data:data;
  if(data.error||payload.error||['failed','error','cancelled'].includes(payload.status))throw customApiError('上游生成失败，请检查提示词或模型','CUSTOM_API_GENERATION_FAILED',502);
  if(kind==='video') {
    const id=payload.id||payload.request_id||payload.task_id||payload.taskId, url=payload.video?.url||(Array.isArray(payload.data)?payload.data.find(x=>x?.url)?.url:'')||payload.url||payload.video_url||payload.videoUrl||payload.result?.url||payload.output?.url;
    return {upstreamTaskId:id?String(id):'',status:url||['completed','succeeded','finished','success','done','complete','succeed','ok'].includes(payload.status)?'completed':'processing',urls:url?[url]:[],progress:Math.max(0,Math.min(100,Number(payload.progress)||0))};
  }
  const urls=[];
  const addSvg = text => {
    if (!svg || typeof text !== 'string' || text.length > 8 * 1024 * 1024) return false;
    const begin = text.search(/<svg[\s>]/);
    const end = text.indexOf('</svg>', begin);
    if (begin < 0 || end < 0) return false;
    const source = text.slice(begin, end + 6);
    urls.push('data:image/svg+xml;base64,' + Buffer.from(source).toString('base64'));
    return true;
  };
  const addText = text => {
    if (typeof text !== 'string' || addSvg(text)) return;
    for (const match of text.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+|data:image\/[^\s)]+)\)/g)) urls.push(match[1]);
    if (/^(https:\/\/|data:image\/)/.test(text.trim())) urls.push(text.trim());
  };
  const addImage = item => {
    if (addSvg(typeof item === 'string' ? item : item?.svg)) return;
    const source = imageReturnSource(item, transport);
    if (source) urls.push(source);
  };
  for (const item of (Array.isArray(data.data) ? data.data : payload.images || [])) addImage(item);
  addImage(payload);
  const content = payload.choices?.[0]?.message?.content;
  if (Array.isArray(content)) for (const part of content) { addImage(part); addText(part.text); }
  else addText(content);
  for (const candidate of payload.candidates || []) {
    const parts = candidate.content?.parts || [];
    if (svg) addText(parts.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join(''));
    for (const part of parts) if (!part.thought) addImage(part);
  }
  if(!urls.length)throw customApiError('上游没有返回图片，请检查图片模型和接口模板','CUSTOM_API_IMAGE_MISSING',502);
  if (transport !== 'auto') {
    const preferred = url => Number(url.startsWith('data:') === (transport === 'base64'));
    urls.sort((a, b) => preferred(b) - preferred(a));
  }
  return {status:'completed',urls:urls.slice(0,4)};
}
export async function limitedResponse(response,maxBytes=64*1024*1024) {
  if(!response.ok) {
    const reader=response.body?.getReader(); let diagnostic='';
    if(reader) try { while(diagnostic.length<8192){const part=await reader.read();if(part.done)break;diagnostic+=new TextDecoder().decode(part.value).slice(0,8192-diagnostic.length);} } finally { await reader.cancel().catch(()=>{}); }
    throw customApiUpstreamError(response.status,diagnostic);
  }
  const reader=response.body.getReader(),chunks=[];let size=0;
  try {while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>maxBytes)throw customApiError('上游结果超过存储限制');chunks.push(Buffer.from(part.value));}}
  finally{await reader.cancel().catch(()=>{});}return Buffer.concat(chunks);
}
export function createCustomApiMediaService({service,saveAsset,requestImpl=customApiRequest,maxConcurrency=()=>3}) {
  const running=new Map();
  const update=(task,fields)=>service.saveTask({...task,...fields,updatedAt:new Date().toISOString()});
  async function persist(task,urls) {
    const outputs=[];
    for(const url of urls) {
      let buffer,mime;const data=String(url).match(/^data:([^;]+);base64,(.+)$/s);
      if(data){mime=data[1];buffer=Buffer.from(data[2],'base64');if(buffer.length>64*1024*1024)throw customApiError('上游结果过大');}
      else {
        const target=new URL(url,task.snapshot.config.baseUrl),ownHost=target.origin===new URL(task.snapshot.config.baseUrl).origin;
        const response=await requestImpl(target.href,{headers:ownHost?customMediaHeaders(task.snapshot.config,service.credential(task.snapshot)):{},signal:AbortSignal.timeout(90000)});
        mime=response.headers.get('content-type')?.split(';')[0];buffer=await limitedResponse(response);
      }
      if(!mime||!(task.kind==='video'?/^video\//:/^image\//).test(mime))throw customApiError('上游媒体格式不正确');
      outputs.push(await saveAsset({userId:task.ownerUserId,base64:buffer.toString('base64'),mime,name:task.kind==='video'?'custom-video.mp4':'custom-image.png',source:'generate',kind:task.kind}));
    }
    return outputs;
  }
  async function finishVideo(task) {
    const config=task.snapshot.config,contentPath=customApiEndpointPath(config,'video','content');
    if(!contentPath)throw customApiError('请配置视频下载接口或让查询返回视频 URL');
    const url=joinCustomApiUrl(config.baseUrl,contentPath,{task_id:task.upstreamTaskId,model:config.video.model});
    return update(task,{status:'completed',outputs:await persist(task,[url])});
  }
  async function execute(task) {
    try {
      let requestTask = task;
      const binding = task.snapshot.config[task.kind];
      if (['openai-images','gemini-image','openai-videos'].includes(binding.endpointMode) && task.parameters.imageUrls.length) {
        const refs = [];
        for (const url of task.parameters.imageUrls) {
          if (url.startsWith('data:image/')) { refs.push(url); continue; }
          const response = await requestImpl(url,{signal:AbortSignal.timeout(30000)});
          const mime = response.headers.get('content-type')?.split(';')[0];
          if (!/^image\//.test(mime||'')) throw customApiError('参考图片不可读取');
          refs.push('data:'+mime+';base64,'+(await limitedResponse(response,24*1024*1024)).toString('base64'));
        }
        requestTask = {...task,parameters:{...task.parameters,imageUrls:refs}};
      }
      const spec=buildCustomMediaRequest(requestTask,service.credential(task.snapshot));
      const response=await requestImpl(spec.url,{...spec,method:'POST',signal:AbortSignal.timeout(300000)});
      const result=parseCustomMediaResult(JSON.parse((await limitedResponse(response)).toString('utf8')),task.kind);
      if(task.kind==='video'&&!result.upstreamTaskId&&!result.urls.length)throw customApiError('上游未返回视频任务编号');
      task=update(task,{upstreamTaskId:result.upstreamTaskId||'',status:'processing',progress:result.progress||0});
      if(result.urls.length)task=update(task,{status:'completed',outputs:await persist(task,result.urls)});
      else if(result.status==='completed')task=await finishVideo(task);
    }catch(error){task=update(task,{status:'failed',error:{code:error.code||'CUSTOM_API_GENERATION_FAILED',message:String(error.code||'').startsWith('CUSTOM_API_')?error.message:'上游响应格式或存储异常，请检查模板'}});}
    finally{service.pruneCredentials(task.ownerUserId);}return service.publicTask(task);
  }
  function track(task,promise){running.set(task.id,promise);promise.then(()=>running.delete(task.id),()=>running.delete(task.id));return promise;}
  function confirm(id,taskId) {
    let task=service.task(id,taskId);if(task.status!=='confirmation_required')return service.publicTask(task);
    service.requireAccess(id);
    if(service.listTasks(id).filter(t=>['submitting','processing'].includes(t.status)).length>=Math.max(0,maxConcurrency(id)))throw customApiError('已达到任务并发上限，请稍后确认','CUSTOM_API_CONCURRENCY_LIMIT',429);
    if (task.parameters.editSelection) throw customApiError('此模板不支持局部选区，请使用整图编辑或切回官方','CUSTOM_API_SELECTION_UNSUPPORTED');
    task=update(task,{status:'submitting'});track(task,execute(task));return service.publicTask(task);
  }
  async function refresh(id,taskId) {
    let task=service.task(id,taskId);if(running.has(taskId)||!['processing','submitting'].includes(task.status))return service.publicTask(task);
    if(!task.upstreamTaskId){task=update(task,{status:'failed',error:{code:'CUSTOM_API_SUBMIT_INTERRUPTED',message:'提交连接中断，请先在上游核对是否已生成，再创建新任务'}});service.pruneCredentials(id);return service.publicTask(task);}
    const operation=(async()=>{
      try {
        const config=task.snapshot.config,url=joinCustomApiUrl(config.baseUrl,customApiEndpointPath(config,'video','status'),{task_id:task.upstreamTaskId,model:config.video.model});
        const response=await requestImpl(url,{headers:customMediaHeaders(config,service.credential(task.snapshot)),signal:AbortSignal.timeout(30000)});
        const result=parseCustomMediaResult(JSON.parse((await limitedResponse(response,8*1024*1024)).toString()),'video');
        if(result.urls.length)task=update(task,{status:'completed',outputs:await persist(task,result.urls)});
        else if(result.status==='completed')task=await finishVideo(task);
        else task=update(task,{progress:result.progress,pollError:''});
      }catch(error){if(error.code==='CUSTOM_API_GENERATION_FAILED')task=update(task,{status:'failed',error:{code:error.code,message:error.message}});else task=update(task,{pollError:error.code?error.message:'暂时未取回结果，可稍后刷新'});}
      service.pruneCredentials(id);return service.publicTask(task);
    })();return track(task,operation);
  }
  function cancel(id,taskId){const task=service.task(id,taskId);if(task.status!=='confirmation_required')throw customApiError('任务已提交，请在上游服务管理');const result=update(task,{status:'cancelled'});service.pruneCredentials(id);return service.publicTask(result);}
  return {confirm,refresh,cancel,wait:taskId=>running.get(taskId)};
}
