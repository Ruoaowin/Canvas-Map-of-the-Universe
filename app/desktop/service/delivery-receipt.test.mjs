import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDeliveryReceipt, renderDeliveryReceipt } from './delivery-receipt.js'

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
