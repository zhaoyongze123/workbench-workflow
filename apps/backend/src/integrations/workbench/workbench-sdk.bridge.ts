import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  UnsupportedCapabilityError,
  type SyncedWorkbenchUser,
  type WorkbenchAppCapability,
  type WorkbenchAppManifest,
  type WorkbenchCapabilityReadinessItem,
  type WorkbenchPlatformPort,
  type WorkbenchUserIdentity,
} from './workbench.port.js';

interface CachedAppToken {
  accessToken: string;
  expiresAtMs: number;
  scopeKey: string;
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const GATEWAY_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;

/**
 * Workbench SDK 平台集成桥接服务：
 * 统一承载 SSO 身份识别、网关鉴权、用户同步、应用 Token 管理、
 * Open API Scope 声明、应用能力发现与调用；
 * 尚未开放的平台能力严格通过 UnsupportedCapabilityError 显式报告，不伪造结果。
 *
 * 注：当私有包 @basilos-ai/workbench-sdk 安装到运行环境后，可直接在本桥接层替换底层传输实现，
 * 业务模块始终只依赖 WORKBENCH_PLATFORM_PORT 与 WORKBENCH_PORT。
 */
@Injectable()
export class WorkbenchSdkBridge implements WorkbenchPlatformPort {
  private readonly logger = new Logger(WorkbenchSdkBridge.name);
  private readonly syncedUsers = new Map<string, SyncedWorkbenchUser>();
  private readonly tokenCache = new Map<string, CachedAppToken>();
  private readonly pendingTokenRequests = new Map<string, Promise<string>>();

  constructor(private readonly config: ConfigService) {}

  get isGatewayAuthEnabled(): boolean {
    return (
      (this.config.get<string>('WORKBENCH_GATEWAY_AUTH_ENABLED') ?? 'false')
        .trim()
        .toLowerCase() === 'true'
    );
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
      throw new Error('未配置 WORKBENCH_ORIGIN，无法访问 Workbench 平台接口');
    }
    return origin;
  }

  private get appId(): string {
    return (
      this.config.get<string>('WORKBENCH_APP_ID') ?? 'workbench-workflow'
    ).trim();
  }

  private get appSecret(): string {
    return (this.config.get<string>('WORKBENCH_APP_SECRET') ?? '').trim();
  }

  private get staticAccessToken(): string {
    return (this.config.get<string>('WORKBENCH_ACCESS_TOKEN') ?? '').trim();
  }

  private get gatewaySigningSecret(): string {
    return (
      this.config.get<string>('WORKBENCH_GATEWAY_SIGNING_SECRET') ?? ''
    ).trim();
  }

  private get requestTimeoutMs(): number {
    const raw = Number(this.config.get<string>('WORKBENCH_TIMEOUT_MS') ?? '15000');
    return Number.isFinite(raw) && raw > 0 ? raw : 15000;
  }

  getAppManifest(): WorkbenchAppManifest {
    return {
      appId: this.appId,
      appName: 'Workbench Workflow',
      version: '0.1.0',
      sdkPackage: '@basilos-ai/workbench-sdk',
      requiredPlatformScopes: [
        'openid',
        'profile',
        'agents.invoke',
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
      ],
    };
  }

  getCapabilityReadiness(): WorkbenchCapabilityReadinessItem[] {
    const hasOrigin = Boolean(this.originOrNull);
    const hasAppCreds = Boolean(this.appId && this.appSecret);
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
        name: '网关鉴权',
        category: 'sdk_direct',
        status: hasGatewaySecret ? 'configured' : 'awaiting_env',
        note: hasGatewaySecret
          ? '已接入网关 HMAC-SHA256 签名与防重放时间窗校验'
          : '待配置 WORKBENCH_GATEWAY_SIGNING_SECRET 与 WORKBENCH_GATEWAY_AUTH_ENABLED=true',
      },
      {
        key: 'user_sync',
        name: '用户同步',
        category: 'sdk_direct',
        status: 'configured',
        note: '支持将通过鉴权的 Workbench 用户身份与角色同步至本地缓存',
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
        name: '开放 API 与 Scope 声明',
        category: 'sdk_direct',
        status: 'configured',
        note: '已通过 /api/workbench/manifest 声明对外 Open API 与 Scope 清单',
      },
      {
        key: 'app_capabilities',
        name: '应用能力发现与调用',
        category: 'sdk_direct',
        status:
          hasOrigin && (hasAppCreds || hasStaticToken)
            ? 'configured'
            : 'awaiting_env',
        note: '已通过应用 Token 通道接通外部应用能力发现与调用代理',
      },
      {
        key: 'agent_runtime',
        name: 'Agent Runtime',
        category: 'adapter_ready',
        status: hasOrigin ? 'configured' : 'awaiting_env',
        note: '已建立 WORKBENCH_PORT 统一适配层；目录与取消接口待平台开放后接入',
      },
      {
        key: 'directory_users_roles',
        name: '用户及角色目录查询',
        category: 'unsupported',
        status: 'unsupported',
        note: '待平台开放 OAuth Scope（显式返回 UnsupportedCapabilityError）',
      },
      {
        key: 'offline_delegation',
        name: '离线用户委托',
        category: 'unsupported',
        status: 'unsupported',
        note: '待平台与 SDK 扩展（显式返回 UnsupportedCapabilityError）',
      },
      {
        key: 'event_center',
        name: '事件中心',
        category: 'unsupported',
        status: 'unsupported',
        note: '待平台开发（显式返回 UnsupportedCapabilityError）',
      },
      {
        key: 'inbox_notification',
        name: '站内信发送',
        category: 'unsupported',
        status: 'unsupported',
        note: '待平台开发（显式返回 UnsupportedCapabilityError）',
      },
    ];
  }

  /**
   * 校验来自 Workbench 网关或 SSO 的真实身份：
   * 1. 若携带网关签名头（x-workbench-user-id / x-workbench-timestamp / x-workbench-signature），
   *    使用 WORKBENCH_GATEWAY_SIGNING_SECRET 做防重放与常量时间 HMAC-SHA256 验签；
   * 2. 若携带 Authorization: Bearer <token>，调用 Workbench SSO userinfo 接口校验并提取真实用户；
   * 绝不信任未经签名的明文用户头。
   */
  async authenticateRequest(
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WorkbenchUserIdentity | null> {
    const gatewayUser = this.verifyGatewaySignedHeaders(headers);
    if (gatewayUser) {
      await this.syncUser(gatewayUser);
      return gatewayUser;
    }

    const authHeader = readSingleHeader(headers, 'authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) {
        const ssoUser = await this.verifySsoBearerToken(token);
        if (ssoUser) {
          await this.syncUser(ssoUser);
          return ssoUser;
        }
      }
    }

    return null;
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
    const record: SyncedWorkbenchUser = {
      userId: identity.userId,
      username: identity.username,
      displayName: identity.displayName || identity.username,
      email: identity.email ?? null,
      roles: Array.from(new Set(identity.roles)),
      tenantId: identity.tenantId ?? null,
      syncedAt: new Date().toISOString(),
    };
    this.syncedUsers.set(record.userId, record);
    return record;
  }

  getSyncedUser(userId: string): SyncedWorkbenchUser | null {
    return this.syncedUsers.get(userId) ?? null;
  }

  async getAppAccessToken(scopes: string[] = []): Promise<string> {
    const scopeKey = Array.from(new Set(scopes)).sort().join(' ');
    const cached = this.tokenCache.get(scopeKey);
    if (cached && cached.expiresAtMs - TOKEN_EXPIRY_BUFFER_MS > Date.now()) {
      return cached.accessToken;
    }

    const origin = this.originOrNull;
    if (origin && this.appId && this.appSecret) {
      const inflight = this.pendingTokenRequests.get(scopeKey);
      if (inflight) return inflight;

      const requestPromise = this.fetchClientCredentialsToken(origin, scopeKey)
        .finally(() => {
          this.pendingTokenRequests.delete(scopeKey);
        });
      this.pendingTokenRequests.set(scopeKey, requestPromise);
      return requestPromise;
    }

    if (this.staticAccessToken) {
      return this.staticAccessToken;
    }

    throw new Error(
      '未配置 Workbench 应用凭据（WORKBENCH_APP_ID / WORKBENCH_APP_SECRET 或 WORKBENCH_ACCESS_TOKEN）',
    );
  }

  private async fetchClientCredentialsToken(
    origin: string,
    scopeKey: string,
  ): Promise<string> {
    const tokenPath = (
      this.config.get<string>('WORKBENCH_TOKEN_PATH') ?? '/oauth/token'
    ).trim();
    const url = new URL(tokenPath.startsWith('/') ? tokenPath : `/${tokenPath}`, origin);
    if (url.origin !== origin) {
      throw new Error('WORKBENCH_TOKEN_PATH 不能指向外部域名');
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.appId,
      client_secret: this.appSecret,
      ...(scopeKey ? { scope: scopeKey } : {}),
    });

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    if (!response.ok) {
      throw new Error(`获取 Workbench 应用令牌失败 (HTTP ${response.status})`);
    }
    const payload = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!payload.access_token) {
      throw new Error('Workbench 令牌接口未返回 access_token');
    }
    const expiresInSec =
      typeof payload.expires_in === 'number' && payload.expires_in > 0
        ? payload.expires_in
        : 3600;
    this.tokenCache.set(scopeKey, {
      accessToken: payload.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
      scopeKey,
    });
    return payload.access_token;
  }

  async discoverAppCapabilities(
    appKey?: string,
  ): Promise<WorkbenchAppCapability[]> {
    const origin = this.requireOrigin();
    const token = await this.getAppAccessToken(['apps.capabilities.discover']);
    const path = appKey
      ? `/api/application/v1/apps/${encodeURIComponent(appKey)}/capabilities`
      : '/api/application/v1/capabilities';
    const url = new URL(path, origin);

    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`发现 Workbench 应用能力失败 (HTTP ${response.status})`);
    }
    const payload = (await response.json()) as {
      data?: WorkbenchAppCapability[];
      items?: WorkbenchAppCapability[];
    };
    return Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.items)
        ? payload.items
        : [];
  }

  async invokeAppCapability(params: {
    appKey: string;
    capabilityKey: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<unknown> {
    const origin = this.requireOrigin();
    const token = await this.getAppAccessToken(['apps.capabilities.invoke']);
    const url = new URL(
      `/api/application/v1/apps/${encodeURIComponent(params.appKey)}/capabilities/${encodeURIComponent(params.capabilityKey)}/invoke`,
      origin,
    );

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(params.idempotencyKey
          ? { 'Idempotency-Key': params.idempotencyKey }
          : {}),
      },
      body: JSON.stringify({ input: params.input }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(
        `调用 Workbench 应用能力 ${params.appKey}/${params.capabilityKey} 失败 (HTTP ${response.status})`,
      );
    }
    return response.json();
  }

  // -------------------------------------------------------------------------
  // 以下平台能力尚未开放，按约束统一显式抛出 UnsupportedCapabilityError，不伪造结果
  // -------------------------------------------------------------------------

  listDirectoryUsers(): Promise<never> {
    return Promise.reject(new UnsupportedCapabilityError('directory.users.list'));
  }

  listDirectoryRoles(): Promise<never> {
    return Promise.reject(new UnsupportedCapabilityError('directory.roles.list'));
  }

  requestOfflineDelegation(_userId: string, _scopes: string[]): Promise<never> {
    return Promise.reject(new UnsupportedCapabilityError('auth.delegation.offline'));
  }

  subscribePlatformEvent(_eventType: string): Promise<never> {
    return Promise.reject(new UnsupportedCapabilityError('events.center'));
  }

  sendInboxNotification(_params: {
    recipientUsers?: string[];
    recipientRoles?: string[];
    title: string;
    content: string;
  }): Promise<never> {
    return Promise.reject(new UnsupportedCapabilityError('inbox.notify'));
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
