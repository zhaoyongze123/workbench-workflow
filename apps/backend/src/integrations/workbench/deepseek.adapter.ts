import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  AGENT_SYSTEM_PROMPT,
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

interface DeepSeekExecutionState {
  status: AgentExecutionResult['status'];
  output?: unknown;
  error?: string;
  controller: AbortController;
  createdAt: number;
  finishedAt?: number;
}

const MAX_DEEPSEEK_EXECUTIONS = 500;
const DEEPSEEK_FINISHED_TTL_MS = 10 * 60 * 1000;

/**
 * 本地真实 LLM Agent 提供方：调用真实 DeepSeek Chat Completions 接口执行节点任务。
 * 仅用于本机闭环验证（不携带 Workbench 平台身份/会话/权限），通过 AGENT_PROVIDER=deepseek 显式启用；
 * 与 Workbench 平台入口 A 保持同一个 WorkbenchPort 契约，Worker 与业务层无需区分。
 */
@Injectable()
export class DeepSeekAgentAdapter implements WorkbenchPort {
  private readonly executions = new Map<string, DeepSeekExecutionState>();

  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string {
    return (
      this.config.get<string>('DEEPSEEK_BASE_URL') ?? 'https://api.deepseek.com'
    ).replace(/\/+$/, '');
  }

  private get apiKey(): string {
    return (this.config.get<string>('DEEPSEEK_API_KEY') ?? '').trim();
  }

  private get model(): string {
    return (this.config.get<string>('DEEPSEEK_MODEL') ?? 'deepseek-chat').trim();
  }

  private get timeoutMs(): number {
    const raw = Number(this.config.get<string>('AGENT_TIMEOUT_MS') ?? '120000');
    return Number.isFinite(raw) && raw > 0 ? raw : 120000;
  }

  private pruneExecutions(now: number): void {
    for (const [id, entry] of this.executions.entries()) {
      if (
        entry.finishedAt !== undefined &&
        now - entry.finishedAt > DEEPSEEK_FINISHED_TTL_MS
      ) {
        this.executions.delete(id);
      }
    }
    while (this.executions.size >= MAX_DEEPSEEK_EXECUTIONS) {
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

  async executeAgent(request: AgentExecutionRequest): Promise<AgentExecutionHandle> {
    if (!this.apiKey) {
      throw new Error(
        'AGENT_PROVIDER=deepseek 但未配置 DEEPSEEK_API_KEY，无法执行真实 Agent',
      );
    }

    const now = Date.now();
    this.pruneExecutions(now);
    const executionId = `llm_${randomUUID()}`;
    const controller = new AbortController();
    const state: DeepSeekExecutionState = {
      status: 'pending',
      controller,
      createdAt: now,
    };
    this.executions.set(executionId, state);

    void this.run(executionId, state, request);
    return { executionId };
  }

  private async run(
    executionId: string,
    state: DeepSeekExecutionState,
    request: AgentExecutionRequest,
  ): Promise<void> {
    state.status = 'running';
    const timeout = setTimeout(() => state.controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: AGENT_SYSTEM_PROMPT },
            { role: 'user', content: buildAgentUserMessage(request) },
          ],
          response_format: { type: 'json_object' },
        }),
        signal: state.controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `DeepSeek Chat Completions 请求失败 (${response.status}): ${text.slice(0, 500)}`,
        );
      }
      const payload = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = payload.choices?.[0]?.message?.content ?? '';
      state.output = parseAgentOutputText(content);
      state.status = 'succeeded';
    } catch (error) {
      if (state.controller.signal.aborted) {
        state.status = 'cancelled';
        state.error = `Agent 执行在 ${this.timeoutMs}ms 内未完成或被取消 (${executionId})`;
      } else {
        state.status = 'failed';
        state.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      clearTimeout(timeout);
      state.finishedAt = Date.now();
    }
  }

  async getExecution(executionId: string): Promise<AgentExecutionResult> {
    const state = this.executions.get(executionId);
    if (!state) {
      return {
        executionId,
        status: 'failed',
        error: `未找到执行记录: ${executionId}`,
      };
    }
    const result: AgentExecutionResult = {
      executionId,
      status: state.status,
      output: state.output,
      error: state.error,
    };
    if (state.status !== 'pending' && state.status !== 'running') {
      this.executions.delete(executionId);
    }
    return result;
  }

  async cancelExecution(executionId: string): Promise<void> {
    const state = this.executions.get(executionId);
    if (!state) return;
    state.controller.abort();
  }
}
