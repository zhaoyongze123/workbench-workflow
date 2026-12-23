# 基于 Conductor 原生 Workflow Definition 的最小业务数据契约与执行闭环验证

- 分支：`feat/workflow-editor-spike`（未合并 main）
- 引擎版本：Conductor OSS `3.34.12`（`http://localhost:8080`）
- 验证范围：9 种产品节点的原生能力映射、`packages/contracts` 契约、变量引用与可见性、最小真实执行闭环 `开始 → Agent A → Agent B → 结束`
- 结论：最小业务数据契约与线性执行闭环已跑通；本轮**不**自研完整工作流 DSL，控制类节点的编译与 Workbench 平台凭证联调留待后续。

## 1. 节点能力映射

以下字段与语义均来自 Conductor OSS 3.34.12 OpenAPI（`/api-docs`）与本机真实探针（注册 WorkflowDef → 启动 → 驱动任务 → 查询执行）实测，而非文档推断。

| 产品节点 | Conductor 原生任务/机制 | 原生字段与执行语义（实测） | Worker / Workbench 承担 | 额外保存的业务元数据 | 无法直接使用原生能力的部分 |
| --- | --- | --- | --- | --- | --- |
| Start（ND-01） | 无独立任务；`WorkflowDef.inputParameters` + 启动 API 入参 | `POST /api/workflow/{name}?version=N` 传入 JSON 输入；任务 `inputParameters` 中 `${workflow.input.<field>}` 可独立、内嵌字符串或嵌套对象替换（探针 `probe2` BASIC 通过） | 无 | `start.inputSchema`：字段名、类型、必填、默认值、说明 | 触发器不是业务节点；手动=后端 start API，定时=Conductor Scheduler，事件=Workbench Event Center 回调后端，外部=能力 API 统一映射到同一输入约定 |
| Agent（ND-02） | `SIMPLE` 任务 + `TaskDef` | 任务 `name` 引用 TaskDef、`taskReferenceName` 为稳定节点 id；`inputParameters` 保存 `agentCode/instruction/inputs/outputSchema`；Worker 轮询 `/api/tasks/poll/{tasktype}?workerid=`，完成后 `POST /api/tasks` 回写 `COMPLETED/FAILED` 与 `outputData`（本轮真实闭环已验证） | Worker 轮询任务 → 通过 `WORKBENCH_PORT` 调用真实 Agent → 解析返回 JSON → 按 `outputSchema` 校验 → 回写任务结果/失败原因 | `agentCode`、`instruction`、`inputs`、`outputSchema`、`session`/`execution` 策略 | Workbench 入口 A 的 `answer` 为纯文本且无 outputSchema 接口，结构化输出需 prompt 约束 + Worker 校验；输出字段必须显式声明后才成为可见变量 |
| Condition（ND-03） | `SWITCH` | `evaluatorType: 'value-param'` + `expression: 'case_value'` + `inputParameters.case_value` + `decisionCases` + `defaultCase`，仅命中分支任务出现在执行中；`evaluatorType: 'javascript'`（`$.amount > 100 ? ...`）也可执行（探针 `probe2` SWITCH 通过） | 无 | `branches[{id,label,rule}]`、`defaultBranchId`；规则为结构化 `ConditionRule` | 未命中/无法判定的业务语义需编译到匹配分支或 defaultCase；本轮仅完成变量可见性与原生探针验证，最小闭环编译器尚未接入 `SWITCH` |
| Parallel（ND-04） | `FORK_JOIN` 任务 | `forkTasks: [[tasks...], [tasks...]]`，各分支为独立任务数组；本机探针确认两分支独立执行并可区分状态 | 无 | 画布边 `sourceHandle` 表达分支归属；`parallel` 业务配置为空对象，不重复原生语义 | 分支 group id 由契约层与编译层生成；本轮未实现编译 |
| Join（ND-05） | `JOIN` 任务 | `joinOn: ['branch_a','branch_b']` 汇聚指定分支；汇聚输出按分支任务引用聚合为 `{branch_a: {...}, branch_b: {...}}`，下游 `${my_join.output.branch_a.echo.v}` 可解析（探针 `probe2` FORK 通过） | 无 | `join.waitFor`（all/any 业务等待规则）、`join.outputSchema`（显式声明汇聚后可引用输出） | 原生只保证汇聚等待；业务要求的“失败/未执行分支不得当作成功产物”“后续仅引用显式结果”需在 Join 输出约定与后续编译中映射，不能直接把分支输出当聚合输出 |
| Loop（ND-06） | `DO_WHILE` | `loopCondition` 必填（即使 `items` 遍历）；`loopOver` 是循环体任务数组；集合遍历用 `items: '${...}'` + `loopCondition`；原生提供 `${loopRef.output.loopItem}`、`${loopRef.output.loopIndex}`（0-based）、`${loopRef.iteration}`（1-based）；循环体任务实例名带 `__1/__2`；计数器模式 `$.loop_ref['iteration'] < 3` 生效；支持 `keepLastN`（探针 `probe2` LOOP / `probe3` 通过） | 无 | `loop.mode`、`collection`、`condition`、`maxIterations`、`outputSchema` | 条件循环中的“业务未通过”与“技术重试”需区分 Node Run/Attempt；上一轮反馈（`loopFeedback`）不是原生直接变量，需业务/编译层用变量或聚合输出显式表达；集合遍历的串行/并行、空集合、部分失败策略尚未定稿；本轮未实现编译 |
| Supervisor（ND-07） | 无原生对应类型 | Conductor 枚举无 Supervisor / 动态编排语义；`SUB_WORKFLOW`/`START_WORKFLOW` 虽存在但产品禁止嵌套工作流，不采用 | 使用 `SIMPLE` 任务，由 Worker 侧受控调用 Agent 并记录动态任务；业务层负责 Agent 白名单、步数上限与禁止修改主流程 | `goal`、`allowedAgents`、`maxSteps`、`outputSchema` | 动态任务独立运行记录、越权校验、终止约束均需业务层实现，不能假装为原生能力；本轮仅完成契约与映射 |
| Human（ND-08） | `HUMAN` 任务 | 注册 `type: 'HUMAN'` 启动后任务进入 `IN_PROGRESS`；通过 `POST /api/tasks` 携带 `workflowInstanceId/taskId/status: COMPLETED/outputData` 可推进工作流至 `COMPLETED`（探针 `probe2` HUMAN 通过） | 业务层在任务挂起时创建人工待办；处理人提交后调用 Conductor 回写任务结果 | `title`、`description`、`assigneeRoles`、`outputSchema` | 原生 `HUMAN` 只是等待 gate，无 assignment、表单、授权处理人字段；待办/权限/通知/表单需业务层实现；本轮未实现编译 |
| End（ND-09） | 无独立任务；`WorkflowDef.outputParameters` | 表达式输出已验证可解析（逻辑 A 的 `outputParameters` 被真实解析为本轮最终输出） | 无 | `end.outputs[{name, value}]` 最终结果映射 | 结果缺失或类型不符不能伪装成功：由 Worker 输出约定校验 + 发布前引用校验兜底；本轮已完成 |

补充：`DO_WHILE`、`FORK_JOIN`、`SWITCH`、`HUMAN` 的原生行为均在本机 Conductor 3.34.12 上实测；未在本轮最小闭环编译器中实现的控制节点会显式返回 `UNSUPPORTED_COMPILE_FEATURE`，不会生成伪造定义。

## 2. 数据契约（`packages/contracts`）

使用 Zod 4 定义，明确区分三层数据，不重复 Conductor 通用流程语义：

| 层级 | 文件 | 内容 |
| --- | --- | --- |
| 编辑器画布数据 | `src/canvas.ts` | `EditorCanvasDocument`：仅 `nodes[{id, kind, label, position, parentId?}]` 与 `edges[{id, source, target, sourceHandle?}]`；节点 id 限制为 `^[A-Za-z][A-Za-z0-9_]*$`，同时作为 Conductor `taskReferenceName` 与变量前缀；不存业务配置 |
| Workbench 业务配置 | `src/business.ts` | `WorkbenchBusinessConfig` 按稳定节点 id 索引，仅保存产品差异：Start `inputSchema`、Agent `agentCode/instruction/inputs/outputSchema/session/execution`、Condition `branches/defaultBranchId`、Join `waitFor/outputSchema`、Loop `mode/collection/condition/maxIterations/outputSchema`、Supervisor `goal/allowedAgents/maxSteps`、Human `title/assigneeRoles`、End `outputs`；草稿允许 Agent 字段暂空，发布时由编译器强制校验 |
| Conductor 执行定义 | `src/conductor.ts` | 与 Conductor 3.34.12 字段名一致的轻量投影：`WorkflowDef`、`WorkflowTask`、`TaskDef`、`TaskResult`、`WorkflowExecution`，`.passthrough()` 保留未知原生字段；常量 `WORKBENCH_AGENT_TASK_NAME = 'workbench_agent'`、`toConductorWorkflowName(workflowId) = ww_<id>` |

辅助契约：

- `src/refs.ts`：结构化引用 `ValueExpr`（`workflowInput/nodeOutput/loopItem/loopIndex/literal`）与 `ConditionRule`；`compileStructuredRef` 生成 `${workflow.input.x}` / `${nodeId.output.field}` / `${loopId.output.loopItem}` / `${loopId.output.loopIndex}`；`extractReferencesFromTemplate/Value`、`findInvalidReferences` 用于发布前校验。
- `src/visibility.ts`：基于控制结构数据流的可见变量分析，见第 3 节。
- `src/compiler.ts`：`compileWorkflowDraft(workflowId, version, canvas, business)` 生成 Conductor 原生 `WorkflowDef + TaskDef`；线性路径 `Start → Agent* → End`；非支持节点/分叉/回路/未接入节点抛 `UnsupportedCompileFeatureError`，契约非法/不可见引用抛 `CompileValidationError`。
- `src/schema.ts`：`SchemaField`、字段名校验、`validateValueAgainstSchema`（Worker 回写前校验真实输出）、`validateStartInput`。
- 数据库投影（`apps/backend/src/common/database/schema.ts`）：`workflows`（草稿画布、业务配置、`published_version`、`published_definition`、`published_snapshot`）与 `workflow_runs`（业务 Run 与 Conductor `workflowId` 关联）；运行状态不落库竞争，实时读取 Conductor 为唯一事实源。

## 3. 变量引用机制

- 保留已验证的 `TemplateBadgeInput` 与 `SchemaBuilder` 交互；底层存储统一为 Conductor 原生表达式 `${...}`，表达式前缀是稳定节点 id（如 `${agent_a.output.summary}`），**不是**节点显示名称。
- 展示层通过当前画布节点将 id 映射为标签（`Agent A.summary`）；重命名节点仅改 `label`，不改变存储表达式。输入 `@` 唤起自动补全，候选来自 `computeVariableVisibility`。
- 可见性不是简单图可达性，而是：
  - 以支配关系（必经路径）判断上游输出是否可见，实现条件分支/并行兄弟分支隔离、汇聚点取交集；
  - Join 之前的各分支输出不会泄漏到汇聚之后，除非 Join 显式声明 `outputSchema`；
  - Loop 体节点（`parentId` 指向 Loop）额外可见所属及外层 Loop 的 `${loop.output.loopItem}` / `${loop.output.loopIndex}`，但不可见该 Loop 自身输出；循环外不可见循环体内部节点输出；
  - 条件分支汇聚点只保留分支外必经变量；未显式声明的输出字段不暴露变量。
- 单元测试 `src/visibility.test.ts` 覆盖条件分支隔离、并行隔离与 Join 显式输出、循环作用域；`src/compiler.test.ts` 覆盖引用对齐、线性编译、不可见引用拒绝、未实现控制节点显式报错、输出约定校验（共 8 个用例全通过）。

## 4. 实际编译出的 Conductor 工作流定义（v3）

来自 `POST /api/workflows/:id/publish` 的返回，并已成功注册到 Conductor OSS 3.34.12：

```json
{
  "name": "ww_1533486e-fcb2-40a8-86fc-b92f190c0b16",
  "tasks": [
    {
      "name": "workbench_agent",
      "type": "SIMPLE",
      "description": "Agent A",
      "inputParameters": {
        "inputs": {
          "topic": "${workflow.input.topic}"
        },
        "agentCode": "calc-agent",
        "instruction": "围绕主题「${workflow.input.topic}」总结三条关键事实，每条不超过 25 字，输出到 summary 字段。",
        "outputSchema": [
          {
            "name": "summary",
            "type": "string",
            "required": true,
            "description": "三条关键事实摘要"
          }
        ]
      },
      "taskReferenceName": "agent_a"
    },
    {
      "name": "workbench_agent",
      "type": "SIMPLE",
      "description": "Agent B",
      "inputParameters": {
        "inputs": {
          "upstream": "${agent_a.output.summary}"
        },
        "agentCode": "review-agent",
        "instruction": "基于以下上游摘要给出不超过 60 字的最终结论，输出到 answer 字段：${agent_a.output.summary}（已确认）",
        "outputSchema": [
          {
            "name": "answer",
            "type": "string",
            "required": true,
            "description": "最终结论"
          }
        ]
      },
      "taskReferenceName": "agent_b"
    }
  ],
  "version": 3,
  "description": "Workbench Workflow 1533486e-fcb2-40a8-86fc-b92f190c0b16 v3",
  "schemaVersion": 2,
  "inputParameters": [
    "topic"
  ],
  "outputParameters": {
    "answer": "${agent_b.output.answer}",
    "summary": "${agent_a.output.summary}"
  }
}
```

同时注册的 `TaskDef`：`name: workbench_agent`、`retryCount: 0`、`timeoutSeconds: 360`、`responseTimeoutSeconds: 300`、`pollTimeoutSeconds: 60`、`timeoutPolicy: TIME_OUT_WF`。

## 5. 源码复用与自研边界

| 类别 | 内容 | 说明 |
| --- | --- | --- |
| 直接复用 | Conductor OSS 3.34.12 流程定义/调度/变量表达式/持久化；`@io-orkes/conductor-javascript` 客户端依赖；NestJS、Drizzle ORM、PostgreSQL、Zod；`@xyflow/react` 13；shadcn-admin 既有 UI 组件 | 不重复实现引擎状态机、任务队列、表单/按钮基础组件 |
| 适配复用 | Vercel Workflow Builder 的 `SchemaBuilder`、`TemplateBadgeInput`、`TemplateAutocomplete`（Apache-2.0，已保留署名注释） | 移除 Jotai/插件注册表，改为本项目 Editor 上下文；变量 token 改为 `${...}`；候选改为契约可见性分析 |
| 业务自研 | `packages/contracts`（三层契约、可见性、线性编译器）；后端 `workflows/executions/workers` 与 Conductor/ Workbench 适配器；Drizzle 表；最小闭环页面 | 只写 Workbench 产品差异与引擎集成，不新增一套通用流程 DSL |
| 暂未迁移 | `node-config-panel`、`workflow-toolbar`、`workflow-runs` 等完整模板组件 | 待本轮契约与闭环验证通过后再迁移，避免提前大规模开发 |

## 6. 真实执行测试证据

环境：本机 Conductor OSS 3.34.12（8080）+ PostgreSQL 16（5432）+ NestJS 后端与 Worker（3000）+ 前端（5173）。Agent 执行使用真实 DeepSeek Chat Completions（`AGENT_PROVIDER=deepseek`，真实网络调用，不是 mock）。Workbench 平台入口 A 适配器已实现，但本机缺少平台应用凭证与 `agentCode`，未做实联（见第 7 节）。

| 版本 | 业务工作流 ID | Conductor Workflow ID | Run ID | 输入 | 状态 | 结果摘要 |
| --- | --- | --- | --- | --- | --- | --- |
| v1 | `1533486e-fcb2-40a8-86fc-b92f190c0b16` | `beb428cc-f989-433a-9215-bb63540829f4` | `76839ca0-90ea-43a0-b3e4-094970ca89cb` | `{"topic":"2026 年新能源电池回收行业趋势"}` | COMPLETED | summary 三条行业事实；answer 综合结论；两任务 `agent_a/agent_b` 均 COMPLETED |
| v2 | 同上 | `82cc5a0d-0f84-4676-b9a4-887e39ab5e88` | `46735ade-80da-4328-ae20-11fc6dd7bfc1` | `{"topic":"低空经济2026趋势"}` | COMPLETED | 验证二次发布（任务定义更新接口修复后）与真实运行 |
| v3 | 同上 | `0aa72a6a-f4d5-45d5-963d-48d5876b1a72` | `f6a67181-cb92-43e4-a57f-5bb4f1d81467` | `{"topic":"2026年人形机器人量产趋势"}` | COMPLETED | summary：特斯拉 Optimus 2026 启动量产、国内厂商加速交付、核心零部件产能瓶颈；answer：人形机器人量产临近：特斯拉2026年启动量产，国内厂商加速小批量交付，核心零部件产能成关键瓶颈。 |

v3 任务级回显（`GET /api/runs/:runId` 实时读取 Conductor）：

- `agent_a` 的 `instruction` 中 `${workflow.input.topic}` 被替换为 `2026年人形机器人量产趋势`，`inputs.topic` 同样替换；输出 `{"summary":"1. 特斯拉Optimus计划2026年启动量产；2. 宇树、智元等国内厂商加速小批量交付；3. 核心零部件产能成量产关键瓶颈"}`。
- `agent_b` 的 `instruction` 中 `${agent_a.output.summary}` 被替换为上游真实输出，`inputs.upstream` 同步传递；输出 `{"answer":"人形机器人量产临近：特斯拉2026年启动量产，国内厂商加速小批量交付，核心零部件产能成关键瓶颈。"}`。
- 最终 `outputParameters` 解析出 `summary` 与 `answer` 两个顶层字段。

前端浏览器验证（`/workflow-editor-spike`）：

1. 画布显示 开始 / Agent A / Agent B / 结束，选中 Agent B 时指令显示 badge `Agent A.summary`，可见变量列表含 `${agent_a.output.summary}`。
2. 键盘在指令末尾追加 `（已确认）` → 保存草稿 revision 5 → 刷新后重新选中 Agent B，badge `Agent A.summary` 与追加文本均保留；通过 API 核对底层保存值为 `基于以下上游摘要给出不超过 60 字的最终结论，输出到 answer 字段：${agent_a.output.summary}（已确认）`（稳定 id 表达式，不是显示名）。
3. 点击“发布到 Conductor”显示 `已发布 v3`，页面展示实际编译的 WorkflowDef，无错误提示。
4. 输入 `{"topic":"低空经济2026趋势"}` 运行并轮询至 `COMPLETED`，页面回显两个任务的输入/输出与最终输出。

浏览器验证过程中发现并修复的真实缺陷：`PUT /api/metadata/taskdefs` 在 Conductor 3.34.12 接收单个 `TaskDef` 对象而创建 `POST` 接收数组；原先统一传数组导致二次发布 502/500，已改为按接口语义区分并以 v2/v3 发布复验通过。

构建与测试：

- `pnpm build`：`@workbench-workflow/contracts`、`@workbench-workflow/backend`、`@workbench-workflow/frontend` 全部通过。
- `pnpm test`：后端 1 个测试通过；`pnpm --filter @workbench-workflow/contracts test`：8 个测试通过（可见性 3 + 编译/引用/校验 5）。
- 数据库迁移：`apps/backend/drizzle/0000_init.sql` 已应用（`workflows`、`workflow_runs`）。

## 7. 未验证事项与后续

1. **Workbench 平台实联未验证**：本机无 `WORKBENCH_ORIGIN`、`WORKBENCH_ACCESS_TOKEN` 与应用绑定的 `agentCode`；`WorkbenchPlatformAdapter` 已按入口 A 契约实现（chat → 同源 resultUrl 轮询 → answer JSON 解析），需平台凭证后补真实联调。平台无 cancel/Agent 目录接口，仍以 `UnsupportedCapabilityError` 显式暴露。
2. **控制类节点编译未实现**：Condition/Parallel/Join/Loop/Supervisor/Human 已完成原生探针验证与契约/映射，后续按本契约实现编译与可见性联动；Loop 的前轮反馈、集合遍历并行/部分失败策略、Human 待办分配与表单需业务层补齐。
3. **完整编辑器组件未迁移**：本轮仅验证最小闭环；通过后按需迁移 `node-config-panel`、`workflow-toolbar`、`workflow-runs`。
4. **环境配置**：`AGENT_PROVIDER=deepseek` 仅用于本机真实 LLM 验证，不等同于 Workbench 平台身份/会话验收；平台环境应配置 `AGENT_PROVIDER=platform` 与平台凭证。
