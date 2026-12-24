import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const workerMethods = new Set([
  'config.get', 'resources.resolve', 'nodes.read', 'assets.resolve', 'assets.openOriginal',
  'assets.putDerived', 'assets.readPixels', 'streams.read', 'streams.write', 'streams.seal', 'streams.close',
  'jobs.progress', 'jobs.checkpoint', 'jobs.operator', 'reviews.request',
]);
const MiB = 1024 ** 2;
const failure = code => Object.assign(new Error(code), { code });

export async function runWorker({ source, ctx, call, signal, memoryMiB = 128, timeoutMs = 30000,
  workerPath = fileURLToPath(new URL('./worker.cjs', import.meta.url)) }) {
  if (signal?.aborted) throw failure('CANCELLED');
  if (typeof source !== 'string' || !Number.isInteger(memoryMiB) || memoryMiB < 16 || memoryMiB > 128 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw failure('INVALID_ARGUMENT');
  const context = JSON.stringify(ctx);
  if (Buffer.byteLength(context) > MiB || Buffer.byteLength(source) > memoryMiB * MiB) throw failure('LIMIT_EXCEEDED');

  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true,
      env: { ELECTRON_RUN_AS_NODE: '1' }, execArgv: ['--max-old-space-size=128'],
    });
    let finished = false;
    const finish = (code, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.kill('SIGKILL');
      if (code) reject(failure(code));
      else resolve(result);
    };
    const abort = () => finish('CANCELLED');
    const failed = () => finish('WORKER_FAILED');
    const timer = setTimeout(() => finish('TIMEOUT'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', failed).once('exit', failed);
    function send(message) {
      if (!finished) child.send(message, error => { if (error) failed(); });
    }
    child.on('message', async message => {
      if (finished) return;
      if (message.type === 'result') return finish(null, message.value);
      if (message.type === 'timeout') return finish('TIMEOUT');
      if (message.type !== 'call') return failed();
      const { id, method, params, bytes } = message;
      const requestId = randomUUID();
      try {
        if (!workerMethods.has(method)) throw failure('PERMISSION_DENIED');
        if (!params || typeof params !== 'object' || Array.isArray(params) ||
            (bytes !== undefined && (!(bytes instanceof Uint8Array) || bytes.length > MiB || method !== 'streams.write')) ||
            (method === 'streams.write' && (!bytes || bytes.length !== params.length))) throw failure('INVALID_ARGUMENT');
        let data = await call(method, params, bytes);
        if (finished) return;
        let frame;
        if (['streams.read','assets.readPixels'].includes(method) && data?.bytes instanceof Uint8Array) {
          if (data.bytes.length > MiB) throw failure('LIMIT_EXCEEDED');
          ({ bytes: frame, ...data } = data);
        }
        const json = JSON.stringify({ ok: true, requestId, data: data ?? {} });
        if (Buffer.byteLength(json) > MiB) throw failure('LIMIT_EXCEEDED');
        send({ id, json, frame });
      } catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z_0-9]{1,64}$/.test(error.code) ? error.code : 'WORKER_FAILED';
        send({ id, json: JSON.stringify({ ok: false, requestId, error: { code, message: code, retryable: false } }) });
      }
    });
    send({ source, context, memoryMiB, timeoutMs });
  });
}
