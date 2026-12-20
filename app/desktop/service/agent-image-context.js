import sharp from 'sharp';
import { stat } from 'node:fs/promises';
import { agentImageId, agentMessageImageEntries, agentMessageMatches, agentOriginalUrl, agentThumbnailUrl, AGENT_IMAGE_LIMIT, AGENT_IMAGE_MISSING, selectAgentImageTask, supportedAgentImage } from '../../shared/agent-image-context.js';
import { desktopError } from './store.js';

const idLike = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const unavailable = () => desktopError(AGENT_IMAGE_MISSING, 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE', 409);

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
  const message = saved.messages?.find(row => row.id === id && row.role === 'user');
  // Explicit reuse is from a message visible in the current project/branch. Passive
  // inheritance separately disallows legacy fork ancestors and cross-session scope.
  if (!agentMessageMatches(message, scope, true)) throw unavailable();
  return message;
}

export async function resolveAgentTurnImages(req, body, deps) {
  const { projectId, thread = '', messageId } = body.turnContext?.taskAttachments || {};
  const scope = { owner:req.user.id, project:projectId, session:body.sessionId, thread };
  const saved = await projectChat(req, deps, projectId);
  const current = scopedMessage(req, saved, scope, messageId);
  if (!current.agentImageScope) throw unavailable();
  const task = selectAgentImageTask({ messages:saved.messages, scope, current, history:body.turnContext.history !== false,
    allowLegacy: Boolean(thread) || !(saved.tree?.current?.parent || saved.tree?.current?.at) });
  if (task.entries.length > AGENT_IMAGE_LIMIT) throw desktopError('一次最多使用 8 张参考图，请分批处理。');
  const unique = new Set();
  const references = [];
  for (const entry of task.entries) {
    let image;
    try { image = await imageRecord({ ...entry, kind:'image' },deps.assets); }
    catch (error) { if (error.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE') error.unavailableEntry = entry.key; throw error; }
    if (unique.has(image.id)) continue;
    unique.add(image.id);
    references.push({assetId:image.id, expectedOriginalSha256:deps.assets.get(image.id).sha256});
  }
  return { references, continued:task.continued };
}

export function registerMessageImageLookup(app, deps) {
  app.get('/api/desktop/projects/:projectId/chat/attachments/:messageId/:index', async (req, res) => {
    const { projectId, messageId, index } = req.params;
    if (!/^\d{1,2}$/.test(index)) throw unavailable();
    const saved = await projectChat(req, deps, projectId);
    const scope = { owner:req.user.id, project:projectId, session:req.query.session, thread:req.query.thread || '' };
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
      res.json({ok:true,image});
    } catch (error) {
      if (expected === entry.key && error.code === 'DESKTOP_AGENT_ORIGINAL_UNAVAILABLE') {
        return res.status(409).json({ok:false,code:error.code,error:error.message,unavailableEntry:entry.key});
      }
      throw error;
    }
  });
}
