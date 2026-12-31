FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.1.2 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY vendor ./vendor
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/frontend/package.json ./apps/frontend/package.json

RUN pnpm install --frozen-lockfile --filter @workbench-workflow/contracts... --filter @workbench-workflow/frontend...

COPY packages/contracts ./packages/contracts
COPY apps/frontend ./apps/frontend

RUN pnpm --filter @workbench-workflow/contracts run build && \
    pnpm --filter @workbench-workflow/frontend run build

FROM nginx:1.27-alpine AS runtime

COPY infrastructure/docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/frontend/dist /usr/share/nginx/html

EXPOSE 3109
