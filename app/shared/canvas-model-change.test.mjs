import test from 'node:test'
import assert from 'node:assert/strict'
import { computeCanvasModelChange } from './canvas-model-change.js'

const base=Array.from({length:10},(_,i)=>({id:`wf_task${i+1}`,groupId:'wf',workflowKind:'image_prompt',title:`目标${i+1}`,promptText:`保留提示词${i+1}`,modelId:'old',ratio:'1:1',resolution:'2K',_taskId:'done',url:'old-result'}))
base.push({id:'wf_ref',groupId:'wf',workflowKind:'image_input',assetId:'origin',url:'origin-url'},{id:'wf_out1',groupId:'wf',workflowKind:'image_output',assetId:'old-result',url:'generated',status:'completed',_taskId:'done'})
const links=base.filter(n=>n.workflowKind==='image_prompt').flatMap((n,i)=>[{id:`a${i}`,from:'wf_ref',to:n.id,kind:'ref',role:'reference_image'},{id:`b${i}`,from:n.id,to:'wf_out1',kind:'result-output'}])
const model={id:'nano-3',label:'nano-banana-3',capabilities:['image-to-image'],limits:{ratios:['1:1'],resolutions:['2K'],counts:{min:1,max:1}}}

test('copy only switches selected nodes and subsequent updates never touch the copy',()=>{
  const args={nodes:base,links,workflowRef:'wf',targetModel:model,changeId:'c'}
  const copy=computeCanvasModelChange({...args,mode:'copy',nodeRefs:['wf_task3']})
  assert.deepEqual(copy.addedNodes.filter(n=>n.modelId===model.id).map(n=>n.id),[copy.idMap.wf_task3])
  const updated=computeCanvasModelChange({...args,nodes:copy.updatedNodes,links:copy.updatedLinks})
  assert.equal(updated.updatedNodeIds.length,10);assert.deepEqual(updated.updatedNodes.slice(base.length),copy.addedNodes)
  assert.throws(()=>computeCanvasModelChange({...args,nodes:base.map(n=>({...n,loading:true}))}),{code:'CANVAS_WORKFLOW_RUNNING'})
  assert.throws(()=>computeCanvasModelChange({...args,targetModel:{...model,capabilities:['text-to-image']}}),{code:'CANVAS_MODEL_INCOMPATIBLE'})
})

test('update changes only target prompt model fields and keeps layout, prompts, references, parameters and links',()=>{
  const before=JSON.stringify({base,links}),result=computeCanvasModelChange({nodes:base,links,workflowRef:'wf',revision:4,expectedRevision:4,targetModel:model,mode:'update',changeId:'c1'})
  assert.equal(result.changed,true);assert.equal(JSON.stringify({base,links}),before);assert.equal(result.updatedLinks.filter(x=>x.id.startsWith('b')).length,10)
  for(const [i,node] of result.updatedNodes.entries()){
    if(base[i].workflowKind==='image_prompt')assert.equal(node.modelId,'nano-3')
    else assert.deepEqual(node,base[i])
    if(base[i].workflowKind!=='image_prompt')assert.equal(node.modelId,base[i].modelId)
  }
  assert.equal(result.addedNodes.length,0)
})

test('copy remaps a complete group while preserving inputs, prompts, params, layout relations and clearing only generated runtime',()=>{
  const before=JSON.stringify({base,links}),result=computeCanvasModelChange({nodes:base,links,groups:[{id:'wf',title:'十项'}],workflowRef:'wf',revision:1,targetModel:model,mode:'copy',changeId:'again',dx:96})
  assert.equal(JSON.stringify({base,links}),before);assert.equal(result.addedNodes.length,12);assert.equal(result.updatedLinks.length,links.length*2)
  const added=result.addedNodes;assert.equal(added.filter(n=>n.workflowKind==='image_prompt').length,10)
  for(const node of added){
    assert.ok(node.groupId.startsWith('wf_copy_again'));if(node.workflowKind==='image_prompt')assert.equal(node.modelId,'nano-3');else assert.equal(node.modelId,base.find(n=>n.id.endsWith(node.id.slice(node.groupId.length+1))).modelId)
    assert.equal(node._taskId,undefined);assert.equal(node.status,undefined)
    const old=base.find(n=>n.id.endsWith(node.id.slice(node.groupId.length+1)));assert.equal(node.cx,(old.cx||0)+96);assert.equal(node.promptText,old.promptText)
    if(node.workflowKind==='image_input')assert.equal(node.assetId,'origin')
    if(node.workflowKind==='image_output'){assert.equal(node.assetId,undefined);assert.equal(node.url,undefined)}
  }
  assert.equal(result.updatedLinks.slice(links.length).every(x=>x.from.startsWith('wf_copy_again_')&&x.to.startsWith('wf_copy_again_')),true)
  const again=computeCanvasModelChange({nodes:result.updatedNodes,links:result.updatedLinks,workflowRef:'wf',revision:1,targetModel:model,mode:'copy',changeId:'again'});assert.equal(again.duplicate,true);assert.equal(again.addedNodes.length,0)
})

test('revision, running workflow and incompatible parameters reject the whole change',()=>{
  assert.throws(()=>computeCanvasModelChange({nodes:base,links,workflowRef:'wf',revision:2,expectedRevision:1,targetModel:model,changeId:'x'}),e=>e.code==='CANVAS_REVISION_CONFLICT')
  assert.throws(()=>computeCanvasModelChange({nodes:base.map((n,i)=>i===2?{...n,status:'processing'}:n),workflowRef:'wf',targetModel:model,changeId:'x'}),e=>e.code==='CANVAS_WORKFLOW_RUNNING')
  assert.throws(()=>computeCanvasModelChange({nodes:base,workflowRef:'wf',targetModel:{...model,limits:{ratios:['16:9']}},changeId:'x'}),e=>e.code==='CANVAS_MODEL_INCOMPATIBLE')
})
