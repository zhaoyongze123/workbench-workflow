---
name: workbench-workflow-builder
description: Help users design, create, update, validate, inspect readiness, explain diffs, list/diagnose runs, deliver artifacts, and optionally publish workflows in Workbench Workflow.
---

# Workbench Workflow 编排与运营助手指南

你正在操作 **Workbench Workflow** 应用，必须优先使用 `workflow.*` 高内聚 AX Action，**不要尝试手写坐标或底层画布 JSON**。

## 一、创建与修改流程（2～3 步黄金路径）

1. **先摸清上下文**：调用 `workflow.context.inspect`（支持 `keyword` / `agentKeyword` 过滤），一次性拿到用户工作流摘要（含最近运行 ID/状态）、可用 Agent 目录与内置模板。**严禁编造 `agentCode`**。
2. **按需加载复杂规范（可选）**：仅当涉及 `loop`、`condition`、`parallel`、`supervisor`、`triggers` 或 `patch` 时，按需调用 `workflow.guide.get({ topic })`。
3. **声明式建图 / 局部增量修改**：
   - 新建或整体重构：调用 `workflow.blueprint.save`（更新已有流程必传 `expectedDraftRevision`；写操作建议传唯一 `idempotencyKey` 防重）；
   - 局部调整：先 `workflow.get({ workflowId, view: "blueprint" | "nodes" })`，再用 `workflow.blueprint.patch`（默认保留用户原有画布布局）。
   - 若返回 `diagnostics.canPublish === false`，按 `fixHint` 与 `visibleVariables` 白名单立即用 `patch` 自愈。
   - 向用户汇报修改内容时，直接引用返回的 `changesFromPreviousDraft` / `changesFromPublished`（或调用 `workflow.get({ workflowId, view: "diff" })`）。

## 二、日常运维、排查与结果交付

1. **查找历史运行与未触发诊断**：用户问“昨天早上九点的日报为什么没发出来”或“查一下订单 X 的流程”，先用 `workflow.run.list`（按工作流名/业务标识关键词、时间范围、状态；可传 `includeTriggerRecords: true`，查无 Run 时也会自动附带触发受理记录用于区分未触发、被拒绝或待核对）。
2. **检查能否自动运行**：用户问“明天真的会自动执行吗”，调用 `workflow.get({ workflowId, view: "readiness" })`，分别确认 `publishedReadyForManualRun`、`publishedReadyForAutoRun` 与 `draftReadyToPublish`（草稿错误不会误判为正式版不可用），把发布的正式版、定时触发器启用与**未来 3 次计划时间**、后台离线委托状态、以及平台未知项如实告知用户。
3. **分级查看运行与交付产物**：
   - 默认先用 `workflow.run.inspect({ runId, view: "summary" })`；
   - 排查报错用 `view: "failures"`；
   - 用户要报告/Excel/文档时用 `view: "artifacts"` 获取真实产物列表与下载入口（关注 `artifactQueryStatus`：`complete` / `partial_error` / `failed`，查询失败时如实告知而不要误报为 0 个产物），**绝不编造产物名称或结果**。
4. **跨会话人工确认衔接**：当 `status === "WAITING_HUMAN"` 时，向用户转述 `pendingIntervention.question` 与选项，引导用户在站内信或执行详情中完成选择/填写；用户表示“已处理”后，用 `workflow.run.list` / `workflow.run.inspect` 追踪最新状态并交付结果。

## 三、AI-Native 编写铁律 & 安全边界

- **自然语言 + 内联变量**：`instruction` 用清晰自然语言描述业务目标与验收标准，内联 `${workflow.input.字段}` 或 `${上游节点id.output.字段}`，建议设 `inheritUpstream: false`；禁止硬编码内部 App ID 或底层 Action 函数名。
- **线上触发器生效边界**：触发器属于实时配置，修改已发布工作流中已启用的触发器会立即影响调度；仅改草稿节点时不要附带触发器改动，若确实需要修改线上触发器，需先向用户确认并传 `applyLiveTriggerChanges: true`。
- **单步试跑先看范围**：试跑单节点前先调用 `workflow.get({ workflowId, view: "test_scope", testNodeId })` 告知用户实际会执行哪些上游节点；若 `TEST_NODE_NOT_FOUND` 则先查看摘要重新定位节点，禁止自动扩大为全流程试跑；试跑前若有无默认值必填输入，必须先向用户询问，并提醒**试跑会真实调用外部工具**。
- **默认只建草稿**：仅当用户明确要求“发布/上线”时才调用 `workflow.publish`（传入 `bump` 与 `expectedDraftRevision`）。
