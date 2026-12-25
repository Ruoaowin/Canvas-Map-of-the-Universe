/**
 * Local audio rhythm measurement. The code estimates a periodic onset candidate from
 * actual PCM samples; it does not transcribe, identify lyrics, or claim that a
 * candidate is the only musically valid tempo.
 */

const SR = 16_000
const HOP = 80
const N = 1024
const WINDOW = (() => {
  const out = new Float64Array(N)
  for (let i = 0; i < N; i++) out[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))
  return out
})()

function fftMagnitude(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t
      t = im[i]; im[i] = im[j]; im[j] = t
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const wRe = Math.cos(angle), wIm = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2
        const xr = re[b] * curRe - im[b] * curIm
        const xi = re[b] * curIm + im[b] * curRe
        re[b] = re[a] - xr; im[b] = im[a] - xi
        re[a] += xr; im[a] += xi
        const nextRe = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = nextRe
      }
    }
  }
  const mag = new Float64Array(n / 2 + 1)
  for (let k = 0; k < mag.length; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k])
  return mag
}

export function rhythmFromFloats(floats, { sampleRate = SR } = {}) {
  if (sampleRate !== SR) throw new Error('audio analysis expects 16 kHz mono PCM')
  let sumSq = 0, peak = 0
  for (let i = 0; i < floats.length; i++) {
    const v = floats[i]
    sumSq += v * v
    if (Math.abs(v) > peak) peak = Math.abs(v)
  }
  const rms = floats.length ? Math.sqrt(sumSq / floats.length) : 0
  const base = { sampleRate, samples: floats.length, durationS: floats.length / SR, rms: Number(rms.toFixed(6)), peak: Number(peak.toFixed(6)) }
  if (floats.length < N * 2 || rms < 1e-4 || peak < 1e-3) {
    return { ...base, status: 'silent_or_too_short', bpmEstimate: null, reason: rms < 1e-4 || peak < 1e-3 ? '音轨近乎静音，没有可用于估计的速度证据。' : '音轨过短，无法取得稳定起音周期。', candidates: [] }
  }
  const frames = Math.floor((floats.length - N) / HOP) + 1
  const flux = new Float64Array(frames)
  let prev = null
  const re = new Float64Array(N), im = new Float64Array(N)
  for (let f = 0; f < frames; f++) {
    const offset = f * HOP
    for (let i = 0; i < N; i++) { re[i] = floats[offset + i] * WINDOW[i]; im[i] = 0 }
    const mag = fftMagnitude(re, im)
    const logmag = new Float64Array(mag.length)
    for (let k = 0; k < mag.length; k++) logmag[k] = Math.log1p(100 * mag[k])
    if (prev) {
      let sum = 0
      for (let k = 0; k < mag.length; k++) { const d = logmag[k] - prev[k]; if (d > 0) sum += d }
      flux[f] = sum
    }
    prev = logmag
  }
  // Remove a short local mean; retain only positive onset strength.
  const env = new Float64Array(frames)
  const half = 15
  let running = 0
  for (let i = 0; i < Math.min(frames, half); i++) running += flux[i]
  let count = Math.min(frames, half)
  for (let i = 0; i < frames; i++) {
    const hi = i + half
    if (hi < frames) { running += flux[hi]; count++ }
    const lo = i - half - 1
    if (lo >= 0) { running -= flux[lo]; count-- }
    env[i] = Math.max(0, flux[i] - running / Math.max(1, count))
  }
  let mean = 0
  for (const value of env) mean += value
  mean /= frames
  const centered = new Float64Array(frames)
  for (let i = 0; i < frames; i++) centered[i] = env[i] - mean
  let ac0 = 0
  for (const value of centered) ac0 += value * value
  if (!(ac0 > 0)) return { ...base, status: 'no_onset', bpmEstimate: null, reason: '未检测到可用的起音变化。', candidates: [] }
  const maxLag = Math.min(Math.floor(frames * 0.7), Math.round(SR / HOP * 1.5))
  const ac = new Float64Array(maxLag + 1)
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0
    for (let i = lag; i < frames; i++) sum += centered[i] * centered[i - lag]
    ac[lag] = sum / ac0
  }
  const peaks = []
  const minPeakLag = Math.round(0.20 * SR / HOP)
  for (let lag = Math.max(2, minPeakLag); lag < maxLag; lag++) {
    if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1]) {
      const periodS = lag * HOP / SR
      peaks.push({ lag, periodS: Number(periodS.toFixed(4)), autocorrelation: Number(ac[lag].toFixed(5)), bpm: Number((60 / periodS).toFixed(2)) })
    }
  }
  peaks.sort((a, b) => b.autocorrelation - a.autocorrelation)
  const candidates = peaks.slice(0, 8)
  // Beat candidates are limited to a musically plausible interval (0.30–1.50 s).
  const beatPeaks = peaks.filter(p => p.lag >= Math.round(0.30 * SR / HOP) && p.lag <= Math.round(1.0 * SR / HOP))
  if (!beatPeaks.length || beatPeaks[0].autocorrelation < 0.08) {
    return { ...base, status: 'no_stable_period', bpmEstimate: null, reason: '起音强度序列没有稳定周期；不为该片强行指定 BPM。', candidates, tempoConfidence: 'insufficient' }
  }
  let chosen = beatPeaks[0]
  // Alternating strong/weak beats can make the two-beat autocorrelation stronger.
  // Prefer the faster supported subdivision, and publish the ambiguity explicitly.
  for (let guard = 0; guard < 2; guard++) {
    const halfLag = chosen.lag / 2
    if (halfLag < Math.round(0.30 * SR / HOP)) break
    const near = peaks.find(p => Math.abs(p.lag - halfLag) <= 2)
    if (near && near.autocorrelation >= chosen.autocorrelation * 0.70) chosen = near
    else break
  }
  const bpmEstimate = Number(chosen.bpm.toFixed(1))
  const halfAlternative = chosen.lag < Math.round(0.55 * SR / HOP) ? Number((chosen.bpm / 2).toFixed(1)) : null
  return {
    ...base,
    status: 'estimated',
    hopS: HOP / SR,
    windowSamples: N,
    onsetEnvelopeFrames: frames,
    bpmEstimate,
    beatPeriodS: chosen.periodS,
    autocorrelationAtChosen: chosen.autocorrelation,
    tempoConfidence: chosen.autocorrelation >= 0.2 ? 'moderate' : chosen.autocorrelation >= 0.1 ? 'weak' : 'very_weak',
    halfTempoAlternativeBpm: halfAlternative,
    ambiguity: halfAlternative ? '半速与倍速计拍均有可能；本次选择较快细分拍，因为半周期位置同样具有自相关峰值。' : '未选入八度歧义备选；仍仅是周期性估计。',
    candidates,
    reason: chosen.autocorrelation < 0.1 ? '仅有弱周期证据，BPM 只能作为复核候选。' : '起音强度存在自相关峰值。',
  }
}

export function pcmFloat32FromBuffer(buffer) {
  const usable = buffer.length - (buffer.length % 4)
  const out = new Float32Array(usable / 4)
  for (let i = 0; i < out.length; i++) out[i] = buffer.readFloatLE(i * 4)
  return out
}

