// Presentation-only cleanup. Never invents progress or requests a translation.
export function normalizeExecutionSummary(input) {
  const source=String(input??'').replace(/\r\n?/g,'\n'), lines=[], seenTitle=new Set()
  for(let raw of source.split('\n')){
    let line=raw.trim()
    if(!line)continue
    line=line.replace(/^#{1,6}\s+/,'').replace(/^[-*+•]\s+/,'').replace(/^\d+[.、)]\s*/,match=>match.trim().length<=4?match.trim():'')
    line=line.replace(/^\*{1,3}([^*\n]+)\*{1,3}\s*$/,'$1').replace(/\*\*(.*?)\*\*/g,'$1').replace(/__(.*?)__/g,'$1').replace(/`([^`]+)`/g,'$1').replace(/^\*+/,'').replace(/\*+$/,'').trim()
    if(!line)continue
    const key=line.replace(/\s+/g,' ').toLowerCase()
    if(lines.length&&lines.at(-1).replace(/\s+/g,' ').toLowerCase()===key)continue
    if(/^[^：:]{1,20}[：:]?$/.test(line)&&seenTitle.has(key))continue
    if(/^[^：:]{1,20}[：:]?$/.test(line))seenTitle.add(key)
    lines.push(line)
  }
  return lines.join('\n')
}
export function isEnglishOnlySummary(input) {
  const value=normalizeExecutionSummary(input)
  return /[A-Za-z]{3}/.test(value)&&!/[\u3400-\u9fff]/.test(value)
}
