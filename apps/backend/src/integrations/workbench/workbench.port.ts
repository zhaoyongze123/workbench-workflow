import type { SchemaField } from '@workbench-workflow/contracts';

export const WORKBENCH_PORT = Symbol('WORKBENCH_PORT');

export interface AgentSummary {
  id: string;
  name: string;
  description?: string;
}

export interface AgentExecutionRequest {
  agentId: string;
  instruction: string;
  input?: Record<string, unknown>;
  /** 输出约定：Worker 从任务输入透传，适配器用于约束 Agent 返回结构化 JSON */
  outputSchema?: SchemaField[];
  sessionId?: string;
}

export interface AgentExecutionHandle {
  executionId: string;
  sessionId?: string;
}

export type AgentExecutionStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface AgentExecutionResult {
  executionId: string;
  status: AgentExecutionStatus;
  output?: unknown;
  error?: string;
}

/**
 * Workbench 平台适配口。
 * 业务模块与 Worker 只依赖此端口；具体调用通道由 Adapter 实现决定。
 * 平台未开放的能力通过 UnsupportedCapabilityError 显式暴露，不伪造实现。
 */
export interface WorkbenchPort {
  listAgents(): Promise<AgentSummary[]>;
  getAgent(agentId: string): Promise<AgentSummary | null>;
  executeAgent(request: AgentExecutionRequest): Promise<AgentExecutionHandle>;
  getExecution(executionId: string): Promise<AgentExecutionResult>;
  cancelExecution(executionId: string): Promise<void>;
}

export class UnsupportedCapabilityError extends Error {
  constructor(public readonly capability: string) {
    super(`Workbench 平台能力尚未开放: ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}
