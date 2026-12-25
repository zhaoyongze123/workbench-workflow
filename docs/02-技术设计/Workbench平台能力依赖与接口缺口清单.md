# Workbench 平台能力依赖与接口缺口清单

> 对应架构基线：`@basilos-ai/workbench-sdk@0.1.0-beta.7` · Conductor `3.34.12` · NestJS `apps/backend`

## 1. 平台能力依赖与缺口总表

| 能力名称 | 业务用途 | APP 接口契约（Port / HTTP） | 平台接口 / 协议 | 官方 SDK 支持情况 | 授权要求（Scope / 身份模式） | 当前实现状态 | 真实联调结果 | 责任归属 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **SSO / 网关身份校验** | 识别操作人身份并实现用户间隔离与审计 | `WorkbenchPlatformPort.authenticateRequest` · `GET /api/workbench/me` · 全部业务路由 `WorkbenchAuthGuard` | 网关签名头 / `GET /oauth/userinfo` | 支持（`readBrowserUser`）+ 网关 HMAC-SHA256 兼容 | `openid`, `profile`（`user_delegated`） | **已实现**（默认 fail-closed 拒绝匿名请求；仅非生产显式配置 `WORKBENCH_DEV_AUTH_BYPASS=true` 时本地放行） | E2E 已验证默认 `401`、HMAC 验签、`403` 与审计；真实线上域名待联调 | **只需 APP 接入配置** |
| **用户档案同步** | 接收平台成员变更推送并持久化版本与启停状态 | `WorkbenchPlatformPort.applyUserSync` · `PUT /api/integration/users/:workbenchUserId` | `PUT /integration/users/{workbenchUserId}` | 支持（`receiveUserSync` / `USER_SYNC_OPERATION`） | `users.sync`（`application`） | **已实现**（持久化至 PostgreSQL `workbench_users`，按 `version` 幂等防过期覆盖，停用即拒绝鉴权） | E2E 已验证版本递增、过期忽略与停用拦截 | **只需 APP 接入配置** |
| **应用身份与 Token 管理** | 服务端调用平台 Agent、目录与跨应用能力 | `WorkbenchSdkBridge.getAppAccessToken` | `POST /oauth/token`（`client_credentials`） | 支持（`WorkbenchClient.getApplicationToken`） | `application` | **已实现**（已迁移官方 SDK + 静态 Token 兼容） | 单测与契约构建通过；真实平台凭证待联调 | **只需 APP 接入配置** |
| **OpenAPI 契约声明与 Scope 校验** | 向 Workbench 网关注册对外开放的工作流能力并校验调用方 Scope | `@WorkbenchScope` / `@WorkbenchIdentities` · `WorkbenchOpenApiGuard` · `GET /api/workbench/manifest` · `pnpm run sdk:publish-contract` | `POST /basilcraw/api/application/contracts` | 支持（`WorkbenchRegistry.openApi` + `WorkbenchClient.publishContract` + `verifyGatewayRequest`） | `workflow:capabilities:read/invoke`, `workflow:runs:read`, `workflow:human-tasks:complete`, `users.sync` | **已实现**（开放接口已强制 `WorkbenchOpenApiGuard` 校验；支持 `--dry-run` 与正式发布） | `--dry-run` 实测通过 | **只需 APP 接入配置** |
| **Agent 运行与轮询（入口 A）** | Conductor Worker 调度真实 Agent 执行并恢复远端运行关联 | `WorkbenchPort.executeAgent` / `getExecution` · `WorkersService` | `POST /basilcraw/api/application/v1/agents/:code/chat` & `resultUrl` | 入口 A 协议由 `WorkbenchPlatformAdapter` 承载（目前仅应用态 Token；按创建者用户委托执行待离线委托开放） | `agents.invoke`（`application`，未来扩展 `user_delegated`） | **已实现**（`workflow_run_sessions` 按节点隔离 + `agent_executions` 持久化恢复 + Zod 校验） | Conductor 真实调度与重试 E2E 已通过；真实 `WORKBENCH_ORIGIN` 与用户委托执行待联调 | **应用态只需配置；用户委托执行需平台与 SDK 扩展** |
| **Agent 目录列表与详情** | 编辑器 `AgentSelector` 拉取可选 Agent 列表 | `WorkbenchPort.listAgents` / `getAgent` · `GET /api/agents` | 平台尚未提供标准应用态 Agent 目录接口 | 不支持 | 待平台定义（`agents.read`） | **显式不可用**：后端抛出 `UnsupportedCapabilityError` -> `501 CAPABILITY_UNSUPPORTED`；前端禁用手动输入并保留已有配置 | 前端单测与真实浏览器冒烟已验证 `501` 降级 | **需平台开发 + SDK 扩展** |
| **Agent 执行取消** | 流程取消时同步中止正在运行的远端 Agent | `WorkbenchPort.cancelExecution` | 平台入口 A 未提供取消端点 | 不支持 | 待平台定义 | **显式不可用**：抛出 `UnsupportedCapabilityError`；流程层面由 Conductor `terminate` 中止后续步骤 | 契约已声明 | **需平台开发** |
| **用户及角色目录查询** | 人工节点配置指派人 / 角色时做候选人联想 | `WorkbenchPlatformPort.listDirectoryUsers` / `listDirectoryRoles` | 平台未开放组织架构目录 OAuth Scope | 不支持 | 待平台开放目录 Scope | **显式不可用**：抛出 `UnsupportedCapabilityError` -> `501` | 契约已声明 | **需平台开发** |
| **离线用户委托** | 定时 / Webhook 触发代表特定用户执行 | `WorkbenchPlatformPort.requestOfflineDelegation` | 仅支持一次性用户确认码 `asUserWithCode`，无离线委托 | 仅支持交互式确认码 | 待平台与 SDK 扩展 | **显式不可用**：抛出 `UnsupportedCapabilityError` -> `501` | 契约已声明 | **需平台开发 + SDK 扩展** |
| **平台事件中心** | 订阅平台级事件触发工作流 | `WorkbenchPlatformPort.subscribePlatformEvent` | 平台事件中心建设中 | 不支持 | 待平台定义 | **显式不可用**：抛出 `UnsupportedCapabilityError` -> `501` | 契约已声明 | **需平台开发** |
| **站内信 / 通知发送** | 人工审批节点暂停时主动通知处理人 | `WorkbenchPlatformPort.sendInboxNotification` | 平台站内信能力未开放 | 不支持 | 待平台定义 | **显式不可用**：抛出 `UnsupportedCapabilityError` -> `501` | 契约已声明 | **需平台开发** |

---

## 2. 统一平台异常分类与重试策略

所有平台异常统一由 `apps/backend/src/integrations/workbench/platform-error.ts` 分类，HTTP 层由 `PlatformExceptionFilter` 脱敏返回（绝不泄露堆栈、内部 URL、Token 或原始响应体），Worker 层据此决定 Conductor 任务状态：

| 标准错误码 | HTTP 状态 | 可重试 | Conductor Worker 处理动作 | 前端引导（`actionHint`） |
| --- | --- | --- | --- | --- |
| `CAPABILITY_UNSUPPORTED` | `501` | 否 | `FAILED_WITH_TERMINAL_ERROR`（立即终止） | `contact_admin`（提示平台暂未开放） |
| `APP_UNAUTHORIZED` | `403` | 否 | `FAILED_WITH_TERMINAL_ERROR`（立即终止） | `contact_admin`（联系管理员检查应用授权） |
| `USER_FORBIDDEN` | `403` | 否 | `FAILED_WITH_TERMINAL_ERROR`（立即终止） | `contact_admin`（联系管理员开通权限） |
| `AUTH_EXPIRED` | `401` | 否 | `FAILED_WITH_TERMINAL_ERROR`（立即终止） | `relogin`（引导重新登录 Workbench SSO） |
| `CONTRACT_MISMATCH` | `502` | 否 | `FAILED_WITH_TERMINAL_ERROR`（立即终止） | `contact_admin`（联系技术排查契约） |
| `NETWORK_ERROR` | `503` | **是** | `FAILED`（Conductor 原生指数退避重试，复用 `idempotencyKey`） | `retry`（展示重试按钮） |
| `TIMEOUT` | `504` | **是** | `FAILED`（Conductor 原生指数退避重试，复用 `idempotencyKey`） | `retry`（展示重试按钮） |
| `RATE_LIMITED` | `429` | **是** | `FAILED`（Conductor 原生指数退避重试，复用 `idempotencyKey`） | `retry`（展示重试按钮） |
| `UPSTREAM_ERROR` | `502` | **是** | `FAILED`（Conductor 原生指数退避重试，复用 `idempotencyKey`） | `retry`（展示重试按钮） |
