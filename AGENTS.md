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

## 验证

```bash
pnpm build
pnpm test
docker compose -f infrastructure/docker-compose.yml up -d
curl http://localhost:8080/health
```
