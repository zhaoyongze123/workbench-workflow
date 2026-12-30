import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { WorkbenchError, type GatewayUserContext } from '@basilos-ai/workbench-sdk';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowDelegations,
  workflowRuns,
  workflows,
} from '../common/database/schema.js';
import { PlatformIntegrationError } from '../integrations/workbench/platform-error.js';
import { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';
import type {
  DelegationPermissionAppView,
  OfflineDelegationStatusView,
  WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from './workflows.service.js';

const requestDelegationSchema = z
  .object({
    description: z.string().trim().min(1).max(400).optional(),
    expiresInDays: z
      .union([z.literal(7), z.literal(30), z.literal(90), z.literal(180)])
      .optional(),
  })
  .strict();

const pollDelegationSchema = z
  .object({
    requestId: z.string().trim().min(1).max(120),
  })
  .strict();

const approveDelegationSchema = z
  .object({
    requestId: z.string().trim().min(1).max(120),
    expiresInDays: z
      .union([z.literal(7), z.literal(30), z.literal(90), z.literal(180)])
      .optional(),
  })
  .strict();

export interface WorkflowDelegationView {
  id: string;
  workflowId: string;
  requestId: string;
  status: string;
  requestedScopes: string[];
  grantedScopes: string[];
  description: string;
  expiresAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

/**
 * CAP-04 离线用户委托管理服务：
 * - 创建后台授权申请（createOfflineDelegation）；
 * - 有界轮询并严格核对返回 userId === 发起人、grantId、scopes 与 expiresAt；
 * - 撤销授权与 Worker 后台换票查询/失效标记。
 */
@Injectable()
export class WorkflowDelegationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly sdkBridge: WorkbenchSdkBridge,
  ) {}

  async getStatus(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    delegation: WorkflowDelegationView | null;
    workbenchOrigin: string | null;
  }> {
    await this.workflows.requireRow(workflowId, currentUser);
    const [latest] = await this.db
      .select()
      .from(workflowDelegations)
      .where(eq(workflowDelegations.workflowId, workflowId))
      .orderBy(desc(workflowDelegations.createdAt))
      .limit(1);

    if (!latest) {
      return {
        delegation: null,
        workbenchOrigin: this.sdkBridge.getWorkbenchOrigin(),
      };
    }

    if (
      latest.status === 'approved' &&
      latest.expiresAt &&
      latest.expiresAt.getTime() <= Date.now()
    ) {
      const [updated] = await this.db
        .update(workflowDelegations)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(eq(workflowDelegations.id, latest.id))
        .returning();
      return {
        delegation: toDelegationView(updated ?? latest),
        workbenchOrigin: this.sdkBridge.getWorkbenchOrigin(),
      };
    }

    return {
      delegation: toDelegationView(latest),
      workbenchOrigin: this.sdkBridge.getWorkbenchOrigin(),
    };
  }

  async requestDelegation(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<{
    requestId: string;
    requestExpiresAt: string | null;
    maxDays: number | null;
    availableDurations: number[];
    permissionMode: 'current' | 'scoped';
    permissions: DelegationPermissionAppView[];
    canApproveInline: boolean;
    workbenchOrigin: string | null;
    delegation: WorkflowDelegationView;
  }> {
    if (!currentUser) {
      throw new BadRequestException({
        code: 'AUTH_REQUIRED_FOR_DELEGATION',
        message: '需要登录 Workbench 用户后才能申请后台执行授权',
      });
    }
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const parsed = requestDelegationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DELEGATION_REQUEST',
        message: '后台授权申请参数不合法',
      });
    }

    const description =
      parsed.data.description || `工作流「${workflow.name}」后台自动执行`;
    const created = await this.sdkBridge.createOfflineDelegation({
      description,
      resourceRef: workflowId,
      expiresInDays: parsed.data.expiresInDays ?? 90,
    });

    const requestExpiresAt = created.requestExpiresAt ?? created.expiresAt ?? null;
    const [row] = await this.db
      .insert(workflowDelegations)
      .values({
        workflowId,
        ownerUserId: currentUser.userId,
        requestId: created.requestId,
        status: 'pending',
        requestedScopes: [],
        grantedScopes: [],
        description,
        expiresAt: requestExpiresAt ? new Date(requestExpiresAt) : null,
      })
      .returning();

    return {
      requestId: created.requestId,
      requestExpiresAt,
      maxDays: created.maxDays ?? null,
      availableDurations: created.availableDurations ?? [7, 30, 90, 180],
      permissionMode: created.permissionMode ?? 'current',
      permissions: created.permissions ?? [],
      canApproveInline: Boolean(userContext && userContext.expiresAt > Date.now()),
      workbenchOrigin: this.sdkBridge.getWorkbenchOrigin(),
      delegation: toDelegationView(row),
    };
  }

  async approveDelegation(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<{ delegation: WorkflowDelegationView }> {
    if (!currentUser) {
      throw new BadRequestException({
        code: 'AUTH_REQUIRED_FOR_DELEGATION',
        message: '需要登录 Workbench 用户后才能确认后台执行授权',
      });
    }
    if (!userContext || userContext.expiresAt <= Date.now()) {
      throw new BadRequestException({
        code: 'DELEGATION_INLINE_APPROVE_UNAVAILABLE',
        message: '当前请求缺少有效的在线用户委托上下文，请使用 Workbench 弹窗确认',
      });
    }
    await this.workflows.requireRow(workflowId, currentUser);
    const parsed = approveDelegationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DELEGATION_APPROVE',
        message: '后台授权确认参数不合法',
      });
    }

    const [record] = await this.db
      .select()
      .from(workflowDelegations)
      .where(
        and(
          eq(workflowDelegations.workflowId, workflowId),
          eq(workflowDelegations.requestId, parsed.data.requestId),
          eq(workflowDelegations.ownerUserId, currentUser.userId),
        ),
      )
      .limit(1);

    if (!record) {
      throw new NotFoundException('未找到对应的后台授权申请记录');
    }
    if (record.status !== 'pending') {
      throw new BadRequestException({
        code: 'DELEGATION_REQUEST_NOT_PENDING',
        message: '当前授权申请已处理或已失效，请重新发起申请',
      });
    }
    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      await this.db
        .update(workflowDelegations)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(eq(workflowDelegations.id, record.id));
      throw new BadRequestException({
        code: 'DELEGATION_REQUEST_EXPIRED',
        message: '授权确认已超过 90 秒有效期，请重新发起申请',
      });
    }

    let remote: OfflineDelegationStatusView;
    try {
      remote = await this.sdkBridge.approveOfflineDelegation(
        {
          requestId: record.requestId,
          ...(parsed.data.expiresInDays !== undefined
            ? { expiresInDays: parsed.data.expiresInDays }
            : {}),
        },
        userContext,
      );
    } catch (error) {
      const isForbidden =
        (error instanceof WorkbenchError &&
          (error.code === 'insufficient_scope' || error.status === 403)) ||
        (error instanceof PlatformIntegrationError &&
          (error.code === 'USER_FORBIDDEN' || error.code === 'APP_UNAUTHORIZED'));
      if (isForbidden) {
        throw new ForbiddenException({
          code: 'DELEGATION_INLINE_APPROVE_UNAVAILABLE',
          message:
            '平台尚未为本应用开放 delegations.approve 权限，请切换宿主弹窗确认或联系管理员授权',
        });
      }
      // 响应丢失等不确定错误先对账一次，避免重复申请
      const reconciled = await this.sdkBridge
        .getDelegationRequest(record.requestId)
        .catch(() => null);
      if (reconciled && reconciled.status === 'approved') {
        remote = reconciled;
      } else {
        throw error;
      }
    }

    const saved = await this.verifyAndSaveApprovedGrant(
      workflowId,
      record,
      currentUser.userId,
      remote,
    );
    return { delegation: toDelegationView(saved) };
  }

  async pollDelegation(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{ delegation: WorkflowDelegationView }> {
    if (!currentUser) {
      throw new BadRequestException({
        code: 'AUTH_REQUIRED_FOR_DELEGATION',
        message: '需要登录 Workbench 用户后才能查询授权状态',
      });
    }
    await this.workflows.requireRow(workflowId, currentUser);
    const parsed = pollDelegationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DELEGATION_POLL',
        message: '缺少合法的 requestId',
      });
    }

    const [record] = await this.db
      .select()
      .from(workflowDelegations)
      .where(
        and(
          eq(workflowDelegations.workflowId, workflowId),
          eq(workflowDelegations.requestId, parsed.data.requestId),
          eq(workflowDelegations.ownerUserId, currentUser.userId),
        ),
      )
      .limit(1);

    if (!record) {
      throw new NotFoundException('未找到对应的后台授权申请记录');
    }

    const remote = await this.sdkBridge.getDelegationRequest(record.requestId);
    if (remote.status === 'pending') {
      return { delegation: toDelegationView(record) };
    }

    if (remote.status === 'expired' || remote.status === 'revoked') {
      const [updated] = await this.db
        .update(workflowDelegations)
        .set({ status: remote.status, updatedAt: new Date() })
        .where(eq(workflowDelegations.id, record.id))
        .returning();
      return { delegation: toDelegationView(updated ?? record) };
    }

    const saved = await this.verifyAndSaveApprovedGrant(
      workflowId,
      record,
      currentUser.userId,
      remote,
    );
    return { delegation: toDelegationView(saved) };
  }

  private async verifyAndSaveApprovedGrant(
    workflowId: string,
    record: typeof workflowDelegations.$inferSelect,
    initiatingUserId: string,
    remote: OfflineDelegationStatusView,
  ) {
    // 严格核对授权人、requestId、grantId、动态/显式 Scope 与过期时间
    const expiresMs = remote.expiresAt ? Date.parse(remote.expiresAt) : NaN;
    const hasScopeOrDynamic =
      remote.permissionMode === 'current' ||
      (record.requestedScopes?.length ?? 0) === 0 ||
      remote.scopes.includes('agents.invoke');
    const requestMatches =
      !remote.requestId || remote.requestId === record.requestId;
    const valid =
      remote.status === 'approved' &&
      requestMatches &&
      remote.userId === initiatingUserId &&
      Boolean(remote.grantId) &&
      hasScopeOrDynamic &&
      Number.isFinite(expiresMs) &&
      expiresMs > Date.now();

    if (!valid || !remote.grantId || !remote.expiresAt) {
      const reason =
        remote.userId !== initiatingUserId
          ? '授权用户与工作流所有者不一致'
          : !requestMatches
            ? '授权申请编号不匹配'
            : '授权结果缺少必要权限或已过期';
      await this.db
        .update(workflowDelegations)
        .set({
          status: 'invalid',
          lastError: reason,
          updatedAt: new Date(),
        })
        .where(eq(workflowDelegations.id, record.id));
      throw new BadRequestException({
        code: 'DELEGATION_VERIFICATION_FAILED',
        message: reason,
      });
    }

    return this.db.transaction(async (tx) => {
      await tx
        .update(workflowDelegations)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(
          and(
            eq(workflowDelegations.workflowId, workflowId),
            eq(workflowDelegations.status, 'approved'),
          ),
        );
      const [saved] = await tx
        .update(workflowDelegations)
        .set({
          status: 'approved',
          grantId: remote.grantId,
          grantedScopes: remote.scopes,
          expiresAt: new Date(remote.expiresAt!),
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(workflowDelegations.id, record.id))
        .returning();
      return saved;
    });
  }

  async revokeDelegation(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{ revoked: boolean }> {
    await this.workflows.requireRow(workflowId, currentUser);
    const [active] = await this.db
      .select()
      .from(workflowDelegations)
      .where(
        and(
          eq(workflowDelegations.workflowId, workflowId),
          eq(workflowDelegations.status, 'approved'),
        ),
      )
      .orderBy(desc(workflowDelegations.updatedAt))
      .limit(1);

    if (!active) {
      return { revoked: true };
    }

    if (active.grantId) {
      this.sdkBridge.evictDelegatedCaller(active.grantId);
      await this.sdkBridge.revokeOfflineDelegation(active.grantId).catch(() => {
        // 远端已撤销或不可用时仍同步本地状态
      });
    }

    await this.db
      .update(workflowDelegations)
      .set({ status: 'revoked', updatedAt: new Date() })
      .where(eq(workflowDelegations.id, active.id));

    return { revoked: true };
  }

  async resolveGrantStateForConductorWorkflow(conductorWorkflowId: string): Promise<
    | {
        state: 'active';
        grantId: string;
        workflowId: string;
        ownerUserId: string | null;
      }
    | {
        state: 'revoked_or_invalid';
        status: string;
        workflowId: string;
        ownerUserId: string | null;
        reason: string;
      }
    | {
        state: 'required_missing';
        workflowId: string;
        ownerUserId: string;
        reason: string;
      }
    | { state: 'none' }
  > {
    if (!conductorWorkflowId) return { state: 'none' };
    const [run] = await this.db
      .select({
        workflowId: workflowRuns.workflowId,
        source: workflowRuns.source,
        kind: workflowRuns.kind,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(eq(workflowRuns.conductorWorkflowId, conductorWorkflowId))
      .limit(1);
    if (!run) return { state: 'none' };

    const [latest] = await this.db
      .select()
      .from(workflowDelegations)
      .where(eq(workflowDelegations.workflowId, run.workflowId))
      .orderBy(desc(workflowDelegations.createdAt))
      .limit(1);

    if (latest) {
      if (latest.status === 'approved') {
        if (latest.expiresAt && latest.expiresAt.getTime() <= Date.now()) {
          await this.db
            .update(workflowDelegations)
            .set({ status: 'expired', updatedAt: new Date() })
            .where(eq(workflowDelegations.id, latest.id));
          return {
            state: 'revoked_or_invalid',
            status: 'expired',
            workflowId: run.workflowId,
            ownerUserId: run.ownerUserId,
            reason: '工作流后台执行授权已过期，请在流程配置中重新授权后再运行',
          };
        }
        if (latest.grantId) {
          return {
            state: 'active',
            grantId: latest.grantId,
            workflowId: run.workflowId,
            ownerUserId: run.ownerUserId,
          };
        }
      }
      if (
        latest.status === 'revoked' ||
        latest.status === 'invalid' ||
        latest.status === 'expired'
      ) {
        return {
          state: 'revoked_or_invalid',
          status: latest.status,
          workflowId: run.workflowId,
          ownerUserId: run.ownerUserId,
          reason:
            latest.status === 'revoked'
              ? '工作流后台执行授权已被撤销，已停止后台自动执行以避免越权使用应用身份'
              : '工作流后台执行授权已失效，请重新确认授权后再执行',
        };
      }
    }

    if (
      this.sdkBridge.getWorkbenchOrigin() &&
      run.kind === 'production' &&
      (run.source === 'schedule' ||
        run.source === 'webhook' ||
        run.source === 'event') &&
      run.ownerUserId
    ) {
      return {
        state: 'required_missing',
        workflowId: run.workflowId,
        ownerUserId: run.ownerUserId,
        reason: '定时或 Webhook 后台任务尚未获得创建人的后台执行授权，请在编辑器中申请授权',
      };
    }

    return { state: 'none' };
  }

  async findActiveGrantForConductorWorkflow(
    conductorWorkflowId: string,
  ): Promise<string | null> {
    const resolved =
      await this.resolveGrantStateForConductorWorkflow(conductorWorkflowId);
    return resolved.state === 'active' ? resolved.grantId : null;
  }

  async markGrantInvalid(grantId: string, reason: string): Promise<void> {
    if (!grantId) return;
    this.sdkBridge.evictDelegatedCaller(grantId);
    await this.db
      .update(workflowDelegations)
      .set({
        status: 'invalid',
        lastError: reason.slice(0, 1000),
        updatedAt: new Date(),
      })
      .where(eq(workflowDelegations.grantId, grantId));
  }
}

function toDelegationView(
  row: typeof workflowDelegations.$inferSelect,
): WorkflowDelegationView {
  return {
    id: row.id,
    workflowId: row.workflowId,
    requestId: row.requestId,
    status: row.status,
    requestedScopes: row.requestedScopes ?? [],
    grantedScopes: row.grantedScopes ?? [],
    description: row.description,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    lastError: row.lastError ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
