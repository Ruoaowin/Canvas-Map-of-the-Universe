import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelService } from '../models.js';
import { createModelAwareness } from '../model-awareness.js';
import { createMediaRoutes, pluginRouteDigest } from './media-routes.mjs';

const feature = 'image-to-image';
const id = 'desktop:art';
const options = { ratio: '1:1', resolution: '1K', count: 1 };

function fixture() {
  const model = { id: 'art', model: 'gpt-image-1', label: '透明图', adapter: 'openai-images', capabilities: [feature] };
  const connection = { id: 'local', baseUrl: 'https://private.invalid', models: [model], credential: 'secret-ref' };
  const store = { list: key => key === 'connection' ? [connection] : [], read: () => null };
  const models = createModelService({ store, getPlatformCatalog: async () => ({ models: [] }) });
  const awareness = createModelAwareness({ models });
  return { model, connection, models, awareness, store, routes: createMediaRoutes({ models, awareness }) };
}

test('only current image edit candidates, with a safe projection and no default fallback', async () => {
  const { model, routes, models, store } = fixture();
  model.label = 'https://private.invalid/sk-secret';
  const [route] = await routes.list();
  assert.equal(route.modelId, id);
  assert.equal(route.eligible, true);
  assert.equal(route.quoteSupported, true);
  assert.deepEqual(route.sizes.resolutions, ['1K']);
  assert.equal(route.routeDigest, pluginRouteDigest(await models.select(feature, id)));
  assert.doesNotMatch(JSON.stringify(route), /private|secret|credential|baseUrl|gpt-image/);
  await assert.rejects(routes.quote('other', options));
  store.read = key => key === 'route' ? { candidates: [] } : null;
  assert.deepEqual(await routes.list(), []);
  await assert.rejects(routes.quote(id, options));
});

test('unknown, prompt-only, script and unguarded adapters cannot be submitted', async () => {
  const { model, models, routes } = fixture();
  for (const adapter of ['openai-chat', 'gemini-image', 'agnes-image', 'openai-responses-image']) {
    model.adapter = adapter;
    assert.equal((await routes.list())[0].eligible, false);
  }
  model.adapter = 'openai-images';
  const selection = await models.select(feature, id);
  assert.equal(pluginRouteDigest({ ...selection, source: 'platform' }), '');
  assert.equal(pluginRouteDigest({ ...selection, callScript: {} }), '');
  model.callScriptId = 'custom';
  assert.equal(pluginRouteDigest(selection), '');
  delete model.callScriptId;
  model.model = 'unknown';
  model.label = 'gpt-image-1';
  await assert.rejects(routes.quote(id, options));
});

test('explicit declarations required for reference, transparency, PNG and single output', async () => {
  for (const change of [
    spec => { spec.inputs.referenceImages.enabled = false; },
    spec => { spec.controls.background.enabled = false; },
    spec => { spec.controls.outputFormat.values = ['jpeg']; },
    spec => { spec.outputs.count.min = 2; },
    spec => { spec.capabilityStatus = 'unknown'; },
    spec => { delete spec.operations; },
  ]) {
    const { models, routes } = fixture();
    const original = models.generationOptions;
    models.generationOptions = async feature => {
      const rows = await original(feature);
      change(rows[0].capabilities);
      return rows;
    };
    const [route] = await routes.list();
    assert.equal(route.eligible, false);
    assert.ok(route.reason);
    await assert.rejects(routes.quote(id, options));
  }
});

test('quote checks dimensions and quantity before invoking estimator', async () => {
  const { routes, awareness } = fixture();
  let calls = 0;
  awareness.estimate = () => { calls++; };
  for (const change of [{ count: 0 }, { count: 2 }, { count: '1' }, { resolution: '4K' }, { ratio: 'auto' }, { ratio: '1:0' }]) {
    await assert.rejects(routes.quote(id, { ...options, ...change }));
  }
  assert.equal(calls, 0);
});

test('configuration changes during an estimate invalidate the result', async () => {
  const { routes, connection, awareness } = fixture();
  const estimate = awareness.estimate;
  awareness.estimate = async request => {
    const result = await estimate(request);
    connection.credential = 'rotated';
    return result;
  };
  await assert.rejects(routes.quote(id, options), { code: 'MODEL_UNSUPPORTED' });
});

test('unknown is never free; route and quote digests bind selection, size and cost', async () => {
  const { routes, models, connection } = fixture();
  const quote = () => routes.quote(id, options);
  const first = await quote();
  assert.equal(first.estimate.total, null);
  assert.match(first.estimate.display, /未知/);
  assert.deepEqual(await quote(), first);
  assert.notEqual((await routes.quote(id, { ...options, ratio: '3:2' })).quoteDigest, first.quoteDigest);
  const original = models.generationOptions;
  let price = 3;
  models.generationOptions = async feature => {
    const rows = await original(feature);
    rows[0].billing = { unit: '积分', price, display: 'secret' };
    return rows;
  };
  const known = await quote();
  assert.equal(known.estimate.total, 3);
  assert.doesNotMatch(JSON.stringify(known), /secret/);
  price = 4;
  assert.notEqual((await quote()).quoteDigest, known.quoteDigest);
  connection.baseUrl = 'https://changed.invalid';
  assert.notEqual((await quote()).route.routeDigest, first.route.routeDigest);
});
