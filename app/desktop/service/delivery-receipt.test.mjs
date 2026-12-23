import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDeliveryReceipt, renderDeliveryReceipt } from './delivery-receipt.js'
import {runAgent,sourceBook} from './chat-agent.js'

test('empty targets and missing tasks never produce a successful receipt',()=>{
  for(const targets of [[],[{id:'a',expected:0}],[{id:'a',expected:7}]]){
    const r=buildDeliveryReceipt({requestRef:'current',targets})
    assert.equal(r.executionState,'no_verified_delivery');assert.notEqual(r.displayState,'displayed')
    assert.doesNotMatch(renderDeliveryReceipt(r),/已展示|已找到/)
  }
  const task={id:'task',delivery:{requestRef:'req',revision:1,targetRef:'a'},status:'confirmation_required'}
  assert.equal(buildDeliveryReceipt({requestRef:'req',targets:[{id:'a',expected:1}],tasks:[task]}).executionState,'pending')
})

test('neither an accepted answer nor reviewer edits can invent seven results',async()=>{
  const body={messages:[{role:'user',content:'怎么只生成了文字，我需要图片'}],turnContext:{taskAttachments:{}}}
  const book=sourceBook(body,[],{store:{},assets:{},tasks:{}})
  for(const verdict of ['accept','revise']){
    const text='7 张图片任务实际已经生成完成，成图编号为 13–19。'
    const result=await runAgent({body,book,signal:new AbortController().signal,stage(){},ask:async({review})=>review?{content:JSON.stringify({verdict,correction:text})}:{native:true,content:text,tools:[]}})
    assert.equal(result.unverifiedDelivery,true);assert.doesNotMatch(result.content,/13|19|生成完成/)
  }
})

test('delivery reconciliation is scoped by request and target, deduplicates outputs and never counts old or extra candidates',async()=>{
  const tasks=[
    {id:'old',requestRef:'old-request',targetRef:'a',status:'completed',outputs:[{id:'old1'},{id:'old2'}]},
    {id:'a',requestRef:'req',targetRef:'a',status:'completed',outputs:[{id:'a1'},{id:'a1'},{id:'extra'},{id:'bad'}]},
    {id:'b',requestRef:'req',targetRef:'b',status:'processing',outputs:[]},
  ]
  const r=await buildDeliveryReceipt({requestRef:'req',targets:[{id:'a',expected:1},{id:'b',expected:1},{id:'c',expected:1}],tasks,available:id=>id.id!=='bad',displayed:[]})
  assert.equal(r.expected,3);assert.equal(r.verifiedOutputs.length,1);assert.equal(r.verifiedOutputs[0].taskRef,'a');assert.equal(r.executionState,'running')
  assert.deepEqual(r.missingTargets.map(x=>[x.targetRef,x.state]),[['b','running'],['c','unlinked']]);assert.match(renderDeliveryReceipt(r),/仍在进行/)
  const shown=await buildDeliveryReceipt({requestRef:'req',targets:[{id:'a',expected:1}],tasks,displayed:['a1']});assert.equal(shown.displayState,'displayed');assert.match(renderDeliveryReceipt(shown),/已找到本次生成的 1 张图片/)
})

test('missing, failed and unreadable outputs are reported separately without auto retrying',async()=>{
  const tasks=[{id:'a',requestRef:'req',targetRef:'a',status:'completed',outputs:[{id:'x'}]},{id:'b',requestRef:'req',targetRef:'b',status:'failed',outputs:[]}]
  const r=await buildDeliveryReceipt({requestRef:'req',targets:[{id:'a',expected:2},{id:'b',expected:1}],tasks,available:()=>false})
  assert.equal(r.verifiedOutputs.length,0);assert.equal(r.executionState,'partial');assert.equal(r.errorCode,'TASK_FAILED');assert.deepEqual(r.missingTargets.map(x=>[x.targetRef,x.missing,x.state]),[['a',2,'missing'],['b',1,'failed']]);assert.doesNotMatch(renderDeliveryReceipt(r),/已找到本次生成/)
})
