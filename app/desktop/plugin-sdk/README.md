# 浪浪工作台 · 宿主客户端 SDK 1.0 RC.1

这是给**受信任的工作台前端**使用的 ESM 客户端，不是插件处理器。无运行时依赖，不含插件业务、打包器或宿主实现。完整复制本目录即可分发；入口 `client.mjs`，类型 `client.d.ts` 和 `client.d.mts` 要一起保留。推荐 Node.js 24+ 或支持 `crypto.randomUUID()` 的现代安全上下文。测试：在本目录执行 `node --test client.test.mjs`。

## 1. 连接宿主

```js
import { createStudioClient } from './client.mjs';

const studio = createStudioClient();
const capabilities = await studio.host.capabilities();
if (!capabilities.ok) throw Error(capabilities.error.code);
```

Studio 适配器用同源 JSON POST `/api/desktop/plugins/v1/rpc`；包管理、用户决策和文件导出分别走 `window.walangxDesktop.pluginManage(method,params)`、`resolvePluginReview(envelope)`、`exportPluginFiles({projectId,nodeId,refs})`。适配器支持注入 `{fetch,desktop,context}`。缺少指定通道时抛错，不回退到通用 RPC。

其他宿主可调用 `createClient({request,manage,resolveReview,exportFiles}, context?)`。`request(envelope)` 必填，其余回调按需提供，签名与上述三条桌面桥一致。回调可同步或异步。`request`、`manage`、`resolveReview` 返回标准 `Reply`；`exportFiles` 直接返回 `{ok,items}`。传输异常通过 Promise 拒绝，业务失败返回 `{ok:false,requestId,error:{code,message,retryable,details?}}`；成功返回 `{ok:true,requestId,data,replayed?}`。不会自动重试、审批或提交。

## 2. 范围与重放

普通调用形式为 `client.分组.方法(params?, options?)`。默认 `bundleId:'host'`。`withContext` 生成新客户端，按字段覆盖，传入 `undefined` 清除旧字段。切项目时从根客户端重新绑定。`options` 可单次覆盖范围和 `requestId`，不接受调用方传入身份、方法、版本协议或权限。创建节点会去掉 `nodeId`。`revision` 是已保存项目修订，区别于节点业务计数 `nodeRevision`。写操作后以宿主返回值刷新范围。

```js
function bind(studio, {bundleId, bundleVersion, projectId, nodeId, revision}) {
  return studio.withContext({bundleId, bundleVersion, projectId, nodeId, revision});
}
async function start(node, {command, generation, input, options, previousReceiptId}, requestId) {
  const params = {command, generation, input, options};
  if (previousReceiptId) params.previousReceiptId = previousReceiptId;
  return node.jobs.start(params, {requestId});
}
```

默认生成 UUID。需要处理传输中断时，先持久保存 `requestId` 和原请求，重放使用相同编号、参数和修订；新意图换号。`jobs.start` 与 `tools.invoke` 二选一，后者还需 `contextRef`。两者都可传 `previousReceiptId`，是否允许使用旧成品由宿主验证。

## 3. 接口速查

| 分组 | 方法 |
| --- | --- |
| `host` / `config` | `capabilities` / `get`, `update` |
| `bundles` | `pick`, `inspect`, `install`, `list`, `enable`, `disable`, `upgrade`, `rollback`, `uninstall` |
| `agents` / `tools` | `list`, `open`, `close` / `list`, `invoke` |
| `nodes` / `assets` | `list`, `create`, `openEditor`, `saveState`, `restore` / `bindSelection`, `resolve` |
| `jobs` | `probe`, `start`, `list`, `get`, `pause`, `cancel`, `resume` |
| `reviews` / `artifacts` | `get`, `resolve` / `receipt` |
| `events` | `subscribe`, `poll`, `unsubscribe` |

包管理方法只传 `params` 给 `manage('bundles.…',params)`，由管理端处理外层身份，不自动附加客户端范围。审批只在用户明确操作后调用 `reviews.resolve`，带审核对象的 `bindingDigest` 与用户选择。文件导出用 `node.exportFiles({refs})`，从绑定范围补齐项目和节点，宿主负责选目录；逐项检查 `items`。`jobs.get` 的成功不等同于生产交付，最终以 `artifacts.receipt({jobId})` 的 `deliveryClass`、`productionReady`、`verifiedCount` 为准。详细参数见类型声明。

`config.update` 同样走管理桥，默认使用绑定的 `bundleId`。`jobs.list`、`jobs.pause`、`bundles.rollback` 是桌面扩展。

## 4. 事件续读

```js
async function readTwoPages(client, jobId, afterSeq, onEvent) {
  const first = await client.events.subscribe({scope:'job', id:jobId, afterSeq});
  if (!first.ok) throw Error(first.error.code);
  const {subscriptionId} = first.data;
  async function consume({items, nextSeq}) {
    for (const event of items) {
      if (event.seq <= afterSeq) continue;
      if (nextSeq === undefined && event.seq !== afterSeq + 1) throw Error('事件跳号，请从最后连续序号续订');
      await onEvent(event);
      afterSeq = event.seq;
    }
    if (nextSeq !== undefined) afterSeq = nextSeq;
  }
  try {
    await consume(first.data);
    const next = await client.events.poll({subscriptionId, afterSeq});
    if (!next.ok) throw Error(next.error.code);
    await consume(next.data);
    return afterSeq;
  } finally {
    await client.events.unsubscribe({subscriptionId});
  }
}
```

`subscribe` 返回 `data:{subscriptionId,headSeq,items}`，`poll` 返回 `data:{items,headSeq}`。桌面宿主额外返回 `nextSeq` 时，序号可能跨范围共享，处理完整页后优先用 `nextSeq`。否则按 `(scope,id)` 保存最后连续处理的 `seq`，不要把 `headSeq` 直接用作下一页游标。目录订阅用 `scope:'catalog',id:'host'`。收到 `CURSOR_EXPIRED` 先取宿主快照及其对应序号，再续订。
