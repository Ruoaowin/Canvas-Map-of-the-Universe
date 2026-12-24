// The index depends only on identity, stack membership and order, not positions.
// Ties intentionally keep the first card in document order, as the renderer does.
export function indexCanvasStacks(cards) {
  const stacks = new Map()
  for (const card of cards) {
    const key = card.resultStackId
    if (!key) continue
    if (!stacks.has(key)) stacks.set(key, { top: card, members: [] })
    const stack = stacks.get(key)
    stack.members.push(card)
    if (Number(card.resultStackOrder || 0) > Number(stack.top.resultStackOrder || 0)) stack.top = card
  }
  return stacks
}

const cardFields = ['cx','cy','cw','ch','sp','frameId','_manualSize','_promptHeightCustomized']
const frameFields = ['x','y','w','h']
const sameField = (a,b,key) => Object.hasOwn(a,key) === Object.hasOwn(b,key) && Object.is(a[key],b[key])

function readEntry(item, frame) {
  const fields = {}
  for (const key of frame ? frameFields : cardFields) {
    if (Object.hasOwn(item,key)) fields[key] = item[key]
  }
  return {id:item.id, frame, stack:item.resultStackId, order:item.resultStackOrder, group:item.groupId, fields}
}

// Only retain primitive values, not DOM nodes or reactive media objects.
export function captureGeometry(context, ids, frameId) {
  const entries = new Map()
  for (const id of ids) {
    if (entries.has(String(id))) continue
    const card = context.card(id)
    if (!card) return null
    const members = context.stacks.get(card.resultStackId)?.members || [card]
    for (const member of members) entries.set(String(member.id),readEntry(member,false))
  }
  const snapshot = { epoch:context.epoch, cards:[...entries.values()], frame:null }
  if (frameId != null) {
    const frame = context.frame(frameId)
    if (!frame) return null
    snapshot.frame = readEntry(frame,true)
  }
  return snapshot
}

function resolve(entry, context) {
  return entry.frame ? context.frame(entry.id) : context.card(entry.id)
}

export function geometryMatches(snapshot, context, checkValues = true) {
  if (!snapshot || snapshot.epoch !== context.epoch) return false
  const counts = new Map()
  for (const entry of snapshot.cards) {
    const card = context.card(entry.id)
    if (!card || card.resultStackId !== entry.stack || card.resultStackOrder !== entry.order || card.groupId !== entry.group) return false
    if (entry.stack) counts.set(entry.stack,(counts.get(entry.stack)||0)+1)
    if (checkValues && !cardFields.every(key => sameField(card,entry.fields,key))) return false
  }
  for (const [id,n] of counts) if (context.stacks.get(id)?.members.length !== n) return false
  if (snapshot.frame) {
    const frame = context.frame(snapshot.frame.id)
    if (!frame || (checkValues && !frameFields.every(key => sameField(frame,snapshot.frame.fields,key)))) return false
  }
  return true
}

// Build after model commit. Validate all targets before writing any of them;
// asynchronous inserts, content changes and the camera are never replayed.
export function geometryCommand(snapshot, getContext, label, meta, onChange, onConflict) {
  const ctx = getContext()
  if (!geometryMatches(snapshot,ctx,false)) return null
  const changes = []
  const entries = snapshot.frame ? [...snapshot.cards,snapshot.frame] : snapshot.cards
  for (const entry of entries) {
    const after = readEntry(resolve(entry,ctx),entry.frame).fields
    const keys = (entry.frame ? frameFields : cardFields).filter(k => !sameField(entry.fields,after,k))
    if (keys.length) changes.push({entry,keys,before:entry.fields,after})
  }
  if (!changes.length) return null
  const affected = changes.filter(change => !change.entry.frame).map(change => change.entry.id)
  function apply(from,to) {
    const current = getContext()
    if (!geometryMatches(snapshot,current,false) || !changes.every(change => {
      const item = resolve(change.entry,current)
      return change.keys.every(key => sameField(item,change[from],key))
    })) {
      onConflict?.()
      return false
    }
    for (const change of changes) {
      const item = resolve(change.entry,current), values = change[to]
      for (const key of change.keys) {
        if (Object.hasOwn(values,key)) item[key] = values[key]
        else delete item[key]
      }
    }
    onChange?.(affected)
    return true
  }
  return {label,meta,affected,undo:()=>apply('after','before'),redo:()=>apply('before','after')}
}
