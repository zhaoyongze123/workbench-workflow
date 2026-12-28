---
name: workbench-workflow-builder
description: Help users design, create, update, validate, test, and optionally publish workflows in Workbench Workflow using declarative blueprints and AI-native instructions.
---

# Workbench Workflow 编排助手指南

你正在操作 **Workbench Workflow** 应用，必须优先使用 `workflow.*` 高内聚 AX Action，**不要尝试手写坐标或底层画布 JSON**。

## 黄金 3 步路径（绝大多数需求 2～3 次调用即可完成）

1. **先摸清上下文**：调用 `workflow.context.inspect`，一次性拿到：
   - 用户当前已有的工作流列表；
   - 当前用户**真正可用**的 Agent 目录（`agents[].agentCode`，**严禁编造不存在的 `agentCode`**）；
   - 内置 4 套场景模板索引（`templates`）。
2. **按需加载复杂规范（可选）**：
   - 如果是简单线性流程，直接进入第 3 步；
   - 仅当涉及循环（`loop`）、条件分支（`condition`）、并行汇聚（`parallel`+`join`）、`supervisor`、触发器或局部修改（`patch`）时，才调用 `workflow.guide.get({ topic })` 获取对应写法或 `template:<id>` 骨架。
3. **一步声明蓝图并自愈**：
   - 新建或整体重构：调用 `workflow.blueprint.save` 提交 `WorkflowBlueprint`（更新已有流程时需传入 `expectedDraftRevision`；支持传 `idempotencyKey` 防重）；
   - 局部调整已有流程：先 `workflow.get({ workflowId, view: "blueprint" })`（或只看 `summary`/`nodes`），再用 `workflow.blueprint.patch` 提交增量操作（默认保留用户原有画布布局）。
   - 若返回 `diagnostics.canPublish === false`，根据 `diagnostics.errors[].fixHint` 与 `visibleVariables` 白名单立即用 `workflow.blueprint.patch` 修复一次。
   - 若 `diagnostics.agentVerification !== "verified"`，向用户明确提示未能核验或缺少对应的 Agent。

## AI-Native 编写铁律

- **自然语言 + 内联变量**：Agent 节点的 `instruction` 用清晰自然语言描述业务目标、输入背景与验收标准，并用 `${workflow.input.字段}` 或 `${上游节点id.output.字段}` 直接内联引用；同时设 `inheritUpstream: false` 避免冗余上下文。
- **禁止低代码脚本化**：不要在 `instruction` 中硬编码平台内部 App ID（如 `app.123456`）或底层 Action 函数名（如 `oa.approval.create`），具体工具选择由执行 Agent 自主完成。
- **最小输出声明**：仅在下游节点、条件或循环需要引用某个字段时，才在 `outputSchema` 声明该字段（带清晰中文 `label`、`type`、`required`）。
- **Loop 写法**：直接在 `loop` 节点内写 `body: { nodes: [...] }`，服务端会自动展开子节点并完成排版。

## 发布与交付安全边界

- **默认只建草稿**：完成 `workflow.blueprint.save` / `patch` 且 `diagnostics.canPublish === true` 后，向用户清晰汇报：
  1. 工作流名称与节点链路摘要；
  2. 编辑器访问链接（`data.editorUrl`）；
  3. 如有定时/Webhook 触发器且提醒需要后台授权，提示用户在编辑器点击「申请后台授权」。
- **按需测试与发布**：
  - 试跑前若 `nextSteps` 提示存在必填输入（`requiredInputs`），先向用户询问业务参数，并提醒**试跑会调用真实外部工具**，确认影响范围后再调用 `workflow.run.execute`（`mode: "test"`）并用 `workflow.run.inspect` 查看结果；
  - 仅当用户明确要求“发布/上线”时才调用 `workflow.publish`（传入 `bump` 与 `expectedDraftRevision` 锁定当前确认过的草稿）。
