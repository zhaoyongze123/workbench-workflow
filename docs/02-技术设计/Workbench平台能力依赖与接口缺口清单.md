# Workbench 平台能力开放与 SDK 扩展需求（OA & Workflow）

> **面向读者**：Workbench 平台后端研发、OpenAPI 网关研发、`@basilos-ai/workbench-sdk` 维护者  
> **参考基线**：
> - 官方 SDK：`@basilos-ai/workbench-sdk@0.1.0-beta.12`（`dev@527159e`，包含 PR #28 + PR #30）
> - Staging 实测基线（2026-12-28）：已在 `https://dev.workbench.aos.work` 完成 CAP-01～CAP-06 基础链路实测；本轮联调暴露的新阻塞项与增量缺口已另行整理为精简外发版：[Workbench平台下一批接口缺口清单-20261228.md](./Workbench平台下一批接口缺口清单-20261228.md)
> - 平台接口基线：`Workbench-OpenAPI.md`（OpenAPI 3.0.0，`/basilcraw/api/...` 前缀，413 条路径）、`Workbench-1206-使用指南.md` 与平台源码核查
> - Workflow APP 适配端口：[`workbench.port.ts`](../../apps/backend/src/integrations/workbench/workbench.port.ts) · 异常分类 [`platform-error.ts`](../../apps/backend/src/integrations/workbench/platform-error.ts)  
> **定位说明**：本文档面向 **OA APP** 与 **Workflow APP** 的统一平台及 SDK 能力需求（只要任一 APP 需要即纳入）。已接入的 SSO/网关鉴权、官方用户同步 `PUT /integration/users/{workbenchUserId}`、应用 Token 管理、OpenAPI Scope 声明不在此重复。  
> **产品边界收敛**：Workflow APP 专注 Agent 自动化编排，**保留运行时人工干预（执行异常重试/终止），移除业务型人工审批节点**；正常业务审批全部由 OA APP 承接或由 Workflow Agent 调用 OA Action 发起，审批后通过事件中心联动续跑。

---

## 1. 平台能力需求总览（按优先级排序）

| 编号 | 能力名称 | 优先级 | Workflow | OA | 平台与 SDK 交付状态 | APP 接入状态与剩余小缺口 |
| --- | --- | --- | --- | --- | --- | --- |
| **CAP-01** | **Agent 目录查询** | **P0** | 需要 | — | **✅ 已交付**（PR #28：`listAgents` / `getAgent`，Scope `agents.read`） | **✅ 已接入**：`WorkbenchPlatformAdapter` + `AgentsController` 已透传 `userContext` 鉴权查询 |
| **CAP-02** | **Agent 执行、结果恢复与运行可观测性** | **P0**（事件流 **P1**） | 需要 | — | **✅ 核心交付**（PR #28：`invokeAgent` / `getAgentRun` / `listAgentRunEvents` / `streamAgentRunEvents`） | **✅ 已接入**；剩余增强缺口：① **（可选）A 通道透出 Chat 端（C 通道）完整前端信息流**（`projectPublicEvent` 放开 `tool.*` 及思考/分段事件）；② A 通道 `submitInteraction` 挂起作答回传（与 CAP-06 联动）；③ `chat` 补充原生 `outputSchema`/`context` 与 `conversations/{id}/turns` |
| **CAP-03** | **Agent 上下文与产物传递** | **P0** | 需要 | — | **✅ 产物读写交付**（PR #28：`listAgentRunOutputs` / `getOutput` / `downloadOutput`，Scope `agents.outputs.read`） | **✅ 已接入**：执行详情「产物」Tab 已支持真实产物列表与下载；剩余核心缺口：`invokeAgent` 支持 `artifactRefs` 跨会话附件引用挂载（上游产物 `outputId` 与 Studio Library 文件） |
| **CAP-04** | **离线用户委托** | **P0** | 需要 | — | **✅ 基础交付**（PR #30：`createOfflineDelegation` / `getDelegationRequest` / `getOfflineDelegation` / `revokeOfflineDelegation` / `asDelegatedUser` + 前端 `requestBackgroundAccess`） | **⚠️ 新增 P0 实测阻塞**：离线委托已闭环，但后台调用外部 App 仍被 `requires_authorization` 拦截；需平台补齐**「只要委托人已安装对应 App 即自动静默放行（Full-Access）」策略**及明确未安装错误码 |
| **CAP-05** | **Agent 执行取消** | **P1** | 需要 | — | **✅ 已交付**（PR #28：`cancelAgentRun`） | **✅ 已接入**：`ExecutionControlService.cancelRun` 已联动取消远端 Agent |
| **CAP-06** | **统一站内消息与交互式待办能力** | **P1** | 需要 | 需要 | **✅ 全套交付**（PR #30：`sendInboxNotification` / `updateInboxNotification` / `listInboxExecutions` + `@ExposeApi(notification: true)` + 组织目录） | **✅ 基础已闭环**（双端站内信与回调均已实测）；剩余增强缺口：`inputFields` 支持 `select`/`radio` 与自定义输入组合，用于阻塞/缺业务信息的人工确认与恢复 |
| **CAP-07** | **统一事件中心** | **P2** | 需要 | 需要 | **⏳ 待平台交付** | 保持 `UnsupportedCapabilityError('events.center')`，过渡期继续使用 Webhook 触发器 |

---

## 2. 全局平台与 SDK 统一约定（对齐 `Workbench-OpenAPI.md`）

1. **路径前缀与平台发现元数据**：
   - 平台内部路由统一以 `/basilcraw/api` 为前缀（平台发现结果 `/basilcraw/api/application/catalog` 会去掉该前缀，由 SDK 按网关地址拼接）。
   - 根据平台 `src/admin/applications/application-sdk.service.ts` 筛选规则：**任何要被 SDK 发现和调用的平台接口，必须在 Swagger/OpenAPI 上显式声明 `x-workbench-identity` 与非空的 `x-workbench-required-scopes`**，仅声明 Bearer 无法被发现。
2. **调用身份模式（Identity Modes）**：
   - `application`：应用身份（`POST /basilcraw/api/application/token` + `client_credentials`）。
   - `user_delegated`：在线用户委托（网关签名或用户委托令牌）。
   - `offline_user_delegated` *(CAP-04 新增)*：定时任务 / Webhook / Conductor Worker 持长期委托 `grantId` 换取短期用户委托令牌。
3. **统一响应信封与错误码映射**（APP 侧 `platform-error.ts` 严格依赖 HTTP 状态码区分可重试性）：

| HTTP 状态码 | 平台 / SDK 语义（`WorkbenchError.code`） | APP 侧分类 | 是否可重试 | APP / Conductor 行为 |
| --- | --- | --- | --- | --- |
| `400` / `404` / `405` / `409` / `422` | 参数非法 / 不存在 / 状态冲突 / 契约不匹配 | `CONTRACT_MISMATCH` | **否** | Worker 立即回写 `FAILED_WITH_TERMINAL_ERROR`，不重试 |
| `401` | `invalid_token`（令牌无效或过期） | `AUTH_EXPIRED` | **否** | 引导重新登录或刷新委托 |
| `403` | `insufficient_scope` / `consent_required` / `identity_not_allowed` | `APP_UNAUTHORIZED` / `USER_FORBIDDEN` | **否** | 提示管理员开通 Scope 或联系授权 |
| `429` | `rate_limited`（建议附带 `Retry-After` 头） | `RATE_LIMITED` | **是** | Conductor 指数退避重试 |
| `408` / `504` | `timeout` | `TIMEOUT` | **是** | Conductor 指数退避重试 |
| `501` | `unsupported_feature` | `CAPABILITY_UNSUPPORTED` | **否** | 提示平台能力未开放 |
| `500` / `502` / `503` | `http_error` | `UPSTREAM_ERROR` | **是** | Conductor 指数退避重试 |

4. **幂等性契约（Idempotency）**：
   - 写接口（**CAP-02**、**CAP-06**、**CAP-07**）支持请求头 `Idempotency-Key`（1～128 字符）。平台需在 **至少 24 小时** 内按 `(appId, endpoint, Idempotency-Key)` 去重：同参数重放返回首次成功结果（禁止重复产生副作用）；同键不同参数返回 `409 Conflict`。
5. **分页与限流**：列表接口统一使用 `cursor` + `limit`（默认 `20`，最大 `100`），返回 `{ items, nextCursor, hasMore }`；触发限流返回 `429` 与 `Retry-After`。

---

## 3. 平台能力与 SDK 详细规格

---

### CAP-01 `[P0]` Agent 目录查询（Workflow 需要）

#### 1. 业务场景与平台现状参考
- **调用方**：Workflow 编辑器 `AgentSelector` -> APP `GET /api/agents` -> Workbench 平台。
- **平台现状**：`Workbench-OpenAPI.md` 已有 `ClientManagedAgent`（`GET /basilcraw/api/client/managed-agents`、`/agents`、`/{id}`，`oauthBearer`），但尚未声明 `x-workbench-identity` 与 `x-workbench-required-scopes`，也未纳入 SDK。

#### 2. 建议 HTTP API 契约
- **列表**：`GET /basilcraw/api/application/v1/agents`（或开放 `/basilcraw/api/client/managed-agents/agents`）
  - Metadata：`x-workbench-identity: ["user_delegated", "application"]`，`x-workbench-required-scopes: ["agents.read"]`
  - Query：`keyword?: string`、`status?: 'active' | 'all'`（默认 `active`）、`cursor?: string`、`limit?: number`
- **详情**：`GET /basilcraw/api/application/v1/agents/{agentCode}`（不存在返回 `404`，无权访问返回 `403`）

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "items": [
      {
        "agentCode": "finance-expense-auditor",
        "name": "报销单合规审核助手",
        "description": "核对发票金额、报销科目与差旅标准",
        "status": "active",
        "version": "1.4.0",
        "supportsConversation": true,
        "updatedAt": "2026-12-20T08:30:00.000Z"
      }
    ],
    "nextCursor": null,
    "hasMore": false
  }
}
```

##### (6) 提交挂起交互作答并恢复执行（P1 增强项，与 CAP-06 联动）
- **背景说明**：当 Agent 因缺失业务信息进入 `waiting_human`（`interactionRequired: true`）并通过 CAP-06 站内信卡片向用户收集选择或自定义输入后，若需在同一轮会话上下文中继续执行，需平台开放 A 通道交互回传接口。
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/interactions/{interactionId}`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Request Body**：`{ "selectedOption"?: string, "answers"?: Record<string, unknown>, "comment"?: string }`
- **Response `200 OK` / `202 Accepted`**：返回恢复后的 `{ runId, status: "streaming" | "queued" }`；若暂未开放该接口，Workflow 可用「`_blocked` 断点中止 + 站内信收集补充信息 + 从断点重跑该节点」作为轻量替代。

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface WorkbenchAgentSummary {
  agentCode: string;
  name: string;
  description?: string;
  status: 'active' | 'disabled' | 'archived';
  version?: string;
  supportsConversation?: boolean;
  updatedAt?: string;
}

export interface ListAgentsOptions {
  keyword?: string;
  status?: 'active' | 'all';
  cursor?: string;
  limit?: number;
}

listAgents(options?: ListAgentsOptions): Promise<{
  items: WorkbenchAgentSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}>;
getAgent(agentCode: string): Promise<WorkbenchAgentSummary | null>;
```

#### 4. 验收用例
1. 用户 A 与用户 B 调用 `listAgents` 仅返回各自有权使用的 `active` Agent；直接 `getAgent` 无权限 Agent 返回 `403`。
2. 缺 `agents.read` 返回 `403`，Token 过期返回 `401`。

---

### CAP-02 `[P0]` Agent 执行、结果恢复与运行可观测性（Workflow 需要）

> **分期说明**：执行发起与结果恢复为 **P0 核心**；Agent 运行实时/历史事件可观测性为 **P1 增强项**（直接复用平台已有 Redis Stream / `runtime-event-projector` / `runtime-sse-broker` 投影，不新增独立平台模块）。

#### 1. 业务场景、两层观测边界与平台现状核查
- **两层观测职责**：Conductor 负责工作流级状态（节点输入输出、耗时、重试次数）；Workbench Agent Runtime 负责 Agent 内部观测（当前阶段、工具调用、中间产物、内部异常），**仅在执行中心/调试面板点开对应 Agent 时按需展开，绝不将每次工具调用拆成 Conductor Task，也不展示逐 Token 思考流**。
- **平台源码核查现状（重要校准）**：
  - **已存在（A 通道 `/basilcraw/api/application/v1/agents/:agentCode`）**：`POST .../chat`（严格 DTO 仅接受 `message`、`conversationId`、UUID `requestId`、`modelId`、公网 HTTPS `attachments`；幂等键为请求体 `requestId`）、`GET .../conversations/:conversationId/runs/:runId`（返回 `answer`、`modelId`/`modelName`、`agentVersion`、`interactionRequired`、`runUsage`/`conversationUsage`）以及 `GET .../conversations/:conversationId/runs/:runId/stream`（真实 SSE，已推 `run.snapshot`、`message.delta`、`message.segment.completed`、`interaction.requested`、`run.completed`、`run.failed`、`run.cancelled` **7 类帧**；事件名在 JSON `data.type` 中，无 `event:` 行，终态可能与快照共用 SSE `id:`）。
  - **仅在内部 C 通道存在、A 通道被过滤**：`tool.started`、`tool.completed`、`tool.failed`（含 `toolCallId`、`toolExecutionId`、`toolKey`、`arguments`、`result`、`code`/`message`）以及 Chat 前端展示用的思考/分段富事件流在平台内部 `runtime-sse-broker` 已完整生成，仅在 `public-agent-http.ts` 的 `projectPublicEvent` 中被过滤。
  - **平台侧剩余精准缺口**：① **（可选体验增强）** 在 `projectPublicEvent` 中把 Chat 端（C 通道）完整前端信息流（`tool.started` / `tool.completed` / `tool.failed` 及思考/分段事件）放开给 A 通道（可默认放开或通过开关参数按需开启）；② 补充挂起交互作答接口 `submitInteraction`，支持 `waiting_human` 场景接收人工输入并恢复当前轮执行；③ 为 A 通道 `chat` 补充原生 `outputSchema` 结构化输出约束与 `context` 注入；④ 补充会话多轮查询 `conversations/:conversationId/turns`。

#### 2. 建议 HTTP API 契约

##### (1) 异步发起执行
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/chat`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Headers**：`Authorization: Bearer <token>`、`Idempotency-Key: <string>`
- **Request Body 字段**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `message` | `string` | 是 | 发送给 Agent 的核心指令 |
| `requestId` | `string` | 是 | 请求唯一标识，建议与 `Idempotency-Key` 一致 |
| `conversationId` | `string` | 否 | 传入已有会话 ID 以复用上下文（`session='run'` 模式） |
| `context` | `Record<string, unknown>` | 否 | 上游节点结构化上下文注入（原生传给 Agent，不硬拼进 `message`） |
| `outputSchema` | `Record<string, unknown>` | 否 | JSON Schema 结构化输出约束，平台据此校验并生成 `structuredOutput` |
| `artifactRefs` | `Array<{ outputId: string; alias?: string; accessMode?: 'read' }>` | 否 | 引用上游 Agent 生成的产物（见 **CAP-03**），平台校验权限后跨会话只读挂载 |
| `attachments` | `Array<{ fileId: string; name?: string }>` | 否 | 外部上传文件附件标识 |

- **Request Body 示例**：
```json
{
  "message": "请结合上游提取的报销明细和附件发票，给出最终审核结论",
  "requestId": "wf-123:agent_2:0",
  "context": { "applicant": "张三", "totalAmount": 1280 },
  "outputSchema": {
    "type": "object",
    "required": ["approved", "reason"],
    "properties": {
      "approved": { "type": "boolean" },
      "reason": { "type": "string" }
    }
  },
  "artifactRefs": [{ "outputId": "out_01J...", "alias": "expense_items.xlsx", "accessMode": "read" }],
  "attachments": [{ "fileId": "file_01J...", "name": "invoice.pdf" }]
}
```
- **Response `200 OK` / `202 Accepted`（对齐 A 通道真实返回值）**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "conversationId": "c987afb2-28c0-4af5-bca9-e12519204fdb",
    "turnId": "turn_01J...",
    "runId": "9001",
    "status": "queued",
    "resultUrl": "/basilcraw/api/application/v1/agents/{agentCode}/conversations/c987afb2-28c0-4af5-bca9-e12519204fdb/runs/9001",
    "streamUrl": "/basilcraw/api/application/v1/agents/{agentCode}/conversations/c987afb2-28c0-4af5-bca9-e12519204fdb/runs/9001/stream"
  }
}
```

##### (2) 查询执行结果
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}`（即 `chat` 返回的 `resultUrl`）
- **Response `200 OK`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "conversationId": "c987afb2-28c0-4af5-bca9-e12519204fdb",
    "turnId": "turn_01J...",
    "runId": "9001",
    "status": "completed",
    "answer": "{\"approved\":true,\"reason\":\"单据齐全\"}",
    "modelId": "701",
    "modelName": "gemini-pro",
    "agentVersion": "1.0.0",
    "structuredOutput": { "approved": true, "reason": "单据齐全" },
    "outputs": [
      {
        "outputId": "out_02K...",
        "type": "file",
        "name": "audit-report.pdf",
        "mimeType": "application/pdf",
        "size": 48291,
        "downloadUrl": "/basilcraw/api/application/v1/outputs/out_02K.../download"
      }
    ],
    "interactionRequired": false,
    "runUsage": { "inputTokens": "120", "outputTokens": "45", "totalTokens": "165", "partial": false },
    "errorCode": null,
    "errorMessage": null
  }
}
```

##### (3) 查询历史执行事件（P1 增强项，支持断线游标补偿）
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/runs/{runId}/events`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Query**：`cursor?: string`（传入上次已消费的 `cursor`，仅返回之后的新事件）、`limit?: number`（默认 `50`，最大 `200`）
- **Response `200 OK`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "items": [
      {
        "eventId": "evt_01J...",
        "runId": "run_01J...",
        "type": "tool.started",
        "timestamp": "2026-12-25T06:05:12.300Z",
        "cursor": "1735106712300-0",
        "summary": "正在执行数据计算",
        "tool": { "name": "python_sandbox", "displayName": "Python 执行工具" }
      }
    ],
    "nextCursor": "1735106712300-0",
    "hasMore": false
  }
}
```

##### (4) 订阅实时执行事件（P1 增强项，SSE · 可选透出 Chat 端前端信息流）
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/stream`（即 `chat` 返回的 `streamUrl`）
- **Query**：`cursor?: string`（断线重连先发 `run.snapshot`；事件名位于 JSON `data.type`，不写 SSE `event:` 行，禁止单按 SSE `id:` 去重以免吞掉与快照同 id 的终态；收到终态后需 `GET resultUrl` 核对最终 `answer` 与 `runUsage`）；可选 `includeRichEvents?: boolean`（透出 Chat 端 C 通道富事件流）
- **Response**：`Content-Type: text/event-stream`。A 通道目前已支持 `run.snapshot`、`message.delta`、`message.segment.completed`、`interaction.requested`、`run.completed`、`run.failed`、`run.cancelled`；**（可选增强）建议在 `projectPublicEvent` 把 Chat 端（C 通道）已有的完整前端信息流放开给 A 通道**（尤其是 `tool.started`、`tool.completed`、`tool.failed`，保留 `toolCallId`、`toolExecutionId`、`toolKey`、`arguments`、`result`、`code`/`message`，以及思考/分段展示事件），使 Workflow 执行详情页可复用与 Chat 端一致的展示体验：

| 事件 `type` | 含义 | 附带关键字段 |
| --- | --- | --- |
| `run.started` | Agent 开始执行 | `summary` |
| `run.progress` | 当前任务进度或阶段摘要 | `summary` |
| `tool.started` | 开始调用工具 | `tool: { name, displayName }` |
| `tool.completed` | 工具调用完成 | `tool: { name, displayName, durationMs }` |
| `tool.failed` | 工具调用失败 | `tool: { name, displayName }`, `error: { code, message }` |
| `artifact.created` | 中间或最终产物生成 | `artifact: { outputId, name, type, mimeType?, size? }` |
| `run.completed` | Agent 执行完成 | `summary`, `usage?` |
| `run.failed` | Agent 执行失败 | `error: { code, message }` |
| `run.cancelled` | Agent 执行取消 | `summary` |

##### (5) 查询会话多轮上下文与 Turn 关联（P1 增强项，Session Inspector）
- **背景说明**：在循环执行、审核退回与 Session 复用场景下，Workflow 执行中心采用「工作流执行拓扑 + 只读 Agent 会话观察器（Session Inspector）」形态。同一个 Agent 在同一 `conversationId` 下可能经历多轮执行，需支持按会话拉取连续多轮上下文，并按 `runId` / `turnId` 精确定位当前节点对应的轮次。
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/conversations/{conversationId}/turns`
- **Query**：`cursor?: string`、`limit?: number`、`sourceWorkflowRunId?: string`（可选，仅返回指定工作流运行产生的轮次）
- **权限要求**：按当前用户或委托身份鉴权，仅允许该会话所有者或明确授权主体读取，跨用户或跨租户访问返回 `403`。
- **Response `200`**：
  ```json
  {
    "conversationId": "conv_...",
    "items": [
      {
        "turnId": "turn_...",
        "conversationId": "conv_...",
        "turnIndex": 1,
        "runId": "run_...",
        "status": "completed",
        "sourceLabel": "工作流 · 数据采集节点",
        "inputMessage": "根据采集的业务数据生成本月经营分析报告...",
        "answer": "已完成本月经营分析报告...",
        "outputs": [],
        "createdAt": "2026-12-25T06:32:01Z",
        "completedAt": "2026-12-25T06:32:13Z"
      }
    ],
    "nextCursor": null,
    "hasMore": false
  }
  ```
- **Run 与 Turn 关联要求**：`POST /basilcraw/api/application/v1/agents/chat` 与 `GET /basilcraw/api/application/v1/agents/runs/{runId}` 返回体需明确带出 `conversationId` 与 `turnId`，便于 Workflow 记录 `NodeRun ↔ Session Turn` 映射。

##### (6) 提交挂起交互作答并恢复执行（P1 增强项，与 CAP-06 联动）
- **背景说明**：当 Agent 因缺失业务信息进入 `waiting_human`（`interactionRequired: true`）并通过 CAP-06 站内信卡片向用户收集选择或自定义输入后，若需在同一轮会话上下文中继续执行，需平台开放 A 通道交互回传接口。
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/interactions/{interactionId}`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Request Body**：`{ "selectedOption"?: string, "answers"?: Record<string, unknown>, "comment"?: string }`
- **Response `200 OK` / `202 Accepted`**：返回恢复后的 `{ runId, status: "streaming" | "queued" }`；若暂未开放该接口，Workflow 可用「`_blocked` 断点中止 + 站内信收集补充信息 + 从断点重跑该节点」作为轻量替代。

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface AgentArtifactRef {
  outputId: string;
  alias?: string;
  accessMode?: 'read';
}

export interface AgentAttachmentRef {
  fileId: string;
  name?: string;
}

export interface AgentOutputSummary {
  outputId: string;
  type: 'file' | 'json' | 'text';
  name: string;
  mimeType?: string;
  size?: number;
  downloadUrl?: string;
}

export interface InvokeAgentRequest {
  agentCode: string;
  message: string;
  conversationId?: string;
  context?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  artifactRefs?: AgentArtifactRef[];
  attachments?: AgentAttachmentRef[];
  idempotencyKey: string;
}

export interface AgentRunResult {
  conversationId: string;
  turnId?: string;
  runId: string;
  status:
    | 'queued'
    | 'streaming'
    | 'recovering'
    | 'paused'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'waiting_human';
  answer?: string;
  structuredOutput?: Record<string, unknown> | null;
  outputs?: AgentOutputSummary[];
  interactionRequired?: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export type AgentRunEventType =
  | 'run.started'
  | 'run.progress'
  | 'tool.started'
  | 'tool.completed'
  | 'tool.failed'
  | 'artifact.created'
  | 'run.completed'
  | 'run.failed'
  | 'run.cancelled';

export interface AgentRunEvent {
  eventId: string;
  runId: string;
  type: AgentRunEventType;
  timestamp: string;
  cursor: string;
  summary?: string;
  tool?: { name: string; displayName?: string; durationMs?: number };
  artifact?: AgentOutputSummary;
  error?: { code: string; message: string };
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface AgentConversationTurn {
  turnId: string;
  conversationId: string;
  turnIndex: number;
  runId: string;
  status: AgentRunResult['status'];
  sourceLabel?: string;
  inputMessage: string;
  answer?: string;
  outputs?: AgentOutputSummary[];
  createdAt: string;
  completedAt?: string | null;
}

invokeAgent(request: InvokeAgentRequest): Promise<{
  conversationId: string;
  turnId?: string;
  runId: string;
  status: string;
  resultUrl: string;
}>;
getAgentRun(runIdOrResultUrl: string): Promise<AgentRunResult>;
listAgentRunEvents(
  runId: string,
  options?: { cursor?: string; limit?: number },
): Promise<{ items: AgentRunEvent[]; nextCursor: string | null; hasMore: boolean }>;
streamAgentRunEvents(
  runId: string,
  options?: { cursor?: string; signal?: AbortSignal },
): AsyncIterable<AgentRunEvent>;
listAgentSessionTurns(
  conversationId: string,
  options?: { cursor?: string; limit?: number; sourceWorkflowRunId?: string },
): Promise<{
  conversationId: string;
  items: AgentConversationTurn[];
  nextCursor: string | null;
  hasMore: boolean;
}>;
submitAgentInteraction?(
  input: {
    agentCode: string;
    conversationId: string;
    runId: string;
    interactionId: string;
    selectedOption?: string;
    answers?: Record<string, unknown>;
    comment?: string;
  },
): Promise<{ runId: string; status: string }>;
```

#### 4. 验收用例
1. 同 `Idempotency-Key` 重复调用 `chat`，仅触发一次 Agent 执行，返回相同 `runId`；同键不同 `message` 返回 `409`。
2. 传入 `outputSchema` 时，终态返回的 `structuredOutput` 严格满足 JSON Schema 约定。
3. **运行可观测性（P1）**：订阅 `streamAgentRunEvents` 可实时收到阶段、工具与产物事件；断线后携带 `cursor` 调用 `listAgentRunEvents` 或重连 SSE 可无遗漏补拉；无权查看该 `runId` 的用户返回 `403`。
4. **多轮会话观察（P1）**：同一 `conversationId` 经历多次调用后，调用 `listAgentSessionTurns` 可按 `turnIndex` 连续返回全部轮次并携带 `runId` 与 `turnId`，支持工作流节点精准定位；无权访问该会话的用户返回 `403`。

---

### CAP-03 `[P0]` Agent 上下文与产物传递（Workflow 需要）

#### 1. 业务场景与平台现状参考
- **业务诉求**：多 Agent 协同编排时，上游 Agent A（`session_A`）生成的文件型/结构化产物（如清洗后的 Excel、分析报告 PDF），以及 Studio Library 等平台资产文件，需要直接授权传递给下游独立 Agent B（`session_B`）只读访问，无需由 APP 下载再重传大文件。
- **平台现状（2026-12-28 实测校准）**：产物列表与下载接口（`listAgentRunOutputs` / `getOutput` / `downloadOutput`）**已交付并接入**；剩余核心缺口为 `invokeAgent` 侧缺少 `artifactRefs` 跨会话附件引用挂载能力（目前 A 通道 `chat` 仅支持公网 HTTPS `attachments`，无法直接挂载上游产物 `outputId` 或内部资产文件）。

#### 2. 建议 HTTP API 契约
- **查询指定 Run 的产物列表**：`GET /basilcraw/api/application/v1/agents/runs/{runId}/outputs`
  - Metadata：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.outputs.read"]`
- **查询单个产物详情 / 下载内容**：
  - `GET /basilcraw/api/application/v1/outputs/{outputId}`
  - `GET /basilcraw/api/application/v1/outputs/{outputId}/download`
  - 权限规则：越权访问他人未授权产物返回 `403`，不存在返回 `404`。

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "runId": "run_01J...",
    "conversationId": "conv_01J...",
    "items": [
      {
        "outputId": "out_01J...",
        "type": "file",
        "name": "expense_items.xlsx",
        "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "size": 24576,
        "createdAt": "2026-12-25T05:32:00.000Z"
      }
    ]
  }
}
```

##### (6) 提交挂起交互作答并恢复执行（P1 增强项，与 CAP-06 联动）
- **背景说明**：当 Agent 因缺失业务信息进入 `waiting_human`（`interactionRequired: true`）并通过 CAP-06 站内信卡片向用户收集选择或自定义输入后，若需在同一轮会话上下文中继续执行，需平台开放 A 通道交互回传接口。
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/interactions/{interactionId}`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Request Body**：`{ "selectedOption"?: string, "answers"?: Record<string, unknown>, "comment"?: string }`
- **Response `200 OK` / `202 Accepted`**：返回恢复后的 `{ runId, status: "streaming" | "queued" }`；若暂未开放该接口，Workflow 可用「`_blocked` 断点中止 + 站内信收集补充信息 + 从断点重跑该节点」作为轻量替代。

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface AgentOutputArtifact {
  outputId: string;
  runId: string;
  conversationId: string;
  type: 'file' | 'json' | 'text';
  name: string;
  mimeType?: string;
  size?: number;
  createdAt: string;
}

listAgentRunOutputs(runId: string): Promise<AgentOutputArtifact[]>;
getOutput(outputId: string): Promise<AgentOutputArtifact | null>;
downloadOutput(outputId: string): Promise<Response>;
```

#### 4. 验收用例
1. Agent A 在 `session_A` 生成 `out_01J...`，Workflow 仅传递 `artifactRefs: [{ outputId: "out_01J...", alias: "items.xlsx" }]` 调用独立的 Agent B（`session_B`），Agent B 成功读取并完成处理。
2. 用户 B 尝试引用属于用户 A 且未授权的 `outputId` 返回 `403`；不存在返回 `404`。

---

### CAP-04 `[P0]` 离线用户委托（Workflow 需要）

#### 1. 业务场景与平台现状参考
- **调用方**：定时触发器、Webhook 触发器及异步 Worker 在工作流创建者离线时代表其执行 Agent。
- **平台现状**：`Workbench-OpenAPI.md` 已有 `POST /basilcraw/api/client/application-authorizations`（短时一次性委托码）与 `POST /basilcraw/api/application/token`，但缺少长期可撤销的离线委托（`grantId`）。

#### 2. 建议 HTTP API 契约
- **创建离线委托**（在线用户本人确认）：`POST /basilcraw/api/client/application-delegations` -> `{ grantId, userId, scopes, resourceRef, expiresAt }`
- **后台换取短期委托 Token**（扩展现有 `POST /basilcraw/api/application/token`）：
  ```json
  {
    "grant_type": "urn:workbench:params:oauth:grant-type:offline-delegation",
    "client_id": "workbench-workflow",
    "client_secret": "<app_secret>",
    "grant_id": "dlg_01J...",
    "audience": "workbench",
    "scope": "agents.invoke"
  }
  ```
  委托已撤销、已过期或用户被停用时返回 `401`/`403`（`DELEGATION_REVOKED` / `DELEGATION_EXPIRED`）。
- **撤销离线委托**：`DELETE /basilcraw/api/client/application-delegations/{grantId}`

##### (6) 提交挂起交互作答并恢复执行（P1 增强项，与 CAP-06 联动）
- **背景说明**：当 Agent 因缺失业务信息进入 `waiting_human`（`interactionRequired: true`）并通过 CAP-06 站内信卡片向用户收集选择或自定义输入后，若需在同一轮会话上下文中继续执行，需平台开放 A 通道交互回传接口。
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/interactions/{interactionId}`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Request Body**：`{ "selectedOption"?: string, "answers"?: Record<string, unknown>, "comment"?: string }`
- **Response `200 OK` / `202 Accepted`**：返回恢复后的 `{ runId, status: "streaming" | "queued" }`；若暂未开放该接口，Workflow 可用「`_blocked` 断点中止 + 站内信收集补充信息 + 从断点重跑该节点」作为轻量替代。

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface OfflineDelegationGrant {
  grantId: string;
  userId: string;
  scopes: string[];
  resourceRef?: string;
  expiresAt?: string;
}

createOfflineDelegation(
  userContext: GatewayUserContext,
  input: { scopes: readonly string[]; resourceRef?: string; expiresInSeconds?: number },
): Promise<OfflineDelegationGrant>;
revokeOfflineDelegation(grantId: string): Promise<void>;
getDelegatedUserToken(input: {
  grantId: string;
  audience: string;
  scopes: readonly string[];
}): Promise<ApplicationToken>;
asDelegatedUser(grantId: string): GatewayCaller;
```

#### 4. 后台委托 Full-Access 免交互执行策略（2026-12-28 Staging 联调新增 P0 阻塞项）
- **实测现象**：在 `dev.workbench.aos.work` 上，以已批准离线委托 `asDelegatedUser(grantId)` 调用已安装 Agent（实测 `runId: 395861501673762816`）执行 `workbench_action_execute`（如 `studio.skill.list`）时，即使委托人已完成授权，后台执行仍返回 `requires_authorization`（若开启 `request_user_input` 则直接卡在 `interactionRequired: true` 挂起）。
- **核心产品规则（全自动免交互 / Full-Access）**：
  - 在离线委托 / 后台工作流执行模式下，**只要委托人已安装对应 App（且角色有权访问该 App），Agent 调用该 App 的 Action 时必须自动静默放行**，**不需要**提前在 Chat 单独触发授权，也**不允许**触发任何形式的运行时授权弹窗或二次确认。
  - 安全性边界由两层保证：① 用户在 Workflow 显式批准且可随时撤销的离线委托 `grantId`；② 严格限定在委托人本人已安装且有权访问的 App 范围内。
- **拦截与机器错误码规范**（仅拦真实缺失项，直接失败不挂起）：
  1. 委托人**未安装目标 App**（或角色无权访问）→ 立即返回明确错误码（如 `APP_NOT_INSTALLED` / `APP_FORBIDDEN`）；
  2. 委托人**未在 Explore 安装目标 Agent** → 返回明确错误码（如 `AGENT_NOT_INSTALLED`），替代当前易误导的模糊报错 `400 Agent or version not found.`；
  3. 离线委托已撤销/过期 → 返回 `DELEGATION_REVOKED` / `DELEGATION_EXPIRED`（`401` / `403`）。
- **契约细节记录**：实测 `createOfflineDelegation` 响应中 `expiresAt` 可能返回 `null`，SDK 与 APP 已按 `.nullable().optional()` 兼容。

#### 5. 验收用例
1. 后台使用 `asDelegatedUser(grantId)` 成功调用用户 A 有权使用的 Agent，调用无权 Agent 返回 `403`；未安装 Agent 返回 `AGENT_NOT_INSTALLED`。
2. 用户 A 已安装 Studio 与 OA App（即使从未在 Chat 中点过授权），后台通过 `asDelegatedUser` 调用 `studio.*` / `oa.*` 动作全程静默放行，不返回 `requires_authorization` 也不挂起 `interactionRequired`。
3. 撤销委托或停用用户后，换票立即失败（`401`/`403`）。

---

### CAP-05 `[P1]` Agent 执行取消（Workflow 需要）

#### 1. 业务场景与平台现状参考
- **平台现状（源码核查校准）**：P 通道（`POST /basilcraw/api/public/v1/agents/{agentId}/conversations/{conversationId}/runs/{runId}/cancel`）与 C 通道（`POST /basilcraw/api/client/chat/runs/{runId}/cancel`）**均已实现取消接口**并返回 `{ cancellationRequested: boolean }`；仅 **A 通道缺失对称路由**。Workflow `ExecutionsService.cancelRun` 已做好调用接入。

#### 2. 建议 HTTP API 契约与 SDK 签名
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/{agentCode}/conversations/{conversationId}/runs/{runId}/cancel`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **边界语义**：`runId` 不存在返回 `404`；活动态发起取消返回 `{ cancellationRequested: true }`；已处于终态（`completed`/`failed`/`cancelled`）幂等返回 `200` 且 `{ runId, status, cancellationRequested: false, alreadyTerminal: true }`。

```ts
cancelAgentRun(runId: string, reason?: string): Promise<{
  runId: string;
  status: string;
  alreadyTerminal: boolean;
}>;
```

---

### CAP-06 `[P1]` 统一站内消息与交互式待办能力（OA & Workflow 共同需要）

#### 1. 定位与职责边界（业务无关）
Workbench 为所有接入 APP 提供统一的**站内消息通知、交互式待办卡片及用户操作回调**能力。用户能够直接在 Workbench 的站内信或待办中心点击按钮完成业务操作，无需跳转至来源 APP：
- **平台负责**：消息与卡片渲染、状态标签展示、携带 `user_delegated` 真实用户身份的操作回调分发、原地更新卡片结果。**平台不耦合任何具体业务逻辑（不感知什么是采购审批、也不感知什么是工作流重试）。**
- **来源 APP 负责**：决定何时发消息、校验点击用户的业务权限、执行状态变更、幂等处理及返回卡片更新结果。

#### 2. 两个 APP 的典型使用场景

| 来源 APP | 消息形态 | 典型场景 | 卡片交互按钮示例 |
| --- | --- | --- | --- |
| **OA APP** | 交互待办卡片 + 普通通知 | 审批待办（采购申请审批）、审批结果通知、催办通知、撤回通知 | **「通过」「驳回」**（可带驳回意见输入框） |
| **Workflow APP** | 异常/人工确认交互卡片 + 按需通知 | 默认自动执行，**仅在需人工关注/干预时发送**：执行失败、Agent 异常、自动重试耗尽、工作流超时、离线授权失效、**阻塞/缺业务信息需人工补充确认**、按需开启的完成通知 | **「从断点继续」「终止」**；缺业务信息时支持**「选择项（下拉/单选/多按钮）+ 自定义输入」** |

```
[OA APP / Workflow APP]                          [Workbench 平台 & 站内信中心]
   │                                                       │
   │ 1. 发送通知或交互卡片                                  │
   │    POST /basilcraw/api/application/v1/notifications   │
   ├──────────────────────────────────────────────────────►│ 投递给 recipientUsers
   │                                                       │
   │ 2. 用户在站内信直接点击「通过」或「重试」                │
   │    POST {APP_BASE}/integration/notifications/actions  │
   │◄──────────────────────────────────────────────────────┤ 网关带用户身份(user_delegated)回调
   │    (APP 校验权限 -> 执行审批/重试 -> 返回 cardUpdate)   │
   │    200 { toast, cardUpdate }                          │
   ├──────────────────────────────────────────────────────►│ 卡片原地刷新终态并禁用按钮
   │                                                       │
   │ 3. 若用户直接在 APP 页面内完成了处理                     │
   │    PATCH /basilcraw/api/application/v1/notifications/{id}
   ├──────────────────────────────────────────────────────►│ 同步失效/更新平台卡片状态
```

#### 3. 建议 HTTP API 契约

##### (1) 平台侧：发送统一站内消息 / 交互卡片
- **Method & Path**：`POST /basilcraw/api/application/v1/notifications`
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["notifications.send"]`
- **Headers**：`Idempotency-Key: <string>`
- **Request Body 字段**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `kind` | `'notification' \| 'action_card'` | 是 | `notification` 为纯提醒/结果通知；`action_card` 为带交互按钮的待办卡片 |
| `recipientUsers` | `string[]` | 是 | 目标用户 `userId` 列表（单次上限 200；不依赖组织架构目录） |
| `title` | `string` | 是 | 标题（如 `采购申请审批` / `工作流执行异常`） |
| `content` | `string` | 是 | 正文摘要（如 `张三提交了一笔采购申请，请进行审核。`） |
| `badgeText` | `string` | 否 | 初始状态标签文案（如 `待审批` / `等待处理`） |
| `externalRef` | `string` | 否 | APP 侧业务关联键（如 `oa:approval:123` / `wf:run:456`），用于状态同步 |
| `actionUrl` | `string` | 否 | 可选跳转链接（如查看完整详情页，非必需） |
| `actions` | `NotificationAction[]` | `action_card` 时必填 | 交互按钮数组（`actionId`、`label`、`style`: `primary`\|`danger`\|`default`、`confirmText?`、`inputFields?`、`callbackPath`、`payload?`） |

- **示例 A（OA APP · 业务待办卡片）**：
```json
{
  "kind": "action_card",
  "recipientUsers": ["u_20001"],
  "title": "采购申请审批",
  "content": "张三提交了一笔采购申请，请进行审核。",
  "badgeText": "待审批",
  "externalRef": "oa:approval:apv_9981",
  "actions": [
    {
      "actionId": "approve",
      "label": "通过",
      "style": "primary",
      "callbackPath": "/integration/notifications/actions",
      "payload": { "instanceId": "apv_9981", "decision": "approved" }
    },
    {
      "actionId": "reject",
      "label": "驳回",
      "style": "danger",
      "inputFields": [{ "key": "comment", "label": "驳回原因", "type": "text", "required": true }],
      "callbackPath": "/integration/notifications/actions",
      "payload": { "instanceId": "apv_9981", "decision": "rejected" }
    }
  ]
}
```
- **示例 B（Workflow APP · 异常干预卡片）**：
```json
{
  "kind": "action_card",
  "recipientUsers": ["u_10086"],
  "title": "工作流执行异常",
  "content": "每日数据分析流程执行失败，Agent 调用超时。",
  "badgeText": "等待处理",
  "externalRef": "wf:run:0194a...",
  "actionUrl": "/executions?runId=0194a...",
  "actions": [
    {
      "actionId": "retry",
      "label": "重试",
      "style": "primary",
      "callbackPath": "/integration/notifications/actions",
      "payload": { "runId": "0194a...", "op": "retry" }
    },
    {
      "actionId": "terminate",
      "label": "终止",
      "style": "danger",
      "confirmText": "确认终止该工作流运行？",
      "callbackPath": "/integration/notifications/actions",
      "payload": { "runId": "0194a...", "op": "terminate" }
    }
  ]
}
```
- **Response `202 Accepted`**：`{ "code": 0, "message": "ok", "data": { "notificationId": "ntf_01J...", "acceptedAt": "..." } }`

##### (2) APP 侧：接收卡片按钮操作回调（平台网关发起）
- **Method & Path**：`POST /integration/notifications/actions`
- **APP OpenAPI 声明**：Scope `notifications.actions.handle`，身份模式 **`user_delegated`**（平台网关必须验签并传递**点击按钮的真实用户身份**）
- **Request Body**（平台发给来源 APP）：
```json
{
  "actionExecutionId": "act_01J...",
  "notificationId": "ntf_01J...",
  "actionId": "retry",
  "externalRef": "wf:run:0194a...",
  "actorUserId": "u_10086",
  "payload": { "runId": "0194a...", "op": "retry" },
  "formValues": {}
}
```
- **Response `200 OK`**（来源 APP 返回给平台，平台据此原地刷新卡片）：
```json
{
  "accepted": true,
  "toast": "已触发重试",
  "cardUpdate": {
    "cardStatus": "completed",
    "badgeText": "已重试",
    "summaryText": "已重试 · 李四 · 2026-12-25 13:55",
    "disableActions": true
  }
}
```

##### (3) 平台侧：APP 主动更新 / 失效卡片状态
- **Method & Path**：`PATCH /basilcraw/api/application/v1/notifications/{notificationId}`
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["notifications.send"]`
- **Request Body**：`{ "cardStatus": "completed" | "expired", "badgeText"?: string, "summaryText"?: string, "disableActions": true }`

#### 4. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface NotificationActionDefinition {
  actionId: string;
  label: string;
  style?: 'primary' | 'danger' | 'default';
  confirmText?: string;
  inputFields?: Array<{
    key: string;
    label: string;
    type: 'text' | 'textarea' | 'select' | 'radio';
    required?: boolean;
    placeholder?: string;
    options?: Array<{ label: string; value: string }>;
  }>;
  callbackPath: string;
  payload?: Record<string, unknown>;
}

export interface SendInboxNotificationInput {
  kind: 'notification' | 'action_card';
  recipientUsers: string[];
  title: string;
  content: string;
  badgeText?: string;
  externalRef?: string;
  actionUrl?: string;
  actions?: NotificationActionDefinition[];
  idempotencyKey?: string;
}

export interface NotificationCardUpdate {
  cardStatus: 'pending' | 'completed' | 'expired';
  badgeText?: string;
  summaryText?: string;
  disableActions?: boolean;
}

export interface NotificationActionCallback {
  actionExecutionId: string;
  notificationId: string;
  actionId: string;
  externalRef?: string;
  actorUserId: string;
  payload?: Record<string, unknown>;
  formValues?: Record<string, string>;
}

export interface NotificationActionResult {
  accepted: boolean;
  toast?: string;
  cardUpdate?: NotificationCardUpdate;
}

sendInboxNotification(input: SendInboxNotificationInput): Promise<{ notificationId: string; acceptedAt: string }>;
updateInboxNotification(notificationId: string, update: NotificationCardUpdate): Promise<void>;

receiveNotificationAction(
  client: WorkbenchClient,
  headers: Parameters<WorkbenchClient['verifyGatewayRequest']>[0],
  method: string,
  body: unknown,
  handler: (action: NotificationActionCallback, actor: Actor) => Promise<NotificationActionResult>,
): Promise<NotificationActionResult>;
```

#### 5. 验收用例
1. **OA 审批闭环**：OA 推送待办卡片后，审批人在站内信直接点击「通过」，OA 校验身份并完成审批、返回 `cardUpdate`，站内信卡片原地变为「已通过」且禁用按钮。
2. **Workflow 异常恢复闭环**：工作流失败后推送异常卡片，创建者在站内信点击「重试」，Workflow APP 校验归属权限并触发 `retryWorkflow`，卡片原地刷新为「已重试」。
3. **防重复与越权拦截**：连点按钮凭 `actionExecutionId` 幂等处理；无权用户点击返回 `403`；在 APP 页面内直接处理后，调用 `updateInboxNotification` 使平台卡片立即失效。

---

### CAP-07 `[P2]` 统一事件中心（OA & Workflow 共同需要）

#### 1. 业务场景与两类事件来源
- **平台现状**：`Workbench-OpenAPI.md` 第 2 节明确指出，当前平台后端**尚未建立供第三方应用统一注册、订阅和管理业务事件的模块**。
- **核心目标**：建立统一的 **Workbench Event Center**，同时支持两类事件来源；任何接入 Workbench 且获得相应权限的 APP，既可以**开放自身的业务事件**，也可以**订阅平台或其他 APP 开放的业务事件**：

| 事件来源 | `sourceApp` 示例 | 典型事件示例（`eventType`） |
| --- | --- | --- |
| **Workbench 主平台** | `workbench` | `workbench.agent.run.completed`（Agent 执行完成）、`workbench.user.created`（用户创建）、`workbench.file.uploaded`（文件上传） |
| **接入 Workbench 的 APP** | `oa-approval` / `erp` / `crm` / `workbench-workflow` | `oa.approval.approved`（OA 审批通过）、`erp.order.created`（ERP 订单创建）、`crm.customer.updated`（CRM 客户变更） |

#### 2. 预期架构

```mermaid
flowchart LR
  P["Workbench 主平台"] --> EC
  OA["OA 审批 APP"] --> EC
  OTHER_PUB["其他业务 APP"] --> EC

  subgraph EC["Workbench Event Center"]
    direction TB
    R["事件注册 & Schema 校验"]
    C["事件目录 & 权限控制"]
    S["订阅管理 & 事件路由"]
    D["可靠投递 (退避重试 / 死信)"]
  end

  EC -->|"按订阅关系网关签名分发"| WF["Workflow APP\n(自动触发工作流)"]
  EC -->|"按订阅关系网关签名分发"| OTHER_SUB["其他订阅 APP"]
```

#### 3. 建议 HTTP API 契约与 SDK 签名
- **事件注册**（`PUT /basilcraw/api/application/v1/events/schemas`，Scope `events.register`）
- **发布事件**（`POST /basilcraw/api/application/v1/events/publish`，Scope `events.publish`，带 `Idempotency-Key`，校验仅允许发布本 APP 名下事件）
- **目录与订阅**（`GET /basilcraw/api/application/v1/events/catalog`，Scope `events.catalog.read`；`POST/GET/DELETE /basilcraw/api/application/v1/events/subscriptions`，Scope `events.subscribe`）
- **回调接收**（`POST /integration/events`，APP 声明 Scope `events.receive`，身份 `application`，至少一次投递 + `eventId` 幂等去重）

```ts
export interface EventSchemaDefinition {
  eventType: string;
  version: string;
  name: string;
  description?: string;
  visibility?: 'private' | 'authorized_apps' | 'public';
  payloadSchema?: Record<string, unknown>;
}

export interface PublishEventInput {
  eventType: string;
  eventVersion?: string;
  occurredAt?: string;
  subject?: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

export interface EventCatalogItem {
  sourceApp: string;
  eventType: string;
  version: string;
  name: string;
  description?: string;
  payloadSchema?: Record<string, unknown>;
}

export interface PlatformEventSubscription {
  subscriptionId: string;
  sourceApp: string;
  eventType: string;
  active: boolean;
  callbackPath: string;
  createdAt?: string;
}

export interface PlatformEventDelivery {
  eventId: string;
  subscriptionId: string;
  sourceApp: string;
  eventType: string;
  eventVersion: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

registerEventSchemas(events: EventSchemaDefinition[]): Promise<void>;
publishEvent(input: PublishEventInput): Promise<{ eventId: string; acceptedAt: string }>;
listEventCatalog(options?: {
  sourceApp?: string;
  keyword?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ items: EventCatalogItem[]; nextCursor: string | null; hasMore: boolean }>;
subscribeEvent(input: {
  sourceApp: string;
  eventType: string;
  callbackPath: string;
  filter?: Record<string, unknown>;
}): Promise<PlatformEventSubscription>;
unsubscribeEvent(subscriptionId: string): Promise<void>;
receivePlatformEvent(
  client: WorkbenchClient,
  headers: Parameters<WorkbenchClient['verifyGatewayRequest']>[0],
  method: string,
  body: unknown,
  handler: (event: PlatformEventDelivery) => Promise<void>,
): Promise<void>;
```

#### 4. 验收用例
1. OA 注册并发布 `oa.approval.approved`，Workflow 订阅后自动触发后续工作流；未授权订阅或越权发布他人 APP 事件返回 `403`。
2. 投递失败按指数退避重试；同一 `eventId` 重复推送时订阅方幂等签收不重复触发。

---

## 4. 分期交付与联调验收顺序

1. **第一阶段（P0 核心闭环）**：交付 **CAP-01（Agent 目录）**、**CAP-02（Agent 执行与结果恢复）**、**CAP-03（Agent 上下文与产物传递）**、**CAP-04（离线用户委托）**，打通 Workflow 自动编排与多独立 Agent 产物协同。
2. **第二阶段（P1 统一交互待办、运行取消与可观测性增强）**：交付 **CAP-05（Agent 取消）**、**CAP-06（统一站内消息与交互式待办能力）** 及 **CAP-02 可观测性增强（`listAgentRunEvents` / `streamAgentRunEvents`）**，满足 OA 审批待办卡片、Workflow 异常干预卡片与执行中心 Agent 节点过程追踪。
3. **第三阶段（P2 事件生态）**：交付 **CAP-07（统一事件中心）**，打通主平台与 OA / ERP / CRM / Workflow 的跨 APP 事件联动。

> **2026-12-28 Staging 联调后剩余增量排期**：第一、二阶段基础能力均已接入并实测打通，当前剩余增量（含 P0 阻塞项「离线委托 Full-Access 免交互放行」、CAP-03 附件引用、CAP-06 人工确认增强与 CAP-02 可选透出 C 通道富事件流）已独立汇总于 [Workbench平台下一批接口缺口清单-20261228.md](./Workbench平台下一批接口缺口清单-20261228.md)，建议按 **GAP-01 → GAP-02 → GAP-03 → GAP-04** 顺序推进。
