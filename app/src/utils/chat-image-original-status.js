export function imageStatusKey(scope, entryKey) {
  return JSON.stringify([scope.owner,scope.project,scope.session,scope.thread,scope.account,entryKey])
}

export function createImageOriginalStatus(unavailable) {
  const pending = new Map()
  return {
    begin(key) {
      const check = Symbol()
      pending.set(key, check)
      return check
    },
    finish(key, check, result) {
      if (pending.get(key) !== check) return
      pending.delete(key)
      if (result === 'missing') unavailable.add(key)
      if (result === 'available') unavailable.delete(key)
    },
    markMissing(key) {
      pending.delete(key)
      unavailable.add(key)
    },
    cancelPending() { pending.clear() },
  }
}
