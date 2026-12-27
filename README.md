# Workbench Workflow

Workbench 内部的 Agent 协作编排 APP。以 shadcn-admin 为前端底座、NestJS 为业务集成层、Conductor OSS 为流程引擎、Workbench 平台为 Agent 执行与身份来源，只自研产品差异与业务胶水代码。

## 目录结构

```text
workbench-workflow/
├── apps/
│   ├── frontend/              # shadcn-admin（Vite + TanStack Router + React Flow UI）
│   └── backend/               # NestJS 业务集成层
├── packages/
│   └── contracts/             # 前后端共享契约（工作流 DSL、Zod schema）
├── infrastructure/
│   ├── docker-compose.yml     # Conductor 本地环境
│   └── docker/conductor/      # Conductor 配置
├── docs/
│   ├── 00-工程规范/端口规范.md
│   └── 01-产品设计/           # 产品定义、概念模型、用户场景、PRD
├── AGENTS.md
└── README.md
```

## 初始化

前置：Node ≥ 22、pnpm（版本见 `package.json` 的 `packageManager`）、Docker、本机 PostgreSQL 16（`127.0.0.1:5432`）。

```bash
# 1. 安装依赖
pnpm install

# 2. 一次性建库（本机已存在则跳过）
psql -h 127.0.0.1 -p 5432 -U mac -d postgres \
  -c "CREATE ROLE workflow LOGIN PASSWORD 'workflow';" \
  -c "CREATE DATABASE workbench_workflow OWNER workflow;"

# 3. 启动 Conductor（复用本机共享 PostgreSQL）
docker compose -f infrastructure/docker-compose.yml up -d
curl http://localhost:8080/health

# 4. 确认 DATABASE_URL 指向目标环境的业务库，首次启动和升级前执行迁移
pnpm db:migrate

# 5. 前端（http://localhost:5173）
pnpm dev:frontend

# 6. 后端（http://localhost:3000，Swagger 在 /docs）
pnpm dev:backend
```

端口规范见 [docs/00-工程规范/端口规范.md](./docs/00-工程规范/端口规范.md)。

## 常用命令

```bash
pnpm build              # 构建所有 workspace
pnpm test               # 契约和后端单元测试
pnpm dev:frontend       # 前端开发服务
pnpm dev:backend        # 后端开发服务
```

## 运行与升级

- 保存草稿必须传 `expectedDraftRevision`。冲突返回 HTTP 409，保留当前编辑内容。发布和正式运行分别用 `expectedDraftRevision`、`expectedVersion` 核对用户确认的版本。
- 迁移 0010 为执行检索增加状态索引。首次筛选会分批从 Conductor 同步历史状态。旧测试记录缺少当次快照时只能查看真实任务。
- 正式启动先写触发记录，再以记录 ID 作为 Conductor 的 `correlationId`。启动结果未知时自动核对，包括已结束的运行。查不到唯一结果时保留“结果待核对”，请按记录 ID 在引擎侧核实，避免直接补发。拒绝并发的工作流在结果确认前会阻止新启动。
- 对外能力的委托用户须为流程所有者。应用身份默认无权限。后端环境变量 `WORKFLOW_CAPABILITY_APP_GRANTS` 接受 JSON 数组，每项需同时匹配 `capabilityKey`、`ownerUserId`、`appId`。配置格式错误或存在重复项时拒绝应用身份。请按环境分别配置授权。

## 隔离回归

先将 `WORKFLOW_TEST_DATABASE_URL` 指向独立空 PostgreSQL 库。这两组测试使用真实连接池和隔离的引擎适配器，不启动 Agent。

```bash
DATABASE_URL="${WORKFLOW_TEST_DATABASE_URL:?请指定独立空测试库}" pnpm db:migrate
pnpm --filter @workbench-workflow/backend exec vitest run --config vitest.config.e2e.ts test/version-consistency.e2e-spec.ts test/execution-consistency.e2e-spec.ts
```
