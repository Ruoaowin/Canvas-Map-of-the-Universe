// 星雾 II. Each gesture has a contour, envelope, texture and stereo trajectory.
// [peak ceiling, short-window RMS target, ...layers]
// layer: instrument, offset ms, duration ms, start/end Hz, weight, pan start/end
export const cues = {
  tap: [.46,.127,['wood',0,82,950,610,1],['felt',2,68,420,340,.5]],
  select: [.49,.135,['drop',0,152,460,930,1],['glass',48,156,1175,1175,.19]],
  on: [.55,.15,['wood',0,55,720,650,.42],['reed',23,143,370,740,.85],['glass',95,175,880,880,.45]],
  off: [.54,.15,['reed',0,120,660,330,.8],['wood',98,68,410,245,1]],
  open: [.55,.15,['air',0,420,300,2300,.67,-.52,.55],['pad',12,515,220,294,.86],['pad',75,530,330,440,.74,.15,.54],['pad',135,440,555,587,.48,-.25,-.58]],
  close: [.55,.15,['air',0,260,2100,220,.57,.55,0],['pad',0,290,493,246,1,-.4,0],['wood',185,91,320,218,.93]],
  move: [.47,.137,['felt',0,123,240,118,1],['wood',5,67,540,350,.52]],
  create: [.6,.17,['drop',0,164,260,585,1],['string',78,415,740,740,.73,-.22],['glass',161,450,1175,1175,.42,.38]],
  link: [.61,.165,['wood',0,64,660,480,.85,-.6],['string',24,440,440,441,1,-.52,.45],['glass',120,410,880,880,.72,.6],['wood',122,59,1050,870,.43,.6]],
  remove: [.58,.16,['grain',0,248,2100,155,.68],['drop',12,229,535,92,.95],['felt',153,119,153,100,.78]],
  undo: [.55,.158,['air',0,284,1570,260,.52,.6,-.6],['flute',0,258,784,392,1,.58,-.58],['wood',206,94,396,294,.53,-.55]],
  redo: [.55,.158,['wood',0,85,294,396,.55,-.55],['flute',17,274,392,784,1,-.58,.58],['air',0,270,260,1570,.46,-.6,.6]],
  send: [.58,.16,['air',0,350,390,3700,.9,-.55,.7],['flute',0,310,310,1360,1,-.4,.7],['felt',0,98,330,180,.67]],
  info: [.57,.153,['glass',0,733,659,659,.88],['pad',0,555,330,330,.55]],
  success: [.67,.187,['string',0,347,440,440,.82],['reed',100,370,587,587,.9],['glass',102,620,880,880,.52],['felt',92,341,294,294,.78]],
  warning: [.65,.175,['reed',0,164,587,571,1],['reed',218,192,587,571,.97],['felt',218,182,294,286,.56]],
  error: [.67,.185,['reed',0,240,370,330,1],['reed',193,380,247,196,1],['felt',196,382,164,98,.88],['grain',171,172,620,160,.26]],
  cancel: [.52,.15,['wood',0,74,577,475,.93],['wood',74,79,398,298,.8],['air',12,156,970,230,.29]],
  reply: [.61,.17,['drop',0,192,540,392,.85,.29],['drop',159,254,392,660,1,-.21],['glass',244,359,988,988,.27]],
  complete: [.43,.18,['pad',0,1490,146.83,146.83,.32],['chime',0,780,293.66,293.66,1,-.23],['chime',139,805,440,440,.86,.22],['chime',285,960,659.25,659.25,.66,-.26],['pad',330,1200,369.99,369.99,.29,.12],['chime',472,1260,880,880,.51,.32],['chime',643,1100,1174.66,1174.66,.26,-.15]],
}

const sin=Math.sin, tau=2*Math.PI
const smooth=x=>x>=1?1:x*x*(3-2*x)
const timbres={chime:[.016,4],wood:[.0015,6],felt:[.003,5],drop:[.004,3.7],glass:[.006,4.6],string:[.003,4.1],reed:[.011,2.5],pad:[.095,2.65],flute:[.022,1.7],air:[.031,0],grain:[.006,2.8]}
export function synthesize(name, rate=24000){
  const [ceiling,target,...layers]=cues[name]
  const room=layers.some(([kind])=>['pad','string','glass'].includes(kind))
  const length=Math.ceil((Math.max(...layers.map(l=>l[1]+l[2]))/1000+(room ? .225 : .012))*rate)
  const channels=[new Float32Array(length),new Float32Array(length)]
  let seed=7591
  for(const [kind,delay,ms,from,to,weight,startPan=0,endPan=startPan] of layers){
    const offset=Math.round(delay*rate/1000),count=Math.round(ms*rate/1000)
    const [attack,decay]=timbres[kind]
    let phase=0,lo=0,hi=0
    for(let i=0;i<count;i++){
      const u=i/count,t=i/rate,glide=kind==='flute'||kind==='pad'||kind==='air'?smooth(u):1-Math.exp(-6*u)
      const freq=from+(to-from)*glide,pan=startPan+(endPan-startPan)*u
      phase+=tau*freq/rate
      seed=(Math.imul(seed,1664525)+1013904223)>>>0
      const noise=seed/2147483648-1
      lo+=(1-Math.exp(-tau*freq/rate))*(noise-lo);hi+=(1-Math.exp(-tau*freq*.42/rate))*(noise-hi)
      const dust=lo-hi
      let v=sin(phase)
      switch(kind){
        case 'chime':v+=.12*sin(phase*2)*Math.exp(-4*u)+.045*sin(phase*3)*Math.exp(-7*u);break
        case 'wood':v+=.54*sin(phase*2.72)+.24*sin(phase*4.09)+dust*2.1;break
        case 'felt':v+=.51*sin(phase*2)+.23*sin(phase*3);break
        case 'drop':v=sin(phase+1.35*sin(phase*1.99)*Math.exp(-9*u));break
        case 'glass':v+=.28*sin(phase*2.69)*Math.exp(-3*u)+.17*sin(phase*4.12)*Math.exp(-7*u)+.21*sin(phase*1.006);break
        case 'string':v+=.48*sin(phase*2.001)*Math.exp(-3*u)+.3*sin(phase*3.002)*Math.exp(-4*u)+.14*sin(phase*5.007)*Math.exp(-9*u)+dust*Math.exp(-32*u);break
        case 'reed':v=Math.tanh(1.4*v+.34*sin(phase*2)+.24*sin(phase*3));break
        case 'flute':v+=.12*sin(2*phase)+.6*dust;break
        case 'pad':v+=.48*sin(phase*.996)+.47*sin(phase*1.004)+.2*sin(phase*2.001);break
        case 'air':v=dust*3*sin(Math.PI*u);break
        case 'grain':v=dust*3.8*(.62+.38*sin(phase*.07));break
      }
      const amp=v*weight*smooth(t/attack)*Math.exp(-decay*u)*smooth((1-u)*5)
      channels[0][offset+i]+=amp*(1-pan*.72);channels[1][offset+i]+=amp*(1+pan*.72)
    }
  }
  if(room)for(const [side,delay,level] of [[0,.054,.15],[1,.079,.14],[0,.136,.079],[1,.191,.063]]){
    const ch=channels[side],n=Math.round(delay*rate)
    for(let i=length-1;i>=n;i--)ch[i]+=ch[i-n]*level
  }
  // Balance the strongest 80 ms instead of normalizing silence in long tails.
  const window=Math.round(rate*.08)
  let peak=0,energy=0,maxEnergy=0
  for(const ch of channels){
    let dc=0;energy=0
    for(let i=0;i<length;i++){
      dc+=.005*(ch[i]-dc)
      // Keep the dense completion chord linear to avoid intermodulation.
      const v=ch[i]=(name==='complete' ? ch[i]-dc : Math.tanh((ch[i]-dc)*1.33))*smooth((length-1-i)/(.012*rate))
      peak=Math.max(peak,Math.abs(v));energy+=v*v-(i>=window?ch[i-window]**2:0);maxEnergy=Math.max(maxEnergy,energy)
    }
  }
  const gain=Math.min(ceiling/peak,1.68*target/Math.sqrt(maxEnergy/window))
  for(const ch of channels){
    // Remove any residual offset introduced by the soft saturation, tapering
    // the correction to zero at both ends so the transients stay click-free.
    const mean=ch.reduce((a,b)=>a+b,0)/length
    for(let i=0;i<length;i++)ch[i]=(ch[i]-mean*(1-Math.cos(tau*i/(length-1))))*gain
  }
  // Fade after normalization so the gain stage cannot undo the soft attack.
  if(name==='complete'){
    const rise=Math.round(rate*.145)
    for(const ch of channels)for(let i=0;i<rise;i++)ch[i]*=smooth(i/rise)
  }
  return channels
}

export const priority = name => name==='error'?5:['warning','complete'].includes(name)?4:
  ['success','reply','send','cancel','info'].includes(name)?3:['tap','select','move'].includes(name)?1:2
export function canvasCue(kind=''){
  if(/delete|dissolve/.test(kind))return 'remove'
  if(/^link/.test(kind))return 'link'
  if(/move|resize|arrange/.test(kind))return 'move'
  return 'create'
}
export function taskCue(before,after){
  if(!before || before===after || !['queued','submitting','processing','running','pending','confirmation_required'].includes(before))return ''
  return ({completed:'complete',failed:'error',partial:'warning',cancelled:'cancel',interrupted:'warning'})[after] || ''
}
export function soundGate(){
  let last=-Infinity,rank=0
  const times=new Map()
  return (name,now)=>{
    const next=priority(name)
    if(now-last<(rank>=4?520:110) && next<=rank)return false
    if(now-(times.get(name)??-Infinity)<(next>=4?1700:next===3?600:next===2?210:130))return false
    last=now;rank=next;times.set(name,now);return true
  }
}
