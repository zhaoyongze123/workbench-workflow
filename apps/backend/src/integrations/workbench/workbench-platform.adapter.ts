import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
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
  PlatformIntegrationError,
  classifyHttpStatus,
} from './platform-error.js';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';
import {
  UnsupportedCapabilityError,
  type AgentExecutionHandle,
  type AgentExecutionRequest,
  type AgentExecutionResult,
  type AgentSummary,
  type WorkbenchPort,
} from './workbench.port.js';

const workbenchAcceptedSchema = z.object({
  conversationId: z.string().min(1),
  runId: z.string().min(1),
  status: z.string().min(1),
  resultUrl: z.string().min(1),
  streamUrl: z.string().optional(),
});

const workbenchResultSchema = z.object({
  conversationId: z.string().min(1),
  runId: z.string().min(1),
  status: z.string().min(1),
  answer: z.string().optional(),
  modelId: z.string().nullable().optional(),
  modelName: z.string().nullable().optional(),
  agentVersion: z.string().optional(),
  interactionRequired: z.boolean().optional(),
});

const workbenchEnvelopeSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  data: z.unknown(),
});

const ACTIVE_STATUSES = new Set(['queued', 'streaming', 'recovering', 'paused']);

/**
 * Workbench 平台入口 A 适配器：
 * - POST {WORKBENCH_ORIGIN}/basilcraw/api/application/v1/agents/{agentCode}/chat
 * - GET resultUrl 轮询终态结果（Bearer 应用令牌，audience=workbench, scopes=agents.invoke）
 * - 使用 PostgreSQL agent_executions 持久化远端执行关联与幂等状态，
 *   确保 Worker 重启或 Conductor 重试时可恢复查询，提交结果不确定时阻止重复提交。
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
    const raw = (this.config.get<string>('WORKBENCH_ORIGIN') ?? '').trim();
    if (!raw) {
      throw new PlatformIntegrationError(
        'APP_UNAUTHORIZED',
        '尚未配置 Workbench 平台地址，无法调用平台 Agent',
      );
    }
    return new URL(raw).origin;
  }

  private resolveAccessToken(): Promise<string> {
    return this.sdkBridge.getAppAccessToken(['agents.invoke']);
  }

  listAgents(): Promise<AgentSummary[]> {
    return Promise.reject(new UnsupportedCapabilityError('agent.list'));
  }

  getAgent(_agentId: string): Promise<AgentSummary | null> {
    return Promise.reject(new UnsupportedCapabilityError('agent.get'));
  }

  cancelExecution(_executionId: string): Promise<void> {
    return Promise.reject(new UnsupportedCapabilityError('agent.execution.cancel'));
  }

  async executeAgent(request: AgentExecutionRequest): Promise<AgentExecutionHandle> {
    const origin = this.origin;
    const token = await this.resolveAccessToken();
    const requestId = request.idempotencyKey?.trim() || randomUUID();

    // 1. 先检查持久化记录：若远端已受理，直接恢复句柄而不是重复提交
    const [existing] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.idempotencyKey, requestId))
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

    const now = new Date();
    await this.db
      .insert(agentExecutions)
      .values({
        idempotencyKey: requestId,
        conductorWorkflowId: request.conductorWorkflowId ?? '',
        conductorTaskId: request.conductorTaskId ?? '',
        nodeId: request.nodeId ?? '',
        agentCode: request.agentId,
        status: 'submitting',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: agentExecutions.idempotencyKey,
        set: {
          status: 'submitting',
          lastError: null,
          updatedAt: now,
        },
      });

    const url = new URL(
      `/basilcraw/api/application/v1/agents/${encodeURIComponent(request.agentId)}/chat`,
      origin,
    );

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': requestId,
        },
        body: JSON.stringify({
          message: buildAgentUserMessage(request),
          requestId,
          ...(request.session === 'run' && request.sessionId
            ? { conversationId: request.sessionId }
            : {}),
        }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      await this.db
        .update(agentExecutions)
        .set({
          status: 'unknown_submit_outcome',
          lastError: error instanceof Error ? error.message.slice(0, 1000) : String(error),
          updatedAt: new Date(),
        })
        .where(eq(agentExecutions.idempotencyKey, requestId));
      throw error;
    }

    let accepted: z.infer<typeof workbenchAcceptedSchema>;
    try {
      accepted = await this.parseEnvelope(response, workbenchAcceptedSchema);
    } catch (error) {
      const classified =
        error instanceof PlatformIntegrationError ? error : null;
      if (classified?.retryable) {
        // 明确可重试的 HTTP 拒绝（如 429/503）未生成远端执行，删除占位以便 Conductor 安全重试
        await this.db
          .delete(agentExecutions)
          .where(eq(agentExecutions.idempotencyKey, requestId));
      } else {
        await this.db
          .update(agentExecutions)
          .set({
            status: 'failed',
            lastError: error instanceof Error ? error.message.slice(0, 1000) : String(error),
            updatedAt: new Date(),
          })
          .where(eq(agentExecutions.idempotencyKey, requestId));
      }
      throw error;
    }

    const resultUrl = new URL(accepted.resultUrl, origin);
    if (resultUrl.origin !== origin) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }

    await this.db
      .update(agentExecutions)
      .set({
        remoteRunId: accepted.runId,
        conversationId: accepted.conversationId,
        resultUrl: resultUrl.toString(),
        status: 'running',
        updatedAt: new Date(),
      })
      .where(eq(agentExecutions.idempotencyKey, requestId));

    return { executionId: accepted.runId, sessionId: accepted.conversationId };
  }

  async getExecution(executionId: string): Promise<AgentExecutionResult> {
    const [state] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.remoteRunId, executionId))
      .limit(1);

    if (!state || !state.resultUrl) {
      return {
        executionId,
        status: 'failed',
        error: `未找到 Workbench 执行记录: ${executionId}`,
      };
    }

    const token = await this.resolveAccessToken();
    const response = await fetch(state.resultUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    const result = await this.parseEnvelope(response, workbenchResultSchema);

    if (result.status === 'completed') {
      await this.db
        .update(agentExecutions)
        .set({ status: 'succeeded', updatedAt: new Date() })
        .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      return {
        executionId,
        status: 'succeeded',
        output: parseAgentOutputText(result.answer ?? ''),
      };
    }
    if (result.status === 'failed') {
      const errorMsg = `Workbench Agent 执行失败 (runId=${result.runId})`;
      await this.db
        .update(agentExecutions)
        .set({ status: 'failed', lastError: errorMsg, updatedAt: new Date() })
        .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      return {
        executionId,
        status: 'failed',
        error: errorMsg,
      };
    }
    if (result.status === 'cancelled') {
      const errorMsg = `Workbench Agent 执行已取消 (runId=${result.runId})`;
      await this.db
        .update(agentExecutions)
        .set({ status: 'cancelled', lastError: errorMsg, updatedAt: new Date() })
        .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      return {
        executionId,
        status: 'cancelled',
        error: errorMsg,
      };
    }
    if (result.status === 'waiting_human' || result.interactionRequired) {
      const errorMsg = `Workbench Agent 要求人工交互确认 (runId=${result.runId})，入口 A 无法自动作答`;
      await this.db
        .update(agentExecutions)
        .set({ status: 'failed', lastError: errorMsg, updatedAt: new Date() })
        .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
      return {
        executionId,
        status: 'failed',
        error: errorMsg,
      };
    }
    if (ACTIVE_STATUSES.has(result.status)) {
      return { executionId, status: 'running' };
    }

    const unknownMsg = `Workbench Agent 返回未知状态: ${result.status}`;
    await this.db
      .update(agentExecutions)
      .set({ status: 'failed', lastError: unknownMsg, updatedAt: new Date() })
      .where(eq(agentExecutions.idempotencyKey, state.idempotencyKey));
    return {
      executionId,
      status: 'failed',
      error: unknownMsg,
    };
  }

  private async parseEnvelope<T>(
    response: Response,
    dataSchema: z.ZodType<T>,
  ): Promise<T> {
    if (!response.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new WorkbenchError('invalid_response', 'Invalid Workbench response');
    }
    const envelope = workbenchEnvelopeSchema.safeParse(rawJson);
    if (!envelope.success || envelope.data.code !== 0) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    const parsedData = dataSchema.safeParse(envelope.data.data);
    if (!parsedData.success) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    return parsedData.data;
  }
}
