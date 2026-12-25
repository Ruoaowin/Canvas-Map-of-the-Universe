// Keep delimiters inside code spans and escaped pipes inside the cell.
function cells(line) {
  const s=line.trim(),out=[]
  let cell='',code=false
  for(let i=0;i<s.length;i++){
    const ch=s[i]
    if(ch==='\\'&&s[i+1]==='|'){cell+='\\|';i++;continue}
    if(ch==='`')code=!code
    if(ch==='|'&&!code){if(i)out.push(cell.trim());cell=''}
    else cell+=ch
  }
  if(cell||!s.endsWith('|'))out.push(cell.trim())
  return out
}
export function chatTableAt(lines,start){
  const separator=lines[start+1]
  if(!separator?.includes('|')||!lines[start].includes('|')||!/^[\s:|\-—–]+$/.test(separator))return null
  const header=cells(lines[start]),rule=cells(separator)
  if(header.length<2||header.length>32||header.length!==rule.length||!rule.every(s=>/^:?[\-—–]+:?$/.test(s)))return null
  const align=rule.map(s=>s.endsWith(':')?s.startsWith(':')?'center':'right':'left')
  const rows=[];let end=start+2
  while(lines[end]?.includes('|')&&!/^\s*```/.test(lines[end])){
    const row=cells(lines[end]);if(row.length!==header.length)break
    rows.push(row);end++
  }
  const time=header.findIndex(s=>/时间码|时段|时间轴|时间范围|^\*{0,2}时间\*{0,2}$|timecode/i.test(s))
  return {header,align,rows,end,time}
}

export function compactTableHistory(text){
  if(typeof text!=='string'||!text.includes('|'))return text
  const lines=text.split('\n'),out=[];let fence=false
  for(let i=0;i<lines.length;){
    if(/^\s*```/.test(lines[i]))fence=!fence
    const table=fence?null:chatTableAt(lines,i)
    if(!table?.rows.length){out.push(lines[i++]);continue}
    const original=lines.slice(i,table.end).join('\n')
    const compact=[table.header,...table.rows].map(row=>row.join('|')).join('\n')
    out.push(compact.length<original.length?compact:original);i=table.end
  }
  return out.join('\n')
}
