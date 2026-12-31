FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.1.2 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY vendor ./vendor
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/backend/package.json ./apps/backend/package.json

RUN pnpm install --frozen-lockfile --filter @workbench-workflow/contracts... --filter @workbench-workflow/backend...

COPY packages/contracts ./packages/contracts
COPY apps/backend ./apps/backend

RUN pnpm --filter @workbench-workflow/contracts run build && \
    pnpm --filter @workbench-workflow/backend run build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/contracts ./packages/contracts
COPY --from=builder /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=builder /app/apps/backend/dist ./apps/backend/dist
COPY --from=builder /app/apps/backend/drizzle ./apps/backend/drizzle
COPY --from=builder /app/apps/backend/scripts ./apps/backend/scripts
COPY --from=builder /app/apps/backend/package.json ./apps/backend/package.json

RUN mkdir -p /app/artifacts

WORKDIR /app/apps/backend
EXPOSE 3000

CMD ["sh", "-c", "node scripts/migrate.mjs && exec node dist/main"]
