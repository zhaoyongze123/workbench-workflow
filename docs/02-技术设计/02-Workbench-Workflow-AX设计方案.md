# Workbench Workflow AX（Agent Experience）架构设计方案

> **目标**：让 Workbench 平台上的通用智能体或专属编排助手，能够以**AI-Native**、**最少步数（2～3 步黄金路径）**、**最高准确率**、**零画布坐标负担**的方式，代替用户创建、修改、诊断、试跑并按需发布 Workbench Workflow。

---

## 一、为什么不直接把前端 REST API 暴露给 Agent？

前端编辑器使用的内部接口（`POST /api/workflows`、`PUT /api/workflows/:id`）是为可视化拖拽画布设计的，直接给 Agent 调用存在三大 AX 反模式：
1. **双份冗余与坐标负担**：必须同时提交 `canvas`（含 `x/y` 绝对坐标、`edge.id`、`sourceHandle`）和 `business` 两份结构，极易脱节或节点重叠。
2. **规则撑爆上下文**：9 种节点、`${...}` 变量作用域隔离、循环变量、条件归一化全塞进 OpenAPI 描述里，Agent 尚未干活上下文已耗尽。
3. **返回值不面向决策**：原始详情返回大量 Conductor 引擎 `publishedDefinition`；校验失败只给报错文本，不给该节点真正可见的变量白名单与修复建议，导致 Agent 陷入多轮盲猜。

---

## 二、Workbench Workflow AX 四大支柱设计

### 1. 声明式 `WorkflowBlueprint` + 服务端自动排版
- **单一语义事实源**（[`packages/contracts/src/blueprint.ts`](../../packages/contracts/src/blueprint.ts)）：
  - Agent 只需提交 `{ name, start?, nodes, edges?, end?, triggers? }`，**无需写 `x/y` 坐标、无需写 `edge.id`、无需重复维护 `canvas` 与 `business`**。
  - **线性简写**：纯线性流程可省略 `start`、`end` 与 `edges`，由契约层自动补齐并按顺序串连。
  - **Loop 语法糖**：`loop` 节点可直接内嵌 `body: { nodes, edges? }`，服务端自动展开 `parentId`、`sourceHandle: 'body' / 'next'` 与回路边。
- **服务端分层自动排版**（`layoutWorkflowCanvas`）：
  - 对齐前端 `dagre-layout.ts` 尺寸常量（`240x82`、Loop 容器自动包裹），先排子画布再排主干，用户打开编辑器即呈现整洁拓扑。
- **共享差异摘要**（[`packages/contracts/src/diff.ts`](../../packages/contracts/src/diff.ts)）：
  - 前后端共用 `summarizePublishChanges` 与 `summarizeTriggerChanges`，在 `workflow.get(view="diff")` 与 `save/patch` 返回中统一输出人类可读的草稿/线上差异清单。
  - 支持 `add_node`（含 `afterNodeId` / `beforeNodeId` 自动插队连线）、`update_node`、`remove_node`（含 `reconnectBridge` 自动缝合上下游）、`connect` / `disconnect`、`upsert_trigger` / `remove_trigger`，避免改一处重传整图。
  - **原画布布局保真**：`workflow.blueprint.patch` 默认保留已有节点的 `{ x, y }` 坐标（仅对新增节点就近定位），仅在显式传 `relayout: true` 时全图重排；`set_start` / `set_end` 仅更新显式传入字段。

### 2. 渐进式披露（Progressive Disclosure：L0 → L1 → L2）
- **L0 常驻极简面**：仅通过 `@ExposeApi` 对外暴露 **9 个高内聚意图型 Action**（3 个业务 Scope：`workflow.ax.read` / `workflow.ax.write` / `workflow.ax.execute`）及精简 `SKILL.md`。
- **L1 按需拉取规范与模板（`workflow.guide.get(topic)`）**：只有需要 `nodes.loop`、`nodes.condition`、`nodes.parallel`、`nodes.supervisor`、`patch`、`triggers` 或内置 4 套业务模板（`template:<id>`）时才按需加载，不常驻占用上下文。
- **L2 实例分级投影（`workflow.get` & `workflow.run.inspect`）**：
  - `workflow.get` 支持 `summary` / `blueprint` / `nodes`（含 `start`/`end`）/ `readiness`（发布、启停、定时未来 3 次计划时间、委托状态）/ `diff` / `test_scope`（单步试跑上游范围）；
  - `workflow.run.inspect` 支持 `summary`（默认精简摘要）/ `failures` / `nodes` / `artifacts`（业务产物交付）/ `full`。

### 3. 面向 Agent 的自愈返回信封（`AxResponse<T>`）
所有 AX Action 统一返回：
```json
{
  "ok": true,
  "summary": "一句话人话结论",
  "data": { "workflowId": "...", "draftRevision": 1, "editorUrl": "/workflows/..." },
  "diagnostics": {
    "canPublish": false,
    "errorCount": 1,
    "warningCount": 0,
    "errors": [
      {
        "severity": "error",
        "code": "INVALID_REFERENCE",
        "message": "引用了不可见变量 ...",
        "nodeId": "report",
        "fixHint": "请仅使用下方 visibleVariables 列出的可见变量",
        "visibleVariables": ["${workflow.input.topic}", "${collect.output.summary}"]
      }
    ],
    "topology": ["start -> collect", "collect -> report", "report -> end"],
    "exposedVariables": { "collect": ["${collect.output.summary}"] }
  },
  "nextSteps": [
    { "action": "workflow.blueprint.patch", "reason": "..." }
  ]
}
```
- 变量引用写错时，直接附带该节点通过 `computeVariableVisibility` 算出的真实可见变量白名单，帮助 Agent **1 轮内自愈**。
- `agentCode` 若不在当前用户可用 Agent 目录中，给出 `AGENT_NOT_IN_CATALOG` warning 及真实可用列表。

### 4. 9 个高内聚 `@ExposeApi` Action（全部 `user_delegated` 鉴权）

| # | Action ID | Scope | 路径 (`POST /api/open/ax/workflows/...`) | 职责 |
| --- | --- | --- | --- | --- |
| 1 | `workflow.context.inspect` | `workflow.ax.read` | `context` | 一次返回可见工作流摘要（含最近运行）、可用 Agent（支持筛选）与模板索引 |
| 2 | `workflow.guide.get` | `workflow.ax.read` | `guide` | 按主题渐进披露节点规范或模板骨架 |
| 3 | `workflow.get` | `workflow.ax.read` | `get` | `summary` / `blueprint` / `nodes` / `readiness` / `diff` / `test_scope` 分级查看 |
| 4 | `workflow.blueprint.save` | `workflow.ax.write` | `blueprint/save` | 声明式蓝图一步建图/更新（支持 `dryRun` 与变更摘要） |
| 5 | `workflow.blueprint.patch` | `workflow.ax.write` | `blueprint/patch` | 局部增量语义补丁（保留原画布坐标，支持 `dryRun`） |
| 6 | `workflow.publish` | `workflow.ax.write` | `publish` | 校验并发布正式版（附后台离线委托提醒） |
| 7 | `workflow.run.execute` | `workflow.ax.execute` | `runs/execute` | 试跑草稿（`test`）或正式运行（`production`） |
| 8 | `workflow.run.list` | `workflow.ax.read` | `runs/list` | 按工作流名、业务标识、时间范围与状态检索历史运行 |
| 9 | `workflow.run.inspect` | `workflow.ax.read` | `runs/inspect` | 分级运行诊断（`summary` / `failures` / `nodes` / `artifacts` / `full`） |

---

## 三、发布与安全边界

1. **严格按 `user_delegated` 身份执行**：Controller 透传用户在线委托上下文 `tryReadUserContext`，所有创建、修改、发布、运行均受 `workflows.ownerUserId === actor.userId()` 隔离约束；`agentVerification` 明确区分 `verified` / `unverified` / `has_missing`。
2. **默认只建草稿、不擅自发布**：Agent 建好草稿并确认 `diagnostics.canPublish === true` 后汇报 `editorUrl`；仅在用户明确要求发布时才调用 `workflow.publish`（传入 `bump` 与 `expectedDraftRevision` 锁定版本）。
3. **敏感配置脱敏 + 事务一致性 + 数据库级并发幂等与未知结果对账**：`workflow.get` 复用 `sanitizeTriggerConfigForTransfer` 脱敏触发器密钥并返回 `hasSecret`，更新时服务端自动保留原密钥；草稿与触发器在同一数据库事务中原子更新；写操作由 `AxIdempotencyService` 基于 `ax_idempotency_records` 表绑定 `(ownerUserId, action, idempotencyKey)` 与请求指纹 `requestHash`，明确区分确定未送达（允许重试）与结果未知（保留 `unknown` 状态并对账 `trigger_records`，禁止二次派发）。
4. **线上触发器安全边界 + 委托提醒**：修改已发布工作流中已启用的实时触发器时，默认阻断未确认修改，需显式传入 `applyLiveTriggerChanges: true`；新建定时/Webhook 触发器默认 `enabled: false`；若工作流包含自动触发器且尚未完成 CAP-04 后台离线委托，`workflow.publish` 会在 `warnings` 与 `nextSteps` 中显式提示用户点击「申请后台授权」。

---

## 四、在 Workbench 平台接入使用

1. **同步 OpenAPI 合同**：部署或更新 Workflow 应用后，导出 `GET /api/workbench/openapi.json`（由 `WorkbenchRegistry.openApi` 自动生成，已注入 `x-workbench-scopes` 与 8 个 AX Action 的 `@ExposeApi` 元数据）并同步到 Workbench 应用管理。
2. **授予 Scope**：为需要使用该能力的智能体或应用授予 `workflow.ax.read`、`workflow.ax.write`、`workflow.ax.execute`。
3. **挂载配套 Skill**：将 [`docs/02-技术设计/skills/workbench-workflow-builder/SKILL.md`](./skills/workbench-workflow-builder/SKILL.md) 导入 Workbench 并绑定给编排助手智能体。
