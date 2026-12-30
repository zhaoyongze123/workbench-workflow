import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { SchemaField } from '@workbench-workflow/contracts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  agentHumanInterventions,
  inboxActionExecutions,
  inboxNotificationRecords,
  workflowRuns,
  workflows,
  type AgentHumanOptionRecord,
} from '../common/database/schema.js';
import { ConductorAdapter } from '../integrations/conductor/conductor.adapter.js';
import type { AgentNeedHumanPayload } from '../integrations/workbench/agent-message.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { ExecutionControlService } from './execution-control.service.js';
import { WorkflowNotificationsService } from './workflow-notifications.service.js';

export interface SuspendForHumanInput {
  conductorWorkflowId: string;
  conductorTaskId: string;
  nodeId: string;
  agentCode: string;
  conversationId: string | null;
  sessionMode: 'isolated' | 'run';
  outputSchema?: SchemaField[];
  round?: number;
  needHuman: AgentNeedHumanPayload;
}

export interface RespondToInterventionInput {
  interventionId: string;
  action: 'reply' | 'terminate';
  selectedOption?: string;
  customInput?: string;
  actorUserId?: string;
  idempotencyKey?: string;
  currentUser?: WorkbenchUserIdentity;
}

export interface InterventionRespondResult {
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
 * Agent 运行期人工介入编排服务：
 * - 当 Agent 返回 `_needHuman` 时挂起当前任务并暂停 Conductor 调度（不标红报错）；
 * - 接收 Workbench 站内信或应用内用户的选择/自定义输入，沿用同一 conversationId 异步续聊；
 * - 支持多轮追问与重启后 `resuming` 状态恢复。
 */
@Injectable()
export class AgentInterventionsService {
  private readonly logger = new Logger(AgentInterventionsService.name);
  private resumeHandler?: (interventionId: string) => Promise<void>;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly control: ExecutionControlService,
    @Optional() private readonly notifications?: WorkflowNotificationsService,
  ) {}

  registerResumeHandler(
    handler: (interventionId: string) => Promise<void>,
  ): void {
    this.resumeHandler = handler;
  }

  async suspendForHuman(input: SuspendForHumanInput) {
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.conductorWorkflowId, input.conductorWorkflowId))
      .limit(1);

    if (!run) {
      throw new NotFoundException(
        `未找到对应的工作流运行记录 conductorWorkflowId=${input.conductorWorkflowId}`,
      );
    }

    const round = input.round ?? 1;
    const options: AgentHumanOptionRecord[] = input.needHuman.options.map(
      (opt) => ({
        label: opt.label,
        value: opt.value,
        ...(opt.description ? { description: opt.description } : {}),
      }),
    );

    const [created] = await this.db
      .insert(agentHumanInterventions)
      .values({
        workflowId: run.workflowId,
        runId: run.id,
        conductorWorkflowId: input.conductorWorkflowId,
        conductorTaskId: input.conductorTaskId,
        nodeId: input.nodeId,
        agentCode: input.agentCode,
        conversationId: input.conversationId,
        sessionMode: input.sessionMode,
        outputSchema: (input.outputSchema ?? null) as
          | Record<string, unknown>[]
          | null,
        round,
        question: input.needHuman.question,
        options,
        allowCustomInput: input.needHuman.allowCustomInput,
        inputPlaceholder: input.needHuman.inputPlaceholder ?? null,
        status: 'pending',
      })
      .returning();

    // 保持当前任务 IN_PROGRESS 并暂停工作流，防止等待人工期间触发 Conductor 360s 超时
    await this.conductor.updateTask({
      workflowInstanceId: input.conductorWorkflowId,
      taskId: input.conductorTaskId,
      status: 'IN_PROGRESS',
      callbackAfterSeconds: 604800,
      outputData: {
        _waitingHuman: true,
        interventionId: created.id,
        question: created.question,
        options: created.options,
        allowCustomInput: created.allowCustomInput,
        conversationId: created.conversationId,
        round: created.round,
      },
      workerId: `workbench-worker-${process.pid}`,
    });

    await this.conductor
      .pauseWorkflow(input.conductorWorkflowId)
      .catch((error) => {
        this.logger.warn(
          `暂停 Conductor 工作流失败（不影响人工挂起状态）wf=${input.conductorWorkflowId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });

    await this.db
      .update(workflowRuns)
      .set({ engineStatus: 'WAITING_HUMAN' })
      .where(eq(workflowRuns.id, run.id));

    if (this.notifications) {
      await this.notifications
        .notifyHumanInterventionRequired(created)
        .catch((error) => {
          this.logger.warn(
            `发送人工确认站内信失败 interventionId=${created.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    }

    return created;
  }

  async respondToIntervention(
    input: RespondToInterventionInput,
  ): Promise<InterventionRespondResult> {
    const actionExecutionId = input.idempotencyKey?.trim();
    if (actionExecutionId) {
      const [replayed] = await this.db
        .select()
        .from(inboxActionExecutions)
        .where(eq(inboxActionExecutions.actionExecutionId, actionExecutionId))
        .limit(1);
      if (replayed) {
        return replayed.resultJson as unknown as InterventionRespondResult;
      }
    }

    const [row] = await this.db
      .select({
        intervention: agentHumanInterventions,
        ownerUserId: workflows.ownerUserId,
      })
      .from(agentHumanInterventions)
      .innerJoin(
        workflows,
        eq(agentHumanInterventions.workflowId, workflows.id),
      )
      .where(eq(agentHumanInterventions.id, input.interventionId))
      .limit(1);

    if (!row) {
      throw new NotFoundException('未找到对应的人工确认请求');
    }

    const { intervention, ownerUserId } = row;
    const effectiveUserId =
      input.actorUserId ?? input.currentUser?.userId ?? undefined;

    if (effectiveUserId) {
      const [notif] = await this.db
        .select({ recipientUsers: inboxNotificationRecords.recipientUsers })
        .from(inboxNotificationRecords)
        .where(eq(inboxNotificationRecords.interventionId, intervention.id))
        .limit(1);
      const isOwner = ownerUserId === effectiveUserId;
      const isRecipient = Boolean(
        notif?.recipientUsers?.includes(effectiveUserId),
      );
      if (!isOwner && !isRecipient) {
        throw new ForbiddenException({
          code: 'INTERVENTION_FORBIDDEN',
          message: '当前用户无权处理该人工确认请求',
        });
      }
    }

    if (intervention.status !== 'pending') {
      return {
        success: true,
        message:
          intervention.status === 'cancelled'
            ? '该运行已终止，无需重复处理'
            : '该确认请求已受理，正在继续执行',
        notificationUpdate: {
          status: intervention.status === 'cancelled' ? 'expired' : 'completed',
          badgeText:
            intervention.status === 'cancelled' ? '已终止' : '已确认续跑',
          disableActions: true,
        },
      };
    }

    const selectedOption = input.selectedOption?.trim() || undefined;
    const customInput = input.customInput?.trim() || undefined;

    if (input.action === 'reply' && !selectedOption && !customInput) {
      throw new BadRequestException({
        code: 'INVALID_INTERVENTION_REPLY',
        message: '请选择一个预设选项或填写自定义说明',
      });
    }

    if (
      input.action === 'reply' &&
      selectedOption &&
      (intervention.options ?? []).length > 0 &&
      !(intervention.options ?? []).some((opt) => opt.value === selectedOption)
    ) {
      throw new BadRequestException({
        code: 'INVALID_INTERVENTION_OPTION',
        message: '所选处理方案不在有效选项范围内',
      });
    }

    if (input.action === 'terminate') {
      const [claimed] = await this.db
        .update(agentHumanInterventions)
        .set({
          status: 'cancelled',
          actorUserId: effectiveUserId ?? null,
          resolvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(agentHumanInterventions.id, intervention.id),
            eq(agentHumanInterventions.status, 'pending'),
          ),
        )
        .returning();

      if (!claimed) {
        throw new ConflictException('该人工确认请求已被其他操作处理');
      }

      await this.notifications
        ?.closeInterventionNotificationCards(
          intervention.id,
          'expired',
          '已终止',
        )
        .catch(() => {});

      await this.control
        .cancelRun(
          intervention.runId,
          '用户在人工确认卡片中选择终止流程',
          ownerUserId
            ? {
                userId: ownerUserId,
                username: ownerUserId,
                roles: [],
                authSource: 'gateway_hmac',
              }
            : input.currentUser,
        )
        .catch((error) => {
          this.logger.warn(
            `终止挂起运行失败 runId=${intervention.runId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });

      const terminateResult: InterventionRespondResult = {
        success: true,
        message: '已终止该工作流运行',
        notificationUpdate: {
          status: 'expired',
          badgeText: '已终止',
          disableActions: true,
        },
      };
      await this.recordActionExecution(
        actionExecutionId,
        intervention.runId,
        effectiveUserId ?? 'system',
        '终止流程',
        terminateResult,
      );
      return terminateResult;
    }

    const [claimed] = await this.db
      .update(agentHumanInterventions)
      .set({
        status: 'resuming',
        selectedOption: selectedOption ?? null,
        customInput: customInput ?? null,
        actorUserId: effectiveUserId ?? null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentHumanInterventions.id, intervention.id),
          eq(agentHumanInterventions.status, 'pending'),
        ),
      )
      .returning();

    if (!claimed) {
      throw new ConflictException('该人工确认请求已被其他操作处理');
    }

    await this.notifications
      ?.closeInterventionNotificationCards(
        intervention.id,
        'completed',
        '已确认续跑',
      )
      .catch(() => {});

    const replyResult: InterventionRespondResult = {
      success: true,
      message: '已收到您的确认，正在原会话中继续执行',
      notificationUpdate: {
        status: 'completed',
        badgeText: '已确认续跑',
        disableActions: true,
      },
    };

    await this.recordActionExecution(
      actionExecutionId,
      intervention.runId,
      effectiveUserId ?? 'system',
      customInput ?? selectedOption,
      replyResult,
    );

    if (this.resumeHandler) {
      void this.resumeHandler(intervention.id).catch((error) => {
        this.logger.error(
          `异步续跑人工确认失败 interventionId=${intervention.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }

    return replyResult;
  }

  async listResumingInterventionIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: agentHumanInterventions.id })
      .from(agentHumanInterventions)
      .where(eq(agentHumanInterventions.status, 'resuming'))
      .orderBy(desc(agentHumanInterventions.updatedAt))
      .limit(20);
    return rows.map((r) => r.id);
  }

  async listPendingInterventionsForRun(runId: string) {
    return this.db
      .select()
      .from(agentHumanInterventions)
      .where(
        and(
          eq(agentHumanInterventions.runId, runId),
          inArray(agentHumanInterventions.status, ['pending', 'resuming']),
        ),
      )
      .orderBy(desc(agentHumanInterventions.createdAt))
      .limit(1);
  }

  private async recordActionExecution(
    actionExecutionId: string | undefined,
    runId: string,
    actorUserId: string,
    reason: string | undefined,
    result: InterventionRespondResult,
  ): Promise<void> {
    if (!actionExecutionId) return;
    await this.db
      .insert(inboxActionExecutions)
      .values({
        actionExecutionId,
        runId,
        actorUserId,
        actionKey: 'workflow.intervention.respond',
        reason: reason ?? null,
        resultJson: result as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing();
  }
}
