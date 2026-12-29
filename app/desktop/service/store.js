import { lstat, rename as renameFile, unlink, writeFile } from 'node:fs/promises';
import { lstatSync, mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMediaFolders, unavailableFolder } from './storage-paths.js';
import { openGalleryIndex } from './local-gallery.js';
import { assetRenameName } from '../../shared/asset-library.js';

export const MAX_ASSET_BYTES = 256 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 48 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/heic', 'image/heif']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/mpeg', 'video/x-msvideo', 'video/x-matroska']);

export function desktopError(message, code = 'DESKTOP_INVALID_REQUEST', status = 400) {
  return Object.assign(new Error(message), { code, status });
}

export function assetMime(value, imageResult = false) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase();
  if (imageResult === true && mime === 'image/svg+xml') return mime;
  if (IMAGE_TYPES.has(mime) || VIDEO_TYPES.has(mime)) return mime;
  throw desktopError('不支持此媒体文件格式', 'DESKTOP_ASSET_TYPE');
}

export function openStore(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'studio.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS records (
      category TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (category, id)
    );
    CREATE TABLE IF NOT EXISTS request_keys (
      category TEXT NOT NULL, request_key TEXT NOT NULL, resource_id TEXT NOT NULL,
      PRIMARY KEY (category, request_key)
    );
    CREATE TABLE IF NOT EXISTS asset_numbers (
      id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS asset_sequence (
      name TEXT PRIMARY KEY, value INTEGER NOT NULL
    );
  `);
  const assetNumbers = openAssetNumbers(db);
  const get = db.prepare('SELECT data FROM records WHERE category = ? AND id = ?');
  const all = db.prepare('SELECT data FROM records WHERE category = ? ORDER BY updated_at DESC');
  const activeGeneration = db.prepare("SELECT 1 FROM records WHERE category = 'task' AND json_extract(data, '$.status') IN ('submitting', 'processing') LIMIT 1");
  const save = db.prepare(`INSERT INTO records (category, id, data, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (category, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`);
  const remove = db.prepare('DELETE FROM records WHERE category = ? AND id = ?');
  const lookupKey = db.prepare('SELECT resource_id FROM request_keys WHERE category = ? AND request_key = ?');
  const insertKey = db.prepare('INSERT INTO request_keys (category, request_key, resource_id) VALUES (?, ?, ?)');
  const read = (category, id) => JSON.parse(get.get(category, id)?.data || 'null');
  const list = category => all.all(category).map(row => JSON.parse(row.data));
  const write = (category, id, data) => {
    save.run(category, id, JSON.stringify(data), Date.now());
    return data;
  };
  function once(category, key, id, create) {
    if (!key) return { id, created: true, value: create?.() };
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = lookupKey.get(category, key)?.resource_id;
      if (previous) {
        db.exec('COMMIT');
        return { id: previous, created: false };
      }
      const value = create?.();
      insertKey.run(category, key, id);
      db.exec('COMMIT');
      return { id, created: true, value };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = operation();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    read, list, write, once, transaction, gallery: openGalleryIndex(db), assetNumbers,
    hasActiveGeneration: () => Boolean(activeGeneration.get()),
    remove: (category, id) => remove.run(category, id),
    chat: id => read('chat', id) || { messages: [], summary: '' },
    saveChat: (id, data) => write('chat', id, data),
    close: () => db.close(),
  };
}

function openAssetNumbers(db) {
  const getNumber = db.prepare('SELECT number FROM asset_numbers WHERE id = ?');
  const bindNumber = db.prepare('INSERT OR IGNORE INTO asset_numbers (id, number) VALUES (?, ?)');
  const readSequence = db.prepare("SELECT value FROM asset_sequence WHERE name = 'asset'");
  const writeSequence = db.prepare("INSERT INTO asset_sequence (name, value) VALUES ('asset', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value");
  const readRecords = db.prepare(`SELECT id, json_extract(data,'$.number') AS number,
    coalesce(json_extract(data,'$.createdAt'), updated_at) AS created
    FROM records WHERE category = 'asset'`);
  const writeNumber = db.prepare(`UPDATE records SET data = json_set(data, '$.number', ?)
    WHERE category = 'asset' AND id = ?`);
  let sequence = Number(readSequence.get()?.value || 0);
  const rows = readRecords.all();
  let maxNumber = 0;
  for (const row of rows) {
    const number = Number(row.number);
    if (Number.isSafeInteger(number) && number > 0) {
      maxNumber = Math.max(maxNumber, number);
      bindNumber.run(row.id, number);
    }
  }
  if (sequence < maxNumber) sequence = maxNumber;
  const missing = rows
    .filter(row => !(Number.isSafeInteger(Number(row.number)) && Number(row.number) > 0))
    .sort((a, b) => (Number(a.created) - Number(b.created)) || String(a.id).localeCompare(String(b.id)));
  if (missing.length) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of missing) {
        sequence += 1;
        writeNumber.run(sequence, row.id);
        bindNumber.run(row.id, sequence);
      }
      writeSequence.run(sequence);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } else if (!readSequence.get()) {
    writeSequence.run(sequence);
  }
  return {
    get: id => getNumber.get(String(id))?.number || null,
    allocate() {
      sequence += 1;
      writeSequence.run(sequence);
      return sequence;
    },
    bind(id, number) { bindNumber.run(String(id), number); },
  };
}

function assetLink(id) { return `/api/canvas/images/${encodeURIComponent(id)}`; }

export function openAssets(dataDir, store) {
  const folders = openMediaFolders(dataDir, store);
  const digestText = /^[a-f0-9]{64}$/;
  const file = (root, digest) => {
    if (!digestText.test(digest)) throw desktopError('媒体标识无效');
    return join(root, digest);
  };
  let operations = Promise.resolve();
  function serialize(work) {
    const result = operations.then(work);
    operations = result.catch(() => {});
    return result;
  }
  const get = id => {
    const stored=store.read('asset',String(id||''));
    if(stored)return stored;
    const local=store.read('localPathMaterial',String(id||''));
    if(!local||!local.sha256||!['image','video'].includes(local.kind))return null;
    const url=`/api/desktop/local-materials/${encodeURIComponent(local.id)}/content`;
    return {id:local.id,assetId:local.id,url,originalUrl:url,previewUrl:url,name:local.name,mime:local.mime,size:local.size,sha256:local.sha256,kind:local.kind,type:local.kind,mediaType:local.kind,source:'local-path',number:0,persistent:false,localPath:true,path:local.path};
  };
  function locate(record, preview = false) {
    if(record?.localPath){
      try{const info=lstatSync(record.path||get(record.id)?.localPath||'');if(info.isFile()&&!info.isSymbolicLink())return{root:join(record.path,'..'),path:record.path,mime:record.mime};}catch{}
    }
    const root = folders.checkedRoot(record.storageKey);
    const hasPreview = preview && Boolean(record.previewSha256);
    const path = file(root, hasPreview ? record.previewSha256 : record.sha256);
    try {
      const info = lstatSync(path);
      if (info.isFile() && !info.isSymbolicLink()) return { root, path, mime: hasPreview ? record.previewMime || 'image/webp' : record.mime };
    } catch { /* The drive or original may have been moved outside Studio. */ }
    throw desktopError('本机文件不存在，请检查储存目录和磁盘。', 'DESKTOP_ASSET_MISSING', 404);
  }
  function list() { return store.list('asset'); }
  async function storeBytes(root, bytes) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const target = file(root, sha256);
    const current = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (current && (!current.isFile() || current.isSymbolicLink() || current.size !== bytes.length)) throw unavailableFolder();
    if (!current) {
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        await renameFile(temporary, target);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    }
    return sha256;
  }
  async function save({ bytes, mime, name, source = 'upload', layout = {}, id = randomUUID(), previewBytes, previewMime, svgInfo }) {
    if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes || []);
    mime = assetMime(mime, source === 'generated');
    const kind = mime.startsWith('video/') ? 'video' : 'image';
    if (!bytes.length || bytes.length > (kind === 'image' ? MAX_IMAGE_BYTES : MAX_ASSET_BYTES)) {
      throw desktopError('媒体文件为空或超过大小限制', 'DESKTOP_ASSET_SIZE', 413);
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw desktopError('素材标识无效');
    return serialize(async () => {
      const previous = store.read('asset', id);
      if (previous) return previous;
      const storageKey = folders.activeKey(kind);
      const root = folders.checkedRoot(storageKey);
      const sha256 = await storeBytes(root, bytes);
      const previewSha256 = previewBytes?.length ? await storeBytes(root, previewBytes) : undefined;
      const url = assetLink(id);
      const number = store.assetNumbers.allocate();
      const saved = store.write('asset', id, {
        id, assetId: id, url, originalUrl: url, publicUrl: url, previewUrl: previewSha256 ? `${url}/preview` : url,
        name: String(name || (kind === 'video' ? 'video.mp4' : 'image.png')).slice(0, 255),
        mime, size: bytes.length, sha256, previewSha256, ...(previewSha256 && previewMime === 'image/png' ? { previewMime } : {}),
        ...(mime === 'image/svg+xml' && svgInfo ? { svgInfo } : {}),
        ...(storageKey ? { storageKey } : {}), kind, type: kind, mediaType: kind, source, layout,
        number, expiresAt: null, persistent: true, createdAt: Date.now(),
      });
      store.assetNumbers.bind(id, number);
      return saved;
    });
  }
  function remove(id) {
    return serialize(async () => {
      const record = get(id);
      if (!record) return false;
      if(store.read('editSource',record.id)||store.read('editVersion',record.id))throw desktopError('本地编辑的分层版本仍在引用这份素材，无法删除。','EDIT_SOURCE_PINNED',409);
      // Virtual path-backed materials are not owned by the managed asset store.
      // Never let their metadata removal unlink an original or a coincidentally
      // identical content-addressed library file.
      if (record.localPath) return false;
      const key = record.storageKey || '';
      const root = folders.checkedRoot(key);
      store.remove('asset', String(id));
      const used = new Set(list().filter(item => (item.storageKey || '') === key).flatMap(item => [item.sha256, item.previewSha256]));
      for (const digest of new Set([record.sha256, record.previewSha256])) {
        if (digest && !used.has(digest)) await unlink(file(root, digest)).catch(error => {
          if (!['ENOENT', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
        });
      }
      return true;
    });
  }
  function updateLayout(id, update) {
    const item = store.read('asset', id);
    if (!item) throw desktopError('素材不存在', 'DESKTOP_ASSET_MISSING', 404);
    return store.write('asset', id, { ...item, layout: { ...item.layout, ...update } });
  }
  function rename(id, name) {
    return serialize(async () => {
      const item = get(id);
      if (!item) throw desktopError('素材不存在', 'DESKTOP_ASSET_MISSING', 404);
      if (item.localPath) throw desktopError('本地路径素材请在原文件重命名后重新定位，不能改写资产库副本名称','DESKTOP_LOCAL_MATERIAL_READONLY',409);
      const renamed = assetRenameName(name, item.name);
      if (!renamed.ok) throw desktopError(renamed.error, 'DESKTOP_ASSET_NAME', 400);
      if (renamed.name === item.name) return item;
      return store.write('asset', id, { ...item, name: renamed.name });
    });
  }
  function publishEdit(bytes,commit){
    return serialize(async()=>{
      if(!bytes.length||bytes.length>MAX_IMAGE_BYTES)throw Error('派生图超出素材大小限制');
      const storageKey=folders.activeKey('image'),root=folders.checkedRoot(storageKey);
      const sha256=createHash('sha256').update(bytes).digest('hex');
      const id=randomUUID(),url=assetLink(id);
      const asset={id,assetId:id,name:`编辑-${id.slice(0,8)}.png`,storageKey,sha256,size:bytes.length,
        url,publicUrl:url,originalUrl:url,previewUrl:url,mime:'image/png',kind:'image',type:'image',mediaType:'image',
        source:'rust-edit',layout:{},persistent:true,expiresAt:null,createdAt:Date.now()};
      return commit(asset,file(root,sha256));
    });
  }
  return { publishEdit,get, list, locate, folders, gallery: store.gallery, save, remove, updateLayout, rename, wait: () => operations };
}
