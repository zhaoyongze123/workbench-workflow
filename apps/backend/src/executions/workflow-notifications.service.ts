import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Actor } from '@basilos-ai/workbench-sdk';
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  agentExecutions,
  agentHumanInterventions,
  inboxActionExecutions,
  inboxNotificationRecords,
  workflowRuns,
  workflows,
  type AgentHumanOptionRecord,
  type InboxNotificationKind,
  type WorkflowFailureNotificationConfig,
} from '../common/database/schema.js';
import { ConductorAdapter } from '../integrations/conductor/conductor.adapter.js';
import { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { ExecutionControlService } from './execution-control.service.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import { readStatus } from './execution-status.js';

const updateNotificationConfigSchema = z
  .object({
    enabled: z.boolean(),
    completionMode: z.enum(['shared', 'individual']).default('shared'),
    recipientUsers: z.array(z.string().trim().min(1)).max(200).default([]),
    recipientRoleIds: z.array(z.string().trim().min(1)).max(20).default([]),
  })
  .strict();

const retryActionBodySchema = z.object({
  executionId: z.string().uuid(),
  reason: z.string().max(500).optional(),
});

export interface InboxNotificationListItem {
  id: string;
  kind: InboxNotificationKind;
  interventionId: string | null;
  intervention: {
    id: string;
    nodeId: string;
    agentCode: string;
    conversationId: string | null;
    round: number;
    question: string;
    options: AgentHumanOptionRecord[];
    allowCustomInput: boolean;
    inputPlaceholder: string | null;
    status: 'pending' | 'resuming' | 'resolved' | 'cancelled' | 'failed';
  } | null;
  workflowId: string;
  workflowName: string;
  runId: string;
  workflowVersion: number;
  businessIdentifier: string | null;
  notificationId: string | null;
  completionMode: 'shared' | 'individual';
  status: 'sent' | 'completed' | 'expired' | 'uncertain' | 'failed';
  recipientUsers: string[];
  lastError: string | null;
  failureReason: string | null;
  engineStatus: string | null;
  title: string;
  content: string;
  canRetry: boolean;
  canDismiss: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InboxRetryActionResult {
  success: boolean;
  message: string;
  notificationUpdate?: {
    status: 'completed' | 'expired';
    badgeText?: string;
    summaryText?: string;
    disableActions?: true;
  };
}

/**
 * CAP-06 交互式站内信失败通知与对账服务：
 * - 正式运行失败时向值班人员/所有者发送带「重新执行」按钮的 Action Card（按 wf-fail:{runId} 幂等去重）；
 * - 接收 Workbench 收件箱按钮回调（@ExposeApi workflow.retry），校验点击者身份、资源权限与 Idempotency-Key；
 * - 提供通知记录查询与 uncertain 对账更新能力。
 */
@Injectable()
export class WorkflowNotificationsService {
  private readonly logger = new Logger(WorkflowNotificationsService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly projection: ExecutionProjectionService,
    private readonly control: ExecutionControlService,
    private readonly sdkBridge: WorkbenchSdkBridge,
    @Optional() private readonly conductor?: ConductorAdapter,
  ) {}

  /**
   * 后台巡检近 24 小时内开启了失败通知但尚未发卡的正式运行：
   * 即使无人打开浏览器，Conductor 异步超时或重试耗尽后也能在 30 秒内自动发出交互式站内信卡片。
   */
  async dispatchPendingFailureNotifications(): Promise<number> {
    if (
      !this.sdkBridge.getWorkbenchOrigin() ||
      process.env.WORKFLOW_FAILURE_NOTIFY_SWEEP_DISABLED === 'true'
    ) {
      return 0;
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const retryBefore = new Date(Date.now() - 60 * 1000);
    const candidates = await this.db
      .select({
        id: workflowRuns.id,
        conductorWorkflowId: workflowRuns.conductorWorkflowId,
        engineStatus: workflowRuns.engineStatus,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .leftJoin(
        inboxNotificationRecords,
        and(
          eq(inboxNotificationRecords.runId, workflowRuns.id),
          eq(inboxNotificationRecords.kind, 'run_failed'),
        ),
      )
      .where(
        and(
          eq(workflowRuns.kind, 'production'),
          gte(workflowRuns.createdAt, since),
          or(
            isNull(inboxNotificationRecords.id),
            and(
              eq(inboxNotificationRecords.status, 'failed'),
              lt(inboxNotificationRecords.updatedAt, retryBefore),
            ),
          ),
          sql`${workflows.failureNotificationConfig}->>'enabled' = 'true'`,
        ),
      )
      .orderBy(desc(workflowRuns.createdAt))
      .limit(50);

    let notified = 0;
    for (const row of candidates) {
      let status = row.engineStatus;
      if (
        (!status || !['COMPLETED', 'FAILED', 'TIMED_OUT', 'TERMINATED'].includes(status)) &&
        this.conductor
      ) {
        try {
          const execution = await this.conductor.getWorkflowExecution(
            row.conductorWorkflowId,
          );
          status = readStatus(execution);
          await this.db
            .update(workflowRuns)
            .set({ engineStatus: status })
            .where(eq(workflowRuns.id, row.id));
        } catch {
          continue;
        }
      }
      if (status === 'FAILED' || status === 'TIMED_OUT') {
        await this.notifyRunFailedIfConfigured(row.id);
        notified += 1;
      }
    }
    return notified;
  }

  async getNotificationConfig(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowFailureNotificationConfig> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    return (
      workflow.failureNotificationConfig ?? {
        enabled: false,
        completionMode: 'shared',
        recipientUsers: [],
        recipientRoleIds: [],
      }
    );
  }

  async updateNotificationConfig(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowFailureNotificationConfig> {
    await this.workflows.requireRow(workflowId, currentUser);
    const parsed = updateNotificationConfigSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_NOTIFICATION_CONFIG',
        message: '失败通知配置参数不合法',
      });
    }
    const config: WorkflowFailureNotificationConfig = {
      enabled: parsed.data.enabled,
      completionMode: parsed.data.completionMode,
      recipientUsers: Array.from(new Set(parsed.data.recipientUsers)),
      recipientRoleIds: Array.from(new Set(parsed.data.recipientRoleIds)),
    };
    await this.db
      .update(workflows)
      .set({ failureNotificationConfig: config, updatedAt: new Date() })
      .where(eq(workflows.id, workflowId));
    return config;
  }

  /**
   * 当 Agent 返回 `_needHuman` 时发送交互式人工确认卡片（支持预设选项 + 自定义输入）。
   * 即使未开启失败通知，也会默认发送给工作流所有者，避免无人知晓挂起状态。
   */
  async notifyHumanInterventionRequired(
    intervention: typeof agentHumanInterventions.$inferSelect,
  ): Promise<void> {
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, intervention.runId))
      .limit(1);
    if (!run) return;

    const [workflow] = await this.db
      .select()
      .from(workflows)
      .where(eq(workflows.id, intervention.workflowId))
      .limit(1);
    if (!workflow) return;

    const config = workflow.failureNotificationConfig ?? {
      enabled: false,
      completionMode: 'shared' as const,
      recipientUsers: [],
      recipientRoleIds: [],
    };
    const recipients = await this.resolveRecipients(config, workflow.ownerUserId);
    if (recipients.length === 0) return;

    const idempotencyKey = `wf-human:${intervention.id}`;
    const [existing] = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(eq(inboxNotificationRecords.idempotencyKey, idempotencyKey))
      .limit(1);
    if (existing && existing.status !== 'failed') return;

    const claimed =
      existing ??
      (
        await this.db
          .insert(inboxNotificationRecords)
          .values({
            workflowId: workflow.id,
            runId: run.id,
            kind: 'human_intervention',
            interventionId: intervention.id,
            idempotencyKey,
            completionMode: config.completionMode ?? 'shared',
            status: 'sent',
            recipientUsers: recipients,
          })
          .onConflictDoNothing()
          .returning()
      )[0];
    if (!claimed) return;

    if (!this.sdkBridge.getWorkbenchOrigin()) return;

    try {
      const seenValues = new Set<string>();
      const dedupedOptions = (intervention.options ?? [])
        .filter((opt) => {
          const val = opt.value?.trim();
          const lbl = opt.label?.trim();
          if (!val || !lbl || seenValues.has(val)) return false;
          seenValues.add(val);
          return true;
        })
        .slice(0, 50);

      const actions: Array<{
        actionId: string;
        actionKey: string;
        label: string;
        style?: 'primary' | 'danger' | 'default';
        confirmText?: string;
        payload?: Record<string, unknown>;
        inputFields?: Array<{
          name: string;
          label: string;
          type: 'text' | 'textarea' | 'select' | 'radio';
          options?: Array<{ label: string; value: string }>;
          required?: boolean;
          maxLength?: number;
        }>;
      }> = [];

      if (dedupedOptions.length > 0) {
        const inputFields: NonNullable<(typeof actions)[number]['inputFields']> = [
          {
            name: 'selectedOption',
            label: '处理方案',
            type: dedupedOptions.length <= 4 ? 'radio' : 'select',
            required: !intervention.allowCustomInput,
            options: dedupedOptions.map((opt) => ({
              label: opt.label.trim().slice(0, 60),
              value: opt.value.trim(),
            })),
          },
        ];
        if (intervention.allowCustomInput) {
          inputFields.push({
            name: 'customInput',
            label: '补充说明',
            type: 'textarea',
            required: false,
            maxLength: 1000,
          });
        }
        actions.push({
          actionId: 'submit_decision',
          actionKey: 'workflow.intervention.respond',
          label: '提交处理决定',
          style: 'primary',
          payload: {
            interventionId: intervention.id,
            action: 'reply',
          },
          inputFields,
        });
      } else {
        actions.push({
          actionId: 'custom_reply',
          actionKey: 'workflow.intervention.respond',
          label: '填写并继续',
          style: 'primary',
          payload: {
            interventionId: intervention.id,
            action: 'reply',
          },
          inputFields: [
            {
              name: 'customInput',
              label: '补充说明或指定方案',
              type: 'textarea',
              required: true,
              maxLength: 1000,
            },
          ],
        });
      }

      actions.push({
        actionId: 'terminate',
        actionKey: 'workflow.intervention.respond',
        label: '终止流程',
        style: 'danger',
        confirmText: `确认终止工作流「${workflow.name}」的当前运行？`,
        payload: {
          interventionId: intervention.id,
          action: 'terminate',
        },
      });

      const receipt = await this.sdkBridge.sendInboxNotification(
        {
          kind: 'action_card',
          completionMode: config.completionMode ?? 'shared',
          recipientUsers: recipients,
          businessRef: `workflow-intervention:${intervention.id}`,
          title: `工作流「${workflow.name}」需要您确认`,
          content: [
            `节点：${intervention.nodeId || intervention.agentCode}（第 ${intervention.round} 轮确认）`,
            `问题：${intervention.question}`,
            '确认后将沿用原会话继续执行，无需从头重跑。',
          ].join('\n'),
          actions,
        },
        idempotencyKey,
      );

      await this.db
        .update(inboxNotificationRecords)
        .set({
          notificationId: receipt.notificationId,
          status: 'sent',
          updatedAt: new Date(),
        })
        .where(eq(inboxNotificationRecords.id, claimed.id));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `发送人工确认站内信失败 interventionId=${intervention.id}: ${msg}`,
      );
      await this.db
        .update(inboxNotificationRecords)
        .set({
          status: 'failed',
          lastError: msg.slice(0, 1000),
          updatedAt: new Date(),
        })
        .where(eq(inboxNotificationRecords.id, claimed.id));
    }
  }

  async closeInterventionNotificationCards(
    interventionId: string,
    status: 'completed' | 'expired',
    badgeText: string,
  ): Promise<void> {
    const records = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(
        and(
          eq(inboxNotificationRecords.interventionId, interventionId),
          inArray(inboxNotificationRecords.status, ['sent', 'uncertain', 'failed']),
        ),
      );
    await this.closeNotificationRecords(records, status, badgeText);
  }

  /**
   * 当正式运行进入失败终态时发送交互式站内信卡片（幂等：同一 runId 只发一次）。
   */
  async notifyRunFailedIfConfigured(runId: string): Promise<void> {
    if (!this.sdkBridge.getWorkbenchOrigin()) return;

    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    if (!run || run.kind !== 'production') return;

    const [workflow] = await this.db
      .select()
      .from(workflows)
      .where(eq(workflows.id, run.workflowId))
      .limit(1);
    const config = workflow?.failureNotificationConfig;
    if (!workflow || !config?.enabled) return;

    const idempotencyKey = `wf-fail:${runId}`;
    const [existing] = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(eq(inboxNotificationRecords.idempotencyKey, idempotencyKey))
      .limit(1);
    if (existing && existing.status !== 'failed') return;

    const recipients = await this.resolveRecipients(
      config,
      workflow.ownerUserId,
    );
    if (recipients.length === 0) return;

    const claimed =
      existing ??
      (
        await this.db
          .insert(inboxNotificationRecords)
          .values({
            workflowId: workflow.id,
            runId,
            idempotencyKey,
            completionMode: config.completionMode,
            status: 'sent',
            recipientUsers: recipients,
          })
          .onConflictDoNothing()
          .returning()
      )[0];
    if (!claimed) return;

    try {
      const failureReason = await this.resolveLatestFailureReason(
        run.conductorWorkflowId,
      );
      const receipt = await this.sdkBridge.sendInboxNotification(
        {
          kind: 'action_card',
          completionMode: config.completionMode,
          recipientUsers: recipients,
          businessRef: `workflow-run:${runId}`,
          title: `工作流「${workflow.name}」执行失败`,
          content: [
            `运行实例：${run.businessIdentifier ? `${run.businessIdentifier} (${runId})` : runId}`,
            `版本：v${run.workflowVersion}`,
            ...(failureReason ? [`阻塞/失败原因：${failureReason}`] : []),
            '请解除阻塞或排查原因后，点击下方「从断点继续」从当前节点恢复执行（已完成的上游步骤自动保留）。',
          ].join('\n'),
          actions: [
            {
              actionId: 'retry',
              actionKey: 'workflow.retry',
              label: '从断点继续',
              style: 'primary',
              confirmText: `确认从失败节点继续执行工作流「${workflow.name}」？（已完成的上游步骤不会重复执行）`,
              payload: { executionId: runId },
              inputFields: [
                {
                  name: 'reason',
                  label: '恢复说明',
                  type: 'textarea',
                  required: false,
                  maxLength: 500,
                },
              ],
            },
          ],
        },
        idempotencyKey,
      );
      await this.db
        .update(inboxNotificationRecords)
        .set({
          notificationId: receipt.notificationId,
          status: 'sent',
          updatedAt: new Date(),
        })
        .where(eq(inboxNotificationRecords.id, claimed.id));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`发送失败通知站内信失败 runId=${runId}: ${msg}`);
      await this.db
        .update(inboxNotificationRecords)
        .set({
          status: 'failed',
          lastError: msg.slice(0, 1000),
          updatedAt: new Date(),
        })
        .where(eq(inboxNotificationRecords.id, claimed.id));
    }
  }

  /**
   * 接收 Workbench 站内信卡片点击回调（@ExposeApi workflow.retry）。
   */
  async handleInboxRetryAction(
    body: unknown,
    idempotencyKeyHeader: string | undefined,
    actor: Actor | undefined,
  ): Promise<InboxRetryActionResult> {
    const parsed = retryActionBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_RETRY_PAYLOAD',
        message: '缺少合法的 executionId 参数',
      });
    }
    const actorUserId = actor?.userId();
    if (!actorUserId) {
      throw new ForbiddenException({
        code: 'WORKBENCH_USER_IDENTITY_REQUIRED',
        message: '站内信重试操作需要有效的用户委托身份',
      });
    }

    const actionExecutionId = idempotencyKeyHeader?.trim();
    if (actionExecutionId) {
      const [replayed] = await this.db
        .select()
        .from(inboxActionExecutions)
        .where(eq(inboxActionExecutions.actionExecutionId, actionExecutionId))
        .limit(1);
      if (replayed) {
        return replayed.resultJson as unknown as InboxRetryActionResult;
      }
    }

    const { executionId: runId, reason } = parsed.data;
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    if (!run) {
      return {
        success: false,
        message: '未找到对应的工作流运行记录',
      };
    }

    const [workflow] = await this.db
      .select()
      .from(workflows)
      .where(eq(workflows.id, run.workflowId))
      .limit(1);
    if (!workflow) {
      return {
        success: false,
        message: '关联工作流不存在',
      };
    }

    // 校验点击用户权限：必须是工作流所有者或在已发通知接收人名单中
    const [record] = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(eq(inboxNotificationRecords.runId, runId))
      .limit(1);
    const isOwner = workflow.ownerUserId === actorUserId;
    const isRecipient = Boolean(record?.recipientUsers?.includes(actorUserId));
    if (!isOwner && !isRecipient) {
      throw new ForbiddenException({
        code: 'INBOX_RETRY_FORBIDDEN',
        message: '当前用户无权重试该工作流运行',
      });
    }

    const currentRun = await this.projection.getRun(
      runId,
      workflow.ownerUserId
        ? {
            userId: workflow.ownerUserId,
            username: workflow.ownerUserId,
            roles: [],
            authSource: 'gateway_hmac',
          }
        : undefined,
    );

    if (currentRun.status === 'COMPLETED' || currentRun.status === 'RUNNING') {
      const doneResult: InboxRetryActionResult = {
        success: true,
        message:
          currentRun.status === 'COMPLETED'
            ? '该运行已完成，无需重复执行'
            : '该运行已在执行中',
        notificationUpdate: {
          status: 'completed',
          badgeText: '已处理',
          disableActions: true,
        },
      };
      await this.recordActionExecution(
        actionExecutionId,
        runId,
        actorUserId,
        reason,
        doneResult,
      );
      return doneResult;
    }

    if (currentRun.status === 'TERMINATED') {
      const expiredResult: InboxRetryActionResult = {
        success: true,
        message: '该运行已终止，不可继续重试',
        notificationUpdate: {
          status: 'expired',
          badgeText: '已终止',
          disableActions: true,
        },
      };
      await this.recordActionExecution(
        actionExecutionId,
        runId,
        actorUserId,
        reason,
        expiredResult,
      );
      return expiredResult;
    }

    try {
      await this.control.retryFailedRun(
        runId,
        workflow.ownerUserId
          ? {
              userId: workflow.ownerUserId,
              username: workflow.ownerUserId,
              roles: [],
              authSource: 'gateway_hmac',
            }
          : undefined,
      );
      const okResult: InboxRetryActionResult = {
        success: true,
        message: '已从失败节点继续执行',
        notificationUpdate: {
          status: 'completed',
          badgeText: '已断点续跑',
          disableActions: true,
        },
      };
      await this.recordActionExecution(
        actionExecutionId,
        runId,
        actorUserId,
        reason,
        okResult,
      );
      return okResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : '重试失败';
      return {
        success: false,
        message: msg,
      };
    }
  }

  async listInboxNotifications(
    currentUser?: WorkbenchUserIdentity,
    options: { status?: 'pending' | 'all'; limit?: number } = {},
  ): Promise<{ items: InboxNotificationListItem[]; pendingCount: number }> {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const statusFilter = options.status === 'all' ? 'all' : 'pending';
    const pendingStatuses = ['sent', 'uncertain', 'failed'] as const;

    const rows = await this.db
      .select({
        id: inboxNotificationRecords.id,
        kind: inboxNotificationRecords.kind,
        interventionId: inboxNotificationRecords.interventionId,
        workflowId: inboxNotificationRecords.workflowId,
        workflowName: workflows.name,
        ownerUserId: workflows.ownerUserId,
        runId: inboxNotificationRecords.runId,
        conductorWorkflowId: workflowRuns.conductorWorkflowId,
        workflowVersion: workflowRuns.workflowVersion,
        businessIdentifier: workflowRuns.businessIdentifier,
        engineStatus: workflowRuns.engineStatus,
        notificationId: inboxNotificationRecords.notificationId,
        completionMode: inboxNotificationRecords.completionMode,
        status: inboxNotificationRecords.status,
        recipientUsers: inboxNotificationRecords.recipientUsers,
        lastError: inboxNotificationRecords.lastError,
        createdAt: inboxNotificationRecords.createdAt,
        updatedAt: inboxNotificationRecords.updatedAt,
        intNodeId: agentHumanInterventions.nodeId,
        intAgentCode: agentHumanInterventions.agentCode,
        intConversationId: agentHumanInterventions.conversationId,
        intRound: agentHumanInterventions.round,
        intQuestion: agentHumanInterventions.question,
        intOptions: agentHumanInterventions.options,
        intAllowCustomInput: agentHumanInterventions.allowCustomInput,
        intInputPlaceholder: agentHumanInterventions.inputPlaceholder,
        intStatus: agentHumanInterventions.status,
      })
      .from(inboxNotificationRecords)
      .innerJoin(workflows, eq(inboxNotificationRecords.workflowId, workflows.id))
      .innerJoin(workflowRuns, eq(inboxNotificationRecords.runId, workflowRuns.id))
      .leftJoin(
        agentHumanInterventions,
        eq(inboxNotificationRecords.interventionId, agentHumanInterventions.id),
      )
      .orderBy(desc(inboxNotificationRecords.createdAt))
      .limit(200);

    const visible = currentUser
      ? rows.filter(
          (row) =>
            row.ownerUserId === currentUser.userId ||
            (row.recipientUsers ?? []).includes(currentUser.userId),
        )
      : rows;

    const pendingCount = visible.filter((row) =>
      (pendingStatuses as readonly string[]).includes(row.status),
    ).length;

    const filtered = (
      statusFilter === 'pending'
        ? visible.filter((row) =>
            (pendingStatuses as readonly string[]).includes(row.status),
          )
        : visible
    ).slice(0, limit);

    const failureReasonByConductorId = new Map<string, string>();
    const conductorIds = Array.from(
      new Set(
        filtered
          .map((row) => row.conductorWorkflowId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    if (conductorIds.length > 0) {
      const execErrors = await this.db
        .select({
          conductorWorkflowId: agentExecutions.conductorWorkflowId,
          lastError: agentExecutions.lastError,
        })
        .from(agentExecutions)
        .where(inArray(agentExecutions.conductorWorkflowId, conductorIds))
        .orderBy(desc(agentExecutions.updatedAt))
        .catch(() => []);
      for (const exec of execErrors) {
        if (
          exec.lastError?.trim() &&
          !failureReasonByConductorId.has(exec.conductorWorkflowId)
        ) {
          failureReasonByConductorId.set(
            exec.conductorWorkflowId,
            exec.lastError.trim().slice(0, 240),
          );
        }
      }
    }

    const items: InboxNotificationListItem[] = filtered.map((row) => {
      const isPending = (pendingStatuses as readonly string[]).includes(
        row.status,
      );
      const isHuman =
        row.kind === 'human_intervention' && Boolean(row.interventionId);
      const failureReason = isHuman
        ? null
        : ((row.conductorWorkflowId
            ? failureReasonByConductorId.get(row.conductorWorkflowId)
            : undefined) ?? null);
      return {
        id: row.id,
        kind: row.kind,
        interventionId: row.interventionId ?? null,
        intervention:
          isHuman && row.interventionId
            ? {
                id: row.interventionId,
                nodeId: row.intNodeId ?? '',
                agentCode: row.intAgentCode ?? '',
                conversationId: row.intConversationId ?? null,
                round: row.intRound ?? 1,
                question: row.intQuestion ?? '',
                options: row.intOptions ?? [],
                allowCustomInput: row.intAllowCustomInput ?? true,
                inputPlaceholder: row.intInputPlaceholder ?? null,
                status: row.intStatus ?? 'pending',
              }
            : null,
        workflowId: row.workflowId,
        workflowName: row.workflowName,
        runId: row.runId,
        workflowVersion: row.workflowVersion,
        businessIdentifier: row.businessIdentifier ?? null,
        notificationId: row.notificationId ?? null,
        completionMode: row.completionMode,
        status: row.status,
        recipientUsers: row.recipientUsers ?? [],
        lastError: row.lastError ?? null,
        failureReason,
        engineStatus: row.engineStatus ?? null,
        title: isHuman
          ? `工作流「${row.workflowName}」需要您确认`
          : `工作流「${row.workflowName}」执行失败`,
        content: isHuman
          ? (row.intQuestion ?? '当前节点需要您选择或补充业务信息后继续执行。')
          : [
              `运行实例：${row.businessIdentifier ? `${row.businessIdentifier} (${row.runId})` : row.runId}`,
              `版本：v${row.workflowVersion}`,
              '请解除阻塞或排查原因后，点击下方「从断点继续」从当前节点恢复执行（已完成的上游步骤自动保留）。',
            ].join('\n'),
        canRetry: !isHuman && (row.status === 'sent' || row.status === 'failed'),
        canDismiss: isPending,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    });

    return { items, pendingCount };
  }

  private async resolveLatestFailureReason(
    conductorWorkflowId: string,
  ): Promise<string | null> {
    if (!conductorWorkflowId) return null;
    const [exec] = await this.db
      .select({ lastError: agentExecutions.lastError })
      .from(agentExecutions)
      .where(eq(agentExecutions.conductorWorkflowId, conductorWorkflowId))
      .orderBy(desc(agentExecutions.updatedAt))
      .limit(1);
    if (exec?.lastError?.trim()) {
      return exec.lastError.trim().slice(0, 240);
    }
    if (this.conductor) {
      const execution = await this.conductor
        .getWorkflowExecution(conductorWorkflowId)
        .catch(() => null);
      const reason =
        execution && typeof execution.reasonForIncompletion === 'string'
          ? execution.reasonForIncompletion.trim()
          : '';
      if (reason) return reason.slice(0, 240);
    }
    return null;
  }

  async dismissNotification(
    recordId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{ dismissed: boolean; status: 'expired' }> {
    const [row] = await this.db
      .select({
        id: inboxNotificationRecords.id,
        runId: inboxNotificationRecords.runId,
        recipientUsers: inboxNotificationRecords.recipientUsers,
        ownerUserId: workflows.ownerUserId,
      })
      .from(inboxNotificationRecords)
      .innerJoin(workflows, eq(inboxNotificationRecords.workflowId, workflows.id))
      .where(eq(inboxNotificationRecords.id, recordId))
      .limit(1);

    if (!row) {
      throw new NotFoundException('未找到对应的站内信记录');
    }

    if (
      currentUser &&
      row.ownerUserId !== currentUser.userId &&
      !(row.recipientUsers ?? []).includes(currentUser.userId)
    ) {
      throw new ForbiddenException('无权操作该站内信');
    }

    await this.closeRunNotificationCards(row.runId, 'expired', '已关闭');
    return { dismissed: true, status: 'expired' };
  }

  async listRunNotifications(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ) {
    await this.projection.requireRunRow(runId, currentUser);
    const records = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(eq(inboxNotificationRecords.runId, runId))
      .orderBy(desc(inboxNotificationRecords.createdAt));

    const items = await Promise.all(
      records.map(async (record) => {
        let executions: Awaited<
          ReturnType<WorkbenchSdkBridge['listInboxExecutions']>
        > = [];
        if (record.notificationId && this.sdkBridge.getWorkbenchOrigin()) {
          executions = await this.sdkBridge
            .listInboxExecutions(record.notificationId)
            .catch(() => []);
        }
        return {
          ...record,
          executions,
        };
      }),
    );

    return { items };
  }

  async reconcileRunNotification(
    runId: string,
    recordId: string,
    currentUser?: WorkbenchUserIdentity,
  ) {
    await this.projection.requireRunRow(runId, currentUser);
    const [record] = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(
        and(
          eq(inboxNotificationRecords.id, recordId),
          eq(inboxNotificationRecords.runId, runId),
        ),
      )
      .limit(1);
    if (!record || !record.notificationId) {
      throw new NotFoundException('未找到可对账的站内信记录');
    }

    const attempts = await this.sdkBridge.listInboxExecutions(
      record.notificationId,
    );
    const uncertainRow = attempts.find(
      (item) => item.status === 'uncertain' || item.outcome === 'uncertain',
    );
    if (!uncertainRow) {
      return { reconciled: false, message: '当前没有处于 uncertain 状态的记录' };
    }

    const [executed] = uncertainRow.actionExecutionId
      ? await this.db
          .select()
          .from(inboxActionExecutions)
          .where(
            eq(
              inboxActionExecutions.actionExecutionId,
              uncertainRow.actionExecutionId,
            ),
          )
          .limit(1)
      : [];

    const nextStatus = executed ? 'completed' : 'expired';
    await this.sdkBridge.updateInboxNotification(record.notificationId, {
      expectedVersion: uncertainRow.version,
      status: nextStatus,
      badgeText: executed ? '已核实受理' : '未执行已关闭',
      disableActions: true,
      ...(uncertainRow.recipientUserId
        ? { recipientUserId: uncertainRow.recipientUserId }
        : {}),
    });

    await this.db
      .update(inboxNotificationRecords)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(eq(inboxNotificationRecords.id, record.id));

    return { reconciled: true, status: nextStatus };
  }

  /**
   * 当用户在 Workflow 执行中心手动重试或终止 Run 时，主动关闭之前发出的站内信卡片，避免收件箱残留可点按钮。
   */
  async closeRunNotificationCards(
    runId: string,
    status: 'completed' | 'expired',
    badgeText: string,
  ): Promise<void> {
    const records = await this.db
      .select()
      .from(inboxNotificationRecords)
      .where(
        and(
          eq(inboxNotificationRecords.runId, runId),
          inArray(inboxNotificationRecords.status, ['sent', 'uncertain', 'failed']),
        ),
      );

    await this.closeNotificationRecords(records, status, badgeText);
  }

  private async closeNotificationRecords(
    records: Array<typeof inboxNotificationRecords.$inferSelect>,
    status: 'completed' | 'expired',
    badgeText: string,
  ): Promise<void> {

    for (const record of records) {
      try {
        if (record.notificationId && this.sdkBridge.getWorkbenchOrigin()) {
          const attempts = await this.sdkBridge.listInboxExecutions(
            record.notificationId,
          );
          if (record.completionMode === 'individual') {
            const perUser = new Map<string, number>();
            for (const a of attempts) {
              if (
                a.recipientUserId &&
                a.status !== 'completed' &&
                a.status !== 'expired'
              ) {
                perUser.set(a.recipientUserId, a.version);
              }
            }
            for (const [recipientUserId, expectedVersion] of perUser.entries()) {
              await this.sdkBridge
                .updateInboxNotification(record.notificationId, {
                  expectedVersion,
                  status,
                  badgeText,
                  disableActions: true,
                  recipientUserId,
                })
                .catch(() => {});
            }
          } else {
            const active = attempts.find(
              (a) => a.status !== 'completed' && a.status !== 'expired',
            );
            if (active) {
              await this.sdkBridge
                .updateInboxNotification(record.notificationId, {
                  expectedVersion: active.version,
                  status,
                  badgeText,
                  disableActions: true,
                })
                .catch(() => {});
            }
          }
        }
      } catch (error) {
        this.logger.warn(
          `关闭站内信卡片失败 notificationId=${record.notificationId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      } finally {
        await this.db
          .update(inboxNotificationRecords)
          .set({ status, updatedAt: new Date() })
          .where(eq(inboxNotificationRecords.id, record.id));
      }
    }
  }

  /**
   * 后台执行委托失效或缺失时发送普通站内信提醒所有者补授权（按小时去重，不刷屏）。
   */
  async notifyDelegationRequired(
    workflowId: string,
    ownerUserId: string | null,
    reason: string,
  ): Promise<void> {
    if (!this.sdkBridge.getWorkbenchOrigin() || !ownerUserId) return;
    const hourBucket = new Date().toISOString().slice(0, 13).replace(/[^0-9]/g, '');
    const idempotencyKey = `wf-delegation:${workflowId}:${hourBucket}`;
    await this.sdkBridge
      .sendInboxNotification(
        {
          kind: 'notification',
          recipientUsers: [ownerUserId],
          title: '工作流后台执行授权需要确认',
          content: reason,
          actionUrl: '/',
        },
        idempotencyKey,
      )
      .catch((error) => {
        this.logger.warn(
          `发送后台授权提醒站内信失败 workflowId=${workflowId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  private async resolveRecipients(
    config: WorkflowFailureNotificationConfig,
    ownerUserId: string | null,
  ): Promise<string[]> {
    const ids = new Set<string>(config.recipientUsers);
    for (const roleId of config.recipientRoleIds) {
      let cursor: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        try {
          const res = await this.sdkBridge.listOrgRoleUsers(roleId, {
            limit: 100,
            cursor,
          });
          for (const user of res.items) {
            ids.add(user.userId);
            if (ids.size >= 200) return Array.from(ids);
          }
          if (!res.nextCursor) break;
          cursor = res.nextCursor;
        } catch {
          break;
        }
      }
    }
    if (ids.size === 0 && ownerUserId) {
      ids.add(ownerUserId);
    }
    return Array.from(ids).slice(0, 200);
  }

  private async recordActionExecution(
    actionExecutionId: string | undefined,
    runId: string,
    actorUserId: string,
    reason: string | undefined,
    result: InboxRetryActionResult,
  ): Promise<void> {
    if (!actionExecutionId) return;
    await this.db
      .insert(inboxActionExecutions)
      .values({
        actionExecutionId,
        runId,
        actorUserId,
        actionKey: 'workflow.retry',
        reason: reason ?? null,
        resultJson: result as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing();
    if (result.notificationUpdate?.status) {
      await this.db
        .update(inboxNotificationRecords)
        .set({
          status: result.notificationUpdate.status,
          updatedAt: new Date(),
        })
        .where(eq(inboxNotificationRecords.runId, runId));
    }
  }
}
