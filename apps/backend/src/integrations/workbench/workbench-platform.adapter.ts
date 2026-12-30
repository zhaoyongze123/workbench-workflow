import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { WorkbenchError } from '@basilos-ai/workbench-sdk';
import { DATABASE, type Database } from '../../common/database/database.module.js';
import { agentExecutions } from '../../common/database/schema.js';
import {
  buildAgentUserMessage,
  parseAgentOutputText,
} from './agent-message.js';
import {
  normalizeAgentStreamEvent,
  parseSseEventStream,
  type AgentStreamEvent,
} from './agent-sse-parser.js';
import {
  PlatformIntegrationError,
  classifyHttpStatus,
  sanitizePlatformMessage,
} from './platform-error.js';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';
import {
  UnsupportedCapabilityError,
  type AgentCallerContext,
  type AgentConversationTurnsPage,
  type AgentExecutionHandle,
  type AgentExecutionRequest,
  type AgentExecutionResult,
  type AgentOutputDownload,
  type AgentRunEventsPage,
  type AgentRunOutputSummary,
  type AgentRunOutputsPage,
  type AgentSummary,
  type WorkbenchPort,
} from './workbench.port.js';

const idStringSchema = z.union([z.string(), z.number()]).transform(String);

const workbenchAgentItemSchema = z.object({
  agentCode: z.string().min(1).optional(),
  code: z.string().min(1).optional(),
  id: idStringSchema.optional(),
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  status: z.enum(['active', 'disabled', 'archived']).optional(),
  version: z.string().optional(),
  supportsConversation: z.boolean().optional(),
});

const workbenchAgentsPageSchema = z.object({
  items: z.array(workbenchAgentItemSchema),
  nextCursor: z.string().nullable().optional().default(null),
  hasMore: z.boolean().optional().default(false),
});

const workbenchAcceptedSchema = z.object({
  conversationId: idStringSchema,
  runId: idStringSchema,
  status: z.string().min(1),
  resultUrl: z.string().min(1).optional(),
  streamUrl: z.string().optional(),
});

const workbenchUsageSchema = z
  .object({
    inputTokens: z.string().nullable().optional(),
    outputTokens: z.string().nullable().optional(),
    totalTokens: z.string().nullable().optional(),
    cacheReadTokens: z.string().nullable().optional(),
    cacheWriteTokens: z.string().nullable().optional(),
    cachedTokens: z.string().nullable().optional(),
    credits: z.string().nullable().optional(),
    partial: z.boolean().optional(),
  })
  .optional();

const workbenchResultSchema = z.object({
  conversationId: idStringSchema,
  runId: idStringSchema,
  status: z.string().min(1),
  answer: z.string().optional(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  retryable: z.boolean().nullable().optional(),
  modelId: idStringSchema.nullable().optional(),
  modelName: z.string().nullable().optional(),
  agentVersion: z.string().optional(),
  interactionRequired: z.boolean().optional(),
  runUsage: workbenchUsageSchema,
  conversationUsage: workbenchUsageSchema,
});

const workbenchRunEventsPageSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  nextCursor: z.string().nullable().optional().default(null),
  hasMore: z.boolean().optional().default(false),
});

const workbenchConversationTurnSchema = z.object({
  runId: idStringSchema,
  status: z.string().min(1),
  question: z.string(),
  answer: z.string().nullable().optional().default(null),
});

const workbenchConversationTurnsPageSchema = z.object({
  items: z.array(workbenchConversationTurnSchema),
  nextCursor: z.string().nullable().optional().default(null),
  hasMore: z.boolean().optional().default(false),
});

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const workbenchOutputItemSchema = z.object({
  outputId: idStringSchema.optional(),
  id: idStringSchema.optional(),
  name: z.string().min(1).optional(),
  fileName: z.string().min(1).optional(),
  mimeType: z.string().optional(),
  contentType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  size: z.number().int().nonnegative().optional(),
  createdAt: z.string().optional(),
});

const workbenchOutputsPageSchema = z.object({
  items: z.array(workbenchOutputItemSchema),
  nextCursor: z.string().nullable().optional().default(null),
  hasMore: z.boolean().optional().default(false),
});

const workbenchEnvelopeSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  data: z.unknown(),
});

const ACTIVE_STATUSES = new Set([
  'queued',
  'running',
  'streaming',
  'recovering',
  'paused',
]);

export function normalizeIdempotencyKey(raw: string): string {
  const trimmed = raw.trim();
  const sanitized = trimmed.replace(/[^A-Za-z0-9._:-]/g, '_');
  if (sanitized.length >= 1 && sanitized.length <= 128) {
    return sanitized;
  }
  if (!sanitized) {
    return randomUUID();
  }
  const digest = createHash('sha256').update(trimmed).digest('hex').slice(0, 16);
  return `${sanitized.slice(0, 111)}:${digest}`;
}

function isValidSdkId(value: string): boolean {
  return (
    /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
  );
}

/**
 * Workbench 平台官方 SDK 适配器（CAP-01 / CAP-02 / CAP-03 / CAP-05）：
 * - 全部通过 @basilos-ai/workbench-sdk 的 platform(caller) 调用平台接口；
 * - 支持在线用户委托（userContext）、离线委托（offlineGrantId）与应用身份（asService）三种调用主体；
 * - 使用 PostgreSQL agent_executions 持久化远端执行关联与幂等状态，确保 Worker 重启或重试时可恢复查询；
 * - 使用 Zod 严格校验平台响应结构，不满足契约时抛出 CONTRACT_MISMATCH。
 */
@Injectable()
export class WorkbenchPlatformAdapter implements WorkbenchPort {
  constructor(
    private readonly config: ConfigService,
    private readonly sdkBridge: WorkbenchSdkBridge,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  private get requestTimeoutMs(): number {
    const raw = Number(this.config.get<string>('WORKBENCH_TIMEOUT_MS') ?? '30000');
    return Number.isFinite(raw) && raw > 0 ? raw : 30000;
  }

  private get origin(): string {
    const origin = this.sdkBridge.getWorkbenchOrigin();
    if (!origin) {
      throw new PlatformIntegrationError(
        'APP_UNAUTHORIZED',
        '尚未配置 Workbench 平台地址，无法调用平台 Agent',
      );
    }
    return origin;
  }

  private async resolveStoredCaller(
    executionId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentCallerContext | undefined> {
    if (caller?.offlineGrantId || caller?.userContext) {
      return caller;
    }
    const [row] = await this.db
      .select({
        authMode: agentExecutions.authMode,
        delegationGrantId: agentExecutions.delegationGrantId,
      })
      .from(agentExecutions)
      .where(eq(agentExecutions.remoteRunId, executionId))
      .limit(1);
    if (row?.delegationGrantId) {
      return { offlineGrantId: row.delegationGrantId };
    }
    return caller;
  }

  private async withAgentPlatform(
    caller: AgentCallerContext | undefined,
    scopes: string[],
    fn: (
      api: Awaited<ReturnType<WorkbenchSdkBridge['resolveAgentPlatform']>>,
    ) => Promise<Response>,
  ): Promise<Response> {
    try {
      const api = await this.sdkBridge.resolveAgentPlatform(caller, scopes);
      const res = await fn(api);
      if (res.status === 401 && caller?.offlineGrantId) {
        this.sdkBridge.evictDelegatedCaller(caller.offlineGrantId);
        const refreshed = await this.sdkBridge.resolveAgentPlatform(caller, scopes);
        return fn(refreshed);
      }
      return res;
    } catch (error) {
      if (
        caller?.offlineGrantId &&
        error instanceof WorkbenchError &&
        (error.code === 'consent_required' || error.code === 'invalid_token')
      ) {
        this.sdkBridge.evictDelegatedCaller(caller.offlineGrantId);
        const refreshed = await this.sdkBridge.resolveAgentPlatform(caller, scopes);
        return fn(refreshed);
      }
      throw error;
    }
  }

  async listAgents(caller?: AgentCallerContext): Promise<AgentSummary[]> {
    const results: AgentSummary[] = [];
    let cursor: string | undefined;

    for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
      const response = await this.withAgentPlatform(
        caller,
        ['agents.read'],
        (api) =>
          api.listAgents({
            status: 'active',
            limit: 100,
            ...(cursor ? { cursor } : {}),
          }),
      );
      const page = await this.parseEnvelope(response, workbenchAgentsPageSchema);
      for (const item of page.items) {
        const id = item.agentCode ?? item.code ?? item.id;
        if (!id) continue;
        results.push({
          id,
          name: item.name,
          description: item.description ?? undefined,
          status: item.status,
          version: item.version,
          supportsConversation: item.supportsConversation,
        });
      }
      if (!page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
    }

    return results;
  }

  async getAgent(
    agentId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentSummary | null> {
    const response = await this.withAgentPlatform(caller, ['agents.read'], (api) =>
      api.getAgent(agentId),
    );
    if (response.status === 404) {
      return null;
    }
    const item = await this.parseEnvelope(response, workbenchAgentItemSchema);
    const id = item.agentCode ?? item.code ?? item.id ?? agentId;
    return {
      id,
      name: item.name,
      description: item.description ?? undefined,
      status: item.status,
      version: item.version,
      supportsConversation: item.supportsConversation,
    };
  }

  async executeAgent(
    request: AgentExecutionRequest,
    caller?: AgentCallerContext,
  ): Promise<AgentExecutionHandle> {
    const rawKey = request.idempotencyKey?.trim() || randomUUID();
    const idempotencyKey = normalizeIdempotencyKey(rawKey);

    // 1. 先检查持久化记录：若远端已受理，直接恢复句柄而不是重复提交
    const [existing] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existing) {
      if (
        existing.remoteRunId &&
        (existing.status === 'running' || existing.status === 'succeeded')
      ) {
        return {
          executionId: existing.remoteRunId,
          sessionId: existing.conversationId ?? undefined,
        };
      }
      if (
        existing.status === 'submitting' ||
        existing.status === 'unknown_submit_outcome'
      ) {
        throw new PlatformIntegrationError(
          'CONTRACT_MISMATCH',
          '远端 Agent 提交结果不明确，已阻止重复提交以避免产生重复业务副作用',
        );
      }
    }

    const requestId = existing?.requestId || randomUUID();
    const message = buildAgentUserMessage(request);
    const authMode = caller?.offlineGrantId
      ? 'offline_delegation'
      : caller?.userContext
        ? 'user_delegated'
        : 'application';
    const delegationGrantId = caller?.offlineGrantId ?? null;

    const now = new Date();
    await this.db
      .insert(agentExecutions)
      .values({
        idempotencyKey,
        requestId,
        conductorWorkflowId: request.conductorWorkflowId ?? '',
        conductorTaskId: request.conductorTaskId ?? '',
        nodeId: request.nodeId ?? '',
        agentCode: request.agentId,
        inputMessage: message,
        authMode,
        delegationGrantId,
        status: 'submitting',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentExecutions.idempotencyKey,
        set: {
          requestId,
          inputMessage: message,
          authMode,
          delegationGrantId,
          status: 'submitting',
          lastError: null,
          updatedAt: now,
        },
      });

    let response: Response;
    try {
      response = await this.withAgentPlatform(caller, ['agents.invoke'], (api) =>
        api.invokeAgent(
          request.agentId,
          {
            message,
            ...(request.session === 'run' && request.sessionId
              ? { conversationId: request.sessionId }
              : {}),
          },
          idempotencyKey,
        ),
      );
    } catch (error) {
      await this.db
        .update(agentExecutions)
        .set({
          status: 'unknown_submit_outcome',
          lastError:
            error instanceof Error ? error.message.slice(0, 1000) : String(error),
          updatedAt: new Date(),
        })
        .where(eq(agentExecutions.idempotencyKey, idempotencyKey));
      throw error;
    }

    let accepted: z.infer<typeof workbenchAcceptedSchema>;
    try {
      if (response.status === 404) {
        throw new PlatformIntegrationError(
          'RESOURCE_NOT_FOUND',
          `未找到智能体「${request.agentId}」或该智能体未对当前应用开放，请在节点属性中重新选择可用的 Workbench Agent`,
        );
      }
      accepted = await this.parseEnvelope(response, workbenchAcceptedSchema);
    } catch (error) {
      const classified =
        error instanceof PlatformIntegrationError ? error : null;
      if (classified?.retryable) {
        await this.db
          .delete(agentExecutions)
          .where(eq(agentExecutions.idempotencyKey, idempotencyKey));
      } else {
        await this.db
          .update(agentExecutions)
          .set({
            status: 'failed',
            lastError:
              error instanceof Error
                ? error.message.slice(0, 1000)
                : String(error),
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, idempotencyKey));
      }
      throw error;
    }

    const origin = this.sdkBridge.getWorkbenchOrigin();
    let resolvedResultUrl: string | null = null;
    if (accepted.resultUrl && origin) {
      const resultUrl = new URL(accepted.resultUrl, origin);
      if (resultUrl.origin !== origin) {
        throw new PlatformIntegrationError('CONTRACT_MISMATCH');
      }
      resolvedResultUrl = resultUrl.toString();
    }

    let resolvedStreamUrl: string | null = null;
    if (accepted.streamUrl && origin) {
      const streamUrl = new URL(accepted.streamUrl, origin);
      if (streamUrl.origin !== origin) {
        throw new PlatformIntegrationError('CONTRACT_MISMATCH');
      }
      resolvedStreamUrl = streamUrl.toString();
    }

    await this.db
      .update(agentExecutions)
      .set({
        remoteRunId: accepted.runId,
        conversationId: accepted.conversationId,
        resultUrl: resolvedResultUrl,
        streamUrl: resolvedStreamUrl,
        status: 'running',
        updatedAt: new Date(),
      })
      .where(eq(agentExecutions.idempotencyKey, idempotencyKey));

    return { executionId: accepted.runId, sessionId: accepted.conversationId };
  }

  async getExecution(
    executionId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentExecutionResult> {
    const [state] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.remoteRunId, executionId))
      .limit(1);

    let response: Response;
    if (isValidSdkId(executionId)) {
      const effectiveCaller =
        caller?.offlineGrantId || caller?.userContext
          ? caller
          : state?.delegationGrantId
            ? { offlineGrantId: state.delegationGrantId }
            : caller;
      response = await this.withAgentPlatform(
        effectiveCaller,
        ['agents.invoke'],
        (api) => api.getAgentRun(executionId),
      );
    } else if (state?.resultUrl) {
      const token = await this.sdkBridge.getAppAccessToken(['agents.invoke']);
      response = await fetch(state.resultUrl, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } else {
      return {
        executionId,
        status: 'failed',
        error: `未找到 Workbench 执行记录: ${executionId}`,
      };
    }

    const result = await this.parseEnvelope(response, workbenchResultSchema);
    const usage =
      result.runUsage || result.conversationUsage
        ? {
            ...(result.runUsage ? { run: result.runUsage } : {}),
            ...(result.conversationUsage
              ? { conversation: result.conversationUsage }
              : {}),
          }
        : undefined;

    if (result.status === 'completed') {
      if (state) {
        await this.db
          .update(agentExecutions)
          .set({
            status: 'succeeded',
            answer: result.answer ?? null,
            modelName: result.modelName ?? null,
            interactionRequired: Boolean(result.interactionRequired),
            usage: usage ?? null,
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      }
      return {
        executionId,
        status: 'succeeded',
        output: parseAgentOutputText(result.answer ?? ''),
        answer: result.answer,
        modelName: result.modelName ?? null,
        interactionRequired: Boolean(result.interactionRequired),
        usage,
      };
    }
    if (result.status === 'failed') {
      const safeErrorMsg = sanitizePlatformMessage(result.errorMessage);
      const errorMsg = safeErrorMsg
        ? `Workbench Agent 执行失败：${safeErrorMsg} (runId=${result.runId})`
        : `Workbench Agent 执行失败 (runId=${result.runId})`;
      if (state) {
        await this.db
          .update(agentExecutions)
          .set({
            status: 'failed',
            answer: result.answer ?? null,
            modelName: result.modelName ?? null,
            usage: usage ?? null,
            lastError: errorMsg,
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      }
      return {
        executionId,
        status: 'failed',
        answer: result.answer,
        modelName: result.modelName ?? null,
        usage,
        error: errorMsg,
      };
    }
    if (result.status === 'cancelled') {
      const errorMsg = `Workbench Agent 执行已取消 (runId=${result.runId})`;
      if (state) {
        await this.db
          .update(agentExecutions)
          .set({
            status: 'cancelled',
            answer: result.answer ?? null,
            modelName: result.modelName ?? null,
            usage: usage ?? null,
            lastError: errorMsg,
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      }
      return {
        executionId,
        status: 'cancelled',
        answer: result.answer,
        modelName: result.modelName ?? null,
        usage,
        error: errorMsg,
      };
    }
    if (ACTIVE_STATUSES.has(result.status)) {
      return {
        executionId,
        status: 'running',
        answer: result.answer,
        modelName: result.modelName ?? null,
        interactionRequired: Boolean(result.interactionRequired),
        usage,
      };
    }
    if (result.status === 'waiting_human' || result.interactionRequired) {
      const errorMsg = `Workbench Agent 要求人工交互确认 (runId=${result.runId})，入口 A 无法自动作答`;
      if (state) {
        await this.db
          .update(agentExecutions)
          .set({
            answer: result.answer ?? null,
            modelName: result.modelName ?? null,
            interactionRequired: true,
            usage: usage ?? null,
            lastError: errorMsg,
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      }
      return {
        executionId,
        status: 'failed',
        answer: result.answer,
        modelName: result.modelName ?? null,
        interactionRequired: true,
        usage,
        error: errorMsg,
      };
    }

    const unknownMsg = `Workbench Agent 返回未知状态: ${result.status}`;
    if (state) {
      await this.db
        .update(agentExecutions)
        .set({ status: 'failed', lastError: unknownMsg, updatedAt: new Date() })
        .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
    }
    return {
      executionId,
      status: 'failed',
      error: unknownMsg,
    };
  }

  async cancelExecution(
    executionId: string,
    reason?: string,
    caller?: AgentCallerContext,
  ): Promise<void> {
    if (!isValidSdkId(executionId)) {
      throw new PlatformIntegrationError(
        'CONTRACT_MISMATCH',
        `无效的 Workbench 运行 ID: ${executionId}`,
      );
    }
    const effectiveCaller = await this.resolveStoredCaller(executionId, caller);
    const response = await this.withAgentPlatform(
      effectiveCaller,
      ['agents.invoke'],
      (api) => api.cancelAgentRun(executionId, reason),
    );
    // 409 表示远端已经进入终态，幂等视为已取消/已结束
    if (!response.ok && response.status !== 409) {
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    await this.db
      .update(agentExecutions)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(eq(agentExecutions.remoteRunId, executionId));
  }

  async listExecutionEvents(
    executionId: string,
    options: { cursor?: string; limit?: number; includeRichEvents?: boolean } = {},
    caller?: AgentCallerContext,
  ): Promise<AgentRunEventsPage> {
    if (!isValidSdkId(executionId)) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const effectiveCaller = await this.resolveStoredCaller(executionId, caller);
    const response = await this.withAgentPlatform(
      effectiveCaller,
      ['agents.invoke'],
      (api) => api.listAgentRunEvents(executionId, options),
    );
    const page = await this.parseEnvelope(response, workbenchRunEventsPageSchema);
    const items: AgentStreamEvent[] = page.items.map(
      (item) =>
        normalizeAgentStreamEvent(item, executionId) ??
        ({
          runId: executionId,
          ...item,
          type:
            typeof item.type === 'string' && item.type.trim()
              ? item.type
              : 'run.progress',
        } as unknown as AgentStreamEvent),
    );
    return {
      items,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async listConversationTurns(
    conversationId: string,
    options: { cursor?: string; limit?: number } = {},
    caller?: AgentCallerContext,
  ): Promise<AgentConversationTurnsPage> {
    if (!UUID_V4_RE.test(conversationId)) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const response = await this.withAgentPlatform(
      caller,
      ['agents.invoke'],
      (api) => api.listConversationTurns(conversationId, options),
    );
    if (response.status === 404) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const page = await this.parseEnvelope(
      response,
      workbenchConversationTurnsPageSchema,
    );
    return {
      items: page.items,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async *streamExecutionEvents(
    executionId: string,
    signal?: AbortSignal,
    caller?: AgentCallerContext,
    options: { cursor?: string; includeRichEvents?: boolean } = {},
  ): AsyncIterable<AgentStreamEvent> {
    if (isValidSdkId(executionId)) {
      const effectiveCaller = await this.resolveStoredCaller(executionId, caller);
      const response = await this.withAgentPlatform(
        effectiveCaller,
        ['agents.invoke'],
        (api) =>
          api.streamAgentRunEvents(
            executionId,
            options.cursor,
            signal,
            { includeRichEvents: options.includeRichEvents ?? true },
          ),
      );
      if (!response.ok) {
        if (response.status === 404 || response.status === 501) {
          throw new UnsupportedCapabilityError('agent.execution.stream');
        }
        throw new PlatformIntegrationError(classifyHttpStatus(response.status));
      }
      if (!response.body) {
        throw new PlatformIntegrationError('CONTRACT_MISMATCH');
      }
      yield* parseSseEventStream(response.body, signal);
      return;
    }

    const [state] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.remoteRunId, executionId))
      .limit(1);

    if (!state?.streamUrl) {
      throw new UnsupportedCapabilityError('agent.execution.stream');
    }

    const origin = this.origin;
    const streamUrl = new URL(state.streamUrl, origin);
    if (streamUrl.origin !== origin) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }

    const token = await this.sdkBridge.getAppAccessToken(['agents.invoke']);
    const response = await fetch(streamUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      signal,
    });

    if (!response.ok) {
      if (response.status === 404 || response.status === 501) {
        throw new UnsupportedCapabilityError('agent.execution.stream');
      }
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    if (!response.body) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }

    yield* parseSseEventStream(response.body, signal);
  }

  async listExecutionOutputs(
    executionId: string,
    options: { cursor?: string; limit?: number } = {},
    caller?: AgentCallerContext,
  ): Promise<AgentRunOutputsPage> {
    if (!isValidSdkId(executionId)) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    const effectiveCaller = await this.resolveStoredCaller(executionId, caller);
    const response = await this.withAgentPlatform(
      effectiveCaller,
      ['agents.outputs.read'],
      (api) => api.listAgentRunOutputs(executionId, options),
    );
    const page = await this.parseEnvelope(response, workbenchOutputsPageSchema);
    return {
      items: page.items.map((item) => mapOutputSummary(item)),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async getOutput(
    outputId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentRunOutputSummary | null> {
    if (!isValidSdkId(outputId)) return null;
    const response = await this.withAgentPlatform(
      caller,
      ['agents.outputs.read'],
      (api) => api.getOutput(outputId),
    );
    if (response.status === 404) return null;
    const item = await this.parseEnvelope(response, workbenchOutputItemSchema);
    return mapOutputSummary(item, outputId);
  }

  async downloadOutput(
    outputId: string,
    signal?: AbortSignal,
    caller?: AgentCallerContext,
  ): Promise<AgentOutputDownload> {
    if (!isValidSdkId(outputId)) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    const response = await this.withAgentPlatform(
      caller,
      ['agents.outputs.read'],
      (api) => api.downloadOutput(outputId, signal),
    );
    if (!response.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    const contentType =
      response.headers.get('content-type') || 'application/octet-stream';
    const disposition = response.headers.get('content-disposition') ?? '';
    const fileNameMatch = disposition.match(
      /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i,
    );
    const fileName = fileNameMatch
      ? decodeURIComponent(fileNameMatch[1] ?? fileNameMatch[2])
      : `output-${outputId}`;
    const contentLength = response.headers.get('content-length');
    const sizeBytes = contentLength ? Number(contentLength) : undefined;
    return {
      fileName,
      mimeType: contentType,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : undefined,
      response,
    };
  }

  private async parseEnvelope<T>(
    response: Response,
    dataSchema: z.ZodType<T>,
  ): Promise<T> {
    if (!response.ok) {
      const code = classifyHttpStatus(response.status);
      if (
        response.status === 400 ||
        response.status === 404 ||
        response.status === 409 ||
        response.status === 422
      ) {
        const body = (await response.json().catch(() => null)) as {
          message?: unknown;
        } | null;
        throw new PlatformIntegrationError(
          code,
          sanitizePlatformMessage(body?.message),
        );
      }
      throw new PlatformIntegrationError(code);
    }
    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new WorkbenchError('invalid_response', 'Invalid Workbench response');
    }
    const envelope = workbenchEnvelopeSchema.safeParse(rawJson);
    if (!envelope.success) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    if (envelope.data.code !== 0) {
      throw new PlatformIntegrationError(
        'INVALID_REQUEST',
        sanitizePlatformMessage(envelope.data.message),
      );
    }
    const parsedData = dataSchema.safeParse(envelope.data.data);
    if (!parsedData.success) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    return parsedData.data;
  }
}

function mapOutputSummary(
  item: z.infer<typeof workbenchOutputItemSchema>,
  fallbackId?: string,
): AgentRunOutputSummary {
  const outputId = item.outputId ?? item.id ?? fallbackId ?? '';
  return {
    outputId,
    name: item.name ?? item.fileName ?? `output-${outputId}`,
    mimeType: item.mimeType ?? item.contentType,
    sizeBytes: item.sizeBytes ?? item.size,
    createdAt: item.createdAt,
  };
}
