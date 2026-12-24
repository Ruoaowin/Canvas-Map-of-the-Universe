// Compare paired runs of canvas-load.cjs. No network or application state.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const [base,candidate]=process.argv.slice(2).map(file=>JSON.parse(readFileSync(file,'utf8')))
for(const key of ['electron','rounds','clicks'])assert.equal(base[key],candidate[key],`Mismatched ${key}`)
assert.equal(!!base.rapid,!!candidate.rapid,'Mismatched input rate')
const sustained = base.results[0].ends.length===17
function p(values,t=.95){
  if(!values.length)return null
  return +values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*t)-1].toFixed(2)
}
const metrics={
  select:x=>x.select,clear:x=>x.clear,queue:x=>x.queue,panFirst:x=>x.firstPan,dragFirst:x=>x.firstDrag,
  panFrame:x=>x.pan,dragFrame:x=>x.drag,marqueeFrame:x=>x.marquee,
  panEnd:x=>ends(x,'pan'),dragEnd:x=>ends(x,'drag'),marqueeEnd:x=>ends(x,'marquee'),
}
if(sustained){
  metrics.dragAfterThreshold=x=>x.dragAfterThreshold
  metrics.inputToThreshold=x=>x.inputToThreshold
}
function ends(run,k){return run.endByAction.filter(([key])=>key===k).map(([,ms])=>ms)}
function counts(rows){
  const frames=rows.flatMap(x=>[...x.drag,...x.pan,...x.marquee])
  return {
    events:rows.reduce((s,x)=>s+x.events,0),clickGapMs:p(rows.flatMap(x=>x.clickGaps),.5),
    frames:frames.length,over33:frames.filter(n=>n>1000/30).length,longTasks:rows.flatMap(x=>x.long).length,
    rAFMismatch:rows.flatMap(x=>x.errors).length,stateMismatch:rows.flatMap(x=>x.wrongState).length,
    marqueeHits:rows.flatMap(x=>x.hit),workingSetMB:rows.map(x=>Math.round(x.rendererKB/1024)),
  }
}
const results=[]
for(const cards of (sustained?[150,300]:[30,70,150,300])){
  const [a,b]=[base,candidate].map(r=>r.results.filter(x=>x.count===cards))
  assert.equal(a.length,base.rounds);assert.equal(b.length,base.rounds)
  for(const [i,x] of a.entries()){
    const y=b[i]
    // Culling changes the size of the offscreen buffer; compare the same
    // in-viewport work and explicitly report both mounted totals instead.
    for(const key of ['visible','round'])assert.equal(x[key],y[key],`${cards}:${key}`)
    for(const row of [x,y]){
      const releases=sustained?17:5
      assert.equal(row.events,base.clicks+releases);assert.equal(row.select.length+row.clear.length,base.clicks)
      assert.equal(row.ends.length,releases);assert(row.pan.length && row.drag.length && row.marquee.length)
      assert.deepEqual(row.hit,[1],`Unexpected marquee result at ${cards}/${row.round}`)
    }
  }
  const summary={}
  for(const [key,fn] of Object.entries(metrics)){
    const av=a.flatMap(fn),bv=b.flatMap(fn)
    assert(av.length && bv.length,`Missing ${key} data`)
    const ap=p(av),bp=p(bv)
    summary[key]={p50:[p(av,.5),p(bv,.5)],p95:[ap,bp],n:[av.length,bv.length],wins:a.filter((x,i)=>p(fn(x))>p(fn(b[i]))).length}
  }
  results.push({cards,mounted:[a[0].mounted,b[0].mounted],visible:a[0].visible,links:[a[0].links,b[0].links],stacks:[a[0].stacks,b[0].stacks],
    loadedImages:[a,b].map(r=>r.map(x=>x.images)),loadedClips:[a,b].map(r=>r.map(x=>x.videos)),before:counts(a),after:counts(b),summary})
}
console.log(JSON.stringify({electron:base.electron,builds:[base.build,candidate.build],rounds:base.rounds,clicks:base.clicks,sustained,results},null,2))
