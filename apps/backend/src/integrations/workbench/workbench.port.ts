import type { SchemaField } from '@workbench-workflow/contracts';

export const WORKBENCH_PORT = Symbol('WORKBENCH_PORT');
export const WORKBENCH_PLATFORM_PORT = Symbol('WORKBENCH_PLATFORM_PORT');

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
  /** 会话策略：isolated（默认按节点隔离）或 run（同一次 Run 复用会话） */
  session?: 'isolated' | 'run';
  sessionId?: string;
  /** 幂等键（workflowInstanceId:taskRef:iteration），避免外部副作用任务因重试重复提交 */
  idempotencyKey?: string;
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

export interface WorkbenchUserIdentity {
  userId: string;
  username: string;
  displayName?: string;
  email?: string;
  roles: string[];
  tenantId?: string;
  authSource: 'gateway_hmac' | 'sso_bearer';
}

export interface SyncedWorkbenchUser {
  userId: string;
  username: string;
  displayName: string;
  email: string | null;
  roles: string[];
  tenantId: string | null;
  syncedAt: string;
}

export interface WorkbenchAppCapability {
  appKey: string;
  capabilityKey: string;
  name: string;
  description?: string;
  version?: string;
  inputSchema?: Record<string, unknown>;
}

export interface WorkbenchOpenApiScope {
  scope: string;
  description: string;
  endpoints: string[];
}

export interface WorkbenchAppManifest {
  appId: string;
  appName: string;
  version: string;
  sdkPackage: string;
  requiredPlatformScopes: string[];
  exposedOpenApiScopes: WorkbenchOpenApiScope[];
}

export interface WorkbenchCapabilityReadinessItem {
  key: string;
  name: string;
  category: 'sdk_direct' | 'adapter_ready' | 'unsupported';
  status: 'configured' | 'awaiting_env' | 'unsupported';
  note: string;
}

/**
 * Workbench Agent 运行时适配口。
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

/**
 * Workbench 平台统一集成适配口（对齐 Workbench SDK 能力面）：
 * - 已接入层：SSO 身份识别、网关鉴权、用户同步、应用 Token 管理、Open API Scope 声明、应用能力发现与调用；
 * - 未开放层：用户/角色目录查询、离线用户委托、事件中心、站内信发送，统一抛出 UnsupportedCapabilityError。
 */
export interface WorkbenchPlatformPort {
  getAppManifest(): WorkbenchAppManifest;
  getCapabilityReadiness(): WorkbenchCapabilityReadinessItem[];
  authenticateRequest(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WorkbenchUserIdentity | null>;
  syncUser(identity: WorkbenchUserIdentity): Promise<SyncedWorkbenchUser>;
  getSyncedUser(userId: string): SyncedWorkbenchUser | null;
  getAppAccessToken(scopes?: string[]): Promise<string>;
  discoverAppCapabilities(appKey?: string): Promise<WorkbenchAppCapability[]>;
  invokeAppCapability(params: {
    appKey: string;
    capabilityKey: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<unknown>;
  listDirectoryUsers(): Promise<never>;
  listDirectoryRoles(): Promise<never>;
  requestOfflineDelegation(userId: string, scopes: string[]): Promise<never>;
  subscribePlatformEvent(eventType: string): Promise<never>;
  sendInboxNotification(params: {
    recipientUsers?: string[];
    recipientRoles?: string[];
    title: string;
    content: string;
  }): Promise<never>;
}

export class UnsupportedCapabilityError extends Error {
  constructor(public readonly capability: string) {
    super(`Workbench 平台能力尚未开放: ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}
