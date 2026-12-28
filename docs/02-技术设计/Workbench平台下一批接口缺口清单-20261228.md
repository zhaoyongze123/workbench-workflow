# Workbench 平台下一批接口与能力缺口清单（2026-12-28 联调版）

> **用途**：可直接同步给 Workbench 平台后端与 `@basilos-ai/workbench-sdk` 研发的**增量需求清单**。  
> **联调基线**：2026-12-28 已在 Staging（`https://dev.workbench.aos.work`）完成 **CAP-01～CAP-06 基础链路实测**（Agent 目录、异步调用与 SSE、产物下载、离线委托授权、取消执行、站内信 Action Card 与双向回调均已跑通）。本文档仅列出**当前仍阻塞真实业务闭环的平台侧缺口与后续增强项**；完整历史规格见 [Workbench平台能力依赖与接口缺口清单.md](./Workbench平台能力依赖与接口缺口清单.md)。

---

## 一、一页速查表

| 编号 | 事项 | 优先级 | 是否阻塞主闭环 | 核心诉求（一句话） | 对应能力域 |
| --- | --- | --- | --- | --- | --- |
| **GAP-01** | **离线委托「全自动免交互（Full-Access）」执行模式** | **P0** | **是（当前唯一强阻塞）** | 只要委托人已安装对应 App，后台委托调用直接静默放行，不需要任何授权或二次确认 | CAP-04 / Runtime |
| **GAP-02** | **附件与跨会话产物引用输入（`artifactRefs`）** | **P0/P1** | 影响多 Agent 协同 | `invokeAgent` 支持挂载上游产物 `outputId` 或内部文件资产，跨会话只读传递 | CAP-03 / CAP-02 |
| **GAP-03** | **阻塞/缺业务信息交互卡片增强与人工恢复** | **P1** | 影响人机协同体验 | 站内信卡片支持「选项选择 + 自定义输入」；支持收集用户输入后恢复执行 | CAP-06 / CAP-02 |
| **GAP-04** | **A 通道透出 Chat 端（C 通道）完整前端信息流** | **P1（可选）** | 否（体验增强） | 将 `runtime-sse-broker` 已有的工具调用、思考/分段事件流开放给 A 通道 SSE | CAP-02 |

---

## 二、本次核心缺口详情

### GAP-01 `[P0 · 阻塞]` 离线委托「全自动免交互（Full-Access）」执行模式

#### 1. 实测现象
在 Staging 使用已批准的离线委托 `asDelegatedUser(grantId)` 调用已安装 Agent（实测 `runId: 395861501673762816`）执行 `workbench_action_execute`（如 `studio.skill.list`）时，即使委托人已安装 Studio 并授权过，平台仍返回 `requires_authorization`（若 Agent 开启 `request_user_input`，则会卡在 `interactionRequired: true` 挂起）。

#### 2. 精确诉求
- **全自动放行规则**：在离线委托 / 后台工作流执行模式下，**只要委托人已安装对应 App（且角色有权访问该 App），Agent 调用其 Action 时应自动静默放行**，**不需要**先在 Chat 触发授权，也**不允许**弹出或返回任何形式的人工确认/二次授权拦截（类似 Codex Full-Access 模式）。
- **明确机器错误码规范**（只拦真正的缺失项，立即失败不挂起）：
  1. 委托人**未安装目标 App**（或无权访问该 App）→ 返回明确错误码（如 `APP_NOT_INSTALLED` / `APP_FORBIDDEN`）；
  2. 委托人**未在 Explore 安装目标 Agent** → 返回明确错误码（如 `AGENT_NOT_INSTALLED`），替代当前模糊的 `400 Agent or version not found.`；
  3. 离线委托已撤销或过期 → 返回 `DELEGATION_REVOKED` / `DELEGATION_EXPIRED`（`401` / `403`）。

#### 3. 验收标准
委托人仅在 Explore 安装 Agent 与 Studio / OA App（不在 Chat 里手动跑授权流程），由 Workflow 后台通过 `asDelegatedUser(grantId)` 触发「Studio 采集 → 核验循环 → OA 审批」闭环，全程无 `requires_authorization` / `interactionRequired` 阻断，直接跑通。

---

### GAP-02 `[P0/P1 · 多 Agent 协同]` 附件与跨会话产物引用输入（`artifactRefs`）

#### 1. 现状与问题
平台已交付产物列表与下载（`listAgentRunOutputs` / `getOutput` / `downloadOutput`），但 A 通道 `POST .../chat` 目前仅支持公网 HTTPS `attachments`，无法把上游 Agent 生成的产物或 Studio Library 等内部文件直接挂进下游 Agent 沙箱。

#### 2. 精确诉求
- 在 A 通道 `POST /basilcraw/api/application/v1/agents/{agentCode}/chat`（及 SDK `invokeAgent`）中支持 `artifactRefs`（或等价内部附件引用字段）：
  ```json
  "artifactRefs": [
    { "outputId": "out_01J...", "alias": "expense_items.xlsx", "accessMode": "read" }
  ]
  ```
- 平台校验当前调用身份/委托人对该产物或资产文件的读取权限后，将其**只读挂载**至下游独立 Agent 会话中；无权访问返回 `403`，不存在返回 `404`。

#### 3. 验收标准
Agent A 在独立会话生成的 Excel/PDF 产物，Workflow 仅传 `outputId` 给独立的 Agent B，Agent B 可直接读取文件内容并完成分析，无需 APP 侧中转下载上传。

---

### GAP-03 `[P1 · 人机协作]` 阻塞/缺业务信息交互卡片增强与人工恢复

#### 1. 现状与边界
- **已就绪**：CAP-06 站内信 Action Card 已支持**最多 5 个动作按钮（可表达离散选项）+ 每按钮最多 5 个 `text` / `textarea` 自定义输入项**；Workflow 侧也已落地双端站内信与「从断点继续」能力。
- **剩余缺口**：
  1. **卡片控件增强（轻改动）**：当阻塞需要用户「在预设项中选择（如 `select` / `radio`）并附带自定义输入」时，扩展 `NotificationActionDefinition.inputFields` 支持 `type: 'select' | 'radio'`（附 `options: Array<{ label: string; value: string }>`）与 `textarea`。
  2. **挂起恢复接口（二选一）**：
     - **方案 A（平台原生续接同一轮会话）**：A 通道补充 `POST .../runs/{runId}/interactions/{interactionId}`（SDK `submitAgentInteraction`），将用户在站内信卡片选择/填写的 `answers` 回传给处于 `waiting_human` 的 Agent 轮次继续执行。
     - **方案 B（轻量兜底，无需改 Agent Runtime）**：保持现有 `_blocked` 断点中止，Workflow 通过站内信卡片收集人工补充信息后，以「人工补充上下文 + 从断点重跑该节点」承接。

#### 2. 验收标准
Agent 因缺少业务参数阻塞时，用户可在站内信卡片直接选择预设项或填写自定义文本并提交，流程可自动带入该信息从阻塞点继续跑通。

---

### GAP-04 `[P1 · 可选体验增强]` A 通道透出 Chat 端（C 通道）完整前端信息流

#### 1. 现状与原因
平台内部 `runtime-sse-broker`（Chat 前端使用的 C 通道）**已经完整生成** `tool.started` / `tool.completed` / `tool.failed`（含工具名、入参、出参、耗时、错误）及思考/分段展示事件，仅在 `public-agent-http.ts` 的 `projectPublicEvent` 中被过滤。

#### 2. 精确诉求（可选）
- 在 `projectPublicEvent` 中放开（或通过 SSE Query 开关参数如 `includeRichEvents=true` 按需放开）C 通道已有前端信息流，使 A 通道与 SDK `streamAgentRunEvents` / `listAgentRunEvents` 能拿到与 Chat 端一致的详细工具轨迹与执行过程。

#### 3. 验收标准
Workflow 执行详情面板订阅 A 通道 SSE 时，可实时展示 Agent 正在调用的 Studio/OA 工具名称、耗时与结果卡片，无需二次适配新协议。

---

## 三、附：原清单中其余 2 项非阻塞 / 远期项

| 能力 | 优先级 | 说明 |
| --- | --- | --- |
| **CAP-02 其余增强** | P1（非阻塞） | ① A 通道 `chat` 原生 `outputSchema` / `context` 字段（Workflow 目前已在 Prompt 协议层兜底）；② `GET .../conversations/{conversationId}/turns` 多轮历史直查 |
| **CAP-07 统一事件中心** | P2（远期生态） | 支持 OA 审批通过（`oa.approval.approved`）等跨 App 业务事件自动触发工作流（过渡期用 Webhook 触发器替代） |

---

## 四、建议联调与交付顺序

1. **优先交付 GAP-01（P0）**：打通离线委托 Full-Access 免交互放行，即可立刻跑通 Workflow 首个完整真实业务闭环（Studio 数据采集 → 完整性核验循环 → OA 审批发起）。
2. **随后推进 GAP-02 → GAP-03 → GAP-04**：依次补齐跨 Agent 产物附件传递、缺信息人工确认卡片恢复、以及执行过程可观测对齐 Chat 端体验。
