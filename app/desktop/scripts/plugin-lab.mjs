import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { createCanvasProjectService } from '../../server/services/canvas-project-service.js';
import { openAssets, openStore } from '../service/store.js';
import { hash } from '../service/plugins/contracts.mjs';
import { createPluginHost } from '../service/plugins/host.mjs';
import { packDirectory } from '../service/plugins/packages.mjs';

const { values } = parseArgs({ options: { bundle: { type: 'string' }, out: { type: 'string' }, image: { type: 'string' } } });
assert(values.bundle && values.out, 'Usage: node plugin-lab.mjs --bundle <fixture> --out <new directory> [--image <jpeg>]');
const bundle = await realpath(values.bundle);
const out = join(await realpath(dirname(resolve(values.out))), basename(resolve(values.out)));
const relativeOut = relative(bundle, out);
assert(relativeOut === '..' || relativeOut.startsWith('..' + sep) || isAbsolute(relativeOut), 'Choose a directory outside the source bundle');
await mkdir(out); // Exclusive, even for an empty directory.
const payload = join(bundle, 'payload');
const userId = 'desktop';
const dir = join(out, 'host');
const report = { passed: false, automatedDecisions: true, ephemeralTrust: true, node: process.version, checks: [], jobs: [], reviews: [], receipts: [] };
const record = (name, data = {}) => report.checks.push({ name, ...data });
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sourceFile = values.image || join(bundle, 'test', 'item.jpg');
let host, store, assets, projects;

async function run() {
  const manifest = await json(join(payload, 'manifest.json'));
  const fixture = await json(join(bundle, 'proof', 'exchange-example.json'));
  const steps = Object.values(fixture).filter(step => step?.savedNodeState && step.request?.method === 'tools.invoke');
  assert.equal(steps.length, 2, 'Expected a two-stage exchange fixture');
  const { bundleId, version: bundleVersion, publisherId, permissions: grants, contributes } = manifest;
  const [agent] = contributes.agents, [nodeType] = contributes.nodes;
  const bytes = await readFile(sourceFile);
  const rotated = await sharp(bytes).rotate().resize(640, 480, { fit: 'cover' }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = 'lab-' + randomUUID();
  const trust = [{ publisherId, keyId, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }];
  const buffer = packDirectory(payload, privateKey, keyId);
  const index = await readFile(join(payload, 'META-INF', 'index.json'));
  const dataDir = join(out, 'studio');
  await mkdir(dataDir);
  async function open() {
    store = openStore(dataDir);
    assets = openAssets(dataDir, store);
    projects = createCanvasProjectService({ dataDir, ownsAsset: (_, id) => Boolean(assets.get(id)) });
    host = await createPluginHost({ dir, projects, assets, userId, trust });
  }
  async function reopen() {
    await close();
    await open();
  }
  await open();
  const manage = (method, params = {}) => host.manage('bundles.' + method, { bundleId, ...params });
  const checked = await host.manage('bundles.inspect', { buffer });
  const { digest } = checked;
  assert(checked.signatureValid && checked.compatible);
  assert.equal(digest, hash(index));
  assert.equal((await manage('install', { buffer, grants, digest })).state, 'disabled');
  assert.equal((await manage('enable', { digest })).state, 'enabled');
  Object.assign(report, { bundleId, bundleVersion, digest, originalSha256: hash(bytes) });
  record('isolated-signed-install');

  const originals = [];
  for (const [i, data] of [bytes, rotated].entries()) {
    originals.push(await assets.save({ bytes: data, mime: 'image/jpeg', name: `input-${i}.jpg` }));
  }
  const assetRef = originals[0].id;
  const project = await projects.create(userId, { document: { nodes: originals.map(({ id }) => ({ id: randomUUID(), kind: 'image', assetId: id })) } });
  const projectId = report.projectId = project.id;
  const base = { apiVersion: '1.0', bundleId, bundleVersion, projectId };
  let revision = project.revision, node, context;
  const request = (method, params, scoped = true) => ({ ...base, method, requestId: randomUUID(), params,
    ...(scoped ? { revision, ...(node ? { nodeId: node.id } : {}) } : {}) });
  const invoke = async (req, options) => {
    const reply = await host.rpc(req, options);
    if (!reply.ok) throw Object.assign(new Error(`${req.method}: ${reply.error.code} ${reply.error.message}`), { code: reply.error.code });
    return reply.data;
  };
  const call = (method, params, scoped) => invoke(request(method, params, scoped));
  async function expectError(req, code, options) {
    const reply = await host.rpc(req, options);
    assert.equal(reply.error?.code, code, `${req.method}: expected ${code}, got ${JSON.stringify(reply.error)}`);
    record(req.method, { code });
  }
  function adopt(saved) {
    assert(saved.node?.id && saved.revision > revision);
    revision = saved.revision;
    node = saved.node;
  }
  async function connect() {
    context = await call('agents.open', { agentId: agent.id, conversationId: randomUUID() }, false);
    const catalog = await call('tools.list', { contextRef: context.contextRef }, false);
    assert.equal(catalog.generation, context.generation);
    assert(catalog.items.some(item => item.command === steps[0].request.params.command));
  }
  await connect();
  const selection = await call('assets.bindSelection', { assetIds: originals.map(o => o.id) }, false);
  const exif = await call('assets.resolve', { assetRef: originals[1].id }, false);
  assert.deepEqual(exif, selection.assets.find(o => o.assetRef === originals[1].id));
  const raw = await sharp(rotated).metadata();
  const normalized = await sharp(await host.ledger.preview(projectId, originals[1].id)).metadata();
  assert.deepEqual([exif.orientation, exif.width, exif.height, exif.sha256], [6, raw.height, raw.width, hash(rotated)]);
  assert.deepEqual([normalized.width, normalized.height], [exif.width, exif.height]);
  record('exif-normalized', { exif });
  const single = await call('assets.bindSelection', { assetIds: [assetRef] }, false);
  assert.equal(selection.assets[0].sha256, hash(bytes));
  adopt(await call('nodes.create', { type: nodeType.id, geometry: { cx: 40, cy: 40, cw: 340, ch: 260 }, selectionRef: single.selectionRef, state: steps[0].savedNodeState }));
  report.nodeId = node.id;
  const saveState = async (state, selection) => adopt(await call('nodes.saveState', { expectedNodeRevision: node.plugin.nodeRevision,
    stateVersion: node.plugin.stateVersion, state, assetRefs: node.plugin.assetRefs, ...(selection && { selectionRef: selection.selectionRef }) }));
  function tool(step, previous) {
    const { command, options, input: example } = step.request.params;
    const input = { ...example, assetRef };
    if (previous) {
      // Remove example-only keys paired with outputs; the host binds the actual proof.
      for (const key of Object.keys(previous.output)) if (key.endsWith('Key')) {
        delete input[key];
        delete input[key.slice(0, -3) + 'Ref'];
      }
    }
    return request('tools.invoke', { command, options, input, contextRef: context.contextRef, generation: context.generation,
      ...(previous ? { previousReceiptId: previous.receiptId } : {}) });
  }
  async function wait(jobId, state) {
    const deadline = performance.now() + 90000;
    while (performance.now() < deadline) {
      const job = await call('jobs.get', { jobId });
      if (job.state === state) return job;
      assert(!['failed', 'cancelled', 'stale', 'succeeded'].includes(job.state), `${jobId}: ${job.state} ${job.errorCode || ''}, expected ${state}`);
      await delay(50);
    }
    throw new Error(`Timeout waiting for ${jobId}: ${state}`);
  }
  async function pending(req) {
    const { jobId } = await invoke(req);
    const job = await wait(jobId, 'needs_review');
    const review = await call('reviews.get', { reviewId: job.reviewId });
    assert.equal(review.jobId, jobId);
    assert.equal(review.state, 'pending');
    assert(review.bindingDigest && job.checkpointRef);
    assert.deepEqual(review.annotations, node.plugin.state);
    assert(review.subjectRefs.includes(assetRef));
    assert(review.assets.some(a => a.sha256 === hash(bytes)));
    if (req.params.previousReceiptId) assert(review.subjectRefs.includes(node.plugin.previewRef));
    report.reviews.push({ jobId, reviewId: review.reviewId, subjectRefs: review.subjectRefs, action: review.action,
      savedState: review.annotations, options: review.options, bindingDigest: review.bindingDigest });
    return { job, review };
  }
  const decision = ({ reviewId, bindingDigest }, decision) => request('reviews.resolve', { reviewId, bindingDigest, decision, selection: {} });
  const human = { human: true }; // Simulated U decision in this isolated fixture, never production approval.
  const negative = async mode => {
    const req = tool(steps[0]);
    const { job, review } = await pending(req);
    if (mode === 'reject') {
      await expectError(decision(review, 'approve'), 'PERMISSION_DENIED');
      await invoke(decision(review, 'reject'), human);
      await wait(job.jobId, 'cancelled');
    } else if (mode === 'cancel') {
      await call('jobs.cancel', { jobId: job.jobId });
      await wait(job.jobId, 'cancelled');
    } else if (mode === 'expire') {
      mock.timers.enable({ apis: ['Date'], now: Date.parse(review.expiresAt) + 1000 });
      try { await expectError(decision(review, 'approve'), 'REVIEW_EXPIRED', human); }
      finally { mock.timers.reset(); }
    } else if (mode === 'replace-original') {
      const draft = structuredClone(steps[0].savedNodeState);
      for (const key in draft) if (Array.isArray(draft[key])) draft[key] = [];
      await saveState(draft, await call('assets.bindSelection', { assetIds: [originals[1].id] }, false));
      assert.equal(node.plugin.assetRefs[0], originals[1].id);
      await expectError(decision(review, 'approve'), 'REVIEW_STALE', human);
      await saveState(steps[0].savedNodeState, single);
      assert.equal(node.plugin.assetRefs[0], assetRef);
    } else {
      const draft = structuredClone(steps[0].savedNodeState);
      const points = Object.values(draft).find(v => Array.isArray(v) && v[0]?.x !== undefined);
      points[0].x += 1;
      await saveState(draft);
      await expectError(decision(review, 'approve'), 'REVIEW_STALE', human);
      await saveState(steps[0].savedNodeState);
    }
    assert.equal(await host.ledger.receipt(projectId, { jobId: job.jobId }), null);
    record(mode, { jobId: job.jobId });
  };
  for (const mode of ['reject', 'cancel', 'stale', 'replace-original', 'expire']) await negative(mode);

  let previous;
  for (const [i, step] of steps.entries()) {
    if (i) await saveState(step.savedNodeState);
    const req = tool(step, previous);
    if (previous) {
      const altered = structuredClone(req);
      altered.requestId = randomUUID();
      const key = Object.keys(previous.output).find(k => k.endsWith('Key'));
      assert(key);
      altered.params.input[key] = '0'.repeat(64);
      await expectError(altered, 'INPUT_CHANGED');
    }
    const { job, review } = await pending(req);
    const retry = await host.rpc(req);
    assert(retry.replayed && retry.data.jobId === job.jobId);
    await expectError({ ...req, revision: revision + 1 }, 'REQUEST_ID_CONFLICT');
    if (!i) {
      await reopen();
      assert.equal((await call('reviews.get', { reviewId: review.reviewId })).bindingDigest, review.bindingDigest);
      await connect();
      record('reopen-pending');
    }
    const accepted = await invoke(decision(review, 'approve'), human);
    assert.equal(accepted.job.jobId, job.jobId);
    const done = await wait(job.jobId, 'succeeded');
    assert(done.attempt > job.attempt && done.receiptId && done.leases.closed > 0 && done.leases.reclaimed === 0);
    const receipt = await call('artifacts.receipt', { receiptId: done.receiptId });
    assert.deepEqual(receipt.output, done.output);
    assert.deepEqual([receipt.jobId, receipt.requestId, receipt.deliveryClass, receipt.productionReady, receipt.verifiedCount], [job.jobId, req.requestId, 'proof', false, 0]);
    assert.equal(receipt.revision, revision + 1);
    adopt(await call('nodes.restore', {}));
    assert.equal(revision, receipt.revision);
    if (!i) {
      assert.deepEqual(receipt.artifacts.map(a => a.mime), ['image/png', 'application/json']);
      const proof = await host.ledger.resolve(projectId, node.plugin.previewRef);
      assert(proof.parentRefs.includes(assetRef));
      assert.equal(node.plugin.previewRef, receipt.artifacts[0].ref);
      assert.deepEqual([proof.width, proof.height], [step.workerOutput.width, step.workerOutput.height]);
      record('preview-lineage', { proof });
    } else {
      assert.deepEqual(receipt.artifacts.map(a => a.mime), ['application/json']);
      assert.equal(node.plugin.previewRef, previous.artifacts[0].ref);
      for (const key of Object.keys(previous.output).filter(k => k.endsWith('Key'))) assert.equal(done.output[key], previous.output[key]);
      record('mapped-input-metadata-only');
    }
    report.jobs.push({ jobId: job.jobId, state: done.state, attempt: done.attempt, leases: done.leases, revision, nodeRevision: node.plugin.nodeRevision });
    report.receipts.push(receipt);
    previous = receipt;
  }
  await manage('disable', { mode: 'cancel' });
  assert.equal((await call('nodes.restore', {})).mode, 'readonly-preview');
  await manage('uninstall', { expectedDigest: digest });
  await reopen();
  const restored = await call('nodes.restore', {});
  assert.equal(restored.mode, 'readonly-preview');
  assert.equal(restored.node.plugin.previewRef, node.plugin.previewRef);
  for (const receipt of report.receipts) assert.deepEqual(await call('artifacts.receipt', { jobId: receipt.jobId }), receipt);
  const exportDir = join(out, 'export');
  await mkdir(exportDir);
  const expected = [{ ref: assetRef, sha256: hash(bytes) }, ...report.receipts.flatMap(r => r.artifacts)];
  const args = { projectId, nodeId: node.id, refs: expected.map(item => item.ref) };
  const exported = await host.ledger.exportFiles(args, exportDir);
  assert(exported.ok && exported.items.length === expected.length);
  for (const [i, item] of exported.items.entries()) {
    const data = await readFile(join(exportDir, item.filename));
    assert.equal(hash(data), expected[i].sha256);
    if (item.filename.endsWith('.json')) JSON.parse(data.toString());
    else await sharp(data).raw().toBuffer();
  }
  assert((await host.ledger.exportFiles(args, exportDir)).items.every(item => item.code === 'EEXIST'));
  assert.equal(hash(await readFile(sourceFile)), hash(bytes));
  assert.equal(hash(await readFile(join(payload, 'META-INF', 'index.json'))), digest);
  report.export = exported.items;
  record('disabled-uninstalled-reopened-exclusive-export');
  assert.equal((await manage('install', { buffer, grants, digest })).state, 'disabled');
  await manage('enable', { digest });
  assert.equal((await call('nodes.restore', {})).mode, 'editable');
  record('reinstalled-editable');
}

async function close() {
  try { await host?.close(); }
  finally { host = undefined; await assets?.wait(); store?.close(); store = assets = undefined; }
}
try {
  try { await run(); } finally { await close(); }
  report.passed = true;
} catch (error) {
  report.error = { code: error.code, message: error.message };
  console.error(error);
  process.exitCode = 1;
} finally {
  const file = join(out, 'report.json');
  await writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(`${report.passed ? 'PASS' : 'FAIL'} ${file}`);
}
