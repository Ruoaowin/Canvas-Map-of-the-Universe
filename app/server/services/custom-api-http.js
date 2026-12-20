import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { customApiError } from './user-custom-api-service.js';

export function isPublicApiAddress(address) {
  const value = String(address).toLowerCase();
  if (isIP(value) === 4) {
    const [a, b] = value.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && [18, 19, 51].includes(b)) || (a === 203 && b === 0));
  }
  if (isIP(value) === 6) return /^2[0-9a-f]{3}:/.test(value) && !value.startsWith('2001:db8:');
  return false;
}

/** Resolve once and pin the validated address to the TLS connection. */
export async function customApiRequest(urlValue, options = {}) {
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || url.username || url.password) throw customApiError('只支持公开 HTTPS 服务', 'CUSTOM_API_HOST_BLOCKED');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(row => !isPublicApiAddress(row.address))) throw customApiError('服务地址不能指向内部网络', 'CUSTOM_API_HOST_BLOCKED');
  const pinned = addresses[0];
  const request = new Request(url, { method: options.method || 'GET', headers: options.headers, body: options.body, signal: options.signal });
  const buffer = options.body === undefined ? null : Buffer.from(await request.arrayBuffer());
  const headers = Object.fromEntries(request.headers);
  if (buffer) headers['content-length'] = String(buffer.length);
  options.beforeSend?.();
  return new Promise((resolve, reject) => {
    const call = https.request(url, {
      method: request.method, headers, signal: options.signal,
      ...(options.redirect === 'manual' ? { agent: false } : {}),
      lookup: (_host, opts, callback) => opts?.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family),
    }, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && options.redirect !== 'manual') {
        response.resume();
        reject(customApiError('上游重定向被拒绝，请填写最终服务地址', 'CUSTOM_API_REDIRECT_BLOCKED'));
        return;
      }
      const hasBody = request.method !== 'HEAD' && ![204, 205, 304].includes(response.statusCode);
      if (!hasBody) response.resume();
      resolve(new Response(hasBody ? Readable.toWeb(response) : null, {
        status: response.statusCode,
        headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => typeof value === 'string')),
      }));
    });
    call.on('error', () => reject(customApiError(options.signal?.aborted ? '请求已停止或超时' : '自定义服务连接失败，请检查地址', 'CUSTOM_API_CONNECTION_FAILED', 502)));
    if (buffer) call.write(buffer);
    call.end();
  });
}

export function customApiUpstreamError(status, diagnostic = '') {
  if (status === 413) return customApiError('上游服务的请求体积超限（HTTP 413），请减小上传内容或检查渠道的请求大小限制。', 'CUSTOM_API_UPSTREAM_413', 502);
  if (/QuotaRound|quota conversion.*overflow/i.test(diagnostic)) return customApiError('上游额度换算溢出，请在自己的 API 服务调整额度或切换服务', 'CUSTOM_API_UPSTREAM_QUOTA_OVERFLOW', 502);
  const base = status === 401 || status === 403 ? '上游认证失败，请检查 API Key 和访问权限' : status === 402 ? '上游余额不足，请在自己的 API 服务充值' : status === 404 ? '上游模型或请求接口不存在，请修改配置' : status === 429 ? '上游请求受限，请稍后重试' : '自定义服务请求失败，请检查模型和接口模板';
  // 带上真实状态码和上游的一句话说明，否则只剩通用提示，分不清是协议不兼容还是模型名不对。
  const detail = String(diagnostic || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  return customApiError(`${base}（HTTP ${status}${detail ? `：${detail}` : ''}）`, 'CUSTOM_API_UPSTREAM_' + status, 502);
}
