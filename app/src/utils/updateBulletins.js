const resources = ['https://walangx.cn/downloads/studio/windows-x64', 'https://walangx.cn/downloads/studio/SHA256SUMS.txt']
export function cleanBulletinLine(input) {
  let line = String(input ?? '')
  for (const url of resources) {
    line = line.replace(/\[([^\]]+)\]\((https:\/\/[^)]+)\)/g, (full, label, target) => target === url ? '' : full)
    if (line.trim() === url) line = ''
  }
  return line.trim().replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '').replace(/^[·|•\s]+|[·|•\s]+$/g, '')
}
const parseVersion = value => String(value || '').replace(/^v/, '').split('.').map(Number)
export function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b)
  if (left.length !== 3 || right.length !== 3 || [...left, ...right].some(n => !Number.isFinite(n))) return null
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  return 0
}
export function parseUpdateBulletins(notes, latest = '') {
  const lines = String(notes || '').split(/\r?\n/), sections = []
  let current = null, sawHeading = false
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (/^#\s+/.test(trimmed)) { sawHeading = true; continue }
    const heading = trimmed.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      sawHeading = true
      const text = heading[1], version = text.match(/[（(]v?(\d+\.\d+\.\d+)[）)]\s*$/)
      current = { title: text.replace(/\s*[（(]v?\d+\.\d+\.\d+[）)]\s*$/, '').trim(), version: version?.[1] || (!sections.length ? String(latest || '') : ''), lines: [] }
      sections.push(current); continue
    }
    const line = cleanBulletinLine(raw)
    if (!line || line === '本次更新') continue
    if (current) current.lines.push(line)
    else if (!sawHeading) { current = { title: '', version: '', lines: [line] }; sections.push(current) }
  }
  return sections.map(section => ({ ...section, summary: section.lines.filter(line => line !== section.title) })).filter(section => section.title || section.lines.length)
}
export function groupBulletins(notes, { current = '', latest = '' } = {}) {
  const sections = parseUpdateBulletins(notes, latest)
  const structured = sections.some(section => section.version)
  if (!structured) return { relevant: [], recent: [], older: [], flat: sections.flatMap(section => section.lines), hiddenOlder: 0, structured: false }
  const relevant = [], older = []
  for (const section of sections) {
    const afterCurrent = !current || compareVersions(section.version, current) === null || compareVersions(section.version, current) >= 0
    const upToTarget = !latest || compareVersions(section.version, latest) === null || compareVersions(section.version, latest) <= 0
    if (afterCurrent && upToTarget) relevant.push(section)
    else if (current && compareVersions(section.version, current) < 0) older.push(section)
  }
  return { relevant, recent: older.slice(0, 10), older: older.slice(10), flat: [], hiddenOlder: Math.max(0, older.length - 10), structured: true }
}
