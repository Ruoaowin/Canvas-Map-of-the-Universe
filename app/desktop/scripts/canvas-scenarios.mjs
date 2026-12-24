// Exercise actual script-setup handlers with in-memory I/O and deterministic frames.
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {createHash,webcrypto} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {pointerFrames} from '../../src/utils/canvasPointerFrame.js'
import {createCanvasCommandHistory,createCanvasStateCommand} from '../../src/utils/canvasCommandHistory.js'
import {sanitizeCanvasProjectDocument} from '../../src/utils/canvasProjectPersistence.js'
import {rebaseCanvasCamera,createLatestFrameScheduler,normalizeCanvasCamera,canvasCameraTransform} from '../../src/utils/canvasViewportRuntime.js'
import {captureGeometry,geometryMatches,geometryCommand,indexCanvasStacks} from '../../src/utils/canvasGeometry.js'

const root=new URL('../../',import.meta.url)
const {parse,babelParse}=createRequire(new URL('package.json',root))('vue/compiler-sfc')
const source=readFileSync(new URL('src/components/PreviewArchitecture.vue',root),'utf8')
export const fingerprint=createHash('sha256').update(source).digest('hex')
const code=parse(source).descriptor.scriptSetup.content
const statements=babelParse(code,{sourceType:'module'}).program.body
const fns=new Map(statements
  .filter(n=>n.type==='FunctionDeclaration').map(n=>[n.id.name,code.slice(n.start,n.end)]))
const camera=statements.find(s=>s.declarations?.[0].id.name==='applyCanvasCameraFrame')
fns.set('applyCanvasCameraFrame',code.slice(camera.start,camera.end))
const noop=()=>{}, ref=value=>({value})
function fixture(names,env){
  const methods=names.map(name=>{assert(fns.has(name),name);return fns.get(name)})
  runInNewContext(methods.join('\n'),env,{timeout:2000})
  return env
}

export function gesture(type,move,asyncInsert=false,blank=false){
  let layouts=0
  const top={id:'top',cx:10,cy:20,cw:40,ch:40,resultStackId:'s',resultStackOrder:2}
  const layer={...top,id:'lower',resultStackOrder:1}
  const cards=ref([layer,top]), history=createCanvasCommandHistory()
  const env=fixture(['onCanvasPointerUp','paintCanvasPointer','setCanvasPick','syncResultStackGeometry',
    'syncResultStackCardGeometry','cloneCanvasHistoryValue','captureCanvasHistoryState','geometryContext',
    'onCanvasPointerCancel','onCanvasLostPointerCapture','cancelCanvasSinglePointerGesture','resetCanvasTransientDom',
    'recordGeometry','syncGeometryLayout',
    'recordCanvasHistory','applyCanvasHistoryState','syncCanvasHistoryState','clearCanvasBackgroundSelection','isPlainCanvasClick','isCanvasFocusSurface','hitsCanvasGroup'],{
    cards,canvasPointer:{mode:'card',x:0,y:0,id:1,cardId:'top',ox:10,oy:20,moved:0},
    resultStacks:{get value(){return indexCanvasStacks(cards.value)}},geometryMatches,geometryCommand,geometryConflict:noop,projectEpoch:1,
    canvasMarquee:ref(null),nodeResizeCardId:ref(null),CANVAS_CLICK_SLOP:6,canvasMotionActive:ref(false),
    canvasPanning:ref(false),canvasDragCardId:ref('top'),canvasPickIds:ref([]),CANVAS_MAX_SELECTION:250,
    transientCanvasRects:new Map(),gridSnapEnabled:ref(false),currentCanvasCamera:()=>({x:0,y:0,scale:1}),
    holdCanvasMotion:noop,cancelCanvasTouchContextMenu:noop,snapCanvasCoordinate:n=>n,rectOfCard:c=>({w:c.cw,h:c.ch}),
    findCardById:id=>cards.value.find(c=>c.id===id),applyTransientCardTranslation:noop,scheduleToolbarSync:noop,
    updateIncidentLinkDom:noop,clearCanvasMarqueeHold:noop,showCardToolbar:noop,scheduleSaveCardLayout:()=>layouts++,
    nextTick:noop,bumpLinkGeom:noop,updateFrameMembershipForIds:noop,commitTransientCanvasDom:noop,releaseCanvasMotion:noop,
    canvasFrames:ref([]),canvasGroups:ref([]),canvasLinks:ref([]),canvasPendingMediaFiles:new Map(),
    canvasHistory:history,canvasHistoryState:ref(null),applyingCanvasHistory:false,projectHydrating:false,
    createCanvasStateCommand,feedback:noop,canvasCue:noop,setCanvasRuntimeCamera:noop,reconcileCanvasHierarchy:noop,
    ensureAllCardPositions:noop,selectedLinkId:ref(null),linkDraftD:ref(''),linkDragFromId:ref(null),linkHoverCardId:ref(null),
    scheduleCanvasProjectSave:noop,canvasSpaceDown:ref(false),activeFrameId:ref(null),selectedIds:ref([]),
    canvasWorld:ref(null),canvasViewport:ref({}),closeInfoFieldMenu:noop,hideCardToolbar:noop,
    document:{elementFromPoint:()=>env.canvasViewport.value},
  })
  let frame
  env.pointerPaint=pointerFrames(()=>env.canvasPointer,env.paintCanvasPointer,fn=>{frame=fn;return 1},noop)
  env.canvasPointer.geometry=captureGeometry(env.geometryContext(),['top'])
  if(blank){env.canvasPickIds.value=['top'];env.canvasPointer={mode:'marquee-pending',id:1,x:0,y:0,focusClick:{time:0},add:false};env.CANVAS_CLICK_SLOP=6}
  const point={pointerId:1,pointerType:'mouse',clientX:move,clientY:0,isPrimary:true,button:0}
  if(move){env.pointerPaint.move(point);frame()}
  if(asyncInsert){
    const before=env.captureCanvasHistoryState()
    cards.value.push({id:'late',cx:42,cy:20,...(asyncInsert==='stack'?{resultStackId:'s',resultStackOrder:3}:{})})
    env.recordCanvasHistory('异步插入',before,env.captureCanvasHistoryState())
  }
  if(type==='lostpointercapture')env.onCanvasLostPointerCapture({...point,type})
  else env.onCanvasPointerUp({...point,type})
  const result={type,move,blank,picked:env.canvasPickIds.value,coords:cards.value.map(c=>c.cx),layouts,commands:history.snapshot().undo.length}
  if(asyncInsert===true){
    history.undo();result.afterUndo=cards.value.map(c=>c.id);result.restored=cards.value.map(c=>c.cx)
    history.undo();result.afterUndoInsert=cards.value.map(c=>c.id)
    history.redo();history.redo();result.redone=cards.value.map(c=>c.cx)
  }
  return result
}

export function pan(){
  const queue=new Map(),style={setProperty:noop}
  let token=0
  function requestFrame(f){queue.set(++token,f);return token}
  function cancelFrame(id){queue.delete(id)}
  const env=fixture(['applyCanvasCameraFrame','currentCanvasCamera','onCanvasPointerMove','paintCanvasPointer','setCanvasRuntimeCamera'],{
    createLatestFrameScheduler:cb=>createLatestFrameScheduler(cb,{requestFrame,cancelFrame}),normalizeCanvasCamera,canvasCameraTransform,
    canvasPointer:{mode:'pan',id:1,x:0,y:0,ox:0,oy:0},canvasPinch:null,canvasRuntimeCam:{x:0,y:0,scale:1},
    panCoverage:ref(null),canvasCam:ref({x:0,y:0,scale:1}),canvasOverscan:ref({x:350,y:250}),
    canvasWorld:ref({style}),canvasMiniMapViewport:ref(null),canvasFrames:ref([]),canvasCameraCommitTimer:0,
    stopCanvasFocus:noop,finishCanvasBackgroundClick:noop,scheduleToolbarSync:noop,holdCanvasMotion:noop,setTimeout:()=>1,
  })
  env.pointerPaint=pointerFrames(()=>env.canvasPointer,env.paintCanvasPointer,requestFrame,cancelFrame)
  env.onCanvasPointerMove({pointerId:1,clientX:30,clientY:0})
  return [1,2].map(tick=>{
    const batch=[...queue.values()];queue.clear();for(const run of batch)run()
    return {tick,cameraX:env.canvasRuntimeCam.x,transform:style.transform??null}
  })
}

export function marquee(n){
  let checks=0
  const list=Array.from({length:n},(_,i)=>({id:i+1,resultStackId:'s'+(i>>1),resultStackOrder:i%2}))
  Object.defineProperty(list,'filter',{value(fn){return Array.prototype.filter.call(this,c=>{checks++;return fn(c)})}})
  const env=fixture(['isCanvasStackTop','applyMarqueeSelection'],{
    resultStacks:ref(indexCanvasStacks(list)),isHiddenLegacyVideoReportShotCard:()=>false,
    canvasCullGeometry:ref(list.map(()=>({cx:1,cy:1,cw:2,ch:2}))),
    cards:ref(list),canvasViewport:ref(null),currentCanvasCamera:()=>({x:0,y:0,scale:1}),
    rectOfCard:()=>({left:1,top:1,w:2,h:2}),isUsableImageCard:()=>true,isPromptCard:()=>false,isInfoCard:()=>false,
    canvasPickIds:ref([]),selectedIds:ref([]),CANVAS_MAX_SELECTION:250,CANVAS_MAX_INBOUND:8,
    hideCardToolbar:noop,hoverTip:ref(''),activeCardId:ref(null),setTimeout:noop,
  })
  env.applyMarqueeSelection({x1:0,y1:0,x2:10,y2:10})
  return {cards:n,picked:env.canvasPickIds.value.length,filterChecks:checks}
}

export async function conflict(first409){
  let pending,serverDoc
  const writes=[],destinations=[]
  const env=fixture(['scheduleCanvasProjectSave','flushCanvasProjectSave','currentProjectDocument','newCanvasWriteId'],{
    projectHydrating:false,activeProjectId:ref('fake'),projectUserId:()=> 'dummy',activeProjectRevision:ref(1),
    projectEditSequence:1,projectEpoch:1,crypto:webcrypto,activeCanvasProject:ref({id:'fake'}),recoveryProjectName:()=> 'copy',projectActiveStorageKey:()=> 'sample',localStorage:{setItem:noop},
    projectSavePromise:null,projectDirty:ref(true),projectSaveStatus:ref('dirty'),projectSaveTimer:null,projectError:ref(''),
    waitForCanvasAssetUploads:noop,unresolvedCanvasMediaCards:()=>[],isDesktopStudio:true,
    cards:ref([{id:'a',kind:'prompt',cx:10,cy:20}]),canvasCam:ref({x:0,y:0,scale:1}),
    canvasLinks:ref([]),canvasGroups:ref([]),canvasFrames:ref([]),gridSnapEnabled:ref(false),projectMemory:ref([]),
    webSyncChatProjectId:null,initialCanvasOrigin:{},storedCanvasOffset:()=>({}),rebaseCanvasCamera,sanitizeCanvasProjectDocument,
    saveCanvasProjectDraft:async()=>true,deleteCanvasProjectDraft:async()=>{
      if(first409==='duringDelete' && writes.length===1){env.cards.value[0].cx=80;env.scheduleCanvasProjectSave()}
    },applyCanvasProjectStorageState:noop,updateProjectSummary:noop,
    clearTimeout:noop,setTimeout:fn=>{pending=fn;return 1},canvasProjectErrorMessage:e=>e.message,
    api:async(method,url,body)=>{
      if(method==='GET')return {project:{id:'fake',revision:2,document:first409==='copy'?{}:serverDoc}}
      if(method==='POST'){assert.equal(first409,'copy');return {project:{id:'copy',revision:1}}}
      assert.equal(method,'PUT');destinations.push(url);serverDoc=body.document;writes.push(serverDoc.nodes[0].cx)
      if(writes.length===1){
        if(first409==='duringDelete')return {project:{id:'fake',revision:2}}
        env.cards.value[0].cx=80;env.scheduleCanvasProjectSave()
        if(first409==='reopen'){env.projectEpoch++;env.projectSaveStatus.value='reopened';return {project:{id:'fake',revision:2}}}
        if(first409==='switch'){env.projectEpoch++;env.activeProjectId.value='another';env.projectSaveStatus.value='new-project';return {project:{id:'fake',revision:2}}}
        if(first409==='asset')throw {status:409,code:'PROJECT_SYNC_ASSET_UNAVAILABLE'}
        if(first409)throw {status:409,code:'REVISION_CONFLICT'}
      }
      return {project:{id:env.activeProjectId.value,revision:body.revision+1}}
    },
  })
  const [ok]=await Promise.all([env.flushCanvasProjectSave(),env.flushCanvasProjectSave(),env.flushCanvasProjectSave()])
  if(ok)pending?.();if(env.projectSavePromise)await env.projectSavePromise
  return {first409,ok,writes,destinations,screen:env.cards.value[0].cx,server:serverDoc.nodes[0].cx,dirty:env.projectDirty.value,status:env.projectSaveStatus.value}
}
