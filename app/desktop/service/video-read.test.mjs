import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runVideoRead,usesVideoRead} from './video-read.mjs'
import sharp from 'sharp'
const clip=process.env.WALANGX_TEST_VIDEO
const run=send=>runVideoRead({model:'gpt-6.3-astra',messages:[{role:'user',content:[{type:'text',text:'分析脚本'},{type:'video_url',video_url:{url:'data:video/mp4;base64,'+readFileSync(clip).toString('base64')}}]}],send})
const meta={type:'video_metadata_call',execution:'client',call_id:'m',video_id:'clip'}
const read={type:'video_read_call',call_id:'v',video_id:'clip',start_seconds:1,end_seconds:5,modalities:['frames','audio'],frames:{fps:2,size:{width:320,height:180}},status:'completed'}
const result=output=>Response.json({status:'completed',output})
test('only Astra takes the dedicated tool path',()=>{assert(usesVideoRead('gpt-6.3-astra'));assert(!usesVideoRead('gpt-6.3-astra-other'))})
test('Responses SSE + JSON: metadata, actual video range, audio and final text',{skip:!clip},async()=>{
 let turns=0
 const answer=await run(async raw=>{
   const body=JSON.parse(raw),last=body.input.at(-1);turns++
   assert.equal(body.store,false);assert.deepEqual(body.tools,[{type:'video_read',execution:'client'}])
   if(turns===1){assert.equal(last.content[1].type,'input_video_reference');return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[meta]}})+'\n\n')}
   if(turns===2){assert.equal(last.call_id,'m');assert.equal(last.output.source_fps,24);assert(last.output.has_audio);return result([{type:'reasoning',encrypted_content:'opaque'},read])}
   assert.equal(body.input.at(-3).encrypted_content,'opaque');assert.equal(last.call_id,'v');assert.equal(last.status,'completed');assert.equal(last.output.audio.start_seconds,1);assert(last.output.audio.audio_url.startsWith('data:audio/wav;base64,'))
   assert.deepEqual(last.output.frames.map(f=>f.timestamp_seconds),[1,1.5,2,2.5,3,3.5,4,4.5]);
   for(const [index,x,color] of [[0,50,0],[3,160,0],[7,225,1]]){
     const image=await sharp(Buffer.from(last.output.frames[index].image_url.split(',')[1],'base64')).raw().toBuffer({resolveWithObject:true});assert.equal(image.info.width,320);assert(image.data[(90*320+x)*3+color]>200)
   }
   return result([{type:'message',content:[{type:'output_text',text:'ok'}]}])
 });assert.equal(answer.videoRead.rounds,3);assert.equal(answer.videoRead.frames,8)
})
test('unknown reference, replay, missing evidence, excessive range and upstream failure stop',{skip:!clip},async()=>{
 for(const call of [{...meta,video_id:'other'},meta,{...read,end_seconds:200},{type:'message',content:[]}]){
   let n=0;await assert.rejects(run(async()=>{n++;return result([call])}));assert(n<=2)
 }
 await assert.rejects(run(async()=>new Response('data: {"type":"response.failed","response":{"error":{"message":"unsupported video_read"}}}\n\n')),/video_read/)
})
