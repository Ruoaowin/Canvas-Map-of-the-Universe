import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { describeImage } from './perspective.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const id = prefix => prefix + randomUUID().replaceAll('-', '');
const extensions = new Map([['image/png','png'], ['image/jpeg','jpg'], ['image/webp','webp'], ['application/json','json']]);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const requireValue = (value, code = 'NOT_FOUND') => value || fail(code);
const unique = values => [...new Set(values)];
const findNode = (document, nodeId) => document.nodes.find(n => String(n.id) === String(nodeId));
const binding = (ledger, nodeId) => ledger.bindings.find(b => b.nodeId === nodeId);
const artifact = (ledger, ref) => ledger.receipts.flatMap(r => r.artifacts).find(a => a.ref === ref);
const remove = file => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });

// The project file's private ledger and public node snapshot share one atomic rename.
// A journal is only a list of candidates for cleanup, never a read capability.
export function createLedger({ dir, projects, assets, userId }) {
  const root = join(dir, 'ledger', hash(String(userId)));
  const objects = join(root, 'objects');
  const journal = join(root, 'prepared');
  const objectPath = ref => join(objects, requireValue(/^pa_[a-f0-9]{32}$/.test(ref) && ref));
  const snapshot = async projectId => requireValue(await projects.pluginProject(userId, projectId));
  const project = async projectId => requireValue(await projects.get(userId, projectId));
  const transact = async (projectId, revision, change) => requireValue(await projects.pluginProject(userId, projectId, revision, change));

  async function reconcile(file, plan) {
    // This lookup also repairs the project index after an interrupted rename.
    const saved = await projects.pluginProject(userId, plan.projectId);
    const receipt = saved?.ledger.receipts.find(r => r.commitId === plan.commitId);
    if (!receipt) {
      for (const ref of plan.refs) await remove(objectPath(ref));
    } else {
      for (const item of receipt.artifacts) await checkedBytes(objectPath(item.ref), item.sha256);
    }
    await remove(file);
    return receipt;
  }

  async function recover() {
    await mkdir(objects, { recursive: true });
    await mkdir(journal, { recursive: true });
    for (const name of await readdir(journal)) {
      const file = join(journal, name);
      if (/^c_[a-f0-9]{32}\.tmp$/.test(name)) await remove(file);
      if (/^c_[a-f0-9]{32}\.json$/.test(name)) await reconcile(file, JSON.parse(await readFile(file, 'utf8')));
    }
  }

  async function checkedBytes(file, expected) {
    const buffer = await readFile(file).catch(() => fail('NOT_FOUND'));
    if (expected && hash(buffer) !== expected) fail('INPUT_CHANGED');
    return buffer;
  }

  function lookup({ document, ledger }, ref) {
    if (typeof ref !== 'string' || !ref) fail('NOT_FOUND');
    if (ref.startsWith('pa_')) {
      const item = requireValue(artifact(ledger, ref));
      return { file: objectPath(ref), ...item };
    }
    // A user-supplied plugin.assetRefs list cannot confer access to any original.
    const selected = document.nodes.some(n => n.kind !== 'plugin' && (n.assetId || n._imageId || n.imageId) === ref);
    const pinned = ledger.bindings.flatMap(b => b.originals).find(o => o.ref === ref);
    if (!selected && !pinned) fail('NOT_FOUND');
    const record = assets.get(ref);
    if (record?.kind !== 'image') fail('NOT_FOUND');
    const located = assets.locate(record);
    return { file: located.path, sha256: pinned?.sha256 || record.sha256, mime: located.mime || record.mime, parentRefs: [] };
  }

  async function load(state, ref) {
    const item = lookup(state, ref);
    const buffer = await checkedBytes(item.file, item.sha256);
    const info = item.mime === 'application/json' && ref.startsWith('pa_') ? { mime: item.mime } : await describeImage(buffer);
    if (!extensions.has(info.mime) || (item.mime && info.mime !== item.mime)) fail('CONTENT_MISMATCH');
    return { buffer, meta: { assetRef: ref, bytes: buffer.length, sha256: hash(buffer), parentRefs: item.parentRefs, ...info } };
  }

  async function resolve(projectId, ref) { return (await load(await snapshot(projectId), ref)).meta; }
  async function read(projectId, ref) { return (await load(await snapshot(projectId), ref)).buffer; }
  async function preview(projectId, ref) {
    const { buffer, meta } = await load(await snapshot(projectId), ref);
    if (!meta.mime.startsWith('image/')) fail('CONTENT_MISMATCH');
    return sharp(buffer).rotate().png().toBuffer();
  }

  async function saveNode(projectId, revision, node, { create = false } = {}) {
    return transact(projectId, revision, async (document, ledger) => {
      if (node.kind !== 'plugin' || !node.id || !node.plugin) fail('CONTENT_MISMATCH');
      const old = findNode(document, node.id);
      const prior = binding(ledger, node.id);
      if (create && (old || prior)) fail('REVISION_CONFLICT');
      if (!create && (!prior || old?.kind !== 'plugin')) fail('NOT_FOUND');
      const previous = old?.plugin;
      const nodeRevision = (previous?.nodeRevision || 0) + 1;
      if (previous && (previous.bundleId !== node.plugin.bundleId || previous.type !== node.plugin.type ||
        previous.publisherId !== node.plugin.publisherId || previous.stateVersion !== node.plugin.stateVersion ||
        ![previous.nodeRevision, nodeRevision].includes(node.plugin.nodeRevision))) fail('REVISION_CONFLICT');
      const originals = [...(prior?.originals || [])];
      const assetRefs = unique([...(node.plugin.assetRefs || []), ...(previous?.assetRefs || [])]);
      for (const ref of assetRefs) {
        if (ref.startsWith('pa_')) {
          requireValue(artifact(ledger, ref));
        } else if (!originals.some(o => o.ref === ref)) {
          const { meta } = await load({ document, ledger }, ref);
          originals.push({ ref, sha256: meta.sha256 });
        }
      }
      const plugin = { ...node.plugin, nodeRevision, assetRefs, receiptIds: previous?.receiptIds || [], previewRef: previous?.previewRef || '' };
      if (previous?.previewStale) plugin.previewStale = true;
      const saved = { ...old, ...node, plugin };
      if (old) document.nodes[document.nodes.indexOf(old)] = saved;
      else document.nodes.push(saved);
      if (prior) prior.originals = originals;
      else ledger.bindings.push({ nodeId: node.id, originals });
      return { node: saved, revision: revision + 1, nodeRevision };
    });
  }

  async function receipt(projectId, { jobId, receiptId }) {
    const state = await snapshot(projectId);
    if (!jobId && !receiptId) return null;
    return state.ledger.receipts.find(r => (!jobId || r.jobId === jobId) && (!receiptId || r.receiptId === receiptId)) || null;
  }

  async function commit({ jobId, requestId, projectId, nodeId, revision, nodeRevision, bundleId, bundleVersion, reviewIds, output, stages, bindingDigest, digest, config, master, objectVersion, snapshot:inputSnapshot }) {
    const commitId = id('c_');
    const file = join(journal, `${commitId}.json`);
    const tmp = join(journal, `${commitId}.tmp`);
    let prepared;
    try {
      const result = await transact(projectId, revision, async (document, ledger) => {
        const node = requireValue(findNode(document, nodeId));
        const plugin = node.plugin;
        if (!binding(ledger, nodeId) || plugin?.bundleId !== bundleId || plugin.bundleVersion !== bundleVersion ||
            plugin.nodeRevision !== nodeRevision) fail('REVISION_CONFLICT');
        if (ledger.receipts.some(r => r.jobId === jobId)) fail('REQUEST_ID_CONFLICT');
        const artifacts = [];
        const mapped = new Map();
        for (const stage of stages) {
          const { buffer, mime, role, preview, sha256, stageRef } = stage;
          if (!stageRef || mapped.has(stageRef) || !Buffer.isBuffer(buffer) || hash(buffer) !== sha256) fail('CONTENT_MISMATCH');
          if (mime === 'application/json') {
            if (buffer.length > 8 * 1024 ** 2) fail('LIMIT_EXCEEDED');
            try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); } catch { fail('CONTENT_MISMATCH'); }
          } else {
            if (buffer.length > 48 * 1024 ** 2) fail('LIMIT_EXCEEDED');
            if (mime !== 'image/png' || (await describeImage(buffer)).mime !== mime) fail('CONTENT_MISMATCH');
          }
          const parentRefs = (stage.parentRefs || []).map(ref => mapped.get(ref) || requireValue(plugin.assetRefs.includes(ref) && ref));
          const ref = id('pa_');
          mapped.set(stageRef, ref);
          artifacts.push({ ref, mime, bytes: buffer.length, sha256, role, preview: Boolean(preview), parentRefs });
        }
        const receipt = { receiptId: id('rc_'), commitId, jobId, requestId, projectId, nodeId, bundleId, bundleVersion,
          baseRevision: revision, revision: revision + 1, deliveryClass: 'proof', artifacts, verifiedCount: 0,
          productionReady: false, reviewIds, output, committedAt: new Date().toISOString(),
          ...(inputSnapshot?{inputStateDigest:inputSnapshot.stateDigest}:{}),
          ...(bindingDigest ? {bindingDigest,bundleDigest:digest,configRevision:config.configRevision} : {}) };
        if(objectVersion){
          const stateRef=artifacts[objectVersion.index]?.ref
          requireValue(stateRef)
          plugin.objectVersion=receipt.objectVersion={...objectVersion,stateRef}
        }
        const refs = artifacts.map(a => a.ref);
        const plan = { projectId, commitId, refs };
        await writeFile(tmp, JSON.stringify(plan), { flag: 'wx', flush: true });
        await rename(tmp, file);
        prepared = plan;
        for (const [i, ref] of refs.entries()) {
          await writeFile(objectPath(ref), stages[i].buffer, { flag: 'wx', flush: true });
        }
        ledger.receipts.push(receipt);
        plugin.assetRefs = unique([...plugin.assetRefs, ...refs]);
        plugin.receiptIds.push(receipt.receiptId);
        if(master)plugin.masters=[...(plugin.masters||[]).filter(m=>m.key!==master.key),{...master,ref:refs[0],receiptId:receipt.receiptId}];
        const preview = artifacts.find(a => a.role === 'preview' && a.mime === 'image/png');
        if (preview) {
          plugin.previewRef = preview.ref;
          delete plugin.previewStale;
        }
        plugin.nodeRevision++;
        return { receipt, node, revision: receipt.revision };
      });
      await remove(file);
      return result;
    } catch (error) {
      if (prepared) {
        const published = await reconcile(file, prepared);
        if (published) return { receipt: published, node: findNode((await snapshot(projectId)).document, nodeId), revision: published.revision };
      }
      throw error;
    }
  }

  async function exportFiles({ projectId, nodeId, refs }, directory) {
    const state = await snapshot(projectId);
    const pinned = requireValue(binding(state.ledger, nodeId));
    const allowed = new Set([...pinned.originals.map(o => o.ref), ...state.ledger.receipts.filter(r => r.nodeId === nodeId).flatMap(r => r.artifacts.map(a => a.ref))]);
    const items = [];
    for (const ref of refs) {
      try {
        if (!allowed.has(ref)) fail('NOT_FOUND');
        const { buffer, meta } = await load(state, ref);
        const filename = `asset-${hash(ref).slice(0, 20)}.${extensions.get(meta.mime)}`;
        await writeFile(join(directory, filename), buffer, { flag: 'wx', flush: true });
        items.push({ ref, ok: true, filename });
      } catch (error) { items.push({ ref, ok: false, code: error.code || 'COMMIT_FAILED' }); }
    }
    return { ok: items.every(item => item.ok), items };
  }

  return { recover, project, saveNode, resolve, read, preview, commit, receipt, exportFiles };
}
