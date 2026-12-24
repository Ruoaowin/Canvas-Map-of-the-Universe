// Host geometry only. The caller owns selection, revisions and adoption.
function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}
const finite = Number.isFinite
const positive = n => finite(n) && n > 0
const key = s => typeof s === 'string' && !!s.trim()
const record = o => o !== null && typeof o === 'object' && !Array.isArray(o)
const invalid = () => fail('INVALID_SCENE', '请检查画布、对象编号、素材引用与尺寸。')

export function normalizeScene(project) {
  if (!positive(project?.width) || !positive(project.height)) invalid()
  const scene = structuredClone(project)
  const raw = scene.instances === undefined && Array.isArray(scene.items)
  if (raw) {
    scene.instances = scene.items
    delete scene.items
  }
  if (scene.masters === undefined) scene.masters = []
  if (!Array.isArray(scene.instances) || !Array.isArray(scene.masters)) invalid()
  const masters = new Map(), seen = new Set()
  for (const master of scene.masters) {
    const id = master?.key ?? master?.id ?? master?.masterId
    if (!key(id) || masters.has(id)) invalid()
    masters.set(id, master)
  }
  for (const [index, item] of scene.instances.entries()) {
    if (!record(item)) invalid()
    if (raw && item.id === undefined) item.id = `E-${String(index + 1).padStart(3, '0')}`
    if (!key(item.id) || seen.has(item.id)) invalid()
    seen.add(item.id)
    const ref = item.masterId ?? item.key ?? null
    if (item.key !== undefined && item.key !== ref) invalid()
    if (ref !== null && (!key(ref) || (masters.size && !masters.has(ref)))) invalid()
    item.masterId = ref
    item.title ??= masters.get(ref)?.title ?? item.id
    if (item.rotation === undefined) item.rotation = 0
    if (item.locked === undefined) item.locked = false
    if (item.z === undefined) item.z = index
    if (!key(item.title) || ![item.cx, item.cy, item.rotation, item.z].every(finite) ||
        !positive(item.w) || !positive(item.h) || typeof item.locked !== 'boolean') invalid()
  }
  return scene
}

const badRegion = () => fail('INVALID_RECT', '请选择有效矩形。')
function point(p) {
  if (!finite(p?.x) || !finite(p.y)) badRegion()
  return { x: p.x, y: p.y }
}
function projection(t = [1, 0, 0, 1, 0, 0]) {
  const m = Array.isArray(t) ? t : ['a','b','c','d','e','f'].map(k => t?.[k])
  const [a,b,c,d,e,f] = m, det = a*d - b*c
  if (m.length !== 6 || !m.every(finite) || !finite(det) || !det) fail('INVALID_TRANSFORM', '坐标变换须可逆。')
  return p => {
    const { x, y } = point(p)
    return point({ x: a*x + c*y + e, y: b*x + d*y + f })
  }
}
function rectangle(r, project = point) {
  const { x, y } = point(r), width = r.width ?? r.w, height = r.height ?? r.h
  if (!positive(width) || !positive(height)) badRegion()
  const corners = [{x,y}, {x:x+width,y}, {x:x+width,y:y+height}, {x,y:y+height}].map(project)
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y)
  const box = { x:Math.min(...xs), y:Math.min(...ys), width:Math.max(...xs)-Math.min(...xs), height:Math.max(...ys)-Math.min(...ys) }
  if (!positive(box.width) || !positive(box.height)) badRegion()
  if (corners[0].x !== corners[1].x && corners[0].y !== corners[1].y ||
      corners[1].x !== corners[2].x && corners[1].y !== corners[2].y) box.corners = corners
  return box
}
// Use the projected parallelogram, not just its bounding box, for shear and rotation.
function region(r) {
  const { x, y, width, height } = rectangle(r)
  const inBox = p => p.x >= x-1e-8 && p.x <= x+width+1e-8 && p.y >= y-1e-8 && p.y <= y+height+1e-8
  if (r.corners === undefined) return inBox
  if (!Array.isArray(r.corners) || r.corners.length !== 4) badRegion()
  const [o,u,q,v] = r.corners.map(point)
  const a=u.x-o.x, b=u.y-o.y, c=v.x-o.x, d=v.y-o.y, det=a*d-b*c
  if (!finite(det) || !det || Math.abs(q.x-u.x-c)>1e-7 || Math.abs(q.y-u.y-d)>1e-7) badRegion()
  return p => {
    const dx=p.x-o.x, dy=p.y-o.y, s=(d*dx-c*dy)/det, t=(a*dy-b*dx)/det
    return inBox(p) && s>=-1e-10 && s<=1+1e-10 && t>=-1e-10 && t<=1+1e-10
  }
}
function axes(i) {
  const angle = i.rotation % 360 * Math.PI / 180
  return [Math.cos(angle), Math.sin(angle)]
}
function contained(i, inside) {
  const [a,b] = axes(i)
  for (const x of [-i.w/2,i.w/2]) for (const y of [-i.h/2,i.h/2]) {
    if (!inside({x:i.cx+a*x-b*y, y:i.cy+b*x+a*y})) return false
  }
  return true
}
function hit(i, p) {
  const [a,b] = axes(i), dx=p.x-i.cx, dy=p.y-i.cy
  return Math.abs(a*dx+b*dy)<=i.w/2+1e-8 && Math.abs(a*dy-b*dx)<=i.h/2+1e-8
}
function checkedIds(ids, map) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !map.has(id))) {
    fail('INVALID_SELECTION', '选中编号无效或重复，请重新选择。')
  }
  return ids
}
export function selectObjects(scene, {ids, point: cursor, rect, transform} = {}) {
  const { instances } = normalizeScene(scene)
  const project = projection(transform)
  const box = rect === undefined ? undefined : rectangle(rect, project)
  if (rect?.corners !== undefined) {
    if (transform !== undefined || !Array.isArray(rect.corners)) badRegion()
    box.corners = rect.corners.map(point)
  }
  const inside = box && region(box)
  const map = new Map(instances.map(i => [i.id,i]))
  let rows = ids === undefined ? instances : checkedIds(ids,map).map(id => map.get(id))
  if (inside) rows = rows.filter(i => contained(i,inside))
  if (cursor !== undefined) {
    const p = project(cursor)
    const top = rows.reduce((best,i) => hit(i,p) && (!best || i.z >= best.z) ? i : best, null)
    rows = top ? [top] : []
  } else if (!box && ids === undefined) rows = []
  return {selectedIds:rows.map(i => i.id), ...(box && {rect:box})}
}

const ambiguous = () => fail('AMBIGUOUS_TARGET', '有多个匹配对象，请点选一个。')
const badOp = () => fail('INVALID_OPERATION', '请指定一条明确的编辑命令或有效的结构化操作。')
function parse(text, rows, rect, hasSelection) {
  if (!key(text) || text.length > 256) badOp()
  const s = text.replace(/[ \t　]/g,'').replace(/％/g,'%').replace(/[。！!]$/,'')
    .replace(/^(?:请)?(?:帮我)?(?:再|继续)?(?:仅|只)?(?:把|将)?/,'')
  if (!s || /[不别勿禁没否？?;；，,、\n\r]|取消|或者|然后|同时|并且|如果|能否|吗/.test(s)) badOp()
  let match, target, op
  if ((match = s.match(/^(.*?)(?:向|往|朝)?([左右上下])(?:方|边)?(?:平移|移动|移|挪动|挪)?(\d+(?:\.\d+)?)(?:像素|px)?$/i))) {
    const [,name,dir,value] = match
    target = name
    op = {type:'move', dx:dir==='左' ? -value : dir==='右' ? +value : 0, dy:dir==='上' ? -value : dir==='下' ? +value : 0}
  } else if ((match = s.match(/^(.*?)(逆时针|顺时针|向左|向右)?(?:旋转|转动|转)(\d+(?:\.\d+)?)(?:度|°)$/))) {
    target = match[1]
    op = {type:'rotate', angle:['逆时针','向左'].includes(match[2]) ? -match[3] : +match[3]}
  } else if ((match = s.match(/^(.*?)(放大|缩小|缩放)(到|至)?(\d+(?:\.\d+)?)%$/))) {
    const [,name,verb,to,value] = match, ratio = Number(value)/100
    if ((!to && verb==='缩放') || (to && ((verb==='放大' && ratio<1) || (verb==='缩小' && ratio>1)))) badOp()
    target = name
    op = {type:'scale', factor:to ? ratio : 1+(verb==='放大'?ratio:-ratio)}
  } else if ((match = s.match(/^(.*?)(锁定|解锁|删除|删掉|移除|复制)(.*)$/))) {
    if (match[1] && match[3]) badOp()
    target = match[1] || match[3]
    op = {type:({锁定:'lock',解锁:'unlock',删除:'delete',删掉:'delete',移除:'delete',复制:'copy'})[match[2]]}
  } else badOp()
  if (/^(?:框选区域内|框内|框选范围内)/.test(target) && !rect) fail('RECT_REQUIRED','请先框选范围。')
  target = target.replace(/^(?:框选区域内|框内|框选范围内|选中|已选中|当前选中|选区内|编号)的?/,'')
  if (/^(?:对象|元素|上一对象|它|这个|该对象)$/.test(target)) target = ''
  if (!target && !hasSelection) fail('SELECTION_REQUIRED','请先选择对象。')
  const matches = rows.filter(i => !target || i.id===target || i.title.replace(/[ \t　]/g,'')===target)
  if (matches.length > 1) ambiguous()
  if (!matches.length) fail('NOT_SELECTED','目标不在当前选择中。')
  return {...op,id:matches[0].id}
}

const fields = new Map([['move',['dx','dy']], ['copy',['dx','dy']], ['rotate',['angle']], ['scale',['factor']], ['lock',[]], ['unlock',[]], ['delete',[]]])
const labels = {move:'移动',copy:'复制',rotate:'旋转',scale:'缩放',lock:'锁定',unlock:'解锁',delete:'删除'}
export function proposeObjects(input, {text, operations, selectedIds, rect} = {}) {
  const scene = normalizeScene(input)
  const original = new Map(scene.instances.map(i => [i.id,i]))
  const canvas = region({x:0,y:0,width:scene.width,height:scene.height})
  const inside = rect === undefined ? null : region(rect)
  const allowed = new Set(checkedIds(selectedIds === undefined && inside ? scene.instances.filter(i => contained(i,inside)).map(i=>i.id) : selectedIds ?? [], original))
  if (!allowed.size && (inside || !key(text) || scene.instances.length===0)) fail('SELECTION_REQUIRED','请先选择对象。')
  if (text !== undefined) {
    if (operations !== undefined) badOp()
    const rows = !allowed.size && !inside ? scene.instances : [...allowed].map(id=>original.get(id))
    operations = [parse(text,rows,inside,allowed.size>0)]
  }
  if (!allowed.size) fail('SELECTION_REQUIRED','请先选择对象。')
  if (!Array.isArray(operations) || !operations.length || operations.length>256) badOp()
  const active = new Map(original), changed = new Set(), verbs = []
  let serial = 1, edits = 0
  function check(i) {
    if (![i.cx,i.cy,i.rotation].every(finite) || !positive(i.w) || !positive(i.h)) badOp()
    if (!contained(i,canvas)) fail('OUT_OF_BOUNDS','对象超出画布。')
    if (inside && !contained(i,inside)) fail('OUTSIDE_RECT','对象超出框选范围。')
  }
  for (const op of operations) {
    if (!record(op) || ('type' in op && 'op' in op) || ('id' in op && 'ids' in op)) badOp()
    const type = op.type ?? op.op, attrs = fields.get(type)
    if (!attrs || Object.keys(op).some(k=>!['type','op','ids','id',...attrs].includes(k))) badOp()
    const ids = 'id' in op ? [op.id] : 'ids' in op ? op.ids : [...allowed]
    if (!checkedIds(ids,original).length) badOp()
    edits += ids.length
    if (edits > 10000) badOp()
    verbs.push(labels[type])
    for (const id of ids) {
      if (!allowed.has(id)) fail('NOT_SELECTED','操作包含未选中的对象。')
      const item = active.get(id)
      if (!item) badOp()
      if (item.locked && type!=='unlock') fail('LOCKED','请先明确解锁该对象。')
      check(item)
      const next = type==='copy' ? structuredClone(item) : {...item}
      switch (type) {
        case 'delete': active.delete(id); changed.add(id); continue
        case 'lock': case 'unlock': next.locked = type==='lock'; break
        case 'rotate':
          if (!finite(op.angle) || !(op.angle%360)) badOp()
          next.rotation += op.angle
          break
        case 'scale':
          if (!positive(op.factor) || op.factor===1) badOp()
          next.w *= op.factor; next.h *= op.factor
          break
        case 'copy': case 'move': {
          const offset = type==='copy' && !('dx' in op || 'dy' in op) ? 12 : 0
          const {dx=offset,dy=offset} = op
          if (!finite(dx) || !finite(dy) || (type==='move' && !dx && !dy)) badOp()
          if (type==='copy') {
            do { next.id = `E-${String(serial++).padStart(3,'0')}` } while (original.has(next.id))
          }
          next.cx += dx; next.cy += dy
          break
        }
      }
      check(next)
      active.set(next.id,next)
      changed.add(next.id)
    }
  }
  const affectedIds = [...changed].filter(id => {
    const a = original.get(id), b = active.get(id)
    return !a || !b || ['cx','cy','rotation','w','h','locked'].some(k => a[k]!==b[k])
  })
  if (!affectedIds.length) fail('NO_CHANGE','操作未产生变化。')
  scene.instances = [...active.values()]
  const snapshot = map => structuredClone(affectedIds.filter(id=>map.has(id)).map(id=>map.get(id)))
  return {scene,affectedIds,before:snapshot(original),after:snapshot(active),conflicts:[],summary:`${verbs.join('、')}：${affectedIds.length} 个对象`}
}
