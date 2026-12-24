/**
 * Small, framework-agnostic command history for the canvas.
 * Commands own their before/after snapshots so callers can keep media and
 * billing side effects outside the history layer.
 */
export function createCanvasCommandHistory(options = {}) {
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 80))
  let undoStack = []
  let redoStack = []

  function normalizeCommand(command) {
    if (!command || typeof command !== 'object') return null
    if (typeof command.undo !== 'function' || typeof command.redo !== 'function') return null
    return {
      id: String(command.id || `canvas_cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`),
      label: String(command.label || '画布操作'),
      undo: command.undo,
      redo: command.redo,
      meta: command.meta && typeof command.meta === 'object' ? { ...command.meta } : {},
    }
  }

  function push(command) {
    const normalized = normalizeCommand(command)
    if (!normalized) return false
    undoStack = [...undoStack, normalized].slice(-limit)
    redoStack = []
    return true
  }

  function undo() {
    const command = undoStack.at(-1)
    if (!command) return null
    // A local command can be invalidated by a concurrent structural change.
    // A veto must leave BOTH stacks untouched. Legacy commands return void.
    if (command.undo() === false) return null
    undoStack = undoStack.slice(0, -1)
    redoStack = [...redoStack, command].slice(-limit)
    return command
  }

  function redo() {
    const command = redoStack.at(-1)
    if (!command) return null
    if (command.redo() === false) return null
    redoStack = redoStack.slice(0, -1)
    undoStack = [...undoStack, command].slice(-limit)
    return command
  }

  function clear() {
    undoStack = []
    redoStack = []
  }

  function snapshot() {
    return {
      undo: undoStack.map(({ id, label, meta }) => ({ id, label, meta: { ...meta } })),
      redo: redoStack.map(({ id, label, meta }) => ({ id, label, meta: { ...meta } })),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    }
  }

  return {
    push,
    undo,
    redo,
    clear,
    snapshot,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
  }
}

export function createCanvasStateCommand({ id, label, before, after, apply, meta = {} }) {
  if (typeof apply !== 'function') return null
  return {
    id,
    label,
    meta: meta && typeof meta === 'object' ? { ...meta } : {},
    undo: () => apply(before),
    redo: () => apply(after),
  }
}
