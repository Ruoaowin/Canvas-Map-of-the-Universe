export type Fields = Record<string, unknown>;
export interface Context {
  bundleId?: string; bundleVersion?: string; projectId?: string; nodeId?: string; revision?: number;
}
export interface Options extends Context { requestId?: string }
export interface Envelope<P = Fields> extends Context {
  apiVersion: '1.0'; bundleId: string; requestId: string; method: string; params: P;
}
export type Reply<T = unknown> =
  | { ok: true; requestId: string; data: T; replayed?: boolean }
  | { ok: false; requestId: string; error: { code: string; message: string; retryable: boolean;
      details?: { field?: string; currentRevision?: number; jobId?: string; reason?: string } } };
export interface ExportRequest { projectId: string; nodeId: string; refs: string[] }
export interface ExportResult { ok: boolean; cancelled?:boolean; items: { ref: string; ok: boolean; filename?: string; code?: string }[] }
type Async<T> = T | Promise<T>;
export interface Transport {
  studio?(envelope:Envelope):Async<Reply>;
  request(envelope: Envelope): Async<Reply>;
  manage?(method: string, params: Fields): Async<Reply>;
  resolveReview?(envelope: Envelope): Async<Reply>;
  exportFiles?(request: ExportRequest): Async<ExportResult>;
}
export interface Bundle {
  bundleId: string; version: string; digest: string; generation: number; grants: string[];
  state: string; unavailable: {kind:string; id:string; reason:string}[];
}
export interface Asset {
  assetRef: string; mime: string; bytes: number; sha256: string; parentRefs: string[];
  width?: number; height?: number; orientation?: number;
}
export interface Start {
  command: string; generation: number; input: Fields; options: Fields; previousReceiptId?: string; masterKey?:string;
}
export type JobState = 'queued'|'running'|'needs_review'|'paused'|'committing'|'succeeded'|'failed'|'cancelled'|'stale';
export interface Job {
  jobId: string; state: JobState; revision: number; progress: number|null;
  node?:Fields; output?:Fields; step?:string; message?:string; attempt:number; leases?:{closed:number;reclaimed:number};
  reviewId?: string; checkpointRef?: string; receiptId?: string; errorCode?: string;
}
export interface Artifact {
  parentRefs:string[];
  ref: string; role: 'preview'|'reference'|'metadata'|'deliverable'; preview: boolean;
  mime: string; sha256: string; bytes: number;
}
export interface Receipt {
  output: Fields; commitId:string;
  receiptId: string; jobId: string; requestId: string; projectId: string; nodeId: string;
  bundleId: string; bundleVersion: string; baseRevision: number; revision: number;
  deliveryClass: 'proof'|'production'; artifacts: Artifact[]; verifiedCount: number;
  productionReady: boolean; reviewIds: string[]; committedAt: string;
}
export type Scope = 'catalog'|'project'|'job';
export interface PluginEvent extends Options {
  apiVersion: '1.0'; eventId: string; scope: Scope; id: string; seq: number; type: string; at: string;
  bundleId: string; bundleVersion: string; generation: number; jobId?: string; payload: Fields;
}
export interface EventPage { items: PluginEvent[]; headSeq: number; nextSeq?: number }
type List<T> = { items: T[] };
type Empty = Record<string, never>;
type Call<P,T> = (params: P, options?: Options) => Promise<Reply<T>>;
type Read<T> = (params?: Empty, options?: Options) => Promise<Reply<T>>;
type Manage<P,T> = (params: P) => Promise<Reply<T>>;
type Closed = { closed:true };
type Config = { values: Fields; configRevision:number };
type Revision = { revision:number; nodeRevision:number };
type NodeView = Revision & { mode:'editable'|'readonly-preview'; editor?: Fields; node: Fields; reason?:string };
type Install = { bundleId:string; packageRef:string; digest:string; grants:string[] };
export interface Client {
  objects:Record<'selection'|'propose'|'preview',Call<Fields,Fields>>;
  project:{readSnapshot:Read<Fields>;history:Read<List<Fields>>;commitPatch:Call<Fields,Fields>;restore:Call<Fields,Fields>};
  vision:{capabilities:Read<Fields>;prepare:Call<Fields,Fields>;confirm:Call<{id:string},Fields>;get:Call<{id:string},Fields>;reject:Call<{id:string},Fields>};
  memory:{list:Read<Fields>;export:Read<Fields>;propose:Call<{kind:'preference'|'convention'|'case';text:string},Fields>;confirm:Call<{id:string},Fields>;remove:Call<{id:string},Fields>};
  withContext(updates: Context): Client;
  exportFiles(options: Partial<Context> & {refs:string[]}): Promise<ExportResult>;
  host: { capabilities: Read<{ hostApi:string; appVersion:string; platform:string; limits:Fields;
    capabilities:{id:string; version:string; available:boolean; reason?:string}[] }> };
  bundles: {
    pick(params?: Empty): Promise<Reply<{cancelled:boolean; packageRef?:string}>>;
    inspect: Manage<{packageRef:string}, {bundleId:string; version:string; digest:string; publisherId:string;
      signatureValid:boolean; compatible:boolean; permissions:string[]; optionalPermissions:string[];
      dependencies:unknown; issues:{code:string; field?:string}[]}>;
    list(params?: Empty): Promise<Reply<List<Bundle>>>;
    install: Manage<Install,Bundle>;
    enable: Manage<{bundleId:string; digest:string},Bundle>;
    disable: Manage<{bundleId:string; mode:'checkpoint'|'cancel'},Bundle>;
    upgrade: Manage<Install & {fromVersion:string},Bundle>;
    rollback: Manage<{bundleId:string; expectedDigest:string},Bundle>;
    uninstall: Manage<{bundleId:string; expectedDigest:string},{bundleId:string; state:'absent'; retained:true}>;
  };
  config: { get: Read<Config>; update: Manage<{bundleId?:string; values:Fields; expectedConfigRevision:number},Config> };
  agents: {
    list: Read<List<{bundleId:string; agentId:string; title:string; version:string; generation:number}>>;
    open: Call<{agentId:string; conversationId:string},{contextRef:string; generation:number}>;
    close: Call<{contextRef:string},Closed>;
  };
  tools: {
    list: Call<{contextRef:string},List<{command:string; title:string; description:string; inputSchema:Fields;
      outputSchema:Fields; requires:string[]; capabilityVersion:string}> & {generation:number}>;
    invoke: Call<Start & {contextRef:string},Job>;
  };
  nodes: {
    list: Read<List<{bundleId:string; bundleVersion:string; publisherId:string; generation:number; type:string; title:string; ports:unknown; stateVersion:number; available:boolean; editor:Fields; defaults:Fields; tools:Fields[]; agents:Fields[]}>>;
    create: Call<{type:string; geometry:{cx:number; cy:number; cw:number; ch:number}; selectionRef?:string; state:Fields},
      Revision & {nodeId:string;node:Fields;mode:'editable'}>;
    openEditor: Read<NodeView>; restore: Read<NodeView>;
    saveState: Call<{expectedNodeRevision:number; stateVersion:number; state:Fields; assetRefs:string[];selectionRef?:string},
      Revision & {node:Fields;stateDigest:string; invalidatedReviewIds:string[]}>;
  };
  assets: {
    readPixels: Call<{assetRef:string;x:number;y:number;width:number;height:number},{bytes:Uint8Array;width:number;height:number;stride:number;format:'rgba8'}>;
    bindSelection: Call<{assetIds:string[]}|{bindings:{assetId:string;role:string}[]},{selectionRef:string; assets:Asset[];bindings:{assetRef:string;role:string}[]}>;
    resolve: Call<{assetRef:string},Asset>;
  };
  images:Record<'prepare'|'preview'|'resolve',Call<Fields,Fields>>;
  media: {capabilities:Read<List<Fields>>;draft:Call<{metadataRef:string},List<Fields>&{assetRef:string;sourceSha256:string}>;
    prepare:Call<{metadataRef:string;keys:string[];modelId:string},List<Fields>>;get:Call<{id?:string},List<Fields>>;
    confirm:Call<{id:string},Fields>;cancel:Call<{id:string},Fields>;reject:Call<{id:string},Fields>;
    retry:Call<{id:string;modelId?:string;correction?:string},Fields>;bindOutput:Call<{id:string},NodeView>};
  documents:Record<'start'|'get'|'cancel'|'collect',Call<Fields,Fields>>;
  attachments:Record<'import'|'begin'|'write'|'seal'|'list'|'export'|'revoke',Call<Fields,Fields>>;
  delivery:Record<'request'|'resolve'|'receipt',Call<Fields,Fields>>;
  jobs: {
    probe: Call<{command:string},{available:boolean; missing:{id:string; reason:string}[]; limits:Fields}>;
    start: Call<Start,Job>;
    list: Read<List<Job>>;
    pause: Call<{jobId:string},Job>;
    get: Call<{jobId:string},Job & {output?:Fields; attempt:number; updatedAt:string}>;
    cancel: Call<{jobId:string; reason?:string},Job>;
    resume: Call<{jobId:string; checkpointRef:string},Job>;
  };
  reviews: {
    get: Call<{reviewId:string},{reviewId:string; jobId:string; state:string; reason:string; action:string;
      bindingDigest:string; expiresAt:string; selectionSchema:Fields;subjectRefs:string[];assets:Asset[];annotations:Fields;options:Fields}>;
    resolve: Call<{reviewId:string; bindingDigest:string; decision:'approve'|'reject'; selection:Fields},
      {reviewId:string; state:'approved'|'rejected'; job:Job}>;
  };
  artifacts: { receipt: Call<{receiptId:string}|{jobId:string},Receipt> };
  events: {
    subscribe: Call<{scope:Scope; id:string; afterSeq:number},EventPage & {subscriptionId:string}>;
    poll: Call<{subscriptionId:string; afterSeq:number},EventPage>;
    unsubscribe: Call<{subscriptionId:string},Closed>;
  };
}
export interface StudioOptions {
  context?: Context;
  fetch?: (url:string, init:{ method:string; credentials:'same-origin'; headers:Record<string,string>; body:string }) =>
    Promise<{ status:number; json():Promise<unknown> }>;
  desktop?: {pluginStudio?:Transport['studio'];pluginManage?:Transport['manage']; resolvePluginReview?:Transport['resolveReview']; exportPluginFiles?:Transport['exportFiles']};
}
export function createClient(transport:Transport, context?:Context):Client;
export function createStudioClient(options?:StudioOptions):Client;
