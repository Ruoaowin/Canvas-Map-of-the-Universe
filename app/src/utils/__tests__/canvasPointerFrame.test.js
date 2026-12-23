import {it,expect} from 'vitest'
import {pointerFrames} from '../canvasPointerFrame.js'

function gesture(){
  let ptr={id:1,mode:'card'},frame=null,count=0
  const points=[]
  const queue=pointerFrames(()=>ptr,e=>points.push(e.clientX),fn=>{frame=fn;return ++count},()=>{frame=null})
  const move=x=>queue.move({pointerId:1,clientX:x,clientY:50})
  const end=(x,type='pointerup')=>queue.finish({pointerId:1,clientX:x,clientY:50,type})
  return {points,move,end,queue,draw:()=>frame?.(),count:()=>count,replace:()=>{ptr={...ptr}}}
}
it('一帧内只绘制最新位置，释放时同步提交终点',()=>{
  const g=gesture()
  for(let i=1;i<=100;i++)g.move(i)
  expect(g.count()).toBe(1);g.draw();expect(g.points).toEqual([100])
  g.move(101);g.end(125);g.draw();expect(g.points).toEqual([100,125])
})
it('取消、换手势、卸载不再写入旧帧',()=>{
  const g=gesture();g.move(3);g.end(0,'pointercancel');g.draw()
  g.move(7);g.replace();g.draw();g.move(10);g.queue.reset();g.draw()
  expect(g.points).toEqual([])
})
