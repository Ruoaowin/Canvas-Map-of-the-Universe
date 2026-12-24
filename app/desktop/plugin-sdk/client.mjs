// RC.1 trusted host client. No worker, filesystem or plugin code is loaded here.
const rpc = {
  objects:['selection','propose','preview'],project:['readSnapshot','history'],
  host: ['capabilities'], config: ['get', 'update'],
  agents: ['list', 'open', 'close'], tools: ['list', 'invoke'],
  nodes: ['list', 'create', 'openEditor', 'saveState', 'restore'],
  assets: ['bindSelection', 'resolve'], jobs: ['probe', 'start', 'list', 'get', 'pause', 'cancel', 'resume'],
  reviews: ['get', 'resolve'], artifacts: ['receipt'],
  events: ['subscribe', 'poll', 'unsubscribe'],
};
const management = ['pick', 'inspect', 'install', 'list', 'enable', 'disable', 'upgrade', 'rollback', 'uninstall'];
const studioMethods={media:['capabilities','draft','prepare','get','cancel','reject','retry','bindOutput','confirm'],assets:['readPixels'],images:['prepare','preview','resolve'],documents:['start','get','cancel','collect'],attachments:['import','begin','write','seal','list','export','revoke'],delivery:['request','resolve','receipt']};
const fields = ['bundleId', 'bundleVersion', 'projectId', 'nodeId', 'revision'];
Object.assign(studioMethods,{project:['commitPatch','restore'],vision:['capabilities','prepare','confirm','get','reject'],memory:['list','propose','confirm','remove','export']});

function scope(base, updates) {
  const next = { ...base };
  for (const field of fields) {
    if (!Object.hasOwn(updates, field)) continue;
    if (updates[field] === undefined) delete next[field];
    else next[field] = updates[field];
  }
  return next;
}

function channel(transport, name) {
  if (typeof transport[name] !== 'function') throw new Error(`Missing plugin transport: ${name}`);
  return transport[name].bind(transport);
}

export function createClient(transport, context = {}) {
  const base = scope({}, context);
  const client = {
    withContext: updates => createClient(transport, scope(base, updates)),
    async exportFiles({ projectId = base.projectId, nodeId = base.nodeId, refs }) {
      return channel(transport, 'exportFiles')({ projectId, nodeId, refs });
    },
  };
  for (const group of new Set([...Object.keys(rpc),...Object.keys(studioMethods)])) {
    const names=[...(rpc[group]||[]),...(studioMethods[group]||[])];
    const methods = {};
    for (const name of names) {
      const method = `${group}.${name}`;
      methods[name] = async (params = {}, options = {}) => {
        if (method === 'config.update') {
          return channel(transport, 'manage')(method, { bundleId: base.bundleId, ...params });
        }
        const requestId = options.requestId ?? globalThis.crypto.randomUUID();
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,96}$/.test(requestId)) {
          throw new TypeError('Invalid requestId');
        }
        const target = scope(base, options);
        if (method === 'nodes.create') delete target.nodeId;
        const envelope = { apiVersion: '1.0', bundleId: 'host', ...target, method, requestId, params };
        const send = channel(transport, studioMethods[group]?.includes(name)?'studio':method === 'reviews.resolve' ? 'resolveReview' : 'request');
        return send(envelope);
      };
    }
    client[group] = Object.freeze(methods);
  }
  client.bundles = Object.freeze(Object.fromEntries(management.map(name => [name,
    async (params = {}) => channel(transport, 'manage')(`bundles.${name}`, params),
  ])));
  return Object.freeze(client);
}

export function createStudioClient({ fetch: post = globalThis.fetch?.bind(globalThis),
  desktop = globalThis.window?.walangxDesktop, context } = {}) {
  return createClient({
    async request(envelope) {
      const response = await post('/api/desktop/plugins/v1/rpc', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope),
      });
      const reply = await response.json();
      if (typeof reply?.ok !== 'boolean' || reply.requestId !== envelope.requestId) {
        throw new Error(`Invalid plugin RPC response (HTTP ${response.status})`);
      }
      return reply;
    },
    manage: (method, params) => channel(desktop ?? {}, 'pluginManage')(method, params),
    studio: envelope => channel(desktop ?? {}, 'pluginStudio')(envelope),
    resolveReview: envelope => channel(desktop ?? {}, 'resolvePluginReview')(envelope),
    exportFiles: options => channel(desktop ?? {}, 'exportPluginFiles')(options),
  }, context);
}
