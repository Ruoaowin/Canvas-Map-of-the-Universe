import test from 'node:test';
import { Script } from 'node:vm';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { createPhotoshop } from './photoshop.mjs';

const id = { projectId: 'p', nodeId: 'n', requestId: 'request' };
const name = '图"});alert(1);//\u2028中文';
const input = { ...id, width: 4, height: 4, ppi: 300, format: 'psd', layers: [{ assetRef: 'pa_test', name, group: '组' }] };
const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: 'red' } }).png().toBuffer();
async function fake({ output, preview, script }) {
  new Script(script); // Parse only; never execute JSX.
  assert.ok(!script.includes('alert(1)'));
  assert.ok(!script.includes(name) && !script.includes('pa_test') && !script.includes('RUN_CALLER'));
  assert.ok(script.includes('app.preferences.rulerUnits=units'));
  await writeFile(output, Buffer.from(output.endsWith('.psd') ? '38425053' : '49492a00', 'hex'));
  await writeFile(preview, png);
  return `4:4:300:${encodeURIComponent(name)}|${encodeURIComponent('组')}|0|0`;
}
async function fixture(t, adapter, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ps-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const init = () => createPhotoshop({ dir, read: () => png, adapter, ...options });
  return { ...init(), init };
}
async function until(ps, status) {
  for (let i = 0; i < 300; i++) {
    const state = await ps.get(id);
    if (state.status === status) return state;
    await delay(10);
  }
  assert.fail(JSON.stringify(await ps.get(id)));
}
for (const format of ['psd', 'tif']) test(`${format}: duplicate, locked, persisted proof`, async t => {
  let calls = 0;
  const ps = await fixture(t, p => { calls++; return fake(p); });
  const request = { ...input, format, script: 'RUN_CALLER' };
  await Promise.all([ps.start(request), ps.start(request)]);
  assert.equal(ps.busy(), true);
  await assert.rejects(ps.start({ ...request, requestId: 'second' }), { code: 'BUSY' });
  await assert.rejects(ps.start({ ...request, ppi: 72 }), { code: 'CONFLICT' });
  await until(ps, 'completed');
  assert.equal(ps.busy(), false);
  const reopened = ps.init();
  assert.equal((await reopened.start(request)).progress, 100);
  assert.equal(calls, 1);
  const files = await reopened.files(id);
  assert.deepEqual(files.map(f => f.filename), [`proof.${format}`, 'composite.png', 'verification.json']);
  assert.equal(JSON.parse(files[2].buffer).layers[0].name, name);
  await assert.rejects(ps.files({ ...id, projectId: 'other' }), { code: 'NOT_FOUND' });
});
test('invalid input, mismatched readback and no resubmission', async t => {
  const ps = await fixture(t, () => '4:4:72:wrong');
  await assert.rejects(ps.start({ ...input, layers: [{ name, assetRef: '../bad' }] }), { code: 'INVALID_ARGUMENT' });
  await ps.start(input);
  assert.equal((await until(ps, 'failed')).error, 'VERIFY_FAILED');
  assert.equal((await ps.start(input)).status, 'failed');
  await assert.rejects(ps.files(id), { code: 'NOT_READY' });
});
test('timeout retains lock and accepts late result', async t => {
  let resume;
  const gate = new Promise(r => { resume = r; });
  const ps = await fixture(t, async p => { await gate; return fake(p); }, { timeoutMs: 300 });
  await ps.start(input);
  assert.equal((await until(ps, 'unknown')).error, 'TIMEOUT');
  assert.equal((await ps.start(input)).status, 'unknown');
  await assert.rejects(ps.start({ ...input, requestId: 'second' }), { code: 'BUSY' });
  resume();
  await until(ps, 'completed');
});
test('cancel before dispatch never opens COM', async t => {
  let calls = 0;
  const ps = await fixture(t, () => { calls++; }, { read: async () => { await delay(25); return png; } });
  await ps.start(input);
  assert.equal((await ps.cancel(id)).status, 'cancelled');
  await delay(50);
  assert.equal(calls, 0);
  assert.equal((await ps.init().get(id)).status, 'cancelled');
});
