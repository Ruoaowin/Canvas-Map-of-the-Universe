import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createCanvasProjectService, collectCanvasProjectAssetIds } from '../../../server/services/canvas-project-service.js';
import { createLedger } from './ledger.mjs';

const hash = input => createHash('sha256').update(input).digest('hex');
const userId = 'local';
const nodeId = 'n';
const bundleId = 'org.example.proof';
const bundleVersion = '1.0.0';
const json = Buffer.from('{"value":1}');
const stage = (buffer, preview, stageRef) => ({ buffer, sha256: hash(buffer), mime: preview ? 'image/png' : 'application/json',
  role: preview ? 'preview' : 'metadata', parentRefs: ['original'], preview, stageRef });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = sharp({ create: { width: 8, height: 4, channels: 3, background: 'red' } });
  const png = await image.clone().png().toBuffer();
  const bytes = await image.withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const file = join(dir, 'source.jpg');
  await writeFile(file, bytes);
  const assets = { get: id => ['original', 'other'].includes(id) && { kind: 'image', sha256: hash(bytes) }, locate: () => ({ path: file, mime: 'image/jpeg' }) };
  const start = async () => {
    const projects = createCanvasProjectService({ dataDir: dir, ownsAsset: (_, ref) => Boolean(assets.get(ref)) });
    const ledger = createLedger({ dir, projects, assets, userId });
    await ledger.recover();
    return { projects, ledger };
  };
  const { projects, ledger } = await start();
  const { id: projectId } = await projects.create(userId, { document: { nodes: [{ id: 'pic', kind: 'image', assetId: 'original' }], desktopConversations: [] } });
  await ledger.saveNode(projectId, 1, { id: nodeId, kind: 'plugin', plugin: { bundleId, bundleVersion, publisherId: 'org.example', stateVersion: 1, type: 'proof.test', state: {}, assetRefs: ['original'] } }, { create: true });
  const job = { jobId: 'j1', requestId: 'r1', projectId, nodeId, revision: 2, nodeRevision: 1, bundleId, bundleVersion,
    reviewIds: ['review'], output: { index: 0 }, stages: [stage(png, true, 'p'), stage(json, false, 'm')] };
  return { dir, start, projects, ledger, bytes, png, projectId, job };
}

test('ordered proofs, EXIF, metadata-only commit, stale writes, legacy saves and exclusive export', async t => {
  const { dir, projects, ledger, bytes, png, projectId, job } = await fixture(t);
  const original = await ledger.resolve(projectId, 'original');
  assert.deepEqual([original.width, original.height, original.orientation], [4, 8, 6]);
  assert.equal((await sharp(await ledger.preview(projectId, 'original')).metadata()).width, 4);
  await assert.rejects(ledger.resolve(projectId, 'other'), { code: 'NOT_FOUND' });
  const first = await ledger.commit(job);
  const [proof, matrix] = first.receipt.artifacts;
  assert.deepEqual(await ledger.read(projectId, proof.ref), png);
  assert.deepEqual((await ledger.resolve(projectId, proof.ref)).parentRefs, ['original']);
  assert.equal(first.node.plugin.previewRef, proof.ref);
  assert.equal(first.receipt.verifiedCount, 0);
  assert.equal(first.receipt.productionReady, false);
  await assert.rejects(ledger.commit(job), { code: 'REVISION_CONFLICT' });
  const next = await ledger.commit({ ...job, jobId: 'j2', requestId: 'r2', revision: 3, nodeRevision: 2, stages: [stage(json, false, 'c')] });
  assert.equal(next.node.plugin.previewRef, proof.ref);
  assert.deepEqual(await ledger.receipt(projectId, { jobId: 'j1' }), first.receipt);
  const link = { id: 'l', from: 'pic', to: nodeId, toPort: 'input' };
  await projects.save(userId, projectId, { revision: 4, document: { nodes: [{ id: 'pic', assetId: 'other' }], links: [link] } });
  await projects.save(userId, projectId, { revision: 5, document: { nodes: [{ id: 'pic', assetId: 'other' }, { id: nodeId, cx: 30 }], links: [{ ...link, toPort: undefined }] } });
  const { document } = await ledger.project(projectId);
  assert.equal(document.links[0].toPort, 'input');
  assert.ok(collectCanvasProjectAssetIds(document).includes(matrix.ref));
  const node = document.nodes[1];
  node.plugin.assetRefs = ['other'];
  const saved = await ledger.saveNode(projectId, 6, node);
  assert.equal(saved.node.plugin.assetRefs[0], 'other');
  assert.ok(saved.node.plugin.assetRefs.includes('original'));
  const refs = ['original', proof.ref, matrix.ref, next.receipt.artifacts[0].ref];
  const exported = await ledger.exportFiles({ projectId, nodeId, refs }, dir);
  assert.ok(exported.ok);
  assert.deepEqual(await readFile(join(dir, exported.items[0].filename)), bytes);
  assert.equal((await ledger.exportFiles({ projectId, nodeId, refs }, dir)).items[0].code, 'EEXIST');
});

test('forged document refs do not grant access; trusted duplication preserves immutable history', async t => {
  const { projects, ledger, png, projectId, job, dir } = await fixture(t);
  const { receipt } = await ledger.commit(job);
  const ref = receipt.artifacts[0].ref;
  const { document } = await ledger.project(projectId);
  const forged = await projects.create(userId, { document: { nodes: [document.nodes[1]], ledger: { receipts: [receipt] } } });
  for (const r of [ref, 'original']) await assert.rejects(ledger.read(forged.id, r), { code: 'NOT_FOUND' });
  assert.equal(await ledger.receipt(forged.id, { jobId: job.jobId }), null);
  const copy = await projects.duplicate(userId, projectId);
  await projects.remove(userId, projectId);
  assert.deepEqual(await ledger.read(copy.id, ref), png);
  assert.equal((await ledger.receipt(copy.id, { receiptId: receipt.receiptId })).projectId, copy.id);
  assert.ok((await ledger.exportFiles({ projectId: copy.id, nodeId, refs: [ref] }, dir)).ok);
});

test('restart completes index publication and removes only unreferenced preparations', async t => {
  const { dir, ledger, projectId, job, start } = await fixture(t);
  const folder = join(dir, 'canvas-projects', hash(userId).slice(0, 32));
  const index = join(folder, 'index.json');
  const old = await readFile(index);
  const { receipt } = await ledger.commit(job);
  const current = JSON.parse(await readFile(index, 'utf8')).projects[0];
  await writeFile(join(folder, 'pending-index.json'), JSON.stringify(current));
  await writeFile(index, old);
  const root = join(dir, 'ledger', hash(userId));
  const journal = join(root, 'prepared');
  const orphan = 'pa_' + 'a'.repeat(32);
  await writeFile(join(root, 'objects', orphan), json);
  for (const [commitId, refs] of [[receipt.commitId, receipt.artifacts.map(a => a.ref)], ['c_' + 'b'.repeat(32), [orphan]]]) {
    await writeFile(join(journal, commitId + '.json'), JSON.stringify({ projectId, commitId, refs }));
  }
  const restarted = (await start()).ledger;
  assert.deepEqual(await restarted.receipt(projectId, { jobId: 'j1' }), receipt);
  assert.equal((await restarted.project(projectId)).revision, 3);
  assert.deepEqual(await readdir(journal), []);
  assert.equal((await readdir(join(root, 'objects'))).length, 2);
  await restarted.recover();
});

test('failed publication rolls back and concurrent writers observe one committed revision', async t => {
  const { dir, ledger, job, projectId } = await fixture(t);
  // Force serialization failure after the immutable files have been written.
  await assert.rejects(ledger.commit({ ...job, output: { invalid: 1n } }), TypeError);
  assert.equal(await ledger.receipt(projectId, { jobId: job.jobId }), null);
  assert.deepEqual(await readdir(join(dir, 'ledger', hash(userId), 'objects')), []);
  const results = await Promise.allSettled([ledger.commit(job), ledger.commit({ ...job, jobId: 'second' })]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.find(item => item.status === 'rejected').reason.code, 'REVISION_CONFLICT');
  assert.equal((await ledger.project(projectId)).revision, 3);
});

test('compatible upgrade preserves stale indicator until the next preview', async t => {
  const { ledger, job, projectId } = await fixture(t);
  const { node } = await ledger.commit(job);
  node.plugin.previewStale = true;
  node.plugin.bundleVersion = '1.0.1';
  node.plugin.publisherId = 'other';
  await assert.rejects(ledger.saveNode(projectId, 3, node), { code: 'REVISION_CONFLICT' });
  node.plugin.publisherId = 'org.example';
  await ledger.saveNode(projectId, 3, node);
  const upgrade = { ...job, bundleVersion: '1.0.1' };
  const metadata = await ledger.commit({ ...upgrade, jobId: 'meta', revision: 4, nodeRevision: 3, stages: [job.stages[1]] });
  assert.equal(metadata.node.plugin.previewStale, true);
  const proof = await ledger.commit({ ...upgrade, jobId: 'next', revision: 5, nodeRevision: 4 });
  assert.equal(proof.node.plugin.previewStale, undefined);
  assert.notEqual(proof.node.plugin.previewRef, node.plugin.previewRef);
});
