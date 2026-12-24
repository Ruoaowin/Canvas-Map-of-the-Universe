'use strict';
const { getQuickJS } = require('quickjs-emscripten');
const MiB = 1024 ** 2;
const pending = new Map();
let expired = false;
let sent = false;
function done(message) {
  if (sent) return;
  sent = true;
  process.send(message, () => process.exit());
}
function fail() { done({ type: expired ? 'timeout' : 'failed' }); }
process.once('disconnect', () => process.exit());
process.once('message', input => run(input).catch(fail));

// Construct the SDK before evaluating plugin code. The native function is a
// closure argument, never a global, and all values crossing it are copied.
const bootstrap = `(rpc, context) => {
  const parse = JSON.parse, encode = JSON.stringify, Binary = Uint8Array;
  const finite = Number.isFinite;
  function stringify(value) {
    return encode(value, (_, item) => {
      if (typeof item === 'undefined' || typeof item === 'function' || typeof item === 'symbol' ||
          (typeof item === 'number' && !finite(item))) throw Error('Invalid JSON');
      return item;
    });
  }
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  const ctx = freeze(parse(context));
  const sdk = Object.freeze({
    cancelled: () => false, // cancellation tears down this process immediately
    async call(method, params = {}, bytes) {
      if (bytes !== undefined && (!(bytes instanceof Binary) || bytes.length > 1048576))
        throw Error('Invalid frame');
      const result = await rpc(method, stringify(params), bytes === undefined ? undefined : new Binary(bytes).buffer);
      const reply = parse(result.json);
      if (result.frame !== undefined) reply.bytes = new Binary(result.frame);
      return reply;
    }
  });
  return async main => stringify(await main(ctx, sdk));
}`;

async function run({ source, context, memoryMiB, timeoutMs }) {
  const deadline = performance.now() + timeoutMs;
  const runtime = (await getQuickJS()).newRuntime({ memoryLimitBytes: memoryMiB * MiB, maxStackSizeBytes: 384 * 1024 });
  runtime.setInterruptHandler(() => (expired = performance.now() >= deadline));
  const vm = runtime.newContext();
  function unwrap(result) {
    if (result.error) throw Error('Worker failed');
    return result.value;
  }
  function json(handle) {
    if (vm.typeof(handle) !== 'string') throw Error('Invalid JSON');
    const text = vm.getString(handle);
    if (Buffer.byteLength(text) > MiB) throw Error('Message too large');
    return JSON.parse(text);
  }
  let sequence = 0;
  const rpc = vm.newFunction('call', (name, input, frame) => {
    if (pending.size >= 8 || ++sequence > 4096 || vm.typeof(name) !== 'string') throw Error('Invalid call');
    const method = vm.getString(name);
    if (method.length > 128) throw Error('Invalid method');
    const params = json(input);
    let bytes;
    if (vm.typeof(frame) !== 'undefined') {
      bytes = vm.getArrayBuffer(frame).consume(({ value: view }) => {
        if (view.length > MiB) throw Error('Invalid frame');
        return new Uint8Array(view);
      });
    }
    const deferred = vm.newPromise();
    pending.set(sequence, deferred);
    process.send({ type: 'call', id: sequence, method, params, bytes });
    return deferred.handle.dup();
  });
  const factory = unwrap(vm.evalCode(bootstrap, 'sdk.js', { type: 'global' }));
  const invoke = unwrap(vm.callFunction(factory, vm.undefined, rpc, vm.newString(context)));
  const main = unwrap(vm.evalCode(source + '\n;main', 'plugin.js', { type: 'global' }));
  const task = unwrap(vm.callFunction(invoke, vm.undefined, main));

  // One VM per process. Only pump jobs after leaving the native callback;
  // stalled promises without a corresponding host request cannot make progress.
  let scheduled = false;
  function pump() {
    try {
      if (sent || scheduled) return;
      if (runtime.hasPendingJob()) unwrap(runtime.executePendingJobs(32));
      const state = vm.getPromiseState(task);
      if (state.type === 'fulfilled' && !pending.size) return done({ type: 'result', value: json(state.value) });
      if (state.type === 'rejected') return fail();
      if (runtime.hasPendingJob()) {
        scheduled = true;
        setImmediate(() => { scheduled = false; pump(); });
      }
      else if (!pending.size) fail();
    } catch { fail(); }
  }
  process.on('message', ({ id, json, frame }) => {
    try {
      const deferred = pending.get(id);
      pending.delete(id);
      const reply = vm.newObject();
      vm.newString(json).consume(value => vm.setProp(reply, 'json', value));
      if (frame !== undefined) vm.newArrayBuffer(frame).consume(value => vm.setProp(reply, 'frame', value));
      deferred.resolve(reply);
      reply.dispose();
      deferred.dispose();
      pump();
    } catch { fail(); }
  });
  pump();
}
