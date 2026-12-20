import { createHash, randomBytes } from 'node:crypto'

const TOKEN_KEY = 'studio-platform-account'
const API_PATH = /^\/(?:api|auth)\//
const APPROVAL_HOSTS = new Set(['desktop.walangx.cn', 'walangx.cn', 'www.walangx.cn'])

function platformError(message, code, status = 502) {
  return Object.assign(new Error(message), { code, status })
}

export function createDesktopPlatform({
  vault,
  cloudOrigin = 'https://walangx.cn',
  openExternal = async () => {},
  fetchImpl = fetch,
  now = () => Date.now(),
}) {
  const origin = new URL(cloudOrigin).origin
  const durable = { get: id => vault.get(id), set: (id, value) => vault.set(id, value), delete: id => vault.delete(id) }
  let account = null
  let device = null
  let token = ''
  let refreshPromise
  let pollPromise
  let epoch = 0
  let memorySession = 0
  let disconnecting = false
  let starting = 0

  function send(path, init = {}) {
    if (!API_PATH.test(path) || path.includes('\\') || path.includes('#')) {
      throw platformError('平台接口路径无效', 'PLATFORM_PATH', 400)
    }
    const url = new URL(path, origin)
    if (url.origin !== origin) throw platformError('平台接口地址无效', 'PLATFORM_PATH', 400)
    const redirect = init.redirect === 'manual' && (!init.method || init.method === 'GET')
      && /^\/api\/canvas\/images\/[A-Za-z0-9_-]{1,128}$/.test(path) ? 'manual' : 'error'
    const deadline = AbortSignal.timeout(30_000)
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    return fetchImpl(url, { ...init, redirect, signal })
  }

  async function json(path, body, headers, method = 'POST') {
    const response = await send(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(headers || {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { response, data: await response.json().catch(() => ({})) }
  }

  async function saved() {
    const value = await durable.get(TOKEN_KEY)
    if (!value) return null
    try { return JSON.parse(value) } catch { return null }
  }

  async function identity(accessToken) {
    const { response, data } = await json('/auth/me', undefined, { Authorization: 'Bearer ' + accessToken }, 'GET')
    if (!response.ok || !data.id) throw platformError('无法读取哇浪账号，请重新登录', 'PLATFORM_ACCOUNT', response.status)
    return { id: String(data.id), name: String(data.name || data.email || '哇浪用户') }
  }

  async function start() {
    if (device && now() < device.expiresAt) return publicDevice()
    const activeEpoch = epoch
    const verifier = randomBytes(48).toString('base64url')
    const codeChallenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    starting += 1
    const { response, data } = await json('/api/desktop-auth/device/start', {
      codeChallenge,
      deviceName: '浪浪创意工作台 · Windows',
      client: 'walangx-studio',
    }).finally(() => { starting -= 1 })
    if (!response.ok || !data.deviceCode || !data.userCode) throw platformError('平台授权暂不可用，请稍后重试', 'PLATFORM_DEVICE_START')
    if (activeEpoch !== epoch) throw platformError('授权已取消', 'PLATFORM_DEVICE_CANCELLED', 409)
    const approval = new URL(data.verificationUriComplete)
    if (approval.protocol !== 'https:' || (!APPROVAL_HOSTS.has(approval.hostname) && approval.origin !== origin)
      || approval.username || approval.password || approval.pathname !== '/connect') {
      throw platformError('平台授权页地址无效', 'PLATFORM_DEVICE_URL')
    }
    device = {
      verifier,
      code: String(data.deviceCode),
      userCode: String(data.userCode),
      approval: approval.href,
      expiresAt: now() + 1000 * Math.max(1, Number(data.expiresIn) || 600),
      interval: Math.max(3, Number(data.interval) || 3),
      nextPollAt: 0,
    }
    await openExternal(device.approval)
    return publicDevice()
  }

  function publicDevice() {
    return device && { userCode: device.userCode, expiresAt: device.expiresAt, interval: device.interval, status: 'pending' }
  }

  async function pollDevice() {
    const current = device
    const activeEpoch = epoch
    if (!current || now() >= current.expiresAt) {
      device = null
      return { status: 'expired' }
    }
    if (now() < current.nextPollAt) return publicDevice()
    current.nextPollAt = now() + current.interval * 1000
    const { response, data } = await json('/api/desktop-auth/device/token', { deviceCode: current.code, codeVerifier: current.verifier })
    if (epoch !== activeEpoch || current !== device) return { status: 'cancelled' }
    if (data.code === 'AUTHORIZATION_PENDING' || data.code === 'SLOW_DOWN') return publicDevice()
    if (data.code === 'ACCESS_DENIED' || data.code === 'EXPIRED_TOKEN') {
      device = null
      return { status: data.code === 'ACCESS_DENIED' ? 'denied' : 'expired' }
    }
    if (!response.ok || !data.accessToken || !data.refreshToken) throw platformError('平台授权未完成，请重新开始', 'PLATFORM_DEVICE_TOKEN', response.status)
    const profile = await identity(data.accessToken)
    if (epoch !== activeEpoch || current !== device) return { status: 'cancelled' }
    await durable.set(TOKEN_KEY, JSON.stringify({ account: profile, refreshToken: data.refreshToken }))
    if (epoch !== activeEpoch || current !== device) return { status: 'cancelled' }
    memorySession += 1
    account = profile
    token = data.accessToken
    device = null
    return { status: 'connected', account }
  }

  async function poll() {
    if (!pollPromise) pollPromise = pollDevice().finally(() => { pollPromise = null })
    return pollPromise
  }

  async function refresh() {
    if (refreshPromise) return refreshPromise
    const activeEpoch = epoch
    refreshPromise = (async () => {
      const state = await saved()
      if (!state?.refreshToken) throw platformError('请先登录哇浪平台', 'PLATFORM_LOGIN_REQUIRED', 401)
      const { response, data } = await json('/auth/refresh', { refreshToken: state.refreshToken })
      if (activeEpoch !== epoch) throw platformError('平台账号已退出', 'PLATFORM_LOGIN_REQUIRED', 401)
      if (!response.ok || !data.accessToken || !data.refreshToken) {
        if (response.status === 401) {
          memorySession += 1
          await durable.delete(TOKEN_KEY)
          account = null
          token = ''
        }
        throw platformError('平台会话不可用，请检查网络或重新登录', 'PLATFORM_SESSION', response.status)
      }
      await durable.set(TOKEN_KEY, JSON.stringify({ account: state.account, refreshToken: data.refreshToken }))
      if (activeEpoch !== epoch) throw platformError('平台账号已退出', 'PLATFORM_LOGIN_REQUIRED', 401)
      token = data.accessToken
      account = state.account
      return token
    })().finally(() => { refreshPromise = null })
    return refreshPromise
  }

  async function request(path, init = {}) {
    const { expectedAccountId, assertAttachmentAccount, ...requestInit } = init
    const requestEpoch = epoch
    function verifyAccount() {
      assertAttachmentAccount?.()
      if (requestEpoch !== epoch || (expectedAccountId && expectedAccountId !== account?.id)) {
        throw platformError('平台账号已切换', 'PLATFORM_ACCOUNT_CHANGED', 409)
      }
    }
    const current = token || await refresh()
    verifyAccount()
    const headers = new Headers(requestInit.headers)
    headers.set('Authorization', 'Bearer ' + current)
    const response = await send(path, { ...requestInit, headers })
    if (response.status !== 401) return response
    await response.body?.cancel().catch(() => {})
    const access = token !== current && token ? token : await refresh()
    verifyAccount()
    headers.set('Authorization', 'Bearer ' + access)
    return send(path, { ...requestInit, headers })
  }

  async function disconnect() {
    epoch += 1
    memorySession += 1
    disconnecting = true
    device = null
    try {
      const inflight = [pollPromise, refreshPromise].filter(Boolean)
      if (inflight.length) await Promise.allSettled(inflight)
      const state = await saved()
      const oldToken = token
      token = ''
      account = null
      await durable.delete(TOKEN_KEY)
      if (oldToken && state?.refreshToken) {
        void json('/auth/logout', { refreshToken: state.refreshToken }, { Authorization: 'Bearer ' + oldToken }).catch(() => {})
      }
      return { connected: false, account: null }
    } finally { disconnecting = false }
  }

  return {
    start,
    poll,
    request,
    disconnect,
    // Bind a conversation to the account generation present at HTTP arrival.
    captureMemorySession: () => disconnecting ? null : memorySession,
    // Unlike status(), this is an authenticated principal, never just a cached display profile.
    async memoryAccount(activeSession = memorySession) {
      const sameSession = () => !disconnecting && activeSession === memorySession;
      if (!sameSession() || (!token && !(await saved())?.refreshToken) || !sameSession()) return null;
      try {
        // Check the current token against the established /auth/me endpoint. No memory data is sent.
        const response = await request('/auth/me');
        const profile = await response.json().catch(() => null);
        if (!sameSession()) return null;
        if (!response.ok || typeof profile?.id !== 'string' || !profile.id || profile.id !== account?.id) {
          if ([401,403].includes(response.status) || (response.ok && profile?.id !== account?.id)) memorySession += 1;
          return null;
        }
        const accountId = profile.id;
        const isCurrent = () => sameSession() && Boolean(token) && account?.id === accountId;
        return isCurrent() ? { id:accountId, realm:origin, isCurrent } : null;
      } catch { return null; }
    },
    // A display profile from status() is not proof of the attachment principal.
    // The closure also invalidates requests already in flight across A → B → A.
    async captureAttachmentAccount() {
      const transitioning = () => disconnecting || starting > 0 || Boolean(device && now() < device.expiresAt);
      if (transitioning()) throw platformError('平台账号尚未确认，请稍后重试。', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE', 503);
      const session = memorySession;
      const assertCurrent = () => {
        if (transitioning() || session !== memorySession) {
          throw platformError('平台账号已切换，请重新提交素材。', 'DESKTOP_AGENT_ACCOUNT_CHANGED', 409);
        }
      };
      const storedToken = await durable.get(TOKEN_KEY);
      assertCurrent();
      if (!token && !storedToken && !account) return { account:'', assertCurrent };
      const response = await request('/auth/me', { assertAttachmentAccount:assertCurrent, signal:AbortSignal.timeout(8000) });
      const profile = await response.json();
      assertCurrent();
      const id = profile?.id == null ? '' : String(profile.id);
      if (!response.ok || !id || id !== account?.id) {
        throw platformError('无法确认当前平台账号，请稍后重试。', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE', 503);
      }
      return { account:id, assertCurrent };
    },
    openApproval: () => device ? openExternal(device.approval) : null,
    async status() {
      account ||= (await saved())?.account || null
      return { connected: Boolean(account), account, pending: publicDevice() }
    },
  }
}
