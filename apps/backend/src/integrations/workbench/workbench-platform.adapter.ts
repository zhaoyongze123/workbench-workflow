import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { WorkbenchError } from '@basilos-ai/workbench-sdk';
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

interface WorkbenchAcceptedVO {
  conversationId: string;
  runId: string;
  status: string;
  resultUrl: string;
  streamUrl?: string;
}

interface WorkbenchResultVO {
  conversationId: string;
  runId: string;
  status: string;
  answer?: string;
  modelId?: string | null;
  modelName?: string | null;
  agentVersion?: string;
  interactionRequired?: boolean;
}

interface PlatformExecutionState {
  runId: string;
  conversationId: string;
  resultUrl: URL;
  createdAt: number;
}

const ACTIVE_STATUSES = new Set(['queued', 'streaming', 'recovering', 'paused']);
const MAX_EXECUTION_ENTRIES = 1000;
const EXECUTION_TTL_MS = 30 * 60 * 1000;

/**
 * Workbench 平台入口 A 适配器：
 * POST {WORKBENCH_ORIGIN}/basilcraw/api/application/v1/agents/{agentCode}/chat
 * GET resultUrl 轮询终态结果（Bearer 应用令牌，audience=workbench, scopes=agents.invoke）。
 * 平台缺少取消与 Agent 目录接口，按契约显式抛出 UnsupportedCapabilityError。
 */
@Injectable()
export class WorkbenchPlatformAdapter implements WorkbenchPort {
  private readonly executions = new Map<string, PlatformExecutionState>();

  constructor(
    private readonly config: ConfigService,
    private readonly sdkBridge: WorkbenchSdkBridge,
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

  private pruneExecutions(now: number): void {
    for (const [id, entry] of this.executions.entries()) {
      if (now - entry.createdAt > EXECUTION_TTL_MS) {
        this.executions.delete(id);
      }
    }
    while (this.executions.size >= MAX_EXECUTION_ENTRIES) {
      const oldestKey = this.executions.keys().next().value;
      if (oldestKey === undefined) break;
      this.executions.delete(oldestKey);
    }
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
    const url = new URL(
      `/basilcraw/api/application/v1/agents/${encodeURIComponent(request.agentId)}/chat`,
      origin,
    );
    const requestId = request.idempotencyKey?.trim() || randomUUID();
    const response = await fetch(url, {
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
    const accepted = await this.parseEnvelope<WorkbenchAcceptedVO>(response);
    const resultUrl = new URL(accepted.resultUrl, origin);
    if (resultUrl.origin !== origin) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    const now = Date.now();
    this.pruneExecutions(now);
    this.executions.set(accepted.runId, {
      runId: accepted.runId,
      conversationId: accepted.conversationId,
      resultUrl,
      createdAt: now,
    });
    return { executionId: accepted.runId, sessionId: accepted.conversationId };
  }

  async getExecution(executionId: string): Promise<AgentExecutionResult> {
    const state = this.executions.get(executionId);
    if (!state) {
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
    const result = await this.parseEnvelope<WorkbenchResultVO>(response);

    if (result.status === 'completed') {
      this.executions.delete(executionId);
      return {
        executionId,
        status: 'succeeded',
        output: parseAgentOutputText(result.answer ?? ''),
      };
    }
    if (result.status === 'failed') {
      this.executions.delete(executionId);
      return {
        executionId,
        status: 'failed',
        error: `Workbench Agent 执行失败 (runId=${result.runId})`,
      };
    }
    if (result.status === 'cancelled') {
      this.executions.delete(executionId);
      return {
        executionId,
        status: 'cancelled',
        error: `Workbench Agent 执行已取消 (runId=${result.runId})`,
      };
    }
    if (result.status === 'waiting_human' || result.interactionRequired) {
      this.executions.delete(executionId);
      return {
        executionId,
        status: 'failed',
        error: `Workbench Agent 要求人工交互确认 (runId=${result.runId})，入口 A 无法自动作答`,
      };
    }
    if (ACTIVE_STATUSES.has(result.status)) {
      return { executionId, status: 'running' };
    }
    this.executions.delete(executionId);
    return {
      executionId,
      status: 'failed',
      error: `Workbench Agent 返回未知状态: ${result.status}`,
    };
  }

  private async parseEnvelope<T>(response: Response): Promise<T> {
    if (!response.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    let payload: { code?: number; message?: string; data?: T };
    try {
      payload = (await response.json()) as { code?: number; message?: string; data?: T };
    } catch {
      throw new WorkbenchError('invalid_response', 'Invalid Workbench response');
    }
    if (payload.code !== 0 || payload.data === undefined) {
      throw new PlatformIntegrationError('CONTRACT_MISMATCH');
    }
    return payload.data;
  }
}
