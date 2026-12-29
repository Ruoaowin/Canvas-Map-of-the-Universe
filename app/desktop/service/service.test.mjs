import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { startDesktopService } from './index.mjs';
import { downloadRemoteMedia, readRemoteMediaResponse } from './media-proxy.js';
import { createCanvasProjectService } from '../../server/services/canvas-project-service.js';
import { promptToReadableText } from '../../server/utils/prompt-text.js';
import { openStore } from './store.js';
import { createThumbnailQueue } from './local-gallery.js';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const token = 'desktop-integration-token-is-private';
const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toBuffer();
const mask = await sharp(Buffer.concat([Buffer.alloc(128), Buffer.alloc(128, 255)]), { raw: { width: 16, height: 16, channels: 1 } }).png().toBuffer();
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex');
const offline = { status: async () => ({ connected: false }) };

test('channels preserve legacy model IDs, use each group key, and restore native backups', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-channels-'));
  const restoreDir = await mkdtemp(join(tmpdir(), 'walangx-channels-restore-'));
  const apiCalls = [];
  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    apiCalls.push([url.pathname, url.search, req.headers.authorization, req.headers['x-goog-api-key']]);
    if (req.method === 'POST') for await (const _ of req) { /* Consume request body. */ }
    let response = {};
    if (url.pathname === '/v1/models') response = { data: [{ id: 'legacy-image' }] };
    if (url.pathname === '/v1beta/models') response = url.searchParams.has('pageToken')
      ? { models: [{ name: 'models/gemini-second' }] }
      : { models: [{ name: 'models/gemini-first', displayName: 'First model' }], nextPageToken: 'next' };
    if (url.pathname === '/v1/images/generations') response = { data: [{ b64_json: png.toString('base64') }] };
    if (url.pathname === '/v1beta/models/gemini-first:generateContent') {
      response = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(response));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const baseUrl = `http://127.0.0.1:${provider.address().port}`;
  const legacy = { id: 'local-image-id', model: 'legacy-image', label: '旧生图', adapter: 'openai-images', capabilities: ['text-to-image'] };
  const gemini = { id: 'mixed-image-id', model: 'gemini-first', adapter: 'gemini-image', capabilities: ['text-to-image'] };
  let service;
  let restored;
  try {
    // Use pre-change on-disk records so this exercises the published upgrade path.
    const before = openStore(dataDir);
    for (const [id, name, key, models] of [['legacy-image-group', '生图', 'images-fixture', [legacy]], ['legacy-second-group', '原生', 'native-fixture', []]]) {
      before.write('encryptedSecret', id, { sealed: Buffer.from(key).toString('base64') });
      before.write('connection', id, { id, name, protocol: 'openai', baseUrl, credential: id, models, advanced: { fixtureNote: 'secret-metadata' } });
    }
    before.write('route', 'text-to-image', { feature: 'text-to-image', candidates: [{ source: 'custom', modelId: legacy.id }], default: { source: 'custom', modelId: legacy.id } });
    before.close();
    service = await openService(dataDir, new Set());
    const req = service.request;
    const settingsPath = '/api/desktop/settings';
    const settings = await req(settingsPath);
    assert.equal(settings.channels.length, 1);
    assert.equal(settings.connections.length, 2);
    assert.ok(settings.connections.every(row => row.channelId === settings.channels[0].id && row.hasKey && !Object.hasOwn(row, 'credential')));
    assert.equal(JSON.stringify(settings).includes('native-fixture'), false);
    assert.equal((await req('/api/models')).defaultModelId, `desktop:${legacy.id}`);
    const channelId = settings.channels[0].id;
    const channelPath = `/api/desktop/channels/${channelId}`;
    await req(channelPath, { name: '本机渠道', baseUrl }, 'PUT');
    const groupPath = '/api/desktop/connections/legacy-second-group';
    await req(groupPath, { channelId, protocol: 'gemini', name: '原生分组' }, 'PUT');
    assert.deepEqual((await req(groupPath + '/discover', {})).models.map(row => row.id), ['gemini-first', 'gemini-second']);
    assert.deepEqual((await req('/api/desktop/connections/legacy-image-group/discover', {})).models.map(row => row.id), ['legacy-image']);
    await req(groupPath, { channelId, protocol: 'openai', models: [gemini] }, 'PUT');
    await req('/api/generate/image2', { prompt: 'old route', _taskId: 'channel-legacy' });
    await waitFor(req, '/api/generate/result/channel-legacy', r => r.status === 'completed');
    const candidate = { source: 'custom', modelId: gemini.id };
    await req('/api/desktop/routes/text-to-image', { candidates: [candidate], default: candidate }, 'PUT');
    await req('/api/generate/image2', { prompt: 'mixed adapter', _taskId: 'channel-new' });
    await waitFor(req, '/api/generate/result/channel-new', r => r.status === 'completed');
    assert.deepEqual(apiCalls, [
      ['/v1beta/models', '', undefined, 'native-fixture'],
      ['/v1beta/models', '?pageToken=next', undefined, 'native-fixture'],
      ['/v1/models', '', 'Bearer images-fixture', undefined],
      ['/v1/images/generations', '', 'Bearer images-fixture', undefined],
      ['/v1beta/models/gemini-first:generateContent', '', undefined, 'native-fixture'],
    ]);
    const plain = await service.channelSettings.export();
    const full = await service.channelSettings.export(true);
    assert.equal(JSON.stringify(plain).includes('secret-metadata'), false);
    assert.ok(full.channels[0].groups.every(row => row.key && row.advanced.fixtureNote === 'secret-metadata'));
    assert.ok(plain.channels[0].groups.every(row => !Object.hasOwn(row, 'key')));
    restored = await openService(restoreDir, new Set());
    assert.equal(await restored.channelSettings.import(full), 1);
    const imported = await restored.request(settingsPath);
    assert.equal(imported.connections.length, 2);
    assert.ok(imported.connections.every(row => row.hasKey));
    const importedGemini = imported.connections.flatMap(row => row.models).find(row => row.model === 'gemini-first');
    assert.notEqual(importedGemini.id, gemini.id);
    assert.equal(imported.routes['text-to-image'].default.modelId, importedGemini.id);
    const invalid = structuredClone(full);
    invalid.channels.push({ ...invalid.channels[0], baseUrl: 'invalid' });
    await assert.rejects(restored.channelSettings.import(invalid), { code: 'DESKTOP_MODEL_CONFIG_INVALID' });
    assert.equal((await restored.request(settingsPath)).channels.length, 1);
    await req(channelPath, { baseUrl: baseUrl + '/replacement' }, 'PUT');
    const moved = await req(settingsPath);
    assert.ok(moved.connections.every(row => !row.hasKey && row.baseUrl.endsWith('/replacement')));
    assert.equal(moved.routes['text-to-image'].default.modelId, gemini.id);
    await req(channelPath, undefined, 'DELETE');
    const removed = await req(settingsPath);
    assert.equal(removed.channels.length, 0);
    assert.equal(removed.connections.length, 0);
    assert.deepEqual(removed.routes['text-to-image'].candidates, []);
  } finally {
    await service?.close();
    await restored?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(restoreDir, { recursive: true, force: true });
  }
});

async function openService(dataDir, usage, platform = offline) {
  const service = await startDesktopService({
    dataDir, sessionToken: token, platform,
    sealSecret: text => Buffer.from(text).toString('base64'),
    openSecret: text => Buffer.from(text, 'base64').toString(),
    recordCreativeTask: id => usage.add(id),
  });
  async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(service.origin + path, {
      method,
      headers: { 'x-walangx-desktop-session': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  return { ...service, request };
}

test('guest recommendations are three distinct prompt-library cards and a refresh excludes the visible batch', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-cases-'));
  const promptLibraryFile = new URL('../../server/data/prompt-library.json', import.meta.url);
  const library = JSON.parse(await readFile(promptLibraryFile, 'utf8'));
  const byId = new Map(library.items.map(item => [item.id, item]));
  const service = await startDesktopService({
    dataDir, promptLibraryFile, sessionToken: token, sealSecret: String, openSecret: String, platform: {
      ...offline,
      request() { assert.fail('Recommendations must not request the platform'); },
    },
  });
  const headers = { 'x-walangx-desktop-session': token };
  const get = async path => {
    const response = await fetch(service.origin + path, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  try {
    const { total } = await get('/api/desktop/prompts?pageSize=1');
    assert.equal(total, byId.size);
    const endpoint = '/api/desktop/prompts/recommendations';
    const { cards } = await get(endpoint);
    const exclude = new URLSearchParams(cards.map(card => ['exclude', card.id]));
    const { cards: refreshed } = await get(`${endpoint}?${exclude}`);
    assert.equal(cards.length, 3);
    assert.equal(refreshed.length, 3);
    const all = [...cards, ...refreshed];
    assert.equal(new Set(all.map(card => card.id)).size, 6);
    for (const card of all) {
      const item = byId.get(card.id);
      assert.ok(item?.coverUrl);
      assert.equal(card.label, item.title);
      assert.equal(card.sourceId, item.sourceId);
      assert.equal(card.image, `/api/desktop/prompts/cover/${encodeURIComponent(item.id)}`);
      assert.equal(card.prompt, promptToReadableText(item.prompt));
    }
    const cache = join(dataDir, 'prompt-covers');
    await mkdir(cache);
    for (const { id } of all) {
      const coverUrl = new URL(byId.get(id).coverUrl).href;
      const hash = createHash('sha256').update(`${id}\n${coverUrl}`).digest('hex');
      await writeFile(join(cache, `${hash}.png`), png);
    }
    const showcasePath = '/api/desktop/prompts/showcase';
    const { items: showcase, local } = await get(showcasePath);
    assert.equal(local, true);
    assert.ok(showcase.length <= 36);
    assert.deepEqual(new Set(showcase.slice(0, all.length).map(item => item.id)), new Set(all.map(item => item.id)));
    assert.ok(showcase.every(item => item.prompt.trim()));
    const source = showcase[0].sourceId;
    const { items: filtered } = await get(showcasePath + '?' + new URLSearchParams({ source }));
    assert.ok(filtered.length && filtered.every(item => item.sourceId === source));
    const cached = (await get(endpoint)).cards;
    const skipCached = new URLSearchParams(cached.map(card => ['exclude', card.id]));
    const nextCached = (await get(`${endpoint}?${skipCached}`)).cards;
    assert.equal(cached.length, 3);
    assert.equal(nextCached.length, 3);
    assert.deepEqual(new Set([...cached, ...nextCached].map(card => card.id)), new Set(all.map(card => card.id)));
    const cover = await fetch(service.origin + cached[0].image, { headers });
    assert.equal(cover.status, 200);
    assert.deepEqual(Buffer.from(await cover.arrayBuffer()), png);
  } finally {
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function waitFor(request, path, check) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await request(path);
    assert.notEqual(result.task?.status || result.status, 'failed', JSON.stringify(result));
    if (check(result)) return result;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Task did not reach expected status');
}

test('media downloads follow signed redirects without forwarding provider credentials and enforce type/size', async () => {
  const origin = 'https://provider.example.test';
  const target = 'https://cdn.example.test/result?signature=example';
  const seen = [];
  async function request(url, init) {
    seen.push([url.href, init.redirect, new Headers(init.headers).get('authorization')]);
    if (url.origin === origin) return new Response(null, { status: 302, headers: { Location: target } });
    return new Response(png, { headers: { 'Content-Type': 'application/octet-stream' } });
  }
  const result = await downloadRemoteMedia('/result', { baseUrl: origin, headers: { Authorization: 'Bearer fixture-key' }, kind: 'image', request });
  assert.equal(result.mime, 'image/png');
  assert.deepEqual(result.bytes, png);
  assert.deepEqual(seen, [[`${origin}/result`, 'manual', 'Bearer fixture-key'], [target, 'manual', null]]);
  seen.length = 0;
  await assert.rejects(downloadRemoteMedia(`${origin}/cover`, { allowedHosts: new Set(['provider.example.test']), request }), { code: 'COVER_HOST_BLOCKED' });
  assert.equal(seen.length, 1);
  await assert.rejects(readRemoteMediaResponse(new Response('not an image', { headers: { 'Content-Type': 'image/png' } })), { code: 'DESKTOP_MEDIA_TYPE' });
  await assert.rejects(readRemoteMediaResponse(new Response(png, { headers: { 'Content-Type': 'image/png' } }), { maxBytes: 8 }), { status: 413 });
});

test('image information describes the original file and excludes personal metadata', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-image-info-'));
  const service = await openService(dataDir, new Set());
  try {
    const original = await sharp({ create: { width: 64, height: 96, channels: 3, background: 'blue' } })
      .jpeg().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Artist: 'Private Person' } }).toBuffer();
    const preview = await sharp(png).resize(16, 24).webp().toBuffer();
    const { upload } = await service.request('/api/canvas/images/direct-upload/init', {
      name: 'private-project-name.jpg', mime: 'image/jpeg', size: original.length,
    });
    for (const [slot, mime, bytes] of [[upload.original, 'image/jpeg', original], [upload.preview, 'image/webp', preview]]) {
      const response = await fetch(service.origin + slot.signedUrl, {
        method: 'PUT', headers: { 'x-walangx-desktop-session': token, 'Content-Type': mime }, body: bytes,
      });
      assert.equal(response.status, 200);
    }
    const { item } = await service.request('/api/canvas/images/direct-upload/complete', {
      id: upload.id, previewUploaded: true, layout: { cx: 120, cy: 60, note: 'private canvas note' },
    });
    const url = `/api/canvas/images/${item.id}/info`;
    assert.deepEqual(await service.request(url), { ok: true, image: {
      width: 96, height: 64, mime: 'image/jpeg', sizeBytes: original.length, source: 'upload',
    } });
    assert.equal((await fetch(service.origin + url)).status, 403);
    assert.equal((await fetch(service.origin + `/api/canvas/images/${item.id}`, { headers: { 'x-walangx-desktop-session': token } })).status, 200);
  } finally {
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('image settings preserve native pixel size and send transparency only for supported OpenAI Images models', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-image-params-'));
  const received = [];
  const provider = createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    received.push(JSON.parse(Buffer.concat(buffers)));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  let service;
  try {
    service = await openService(dataDir, new Set());
    const req = service.request;
    await req('/api/desktop/connections/image-settings', {
      protocol: 'openai', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      models: [
        { id: 'gpt-image', model: 'gpt-image-1', adapter: 'openai-images', capabilities: ['text-to-image'] },
        { id: 'basic-image', model: 'basic-image', adapter: 'openai-images', capabilities: ['text-to-image'] },
      ],
    }, 'PUT');
    const catalog = (await req('/api/models')).models;
    assert.equal(catalog.find(model => model.id === 'desktop:gpt-image').capabilities.outputs.count.max, 4);
    assert.equal(catalog.find(model => model.id === 'desktop:basic-image').capabilities.outputs.count.max, 1);
    assert.deepEqual(catalog.find(model => model.id === 'desktop:gpt-image').supportedQualities, ['auto', 'low', 'medium', 'high']);
    assert.ok(catalog.find(model => model.id === 'desktop:gpt-image').capabilities.controls.background.values.includes('transparent'));
    assert.ok(!catalog.find(model => model.id === 'desktop:basic-image').capabilities.controls.background.values.includes('transparent'));
    await req('/api/generate/image2', { _taskId: 'native-image-options', prompt: 'test', modelId: 'desktop:gpt-image', ratio: '3:2', resolution: '1K', quality: 'high', background: 'transparent' });
    await waitFor(req, '/api/generate/result/native-image-options', r => r.status === 'completed');
    await req('/api/generate/image2', { _taskId: 'wide-image-options', prompt: 'test', modelId: 'desktop:basic-image', ratio: '16:9' });
    await waitFor(req, '/api/generate/result/wide-image-options', r => r.status === 'completed');
    await req('/api/generate/image2', { _taskId: 'basic-image-options', prompt: 'test', modelId: 'desktop:basic-image', ratio: 'auto', background: 'transparent' });
    await waitFor(req, '/api/generate/result/basic-image-options', r => r.status === 'completed');
    assert.deepEqual(received, [
      { model: 'gpt-image-1', prompt: 'test', size: '1536x1024', n: 1, quality: 'high', background: 'transparent', output_format: 'png' },
      { model: 'basic-image', prompt: 'test', size: '1536x864', n: 1 },
      { model: 'basic-image', prompt: 'test', size: 'auto', n: 1 },
    ]);
  } finally {
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Images uses the model prefix for parameter support but sends the exact channel name for generation and edits', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-image-prefix-'));
  const received = [];
  const provider = createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    const body = Buffer.concat(buffers);
    if (req.url === '/v1/images/edits') {
      const form = await new Response(body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
      received.push({ path: req.url, model: form.get('model'), quality: form.get('quality'), size: form.get('size'), hasImage: body.includes(png) });
    } else {
      const { model, quality, size } = JSON.parse(body);
      received.push({ path: req.url, model, quality, size });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  let service;
  try {
    service = await openService(dataDir, new Set());
    const req = service.request;
    const names = ['gpt-image-2.5', 'gpt-image-2.5-c', 'GPT-Image-2.5-flare-B2', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst-beta', 'gpt-image-2.50-c'];
    await req('/api/desktop/connections/image-aliases', {
      protocol: 'openai', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      models: names.map((model, index) => ({ id: `route-${index}`, label: `Display ${index}`, model, adapter: 'openai-images', capabilities: ['text-to-image', 'image-to-image'] })),
    }, 'PUT');
    const catalog = (await req('/api/models')).models;
    const entry = index => catalog.find(item => item.id === `desktop:route-${index}`);
    assert.deepEqual(entry(1).supportedQualities, ['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(entry(1).capabilities.outputs.resolution.values, ['1K', '2K', '4K']);
    for (const [base, alias] of [[0,1], [0,2], [3,4]]) assert.deepEqual(entry(alias).capabilities, entry(base).capabilities);
    assert.equal(entry(5).supportedQualities, undefined);
    const image = (await req('/api/canvas/images', { images: [{ base64: png.toString('base64'), mime: 'image/png' }] })).items[0];
    for (const [index, ratio, resolution, quality] of [[1,'16:9','2K','xhigh'], [2,'9:16','4K','max'], [4,'1:1','1K','high']]) {
      const id = `alias-${index}`;
      await req('/api/generate/image2', { _taskId: id, prompt: 'test', modelId: entry(index).id, ratio, resolution, quality,
        ...(index === 2 ? { referenceImages: [image.url] } : {}) });
      await waitFor(req, `/api/generate/result/${id}`, result => result.status === 'completed');
    }
    assert.deepEqual(received, [
      { path: '/v1/images/generations', model: names[1], quality: 'xhigh', size: '2048x1152' },
      { path: '/v1/images/edits', model: names[2], quality: 'max', size: '2160x3840', hasImage: true },
      { path: '/v1/images/generations', model: names[4], quality: 'high', size: '1024x1024' },
    ]);
    const portrait=await sharp(png).resize(898,1751).png().toBuffer();
    const ref=(await req('/api/canvas/images',{images:[{base64:portrait.toString('base64'),mime:'image/png'}]})).items[0];
    await req('/api/generate/image2',{_taskId:'portrait-4k',modelId:entry(1).id,prompt:'edit',ratio:'auto',resolution:'4K',referenceImages:[ref.url]});
    const small=await waitFor(req,'/api/generate/result/portrait-4k',r=>r.status==='completed');
    assert.equal(received.length,4);
    assert.equal(received.at(-1).size,'1968x3840');
    assert.equal(small.data[0].requestedSize,'1968x3840');
    assert.match(small.data[0].sizeNotice,/4K.*16 × 16/);
    assert.equal((await req(`/api/canvas/images/${small.data[0].id}/info`)).image.width,16);
  } finally {
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Videos 声明：可灵 4.5 与 PixVerse V7 按各自上限发包，普通模板仍限制原档位',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-video-duration-')),sent=[];
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'Content-Type':req.headers['content-type']}}).formData();
    sent.push([form.get('model'),form.get('seconds'),form.get('size'),!!form.get('input_reference')]);
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:[{url:'data:video/mp4;base64,'+mp4.toString('base64')}]}));
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');let svc;
  try{
    svc=await openService(dir,new Set());const req=svc.request;
    const models=['kling-4.5','pixverse-v7','fixture-video'].map((model,i)=>({id:'v'+i,model,adapter:'openai-videos',capabilities:['text-to-video','image-to-video']}));
    await req('/api/desktop/connections/test',{protocol:'openai',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`,models},'PUT');
    const catalog=(await req('/api/models')).models;
    const range=i=>catalog.find(m=>m.id==='desktop:v'+i).capabilitySpec.outputs.duration;
    assert.deepEqual([range(0).min,range(0).max,range(0).default,range(1).max,range(2).max],[3,45,10,60,12]);
    const image=(await req('/api/canvas/images',{images:[{mime:'image/png',base64:png.toString('base64')}]})).items[0];
    for(const [i,duration,resolution] of [[0,3,'480p'],[0,45,'1080p'],[1,60,'720p']]){
      const id='test-'+duration;
      await req('/api/desktop/tasks',{kind:'video',prompt:'test',modelId:'desktop:v'+i,idempotencyKey:id,ratio:'16:9',duration,resolution,...(duration===45?{firstFrame:image.url}:{})});
      await req('/api/desktop/tasks/'+id+'/confirm',{});
      await waitFor(req,'/api/desktop/tasks/'+id,r=>r.task.status==='completed');
    }
    for(const duration of [2,46])await assert.rejects(req('/api/desktop/tasks',{kind:'video',prompt:'test',modelId:'desktop:v0',idempotencyKey:'bad-'+duration,duration}),/3–45/);
    assert.deepEqual(sent,[['kling-4.5','3','854x480',false],['kling-4.5','45','1920x1080',true],['pixverse-v7','60','1280x720',false]]);
  }finally{await svc?.close();provider.closeAllConnections();provider.close();await rm(dir,{recursive:true,force:true})}
});

test('an explicit batch of six canvas images waits for native capacity without repeating a request', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-image-batch-'));
  const received = [];
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const firstFour = new Promise(resolve => { started = resolve; });
  const provider = createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    received.push(JSON.parse(Buffer.concat(buffers)));
    if (received.length === 4) started();
    await gate;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  let service, batch;
  try {
    service = await openService(dataDir, new Set());
    const req = service.request;
    // The product default is now 20. This test intentionally fills four
    // slots, so pin the fixture rather than relying on the old default.
    await req('/api/desktop/settings/runtime', {maxConcurrentTasks:4}, 'PUT');
    await req('/api/desktop/connections/batch', {
      protocol: 'openai', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      models: [{ id: 'batch-model', model: 'test-images', adapter: 'openai-images', capabilities: ['text-to-image'] }],
    }, 'PUT');
    const ids = Array.from({ length: 6 }, (_, i) => `batch-${i + 1}`);
    batch = Promise.all(ids.map(id => req('/api/generate/image2', { _taskId: id, prompt: id, n: 1 })));
    const deadline = AbortSignal.timeout(3000);
    await Promise.race([firstFour, once(deadline, 'abort').then(() => { throw Error('Initial requests not started'); }), batch.then(() => { throw Error('Queue must wait until there is a slot'); })]);
    assert.equal(received.length, 4);
    release();
    await batch;
    for (const id of ids) await waitFor(req, `/api/generate/result/${id}`, r => r.status === 'completed');
    assert.deepEqual(received.map(item => item.prompt).sort(), ids);
    assert.ok(received.every(item => item.n === 1));
  } finally {
    release();
    await batch?.catch(() => {});
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('gallery caps thumbnail work and drops obsolete jobs before decoding',async()=>{
  const releases=[];const rendered=[];let busy=0,peak=0;
  const queue=createThumbnailQueue(path=>new Promise(resolve=>{
    peak=Math.max(peak,++busy);rendered.push(path);
    releases.push(()=>{busy--;resolve(Buffer.alloc(1));});
  }));
  const responses=Array.from({length:15},(_,index)=>{
    const res=Object.assign(new EventEmitter(),{set(){return this;},type(){return this;},status(n){this.code=n;return this;},json(){},send(){this.sent=true;}});
    queue(res,()=>index);return res;
  });
  responses[2].destroyed=true;responses[2].emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  while(releases.length) {releases.shift()();await new Promise(resolve=>setImmediate(resolve));}
  assert.equal(peak,2);assert.equal(responses[14].code,503);assert.equal(rendered.length,13);
  assert.equal(rendered.includes(2),false);assert.ok(responses[13].sent);
});

test('gallery pages the full local index, filters before pagination and serves bounded thumbnails', async () => {
  const dir=await mkdtemp(join(tmpdir(),'studio-gallery-'));
  const service=await openService(dir,new Set(),offline);
  try {
    const req=service.request;
    const path='/api/canvas/images';
    const image=await sharp(png).resize(800,1000).png().toBuffer();
    const saved=(await req(path,{images:[{name:'花园_%_ORIGINAL.png',mime:'image/png',base64:image.toString('base64'),layout:{text:'private'}}]})).items[0];
    for(let i=0;i<11;i++) await req(path,{images:Array.from({length:10},(_,j)=>({name:`照片-${i*10+j}.png`,base64:png.toString('base64'),mime:'image/png'}))});
    const video=(await req(path,{images:[{name:'镜头.mp4',mime:'video/mp4',base64:mp4.toString('base64'),layout:{_duration:4,_sourceStart:2,_sourceEnd:6,_originalDuration:8,r:'16:9',text:'private'}}]})).items[0];
    const first=await req(`${path}/gallery?limit=500`);
    assert.equal(first.total,112);assert.equal(first.items.length,96);
    const last=await req(`${path}/gallery?offset=96`);
    assert.equal(new Set([...first.items,...last.items].map(v=>v.id)).size,112);
    const match=await req(`${path}/gallery?q=${encodeURIComponent('花园_%_original')}&kind=image`);
    assert.equal(match.total,1);assert.equal(match.items[0].id,saved.id);
    assert.equal('layout' in match.items[0],false);assert.equal('sha256' in match.items[0],false);
    const [clip]=(await req(`${path}/gallery?kind=video`)).items;
    assert.deepEqual([clip.id,clip.duration,clip.sourceStart,clip.sourceEnd,clip.originalDuration,clip.ratio],[video.id,4,2,6,8,'16:9']);
    assert.ok(!JSON.stringify(clip).includes('private'));
    assert.equal((await req(`${path}/gallery?order=size&limit=1`)).items[0].id,saved.id);
    assert.deepEqual(await readFile(service.storage.locateOriginal(saved.id)),image);
    assert.deepEqual(await readFile(service.storage.locateOriginal(video.id)),mp4);
    assert.throws(()=>service.storage.locateOriginal('../assets'),{code:'DESKTOP_ASSET_INVALID'});
    const response=await fetch(service.origin+saved.url+'/thumbnail',{headers:{'x-walangx-desktop-session':token}});
    assert.equal(response.status,200);
    const meta=await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.equal(meta.format,'webp');assert.equal(meta.height,320);assert.equal(meta.width,256);
  } finally {await service.close();await rm(dir,{recursive:true,force:true});}
});

test('guest media storage stays local, can separate new images and videos, and clears only disposable cache', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'walangx-local-storage-'));
  const dataDir = join(root, 'data');
  const pictures = join(root, 'picture-disk');
  const videos = join(root, 'video-disk');
  await Promise.all([mkdir(pictures), mkdir(videos)]);
  let service;
  let remoteCalls = 0;
  const guest = { status: offline.status, request() { remoteCalls++; throw new Error('Guest must not upload to the platform'); } };
  try {
    service = await openService(dataDir, new Set(), guest);
    const save = async (bytes, mime) => (await service.request('/api/canvas/images', { images: [{ base64: bytes.toString('base64'), mime }] })).items[0];
    const legacy = await save(png, 'image/png');
    assert.equal((await service.request('/api/canvas/projects')).storage, 'local');
    const { project } = await service.request('/api/canvas/projects', { name: '游客本地项目' });
    const written = await service.request(`/api/canvas/projects/${project.id}/document`, {
      revision: project.revision,
      document: { nodes: [{ id: 'local-image', type: 'image', assetId: legacy.id, url: legacy.url }], edges: [] },
    }, 'PUT');
    assert.equal(written.project.revision, project.revision + 1);
    assert.throws(() => service.storage.choose('invalid', pictures), { code: 'DESKTOP_STORAGE_KIND' });
    assert.throws(() => service.storage.choose('image', dataDir), { code: 'DESKTOP_STORAGE_OVERLAP' });
    service.storage.choose('image', pictures);
    service.storage.choose('video', videos);
    const image = await save(png, 'image/png');
    const duplicate = await save(png, 'image/png');
    const video = await save(mp4, 'video/mp4');
    const state = await service.storage.summary();
    assert.equal(state.local.count, 4);
    assert.equal(state.image.count, 3);
    assert.equal(state.image.bytes, png.length * 2, 'identical files in one directory count once');
    assert.equal(state.video.bytes, mp4.length);
    assert.equal(state.image.path, join(await realpath(pictures), 'WalangxStudio-Images'));
    assert.equal(state.video.path, join(await realpath(videos), 'WalangxStudio-Videos'));
    assert.deepEqual(await readFile(join(dataDir, 'assets', legacy.sha256)), png);
    assert.deepEqual(await readFile(join(state.image.path, image.sha256)), png);
    assert.deepEqual(await readFile(join(state.video.path, video.sha256)), mp4);
    assert.equal(service.storage.reveal('image'), state.image.path);
    const visiblePictures = join(root, 'Pictures');
    const legacyFile = await service.storage.prepareImageFile(legacy.id, visiblePictures);
    const imageFile = await service.storage.prepareImageFile(image.id, visiblePictures);
    const suffix = `-${image.sha256.slice(0, 12)}.png`;
    assert.equal(legacyFile, join(visiblePictures, 'Walangx Studio', `image${suffix}`));
    assert.equal(imageFile, join(state.image.path, '原图', `image${suffix}`));
    assert.deepEqual(await readFile(legacyFile), png);
    assert.deepEqual(await readFile(imageFile), png);
    assert.equal(await service.storage.prepareImageFile(image.id, visiblePictures), imageFile);
    assert.equal((await readdir(join(state.image.path, '原图'))).length, 1);
    await assert.rejects(service.storage.prepareImageFile(video.id, visiblePictures), { code: 'DESKTOP_ASSET_MISSING' });
    await assert.rejects(service.storage.prepareImageFile('../assets', visiblePictures), { code: 'DESKTOP_ASSET_INVALID' });
    await service.request(duplicate.url, undefined, 'DELETE');
    await assert.rejects(service.storage.prepareImageFile(duplicate.id, visiblePictures), { code: 'DESKTOP_ASSET_MISSING' });
    assert.deepEqual((await readdir(state.image.path)).sort(), [image.sha256, '原图'].sort());

    // A mislabeled JPG uses its real format and a user-edited copy is never replaced.
    const jpeg = await sharp(png).jpeg().toBuffer();
    const mislabeled = await save(jpeg, 'image/png');
    const jpg = await service.storage.prepareImageFile(mislabeled.id, visiblePictures);
    assert.match(jpg, /\.jpg$/);
    assert.deepEqual(await readFile(jpg), jpeg);
    await writeFile(jpg, 'keep this change');
    const replacement = await service.storage.prepareImageFile(mislabeled.id, visiblePictures);
    assert.notEqual(jpg, replacement);
    assert.equal(await readFile(jpg, 'utf8'), 'keep this change');
    assert.deepEqual(await readFile(replacement), jpeg);
    assert.equal(await service.storage.prepareImageFile(mislabeled.id, visiblePictures), replacement);
    const cache = join(dataDir, 'prompt-covers');
    const cover = join(cache, `${'1'.repeat(64)}.png`);
    await mkdir(cache);
    await writeFile(cover, png);
    await writeFile(join(cache, 'other.dat'), 'preserve me');
    await writeFile(join(dataDir, 'uploads', 'staged-file'), 'pending');
    assert.deepEqual((await service.storage.summary()).coverCache, { bytes: png.length, count: 1 });
    assert.deepEqual(await service.storage.clearCovers(), { bytes: png.length, count: 1 });
    assert.deepEqual(await readdir(cache), ['other.dat']);
    assert.equal(await readFile(join(dataDir, 'uploads', 'staged-file'), 'utf8'), 'pending');
    service.storage.choose('image');
    assert.equal((await service.storage.summary()).image.custom, false);
    await service.close();
    service = await openService(dataDir, new Set(), guest);
    const after = await service.storage.summary();
    assert.equal(after.image.path, join(await realpath(dataDir), 'assets'));
    assert.equal(after.video.path, state.video.path);
    assert.equal(await service.storage.prepareImageFile(image.id, visiblePictures), imageFile);
    assert.equal((await service.request(`/api/canvas/projects/${project.id}`)).project.document.nodes[0].assetId, legacy.id);
    for (const [item, bytes] of [[legacy, png], [image, png], [video, mp4]]) {
      const response = await fetch(service.origin + item.url, { headers: { 'x-walangx-desktop-session': token } });
      assert.ok(response.ok);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }
    assert.equal(remoteCalls, 0);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Responses 端点不可用时自动降级到 chat/completions，并保留真实状态码', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-agent-fallback-'));
  let service;
  const paths = [];
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) { /* 读空请求体 */ }
    paths.push(req.url);
    // 中转只实现了 chat/completions：/v1/responses 一律 400，并说明不支持。
    if (req.url === '/v1/responses') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'unsupported endpoint /v1/responses' } }));
    }
    if (req.url === '/v1/chat/completions') {
      return res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        .end('data: ' + JSON.stringify({ choices: [{ delta: { content: '降级后正常' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    service = await openService(dataDir, new Set());
    const req = service.request;
    const baseUrl = 'http://127.0.0.1:' + provider.address().port + '/v1';
    await req('/api/desktop/connections/fallback', {
      baseUrl, protocol: 'openai',
      models: [{ id: 'responses-agent', model: 'gpt-6.1-terra', adapter: 'responses', capabilities: ['agent', 'vision'] }],
    }, 'PUT');
    await req('/api/desktop/routes/agent', { candidates: [{ source: 'custom', modelId: 'responses-agent' }], default: { source: 'custom', modelId: 'responses-agent' } }, 'PUT');
    const chat = await req('/api/chat', { messages: [{ role: 'user', content: '说中文' }], stream: false });
    assert.equal(chat.content, '降级后正常');
    assert.deepEqual(paths, ['/v1/responses', '/v1/chat/completions'], '应先试 Responses，再降级重试一次');
  } finally {
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('隔离环境凭据不可读时明确报告本地故障，视频不外发',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'video-vault-'));
  let hits=0,service;
  const provider=createServer((req,res)=>{hits++;res.writeHead(500).end()});
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    service=await startDesktopService({dataDir,sessionToken:token,platform:offline,sealSecret:()=> 'fixture',openSecret:()=>{throw Error('private failure detail')}});
    const send=(path,body,method='POST')=>fetch(service.origin+path,{method,headers:{'x-walangx-desktop-session':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const setup=await send('/api/desktop/connections/fixture',{protocol:'openai',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`,key:'fixture-only',models:[{id:'test-video',model:'gpt-6.3-astra',adapter:'chat_completions',capabilities:['agent','vision']}]},'PUT');
    assert.equal(setup.status,200);
    const res=await send('/api/chat',{modelId:'desktop:test-video',nativeVideoTurn:true,stream:false,messages:[{role:'user',content:'分析脚本',media:{kind:'video',mime:'video/mp4',base64:mp4.toString('base64')}}]});
    const body=await res.json();assert.equal(body.code,'DESKTOP_VAULT_UNAVAILABLE');assert.equal(res.status,409);assert.doesNotMatch(JSON.stringify(body),/private failure detail/);assert.equal(hits,0);
  }finally{await service?.close();provider.close();await rm(dataDir,{recursive:true,force:true})}
});

test('Agent 分析脚本：当前视频直传且不走工具，拒绝索取文字稿的空答复',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'studio-native-video-'));
  const requests=[];
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    requests.push({path:req.url,body:JSON.parse(Buffer.concat(chunks))});
    const content=requests.length===1?'00:00–00:02 镜头推进，人物举起红色包装。':'请发送或上传需要分析的脚本。';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');let service;
  try{
    service=await openService(dataDir,new Set());const req=service.request;
    await req('/api/desktop/connections/media',{protocol:'openai',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`,models:[{id:'video-agent',model:'native-video-fixture',adapter:'responses',capabilities:['agent','vision']}]},'PUT');
    const media={kind:'video',mime:'video/mp4',base64:mp4.toString('base64')};
    const body={modelId:'desktop:video-agent',nativeVideoTurn:true,stream:false,messages:[{role:'user',content:'旧请求'},{role:'user',content:'分析脚本',media}]};
    const result=await req('/api/chat',body);assert.match(result.content,/镜头推进/);
    const outbound=requests[0];assert.equal(outbound.path,'/v1/chat/completions');assert.equal(outbound.body.tools,undefined);
    assert.equal(outbound.body.messages.length,2);assert.match(outbound.body.messages[0].content,/反推出实际脚本/);
    assert.equal(outbound.body.messages[1].content[1].video_url.url,'data:video/mp4;base64,'+media.base64);
    await assert.rejects(req('/api/chat',body),/DESKTOP_VIDEO_UNREADABLE/);
    await assert.rejects(req('/api/chat',{...body,messages:[body.messages[0]]}),/DESKTOP_VIDEO_INPUT_MISSING/);
    assert.equal(requests.length,2);
  }finally{await service?.close();provider.closeAllConnections();provider.close();await rm(dataDir,{recursive:true,force:true})}
});

test('认证失败时不降级，错误里带出上游状态码和说明', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-agent-status-'));
  let service;
  const paths = [];
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) { /* 读空请求体 */ }
    paths.push(req.url);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    service = await openService(dataDir, new Set());
    const req = service.request;
    const baseUrl = 'http://127.0.0.1:' + provider.address().port + '/v1';
    await req('/api/desktop/connections/status', {
      baseUrl, protocol: 'openai',
      models: [{ id: 'responses-agent', model: 'gpt-6.1-terra', adapter: 'responses', capabilities: ['agent', 'vision'] }],
    }, 'PUT');
    await req('/api/desktop/routes/agent', { candidates: [{ source: 'custom', modelId: 'responses-agent' }], default: { source: 'custom', modelId: 'responses-agent' } }, 'PUT');
    const response = await fetch(service.origin + '/api/chat', {
      method: 'POST',
      headers: { 'x-walangx-desktop-session': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: false }),
    });
    assert.equal(response.status, 502);
    const payload = await response.json();
    assert.match(payload.error, /HTTP 401/);
    assert.match(payload.error, /invalid api key/);
    assert.deepEqual(paths, ['/v1/responses'], '认证失败不应换协议重试');
  } finally {
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
test('desktop workspace persists local media, project chat and video work across restarts, including dot-prefixed folders', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), '.walangx-service-'));
  let service;
  const usage = new Set();
  const paths = [];
  const scenePrompt = '生成一张可口可乐放在背景是蓝天白云的白色水泥墙上的清朗场景上';
  const provider = createServer(async (req, res) => {
    const input = [];
    for await (const chunk of req) input.push(chunk);
    const bytes = Buffer.concat(input);
    paths.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'image' }, { id: 'chat' }, { id: 'video' }] }));
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(bytes);
      const input = body.messages.at(-1).content;
      if (input === 'make an image' || input === scenePrompt) return res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'call1', function: { name: 'generate_image', arguments: JSON.stringify({ prompt: input === scenePrompt ? input : 'a circle' }) } }] } }] }));
      return res.end(JSON.stringify({ choices: [{ message: { content: '本机对话正常' } }] }));
    }
    if (req.url === '/v1/images/edits' && !bytes.includes(Buffer.from('name="mask"'))) {
      res.statusCode = 400;
      return res.end('{}');
    }
    if (req.url === '/v1/videos') return res.end(JSON.stringify({ id: 'video-id', status: 'queued' }));
    if (req.url === '/v1/videos/video-id') return res.end(JSON.stringify({ id: 'video-id', status: 'completed' }));
    if (req.url === '/v1/videos/video-id/content') return res.writeHead(302, { Location: '/media/clip' }).end();
    if (req.url === '/media/clip') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(mp4);
    if (req.url === '/media/picture') return res.writeHead(302, { Location: '/media/picture-bin' }).end();
    if (req.url === '/media/picture-bin') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(png);
    if (req.url === '/v1/images/generations') return res.end(JSON.stringify({ data: [{ url: '/media/picture' }] }));
    if (req.url.startsWith('/v1/images/')) return res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
    res.statusCode = 404;
    res.end('{}');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    service = await openService(dataDir, usage);
    const req = service.request;
    const denied = await fetch(service.origin + '/auth/me');
    assert.equal(denied.status, 403);
    await denied.body.cancel();
    const baseUrl = 'http://127.0.0.1:' + provider.address().port + '/v1';
    const discovery = await req('/api/desktop/connections/local/discover', { baseUrl, protocol: 'openai' });
    assert.equal(discovery.models.length, 3);
    const models = [
      { id: 'p', model: 'image', adapter: 'openai-images', capabilities: ['text-to-image', 'image-to-image', 'masked-edit'] },
      { id: 'a', model: 'chat', adapter: 'chat_completions', capabilities: ['agent', 'vision'], tools: true },
      { id: 'v', model: 'video', adapter: 'openai-videos', capabilities: ['text-to-video', 'image-to-video'] },
    ];
    await req('/api/desktop/connections/local', { baseUrl, protocol: 'openai', models }, 'PUT');
    const catalog = await req('/api/models');
    assert.equal(catalog.defaultModelId, 'desktop:p');
    assert.deepEqual(catalog.models.map(model => [model.id, model.capabilitySpec.family, model.supportsRefs]), [['desktop:p', 'image', true], ['desktop:a', 'multimodal', true], ['desktop:v', 'video', true]]);
    assert.equal((await req('/api/function-routes')).routes['image-local-edit'].modelId, 'desktop:p');
    const { project } = await req('/api/canvas/projects', { name: '剪辑台' });
    await req('/api/desktop/projects/' + project.id + '/chat', { messages: [{ role: 'user', c: '保存对话' }] }, 'PUT');
    const { upload } = await req('/api/canvas/images/direct-upload/init', { name: 'reference.png', mime: 'image/png', size: png.length });
    const uploadResult = await fetch(service.origin + upload.original.signedUrl, { method: 'PUT', headers: { 'x-walangx-desktop-session': token, 'Content-Type': 'image/png' }, body: png });
    assert.equal(uploadResult.status, 200, await uploadResult.text());
    const { item } = await req('/api/canvas/images/direct-upload/complete', { id: upload.id });
    const image = await fetch(service.origin + item.url, { headers: { 'x-walangx-desktop-session': token } });
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    const { task } = await req('/api/desktop/tasks', { kind: 'image', prompt: '画一个红圆', modelId: 'desktop:p', idempotencyKey: 'image-unique' });
    assert.equal(task.status, 'confirmation_required');
    await Promise.all([req('/api/desktop/tasks/image-unique/confirm', {}), req('/api/desktop/tasks/image-unique/confirm', {})]);
    const complete = await waitFor(req, '/api/desktop/tasks/image-unique', r => r.task.status === 'completed');
    assert.equal(complete.task.outputs.length, 1);
    const generated = complete.task.outputs[0];
    assert.equal(generated.url, '/api/canvas/images/image-unique-output-1');
    assert.equal(generated.mime, 'image/png');
    assert.equal(paths.filter(path => path === '/v1/images/generations').length, 1);
    assert.ok(paths.includes('/media/picture-bin'));

    const sourceUrl = 'data:image/png;base64,' + png.toString('base64');
    const imported = await req('/api/canvas/images/import-urls', { items: [{ url: sourceUrl, name: 'imported.png' }, { url: 'invalid' }] });
    const fromLink = imported.items[0];
    assert.equal(fromLink.sourceUrl, sourceUrl);
    assert.equal(fromLink.source, 'import');
    assert.equal(imported.errors[0].index, 1);
    assert.ok(fromLink.url.startsWith('/api/canvas/images/'));

    const edit = await req('/api/ai-edit', { prompt: '将一半改成蓝色', modelId: 'desktop:p', editMode: 'brush', referenceImages: [item.url], mask: { base64: mask.toString('base64') } });
    assert.equal(edit.data.length, 1);
    assert.equal(paths.filter(path => path === '/v1/images/edits').length, 1);

    const chat = await req('/api/chat', { messages: [{ role: 'user', content: 'make an image' }], stream: false });
    assert.equal(chat.tasks[0].status, 'confirmation_required');
    assert.equal(chat.tasks[0].modelId, 'p');
    assert.equal(chat.tasks[0].prompt, 'a circle', '沿用模型工具参数，而非直接套原句');
    const beforeScene = paths.length;
    const scene = await fetch(service.origin + '/api/chat', {
      method: 'POST', headers: { 'x-walangx-desktop-session': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: scenePrompt }], modelId: 'desktop:a', assistantContext: { canvasWorkflow: true } }),
    });
    const events = (await scene.text()).split('\n\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    const sceneTask = events.find(event => event._customApiTask)?._customApiTask;
    assert.equal(sceneTask?.status, 'confirmation_required');
    assert.equal(sceneTask?.kind, 'image');
    assert.equal(sceneTask?.modelId, 'p');
    assert.equal(sceneTask?.prompt, scenePrompt);
    assert.ok(events.some(event=>event._execution?.id==='purpose' && event._execution.status==='completed'));
    assert.deepEqual(paths.slice(beforeScene), ['/v1/chat/completions'], '自然语言委托先询问模型，确认前不调用出图接口');
    const response = await fetch(service.origin + '/api/chat', { method: 'POST', headers: { 'x-walangx-desktop-session': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) });
    assert.match(await response.text(), /本机对话正常.*\[DONE\]/s);

    const video = await req('/api/generate/video', { modelId: 'desktop:v', prompt: '红圆旋转', idempotencyKey: 'video-unique' });
    assert.equal(video.taskId, 'video-unique');
    for (let attempt = 0; !paths.includes('/v1/videos') && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(service.liveUpdateBlockReason(), 'generation');
    assert.equal(service.holdForLiveRestart(), 'generation');
    await service.close();
    service = await openService(dataDir, usage);
    const finished = await waitFor(service.request, '/api/generate/video/video-unique', r => r.status === 'finished');
    assert.equal(finished.item.kind, 'video');
    const ranged = await fetch(service.origin + finished.item.url, { headers: { 'x-walangx-desktop-session': token, Range: 'bytes=0-3' } });
    assert.equal(ranged.status, 206);
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), mp4.subarray(0, 4));
    assert.equal(paths.filter(path => path === '/v1/videos').length, 1);
    assert.equal((await service.request('/api/desktop/projects/' + project.id + '/chat')).messages[0].c, '保存对话');
    for (const asset of [generated, fromLink]) {
      const reopened = await fetch(service.origin + asset.url, { headers: { 'x-walangx-desktop-session': token } });
      assert.deepEqual(Buffer.from(await reopened.arrayBuffer()), png);
    }
    assert.equal((await service.request('/api/canvas/images/mine')).total, 5);
    assert.equal(usage.size, 6, '两个媒体委托和普通消息各调用一次对话模型');
    assert.equal(service.holdForLiveRestart(), '');
    const duringUpdate = await fetch(service.origin + '/health', { headers: { 'x-walangx-desktop-session': token } });
    assert.equal(duringUpdate.status, 503);
    assert.equal((await duringUpdate.json()).code, 'DESKTOP_UPDATING');
    service.releaseRestartHold();
    assert.equal((await fetch(service.origin + '/health', { headers: { 'x-walangx-desktop-session': token } })).status, 200);
  } finally {
    await service?.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { force: true, recursive: true });
  }
});

test('desktop routes keep local Gemini and platform requests on their selected sources', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-service-mixed-'));
  const usage = new Set();
  const platformCalls = [];
  const account = { id: 'platform-user' };
  let connected = true;
  const platform = {
    status: async () => ({ connected, account }),
    async request(path, init = {}) {
      platformCalls.push(path);
      assert.equal(connected, true, 'signed-out requests must not reach the platform');
      if (init.expectedAccountId) assert.equal(init.expectedAccountId, account.id);
      if (path === '/api/models') return Response.json({ models: [
        { id: 'official-image', role: 'generate', capabilities: { family: 'image', operations: ['text-to-image'] } },
        { id: 'official-agent', role: 'text' }, { id: 'unavailable-agent', role: 'text' },
      ] });
      if (path === '/api/function-routes') return Response.json({ routes: { 'lalang-chat': { modelId: 'official-agent', options: [{ id: 'official-agent', features: ['agent'] }] } } });
      if (path === '/api/chat/desktop') {
        const turn=JSON.parse(init.body);
        assert.equal(turn.modelId, 'official-agent');
        if (turn.messages.at(-1).content==='画一张红色海报') return Response.json({content:JSON.stringify({walangx:1,calls:[{name:'generate_image',args:{prompt:'红色海报',sources:[]}}]})});
        return Response.json({ content: '平台 Agent 正常', _thinking:{text:'平台公开摘要'}, _agentBatch:{batchProposalId:'ignored'} });
      }
      if (path === '/api/generate/image2') {
        assert.equal(JSON.parse(init.body).modelId, 'official-image');
        return Response.json({ data: [{ url: 'data:image/png;base64,' + png.toString('base64') }] });
      }
      return Response.json({ error: 'Unexpected platform call' }, { status: 404 });
    },
  };
  const localCalls = [];
  const provider = createServer(async (req, res) => {
    localCalls.push(req.url);
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const request = JSON.parse(Buffer.concat(body));
    assert.equal(req.headers['x-goog-api-key'], 'gemini-test-key');
    assert.deepEqual(request.generationConfig.responseModalities, ['TEXT', 'IMAGE']);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const service = await openService(dataDir, usage, platform);
  try {
    const req = service.request;
    await req('/api/desktop/connections/gemini', {
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1beta',
      protocol: 'gemini', key: 'gemini-test-key',
      models: [{ id: 'gemini-image', model: 'gemini-test-image', adapter: 'gemini-image', capabilities: ['text-to-image'] }],
    }, 'PUT');
    const platformOption = { source: 'platform', modelId: 'official-image' };
    const customOption = { source: 'custom', modelId: 'gemini-image' };
    const candidates = [platformOption, customOption];
    await req('/api/desktop/routes/text-to-image', { candidates, default: platformOption }, 'PUT');
    assert.equal((await req('/api/models')).defaultModelId, 'official-image');
    await req('/api/generate/image2', { prompt: 'official', _taskId: 'official-generation' });
    await waitFor(req, '/api/generate/result/official-generation', r => r.status === 'completed');
    await req('/api/desktop/routes/text-to-image', { candidates, default: customOption }, 'PUT');
    assert.equal((await req('/api/models')).defaultModelId, 'desktop:gemini-image');
    await req('/api/generate/image2', { prompt: 'custom', _taskId: 'custom-generation' });
    await waitFor(req, '/api/generate/result/custom-generation', r => r.status === 'completed');
    assert.equal(platformCalls.filter(path => path === '/api/generate/image2').length, 1);
    assert.deepEqual(localCalls, ['/v1beta/models/gemini-test-image:generateContent']);
    assert.equal(usage.size, 2);
    const chat = await req('/api/chat', { messages: [{ role: 'user', content: '你好' }], stream: false });
    assert.equal(chat.content, '平台 Agent 正常');
    assert.equal(chat.thinking, '平台公开摘要');
    assert.equal(chat.batch, undefined);
    const mediaChat = await req('/api/chat', { messages: [{ role: 'user', content: '画一张红色海报' }], stream: false });
    assert.deepEqual(mediaChat.tasks.map(({ ownerUserId, source, modelId, status }) => ({ ownerUserId, source, modelId, status })), [
      { ownerUserId: 'desktop', source: 'custom', modelId: 'gemini-image', status: 'confirmation_required' },
    ]);
    assert.equal(platformCalls.filter(path => path === '/api/chat/desktop').length, 2);
    assert.equal(mediaChat.tasks[0].prompt,'红色海报');
    assert.equal(localCalls.length, 1);
    const settings = await req('/api/desktop/settings');
    assert.equal(settings.connections[0].hasKey, true);
    assert.equal(JSON.stringify(settings).includes('gemini-test-key'), false);
    await req('/api/desktop/routes/text-to-image', { candidates, default: platformOption }, 'PUT');
    const { task: cloudDraft } = await req('/api/desktop/tasks', { kind: 'image', prompt: 'Before logout', modelId: 'official-image' });
    const beforeLogout = platformCalls.slice();
    connected = false;
    const guest = await req('/api/models');
    assert.equal(guest.models.some(row => row.source === 'platform'), false);
    assert.equal(guest.defaultModelId, 'desktop:gemini-image');
    assert.equal((await req('/api/desktop/settings')).routes['text-to-image'].default.source, 'platform');
    const headers = { 'x-walangx-desktop-session': token, 'Content-Type': 'application/json' };
    const explicitCloud = await fetch(service.origin + '/api/generate/image2', {
      method: 'POST', headers, body: JSON.stringify({ modelId: 'official-image', prompt: 'Do not send this' }),
    });
    assert.equal(explicitCloud.status, 409);
    assert.match((await explicitCloud.json()).error, /仅使用自有模型/);
    const cloudProjects = await fetch(service.origin + '/api/desktop/sync/projects', { headers });
    assert.equal(cloudProjects.status, 401);
    assert.equal((await cloudProjects.json()).code, 'PLATFORM_LOGIN_REQUIRED');
    await req(`/api/desktop/tasks/${cloudDraft.id}/confirm`, {});
    const draftResult = await req(`/api/desktop/tasks/${cloudDraft.id}`);
    assert.equal(draftResult.task.status, 'failed');
    assert.equal(draftResult.task.error.code, 'PLATFORM_ACCOUNT_CHANGED');
    await req('/api/generate/image2', { prompt: 'Guest direct request', _taskId: 'guest-generation' });
    await waitFor(req, '/api/generate/result/guest-generation', r => r.status === 'completed');
    assert.equal(localCalls.length, 2);
    assert.deepEqual(platformCalls, beforeLogout);
  } finally {
    await service.close();
    provider.closeAllConnections();
    provider.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('an opted-in project moves chat and assets in both directions, retries offline, and preserves a conflict copy', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'walangx-sync-desktop-'));
  const cloudDir = await mkdtemp(join(tmpdir(), 'walangx-sync-cloud-'));
  const usage = new Set();
  const account = { id: 'sync-fixture-user' };
  const attachments = new Map();
  const cloud = createCanvasProjectService({ dataDir: cloudDir, ownsAsset: (_user, id) => attachments.has(id) });
  let online = true;
  const platform = {
    status: async () => ({ connected: true, account }),
    async request(path, init = {}) {
      assert.equal(init.expectedAccountId, account.id);
      if (!online) throw new TypeError('fixture offline');
      const body = init.body && JSON.parse(init.body);
      if (path === '/api/desktop-studio/assets') {
        const id = 'cloud-asset-' + attachments.size;
        attachments.set(id, body);
        return Response.json({ item: { id } });
      }
      if (path.startsWith('/api/desktop-studio/assets/')) {
        const value = attachments.get(path.split('/').at(-1));
        return new Response(Buffer.from(value.base64, 'base64'), { headers: { 'content-type': value.mime } });
      }
      if (path === '/api/canvas/projects' && init.method === 'POST') return Response.json({ project: await cloud.create(account.id, body) });
      const [, id, suffix] = path.match(/^\/api\/canvas\/projects\/([^/]+)(?:\/(.+))?$/);
      if (!suffix && init.method === 'GET') return Response.json({ project: await cloud.get(account.id, id) });
      if (suffix === 'document' && init.method === 'PUT') {
        try { return Response.json({ project: (await cloud.save(account.id, id, body)).project }); }
        catch (error) { return Response.json({ code: error.code, error: error.message }, { status: 409 }); }
      }
      assert.fail(path);
    },
  };
  let service;
  try {
    service = await openService(dataDir, usage, platform);
    const req = service.request;
    const initialCloudProjects = await cloud.list(account.id);
    const { project } = await req('/api/canvas/projects', { name: '同步画布' });
    const chatPath = '/api/desktop/projects/' + project.id + '/chat';
    const syncPath = '/api/desktop/sync/' + project.id;
    const { upload } = await req('/api/canvas/images/direct-upload/init', { name: 'reference.png', mime: 'image/png', size: png.length });
    assert.equal((await fetch(service.origin + upload.original.signedUrl, { method: 'PUT', headers: { 'x-walangx-desktop-session': token, 'Content-Type': 'image/png' }, body: png })).status, 200);
    const { item } = await req('/api/canvas/images/direct-upload/complete', { id: upload.id });
    await req(chatPath, { sessionId: 'thread-1', messages: [{ id: 'one', role: 'user', c: '桌面消息', createdAt: 1, files: [{ assetId: item.id }] }] }, 'PUT');
    assert.deepEqual(await cloud.list(account.id), initialCloudProjects);
    assert.equal(attachments.size, 0);
    assert.equal((await req(syncPath, { mode: 'enable' })).status, 'synced');
    const { cloudId } = await req(syncPath);
    let remote = await cloud.get(account.id, cloudId);
    const turn = remote.document.desktopConversations[0].messages[0];
    assert.equal(turn.createdAt, '1970-01-01T00:00:00.001Z');
    assert.deepEqual(Buffer.from(attachments.get(turn.assetIds[0]).base64, 'base64'), png);
    const webAsset = 'added-in-browser';
    attachments.set(webAsset, { base64: png.toString('base64'), mime: 'image/png' });
    remote.document.desktopConversations[0].messages.push({ id: 'web', role: 'assistant', text: '网页回复', assetIds: [webAsset] });
    await cloud.save(account.id, cloudId, remote);
    assert.equal((await req(syncPath, { mode: 'sync' })).status, 'synced');
    const chat = await req(chatPath);
    assert.equal(chat.messages.at(-1).c, '网页回复');
    const restored = await fetch(service.origin + chat.messages.at(-1).files[0].url, { headers: { 'x-walangx-desktop-session': token } });
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()), png);
    await req(chatPath, { ...chat, messages: [...chat.messages, { id: 'offline', role: 'user', c: '离线编辑' }] }, 'PUT');
    online = false;
    assert.equal((await req(syncPath, { mode: 'sync' })).status, 'queued');
    await service.close();
    online = true;
    service = await openService(dataDir, usage, platform);
    await waitFor(service.request, syncPath, data => data.pending === null);
    remote = await cloud.get(account.id, cloudId);
    assert.equal(remote.document.desktopConversations[0].messages.at(-1).text, '离线编辑');
    const saved = await service.request(chatPath);
    await service.request(chatPath, { ...saved, messages: [...saved.messages, { id: 'conflict', role: 'user', c: '本机的新修改' }] }, 'PUT');
    await cloud.save(account.id, cloudId, { ...remote, name: '网页重命名' });
    const result = await service.request(syncPath, { mode: 'sync' });
    assert.equal(result.status, 'conflict');
    const copy = await service.request('/api/desktop/projects/' + result.conflictId + '/chat');
    assert.equal(copy.messages.at(-1).c, '本机的新修改');
    assert.equal((await service.request('/api/canvas/projects/' + project.id)).project.name, '网页重命名');
    assert.equal((await service.request(syncPath, { mode: 'disable' })).status, 'disabled');
  } finally {
    await service?.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(cloudDir, { recursive: true, force: true });
  }
});

test('asset library export copies image and video originals without changing gallery records', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'studio-asset-export-'));
  let service;
  try {
    service = await openService(dataDir, new Set());
    const api = '/api/canvas/images';
    const headers = { 'x-walangx-desktop-session': token };
    const { items: [image] } = await service.request(api, { images: [{ name: '海报.png', mime: 'image/png', base64: png.toString('base64') }] });
    const { upload } = await service.request(api + '/direct-upload/init', { name: '短片', mime: 'video/mp4', size: mp4.length });
    const uploadResponse = await fetch(service.origin + upload.original.signedUrl, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'video/mp4' }, body: mp4,
    });
    assert.equal(uploadResponse.ok, true);
    const { item: video } = await service.request(api + '/direct-upload/complete', { id: upload.id });
    await service.request(`${api}/${image.id}/name`, { name: '改名海报' }, 'PATCH');
    const target = join(dataDir, 'export-fixture');
    await mkdir(target);
    await writeFile(join(target, '改名海报.png'), 'leave intact');
    const before = await service.request(api + '/gallery');
    assert.deepEqual(await service.storage.exportOriginals(target, [image.id, 'missing-id', video.id]), [
      { id: image.id, ok: true, filename: '改名海报 (1).png' },
      { id: 'missing-id', ok: false, error: '本机缺少该素材。' },
      { id: video.id, ok: true, filename: '短片.mp4' },
    ]);
    assert.deepEqual(await readFile(join(target, '改名海报 (1).png')), png);
    assert.deepEqual(await readFile(join(target, '短片.mp4')), mp4);
    assert.equal(await readFile(join(target, '改名海报.png'), 'utf8'), 'leave intact');
    assert.deepEqual(await service.request(api + '/gallery'), before);
    for (const item of [image, video]) assert.equal((await fetch(service.origin + item.url, { method: 'HEAD', headers })).ok, true);
  } finally {
    await service?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('asset numbers backfill for legacy records and stay stable across sort, filter, rename, delete and restart', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'studio-asset-numbers-'));
  let service = await openService(dataDir, new Set());
  const path = '/api/canvas/images';
  const headers = { 'x-walangx-desktop-session': token };
  try {
    const orange = await sharp({ create: { width: 24, height: 16, channels: 3, background: 'orange' } }).png().toBuffer();
    const blue = await sharp({ create: { width: 32, height: 20, channels: 3, background: 'blue' } }).png().toBuffer();
    const green = await sharp({ create: { width: 40, height: 24, channels: 3, background: 'green' } }).png().toBuffer();
    const upload = async (name, bytes) => {
      const result = await service.request(path, { images: [{ name, mime: 'image/png', base64: bytes.toString('base64') }] });
      await new Promise(resolve => setTimeout(resolve, 4));
      return result.items[0];
    };
    const first = await upload('同名素材.png', orange);
    const second = await upload('同名素材.png', blue);
    const third = await upload('第三张.png', green);
    assert.deepEqual([first.number, second.number, third.number], [1, 2, 3]);
    await service.close();

    // Simulate records created before asset numbering existed.
    const db = new DatabaseSync(join(dataDir, 'studio.sqlite'));
    db.exec("UPDATE records SET data = json_remove(data, '$.number') WHERE category = 'asset'; DROP TABLE asset_numbers; DROP TABLE asset_sequence;");
    db.close();

    service = await openService(dataDir, new Set());
    const ordered = async query => (await service.request(`${path}/gallery?limit=96${query}`)).items;
    let items = await ordered('&order=oldest');
    assert.deepEqual(items.map(item => [item.id, item.name, item.number]), [
      [first.id, '同名素材.png', 1],
      [second.id, '同名素材.png', 2],
      [third.id, '第三张.png', 3],
    ]);
    const byId = new Map(items.map(item => [item.id, item.number]));
    for (const query of ['&order=newest', '&order=size', '&kind=image', '&q=' + encodeURIComponent('同名')]) {
      for (const item of await ordered(query)) assert.equal(item.number, byId.get(item.id), query);
    }

    const renameResponse = await fetch(service.origin + `${path}/${second.id}/name`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '改名素材.jpg' }),
    });
    assert.equal(renameResponse.status, 200);
    const renamed = (await renameResponse.json()).item;
    assert.equal(renamed.name, '改名素材.png');
    assert.equal(renamed.id, second.id);
    assert.equal(renamed.url, second.url);
    assert.equal(renamed.number, 2);
    const duplicateResponse = await fetch(service.origin + `${path}/${second.id}/name`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '同名素材' }),
    });
    assert.equal((await duplicateResponse.json()).item.name, '同名素材.png');
    assert.equal((await (await fetch(service.origin + `${path}/gallery?q=${encodeURIComponent('同名')}`, { headers })).json()).items
      .filter(item => item.name === '同名素材.png').length, 2);
    const original = await fetch(service.origin + renamed.url, { headers });
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), blue);
    const emptyName = await fetch(service.origin + `${path}/${second.id}/name`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: ' /:*? ' }),
    });
    assert.equal(emptyName.status, 400);
    assert.equal((await emptyName.json()).code, 'DESKTOP_ASSET_NAME');
    const missingName = await fetch(service.origin + `${path}/missing-id/name`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '新名字' }),
    });
    assert.equal(missingName.status, 404);

    const deleted = await service.request(`${path}/delete-batch`, { ids: [first.id] });
    assert.equal(deleted.results[0].ok, true);
    const fourth = await upload('第四张.png', orange);
    assert.equal(fourth.number, 4, '删除后的空号不复用，继续递增');
    const fourthRenamed = await service.request(`${path}/${fourth.id}/name`, { name: '第四张.v2' }, 'PATCH');
    assert.equal(fourthRenamed.item.name, '第四张.v2.png');
    assert.equal(fourthRenamed.item.number, 4);

    await service.close();
    service = await openService(dataDir, new Set());
    items = await ordered('&order=oldest');
    assert.deepEqual(items.map(item => [item.id, item.name, item.number]), [
      [second.id, '同名素材.png', 2],
      [third.id, '第三张.png', 3],
      [fourth.id, '第四张.v2.png', 4],
    ]);
  } finally {
    await service?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
