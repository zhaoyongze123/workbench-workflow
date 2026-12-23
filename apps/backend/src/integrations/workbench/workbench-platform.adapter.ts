import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  buildAgentUserMessage,
  parseAgentOutputText,
} from './agent-message.js';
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
}

const ACTIVE_STATUSES = new Set(['queued', 'streaming', 'recovering', 'paused']);

/**
 * Workbench 平台入口 A 适配器：
 * POST {WORKBENCH_ORIGIN}/basilcraw/api/application/v1/agents/{agentCode}/chat
 * GET resultUrl 轮询终态结果（Bearer 应用令牌，audience=workbench, scopes=agents.invoke）。
 * 平台缺少取消与 Agent 目录接口，按契约显式抛出 UnsupportedCapabilityError。
 */
@Injectable()
export class WorkbenchPlatformAdapter implements WorkbenchPort {
  private readonly executions = new Map<string, PlatformExecutionState>();

  constructor(private readonly config: ConfigService) {}

  private get origin(): string {
    const raw = (this.config.get<string>('WORKBENCH_ORIGIN') ?? '').trim();
    if (!raw) {
      throw new Error('未配置 WORKBENCH_ORIGIN，无法调用 Workbench 平台 Agent');
    }
    return new URL(raw).origin;
  }

  private get accessToken(): string {
    const token = (this.config.get<string>('WORKBENCH_ACCESS_TOKEN') ?? '').trim();
    if (!token) {
      throw new Error('未配置 WORKBENCH_ACCESS_TOKEN，无法调用 Workbench 平台 Agent');
    }
    return token;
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
    const token = this.accessToken;
    const url = new URL(
      `/basilcraw/api/application/v1/agents/${encodeURIComponent(request.agentId)}/chat`,
      origin,
    );
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: buildAgentUserMessage(request),
        requestId: randomUUID(),
      }),
    });
    const accepted = await this.parseEnvelope<WorkbenchAcceptedVO>(response);
    const resultUrl = new URL(accepted.resultUrl, origin);
    if (resultUrl.origin !== origin) {
      throw new Error(`Workbench resultUrl 与源站不同源: ${resultUrl.origin}`);
    }
    this.executions.set(accepted.runId, {
      runId: accepted.runId,
      conversationId: accepted.conversationId,
      resultUrl,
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
    const response = await fetch(state.resultUrl, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    const result = await this.parseEnvelope<WorkbenchResultVO>(response);

    if (result.status === 'completed') {
      return {
        executionId,
        status: 'succeeded',
        output: parseAgentOutputText(result.answer ?? ''),
      };
    }
    if (result.status === 'failed') {
      return {
        executionId,
        status: 'failed',
        error: `Workbench Agent 执行失败 (runId=${result.runId})`,
      };
    }
    if (result.status === 'cancelled') {
      return {
        executionId,
        status: 'cancelled',
        error: `Workbench Agent 执行已取消 (runId=${result.runId})`,
      };
    }
    if (result.status === 'waiting_human' || result.interactionRequired) {
      return {
        executionId,
        status: 'failed',
        error: `Workbench Agent 要求人工交互确认 (runId=${result.runId})，入口 A 无法自动作答`,
      };
    }
    if (ACTIVE_STATUSES.has(result.status)) {
      return { executionId, status: 'running' };
    }
    return {
      executionId,
      status: 'failed',
      error: `Workbench Agent 返回未知状态: ${result.status}`,
    };
  }

  private async parseEnvelope<T>(response: Response): Promise<T> {
    let payload: { code?: number; message?: string; data?: T };
    try {
      payload = (await response.json()) as { code?: number; message?: string; data?: T };
    } catch {
      throw new Error(`Workbench 返回非 JSON 响应 (HTTP ${response.status})`);
    }
    if (!response.ok || payload.code !== 0 || payload.data === undefined) {
      throw new Error(
        payload.message || `Workbench API 请求失败 (HTTP ${response.status}, code=${payload.code})`,
      );
    }
    return payload.data;
  }
}
