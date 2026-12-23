import {it,expect,vi} from 'vitest'
import {portalRate,portalStem,openingTime} from '../portalScore.js'
import {installFeedback,beginPortal,stopPortal,revealPortal} from '../feedbackSound.js'

it('渐入、穿越、长尾：叠加后保留动态余量',()=>{
  const a=portalStem(),b=portalStem(true),at=Math.round(openingTime*portalRate)
  for(const c of [0,1]){
    const x=new Float32Array(at+b[c].length);x.set(a[c]);b[c].forEach((v,i)=>x[i+at]+=v)
    const rms=(s,e)=>Math.sqrt(x.slice(s*portalRate,e*portalRate).reduce((sum,v)=>sum+v*v,0)/((e-s)*portalRate))
    expect(rms(0,.2)).toBeLessThan(rms(.45,.8));expect(rms(1.6,1.95)).toBeGreaterThan(rms(1.3,1.55))
    expect(x.reduce((p,v)=>Math.max(p,Math.abs(v)),0)).toBeLessThan(.95)
    expect(rms(3.9,4.15)).toBeLessThan(.001)
  }
})
it('慢加载不抢跑，跳过后不补播，结束信号只触发一次',()=>{
  vi.useFakeTimers();const win=new EventTarget(),start=vi.fn(),stop=vi.fn();let worker
  win.AudioContext=class extends EventTarget {
    state='running';currentTime=0
    createGain(){return {connect(){},disconnect(){},gain:{setTargetAtTime(){}}}}
    createBuffer(){return {copyToChannel(){}}}
    createBufferSource(){return {start,stop,connect(){}}}
    close=async()=>{}
  }
  vi.stubGlobal('window',win);vi.stubGlobal('document',new EventTarget());vi.stubGlobal('Worker',class {constructor(){worker=this}terminate(){}})
  const cleanup=installFeedback()
  try{
    const render=()=>[false,true].forEach(exit=>worker.onmessage({data:{exit,channels:[[0],[0]]}}))
    beginPortal();render();vi.advanceTimersByTime(4800);expect(start).toHaveBeenCalledTimes(1)
    revealPortal();revealPortal();expect(start).toHaveBeenCalledTimes(2)
    stopPortal();expect(stop).toHaveBeenCalledTimes(2)
    beginPortal();stopPortal();render();revealPortal();expect(start).toHaveBeenCalledTimes(2)
  }finally{cleanup();vi.useRealTimers();vi.unstubAllGlobals()}
})
