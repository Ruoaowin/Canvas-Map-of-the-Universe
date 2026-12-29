import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CANVAS_PROJECT_SCHEMA_VERSION,
  normalizeCanvasAgentScope,
  normalizeCanvasNodeMetadata,
  normalizeCanvasProjectMemory,
} from "../../shared/canvas-agent-schema.js";
import { collectDesktopConversationAssetIds, normalizeDesktopConversations } from "./desktop-project-sync.js";

const PROJECT_SCHEMA_VERSION = CANVAS_PROJECT_SCHEMA_VERSION;
const PROJECT_DOCUMENT_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_PROJECT_NAME = "我的第一个项目";
const DATA_URL_RE = /^data:(?:image|video)\//i;
const CANVAS_IMAGE_RE = /\/api\/canvas\/images\/([a-zA-Z0-9_-]+)/i;

function plainClone(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function cleanValue(value, key = "") {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (DATA_URL_RE.test(value) || value.startsWith("blob:")) return "";
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => cleanValue(item)).filter((item) => item !== undefined);
  if (typeof value !== "object") return undefined;

  const out = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    if (["base64", "b64_json", "_objectUrl", "_imageBroken", "_imageProxyRetried", "_mediaBroken"].includes(childKey)) continue;
    if (childKey === "loading") {
      out.loading = false;
      continue;
    }
    const cleaned = cleanValue(childValue, childKey || key);
    if (cleaned !== undefined) out[childKey] = cleaned;
  }
  return out;
}

function normalizeNode(node) {
  const cleaned = cleanValue(node);
  if (!cleaned || typeof cleaned !== "object") return null;
  const assetId = String(cleaned.assetId || cleaned._imageId || "").trim();
  const urlId = String(cleaned.url || "").match(CANVAS_IMAGE_RE)?.[1] || "";
  if (assetId || urlId) {
    const resolvedAssetId = assetId || urlId;
    const originalProxyUrl = `/api/canvas/images/${resolvedAssetId}`;
    const previewProxyUrl = String(cleaned.kind || cleaned.type || "").toLowerCase() === "video"
      ? originalProxyUrl
      : `${originalProxyUrl}/preview`;
    cleaned.assetId = resolvedAssetId;
    cleaned._imageId = resolvedAssetId;
    cleaned.originalUrl = originalProxyUrl;
    cleaned.previewUrl = previewProxyUrl;
    cleaned._originalUrl = cleaned.originalUrl;
    cleaned._publicUrl = cleaned.originalUrl;
    cleaned._previewUrl = cleaned.previewUrl;
    cleaned.url = cleaned.previewUrl;
    if (cleaned.error === "图片加载失败，点击重试") cleaned.error = "";
  }
  if (String(cleaned.url || "").startsWith("blob:") || DATA_URL_RE.test(String(cleaned.url || ""))) {
    cleaned.url = "";
  }
  delete cleaned._uploadError;
  return normalizeCanvasNodeMetadata(cleaned);
}

const LINK_ROLE_VALUES = new Set(["reference_image", "reference_video", "first_frame", "last_frame", "character", "style", "shot_script", "reference_audio", "product_info", "workflow_dependency", "edit_source", "result_source", "result_output", "import-input", "import-result"]);
const LEGACY_LINK_ROLES = { info: "product_info", "edit-source": "edit_source", "seedream-ref": "edit_source", "video-ref": "reference_video", result: "result_source", "result-output": "result_output", "import-input": "import-input", "import-result": "import-result" };

function normalizeProjectLink(link) {
  if (!link || typeof link !== "object" || link.from == null || link.to == null || String(link.from) === String(link.to)) return null;
  const kind = String(link.kind || "ref");
  const requestedRole = String(link.role || "");
  return {
    ...cleanValue(link),
    id: String(link.id || `lnk_${link.from}_${link.to}`),
    from: link.from,
    to: link.to,
    kind,
    role: kind === "workflow" ? "workflow_dependency" : LINK_ROLE_VALUES.has(requestedRole) ? requestedRole : (LEGACY_LINK_ROLES[kind] || "reference_image"),
    order: Number.isFinite(Number(link.order)) ? Number(link.order) : 0,
  };
}

export function normalizeCanvasProjectDocument(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const nodes = (Array.isArray(source.nodes) ? source.nodes : Array.isArray(source.cards) ? source.cards : [])
    .map(normalizeNode)
    .filter(Boolean);
  const document = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    camera: {
      x: finiteNumber(source.camera?.x, 0),
      y: finiteNumber(source.camera?.y, 0),
      scale: Math.min(4, Math.max(0.1, finiteNumber(source.camera?.scale, 1))),
    },
    nodes,
    links: (Array.isArray(source.links) ? source.links : []).map(normalizeProjectLink).filter(Boolean),
    groups: cleanValue((Array.isArray(source.groups) ? source.groups : []).map(normalizeCanvasAgentScope)),
    frames: cleanValue((Array.isArray(source.frames) ? source.frames : []).map(normalizeCanvasAgentScope)),
    projectMemory: cleanValue(normalizeCanvasProjectMemory(source.projectMemory)),
    settings: cleanValue(source.settings && typeof source.settings === "object" ? source.settings : {}),
  };
  if (Object.hasOwn(source, "desktopConversations")) {
    document.desktopConversations = normalizeDesktopConversations(source.desktopConversations);
  }
  const bytes = Buffer.byteLength(JSON.stringify(document), "utf8");
  if (bytes > PROJECT_DOCUMENT_MAX_BYTES) {
    const error = new Error(`项目数据过大，最大 ${Math.round(PROJECT_DOCUMENT_MAX_BYTES / 1024 / 1024)}MB`);
    error.code = "PROJECT_DOCUMENT_TOO_LARGE";
    throw error;
  }
  return document;
}

export function collectCanvasProjectAssetIds(document = {}) {
  const ids = new Set();
  const addAsset = (value) => {
    const direct = String(value?.assetId || value?._imageId || value?.imageId || "").trim();
    const fromUrl = String(value?.url || value?.originalUrl || value?._originalUrl || value?.publicUrl || "").match(CANVAS_IMAGE_RE)?.[1] || "";
    const id = direct || fromUrl;
    if (id) ids.add(id);
  };
  for (const node of document.nodes || []) {
    addAsset(node);
    if (node?.kind === 'plugin' && Array.isArray(node.plugin?.assetRefs)) {
      for (const ref of node.plugin.assetRefs) if (typeof ref === 'string' && ref) ids.add(ref);
    }
    addAsset(node?._aiEdit?.previous);
    for (const historyItem of Array.isArray(node?._aiEdit?.history) ? node._aiEdit.history : []) addAsset(historyItem);
  }
  for (const id of collectDesktopConversationAssetIds(document.desktopConversations)) ids.add(id);
  return [...ids];
}

function emptyDocument() {
  return normalizeCanvasProjectDocument({});
}

function safeUserFolder(userId) {
  return crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);
}

function projectSummary(record) {
  return {
    id: record.id,
    name: record.name,
    status: record.status || "active",
    revision: Number(record.revision || 1),
    coverAssetId: record.coverAssetId || "",
    nodeCount: Number(record.nodeCount || 0),
    assetCount: Number(record.assetCount || 0),
    bytes: Number(record.bytes || 0),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: record.archivedAt || null,
    // Recovery metadata is internal and lets the client reuse the same
    // conflict copy instead of creating a new project on every retry.
    recoveryKey: record.recoveryKey || "",
    recoveryOf: record.recoveryOf || "",
  };
}

export function createCanvasProjectService({ dataDir, ownsAsset } = {}) {
  const root = path.join(dataDir || process.cwd(), "canvas-projects");
  fs.mkdirSync(root, { recursive: true });
  const locks = new Map();

  // Canvas 文档属于服务器本地主数据集，由加密 OSS 快照服务保护（不再经 Supabase）。
  function storageStatus() {
    return { mode: "local", warning: "" };
  }

  async function withLock(userId, task) {
    const key = String(userId);
    const previous = locks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    locks.set(key, current);
    try {
      return await current;
    } finally {
      if (locks.get(key) === current) locks.delete(key);
    }
  }

  function localPath(userId, name) {
    const folder = path.join(root, safeUserFolder(userId));
    fs.mkdirSync(folder, { recursive: true });
    return path.join(folder, name);
  }

  function readLocalJson(userId, name, fallback) {
    try { return JSON.parse(fs.readFileSync(localPath(userId, name), "utf8")); } catch (error) {
      // An unreadable index must not be mistaken for a deleted project during recovery.
      if (error.code !== 'ENOENT') throw error;
      return plainClone(fallback);
    }
  }

  function writeLocalJson(userId, name, value) {
    const payload = JSON.stringify(value);
    const target = localPath(userId, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, payload, { flush: true });
    fs.renameSync(temp, target);
  }

  function removeLocalJson(userId, name) {
    try { fs.unlinkSync(localPath(userId, name)); } catch {}
  }

  async function readJson(userId, name, fallback) {
    return readLocalJson(userId, name, fallback);
  }

  async function writeJson(userId, name, value) {
    writeLocalJson(userId, name, value);
  }

  async function removeJson(userId, name) {
    removeLocalJson(userId, name);
  }

  async function readIndex(userId) {
    const value = readLocalJson(userId, "index.json", { schemaVersion: 1, projects: [] });
    // The project file is authoritative if we crashed between the two renames.
    const pending = readLocalJson(userId, 'pending-index.json', null);
    if (pending) {
      const position = value.projects.findIndex(item => item.id === pending.id);
      const stored = readLocalJson(userId, `projects/${pending.id}.json`, null);
      if (position < 0 || !stored) throw new Error('项目索引恢复失败');
      if (stored.revision === pending.revision && value.projects[position].revision < pending.revision) {
        value.projects[position] = pending;
        writeLocalJson(userId, 'index.json', value);
      }
      fs.unlinkSync(localPath(userId, 'pending-index.json'));
    }
    return {
      schemaVersion: 1,
      projects: Array.isArray(value?.projects) ? value.projects : [],
    };
  }

  async function writeIndex(userId, index) {
    await writeJson(userId, "index.json", { schemaVersion: 1, projects: index.projects || [] });
  }

  function buildRecord({ id = crypto.randomUUID(), name, document, revision = 1, status = "active", createdAt, recoveryKey = "", recoveryOf = "" } = {}) {
    const normalized = normalizeCanvasProjectDocument(document || emptyDocument());
    const now = new Date().toISOString();
    const assetIds = collectCanvasProjectAssetIds(normalized);
    return {
      id,
      name: String(name || DEFAULT_PROJECT_NAME).trim().slice(0, 60) || DEFAULT_PROJECT_NAME,
      status,
      revision,
      coverAssetId: assetIds.find(id => !id.startsWith('pa_')) || "",
      nodeCount: normalized.nodes.length,
      assetCount: assetIds.length,
      assetIds,
      bytes: Buffer.byteLength(JSON.stringify(normalized), "utf8"),
      createdAt: createdAt || now,
      updatedAt: now,
      archivedAt: status === "archived" ? now : null,
      recoveryKey: String(recoveryKey || "").trim().slice(0, 180),
      recoveryOf: String(recoveryOf || "").trim().slice(0, 120),
      document: normalized,
    };
  }

  async function persistRecord(userId, record, index, ledger) {
    const metadata = { ...record };
    delete metadata.document;
    const position = index.projects.findIndex((item) => item.id === record.id);
    const file = `projects/${record.id}.json`;
    // Private host data is never taken from a renderer document or copied to another project.
    if (position >= 0) ledger ??= readLocalJson(userId, file, null)?.ledger;
    if (ledger && position >= 0) writeLocalJson(userId, 'pending-index.json', metadata);
    writeLocalJson(userId, file, {
      schemaVersion: 1,
      ledger,
      projectId: record.id,
      revision: record.revision,
      updatedAt: record.updatedAt,
      document: record.document,
    });
    if (position >= 0) index.projects[position] = metadata;
    else index.projects.unshift(metadata);
    writeLocalJson(userId, 'index.json', index);
    if (ledger) removeLocalJson(userId, 'pending-index.json');
    return record;
  }

  function checkDesktopAssets(userId, document) {
    if (!Object.hasOwn(document || {}, "desktopConversations") || typeof ownsAsset !== "function") return;
    const normalized = normalizeCanvasProjectDocument(document);
    if (collectCanvasProjectAssetIds(normalized).some((id) => !id.startsWith('pa_') && !ownsAsset(userId, id))) {
      const error = new Error("同步素材缺失或不属于当前账号，请先补传项目使用的素材");
      error.code = "PROJECT_SYNC_ASSET_UNAVAILABLE";
      throw error;
    }
  }

  async function preserveHostState(userId, projectId, incoming) {
    const stored = await readJson(userId, `projects/${projectId}.json`, null);
    if (!stored?.document) throw new Error("项目正文缺失，已停止覆盖");
    const plugins = (stored.document.nodes || []).filter(node => node.kind === 'plugin');
    if (plugins.length) {
      // Legacy canvas saves own geometry, not the registered business snapshot.
      const nodes = [...(incoming?.nodes || incoming?.cards || [])];
      for (const old of plugins) {
        const i = nodes.findIndex(n => String(n?.id) === String(old.id));
        if (i < 0) nodes.push(old);
        else nodes[i] = { ...old, ...nodes[i], kind: 'plugin', plugin: old.plugin };
      }
      const previous = new Map((stored.document.links || []).map(link => [link.id, link]));
      const links = (incoming?.links ?? stored.document.links ?? []).map(link => {
        const old = previous.get(link?.id || `lnk_${link?.from}_${link?.to}`);
        if (!old || old.from !== link.from || old.to !== link.to) return link;
        return { ...link, fromPort: link.fromPort ?? old.fromPort, toPort: link.toPort ?? old.toPort };
      });
      incoming = { ...incoming, nodes, links };
    }
    if (Object.hasOwn(incoming || {}, 'desktopConversations') || !Object.hasOwn(stored.document, "desktopConversations")) return incoming;
    return { ...(incoming || {}), desktopConversations: stored.document.desktopConversations };
  }

  async function createUnlocked(userId, input = {}, index = null, copiedLedger) {
    const targetIndex = index || await readIndex(userId);
    checkDesktopAssets(userId, input.document);
    const recoveryKey = String(input.recoveryKey || "").trim();
    if (recoveryKey) {
      const existing = targetIndex.projects.find((item) => (
        item?.status !== "archived" && String(item?.recoveryKey || "") === recoveryKey
      ));
      if (existing) {
        if (!input.document) return existing;
        const refreshed = buildRecord({
          ...existing,
          id: existing.id,
          name: input.name || existing.name,
          status: existing.status,
          createdAt: existing.createdAt,
          revision: Number(existing.revision || 1) + 1,
          recoveryKey,
          recoveryOf: input.recoveryOf || existing.recoveryOf,
          document: await preserveHostState(userId, existing.id, input.document),
        });
        await persistRecord(userId, refreshed, targetIndex);
        return refreshed;
      }
    }
    const record = buildRecord({ name: input.name, document: input.document });
    record.recoveryKey = recoveryKey.slice(0, 180);
    record.recoveryOf = String(input.recoveryOf || "").trim().slice(0, 120);
    // Only explicit duplication grants a second project access to immutable objects.
    for (const receipt of copiedLedger?.receipts || []) receipt.projectId = record.id;
    await persistRecord(userId, record, targetIndex, copiedLedger);
    return record;
  }

  async function list(userId, { includeArchived = false } = {}) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      if (!index.projects.length) await createUnlocked(userId, {}, index);
      const refreshed = index.projects.length ? index : await readIndex(userId);
      return refreshed.projects
        .filter((item) => includeArchived || item.status !== "archived")
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map(projectSummary);
    });
  }

  async function create(userId, input = {}) {
    return withLock(userId, async () => projectSummary(await createUnlocked(userId, input)));
  }

  async function get(userId, projectId) {
    const index = await readIndex(userId);
    const metadata = index.projects.find((item) => item.id === projectId);
    if (!metadata) return null;
    const stored = await readJson(userId, `projects/${projectId}.json`, null);
    if (!stored?.document) throw new Error("项目正文缺失，已停止覆盖");
    return { ...projectSummary(metadata), document: normalizeCanvasProjectDocument(stored.document) };
  }

  // Internal only. Unlike get/save this never accepts serialized ledger state from clients.
  async function pluginProject(userId, projectId, revision, mutate) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const metadata = index.projects.find(item => item.id === projectId);
      if (!metadata) return null;
      const stored = readLocalJson(userId, `projects/${projectId}.json`, null);
      if (!stored?.document) throw new Error('项目正文缺失，已停止覆盖');
      const ledger = stored.ledger ?? { receipts: [], bindings: [] };
      const document = normalizeCanvasProjectDocument(stored.document);
      if (!mutate) return { document, ledger, revision: metadata.revision };
      if (metadata.revision !== revision || stored.revision !== revision || metadata.status === 'archived') {
        throw Object.assign(new Error('项目已变更'), { code: 'REVISION_CONFLICT' });
      }
      const result = await mutate(document, ledger);
      checkDesktopAssets(userId, document);
      const record = buildRecord({ ...metadata, document, revision: revision + 1 });
      await persistRecord(userId, record, index, ledger);
      return result;
    });
  }

  async function save(userId, projectId, { name, revision, updatedAt, document } = {}) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const metadata = index.projects.find((item) => item.id === projectId);
      if (!metadata) return null;
      const expected = Number(revision);
      if (!Number.isFinite(expected) || expected !== Number(metadata.revision) ||
          (updatedAt !== undefined && updatedAt !== metadata.updatedAt)) {
        const error = new Error("项目已在其他页面更新，请重新载入后再保存");
        error.code = "REVISION_CONFLICT";
        error.currentRevision = Number(metadata.revision || 1);
        throw error;
      }
      checkDesktopAssets(userId, document);
      const previousAssetIds = [...(metadata.assetIds || [])];
      const record = buildRecord({
        ...metadata,
        id: metadata.id,
        name: typeof name === "string" ? name.trim().slice(0, 60) || metadata.name : metadata.name,
        status: metadata.status,
        createdAt: metadata.createdAt,
        revision: expected + 1,
        document: await preserveHostState(userId, projectId, document),
      });
      await persistRecord(userId, record, index);
      const referenced = new Set(index.projects.flatMap((item) => item.assetIds || []));
      return {
        project: projectSummary(record),
        orphanedAssetIds: previousAssetIds.filter((id) => !referenced.has(id)),
      };
    });
  }

  async function rename(userId, projectId, name) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const record = index.projects.find((item) => item.id === projectId);
      if (!record) return null;
      record.name = String(name || "").trim().slice(0, 60) || record.name;
      record.updatedAt = new Date().toISOString();
      await writeIndex(userId, index);
      return projectSummary(record);
    });
  }

  async function duplicate(userId, projectId, name) {
    return withLock(userId, async () => {
      const source = await get(userId, projectId);
      if (!source) return null;
      const stored = readLocalJson(userId, `projects/${projectId}.json`, null);
      const record = await createUnlocked(userId, {
        name: String(name || `${source.name} 副本`).slice(0, 60),
        document: source.document,
      }, null, stored?.ledger);
      return projectSummary(record);
    });
  }

  async function archive(userId, projectId, archived = true) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const record = index.projects.find((item) => item.id === projectId);
      if (!record) return null;
      record.status = archived ? "archived" : "active";
      record.archivedAt = archived ? new Date().toISOString() : null;
      record.updatedAt = new Date().toISOString();
      await writeIndex(userId, index);
      if (archived && !index.projects.some((item) => item.status !== "archived")) {
        await createUnlocked(userId, {}, index);
      }
      return projectSummary(record);
    });
  }

  async function remove(userId, projectId) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const position = index.projects.findIndex((item) => item.id === projectId);
      if (position < 0) return null;
      const [removed] = index.projects.splice(position, 1);
      await removeJson(userId, `projects/${projectId}.json`);
      await writeIndex(userId, index);
      if (!index.projects.some((item) => item.status !== "archived")) await createUnlocked(userId, {}, index);
      const remainingAssets = new Set(index.projects.flatMap((item) => item.assetIds || []));
      return {
        project: projectSummary(removed),
        orphanedAssetIds: (removed.assetIds || []).filter((id) => !remainingAssets.has(id)),
      };
    });
  }

  async function removeMany(userId, projectIds, { preserveProjectId } = {}) {
    return withLock(userId, async () => {
      const index = await readIndex(userId);
      const preserved = index.projects.find((item) => item.id === preserveProjectId && item.status !== "archived");
      if (!preserved) {
        const error = new Error("必须保留一个有效的当前项目");
        error.code = "PRESERVED_PROJECT_REQUIRED";
        throw error;
      }

      const requested = new Set(
        (Array.isArray(projectIds) ? projectIds : [])
          .map((id) => String(id || "").trim())
          .filter((id) => id && id !== preserved.id),
      );
      const removed = index.projects.filter((item) => requested.has(item.id));
      if (!removed.length) return { projects: [], orphanedAssetIds: [], preservedProjectId: preserved.id };

      index.projects = index.projects.filter((item) => !requested.has(item.id));
      await writeIndex(userId, index);
      await Promise.allSettled(removed.map((item) => removeJson(userId, `projects/${item.id}.json`)));

      const remainingAssets = new Set(index.projects.flatMap((item) => item.assetIds || []));
      const orphanedAssetIds = [...new Set(
        removed.flatMap((item) => item.assetIds || []).filter((id) => !remainingAssets.has(id)),
      )];
      return {
        projects: removed.map(projectSummary),
        orphanedAssetIds,
        preservedProjectId: preserved.id,
      };
    });
  }

  // Keep the original host ledger; renderer input cannot supply either the snapshot or revision.
  function editNode(userId,target,commit){
    return withLock(userId,async()=>{
      const index=await readIndex(userId);
      const meta=index.projects.find(p=>p.id===target.projectId);
      if(!meta||meta.status==='archived'||meta.revision!==target.revision)throw Error('项目版本冲突，请重新载入');
      const file=`projects/${meta.id}.json`,prev=readLocalJson(userId,file,null);
      const matches=prev?.document?.nodes?.filter(n=>String(n.id)===String(target.nodeId));
      if(prev?.revision!==meta.revision||matches?.length!==1||matches[0].assetId!==target.assetId)throw Error('节点已变更，请重新载入');
      return commit(matches[0],()=>{
        const record=buildRecord({...meta,revision:meta.revision+1,document:prev.document});
        const {document,...summary}=record;
        return {summary,project:projectSummary(record),cas(){
          checkDesktopAssets(userId,document);
          writeLocalJson(userId,file,{...prev,revision:record.revision,updatedAt:record.updatedAt,document});
        }};
      });
    });
  }
  function editRecovery(userId,j,repair=false){
    const {target,asset,version}=j;
    const current=readLocalJson(userId,`projects/${target.projectId}.json`,null);
    const nodes=current?.document?.nodes?.filter(n=>String(n.id)===String(target.nodeId));
    if(nodes?.length!==1)throw Error('恢复失败：项目节点缺失');
    const [node]=nodes;
    if(current.revision===target.revision&&node.assetId===target.assetId&&(node.editVersion||null)===target.parent)return false;
    if(current.revision!==target.revision+1||node.assetId!==asset.id||node.editVersion!==version.id)throw Error('恢复失败：项目版本不明确');
    if(repair){
      const index=readLocalJson(userId,'index.json',null);
      const pos=index?.projects?.findIndex(p=>p.id===target.projectId);
      if(!(pos>=0)||![target.revision,current.revision].includes(index.projects[pos].revision))throw Error('恢复失败：项目索引冲突');
      index.projects[pos]=j.summary;
      writeLocalJson(userId,'index.json',index);
    }
    return true;
  }
  return {
    editNode,editRecovery,list, create, get, save, rename, duplicate, archive, remove, removeMany, pluginProject,
    getStorageStatus: storageStatus,
  };
}

export const canvasProjectLimits = {
  PROJECT_DOCUMENT_MAX_BYTES,
  PROJECT_SCHEMA_VERSION,
};
