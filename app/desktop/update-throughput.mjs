// Download heuristics, not a release/security policy. Count bytes after file
// writes and use a monotonic network-wait clock (disk writes are excluded).
export const downloadSpeedPolicy = Object.freeze({
  warmupMs: 5000, windowMs: 8000, sustainMs: 4000, tickMs: 500,
  minimumBps: 64 * 1024, nearEndBytes: 1024 ** 2, nearEndMs: 5000,
  probeBytes: 256 * 1024, probeMs: 2500, probeLimit: 2, gain: 2, savingMs: 5000,
})

export function throughputWindow(policy, initial, clock = () => performance.now()) {
  let accumulated = 0, since = clock(), received = initial, phase = 'waiting'
  let lowSince = null
  const samples = [{ ms: 0, bytes: 0 }]
  let base = 0
  function elapsed() { return accumulated + (phase === 'waiting' ? clock() - since : 0) }
  return {
    writing() {
      if (phase === 'waiting') accumulated = elapsed()
      phase = 'writing'
    },
    committed(offset) {
      received = offset
      phase = 'waiting'
      since = clock()
      samples.push({ ms: accumulated, bytes: offset - initial })
    },
    measure(total) {
      const ms = elapsed(), bytes = received - initial
      const cutoff = ms - policy.windowMs
      while (base + 1 < samples.length && samples[base + 1].ms <= cutoff) base++
      if (base > 1024) { samples.splice(0, base); base = 0 }
      // Include only bytes newly committed in the trailing window. For the
      // warmup phase the denominator is bounded by actual elapsed time.
      const rate = Math.round((bytes - samples[base].bytes) * 1000 / Math.max(1, Math.min(ms, policy.windowMs)))
      const remaining = total - received
      const eligible = phase === 'waiting' && ms >= policy.warmupMs + policy.windowMs && remaining > policy.nearEndBytes &&
        (rate === 0 || remaining * 1000 / rate > policy.nearEndMs)
      if (phase === 'waiting') {
        if (eligible && rate > 0 && rate < policy.minimumBps) lowSince ??= ms
        else lowSince = null // Stalls have their own timeout; writes freeze the observation clock.
      }
      return { elapsedMs: Math.round(ms), bytes, received, bps: rate, writing: phase === 'writing',
        slow: lowSince !== null && ms - lowSince >= policy.sustainMs }
    },
  }
}

export function worthwhileSwitch(policy, current, alternative, size) {
  const remaining = size - current.received
  if (!current.slow || current.writing || alternative.bps < Math.max(policy.minimumBps, current.bps * policy.gain)) return false
  // A faster sample is not enough: a different route may need the whole file.
  const remainingMs = remaining * 1000 / current.bps
  const freshMs = alternative.ms + size * 1000 / alternative.bps
  return remainingMs - freshMs >= policy.savingMs && remainingMs >= freshMs * 1.25
}
