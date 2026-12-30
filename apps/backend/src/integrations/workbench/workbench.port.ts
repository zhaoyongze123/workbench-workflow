import type {
  GatewayUserContext,
  InboxAction,
  InboxNotification,
  InboxUpdate,
  UserSyncRequest,
} from '@basilos-ai/workbench-sdk';
import type { SchemaField } from '@workbench-workflow/contracts';
import type { AgentStreamEvent } from './agent-sse-parser.js';

export type { AgentStreamEvent };

export const WORKBENCH_PORT = Symbol('WORKBENCH_PORT');
export const WORKBENCH_PLATFORM_PORT = Symbol('WORKBENCH_PLATFORM_PORT');

export interface AgentSummary {
  id: string;
  name: string;
  description?: string;
  status?: 'active' | 'disabled' | 'archived';
  version?: string;
  supportsConversation?: boolean;
}

export interface AgentCallerContext {
  userContext?: GatewayUserContext | null;
  offlineGrantId?: string | null;
}

export interface AgentExecutionRequest {
  agentId: string;
  instruction: string;
  /** 自动接收的直接上游节点成果（与显式 inputs 正交，互不覆盖） */
  upstreamHandoff?: Record<string, unknown>;
  input?: Record<string, unknown>;
  /** 输出约定：Worker 从任务输入透传，适配器用于约束 Agent 返回结构化 JSON */
  outputSchema?: SchemaField[];
  /** 会话策略：isolated（默认按节点隔离）或 run（同一次 Run 复用会话） */
  session?: 'isolated' | 'run';
  sessionId?: string;
  /** 幂等键（workflowInstanceId:taskRef:iteration），避免外部副作用任务因重试重复提交 */
  idempotencyKey?: string;
  /** Conductor 关联元数据，用于持久化远端 Agent 执行记录以便重启/重试恢复 */
  conductorWorkflowId?: string;
  conductorTaskId?: string;
  nodeId?: string;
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

export interface AgentUsageSummary {
  inputTokens?: string | null;
  outputTokens?: string | null;
  totalTokens?: string | null;
  cacheReadTokens?: string | null;
  cacheWriteTokens?: string | null;
  cachedTokens?: string | null;
  credits?: string | null;
  partial?: boolean;
}

export interface AgentExecutionResult {
  executionId: string;
  status: AgentExecutionStatus;
  output?: unknown;
  answer?: string;
  modelName?: string | null;
  interactionRequired?: boolean;
  usage?: {
    run?: AgentUsageSummary;
    conversation?: AgentUsageSummary;
  };
  error?: string;
}

export interface AgentRunEventsPage {
  items: AgentStreamEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AgentConversationTurnSummary {
  runId: string;
  status: string;
  question: string;
  answer: string | null;
}

export interface AgentConversationTurnsPage {
  items: AgentConversationTurnSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AgentRunOutputSummary {
  outputId: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  createdAt?: string;
}

export interface AgentRunOutputsPage {
  items: AgentRunOutputSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AgentOutputDownload {
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  response: Response;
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
  active: boolean;
  version: number;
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

export interface DelegationPermissionScopeView {
  code: string;
  name: string;
}

export interface DelegationPermissionAppView {
  appCode: string;
  appName: string;
  scopes: DelegationPermissionScopeView[];
}

export interface OfflineDelegationRequestView {
  requestId: string;
  expiresAt?: string;
  requestExpiresAt?: string | null;
  maxDays?: number | null;
  availableDurations?: number[];
  permissionMode?: 'current' | 'scoped';
  permissions?: DelegationPermissionAppView[];
}

export interface OfflineDelegationStatusView {
  requestId?: string;
  status: 'pending' | 'approved' | 'expired' | 'revoked';
  userId: string | null;
  grantId: string | null;
  permissionMode?: 'current' | 'scoped';
  scopes: string[];
  expiresAt: string | null;
}

export interface OfflineDelegationDetailView {
  grantId: string;
  status: string;
  permissionMode?: 'current' | 'scoped';
  scopes: string[];
  expiresAt: string | null;
}

export interface PlatformEventSubscription {
  subscriptionId: string;
  eventType: string;
  active: boolean;
}

export type PlatformEventScalar = string | boolean | number;

export type PlatformEventFilter = { field: string } & (
  | { op: 'eq'; value: PlatformEventScalar }
  | { op: 'in'; value: PlatformEventScalar[] }
  | { op: 'exists'; value: boolean }
);

export interface PlatformEventCatalogItem {
  sourceApp: string;
  eventKey: string;
  version: number;
  name?: string;
  description?: string;
  payloadSchema?: Record<string, unknown>;
}

export interface PlatformEventSubscriptionItem {
  id: string;
  revision: string;
  sourceApp: string;
  eventKey: string;
  version: number;
  enabled: boolean;
  paused: boolean;
  available: boolean;
  managedBy?: 'contract' | 'sdk' | string;
  filter?: PlatformEventFilter[];
}

export interface RedeemedPlatformEvent {
  ack: string;
  eventId: string;
  deliveryId: string;
  subscriptionId: string;
  sourceApp: string;
  eventKey: string;
  version: number;
  occurredAt: string;
  data: Record<string, PlatformEventScalar>;
}

export interface InboxNotificationReceipt {
  notificationId: string;
  acceptedAt: string;
}

export type InboxNotificationCardParams = InboxNotification & {
  actions?: InboxAction[];
};

export interface InboxExecutionAttempt {
  version: number;
  status: string;
  recipientUserId: string | null;
  actionExecutionId: string | null;
  outcome: string | null;
}

export interface WorkbenchOrgUser {
  userId: string;
  username?: string;
  displayName: string;
  email?: string;
}

export interface WorkbenchOrgDepartment {
  departmentId: string;
  name: string;
  parentId?: string | null;
}

export interface WorkbenchOrgRole {
  roleId: string;
  name: string;
  description?: string;
}

/**
 * Workbench Agent 运行时适配口。
 * 业务模块与 Worker 只依赖此端口；具体调用通道由 Adapter 实现决定。
 * 平台未开放的能力通过 UnsupportedCapabilityError 显式暴露，不伪造实现。
 */
export interface WorkbenchPort {
  listAgents(caller?: AgentCallerContext): Promise<AgentSummary[]>;
  getAgent(
    agentId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentSummary | null>;
  executeAgent(
    request: AgentExecutionRequest,
    caller?: AgentCallerContext,
  ): Promise<AgentExecutionHandle>;
  getExecution(
    executionId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentExecutionResult>;
  cancelExecution(
    executionId: string,
    reason?: string,
    caller?: AgentCallerContext,
  ): Promise<void>;
  listExecutionEvents?(
    executionId: string,
    options?: { cursor?: string; limit?: number; includeRichEvents?: boolean },
    caller?: AgentCallerContext,
  ): Promise<AgentRunEventsPage>;
  streamExecutionEvents?(
    executionId: string,
    signal?: AbortSignal,
    caller?: AgentCallerContext,
    options?: { cursor?: string; includeRichEvents?: boolean },
  ): AsyncIterable<AgentStreamEvent>;
  listConversationTurns?(
    conversationId: string,
    options?: { cursor?: string; limit?: number },
    caller?: AgentCallerContext,
  ): Promise<AgentConversationTurnsPage>;
  listExecutionOutputs?(
    executionId: string,
    options?: { cursor?: string; limit?: number },
    caller?: AgentCallerContext,
  ): Promise<AgentRunOutputsPage>;
  getOutput?(
    outputId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentRunOutputSummary | null>;
  downloadOutput?(
    outputId: string,
    signal?: AbortSignal,
    caller?: AgentCallerContext,
  ): Promise<AgentOutputDownload>;
}

/**
 * Workbench 平台统一集成适配口（对齐 Workbench SDK 0.1.0-beta.12 能力面）：
 * - 已接入层：SSO 身份识别、网关鉴权、官方用户同步协议、应用 Token 管理、
 *   Open API Scope 声明与校验、组织目录查询、离线用户委托、交互式站内信；
 * - 未开放层：统一事件中心（CAP-07），保留完整契约并抛出 UnsupportedCapabilityError。
 */
export interface WorkbenchPlatformPort {
  getAppManifest(): WorkbenchAppManifest;
  getCapabilityReadiness(): WorkbenchCapabilityReadinessItem[];
  authenticateRequest(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WorkbenchUserIdentity | null>;
  syncUser(identity: WorkbenchUserIdentity): Promise<SyncedWorkbenchUser>;
  applyUserSync(
    workbenchUserId: string,
    update: UserSyncRequest,
  ): Promise<{ applied: boolean; version: number; active: boolean }>;
  getSyncedUser(userId: string): Promise<SyncedWorkbenchUser | null>;
  getAppAccessToken(scopes?: string[]): Promise<string>;
  discoverAppCapabilities(appKey?: string): Promise<WorkbenchAppCapability[]>;
  invokeAppCapability(params: {
    appKey: string;
    capabilityKey: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<unknown>;
  createOfflineDelegation(params: {
    description: string;
    resourceRef?: string;
    scopes?: string[];
    expiresInDays?: 7 | 30 | 90 | 180;
  }): Promise<OfflineDelegationRequestView>;
  approveOfflineDelegation?(
    params: {
      requestId: string;
      expiresInDays?: 7 | 30 | 90 | 180;
      scopes?: string[];
    },
    userContext: GatewayUserContext,
  ): Promise<OfflineDelegationStatusView>;
  getDelegationRequest(requestId: string): Promise<OfflineDelegationStatusView>;
  getOfflineDelegation(grantId: string): Promise<OfflineDelegationDetailView>;
  revokeOfflineDelegation(grantId: string): Promise<void>;
  sendInboxNotification(
    params: InboxNotificationCardParams,
    idempotencyKey: string,
  ): Promise<InboxNotificationReceipt>;
  updateInboxNotification(
    notificationId: string,
    body: InboxUpdate,
  ): Promise<void>;
  listInboxExecutions(notificationId: string): Promise<InboxExecutionAttempt[]>;
  listOrgUsers(options?: {
    keyword?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ items: WorkbenchOrgUser[]; nextCursor: string | null }>;
  listOrgDepartments(options?: {
    keyword?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ items: WorkbenchOrgDepartment[]; nextCursor: string | null }>;
  listOrgRoles(): Promise<WorkbenchOrgRole[]>;
  listOrgRoleUsers(
    roleId: string,
    options?: { keyword?: string; cursor?: string; limit?: number },
  ): Promise<{ items: WorkbenchOrgUser[]; nextCursor: string | null }>;
  subscribePlatformEvent(
    eventType: string,
  ): Promise<PlatformEventSubscription>;
  listPlatformEventCatalog?(): Promise<PlatformEventCatalogItem[]>;
  listPlatformEventSubscriptions?(): Promise<PlatformEventSubscriptionItem[]>;
  subscribePlatformEventV1?(params: {
    sourceApp: string;
    eventKey: string;
    version: number;
    filter?: PlatformEventFilter[];
  }): Promise<{ id: string }>;
  updatePlatformEventSubscription?(params: {
    id: string;
    revision: string;
    enabled: boolean;
    filter?: PlatformEventFilter[];
  }): Promise<{ id: string; revision: string }>;
  unsubscribePlatformEvent?(params: {
    id: string;
    revision: string;
  }): Promise<{ id: string; revision: string }>;
  redeemPlatformEventTicket?(ticket: string): Promise<RedeemedPlatformEvent>;
}

export class UnsupportedCapabilityError extends Error {
  constructor(public readonly capability: string) {
    super(`Workbench 平台能力尚未开放: ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}
