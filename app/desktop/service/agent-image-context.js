import sharp from 'sharp';
import { stat } from 'node:fs/promises';
import { agentImageId, agentMessageImageEntries, agentMessageMatches, agentOriginalUrl, agentThumbnailUrl, AGENT_IMAGE_LIMIT, AGENT_IMAGE_MISSING, selectAgentImageTask, supportedAgentImage } from '../../shared/agent-image-context.js';
import { desktopError } from './store.js';

const idLike = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const unavailable = () => desktopError(AGENT_IMAGE_MISSING, 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE', 409);
export const agentAccountChanged = () => desktopError('平台账号已切换，请重新提交素材。', 'DESKTOP_AGENT_ACCOUNT_CHANGED', 409);

export async function resolveAgentAccount(platform) {
  try {
    const scope = await platform.captureAttachmentAccount();
    if (typeof scope?.account !== 'string' || typeof scope.assertCurrent !== 'function') throw Error('Unknown attachment account');
    scope.assertCurrent();
    return scope;
  } catch (error) {
    if (error.code === 'DESKTOP_AGENT_ACCOUNT_CHANGED') throw error;
    throw desktopError('无法确认当前平台账号，请稍后重试。', 'DESKTOP_AGENT_ACCOUNT_UNAVAILABLE', 503);
  }
}

async function imageRecord(file, assets) {
  const id = agentImageId(file);
  const record = id && assets.get(id);
  if (record?.kind !== 'image' || !supportedAgentImage(record.mime)) throw unavailable();
  try {
    const { path } = assets.locate(record);
    const [image, info] = await Promise.all([sharp(path).metadata(),stat(path)]);
    if (!image.width || !image.height || `image/${image.format}` !== record.mime || info.size !== record.size) throw unavailable();
    const swap = image.orientation >= 5 && image.orientation <= 8;
    return { id, name: file.originalName || file.name || record.name, kind:'image', mimeType:record.mime, size:record.size, number:record.number,
      width: swap ? (image.pageHeight || image.height) : image.width, height: swap ? image.width : (image.pageHeight || image.height),
      url:agentOriginalUrl(id), previewUrl:agentThumbnailUrl(id) };
  } catch { throw unavailable(); }
}

async function projectChat(req, deps, projectId) {
  if (!idLike(projectId) || !await deps.projects.get(req.user.id, projectId)) throw unavailable();
  return deps.store.chat(projectId);
}

function scopedMessage(req, saved, scope, id) {
  if (!idLike(id) || !idLike(scope.session) || (scope.thread && scope.thread !== scope.session) || (!scope.thread && saved.sessionId !== scope.session)) throw unavailable();
  // Match ownership before resolving a message ID; IDs from another account
  // in the same project must neither shadow nor satisfy the current lookup.
  const rows = saved.messages?.filter(row => row.id === id && row.role === 'user' && agentMessageMatches(row, scope));
  if (rows?.length !== 1) throw unavailable();
  return rows[0];
}

// The durable collection may span retries and many unrelated exchanges. Only
// saved messages up to the current turn can establish an in-scope reference.
export function turnAssetWindow(saved, current, scope, history = true) {
  const end = saved.messages.indexOf(current);
  if (end < 0) throw unavailable();
  const rows = saved.messages.slice(0,end+1).filter(m=>agentMessageMatches(m,scope));
  const boundary = rows.findLastIndex(m=>m.role==='user' &&
    (m.agentImageChoice?.mode==='new' || m.studioCreationUseHistory===false));
  const prefix = history ? rows.slice(Math.max(0,boundary)) : [current];
  const ids = new Set(), omitted = new Set(), tasks = new Set(), batches = new Set(), inheritedTasks = new Set();
  const keys = new Map(), users = new Set(), briefs = [];
  // A canvas fork keeps only completed card snapshots, never the parent's
  // attachment scope. Restore those results only after checking their account.
  if (history && boundary<0 && !scope.thread && (saved.tree?.current?.parent || saved.tree?.current?.at)) {
    for (const row of saved.messages.slice(0,end)) {
      if (row.role!=='assistant' || row.agentImageScope || row.studioCreationThreadId ||
          row.ownerUserId!==scope.owner || row.workflowProjectId!==scope.project) continue;
      for (const card of Array.isArray(row.customApiTasks) ? row.customApiTasks : []) {
        if (idLike(card.id) && card.status==='completed') { tasks.add(card.id); inheritedTasks.add(card.id); }
      }
    }
  }
  for (const row of prefix) {
    if (row.role === 'user') {
      users.add(row.id);
      if (row.c) briefs.push(String(row.accountOperationText || row.c).slice(0,800));
      for (const key of Array.isArray(row.agentImageChoice?.omit) ? row.agentImageChoice.omit : []) {
        const id = keys.get(key);
        if (id) { ids.delete(id); omitted.add(id); }
      }
      for (const file of Array.isArray(row.files) ? row.files : []) {
        const id = agentImageId(file) || file?.assetId;
        if (!idLike(id)) continue;
        keys.set(`${row.id}:${id}`,id);
        // A fresh, explicit attachment restores that asset; an old receipt never does.
        ids.add(id); omitted.delete(id);
      }
    } else if (row.role==='assistant' && users.has(row.parentMessageId)) {
      for (const card of Array.isArray(row.customApiTasks) ? row.customApiTasks : []) {
        if (idLike(card.id) && (!card.ownerUserId || card.ownerUserId===scope.owner)) tasks.add(card.id);
      }
      if (idLike(row.agentBatch?.batchProposalId)) batches.add(row.agentBatch.batchProposalId);
    }
  }
  return { tasks, batches, inheritedTasks, briefs:briefs.slice(-4),
    allowHistory:prefix.length>1 || inheritedTasks.size>0, allows:id=>ids.has(id) && !omitted.has(id),
    include(id) { if (idLike(id) && !omitted.has(id)) ids.add(id); } };
}

// Resolve a locator once per use. readMedia checks the bytes against the pinned
// digest, including same-length replacements. Never return the path to the model.
export async function verifyTurnOriginal(input, {assets, localPathMaterials, scope, upstream, signal}) {
  const record = assets.get(input.assetId);
  if (record?.kind !== 'image' || !supportedAgentImage(record.mime) || !record.sha256 ||
      !idLike(record.id) || record.id.startsWith('temp-')) throw unavailable();
  if (!input.expectedOriginalSha256 || input.expectedOriginalSha256!==record.sha256)
    throw desktopError('参考原件已变化，请重新选择素材。','ASSET_CHANGED',409);
  if (record.localPath) await localPathMaterials.resolveForRead(record.id,scope);
  const media = await upstream.readMedia({assetId:record.id,expectedOriginalSha256:input.expectedOriginalSha256},signal,'image');
  const meta = await sharp(media.bytes).metadata().catch(()=>null);
  signal?.throwIfAborted();
  if (!meta?.width || !meta.height || `image/${meta.format}`!==record.mime ||
      assets.get(record.id)?.sha256!==input.expectedOriginalSha256) throw unavailable();
  return input;
}

export async function resolveAgentTurnImages(req, body, deps) {
  const { projectId, thread = '', messageId } = body.turnContext?.taskAttachments || {};
  const { account, assertCurrent } = deps.attachmentAccount;
  const scope = { owner:req.user.id, project:projectId, session:body.sessionId, thread, account };
  if (body.turnContext.projectId !== projectId) throw unavailable();
  const project = idLike(projectId) && await deps.projects.get(req.user.id,projectId);
  if (!project) throw unavailable();
  const saved = deps.store.chat(projectId);
  const current = scopedMessage(req, saved, scope, messageId);
  const history = body.turnContext.history !== false && current.studioCreationUseHistory !== false;
  const window = turnAssetWindow(saved,current,scope,history);
  if (body.assistantContext?.canvasWorkflow && Array.isArray(body.turnContext.selection)) {
    const selected = new Set(body.turnContext.selection.slice(0,8));
    for (const node of project.document?.nodes || []) {
      const id = agentImageId({kind:'image',assetId:node.assetId || node._imageId,url:node.url});
      if (selected.has(id)) window.include(id);
    }
  }
  const task = selectAgentImageTask({ messages:saved.messages, scope, current, history });
  if (task.entries.length > AGENT_IMAGE_LIMIT) throw desktopError(`当前对话可用素材超过 ${AGENT_IMAGE_LIMIT} 张，请移除部分引用或开启新任务。`);
  const committed = current.agentImageTask;
  if (committed?.id !== task.id || !Array.isArray(committed.keys) || committed.keys.length !== task.entries.length
      || task.entries.some((entry,i) => entry.key !== committed.keys[i])) throw unavailable();
  const references = [];
  for (const entry of task.entries) {
    if (!window.allows(entry.assetId)) throw Object.assign(unavailable(),{unavailableEntry:entry.key});
    // Snapshot the content-addressed digest before checking the file. Keep the key
    // for precise failures if the original vanishes between preparation and dispatch.
    const sha256 = deps.assets.get(entry.assetId)?.sha256;
    try {
      await imageRecord({ ...entry, kind:'image' },deps.assets);
      if (!sha256 || deps.assets.get(entry.assetId)?.sha256 !== sha256) throw unavailable();
    } catch (error) { if (error.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE') error.unavailableEntry = entry.key; throw error; }
    references.push({assetId:entry.assetId, expectedOriginalSha256:sha256, entryKey:entry.key, origin:entry.origin || (task.continued ? 'history' : 'current')});
  }
  const roots = saved.messages.filter(row => row.id === task.id && row.role === 'user' && agentMessageMatches(row,scope));
  const trustedRoot = roots.length === 1 && saved.messages.indexOf(roots[0]) <= saved.messages.indexOf(current);
  assertCurrent();
  if (task.continued && !trustedRoot) throw unavailable();
  const taskContext = trustedRoot ? {
    brief: roots[0].accountOperationText || roots[0].c,
    choice: current.accountOperationText || current.c,
  } : null;
  const direct = references.length <= 8 ? references : [...references.filter(ref=>ref.origin==='current'),...references.filter(ref=>ref.origin!=='current')].slice(0,8);
  const directIds = new Set(direct.map(ref=>ref.assetId));
  const overflow = references.filter(ref=>!directIds.has(ref.assetId));
  return { references:direct, overflow, continued:task.continued, taskContext, ...(trustedRoot ? {taskId:task.id} : {}), scope, messageId, message:current, window };
}

export function registerMessageImageLookup(app, deps) {
  app.get('/api/desktop/agent-attachment-account', async (_req, res) => {
    const { account, assertCurrent } = await resolveAgentAccount(deps.platform);
    assertCurrent();
    res.set('Cache-Control','no-store').json({ok:true, account});
  });
  app.get('/api/desktop/projects/:projectId/chat/attachments/:messageId/:index', async (req, res) => {
    const { projectId, messageId, index } = req.params;
    if (!/^\d{1,2}$/.test(index)) throw unavailable();
    const { account, assertCurrent } = await resolveAgentAccount(deps.platform);
    const saved = await projectChat(req, deps, projectId);
    const scope = { owner:req.user.id, project:projectId, session:req.query.session, thread:req.query.thread || '', account };
    const source = scopedMessage(req, saved, scope, messageId);
    const entry = agentMessageImageEntries(source.files,source.id).find(row => row.index === Number(index));
    if (!entry) throw unavailable();
    // The renderer may bind a lookup to the visible entry. A stale index is not evidence
    // about another attachment, even if it now points to a file with the same name.
    const expected = req.query.entry;
    if (expected !== undefined && expected !== entry.key) throw unavailable();
    res.set('Cache-Control','no-store');
    try {
      const image = await imageRecord(source.files[entry.index],deps.assets);
      assertCurrent();
      res.json({ok:true,image});
    } catch (error) {
      if (expected === entry.key && error.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE') {
        return res.status(409).json({ok:false,code:error.code,error:error.message,unavailableEntry:entry.key});
      }
      throw error;
    }
  });
}
