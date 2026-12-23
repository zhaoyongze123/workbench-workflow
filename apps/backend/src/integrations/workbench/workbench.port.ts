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
 * 当前平台 SDK 仅开放身份、Action 调用与 Skill 发布，Agent 目录/执行/会话等契约尚未提供，
 * 后续接入时只替换 Adapter 实现，业务模块不直接依赖具体调用方式。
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
