// One outstanding frame per viewport. Never deliver coordinates from an old gesture.
export function pointerFrames(current, paint, request=requestAnimationFrame, cancel=cancelAnimationFrame) {
  let frame=null, sample=null, owner=null
  function reset(){
    if(frame!==null)cancel(frame)
    frame=sample=owner=null
  }
  function draw(){
    const point=sample, gesture=owner
    frame=sample=owner=null
    if(gesture && current()===gesture)paint(point)
  }
  function move(e){
    const ptr=current()
    if(!ptr || ptr.id!==e.pointerId)return
    owner=ptr
    sample={clientX:e.clientX,clientY:e.clientY,pointerId:e.pointerId}
    if(frame===null)frame=request(draw)
  }
  function finish(e){
    const ptr=current()
    if(!ptr || ptr.id!==e.pointerId)return
    const buffered=owner===ptr
    reset()
    if(e.type==='pointercancel')return
    if(buffered || ptr.nextRect || ptr.sharedDelta || ptr.mode==='marquee' || ptr.mode==='pan')paint(e)
  }
  return {move,finish,reset}
}
