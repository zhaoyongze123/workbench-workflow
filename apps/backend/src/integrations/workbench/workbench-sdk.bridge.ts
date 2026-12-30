import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  SDK_VERSION,
  WorkbenchClient,
  WorkbenchError,
  platform as sdkPlatform,
  receiveUserSync,
  type Actor,
  type AuthorizationRequirements,
  type GatewayCaller,
  type GatewayUserContext,
  type InboxUpdate,
  type UserSyncRequest,
} from '@basilos-ai/workbench-sdk';
import { DATABASE, type Database } from '../../common/database/database.module.js';
import { workbenchUsers } from '../../common/database/schema.js';
import {
  PlatformIntegrationError,
  classifyHttpStatus,
  sanitizePlatformMessage,
} from './platform-error.js';
import {
  UnsupportedCapabilityError,
  type AgentCallerContext,
  type InboxExecutionAttempt,
  type InboxNotificationCardParams,
  type InboxNotificationReceipt,
  type OfflineDelegationDetailView,
  type OfflineDelegationRequestView,
  type OfflineDelegationStatusView,
  type PlatformEventCatalogItem,
  type PlatformEventFilter,
  type PlatformEventSubscription,
  type PlatformEventSubscriptionItem,
  type RedeemedPlatformEvent,
  type SyncedWorkbenchUser,
  type WorkbenchAppCapability,
  type WorkbenchAppManifest,
  type WorkbenchCapabilityReadinessItem,
  type WorkbenchOrgDepartment,
  type WorkbenchOrgRole,
  type WorkbenchOrgUser,
  type WorkbenchPlatformPort,
  type WorkbenchUserIdentity,
} from './workbench.port.js';

const GATEWAY_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

const idStringSchema = z.union([z.string(), z.number()]).transform(String);

const envelopeSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  data: z.unknown(),
});

const delegationPermissionScopeSchema = z.object({
  code: z.string(),
  name: z.string(),
});

const delegationPermissionAppSchema = z.object({
  appCode: z.string(),
  appName: z.string(),
  scopes: z.array(delegationPermissionScopeSchema).default([]),
});

const delegationRequestCreateSchema = z.object({
  requestId: z.string().min(1),
  expiresAt: z.string().nullable().optional(),
  requestExpiresAt: z.string().nullable().optional(),
  maxDays: z.number().int().positive().nullable().optional(),
  availableDurations: z.array(z.number().int().positive()).optional(),
  permissionMode: z.enum(['current', 'scoped']).optional(),
  permissions: z.array(delegationPermissionAppSchema).optional(),
});

const delegationStatusSchema = z.object({
  requestId: z.string().optional(),
  status: z.enum(['pending', 'approved', 'expired', 'revoked']),
  userId: idStringSchema.nullable().optional().default(null),
  grantId: z.string().nullable().optional().default(null),
  permissionMode: z.enum(['current', 'scoped']).optional(),
  scopes: z.array(z.string()).default([]),
  expiresAt: z.string().nullable().optional().default(null),
});

const delegationDetailSchema = z.object({
  grantId: z.string().min(1),
  status: z.string().min(1),
  permissionMode: z.enum(['current', 'scoped']).optional(),
  scopes: z.array(z.string()).default([]),
  expiresAt: z.string().nullable().optional().default(null),
});

const notificationReceiptSchema = z.object({
  notificationId: idStringSchema,
  acceptedAt: z.string().nullable().optional(),
});

const inboxExecutionAttemptSchema = z.object({
  version: z.union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)]),
  status: z.string(),
  recipientUserId: idStringSchema.nullable().optional().default(null),
  actionExecutionId: z.string().nullable().optional().default(null),
  outcome: z.string().nullable().optional().default(null),
});

const inboxExecutionsResponseSchema = z.union([
  z.array(inboxExecutionAttemptSchema),
  z.object({ items: z.array(inboxExecutionAttemptSchema) }).transform((v) => v.items),
  z
    .object({ executions: z.array(inboxExecutionAttemptSchema) })
    .transform((v) => v.executions),
]);

const orgUserSchema = z.object({
  userId: idStringSchema,
  username: z.string().optional(),
  displayName: z.string().optional(),
  name: z.string().optional(),
  email: z.string().optional(),
});

const orgUsersPageSchema = z.object({
  items: z.array(orgUserSchema),
  nextCursor: z.string().nullable().optional().default(null),
});

const orgDepartmentSchema = z.object({
  departmentId: idStringSchema.optional(),
  id: idStringSchema.optional(),
  name: z.string(),
  parentId: idStringSchema.nullable().optional().default(null),
});

const orgDepartmentsPageSchema = z.object({
  items: z.array(orgDepartmentSchema),
  nextCursor: z.string().nullable().optional().default(null),
});

const orgRoleSchema = z.object({
  roleId: idStringSchema.optional(),
  id: idStringSchema.optional(),
  name: z.string().optional(),
  roleName: z.string().optional(),
  description: z.string().optional(),
});

const orgRolesResponseSchema = z.union([
  z.array(orgRoleSchema),
  z.object({ items: z.array(orgRoleSchema) }),
]);

/**
 * Workbench SDK 平台集成桥接服务：
 * - 基于官方 @basilos-ai/workbench-sdk 承载应用 Token 管理、网关浏览器身份校验、
 *   Open API Scope 网关校验、官方用户同步协议、离线委托、组织目录与交互式站内信；
 * - 鉴权默认 fail-closed，仅在非生产环境显式配置 WORKBENCH_DEV_AUTH_BYPASS=true 时允许本地开发放行；
 * - 尚未开放的统一事件中心（CAP-07）严格通过 UnsupportedCapabilityError 显式报告，不伪造结果。
 */
const DELEGATED_CALLER_TTL_MS = 240_000;
const DELEGATED_CALLER_MAX_ENTRIES = 500;
const NUMERIC_APPLICATION_ID_RE = /^[1-9]\d*$/;

@Injectable()
export class WorkbenchSdkBridge implements WorkbenchPlatformPort {
  private readonly logger = new Logger(WorkbenchSdkBridge.name);
  private sdkClientCache: { key: string; client: WorkbenchClient } | null = null;
  private readonly delegatedCallerCache = new Map<
    string,
    { caller: GatewayCaller; expiresAt: number }
  >();

  constructor(
    private readonly config: ConfigService,
    @Inject(DATABASE) private readonly db: Database,
    @Optional() private readonly injectedSdkClient?: WorkbenchClient,
  ) {}

  get isGatewayAuthEnabled(): boolean {
    return (
      (this.config.get<string>('WORKBENCH_GATEWAY_AUTH_ENABLED') ?? 'false')
        .trim()
        .toLowerCase() === 'true'
    );
  }

  /**
   * 仅当显式开启 WORKBENCH_DEV_AUTH_BYPASS=true 且非 production 环境时允许本地开发绕过网关鉴权。
   * 其余所有情况（包括未配置环境变量）默认 fail-closed 拒绝匿名请求。
   */
  get isDevAuthBypassEnabled(): boolean {
    const nodeEnv = (this.config.get<string>('NODE_ENV') ?? '').trim().toLowerCase();
    if (nodeEnv === 'production') return false;
    return (
      (this.config.get<string>('WORKBENCH_DEV_AUTH_BYPASS') ?? 'false')
        .trim()
        .toLowerCase() === 'true'
    );
  }

  getWorkbenchOrigin(): string | null {
    return this.originOrNull;
  }

  private get originOrNull(): string | null {
    const raw = (this.config.get<string>('WORKBENCH_ORIGIN') ?? '').trim();
    if (!raw) return null;
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('WORKBENCH_ORIGIN 必须使用 http 或 https 协议');
    }
    return parsed.origin;
  }

  private requireOrigin(): string {
    const origin = this.originOrNull;
    if (!origin) {
      throw new PlatformIntegrationError(
        'APP_UNAUTHORIZED',
        '未配置 WORKBENCH_ORIGIN，无法访问 Workbench 平台接口',
      );
    }
    return origin;
  }

  private get applicationId(): string | null {
    const raw = (this.config.get<string>('WORKBENCH_APPLICATION_ID') ?? '').trim();
    return NUMERIC_APPLICATION_ID_RE.test(raw) ? raw : null;
  }

  private get clientId(): string {
    return (
      this.config.get<string>('WORKBENCH_CLIENT_ID') ??
      this.config.get<string>('WORKBENCH_APP_ID') ??
      ''
    ).trim();
  }

  private get clientSecret(): string {
    return (
      this.config.get<string>('WORKBENCH_CLIENT_SECRET') ??
      this.config.get<string>('WORKBENCH_APP_SECRET') ??
      ''
    ).trim();
  }

  private get staticAccessToken(): string {
    return (this.config.get<string>('WORKBENCH_ACCESS_TOKEN') ?? '').trim();
  }

  private get gatewaySigningSecret(): string {
    return (
      this.config.get<string>('WORKBENCH_GATEWAY_SIGNING_SECRET') ?? ''
    ).trim();
  }

  private get apiAudience(): string | undefined {
    const raw = (
      this.config.get<string>('WORKBENCH_API_AUDIENCE') ??
      this.config.get<string>('WORKBENCH_AUDIENCE') ??
      ''
    ).trim();
    return raw || undefined;
  }

  private get platformAudience(): string {
    return (
      this.config.get<string>('WORKBENCH_PLATFORM_AUDIENCE') ?? 'workbench'
    ).trim();
  }

  private get requestTimeoutMs(): number {
    const raw = Number(this.config.get<string>('WORKBENCH_TIMEOUT_MS') ?? '15000');
    return Number.isFinite(raw) && raw > 0 ? raw : 15000;
  }

  private getSdkClient(): WorkbenchClient | null {
    const origin = this.originOrNull;
    if (!origin) return null;
    if (this.injectedSdkClient) {
      return this.injectedSdkClient;
    }
    const key = `${origin}|${this.clientId}|${this.clientSecret}|${this.apiAudience ?? ''}|${this.requestTimeoutMs}`;
    if (this.sdkClientCache?.key === key) {
      return this.sdkClientCache.client;
    }
    const parsed = new URL(origin);
    const allowInsecureLocalhost =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    const client = new WorkbenchClient({
      url: origin,
      ...(this.apiAudience ? { audience: this.apiAudience } : {}),
      ...(this.clientId && this.clientSecret
        ? {
            credentials: {
              clientId: this.clientId,
              clientSecret: this.clientSecret,
            },
          }
        : {}),
      timeoutMs: this.requestTimeoutMs,
      allowInsecureLocalhost,
    });
    this.sdkClientCache = { key, client };
    return client;
  }

  requireSdkClient(): WorkbenchClient {
    this.requireOrigin();
    const client = this.getSdkClient();
    if (!client) {
      throw new PlatformIntegrationError(
        'APP_UNAUTHORIZED',
        '尚未配置 Workbench 平台地址，无法调用平台接口',
      );
    }
    return client;
  }

  getServicePlatform() {
    const sdk = this.requireSdkClient();
    return sdkPlatform(sdk.asService());
  }

  evictDelegatedCaller(grantId?: string | null): void {
    if (!grantId) {
      this.delegatedCallerCache.clear();
      return;
    }
    const prefix = `${grantId}:`;
    for (const key of this.delegatedCallerCache.keys()) {
      if (key.startsWith(prefix)) {
        this.delegatedCallerCache.delete(key);
      }
    }
  }

  private pruneDelegatedCallers(now: number): void {
    for (const [key, entry] of this.delegatedCallerCache.entries()) {
      if (entry.expiresAt <= now) {
        this.delegatedCallerCache.delete(key);
      }
    }
    while (this.delegatedCallerCache.size >= DELEGATED_CALLER_MAX_ENTRIES) {
      const oldest = this.delegatedCallerCache.keys().next().value;
      if (oldest === undefined) break;
      this.delegatedCallerCache.delete(oldest);
    }
  }

  async resolveAgentPlatform(
    caller?: AgentCallerContext,
    _scopes: string[] = ['agents.invoke'],
  ) {
    const sdk = this.requireSdkClient();
    if (caller?.offlineGrantId) {
      const cacheKey = `${caller.offlineGrantId}:dynamic`;
      const now = Date.now();
      const cached = this.delegatedCallerCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return sdkPlatform(cached.caller);
      }
      this.pruneDelegatedCallers(now);
      const delegated = await sdk.asDelegatedUser(caller.offlineGrantId);
      this.delegatedCallerCache.set(cacheKey, {
        caller: delegated,
        expiresAt: now + DELEGATED_CALLER_TTL_MS,
      });
      return sdkPlatform(delegated);
    }
    if (caller?.userContext && caller.userContext.expiresAt > Date.now()) {
      return sdkPlatform(sdk.asUser(caller.userContext));
    }
    return sdkPlatform(sdk.asService());
  }

  async tryReadUserContext(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<GatewayUserContext | null> {
    const sdkClient = this.getSdkClient();
    if (!sdkClient) return null;
    try {
      return await sdkClient.readUserContext(headers);
    } catch {
      return null;
    }
  }

  getAppManifest(): WorkbenchAppManifest {
    return {
      appId: this.applicationId ?? (this.clientId || 'workbench-workflow'),
      appName: 'Workbench Workflow',
      version: '0.1.0',
      sdkPackage: `@basilos-ai/workbench-sdk@${SDK_VERSION}`,
      requiredPlatformScopes: [
        'openid',
        'profile',
        'agents.read',
        'agents.invoke',
        'agents.outputs.read',
        'delegations.manage',
        'delegations.approve',
        'notifications.send',
        'notifications.interact',
        'notifications.update',
        'users.read',
        'departments.read',
        'roles.read',
        'apps.capabilities.discover',
        'apps.capabilities.invoke',
      ],
      exposedOpenApiScopes: [
        {
          scope: 'workflow:capabilities:read',
          description: '发现已开放的工作流稳定能力与输入输出契约',
          endpoints: ['GET /api/open/capabilities/:key', 'GET /api/workbench/manifest'],
        },
        {
          scope: 'workflow:capabilities:invoke',
          description: '异步调用已发布并开放的工作流能力并获取运行实例 ID',
          endpoints: ['POST /api/open/capabilities/:key/invoke'],
        },
        {
          scope: 'workflow:runs:read',
          description: '查询工作流运行状态、轮次明细与结构化产物',
          endpoints: ['GET /api/runs/:runId', 'GET /api/runs/:runId/events'],
        },
        {
          scope: 'workflow:human-tasks:complete',
          description: '提交人工审批、信息补充或处理结果以恢复流程执行',
          endpoints: ['POST /api/runs/:runId/human-tasks/:taskId/complete'],
        },
        {
          scope: 'workflow.execute',
          description: '在 Workbench 交互式站内信卡片中重试或响应工作流人工介入',
          endpoints: [
            'POST /api/open/notifications/runs/retry',
            'POST /api/open/notifications/interventions/respond',
          ],
        },
        {
          scope: 'workflow.ax.read',
          description: 'AX: 读取工作流上下文、编排规范、分级蓝图、运行历史及诊断结果',
          endpoints: [
            'POST /api/open/ax/workflows/context',
            'POST /api/open/ax/workflows/guide',
            'POST /api/open/ax/workflows/get',
            'POST /api/open/ax/workflows/runs/list',
            'POST /api/open/ax/workflows/runs/inspect',
          ],
        },
        {
          scope: 'workflow.ax.write',
          description: 'AX: 通过声明式蓝图或增量补丁创建、修改与发布工作流',
          endpoints: [
            'POST /api/open/ax/workflows/blueprint/save',
            'POST /api/open/ax/workflows/blueprint/patch',
            'POST /api/open/ax/workflows/publish',
          ],
        },
        {
          scope: 'workflow.ax.execute',
          description: 'AX: 试跑工作流草稿或启动正式版运行',
          endpoints: ['POST /api/open/ax/workflows/runs/execute'],
        },
        {
          scope: 'workflow.artifacts.read',
          description: '按引用 ref 读取工作流归档文件原件（workbench_files_v1）',
          endpoints: ['POST /api/open/artifacts/fetch'],
        },
        {
          scope: 'workflow.artifacts.write',
          description: '通过 multipart/form-data 上传文件原件至工作流产物库',
          endpoints: ['POST /api/open/artifacts/upload'],
        },
        {
          scope: 'users.sync',
          description: '接收 Workbench 平台推送的成员变更与启停状态同步',
          endpoints: ['PUT /api/integration/users/:workbenchUserId'],
        },
      ],
    };
  }

  getCapabilityReadiness(): WorkbenchCapabilityReadinessItem[] {
    const hasOrigin = Boolean(this.originOrNull);
    const hasAppCreds = Boolean(this.clientId && this.clientSecret);
    const hasStaticToken = Boolean(this.staticAccessToken);
    const hasGatewaySecret = Boolean(this.gatewaySigningSecret);

    return [
      {
        key: 'sso_identity',
        name: 'SSO 用户身份识别',
        category: 'sdk_direct',
        status: hasOrigin ? 'configured' : 'awaiting_env',
        note: hasOrigin
          ? '已接入 Workbench SSO Bearer / userinfo 校验通道'
          : '待配置 WORKBENCH_ORIGIN 启用线上 SSO 令牌校验',
      },
      {
        key: 'gateway_auth',
        name: '网关鉴权与 Scope 校验',
        category: 'sdk_direct',
        status: hasOrigin || hasGatewaySecret ? 'configured' : 'awaiting_env',
        note:
          hasOrigin || hasGatewaySecret
            ? '已启用默认 fail-closed 网关鉴权与 Open API Scope 校验'
            : '待配置 WORKBENCH_ORIGIN 或 WORKBENCH_GATEWAY_SIGNING_SECRET',
      },
      {
        key: 'user_sync',
        name: '官方用户同步协议',
        category: 'sdk_direct',
        status: 'configured',
        note: '已挂载 PUT /api/integration/users/:workbenchUserId 并持久化至 PostgreSQL workbench_users（含版本防重放）',
      },
      {
        key: 'app_token',
        name: '应用身份与 Token 管理',
        category: 'sdk_direct',
        status:
          (hasOrigin && hasAppCreds) || hasStaticToken
            ? 'configured'
            : 'awaiting_env',
        note:
          hasOrigin && hasAppCreds
            ? '已启用 OAuth2 client_credentials 自动签发与过期前刷新'
            : hasStaticToken
              ? '当前使用静态 WORKBENCH_ACCESS_TOKEN，建议配置 WORKBENCH_APP_ID/SECRET 启用自动续期'
              : '待配置 WORKBENCH_ORIGIN 与 WORKBENCH_APP_ID / WORKBENCH_APP_SECRET',
      },
      {
        key: 'open_api_scopes',
        name: '开放 API 与 Scope 校验',
        category: 'sdk_direct',
        status: 'configured',
        note: '已通过 WorkbenchOpenApiGuard 与 @ExposeApi 对外开放能力及站内信重试接口',
      },
      {
        key: 'agent_runtime',
        name: 'Agent 目录、执行、取消与产物',
        category: 'sdk_direct',
        status: hasOrigin && hasAppCreds ? 'configured' : 'awaiting_env',
        note: '已全面迁移至官方 platform(caller) SDK，支持目录查询、执行、取消、SSE 事件流与产物下载',
      },
      {
        key: 'offline_delegation',
        name: '离线用户委托',
        category: 'sdk_direct',
        status: hasOrigin && hasAppCreds ? 'configured' : 'awaiting_env',
        note: '已接入官方 createOfflineDelegation / requestBackgroundAccess / asDelegatedUser 后台换票',
      },
      {
        key: 'inbox_notification',
        name: '交互式站内信与组织目录',
        category: 'sdk_direct',
        status: hasOrigin && hasAppCreds ? 'configured' : 'awaiting_env',
        note: '已接入官方失败通知 Action Card 发送、回调处理与对账能力',
      },
      {
        key: 'event_center',
        name: '统一事件中心',
        category: 'sdk_direct',
        status: hasOrigin && hasAppCreds ? 'configured' : 'awaiting_env',
        note: '已对接事件中心 v1：支持目录查询、动态订阅、/_workbench/events 票据兑换接收器、收件箱幂等与 Agent 终态通知',
      },
    ];
  }

  /**
   * 校验来自 Workbench 网关或 SSO 的真实身份：
   * 1. 若携带网关签名头（x-workbench-user-id / x-workbench-timestamp / x-workbench-signature），
   *    使用 WORKBENCH_GATEWAY_SIGNING_SECRET 做防重放与常量时间 HMAC-SHA256 验签；
   * 2. 若配置了 WORKBENCH_ORIGIN，尝试官方 SDK readBrowserUser 校验；
   * 3. 若携带 Authorization: Bearer <token>，调用 Workbench SSO userinfo 接口校验并提取真实用户；
   * 4. 若用户已在 workbench_users 表中被平台同步为 active=false，拒绝认证。
   */
  async authenticateRequest(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WorkbenchUserIdentity | null> {
    let identity: WorkbenchUserIdentity | null =
      this.verifyGatewaySignedHeaders(headers);

    if (!identity) {
      const sdkClient = this.getSdkClient();
      const applicationId = this.applicationId;
      if (sdkClient && applicationId) {
        try {
          const browserUser = await sdkClient.readBrowserUser(headers, applicationId);
          identity = {
            userId: browserUser.userId,
            username: browserUser.username ?? browserUser.userId,
            displayName: browserUser.displayName ?? browserUser.username,
            roles: [],
            authSource: 'gateway_hmac',
          };
        } catch {
          // 未携带官方网关浏览器头或验签失败时继续尝试 SSO Bearer 校验
        }
      }
    }

    if (!identity) {
      const authHeader = readSingleHeader(headers, 'authorization');
      if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
        const token = authHeader.slice(7).trim();
        if (token) {
          identity = await this.verifySsoBearerToken(token);
        }
      }
    }

    if (!identity) return null;

    // 若官方用户同步已将该成员标记为停用，禁止访问业务接口
    const existingSynced = await this.getSyncedUser(identity.userId);
    if (existingSynced && !existingSynced.active) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_USER_DISABLED',
        message: '当前 Workbench 用户已被管理员停用',
      });
    }

    await this.syncUser(identity);
    return identity;
  }

  /**
   * 校验 Open API / 平台集成回调的网关令牌与 Scope（复用官方 SDK verifyGatewayRequest）。
   */
  async verifyOpenApiRequest(
    headers: Record<string, string | string[] | undefined>,
    requirements: AuthorizationRequirements,
    action: string,
    method: string,
  ): Promise<Actor | null> {
    const sdkClient = this.getSdkClient();
    if (sdkClient) {
      return sdkClient.verifyGatewayRequest(headers, requirements, action, method);
    }
    if (this.isDevAuthBypassEnabled) {
      return null;
    }
    throw new UnauthorizedException({
      code: 'WORKBENCH_OPENAPI_AUTH_REQUIRED',
      message: '未配置 Workbench 网关验签能力，拒绝未认证的开放接口调用',
    });
  }

  /**
   * 处理官方 SDK USER_SYNC_OPERATION（PUT /integration/users/:workbenchUserId）：
   * 优先通过官方 receiveUserSync 校验网关调用者与请求体，并按 version 幂等/防回退持久化至 PostgreSQL。
   */
  async handleOfficialUserSyncRequest(
    headers: Record<string, string | string[] | undefined>,
    method: string,
    workbenchUserId: string,
    body: unknown,
  ): Promise<{ applied: boolean; version: number; active: boolean }> {
    const sdkClient = this.getSdkClient();
    let result: { applied: boolean; version: number; active: boolean } = {
      applied: false,
      version: 0,
      active: true,
    };

    if (sdkClient) {
      await receiveUserSync(
        sdkClient,
        headers,
        method,
        workbenchUserId,
        body,
        async (id, update) => {
          result = await this.applyUserSync(id, update);
        },
      );
      return result;
    }

    if (!this.isDevAuthBypassEnabled) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_USER_SYNC_AUTH_REQUIRED',
        message: '未配置 Workbench 网关验签能力，拒绝未认证的用户同步请求',
      });
    }

    const raw =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    if (
      !raw ||
      typeof raw.active !== 'boolean' ||
      (typeof raw.version !== 'string' && typeof raw.version !== 'number')
    ) {
      throw new BadRequestException({
        code: 'INVALID_USER_SYNC_PAYLOAD',
        message: '用户同步请求缺少合法的 active 或 version 字段',
      });
    }
    return this.applyUserSync(workbenchUserId, {
      active: raw.active,
      version: String(raw.version),
      profile:
        raw.profile !== null &&
        typeof raw.profile === 'object' &&
        !Array.isArray(raw.profile)
          ? (raw.profile as UserSyncRequest['profile'])
          : undefined,
    });
  }

  private verifyGatewaySignedHeaders(
    headers: Record<string, string | string[] | undefined>,
  ): WorkbenchUserIdentity | null {
    const secret = this.gatewaySigningSecret;
    if (!secret) return null;

    const userId = readSingleHeader(headers, 'x-workbench-user-id');
    const timestampRaw = readSingleHeader(headers, 'x-workbench-timestamp');
    const signature = readSingleHeader(headers, 'x-workbench-signature');
    if (!userId || !timestampRaw || !signature) return null;

    const timestampMs = Number(timestampRaw);
    if (
      !Number.isFinite(timestampMs) ||
      Math.abs(Date.now() - timestampMs) > GATEWAY_TIMESTAMP_SKEW_MS
    ) {
      this.logger.warn('拒绝过期或非法的 Workbench 网关时间戳');
      return null;
    }

    const username = readSingleHeader(headers, 'x-workbench-username') || userId;
    const rolesHeader = readSingleHeader(headers, 'x-workbench-roles') || '';
    const tenantId = readSingleHeader(headers, 'x-workbench-tenant-id') || '';

    const canonical = `${userId}\n${username}\n${rolesHeader}\n${tenantId}\n${timestampRaw}`;
    const expectedHex = createHmac('sha256', secret)
      .update(canonical)
      .digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    const actualBuf = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    if (
      expectedBuf.length !== actualBuf.length ||
      !timingSafeEqual(expectedBuf, actualBuf)
    ) {
      this.logger.warn('拒绝无效的 Workbench 网关签名');
      return null;
    }

    const roles = rolesHeader
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const displayName =
      readSingleHeader(headers, 'x-workbench-display-name') || username;
    const email = readSingleHeader(headers, 'x-workbench-email') || undefined;

    return {
      userId,
      username,
      displayName,
      email,
      roles,
      tenantId: tenantId || undefined,
      authSource: 'gateway_hmac',
    };
  }

  private async verifySsoBearerToken(
    token: string,
  ): Promise<WorkbenchUserIdentity | null> {
    const origin = this.originOrNull;
    if (!origin) return null;

    const userInfoPath = (
      this.config.get<string>('WORKBENCH_SSO_USERINFO_PATH') ?? '/oauth/userinfo'
    ).trim();
    const url = new URL(userInfoPath.startsWith('/') ? userInfoPath : `/${userInfoPath}`, origin);
    if (url.origin !== origin) {
      throw new Error('WORKBENCH_SSO_USERINFO_PATH 不能指向外部域名');
    }

    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as Record<string, unknown>;
    const data =
      payload.data !== null &&
      typeof payload.data === 'object' &&
      !Array.isArray(payload.data)
        ? (payload.data as Record<string, unknown>)
        : payload;
    const userId = String(data.sub ?? data.userId ?? data.id ?? '').trim();
    if (!userId) return null;

    const username = String(data.preferred_username ?? data.username ?? userId).trim();
    const displayName =
      typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : username;
    const email =
      typeof data.email === 'string' && data.email.trim()
        ? data.email.trim()
        : undefined;
    const roles = Array.isArray(data.roles)
      ? data.roles.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : [];
    const tenantId =
      typeof data.tenantId === 'string' && data.tenantId.trim()
        ? data.tenantId.trim()
        : undefined;

    return {
      userId,
      username,
      displayName,
      email,
      roles,
      tenantId,
      authSource: 'sso_bearer',
    };
  }

  async syncUser(identity: WorkbenchUserIdentity): Promise<SyncedWorkbenchUser> {
    const now = new Date();
    const roles = Array.from(new Set(identity.roles));
    const displayName = identity.displayName || identity.username;
    const email = identity.email ?? null;

    const [row] = await this.db
      .insert(workbenchUsers)
      .values({
        workbenchUserId: identity.userId,
        active: true,
        version: 0,
        username: identity.username,
        displayName,
        email,
        roles,
        syncedAt: now,
      })
      .onConflictDoUpdate({
        target: workbenchUsers.workbenchUserId,
        set: {
          username: identity.username,
          displayName,
          email,
          roles,
          syncedAt: now,
        },
      })
      .returning();

    return {
      userId: row.workbenchUserId,
      active: row.active,
      version: row.version,
      username: row.username ?? row.workbenchUserId,
      displayName: row.displayName ?? row.username ?? row.workbenchUserId,
      email: row.email ?? null,
      roles: row.roles ?? [],
      tenantId: identity.tenantId ?? null,
      syncedAt: row.syncedAt.toISOString(),
    };
  }

  async applyUserSync(
    workbenchUserId: string,
    update: UserSyncRequest,
  ): Promise<{ applied: boolean; version: number; active: boolean }> {
    const incomingVersion = Number.parseInt(String(update.version).trim(), 10);
    if (!Number.isInteger(incomingVersion) || incomingVersion < 0) {
      throw new BadRequestException({
        code: 'INVALID_USER_SYNC_VERSION',
        message: '用户同步版本号必须为非负整数',
      });
    }

    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(workbenchUsers)
        .where(eq(workbenchUsers.workbenchUserId, workbenchUserId))
        .limit(1);

      if (existing && incomingVersion <= existing.version) {
        return {
          applied: false,
          version: existing.version,
          active: existing.active,
        };
      }

      const displayName =
        typeof update.profile?.displayName === 'string'
          ? update.profile.displayName
          : existing?.displayName ?? workbenchUserId;
      const email =
        update.profile?.email !== undefined
          ? update.profile.email ?? null
          : existing?.email ?? null;
      const now = new Date();

      await tx
        .insert(workbenchUsers)
        .values({
          workbenchUserId,
          active: update.active,
          version: incomingVersion,
          username: existing?.username ?? workbenchUserId,
          displayName,
          email,
          roles: existing?.roles ?? [],
          profile: (update.profile ?? null) as Record<string, unknown> | null,
          syncedAt: now,
        })
        .onConflictDoUpdate({
          target: workbenchUsers.workbenchUserId,
          set: {
            active: update.active,
            version: incomingVersion,
            displayName,
            email,
            profile: (update.profile ?? null) as Record<string, unknown> | null,
            syncedAt: now,
          },
        });

      return {
        applied: true,
        version: incomingVersion,
        active: update.active,
      };
    });
  }

  async getSyncedUser(userId: string): Promise<SyncedWorkbenchUser | null> {
    const [row] = await this.db
      .select()
      .from(workbenchUsers)
      .where(eq(workbenchUsers.workbenchUserId, userId))
      .limit(1);
    if (!row) return null;
    return {
      userId: row.workbenchUserId,
      active: row.active,
      version: row.version,
      username: row.username ?? row.workbenchUserId,
      displayName: row.displayName ?? row.username ?? row.workbenchUserId,
      email: row.email ?? null,
      roles: row.roles ?? [],
      tenantId: null,
      syncedAt: row.syncedAt.toISOString(),
    };
  }

  async getAppAccessToken(scopes: string[] = []): Promise<string> {
    const sdkClient = this.getSdkClient();
    if (sdkClient && this.clientId && this.clientSecret) {
      const token = await sdkClient.getApplicationToken({
        audience: this.platformAudience,
        scopes,
      });
      return token.accessToken;
    }

    if (this.staticAccessToken) {
      return this.staticAccessToken;
    }

    throw new PlatformIntegrationError(
      'APP_UNAUTHORIZED',
      '未配置 Workbench 应用凭据，请联系管理员配置应用授权',
    );
  }

  async discoverAppCapabilities(
    appKey?: string,
  ): Promise<WorkbenchAppCapability[]> {
    const sdkClient = this.requireSdkClient();
    const entries = await sdkClient.catalog('application');
    const capabilities: WorkbenchAppCapability[] = [];
    for (const entry of entries) {
      if (appKey && entry.audience !== appKey) continue;
      for (const action of entry.manifest?.api?.apiActions ?? []) {
        capabilities.push({
          appKey: entry.audience,
          capabilityKey: action.key,
          name: action.key,
          description: `${action.method} ${action.path}`,
        });
      }
    }
    return capabilities;
  }

  async invokeAppCapability(params: {
    appKey: string;
    capabilityKey: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<unknown> {
    const sdkClient = this.requireSdkClient();
    const response = await sdkClient
      .asService()
      .callAction(params.appKey, params.capabilityKey, {
        body: params.input,
        ...(params.idempotencyKey
          ? { idempotencyKey: params.idempotencyKey }
          : {}),
      });
    if (!response.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(response.status));
    }
    try {
      return await response.json();
    } catch {
      throw new WorkbenchError('invalid_response', 'Invalid Workbench response');
    }
  }

  // -------------------------------------------------------------------------
  // CAP-04：离线用户委托（官方 SDK platform(sdk.asService())）
  // -------------------------------------------------------------------------

  async createOfflineDelegation(params: {
    description: string;
    resourceRef?: string;
    scopes?: string[];
    expiresInDays?: 7 | 30 | 90 | 180;
  }): Promise<OfflineDelegationRequestView> {
    const res = await this.getServicePlatform().createOfflineDelegation(params);
    const data = await this.parseEnvelope(res, delegationRequestCreateSchema);
    return {
      requestId: data.requestId,
      expiresAt: data.expiresAt ?? undefined,
      ...(data.requestExpiresAt !== undefined
        ? { requestExpiresAt: data.requestExpiresAt }
        : {}),
      ...(data.maxDays !== undefined ? { maxDays: data.maxDays } : {}),
      ...(data.availableDurations !== undefined
        ? { availableDurations: data.availableDurations }
        : {}),
      ...(data.permissionMode !== undefined
        ? { permissionMode: data.permissionMode }
        : {}),
      ...(data.permissions !== undefined
        ? { permissions: data.permissions }
        : {}),
    };
  }

  async approveOfflineDelegation(
    params: {
      requestId: string;
      expiresInDays?: 7 | 30 | 90 | 180;
      scopes?: string[];
    },
    userContext: GatewayUserContext,
  ): Promise<OfflineDelegationStatusView> {
    const sdk = this.requireSdkClient();
    const online = sdkPlatform(sdk.asUser(userContext));
    const res = await online.approveOfflineDelegation(params);
    return this.parseEnvelope(res, delegationStatusSchema);
  }

  async getDelegationRequest(
    requestId: string,
  ): Promise<OfflineDelegationStatusView> {
    const res = await this.getServicePlatform().getDelegationRequest(requestId);
    return this.parseEnvelope(res, delegationStatusSchema);
  }

  async getOfflineDelegation(
    grantId: string,
  ): Promise<OfflineDelegationDetailView> {
    const res = await this.getServicePlatform().getOfflineDelegation(grantId);
    return this.parseEnvelope(res, delegationDetailSchema);
  }

  async revokeOfflineDelegation(grantId: string): Promise<void> {
    const res = await this.getServicePlatform().revokeOfflineDelegation(grantId);
    if (!res.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(res.status));
    }
  }

  // -------------------------------------------------------------------------
  // CAP-06：交互式站内信与组织架构目录
  // -------------------------------------------------------------------------

  async sendInboxNotification(
    params: InboxNotificationCardParams,
    idempotencyKey: string,
  ): Promise<InboxNotificationReceipt> {
    const res = await this.getServicePlatform().sendInboxNotification(
      params,
      idempotencyKey,
    );
    const data = await this.parseEnvelope(res, notificationReceiptSchema);
    return {
      notificationId: data.notificationId,
      acceptedAt: data.acceptedAt ?? new Date().toISOString(),
    };
  }

  async updateInboxNotification(
    notificationId: string,
    body: InboxUpdate,
  ): Promise<void> {
    const res = await this.getServicePlatform().updateInboxNotification(
      notificationId,
      body,
    );
    if (!res.ok) {
      throw new PlatformIntegrationError(classifyHttpStatus(res.status));
    }
  }

  async listInboxExecutions(
    notificationId: string,
  ): Promise<InboxExecutionAttempt[]> {
    const res = await this.getServicePlatform().listInboxExecutions(notificationId);
    return this.parseEnvelope(res, inboxExecutionsResponseSchema);
  }

  async listOrgUsers(
    options: { keyword?: string; cursor?: string; limit?: number } = {},
  ): Promise<{ items: WorkbenchOrgUser[]; nextCursor: string | null }> {
    const res = await this.getServicePlatform().listUsers(options);
    const page = await this.parseEnvelope(res, orgUsersPageSchema);
    return {
      items: page.items.map((u) => ({
        userId: u.userId,
        username: u.username,
        displayName: u.displayName ?? u.name ?? u.username ?? u.userId,
        email: u.email,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listOrgDepartments(
    options: { keyword?: string; cursor?: string; limit?: number } = {},
  ): Promise<{ items: WorkbenchOrgDepartment[]; nextCursor: string | null }> {
    const res = await this.getServicePlatform().listDepartments(options);
    const page = await this.parseEnvelope(res, orgDepartmentsPageSchema);
    return {
      items: page.items.map((d) => ({
        departmentId: d.departmentId ?? d.id ?? d.name,
        name: d.name,
        parentId: d.parentId,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listOrgRoles(): Promise<WorkbenchOrgRole[]> {
    const res = await this.getServicePlatform().listRoles();
    const raw = await this.parseEnvelope(res, orgRolesResponseSchema);
    const items = Array.isArray(raw) ? raw : raw.items;
    return items.map((r) => ({
      roleId: r.roleId ?? r.id ?? r.name ?? r.roleName ?? '',
      name: r.name ?? r.roleName ?? r.roleId ?? r.id ?? '',
      description: r.description,
    }));
  }

  async listOrgRoleUsers(
    roleId: string,
    options: { keyword?: string; cursor?: string; limit?: number } = {},
  ): Promise<{ items: WorkbenchOrgUser[]; nextCursor: string | null }> {
    const res = await this.getServicePlatform().listRoleUsers(roleId, options);
    const page = await this.parseEnvelope(res, orgUsersPageSchema);
    return {
      items: page.items.map((u) => ({
        userId: u.userId,
        username: u.username,
        displayName: u.displayName ?? u.name ?? u.username ?? u.userId,
        email: u.email,
      })),
      nextCursor: page.nextCursor,
    };
  }

  // -------------------------------------------------------------------------
  // CAP-07：统一事件中心 v1（基于官方 client.event）
  // -------------------------------------------------------------------------

  private async readAllEventPages<T>(
    operation: 'catalog' | 'list',
  ): Promise<T[]> {
    const client = this.requireSdkClient();
    const rows: T[] = [];
    let cursor: string | undefined;
    do {
      const page = (await client.event({
        operation,
        ...(cursor ? { cursor } : {}),
      })) as { items?: unknown; nextCursor?: unknown };
      if (!Array.isArray(page?.items)) {
        throw new PlatformIntegrationError(
          'CONTRACT_MISMATCH',
          `事件中心 ${operation} 返回缺少 items 数组`,
        );
      }
      rows.push(...(page.items as T[]));
      if (page.nextCursor === null || page.nextCursor === undefined) break;
      if (typeof page.nextCursor !== 'string' || !page.nextCursor) {
        throw new PlatformIntegrationError(
          'CONTRACT_MISMATCH',
          `事件中心 ${operation} 返回非法游标`,
        );
      }
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  }

  async listPlatformEventCatalog(): Promise<PlatformEventCatalogItem[]> {
    return this.readAllEventPages<PlatformEventCatalogItem>('catalog');
  }

  async listPlatformEventSubscriptions(): Promise<
    PlatformEventSubscriptionItem[]
  > {
    return this.readAllEventPages<PlatformEventSubscriptionItem>('list');
  }

  async subscribePlatformEventV1(params: {
    sourceApp: string;
    eventKey: string;
    version: number;
    filter?: PlatformEventFilter[];
  }): Promise<{ id: string }> {
    const client = this.requireSdkClient();
    const data = (await client.event({
      operation: 'subscribe',
      sourceApp: params.sourceApp,
      eventKey: params.eventKey,
      version: params.version,
      ...(params.filter?.length ? { filter: params.filter } : {}),
    })) as { id?: unknown };
    if (typeof data?.id !== 'string' || !data.id) {
      throw new PlatformIntegrationError(
        'CONTRACT_MISMATCH',
        '事件中心 subscribe 未返回合法订阅 ID',
      );
    }
    return { id: data.id };
  }

  async updatePlatformEventSubscription(params: {
    id: string;
    revision: string;
    enabled: boolean;
    filter?: PlatformEventFilter[];
  }): Promise<{ id: string; revision: string }> {
    const client = this.requireSdkClient();
    const data = (await client.event({
      operation: 'update',
      id: params.id,
      revision: params.revision,
      enabled: params.enabled,
      ...(params.filter !== undefined ? { filter: params.filter } : {}),
    })) as { id?: unknown; revision?: unknown };
    if (typeof data?.id !== 'string' || typeof data?.revision !== 'string') {
      throw new PlatformIntegrationError(
        'CONTRACT_MISMATCH',
        '事件中心 update 返回格式异常',
      );
    }
    return { id: data.id, revision: data.revision };
  }

  async unsubscribePlatformEvent(params: {
    id: string;
    revision: string;
  }): Promise<{ id: string; revision: string }> {
    const client = this.requireSdkClient();
    const data = (await client.event({
      operation: 'unsubscribe',
      id: params.id,
      revision: params.revision,
    })) as { id?: unknown; revision?: unknown };
    if (typeof data?.id !== 'string' || typeof data?.revision !== 'string') {
      throw new PlatformIntegrationError(
        'CONTRACT_MISMATCH',
        '事件中心 unsubscribe 返回格式异常',
      );
    }
    return { id: data.id, revision: data.revision };
  }

  async redeemPlatformEventTicket(
    ticket: string,
  ): Promise<RedeemedPlatformEvent> {
    const client = this.requireSdkClient();
    const redeemed = (await client.event({
      operation: 'redeem',
      ticket,
    })) as Record<string, unknown>;
    const {
      ack,
      eventId,
      deliveryId,
      subscriptionId,
      sourceApp,
      eventKey,
      version,
      occurredAt,
      data,
    } = redeemed;
    if (
      typeof ack !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(ack) ||
      typeof eventId !== 'string' ||
      typeof deliveryId !== 'string' ||
      typeof subscriptionId !== 'string' ||
      typeof sourceApp !== 'string' ||
      typeof eventKey !== 'string' ||
      typeof version !== 'number' ||
      typeof occurredAt !== 'string' ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      !Object.values(data).every((v) =>
        ['string', 'number', 'boolean'].includes(typeof v),
      )
    ) {
      throw new PlatformIntegrationError(
        'CONTRACT_MISMATCH',
        '事件票据兑换响应不符合协议约束',
      );
    }
    return {
      ack,
      eventId,
      deliveryId,
      subscriptionId,
      sourceApp,
      eventKey,
      version,
      occurredAt,
      data: data as Record<string, string | number | boolean>,
    };
  }

  async subscribePlatformEvent(
    eventType: string,
  ): Promise<PlatformEventSubscription> {
    const match = /^([^/]+)\/([^@]+)@(\d+)$/.exec(eventType.trim());
    if (!match) {
      throw new UnsupportedCapabilityError(`events.center:${eventType}`);
    }
    const [, sourceApp, eventKey, ver] = match;
    const { id } = await this.subscribePlatformEventV1({
      sourceApp,
      eventKey,
      version: Number(ver),
    });
    return { subscriptionId: id, eventType, active: true };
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
    const envelope = envelopeSchema.safeParse(rawJson);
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

function readSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const raw = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0]?.trim() || null;
  if (typeof raw === 'string') return raw.trim() || null;
  return null;
}
