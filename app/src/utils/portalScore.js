// 星雾 · 秘境之门. Two independently cued stereo stems in D, no audio assets.
export const portalRate=32000
export const openingTime=1.6
const tau=2*Math.PI, sin=Math.sin
const ramp=x=>x<0?0:x>1?1:x*x*(3-2*x)

export function portalStem(exit=false){
  const rate=portalRate, length=Math.round(rate*(exit?2.55:3.6))
  const left=new Float32Array(length),right=new Float32Array(length)
  let seed=1729
  function tone(start,hz,level,attack,life,pan=0,glide=0){
    const offset=Math.round(rate*start), width=hz<130?0:.0021
    for(let j=0;j<life*rate && offset+j<length;j++){
      const t=j/rate,u=t/life
      const phase=tau*(hz*t+glide*.09*(1-Math.exp(-t/.09)))
      const env=level*ramp(t/attack)*Math.exp(-4.2*Math.max(0,t-attack)/life)*ramp((1-u)*5)
      const core=sin(phase)+.18*sin(phase*2.001)*Math.exp(-6*u)+.06*sin(phase*3.01)*Math.exp(-14*u)
      left[offset+j]+=env*(core+.23*sin(phase*(1-width)))*(1-pan)
      right[offset+j]+=env*(core+.23*sin(phase*(1+width)))*(1+pan)
    }
  }
  if(!exit){
    // Warm light, then a widening lens. The pad dies naturally on a slow boot.
    tone(0,73.416,.105,.63,3.25,0,-15)
    tone(.08,146.832,.074,.79,3.1,-.16,-2)
    tone(.23,220,.064,.91,3.14,.24)
    tone(.4,293.665,.069,.78,2.8,-.27)
    tone(.56,440,.048,.81,2.46,.28)
    const notes=[293.665,440,587.33,659.255,880,1174.66]
    notes.forEach((f,i)=>tone([.405,.69,.93,1.126,1.285,1.42][i],f,.083-i*.007,.015,.88,(i%2?1:-1)*.41))
  }else{
    // Low portal impact → D add9 bloom → glints on the returning mark.
    tone(0,73.416,.21,.031,1.34,0,83)
    tone(.012,146.832,.13,.067,1.67)
    ;[220,293.665,369.994,440,659.255].forEach((f,i)=>tone(.02+i*.034,f,.103-i*.009,.13,2.08,i%2?.25:-.25))
    tone(.06,587.33,.105,.013,1.4,-.25)
    tone(.29,880,.073,.014,1.41,.38)
    tone(.595,1174.66,.047,.018,1.58,-.22)
    tone(.665,587.33,.065,.036,1.69,.12)
  }
  // A moving band of air sweeps up to the lens, then disperses outwards.
  let slow=0,fast=0
  for(let i=0;i<length;i++){
    const t=i/rate,u=exit?Math.exp(-t*4):ramp((t-.37)/1.2)
    const amp=exit ? .135*ramp(t/.024)*Math.exp(-t*5) : .097*u*u*ramp((1.74-t)/.23)
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    const noise=seed/2147483648-1
    slow+=.026*(noise-slow);fast+=(.041+.155*u)*(noise-fast)
    const air=(fast-slow)*amp,pan=.42*sin(t*4)
    left[i]+=air*(1-pan);right[i]+=air*(1+pan)
  }
  for(const [delay,gain] of [[.073,.19],[.119,.15],[.181,.115],[.281,.078],[.413,.046]]){
    const n=Math.round(delay*rate)
    for(let i=length-1;i>=n;i--){left[i]+=right[i-n]*gain;right[i]+=left[i-n]*gain}
  }
  for(let i=0;i<length;i++){
    const tail=ramp((length-1-i)/(.32*rate))
    left[i]=.79*tail*Math.tanh(left[i]);right[i]=.79*tail*Math.tanh(right[i])
  }
  return [left,right]
}
