// Desktop release numbering policy. Patch 199 rolls over to the new 20 line
// while retaining the carried patch number 200; later patches continue from it.
export function nextDesktopVersion(version) {
  const match=String(version||'').trim().match(/^(\d+)\.(\d+)\.(\d+)$/)
  if(!match)throw new Error('当前版本号格式无效')
  const [major,minor,patch]=match.slice(1).map(Number)
  if(minor===1&&patch===199)return `${major}.20.200`
  return `${major}.${minor}.${patch+1}`
}
