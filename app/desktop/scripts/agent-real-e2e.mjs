#!/usr/bin/env node
// Explicitly opt-in, billable real-provider smoke test. Normal test suites never
// import or execute this script. It uses an isolated data directory and never
// reads or changes the installed workbench's credentials or conversations.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { startDesktopService } from '../service/index.mjs';

if (process.env.WALANGX_REAL_E2E !== '1') {
  process.stdout.write(JSON.stringify({ status:'skipped', reason:'Set WALANGX_REAL_E2E=1 and explicit real endpoint/model/key variables to authorize billable requests.', required:['WALANGX_REAL_BASE_URL','WALANGX_REAL_KEY','WALANGX_REAL_AGENT_MODEL','WALANGX_REAL_IMAGE_MODEL'] },null,2)+'\n');
  process.exit(0);
}
const config={baseUrl:process.env.WALANGX_REAL_BASE_URL||'',key:process.env.WALANGX_REAL_KEY||'',agent:process.env.WALANGX_REAL_AGENT_MODEL||'',image:process.env.WALANGX_REAL_IMAGE_MODEL||'',visual:process.env.WALANGX_REAL_VISUAL_REVIEW==='1',timeout:Number(process.env.WALANGX_REAL_E2E_TIMEOUT_MS||300000)};
if(!/^https:\/\//.test(config.baseUrl)||!config.key||!config.agent||!config.image) throw Error('真实 E2E 配置不完整；未发送任何请求。');
const dataDir=await mkdtemp(join(tmpdir(),'walangx-real-e2e-')), token=randomBytes(32).toString('hex');
const report={kind:'real-provider-e2e',startedAt:new Date().toISOString(),model:{agent:config.agent,image:config.image},stages:{},programReceipt:{status:'not-run'},visualContentReview:{status:config.visual?'not-run':'disabled',note:'视觉评审与程序回执分开；回执足额不代表画面符合意图。'}};
let service;
const binding={references:[],continued:false,taskId:'real-e2e-root',scope:{account:'',project:'real-e2e-project',session:'real-e2e-session',thread:''}};
try {
  service=await startDesktopService({dataDir,sessionToken:token,sealSecret:randomBytes(32).toString('hex'),openSecret:randomBytes(32).toString('hex'),recordCreativeTask:()=>{},agentImageContracts:{resolveAgentAccount:async()=>({account:'',assertCurrent(){}}),resolveAgentTurnImages:async()=>binding},platform:{status:async()=>({connected:false,account:null}),captureAttachmentAccount:async()=>({account:'',assertCurrent(){}}),request(){throw Error('Unexpected platform request');}}});
  const req=async(path,body,method=body===undefined?'GET':'POST')=>{const response=await fetch(service.origin+path,{method,headers:{'x-walangx-desktop-session':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const text=await response.text();let payload;try{payload=JSON.parse(text)}catch{payload=text}if(!response.ok)throw Object.assign(Error(typeof payload==='object'?payload.error||JSON.stringify(payload):String(payload).slice(0,300)),{status:response.status});return payload};
  await req('/api/desktop/connections/real-e2e',{baseUrl:config.baseUrl,key:config.key,protocol:'openai',models:[{id:'e2e-agent',model:config.agent,adapter:'chat_completions',capabilities:['agent','vision'],tools:true},{id:'e2e-image',model:config.image,adapter:'openai-images',capabilities:['text-to-image','image-to-image']}]},'PUT');
  for(const feature of ['agent','vision','text-to-image','image-to-image']){const modelId=feature.includes('image')?'e2e-image':'e2e-agent',candidate={source:'custom',modelId};await req('/api/desktop/routes/'+feature,{candidates:[candidate],default:candidate},'PUT');}
  const red=await sharp({create:{width:64,height:64,channels:3,background:{r:225,g:48,b:48}}}).png().toBuffer(),blue=await sharp({create:{width:64,height:64,channels:3,background:{r:40,g:95,b:225}}}).png().toBuffer();
  const uploaded=(await req('/api/canvas/images',{images:[{name:'reference-red.png',mime:'image/png',base64:red.toString('base64')},{name:'reference-blue.png',mime:'image/png',base64:blue.toString('base64')}]})).items;
  binding.references=uploaded.map(item=>({assetId:item.id,expectedOriginalSha256:item.sha256}));
  // Inject only the verified-attachment transport boundary; planning, semantic
  // audits, task persistence, submission and receipt acceptance all run normally.
  const scope={project:binding.scope.project,session:binding.scope.session,thread:''},turnContext={projectId:scope.project,taskAttachments:{projectId:scope.project,thread:'',messageId:'server-verified-turn'}};
  const prompt='请观察这两张参考图中的红、蓝两个对象。用 plan_media_tasks 为它们各准备一个独立的白底图标式成品，保持各自主色，不要添加文字。先给出待确认计划，不要在我确认前声称已经生成。';
  const first=await req('/api/chat',{stream:false,sessionId:scope.session,idempotencyKey:randomUUID(),turnContext,messages:[{role:'user',content:prompt}]});
  report.stages.realPlanning={gotPlan:Boolean(first.batch?.batchProposalId),planItems:first.batch?.items?.map(item=>({title:item.title,prompt:item.prompt,count:item.count}))||[],visibleText:first.content||'',correctionObserved:/复核未通过|修正|补全|校验|无效/.test(String(first.content||''))};
  if(!first.batch?.batchProposalId) throw Object.assign(Error('真实模型未生成可确认计划；这是理解/规划失败，不进入成图。'),{stage:'planning'});
  const batch=first.batch,base='/api/desktop/image-batches/'+encodeURIComponent(batch.batchProposalId),query=new URLSearchParams(scope);await req(base+'/confirm',scope,'POST');
  const until=Date.now()+config.timeout;let final;
  while(Date.now()<until){final=(await req(base+'?'+query)).batch;if(['completed','partial','failed'].includes(final.status)&&final.acceptance?.status==='ready')break;await new Promise(resolve=>setTimeout(resolve,1000));}
  if(!final?.acceptance||final.acceptance.status!=='ready')throw Object.assign(Error('真实成图在超时内未取得程序回执验收。'),{stage:'execution'});
  const artifactChecks=[];for(const item of final.items)for(const output of item.outputs||[]){const response=await fetch(service.origin+'/api/canvas/images/'+encodeURIComponent(output.id),{headers:{'x-walangx-desktop-session':token}});const bytes=Buffer.from(await response.arrayBuffer());artifactChecks.push({taskId:item.taskId,assetId:output.id,http:response.status,mime:response.headers.get('content-type'),bytes:bytes.length,ok:response.ok&&bytes.length>0});}
  report.stages.realGeneration={batchStatus:final.status,completedTasks:final.completed,fulfilledTasks:final.fulfilled,expectedOutputs:final.expectedOutputs,returnedOutputs:final.returnedOutputs,failedTasks:final.failed,autoRetries:final.autoRetries?.length||0};
  report.programReceipt={status:final.acceptance.verdict==='complete'&&artifactChecks.every(item=>item.ok)?'passed':'failed',source:final.acceptance.source,verdict:final.acceptance.verdict,summary:final.acceptance.summary,counts:final.acceptance.counts,artifacts:artifactChecks};
  if(config.visual&&artifactChecks.length){
    try {
      const checks=[];for(const item of final.items)for(const output of item.outputs||[]){const response=await fetch(service.origin+'/api/canvas/images/'+encodeURIComponent(output.id),{headers:{'x-walangx-desktop-session':token}});const bytes=Buffer.from(await response.arrayBuffer());const dataUrl=`data:${response.headers.get('content-type')||'image/png'};base64,${bytes.toString('base64')}`;const task=batch.items.find(row=>row.taskId===item.taskId);const judged=await req('/api/chat',{stream:false,sessionId:'real-e2e-visual-'+randomUUID().slice(0,8),idempotencyKey:randomUUID(),messages:[{role:'user',content:[{type:'text',text:'你是独立视觉验收员。只输出 JSON：{"meets":true或false,"reason":"简短理由"}。判断图片是否大体满足以下任务，不依据文件名或回执推断。任务：'+task.prompt},{type:'image_url',image_url:{url:dataUrl}}]}]});checks.push({taskId:item.taskId,assetId:output.id,response:judged.content,status:'needs-review'});}report.visualContentReview={status:'reviewed-by-model-needs-human-policy',note:'这里是真实视觉模型的辅助判断，不等同于程序回执，也不改变 pass/fail 计数。',checks};
    }catch(error){report.visualContentReview={status:'inconclusive',reason:String(error.message).slice(0,300)};}
  }
  report.status=report.programReceipt.status==='passed'?'program-receipt-passed':'failed';report.finishedAt=new Date().toISOString();
} catch(error) {
  report.status='failed';report.error={stage:error.stage||'setup',message:String(error.message).replaceAll(config.key,'[redacted]').slice(0,600)};report.finishedAt=new Date().toISOString();process.exitCode=1;
} finally {
  try{await service?.close();}catch{}
  await rm(dataDir,{recursive:true,force:true}).catch(()=>{});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
}
