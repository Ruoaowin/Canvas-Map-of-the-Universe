import express from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { assetMime, desktopError, MAX_ASSET_BYTES, MAX_IMAGE_BYTES } from './store.js';
import { validateSvg } from './svg-result.js';
import { createThumbnailQueue } from './local-gallery.js';

export function dataMedia(value, fallbackMime, imageResult = false) {
  const text = String(value || '');
  const match = /^data:([^;]+);base64,([a-zA-Z0-9+/=\s]+)$/s.exec(text);
  const encoded = match?.[2] || (fallbackMime && /^[a-zA-Z0-9+/=\s]+$/.test(text) ? text : '');
  if (!encoded) throw desktopError('媒体数据格式无效');
  const mime = assetMime(match?.[1] || fallbackMime, imageResult);
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length > (mime.startsWith('video/') ? MAX_ASSET_BYTES : MAX_IMAGE_BYTES)) {
    throw desktopError('媒体文件为空或超过大小限制', 'DESKTOP_ASSET_SIZE', 413);
  }
  return { bytes, mime };
}

export function mediaId(value) {
  const input = String(value || '');
  const match = /^(?:walangx-studio:\/\/workbench)?\/api\/canvas\/images\/([A-Za-z0-9_-]+)(?:[/?#]|$)/.exec(input);
  return match?.[1] || (/^[A-Za-z0-9_-]{1,128}$/.test(input) ? input : '');
}

export async function createAssetsRouter({ assets, dataDir, readRemote }) {
  const router = express.Router();
  const uploadRoot = join(dataDir, 'uploads');
  await mkdir(uploadRoot, { recursive: true });
  for (const name of await readdir(uploadRoot)) {
    if (/^[a-f0-9-]{36}\.(?:original|preview)(?:\.[a-f0-9-]{36}\.tmp)?$/.test(name)) await rm(join(uploadRoot, name), { force: true });
  }
  const pending = new Map();
  const uploadPath = (id, slot) => `/api/canvas/images/direct-upload/blob/${id}/${slot}`;
  const missing = () => desktopError('素材不存在', 'DESKTOP_ASSET_MISSING', 404);
  const mediaType = (mime) => mime.startsWith('video/') ? MAX_ASSET_BYTES : MAX_IMAGE_BYTES;
  const get = id => {
    const item = assets.get(mediaId(id));
    if (!item) throw missing();
    return item;
  };
  const clearUpload = async id => {
    pending.delete(id);
    await Promise.all(['original', 'preview'].map(slot => rm(join(uploadRoot, `${id}.${slot}`), { force: true })));
  };
  const timer = setInterval(() => {
    for (const row of pending.values()) {
      if (!row.finalizing && !row.active.size && Date.now() - row.time > 30 * 60 * 1000) void clearUpload(row.id).catch(() => {});
    }
  }, 60_000);
  timer.unref();

  router.post('/direct-upload/init', (req, res) => {
    const mime = assetMime(req.body?.mime);
    const size = Number(req.body?.size);
    if (!Number.isSafeInteger(size) || size <= 0 || size > mediaType(mime)) {
      throw desktopError('上传大小无效', 'DESKTOP_ASSET_SIZE', 413);
    }
    if (pending.size >= 100) throw desktopError('待完成的上传太多', 'DESKTOP_UPLOAD_LIMIT', 429);
    const id = randomUUID();
    const name = String(req.body?.name || 'media').slice(0, 255);
    pending.set(id, { id, mime, name, size, active: new Set(), time: Date.now() });
    res.json({ ok: true, upload: {
      id, name, mime, provider: 'desktop', uploadMode: 'server-proxy',
      original: { signedUrl: uploadPath(id, 'original'), mime },
      ...(mime.startsWith('image/') ? { preview: { signedUrl: uploadPath(id, 'preview'), mime: 'image/webp' } } : {}),
    } });
  });

  router.put('/direct-upload/blob/:id/:slot', async (req, res) => {
    const { id, slot } = req.params;
    const row = pending.get(id);
    if (!row || !['original', 'preview'].includes(slot) || (slot === 'preview' && !row.mime.startsWith('image/'))) throw missing();
    if (row.finalizing || row.active.has(slot)) throw desktopError('上传处理中', 'DESKTOP_UPLOAD_BUSY', 409);
    const limit = slot === 'original' ? row.size : 8 * 1024 * 1024;
    const expectedMime = slot === 'original' ? row.mime : 'image/webp';
    if (assetMime(req.get('content-type')) !== expectedMime) throw desktopError('上传格式与声明不一致');
    const file = join(uploadRoot, `${id}.${slot}`);
    const temporary = `${file}.${randomUUID()}.tmp`;
    row.active.add(slot);
    let size = 0;
    try {
      // Keep the incoming request outside the pipeline so an over-limit response can still be returned.
      const counter = new Transform({ transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > limit) callback(desktopError('上传超过声明大小', 'DESKTOP_ASSET_SIZE', 413));
        else callback(null, chunk);
      } });
      const aborted = () => counter.destroy(desktopError('上传中断'));
      req.once('aborted', aborted);
      try {
        const writing = pipeline(counter, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
        req.pipe(counter);
        await writing;
      } finally {
        req.unpipe(counter);
        req.removeListener('aborted', aborted);
      }
      if (!size || (slot === 'original' && size !== limit)) throw desktopError('上传不完整');
      await rename(temporary, file);
      res.json({ ok: true, size });
    } finally {
      row.active.delete(slot);
      row.time = Date.now();
      await rm(temporary, { force: true });
    }
  });

  router.post('/direct-upload/complete', async (req, res) => {
    const id = String(req.body?.id || '');
    const existing = assets.get(id);
    if (existing) return res.json({ ok: true, item: existing, persistent: true });
    const row = pending.get(id);
    if (!row) throw missing();
    if (row.finalizing || row.active.size) throw desktopError('上传处理中', 'DESKTOP_UPLOAD_BUSY', 409);
    row.finalizing = true;
    try {
      const bytes = await readFile(join(uploadRoot, `${id}.original`)).catch(() => null);
      if (!bytes || bytes.length !== row.size) throw desktopError('原文件尚未完整上传');
      const preview = req.body?.previewUploaded && row.mime.startsWith('image/')
        ? await readFile(join(uploadRoot, `${id}.preview`)).catch(() => null)
        : null;
      const item = await assets.save({ ...row, bytes, previewBytes: preview, layout: req.body?.layout || {} });
      await clearUpload(id);
      res.json({ ok: true, item, persistent: true });
    } finally { row.finalizing = false; }
  });

  router.post('/direct-upload/cancel', async (req, res) => {
    const id = String(req.body?.id || '');
    const row = pending.get(id);
    if (row?.finalizing || row?.active.size) throw desktopError('上传处理中', 'DESKTOP_UPLOAD_BUSY', 409);
    if (row) await clearUpload(id);
    res.json({ ok: true });
  });

  const thumbnail = createThumbnailQueue();
  router.get('/gallery', (req,res) => {
    res.set('Cache-Control','no-store').json({ok:true,...assets.gallery.page(req.query)});
  });
  router.get('/:id/thumbnail', (req,res) => {
    const record=get(req.params.id);
    if (record.kind !== 'image') throw missing();
    thumbnail(res,()=>{
      if (record.previewSha256) {
        try { return assets.locate(record,true).path; } catch { /* Try the original below. */ }
      }
      return assets.locate(record).path;
    });
  });
  router.get('/mine', (req, res) => {
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    const items = assets.list();
    res.json({ ok: true, items: items.slice(0, limit), total: items.length, persistent: true, ttlHours: null });
  });
  router.post('/', async (req, res) => {
    const source = req.body?.images;
    if (!Array.isArray(source) || !source.length || source.length > 10) throw desktopError('每次上传 1 到 10 张图片');
    const toSave = source.map(item => ({ ...dataMedia(item.base64 || item.data || item.dataUrl, item.mime || 'image/png'), name: item.name, layout: item.layout, source: item.source }));
    const items = [];
    for (const item of toSave) items.push(await assets.save(item));
    res.json({ ok: true, items, persistent: true, ttlHours: null, maxBytes: MAX_IMAGE_BYTES, maxVideoBytes: MAX_ASSET_BYTES });
  });
  router.post('/import-urls', async (req, res) => {
    const source = req.body?.items;
    if (!Array.isArray(source) || !source.length || source.length > 10) throw desktopError('每次导入 1 到 10 个素材');
    const items = [];
    const errors = [];
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(45_000);
    const signal = AbortSignal.any([controller.signal, deadline]);
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      for (const [index, item] of source.entries()) {
        if (controller.signal.aborted) return;
        const sourceUrl = item?.url || item?.originalUrl;
        try {
          const data = /^data:/i.test(sourceUrl || '')
            ? dataMedia(sourceUrl)
            : await readRemote(sourceUrl, { signal });
          if (controller.signal.aborted) return;
          const saved = await assets.save({ ...data, name: item?.name, layout: item?.layout, source: 'import' });
          items.push({ ...saved, sourceUrl });
        } catch (cause) {
          errors.push({ index, code: cause.status ? cause.code : undefined, error: cause.status ? cause.message : '素材导入失败，请检查地址及网络' });
        }
      }
      res.json({ ok: true, items, errors, persistent: true });
    } finally { res.off('close', abort); }
  });
  router.post('/delete-batch', async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 50).map(mediaId).filter(Boolean))];
    if (!ids.length) throw desktopError('请选择素材');
    const results = [];
    for (const id of ids) results.push({ id, ok: await assets.remove(id) });
    res.json({ ok: true, results, deleted: results.filter(row => row.ok).length });
  });
  router.get('/:id/info', async (req, res) => {
    const item = get(req.params.id);
    if (item.kind !== 'image') throw desktopError('只能查看图片信息');
    const { path, mime } = assets.locate(item);
    const metadata = await sharp(path).metadata().catch(() => null);
    const frameHeight = metadata?.pageHeight ?? metadata?.height;
    const rotated = metadata?.orientation >= 5 && metadata.orientation <= 8;
    const width = rotated ? frameHeight : metadata?.width;
    const height = rotated ? metadata?.width : frameHeight;
    const format = ['png', 'jpeg', 'webp', 'gif'].includes(metadata?.format) ? `image/${metadata.format}` : mime;
    // Only return file properties used by the information panel. Never pass metadata or asset records through.
    const source = ['upload', 'import', 'generated'].includes(item.source) ? item.source : undefined;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, image: { width, height, mime: format, sizeBytes: item.size, source } });
  });
  router.use('/:id', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
    next();
  });
  router.get('/:id/preview', (req, res) => {
    const { path, root, mime } = assets.locate(get(req.params.id), true);
    res.sendFile(basename(path), { root, headers: { 'Content-Type': mime } });
  });
  router.get('/:id/preview-format', (req, res) => {
    const { mime } = assets.locate(get(req.params.id), true);
    res.json({ ok: true, mime });
  });
  router.get('/:id/svg-layers', async (req, res) => {
    const item = get(req.params.id);
    if (item.mime !== 'image/svg+xml' || !item.svgInfo?.layerCount) throw missing();
    const { layers } = validateSvg(await readFile(assets.locate(item).path), { layered: item.svgInfo.layered });
    res.json({ ok: true, layers });
  });
  router.get('/:id/svg-layers/:index', async (req, res) => {
    const item = get(req.params.id);
    if (item.mime !== 'image/svg+xml' || !item.svgInfo?.layerCount || !/^\d{1,2}$/.test(req.params.index)) throw missing();
    const { bytes } = validateSvg(await readFile(assets.locate(item).path), { layered: item.svgInfo.layered, layerIndex: Number(req.params.index) });
    res.type('image/svg+xml').send(bytes);
  });
  router.get('/:id/crop', async (req, res) => {
    const item = get(req.params.id);
    if (item.kind !== 'image') throw desktopError('只能裁剪图片');
    const image = sharp(assets.locate(item).path);
    const metadata = await image.metadata();
    const left = Math.max(0, Math.floor(Number(req.query.x) || 0));
    const top = Math.max(0, Math.floor(Number(req.query.y) || 0));
    const width = Math.min(metadata.width - left, Math.floor(Number(req.query.w || req.query.width) || metadata.width));
    const height = Math.min(metadata.height - top, Math.floor(Number(req.query.h || req.query.height) || metadata.height));
    if (width < 1 || height < 1) throw desktopError('裁剪范围无效');
    res.type('image/png').send(await image.extract({ left, top, width, height }).png().toBuffer());
  });
  router.get('/:id', (req, res) => {
    const { path, root, mime } = assets.locate(get(req.params.id));
    if (mime === 'image/svg+xml') res.setHeader('Content-Disposition', 'attachment; filename="image.svg"');
    res.sendFile(basename(path), { root, headers: { 'Content-Type': mime } });
  });
  router.post('/:id/ensure-preview', (req, res) => {
    res.json({ ok: true, queued: false, item: get(req.params.id) });
  });
  router.patch('/:id/layout', (req, res) => {
    const item = get(req.params.id);
    res.json({ ok: true, item: assets.updateLayout(item.id, req.body) });
  });
  router.patch('/:id/name', async (req, res) => {
    if (typeof req.body?.name !== 'string') throw desktopError('素材名称无效', 'DESKTOP_ASSET_NAME', 400);
    const item = get(req.params.id);
    const updated = await assets.rename(item.id, req.body.name);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, item: updated });
  });
  router.delete('/:id', async (req, res) => {
    const item = get(req.params.id);
    await assets.remove(item.id);
    res.json({ ok: true, id: item.id });
  });
  return { router, close: () => clearInterval(timer) };
}
