import {it,expect} from 'vitest'
import {compilePlan,readyWorkflowStage} from '../../../shared/workflow-planner.js'
import {auditCanvas, auditMedia} from '../chat-workflow.js'
import {workflowLink} from '../../../shared/task-workflow.js'
import {canvasWorkflowRunOrder,downstreamBlankMediaCards} from '../canvasHierarchy.js'
import {sanitizeCanvasProjectDocument} from '../canvasProjectPersistence.js'
import {normalizeCanvasProjectDocument} from '../../../server/services/canvas-project-service.js'
import {computeCanvasModelChange} from '../../../shared/canvas-model-change.js'

it('十条普通提示词分支复用各自空媒体卡，复制后保留原图且不携带旧成品',()=>{
 const {workflow}=compilePlan({title:'提取',count:10,items:Array.from({length:10},(_,i)=>({title:`第${i+1}张`,sources:[1],prompt:`区域${i}`}))},1)
 const nodes=workflow.nodes.map(n=>({id:'g_'+n.id,groupId:'g',workflowKind:n.kind,workflowStage:n.id,
   ...(n.kind==='image_prompt'?{kind:'prompt',outputKind:'image',modelId:'old',promptText:n.action}:n.kind==='image_input'?{kind:'image',assetId:'original'}:{kind:'media',mediaType:'image',_blankUpload:true,url:''})}))
 const links=workflow.nodes.flatMap(n=>n.dependsOn.map(from=>({from:'g_'+from,to:'g_'+n.id,...workflowLink(workflow.nodes.find(a=>a.id===from),n)})))
 const saved=normalizeCanvasProjectDocument(sanitizeCanvasProjectDocument({nodes,links}))
 expect(auditCanvas(workflow,'g',[{assetId:'original'}],saved)).toContain('21 个节点、20 条连线')
 for(let i=1;i<=10;i++)expect(downstreamBlankMediaCards(saved.nodes,saved.links,'g_task'+i,n=>n._blankUpload).map(n=>n.id)).toEqual(['g_result'+i])
 Object.assign(nodes.find(n=>n.id==='g_result1'),{_imageId:'old',assetId:'old',url:'old',_blankUpload:false})
 const copied=computeCanvasModelChange({nodes,links,workflowRef:'g',mode:'copy',changeId:'new',targetModel:{id:'new',capabilities:['image-to-image']}})
 expect(copied.addedNodes.find(n=>n.workflowKind==='image_input').assetId).toBe('original')
 const outputs=copied.addedNodes.filter(n=>n.workflowKind==='image_output')
 expect(outputs).toHaveLength(10);expect(outputs.every(n=>n.kind==='media' && n._blankUpload && !n.assetId && !n._imageId && !n.url)).toBe(true)
})
const plan=count=>({title:'方案',count,items:Array.from({length:count},(_,i)=>({title:`方案${i}`,target:`对象${i}`,sources:[],prompt:`设计${i}`}))})
it.each([['服饰工作流，3款各输出2张',6],['教育工作流，输出2张讲义和3张练习图',5],['出版工作流，输出两张封面，再输出一张封底',3],['展览工作流，4件展品每件制作三张',12],['游戏工作流，共生成六张场景',6]])('%s',(text,n)=>{
 const declared={...plan(n),title:text}
 expect(compilePlan(declared,0).workflow.nodes).toHaveLength(n*2)
 expect(()=>compilePlan({...declared,items:plan(n-1).items},0)).toThrow(/数量/)
})
it('建筑工作流，两套方案汇合，再输出夜景，保存后依赖仍成立',()=>{
 const p=plan(4);p.items[2].dependsOn=[1,2];p.items[3].dependsOn=[3]
 const {workflow}=compilePlan(p,0,'先做两套空间方案，再融合，再做夜景')
 const nodes=workflow.nodes.map(n=>({id:n.id,groupId:'arch',workflowKind:n.kind,...(n.kind==='image_prompt'?{kind:'prompt',requiredImages:n.dependsOn.length}:{kind:'media',mediaType:'image'})}))
 const links=workflow.nodes.flatMap(n=>n.dependsOn.map(from=>({from,to:n.id,...workflowLink(workflow.nodes.find(a=>a.id===from),n)})))
 const saved=normalizeCanvasProjectDocument(sanitizeCanvasProjectDocument({nodes,links}));expect(saved.links).toHaveLength(7)
 const order=canvasWorkflowRunOrder(saved.nodes,saved.links,'arch');expect(order.ok).toBe(true)
 const lookup=id=>saved.nodes.find(c=>c.id===id),prompts=order.order.map(lookup).filter(n=>n.kind==='prompt')
 const done=new Set();const run=()=>readyWorkflowStage(prompts,saved.links,lookup,c=>done.has(c.id)).map(c=>c.id)
 expect(run()).toEqual(['task1','task2']);done.add('result1');expect(run()).toEqual(['task2']);lookup('result2').loading=true;expect(run()).toEqual([]);lookup('result2').loading=false;done.add('result2');expect(run()).toEqual(['task3']);done.add('result3');expect(run()).toEqual(['task4']);done.add('result4');expect(run()).toEqual([])
})
it('广告制作拒绝自指、前向依赖、重复及不存在的引用',()=>{for(const deps of [[1,1],[2],[3],[0],['1']]){const p=plan(2);p.items[1].dependsOn=deps;expect(()=>compilePlan(p,0)).toThrow()}})
it('咨询和缺资料不写画布',()=>{expect(compilePlan({answer:'这只是说明'},0).workflow).toBeUndefined();expect(compilePlan({question:'先确认哪种规格？'},0).workflow).toBeUndefined()})
it('回读区分节点、连线、原图及少返素材',()=>{
 const {workflow}=compilePlan({title:'测试',count:1,items:[{...plan(1).items[0],sources:[1]}]},1)
 const nodes=workflow.nodes.map(n=>({id:'g_'+n.id,groupId:'g',workflowKind:n.kind,assetId:'a'}))
 const links=workflow.nodes.flatMap(n=>n.dependsOn.map(dep=>({from:'g_'+dep,to:'g_'+n.id})))
 const read=(ns,ls,id='a')=>auditCanvas(workflow,'g',[{assetId:id}],{nodes:ns,links:ls})
 expect(read(nodes,links)).toContain('3 个节点、2 条连线');expect(()=>read(nodes.slice(1),links)).toThrow(/节点/)
 expect(()=>read(nodes,links.slice(1))).toThrow(/连线/);expect(()=>read(nodes,links,'b')).toThrow(/参考图/)
 expect(auditMedia([{status:'completed',parameters:{count:2},outputs:[{id:'a'},{id:'a'}]}]).status).toBe('partial')
 expect(auditMedia([{status:'failed'}]).status).toBe('failed')
 expect(auditMedia([{status:'confirmation_required'}]).status).toBe('confirmation_required')
})
it('旅游工作流，六张素材合成一张，不按素材数拆分',()=>{const p=plan(1);p.items[0].sources=[1,2,3,4,5,6];expect(compilePlan(p,6,'六张照片合成一张旅行海报').workflow.nodes).toHaveLength(8)})

it('待绑定草案保留空的图片槽及真实引用边，拒绝文字占位和意外填入的图片',()=>{
 const p=plan(1);p.items[0].pendingInput=true
 const {workflow}=compilePlan(p,0)
 const nodes=workflow.nodes.map(n=>({id:'g_'+n.id,groupId:'g',workflowKind:n.kind,kind:n.kind==='image_prompt'?'prompt':'media',mediaType:'image',_blankUpload:n.kind==='image_input'}))
 const links=workflow.nodes.flatMap(n=>n.dependsOn.map(from=>({from:'g_'+from,to:'g_'+n.id,...workflowLink(workflow.nodes.find(a=>a.id===from),n)})))
 const saved=normalizeCanvasProjectDocument(sanitizeCanvasProjectDocument({nodes,links}))
 expect(auditCanvas(workflow,'g',[],saved)).toContain('1 个原图待绑定')
 expect(()=>auditCanvas(workflow,'g',[],{nodes,links:[{...links[0],kind:'info',role:'product_info'},links[1]]})).toThrow(/连线类型/)
 nodes[0].assetId='unexpected';expect(()=>auditCanvas(workflow,'g',[],{nodes,links})).toThrow(/意外替换/)
})
