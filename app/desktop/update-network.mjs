// Dedicated, in-memory Chromium partitions: no app profile cookies and no
// changes to the OS proxy. A direct request does not imply absence of a VPN.
const redirects = new Set([301, 302, 303, 307, 308])

async function cancellable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    const done = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(value => { done(); resolve(value) }, error => { done(); reject(error) })
    if (signal.aborted) abort()
  })
}

export function electronUpdateRequest({ net, session, whenReady }) {
  let sessions
  async function getSessions() {
    await whenReady()
    sessions ??= (async () => {
      const direct = session.fromPartition('studio-update-direct', { cache: false })
      const system = session.fromPartition('studio-update-system', { cache: false })
      await Promise.all([direct.setProxy({ mode: 'direct' }), system.setProxy({ mode: 'system' })])
      return { direct, system }
    })().catch(error => { sessions = undefined; throw error })
    return sessions
  }
  return async (url, { mode = 'system', method = 'GET', signal, headers, redirect }) => {
    signal.throwIfAborted()
    const selected = (await cancellable(getSessions(), signal))[mode]
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const request = net.request({ url, method, headers, session: selected, redirect: 'manual',
        cache: 'no-store', credentials: 'omit', bypassCustomProtocolHandlers: true })
      const cleanup = () => signal.removeEventListener('abort', abort)
      let incoming
      const abort = () => {
        incoming?.destroy(signal.reason)
        request.abort()
        fail(signal.reason)
      }
      const fail = error => { cleanup(); reject(error) }
      request.on('error', fail)
      request.on('abort', () => fail(signal.reason ?? new Error('Request aborted')))
      request.on('redirect', (status, _method, location) => {
        if (redirect === 'error' || !redirects.has(status)) fail(new Error('Unexpected redirect'))
        else { cleanup(); resolve({ status, headers: new Headers({ location }), body: null }) }
        request.abort() // Follow only after the updater checks the destination.
      })
      request.once('response', response => {
        incoming = response
        const values = new Headers()
        for (const [name, entries] of Object.entries(response.headers)) {
          for (const entry of (Array.isArray(entries) ? entries : [entries])) values.append(name, entry)
        }
        // Destroy rather than drain error/redirect responses and aborted downloads.
        response.once('close', cleanup)
        response.once('end', cleanup)
        response.on('error', () => {}) // async iterator also observes errors; abort may precede iteration
        resolve({ status: response.statusCode, ok: response.statusCode >= 200 && response.statusCode < 300,
          headers: values, body: response, dispose() { cleanup(); response.destroy(); request.abort() } })
      })
      signal.addEventListener('abort', abort, { once: true })
      request.end()
    })
  }
}

// Browser routes are distinct even on the same host. Do not repeat a failed
// (mode, endpoint) within a discovery pass; the caller owns the retry budget.
export function routeDiagnostics(route) {
  return { source: route.source, route: route.mode, endpoint: new URL(route.url).hostname }
}

export async function disposeResponse(response) {
  if (response?.dispose) response.dispose()
  else await response?.body?.cancel?.().catch(() => {})
}
