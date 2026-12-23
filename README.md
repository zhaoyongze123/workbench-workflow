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

前置：Node ≥ 22、pnpm（`packageManager` 自动切换 12.23.0）、Docker、本机 PostgreSQL 16（`127.0.0.1:5432`）。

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

# 4. 前端（http://localhost:5173）
pnpm dev:frontend

# 5. 后端（http://localhost:3000，Swagger 在 /docs）
pnpm dev:backend
```

端口规范见 [docs/00-工程规范/端口规范.md](./docs/00-工程规范/端口规范.md)。

## 常用命令

```bash
pnpm build              # 构建所有 workspace
pnpm test               # 运行所有测试
pnpm dev:frontend       # 前端开发服务
pnpm dev:backend        # 后端开发服务
```
