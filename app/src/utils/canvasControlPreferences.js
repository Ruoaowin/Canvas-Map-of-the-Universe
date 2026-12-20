import { ref } from 'vue'

const STORAGE_KEY = 'studio.canvas.control-bar-minimum.v1'
export const CANVAS_CONTROL_MIN = 10
export const CANVAS_CONTROL_STEP = 2
// Keep accessibility scaling within the workbench's existing manual camera
// range; 2.4× is the last 0.2× step below that 2.5× ceiling. Rows wrap as needed.
export const CANVAS_CONTROL_MAX = 24

// Store integer tenths to keep manual entry, steps and persistence on one grid.
export function parseCanvasControlMinimum(text) {
  const match = /^(\d+)(?:\.(\d))?\s*×?$/.exec(String(text).trim())
  const value = match ? Number(match[1]) * 10 + Number(match[2] || 0) : NaN
  return Number.isSafeInteger(value) && value >= CANVAS_CONTROL_MIN && value <= CANVAS_CONTROL_MAX &&
    (value - CANVAS_CONTROL_MIN) % CANVAS_CONTROL_STEP === 0 ? value : null
}

export function formatCanvasControlMinimum(tenths) {
  return `${(tenths / 10).toFixed(1)}×`
}

function load() {
  try { return parseCanvasControlMinimum(localStorage.getItem(STORAGE_KEY) ?? '') ?? CANVAS_CONTROL_MIN }
  catch { return CANVAS_CONTROL_MIN }
}

export const canvasControlMinimum = ref(load())

export function setCanvasControlMinimum(tenths) {
  if (!Number.isInteger(tenths) || tenths < CANVAS_CONTROL_MIN || tenths > CANVAS_CONTROL_MAX ||
      (tenths - CANVAS_CONTROL_MIN) % CANVAS_CONTROL_STEP !== 0) return false
  try {
    if (tenths === CANVAS_CONTROL_MIN) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, formatCanvasControlMinimum(tenths))
  } catch { return false }
  canvasControlMinimum.value = tenths
  return true
}
