import {it,expect,vi} from 'vitest'
import {cues,synthesize,soundGate,taskCue,canvasCue} from '../starlight.js'
import {installFeedback,feedback,setSound,previewSound,feedbackGain,soundGroups,toggleCues,cueEnabled,cueActive,resetSound} from '../feedbackSound.js'

it('音效管理包含启动音及所有动作，独立开关不随全局模式丢失',()=>{
  const ids=soundGroups.flatMap(([,items])=>Object.keys(items))
  expect(ids.sort()).toEqual(['launch',...Object.keys(cues)].sort())
  toggleCues(['launch','tap','complete'],false)
  expect(ids.filter(cueActive)).toHaveLength(18)
  setSound({importantOnly:true})
  expect(ids.filter(cueActive)).toEqual(['error','reply','success','warning'])
  setSound({enabled:false});expect(ids.filter(cueActive)).toHaveLength(0)
  setSound({enabled:true,importantOnly:false});expect(cueEnabled('complete')).toBe(false)
  toggleCues(ids,false);expect(ids.filter(cueActive)).toHaveLength(0)
  resetSound();expect(ids.filter(cueActive)).toHaveLength(21)
})

it('零档静音，首档等效旧版25%，默认及最大增益保持不变',()=>{
  expect(feedbackGain(0)).toBe(0)
  expect(feedbackGain(1)).toBeCloseTo(.18)
  expect(feedbackGain(60)).toBeCloseTo(.432)
  expect(feedbackGain(100)).toBeCloseTo(.72)
  for(let i=1;i<=100;i++)expect(feedbackGain(i)).toBeGreaterThan(feedbackGain(i-1))
})

it('20 个立体声音色均平滑起止、无削波、无直流偏移',()=>{
  expect(Object.keys(cues)).toHaveLength(20)
  for(const cue of Object.keys(cues)){
    const [l,r]=synthesize(cue)
    expect(l.length).toBe(r.length);expect(l.length).toBeLessThan(24000*2.1)
    for(const ch of [l,r]){
      expect(Math.abs(ch[0])).toBe(0);expect(Math.abs(ch.at(-1))).toBe(0)
      const peak=ch.reduce((n,v)=>Math.max(n,Math.abs(v)),0)
      expect(peak).toBeGreaterThan(.04);expect(peak).toBeLessThan(.85)
      expect(Math.abs(ch.reduce((a,b)=>a+b,0)/ch.length)).toBeLessThan(.001)
    }
  }
})
it('连续操作限频，批量回执合并，历史载入和重复轮询保持安静',()=>{
  const allow=soundGate()
  expect([allow('tap',0),allow('tap',50),allow('complete',60),allow('tap',130),allow('complete',900),allow('complete',2100)]).toEqual([true,false,true,false,false,true])
  expect(taskCue(undefined,'completed')).toBe('');expect(taskCue('completed','completed')).toBe('')
  expect(taskCue('running','completed')).toBe('complete');expect(taskCue('processing','failed')).toBe('error')
  expect(canvasCue('node-move')).toBe('move');expect(canvasCue('link')).toBe('link');expect(canvasCue('node-delete')).toBe('remove')
})
it('试听解锁、静音、仅重要提示和销毁',()=>{
  vi.useFakeTimers()
  const start=vi.fn(),close=vi.fn(async()=>{})
  const win=new EventTarget()
  win.AudioContext=class {
    createGain(){return {gain:{setTargetAtTime(){}},connect(){}}}
    createBuffer(){return {copyToChannel(){}}}
    createBufferSource(){return {connect(){},start,stop(){}}}
    close=close
  }
  vi.stubGlobal('window',win);vi.stubGlobal('document',new EventTarget())
  const release=installFeedback()
  try {
    feedback('tap');vi.advanceTimersByTime(50);expect(start).not.toHaveBeenCalled()
    previewSound();expect(start).toHaveBeenCalledTimes(1)
    setSound({importantOnly:true});feedback('tap');vi.advanceTimersByTime(50);expect(start).toHaveBeenCalledTimes(1)
    feedback('success');feedback('complete');vi.advanceTimersByTime(50);expect(start).toHaveBeenCalledTimes(2)
    setSound({enabled:false});previewSound();expect(start).toHaveBeenCalledTimes(2)
  } finally {release();setSound({enabled:true,importantOnly:false});vi.unstubAllGlobals();vi.useRealTimers()}
  expect(close).toHaveBeenCalledOnce()
})
