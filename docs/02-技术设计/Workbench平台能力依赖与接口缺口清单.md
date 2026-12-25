# Workbench 平台能力依赖与 SDK 扩展需求规格书

> **面向读者**：Workbench 平台后端研发、OpenAPI 网关研发、`@basilos-ai/workbench-sdk` 维护者  
> **参考基线**：
> - 官方 SDK：`@basilos-ai/workbench-sdk@0.1.0-beta.7`
> - 平台接口基线：`Workbench-OpenAPI.md`（OpenAPI 3.0.0，`/basilcraw/api/...` 前缀，413 条路径，基线 `e6d3e7ea5`）
> - Workflow APP 适配端口：[`workbench.port.ts`](../../apps/backend/src/integrations/workbench/workbench.port.ts) · 异常分类 [`platform-error.ts`](../../apps/backend/src/integrations/workbench/platform-error.ts)  
> **文档范围**：仅覆盖当前**尚未开放或尚未纳入官方 SDK** 的 7 项平台依赖能力（已接入的 SSO/网关鉴权、官方用户同步 `PUT /integration/users/{workbenchUserId}`、应用 Token 管理、OpenAPI Scope 声明不在此重复）。当前 Workflow APP 侧对下列未开放能力均已建立强类型契约并显式抛出 `UnsupportedCapabilityError`（HTTP `501 CAPABILITY_UNSUPPORTED`），待平台与 SDK 交付后即可切换上线。

---

## 1. 缺口能力总览与排期优先级

| 编号 | 优先级 | 能力名称 | 平台现有接口参考（`Workbench-OpenAPI.md`） | 平台后端开发工作 | SDK 扩展工作 | APP 侧当前占位与接入点 |
| --- | --- | --- | --- | --- | --- | --- |
| **CAP-01** | **P0** | **Agent 目录查询（列表与详情）** | 已有 `GET /basilcraw/api/client/managed-agents`、`/agents`、`/{id}`（`oauthBearer`） | 开放面向应用发现的 Agent 列表与详情接口，补齐 `x-workbench-identity` 与 `agents.read` Scope，按用户权限过滤 | 新增 `listAgents` / `getAgent` 方法与 `agents.read` Scope | `GET /api/agents` -> `WorkbenchPort.listAgents()` / `getAgent()`（当前抛 `501`） |
| **CAP-02** | **P0** | **Agent 执行与结果恢复增强（入口 A 契约化）** | 已有 `public/v1/agents/{agentId}/chat`、`client/chat/runs/{runId}` 及入口 A `/application/v1/agents/{agentCode}/chat` | 固化入口 A `x-workbench-identity` 与 `agents.invoke`、保障 `Idempotency-Key` 强幂等、支持用户委托身份、原生 `context` / `outputSchema` / `artifactRefs` / `attachments` 入参及 `structuredOutput` / `outputs` 返回 | 将入口 A 正式封装为 `invokeAgent` / `getAgentRun` 一等方法并支持上述结构化参数 | `WorkbenchPlatformAdapter.executeAgent` / `getExecution`（已持久化 `agent_executions`） |
| **CAP-03** | **P0** | **离线用户委托（后台授权）** | 已有 `POST /basilcraw/api/client/application-authorizations`（短时一次性委托码）与 `/application/token` | 扩展长期可撤销的离线委托授权记录及 `POST /basilcraw/api/application/token` 换票协议 | 新增委托创建/撤销及 `asDelegatedUser` / 换票方法 | `WorkbenchPlatformPort.requestOfflineDelegation`（当前抛 `501`） |
| **CAP-04** | **P1** | **Agent 执行取消** | 已有 `POST /client/chat/runs/{runId}/cancel` 与 `POST /public/v1/.../runs/{runId}/cancel` | 为入口 A 补齐 `POST /basilcraw/api/application/v1/agents/runs/{runId}/cancel` 及幂等终态语义 | 新增 `cancelAgentRun(runId)` 方法与 Scope | `WorkbenchPort.cancelExecution`（已在 `ExecutionsService.cancelRun` 接入调用，当前捕获 `501`） |
| **CAP-05** | **P1** | **组织架构：用户与角色目录** | 仅有管理端 `GET /users`、`/roles`、`/departments`（`WORKBENCH_JSESSIONID`） | 新增最小化只读目录投影接口，避免直接暴露高权限管理接口 | 新增 `listDirectoryUsers` / `listDirectoryRoles` | `WorkbenchPlatformPort.listDirectoryUsers` / `listDirectoryRoles`（当前抛 `501`） |
| **CAP-06** | **P1** | **交互式站内信 / 待办卡片（含直接审批/重试回调）** | 仅有用户读取侧 `GET /basilcraw/api/client/notifications`（列表/未读/已读） | 新增发送与更新可交互待办卡片接口；支持用户在站内信/待办中心直接点击「通过」「驳回」「重试」，由网关带用户身份回调 APP 并原地更新卡片 | 新增 `sendInboxNotification`、`updateInboxNotification` 与回调验签 `receiveNotificationAction` | `WorkbenchPlatformPort.sendInboxNotification`（当前抛 `501`）；APP 侧需新增动作回调端点 |
| **CAP-07** | **P2** | **平台事件中心（双向发布与订阅分发）** | 当前无统一业务事件目录与订阅 CRUD（见 `Workbench-OpenAPI.md` 第 2 节） | 建设 Workbench Event Center：支持**主平台**与**接入 APP**双源事件注册、目录发现、权限控制、订阅管理、事件路由与可靠投递 | 新增事件注册/发布（`registerEventSchemas`/`publishEvent`）与目录订阅/验签（`listEventCatalog`/`subscribeEvent`/`receivePlatformEvent`） | `WorkbenchPlatformPort.subscribePlatformEvent`（当前抛 `501`） |
| **CAP-08** | **P0** | **Agent 产物查询、资源引用与跨会话授权访问** | 已有用户读取侧 `GET /basilcraw/api/client/task-outputs/...` 与 `POST /client/chat/attachments/upload` | 开放应用/委托态产物列表/详情/下载接口，支持将上游会话生成的 `outputId` 跨会话只读挂载到下游独立 Agent 执行上下文 | 新增 `listAgentRunOutputs` / `getOutput` / `downloadOutput`，并在 `invokeAgent` 支持 `artifactRefs` | 当前仅能通过 `message` 文本传递上游变量，尚无跨会话产物授权挂载 |

---

## 2. 全局平台与 SDK 统一约定（对齐 `Workbench-OpenAPI.md`）

1. **路径前缀与平台发现元数据**：
   - 平台内部路由统一以 `/basilcraw/api` 为前缀（平台发现结果 `/basilcraw/api/application/catalog` 会去掉该前缀，由 SDK 按网关地址拼接）。
   - 根据平台 `src/admin/applications/application-sdk.service.ts` 筛选规则：**任何要被 SDK 发现和调用的平台接口，必须在 Swagger/OpenAPI 上显式声明 `x-workbench-identity` 与非空的 `x-workbench-required-scopes`**，仅声明 Bearer 无法被发现。
2. **调用身份模式（Identity Modes）**：
   - `application`：应用身份（`POST /basilcraw/api/application/token` + `client_credentials`）。
   - `user_delegated`：在线用户委托（网关签名或用户委托令牌）。
   - `offline_user_delegated` *(CAP-03 新增)*：定时任务 / Webhook / Conductor Worker 持长期委托 `grantId` 换取短期用户委托令牌。
3. **统一响应信封与错误码映射**（Workflow APP `platform-error.ts` 严格依赖 HTTP 状态码区分可重试性）：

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

### CAP-01 `[P0]` Agent 目录查询（列表与详情）

#### 1. 业务场景与平台现状参考
- **调用方**：Workflow 编辑器 `AgentSelector` -> APP `GET /api/agents` -> Workbench 平台。
- **平台现状**：`Workbench-OpenAPI.md` 中已有 `ClientManagedAgent` 模块：
  - `GET /basilcraw/api/client/managed-agents`（`oauthBearer`）
  - `GET /basilcraw/api/client/managed-agents/agents`（`oauthBearer`）
  - `GET /basilcraw/api/client/managed-agents/{id}`（`oauthBearer`）
  但上述接口未声明 `x-workbench-identity` 与 `x-workbench-required-scopes`，且未进入 `@basilos-ai/workbench-sdk`。

#### 2. 职责拆分
- **平台后端**：可直接在上述 `ClientManagedAgent` 能力或新增 `/basilcraw/api/application/v1/agents` 门面接口上声明 `x-workbench-identity: ["user_delegated", "application"]` 与 `x-workbench-required-scopes: ["agents.read"]`，并按当前用户可见范围过滤。
- **SDK**：提供 `listAgents` 与 `getAgent`。
- **APP 现状**：已实现 `GET /api/agents`，当前抛 `501 CAPABILITY_UNSUPPORTED`，前端已有完整 5 态交互。

#### 3. 建议 HTTP API 契约

##### (1) 查询 Agent 列表
- **Method & Path**：`GET /basilcraw/api/application/v1/agents`（或对齐开放 `/basilcraw/api/client/managed-agents/agents`）
- **Metadata**：`x-workbench-identity: ["user_delegated", "application"]`，`x-workbench-required-scopes: ["agents.read"]`
- **Query**：`keyword?: string`、`status?: 'active' | 'all'`（默认 `active`）、`cursor?: string`、`limit?: number`
- **Response `200 OK`**：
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
        "updatedAt": "2026-12-20T08:30:00.000Z"
      }
    ],
    "nextCursor": "eyJpZCI6IjEyMyJ9",
    "hasMore": true
  }
}
```

##### (2) 查询单个 Agent 详情
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/{agentCode}`
- **Response `200 OK`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "agentCode": "finance-expense-auditor",
    "name": "报销单合规审核助手",
    "description": "核对发票金额、报销科目与差旅标准",
    "status": "active",
    "version": "1.4.0",
    "supportsConversation": true,
    "updatedAt": "2026-12-20T08:30:00.000Z"
  }
}
```
- 不存在返回 `404`；当前用户无权访问返回 `403`。

#### 4. 建议 `@basilos-ai/workbench-sdk` 接口签名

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

export interface ListAgentsResult {
  items: WorkbenchAgentSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}

listAgents(options?: ListAgentsOptions): Promise<ListAgentsResult>;
getAgent(agentCode: string): Promise<WorkbenchAgentSummary | null>;
```

#### 5. 验收用例
1. 用户 A 与用户 B 调用 `listAgents` 仅返回各自有权使用的 `active` Agent；直接 `getAgent` 无权限 Agent 返回 `403`。
2. `keyword` 与 `cursor` 分页准确；缺 `agents.read` 返回 `403`，Token 过期返回 `401`。

---

### CAP-02 `[P0]` Agent 执行与结果恢复增强（入口 A 契约化）

#### 1. 业务场景与平台现状参考
- **调用方**：Conductor Worker 执行 `workbench_agent` 与 `workbench_supervisor` 任务节点。
- **平台现状**：`Workbench-OpenAPI.md` 中已有 `Public agent chat`（API Key 体系）、`clientChat`（Cookie/Bearer 体系）以及入口 A（`POST /basilcraw/api/application/v1/agents/{agentCode}/chat` + `GET resultUrl`，当前未纳入 Swagger/SDK）。
- **核心诉求**：
  1. 将入口 A 正式纳入平台 OpenAPI（声明 `agents.invoke` Scope）与官方 SDK；
  2. 平台明确保证 `Idempotency-Key` / `requestId` 的服务端强幂等去重；
  3. 配合 **CAP-03** 支持按工作流创建者用户委托身份执行 Agent；
  4. **原生支持结构化上下文、Output Schema 约束、附件与跨会话产物引用输入**（取代 APP 在 `message` 中拼接 Prompt 的兜底做法），并在终态返回 `structuredOutput` 与 `outputs[]`。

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
| `conversationId` | `string` | 否 | 传入已有会话 ID 以复用上下文（Workflow `session='run'` 模式） |
| `context` | `Record<string, unknown>` | 否 | 上游节点结构化变量注入（平台原生作为结构化上下文提供给 Agent，而非硬拼进 `message`） |
| `outputSchema` | `Record<string, unknown>` | 否 | JSON Schema 结构化输出约束，平台/模型据此校验并生成 `structuredOutput` |
| `artifactRefs` | `Array<{ outputId: string; alias?: string; accessMode?: 'read' }>` | 否 | 引用上游 Agent 运行生成的产物（见 **CAP-08**），平台校验权限后跨会话只读挂载至本次运行 |
| `attachments` | `Array<{ fileId: string; name?: string }>` | 否 | 外部上传文件附件（关联平台文件上传/对象存储标识） |

- **Request Body 示例**：
```json
{
  "message": "请结合上游提取的报销明细和附件发票，给出最终审核结论",
  "requestId": "wf-123:agent_2:0",
  "context": {
    "applicant": "张三",
    "totalAmount": 1280
  },
  "outputSchema": {
    "type": "object",
    "required": ["approved", "reason"],
    "properties": {
      "approved": { "type": "boolean" },
      "reason": { "type": "string" }
    }
  },
  "artifactRefs": [
    { "outputId": "out_01J...", "alias": "expense_items.xlsx", "accessMode": "read" }
  ],
  "attachments": [
    { "fileId": "file_01J...", "name": "invoice.pdf" }
  ]
}
```
- **Response `200 OK` / `202 Accepted`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "conversationId": "conv_01J...",
    "runId": "run_01J...",
    "status": "queued",
    "resultUrl": "/basilcraw/api/application/v1/agents/runs/run_01J..."
  }
}
```

##### (2) 查询执行结果
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/runs/{runId}`（与 `resultUrl` 一致）
- **Response `200 OK`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "conversationId": "conv_01J...",
    "runId": "run_01J...",
    "status": "completed",
    "answer": "{\"approved\":true,\"reason\":\"单据齐全\"}",
    "structuredOutput": {
      "approved": true,
      "reason": "单据齐全"
    },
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
    "errorCode": null,
    "errorMessage": null
  }
}
```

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

export interface InvokeAgentAccepted {
  conversationId: string;
  runId: string;
  status: 'queued' | 'streaming' | 'recovering' | 'paused' | 'completed';
  resultUrl: string;
}

export interface AgentRunResult {
  conversationId: string;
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

invokeAgent(request: InvokeAgentRequest): Promise<InvokeAgentAccepted>;
getAgentRun(runIdOrResultUrl: string): Promise<AgentRunResult>;
```

#### 4. 验收用例
1. 同 `Idempotency-Key` 重复调用 `chat`，仅触发一次 Agent 执行，返回相同 `runId`；同键不同 `message` 返回 `409`。
2. 轮询 `getAgentRun` 完整覆盖进行中状态与 `completed`/`failed`/`cancelled`/`waiting_human` 终态。

---

### CAP-03 `[P0]` 离线用户委托（后台授权）

#### 1. 业务场景与平台现状参考
- **调用方**：定时触发器、Webhook 触发器及异步 Conductor Worker 在工作流创建者离线时代表其执行 Agent。
- **平台现状**：`Workbench-OpenAPI.md` 已有：
  - `POST /basilcraw/api/client/application-authorizations`（用户确认后创建**短时一次性委托码**）
  - `POST /basilcraw/api/application/token`（支持用一次性委托码或网关上下文换取用户委托 Token）
  但尚不支持**长期可撤销的后台离线委托**（`grantId`）。

#### 2. 建议 HTTP API 契约（沿用现有 `/client/...` 与 `/application/token` 体系）

##### (1) 创建离线委托授权（在线用户确认）
- **Method & Path**：`POST /basilcraw/api/client/application-delegations`
- **Authorization**：`WORKBENCH_JSESSIONID` / `user_delegated`（仅限本人确认）
- **Request Body**：
```json
{
  "applicationId": "workbench-workflow",
  "scopes": ["agents.invoke"],
  "resourceRef": "workflow:8f9c2b1a-...",
  "expiresInSeconds": 2592000
}
```
- **Response `201 Created`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "grantId": "dlg_01J...",
    "userId": "u_10086",
    "scopes": ["agents.invoke"],
    "resourceRef": "workflow:8f9c2b1a-...",
    "expiresAt": "2027-01-24T05:00:00.000Z"
  }
}
```

##### (2) 后台换取短期委托 Access Token（扩展现有 `/application/token`）
- **Method & Path**：`POST /basilcraw/api/application/token`
- **Request Body**：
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
- **Response `200 OK`**：返回短期（如 900s）Bearer Token；若委托已撤销、已过期或用户已被停用，返回 `401`/`403`（`DELEGATION_REVOKED` / `DELEGATION_EXPIRED`）。

##### (3) 撤销离线委托
- **Method & Path**：`DELETE /basilcraw/api/client/application-delegations/{grantId}`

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

#### 4. 验收用例
1. 创建委托后，后台使用 `asDelegatedUser(grantId)` 成功调用用户 A 授权的 Agent，调用未授权 Agent 返回 `403`。
2. 撤销委托或停用用户后，换票立即失败（`401`/`403`）。

---

### CAP-04 `[P1]` Agent 执行取消

#### 1. 业务场景与平台现状参考
- **平台现状**：`Workbench-OpenAPI.md` 中已有 `POST /basilcraw/api/client/chat/runs/{runId}/cancel` 和 `POST /basilcraw/api/public/v1/agents/{agentId}/conversations/{conversationId}/runs/{runId}/cancel`，但入口 A（应用态）缺少对应取消端点。
- **APP 现状**：`ExecutionsService.cancelRun` 已自动从 `agent_executions` 取出活跃 `remoteRunId` 并调用 `workbench.cancelExecution`，只待平台与 SDK 开放。

#### 2. 建议 HTTP API 契约
- **Method & Path**：`POST /basilcraw/api/application/v1/agents/runs/{runId}/cancel`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.invoke"]`
- **Request Body**（可选）：`{ "reason": "Workflow run terminated by user" }`
- **Response `200 OK`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "runId": "run_01J...",
    "status": "cancelled",
    "alreadyTerminal": false
  }
}
```
- **边界语义**：`runId` 不存在返回 `404`；若已处于 `completed`/`failed`/`cancelled` 终态，幂等返回 `200` 且 `alreadyTerminal: true`。

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface CancelAgentRunResult {
  runId: string;
  status: string;
  alreadyTerminal: boolean;
}

cancelAgentRun(runId: string, reason?: string): Promise<CancelAgentRunResult>;
```

---

### CAP-05 `[P1]` 组织架构：用户与角色目录查询

#### 1. 业务场景与平台现状参考
- **调用方**：Workflow 编辑器配置 `Human` 人工审批节点的 `assigneeUsers` 与 `assigneeRoles`。
- **平台现状**：`Workbench-OpenAPI.md` 中仅有后台管理接口 `GET /basilcraw/api/users` 与 `GET /basilcraw/api/roles`（均绑定 `WORKBENCH_JSESSIONID` 高权限管理端），不应直接向普通子应用开放管理级列表接口。

#### 2. 建议 HTTP API 契约（最小化只读目录投影）
- **查询用户**：`GET /basilcraw/api/application/v1/directory/users`
  - Metadata：`x-workbench-identity: ["user_delegated", "application"]`，`x-workbench-required-scopes: ["directory.users.read"]`
  - Query：`keyword?: string`、`activeOnly?: boolean`（默认 `true`）、`cursor?: string`、`limit?: number`
  - Response `items[]` 仅暴露最小化字段：`{ userId, username, displayName, email?, active }`
- **查询角色**：`GET /basilcraw/api/application/v1/directory/roles`
  - Metadata：`x-workbench-identity: ["user_delegated", "application"]`，`x-workbench-required-scopes: ["directory.roles.read"]`
  - Response `items[]`：`{ roleCode, roleName, description? }`

#### 3. 建议 `@basilos-ai/workbench-sdk` 接口签名

```ts
export interface DirectoryUser {
  userId: string;
  username: string;
  displayName: string;
  email?: string | null;
  active: boolean;
}

export interface DirectoryRole {
  roleCode: string;
  roleName: string;
  description?: string;
}

listDirectoryUsers(options?: {
  keyword?: string;
  activeOnly?: boolean;
  cursor?: string;
  limit?: number;
}): Promise<{ items: DirectoryUser[]; nextCursor: string | null; hasMore: boolean }>;

listDirectoryRoles(options?: {
  keyword?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ items: DirectoryRole[]; nextCursor: string | null; hasMore: boolean }>;
```

---

### CAP-06 `[P1]` 交互式站内信 / 待办卡片（支持直接审批与重试）

#### 1. 业务场景与核心交互闭环
- **核心产品诉求**：当工作流暂停在 `Human` 人工审批节点或异常失败时，平台向处理人发送站内信/待办卡片；**用户在 Workbench 的站内信或待办中心即可直接点击「通过」「驳回」「重试」等动作按钮（可选填审批意见），无需跳转回 Workflow APP 页面**即可完成处理并推进工作流，同时卡片状态原地刷新为已处理。
- **平台现状**：`Workbench-OpenAPI.md` 中 `clientNotifications` 目前仅有读取与标记已读接口（`GET /basilcraw/api/client/notifications`、`unread-count`、`PATCH .../read`、`read-all`），尚无发送接口、动作按钮渲染与操作回调协议。

#### 2. 完整双向链路设计

```
[Workflow APP]                                   [Workbench 平台 & 站内信中心]
   │                                                       │
   │ 1. 暂停于人工节点 / 运行失败                            │
   │    POST /basilcraw/api/application/v1/notifications   │
   ├──────────────────────────────────────────────────────►│ 投递可交互待办卡片
   │    (带 actions: 通过 / 驳回 / 重试, externalRef)       │
   │                                                       │
   │ 2. 用户在站内信直接点击「通过」                          │
   │    POST {APP_BASE}/integration/notifications/actions  │
   │◄──────────────────────────────────────────────────────┤ 网关带用户身份(user_delegated)回调
   │    (校验处理人权限 -> 推进 Conductor -> 返回 cardUpdate) │
   │    200 { toast, cardUpdate: completed }               │
   ├──────────────────────────────────────────────────────►│ 站内信卡片原地变为「已通过」并禁用按钮
   │                                                       │
   │ 3. 若用户在 APP 内直接处理或取消了运行                   │
   │    PATCH /basilcraw/api/application/v1/notifications/{notificationId}
   ├──────────────────────────────────────────────────────►│ 同步将平台待办卡片置为 completed / expired
```

#### 3. 建议 HTTP API 契约

##### (1) 平台侧：发送可交互站内信 / 待办卡片
- **Method & Path**：`POST /basilcraw/api/application/v1/notifications`
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["notifications.send"]`
- **Headers**：`Idempotency-Key: <string>`（推荐 `{runId}:{taskId}:notify`）
- **Request Body**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `recipientUsers` | `string[]` | 至少填一项 | 目标 `userId` 列表（单次上限 200） |
| `recipientRoles` | `string[]` | 至少填一项 | 目标 `roleCode` 列表（由平台展开有效成员） |
| `title` | `string` | 是 | 通知标题（如 `待审批：报销单复核`） |
| `content` | `string` | 是 | 摘要详情（支持纯文本 / 简要 key-value 展示） |
| `category` | `'human_task' \| 'workflow_alert' \| 'system'` | 否 | 通知分类 |
| `externalRef` | `string` | 否 | 业务关联键（如 `run:{runId}:task:{taskId}`），用于去重和状态回写 |
| `actionUrl` | `string` | 否 | 兜底跳转链接（如需要查看完整流程图时的 APP 页面路径） |
| `actions` | `NotificationAction[]` | 否 | 卡片内直接渲染的交互按钮数组（最多建议 4 个） |

**`NotificationAction` 结构**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `actionId` | `string` | 是 | 动作标识（如 `approve`、`reject`、`retry`） |
| `label` | `string` | 是 | 按钮文案（如 `通过`、`驳回`、`重试`） |
| `style` | `'primary' \| 'danger' \| 'default'` | 否 | 按钮视觉样式 |
| `confirmText` | `string` | 否 | 点击前二次确认文案（如 `确认驳回该审批任务吗？`） |
| `inputFields` | `Array<{ key: string; label: string; type: 'text'; required?: boolean; placeholder?: string }>` | 否 | 弹窗/展开输入的补充字段（如驳回时要求填写 `reason`） |
| `callbackPath` | `string` | 是 | 平台回调 APP 的相对路径（固定如 `/integration/notifications/actions`） |
| `payload` | `Record<string, unknown>` | 否 | 透传回 APP 的上下文数据（如 `{ "runId": "...", "taskId": "...", "output": { "approved": true } }`） |

- **Send Request 示例**：
```json
{
  "recipientRoles": ["finance_reviewer"],
  "title": "待审批：差旅报销核验",
  "content": "申请人：李四 | 金额：¥1,280.00 | 请核对发票并审批",
  "category": "human_task",
  "externalRef": "run:0194a...:task:facac...",
  "actionUrl": "/human-tasks",
  "actions": [
    {
      "actionId": "approve",
      "label": "通过",
      "style": "primary",
      "callbackPath": "/integration/notifications/actions",
      "payload": { "actionType": "human_task_complete", "runId": "0194a...", "taskId": "facac...", "output": { "approved": true } }
    },
    {
      "actionId": "reject",
      "label": "驳回",
      "style": "danger",
      "confirmText": "确认驳回此审批？",
      "inputFields": [{ "key": "comment", "label": "驳回原因", "type": "text", "required": true }],
      "callbackPath": "/integration/notifications/actions",
      "payload": { "actionType": "human_task_complete", "runId": "0194a...", "taskId": "facac...", "output": { "approved": false } }
    }
  ]
}
```
- **Response `202 Accepted`**：
```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "notificationId": "ntf_01J...",
    "acceptedAt": "2026-12-25T05:10:00.000Z"
  }
}
```

##### (2) APP 侧：接收站内信按钮点击回调（平台网关发起）
- **Method & Path**：`POST /integration/notifications/actions`
- **APP OpenAPI 声明**：Scope `notifications.actions.handle`，身份模式 **`user_delegated`**（平台网关必须验签并透传**实际点击按钮的用户身份**，APP 据此做权限校验与审计人记录！）
- **Headers**：`Idempotency-Key` / `actionExecutionId`（防止用户连点重复提交）
- **Request Body**（平台发给 APP）：
```json
{
  "actionExecutionId": "act_01J...",
  "notificationId": "ntf_01J...",
  "actionId": "approve",
  "externalRef": "run:0194a...:task:facac...",
  "actorUserId": "u_10086",
  "payload": { "actionType": "human_task_complete", "runId": "0194a...", "taskId": "facac...", "output": { "approved": true } },
  "formValues": { "comment": "单据无误" }
}
```
- **Response `200 OK`**（APP 返回给平台，平台据此原地更新前端卡片）：
```json
{
  "accepted": true,
  "toast": "审批已通过",
  "cardUpdate": {
    "cardStatus": "completed",
    "summaryText": "已通过 · 张敏 · 2026-12-25 13:25",
    "disableActions": true
  }
}
```
- **异常返回**：无权操作返回 `403`；任务已被其他人处理或已取消返回 `409`（可同时返回 `cardUpdate: { cardStatus: "completed", disableActions: true }` 让前端立即灰掉过期按钮）。

##### (3) 平台侧：APP 主动更新 / 失效卡片状态
- **Method & Path**：`PATCH /basilcraw/api/application/v1/notifications/{notificationId}`（或按 `externalRef` 批量更新）
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["notifications.send"]`
- **Request Body**：
```json
{
  "cardStatus": "completed",
  "summaryText": "已在 Workflow 工作台处理",
  "disableActions": true
}
```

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
    type: 'text';
    required?: boolean;
    placeholder?: string;
  }>;
  callbackPath: string;
  payload?: Record<string, unknown>;
}

export interface SendInboxNotificationInput {
  recipientUsers?: string[];
  recipientRoles?: string[];
  title: string;
  content: string;
  category?: 'human_task' | 'workflow_alert' | 'system';
  externalRef?: string;
  actionUrl?: string;
  actions?: NotificationActionDefinition[];
  idempotencyKey?: string;
}

export interface NotificationCardUpdate {
  cardStatus: 'pending' | 'completed' | 'expired';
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

// 类似 receiveUserSync：校验网关 user_delegated 签名与 Scope 后回调 APP 执行审批/重试
receiveNotificationAction(
  client: WorkbenchClient,
  headers: Parameters<WorkbenchClient['verifyGatewayRequest']>[0],
  method: string,
  body: unknown,
  handler: (action: NotificationActionCallback, actor: Actor) => Promise<NotificationActionResult>,
): Promise<NotificationActionResult>;
```

#### 5. 验收用例
1. 流程暂停在 `Human` 节点并向 `finance_reviewer` 角色发送带「通过 / 驳回」按钮的待办卡片；属于该角色的用户 B 在站内信直接点击「通过」，网关带用户 B 身份回调 APP，APP 完成任务并记录审计人为用户 B，站内信卡片原地变为「已通过」且按钮禁用。
2. 不属于该角色的成员点击或伪造请求返回 `403`；若用户 A 先在 APP 页面完成审批，APP 调用 `updateInboxNotification` 使平台卡片立即变为不可点击；若用户连点两次，凭借 `actionExecutionId` 幂等处理。
3. 失败告警卡片点击「重试」可直接触发 APP `retryFailedRun` 并更新卡片状态。

---

### CAP-07 `[P2]` Workbench Event Center（双向事件发布、订阅与可靠分发）

#### 1. 业务场景与两类事件来源
- **平台现状**：`Workbench-OpenAPI.md` 第 2 节明确指出，当前平台后端**尚未建立供第三方应用统一注册、订阅和管理业务事件的模块**（仅有进程内事件、Run SSE 和用户同步专用推送）。
- **核心目标**：建立统一的 **Workbench Event Center**，同时支持两类事件来源；任何接入 Workbench 且获得相应权限的 APP，既可以**开放（发布）自身的业务事件**，也可以**订阅平台或其他 APP 开放的业务事件**：

| 事件来源 | `sourceApp` 示例 | 典型事件示例（`eventType`） |
| --- | --- | --- |
| **Workbench 主平台** | `workbench` | `workbench.agent.run.completed`（Agent 执行完成）、`workbench.user.created`（用户创建）、`workbench.file.uploaded`（文件上传） |
| **接入 Workbench 的业务 APP** | `oa-approval` / `erp` / `crm` / `workbench-workflow` | `oa.approval.approved`（OA 审批通过）、`erp.order.created`（ERP 订单创建）、`crm.customer.updated`（CRM 客户变更）、`workflow.run.completed`（工作流运行完成） |

#### 2. 预期架构

```mermaid
flowchart LR
  P["Workbench 主平台\n(Agent完成 / 用户创建 / 文件上传)"] --> EC
  OA["OA 审批 APP\n(审批通过)"] --> EC
  OTHER_PUB["其他业务 APP\n(ERP订单 / CRM客户变更)"] --> EC

  subgraph EC["Workbench Event Center"]
    direction TB
    R["事件注册 & Schema 校验"]
    C["事件目录 & 权限控制"]
    S["订阅管理 & 过滤路由"]
    D["可靠投递 (退避重试 / 死信)"]
  end

  EC -->|"按订阅关系网关签名分发"| WF["Workflow APP\n(自动触发工作流)"]
  EC -->|"按订阅关系网关签名分发"| OTHER_SUB["其他订阅 APP"]
```

#### 3. 建议 HTTP API 契约

##### (1) 事件注册（发布方 APP 声明开放事件）
- **Method & Path**：`PUT /basilcraw/api/application/v1/events/schemas`（也可随 `/basilcraw/api/application/contracts` 一并声明同步）
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["events.register"]`
- **Request Body**：
```json
{
  "events": [
    {
      "eventType": "oa.approval.approved",
      "version": "1.0.0",
      "name": "OA 审批通过",
      "description": "当审批单最终通过时触发",
      "visibility": "authorized_apps",
      "payloadSchema": {
        "type": "object",
        "required": ["instanceId", "applicantId"],
        "properties": {
          "instanceId": { "type": "string" },
          "applicantId": { "type": "string" },
          "amount": { "type": "number" }
        }
      }
    }
  ]
}
```

##### (2) 发布业务事件（发布方 APP 推送事件至 Event Center）
- **Method & Path**：`POST /basilcraw/api/application/v1/events/publish`
- **Metadata**：`x-workbench-identity: ["application"]`，`x-workbench-required-scopes: ["events.publish"]`
- **Headers**：`Idempotency-Key: <string>`（必填，防止发布方网络重试产生重复事件）
- **权限与校验**：Event Center 根据调用方 `appId` 校验其**仅允许发布自己名下已注册的 `eventType`**（越权发布他人 APP 事件返回 `403`），并按 `payloadSchema` 校验载荷合法性。
- **Request Body**：
```json
{
  "eventType": "oa.approval.approved",
  "eventVersion": "1.0.0",
  "occurredAt": "2026-12-25T05:30:00.000Z",
  "subject": "instance:apv_9981",
  "payload": {
    "instanceId": "apv_9981",
    "applicantId": "u_10086",
    "amount": 1280
  }
}
```
- **Response `202 Accepted`**：`{ "code": 0, "message": "ok", "data": { "eventId": "evt_01J...", "acceptedAt": "2026-12-25T05:30:00.120Z" } }`

##### (3) 事件目录发现与订阅管理（订阅方 APP）
- **查询可订阅事件目录**：`GET /basilcraw/api/application/v1/events/catalog`
  - Metadata：`x-workbench-identity: ["application", "user_delegated"]`，`x-workbench-required-scopes: ["events.catalog.read"]`
  - Query：`sourceApp?: string`、`keyword?: string`、`cursor?: string`、`limit?: number`
  - 仅返回当前 APP **已获授权订阅**的主平台事件与其他业务 APP 事件。
- **创建 / 查询 / 删除订阅**：
  - `POST /basilcraw/api/application/v1/events/subscriptions`（Scope：`events.subscribe`）：
  ```json
  // Request
  {
    "sourceApp": "oa-approval",
    "eventType": "oa.approval.approved",
    "callbackPath": "/integration/events",
    "filter": { "definitionCode": "expense_claim" }
  }
  // Response 201
  {
    "code": 0,
    "message": "ok",
    "data": {
      "subscriptionId": "sub_01J...",
      "sourceApp": "oa-approval",
      "eventType": "oa.approval.approved",
      "active": true
    }
  }
  ```
  - `GET /basilcraw/api/application/v1/events/subscriptions` & `DELETE /basilcraw/api/application/v1/events/subscriptions/{subscriptionId}`。

##### (4) 订阅方回调接收与可靠投递
- **Method & Path**：`POST /integration/events`（订阅方 APP 对外 OpenAPI 声明 Scope：`events.receive`，身份模式：`application`）
- **Request Body**：
```json
{
  "eventId": "evt_01J...",
  "subscriptionId": "sub_01J...",
  "sourceApp": "oa-approval",
  "eventType": "oa.approval.approved",
  "eventVersion": "1.0.0",
  "occurredAt": "2026-12-25T05:30:00.000Z",
  "payload": {
    "instanceId": "apv_9981",
    "applicantId": "u_10086",
    "amount": 1280
  }
}
```
- **可靠投递语义**：Event Center 提供**至少一次（at-least-once）**投递保证；APP 返回 `2xx` 视为签收，非 `2xx` 或超时时按指数退避重试，超过最大重试次数进入死信队列并支持管理员重放；APP 侧依据 `eventId` 做幂等去重，防止重复触发工作流。

#### 4. 建议 `@basilos-ai/workbench-sdk` 接口签名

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

// 发布方（Producer）
registerEventSchemas(events: EventSchemaDefinition[]): Promise<void>;
publishEvent(input: PublishEventInput): Promise<{ eventId: string; acceptedAt: string }>;

// 订阅方（Consumer）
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

// 订阅回调网关验签助手（镜像 receiveUserSync）
receivePlatformEvent(
  client: WorkbenchClient,
  headers: Parameters<WorkbenchClient['verifyGatewayRequest']>[0],
  method: string,
  body: unknown,
  handler: (event: PlatformEventDelivery) => Promise<void>,
): Promise<void>;
```

#### 5. 验收用例
1. **主平台事件驱动**：Workflow 订阅 `workbench.file.uploaded`，用户在平台上传文件后，Workflow `/integration/events` 收到带合法网关签名的推送并自动启动对应工作流。
2. **跨 APP 事件驱动**：OA APP 注册并发布 `oa.approval.approved`，Workflow APP 在目录发现并订阅后，OA 审批通过即自动触发 Workflow 后续流程。
3. **权限隔离与越权拦截**：未获授权订阅 `erp.order.created` 返回 `403`；A 应用尝试发布 B 应用名下事件返回 `403`。
4. **可靠投递与幂等去重**：Workflow 短暂返回 `503` 时 Event Center 自动重试直至成功；同一 `eventId` 重复投递时 Workflow 幂等签收（`200`）且不重复启动运行。

---

### CAP-08 `[P0]` Agent 产物查询、资源引用与跨会话授权访问

#### 1. 业务场景与平台现状参考
- **业务诉求**：多 Agent 协同编排时，上游 Agent A（位于 `session_A`）生成的文件型或结构化产物（如清洗后的 Excel、分析报告 PDF、中间 JSON），需要直接授权传递给下游独立 Agent B（位于 `session_B`）读取与继续加工，同时前端执行详情页需要展示并允许授权用户下载产物。
- **平台现状**：`Workbench-OpenAPI.md` 中已有用户读取侧的 `clientTaskOutputs`（`GET /basilcraw/api/client/task-outputs/sessions/{sessionCode}`、`/{outputId}`、`/{outputId}/download`）以及 `POST /basilcraw/api/client/chat/attachments/upload`，但**缺少面向应用编排的按 `runId` 产物查询，以及“不下载重传、跨会话安全引用上游 `outputId`”的授权访问机制**。

#### 2. 跨会话产物协同模型

1. **产生产物**：Workflow 调用 Agent A（`run_A`，属于 `session_A`），平台在终态或产物接口返回产物元数据 `outputId`。
2. **编排引用**：Workflow 不需要下载再重传大文件，只需在调用下游 Agent B（`run_B`，属于 `session_B`）时在 **CAP-02** 的 `artifactRefs` 中传入 `{ outputId, alias, accessMode: 'read' }`。
3. **跨会话授权校验与挂载**：平台校验当前调用方（或 `offline_user_delegated` 被委托用户）确实对 `outputId` 拥有读取权限后，自动在 Agent B 的运行沙箱 / 文件上下文中以**只读**方式挂载该产物（路径使用 `alias` 或原文件名）；无权访问他人产物直接返回 `403`。

#### 3. 建议 HTTP API 契约

##### (1) 查询指定 Agent Run 的全部产物
- **Method & Path**：`GET /basilcraw/api/application/v1/agents/runs/{runId}/outputs`
- **Metadata**：`x-workbench-identity: ["application", "user_delegated", "offline_user_delegated"]`，`x-workbench-required-scopes: ["agents.outputs.read"]`
- **Response `200 OK`**：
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

##### (2) 查询单个产物详情与下载内容
- **详情**：`GET /basilcraw/api/application/v1/outputs/{outputId}`（Scope：`agents.outputs.read`）
- **下载**：`GET /basilcraw/api/application/v1/outputs/{outputId}/download`（Scope：`agents.outputs.read`，返回二进制文件流或带短效签名的下载响应；越权访问他人产物返回 `403`，不存在返回 `404`）

#### 4. 建议 `@basilos-ai/workbench-sdk` 接口签名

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

#### 5. 验收用例
1. **跨会话引用协同**：Agent A 在 `session_A` 生成 `expense_items.xlsx`（`out_01J...`），Workflow 仅传递 `artifactRefs: [{ outputId: "out_01J...", alias: "items.xlsx" }]` 调用独立的 Agent B（`session_B`），Agent B 成功读取 `items.xlsx` 内容并完成分析。
2. **跨用户权限隔离**：用户 B 尝试在 `artifactRefs` 或 `downloadOutput` 中引用属于用户 A 且未授权的 `outputId`，平台严格返回 `403`；不存在的 `outputId` 返回 `404`。
3. **结构化输出约束**：调用 `invokeAgent` 传入 `outputSchema` 时，平台返回的 `structuredOutput` 严格符合 JSON Schema 约定。

---

## 4. 分期交付与联调验收顺序

1. **第一阶段（P0 核心闭环）**：交付 **CAP-01（Agent 目录）**、**CAP-02（入口 A 强幂等、原生结构化入参与 SDK 化）**、**CAP-03（离线用户委托）**、**CAP-08（Agent 产物查询与跨会话授权引用）**，打通“画布选真实 Agent -> 定时/触发器按创建者权限安全运行 -> 多独立 Agent 间结构化数据与文件产物协同”。
2. **第二阶段（P1 协同与交互待办）**：交付 **CAP-04（Agent 取消）**、**CAP-05（只读用户/角色目录）**、**CAP-06（交互式站内信待办卡片与回调）**，实现人工审批在站内信内一键通过/驳回/重试并原地刷新卡片状态。
3. **第三阶段（P2 事件驱动）**：交付 **CAP-07（平台事件中心）**，补全事件触发编排能力。
