# AGENTS.md

## 项目定位

Workbench 内部的 Agent 协作编排 APP。组装优先（Application-first / Reuse-first）：
- 前端底座：shadcn-admin，组件通过官方 shadcn CLI / skill 引入，不手写已有成熟组件
- 流程引擎：Conductor OSS，调度、循环、并行、重试等通用能力不重复实现
- Agent 执行与身份：Workbench 平台，通过适配口接入，不重复实现 Agent Runtime / Session
- 后端：NestJS 模块化单体，只写业务集成与产品差异

## 目录与职责

- `apps/frontend`：产品界面唯一前端服务
- `apps/backend/src/workflows`：工作流元数据、版本、分享、能力开放
- `apps/backend/src/agents`：Agent 资源与引用关系
- `apps/backend/src/executions`：执行投影与运行控制（Conductor 执行业务元数据落库）
- `apps/backend/src/triggers`：手动、定时、事件、外部调用触发适配
- `apps/backend/src/integrations/conductor`：Conductor 适配，业务模块不得直接拼装引擎请求
- `apps/backend/src/integrations/workbench`：Workbench 适配，业务模块只依赖 `WORKBENCH_PORT`
- `apps/backend/src/workers`：Conductor Worker，调用真实 Agent 并回传结果
- `packages/contracts`：前后端共享的 DSL 与 Zod 契约

## 约束

1. 端口唯一来源：`docs/00-工程规范/端口规范.md`，禁止换端口重复启同类服务。
2. 不使用演示数据、Mock 数据或虚假执行结果填充界面与统计。
3. 未开放的 Workbench 能力通过 `UnsupportedCapabilityError` 显式暴露，不伪造实现。
4. 草稿、正式版本、测试与正式运行严格区分；正式执行固定发布版本。
5. 不引入第二套工作流状态机、任务队列或用户体系。

## 前端产品设计与开发规范

所有前端开发任务必须使用 `Interface Design` 与 `shadcn` 官方 Skills，并按以下三个阶段执行；Skill 调用与体验验收是强制开发规则，不是可选项。

### 三个阶段

1. **产品与 UX 设计（Interface Design）**：明确每个功能/页面的职责、何时使用、用户操作路径、信息架构、布局与交互流程。
2. **前端开发（shadcn）**：按已确认的设计与页面结构，复用官方实现，接入真实业务能力。
3. **体验验收**：在真实浏览器中操作，检查完整用户任务与设计一致性。

涉及多个页面的开发任务，应先统一完成整体 UX 设计，再进入实现，避免逐页面设计与反复返工。

### 设计要求

- 从产品视角和用户任务出发，禁止直接根据后端接口或数据结构组织界面（例如触发逻辑属于工作流开始节点的配置，不因后端存在独立模块而单开页面）。
- 开发前统一确定页面职责、信息架构、布局与交互流程。
- 遵循渐进式披露、上下文操作、信息层级与全局设计一致性原则；首屏不暴露工程术语、UUID/revision 与原始 JSON 配置。
- 禁止无意义的卡片、容器、边框及功能堆砌。
- 每个页面必须覆盖加载、空数据、筛选无结果、异常、禁用/处理中、成功/失败反馈；不使用演示数据或伪造状态。

### 实现要求

- 严格遵循 shadcn 官方 Skill（`.agents/skills/shadcn/SKILL.md`）与官方文档，主题与别名以 `apps/frontend/components.json` 为准。
- 优先复用完整页面、Blocks 和官方组件；禁止重复实现已有的通用组件与交互能力。
- 业务代码仅负责业务逻辑、数据适配及必要的领域扩展，不把业务逻辑侵入通用组件。
- 数据以真实接口与契约为唯一事实源，禁止以 Mock、硬编码统计或虚假成功态替代真实能力。

### 验收要求

- 必须通过真实浏览器验证完整用户操作流程，检查布局、交互、响应式与各类业务状态（桌面/平板/手机、浅色/深色、加载/空/异常/禁用/成功失败）。
- 检查三视口下无横向裁切、主操作可见、键盘与焦点可用、无阻断级 console error。
- 禁止仅以功能实现、构建成功或测试通过作为产品体验验收依据。
- 交付时必须如实列出：使用的 Skill 与各阶段产出、真实浏览器验证证据、未通过项与剩余风险；不得把未执行的检查写成通过。
- 体验验收应独立于实现者自评：实现完成后重新以用户视角走查，发现问题先修再交付。

暂时不引入 gstack、额外设计 Agent 或复杂设计文档体系；先验证 `Interface Design` 与 `shadcn` 两个 Skill 是否满足实际需求，不足再补充。

## 验证

```bash
pnpm build
pnpm test
docker compose -f infrastructure/docker-compose.yml up -d
curl http://localhost:8080/health
```
