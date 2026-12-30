import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  type MessageEvent,
  Param,
  Post,
  Query,
  Req,
  Res,
  Sse,
  UseGuards,
} from '@nestjs/common';
import type { Response as ExpressResponse } from 'express';
import { Readable } from 'node:stream';
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ExposeApi,
  WorkbenchActor,
  WorkbenchIdentities,
  WorkbenchScope,
} from '@basilos-ai/workbench-sdk/nestjs';
import type { Actor } from '@basilos-ai/workbench-sdk';
import { Observable } from 'rxjs';
import type {
  WorkflowRunKind,
  WorkflowRunSource,
} from '../common/database/schema.js';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import {
  WorkbenchOpenApiGuard,
  type WorkbenchOpenApiRequest,
} from '../integrations/workbench/workbench-openapi.guard.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { AgentInterventionsService } from './agent-interventions.service.js';
import { ExecutionSessionService } from './execution-session.service.js';
import { ExecutionsService } from './executions.service.js';
import { WorkflowNotificationsService } from './workflow-notifications.service.js';

import { terminalStatuses } from './execution-status.js';

class InboxRetryRequestDto {
  @ApiProperty({ description: '工作流运行 ID' })
  executionId!: string;

  @ApiPropertyOptional({ description: '重试原因说明' })
  reason?: string;
}

class InterventionRespondRequestDto {
  @ApiProperty({ description: '人工确认记录 ID' })
  interventionId!: string;

  @ApiProperty({ enum: ['reply', 'terminate'], description: '处理动作' })
  action!: 'reply' | 'terminate';

  @ApiPropertyOptional({ description: '选中的预设选项值' })
  selectedOption?: string;

  @ApiPropertyOptional({ description: '自定义回复或补充信息' })
  customInput?: string;
}

@ApiTags('executions')
@UseGuards(WorkbenchAuthGuard)
@Controller()
export class ExecutionsController {
  constructor(
    private readonly executions: ExecutionsService,
    private readonly sessionService: ExecutionSessionService,
    private readonly notifications: WorkflowNotificationsService,
    private readonly interventions: AgentInterventionsService,
  ) {}

  @Post('workflows/:workflowId/runs')
  @ApiOperation({ summary: '按已发布版本启动真实运行' })
  startRun(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.startRun(
      workflowId,
      body,
      { source: 'manual' },
      req.workbenchUser,
    );
  }

  @Get('runs')
  @ApiOperation({ summary: '全局运行列表（筛选、分页，状态实时读取 Conductor）' })
  listRunsGlobal(
    @Req() req: WorkbenchAuthenticatedRequest,
    @Query('workflowId') workflowId?: string,
    @Query('keyword') keyword?: string,
    @Query('status') status?: string,
    @Query('kind') kind?: WorkflowRunKind,
    @Query('source') source?: WorkflowRunSource,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const parseDate = (value?: string): Date | undefined => {
      if (!value) return undefined;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    };
    return this.executions.listRunsGlobal(
      {
        workflowId: workflowId || undefined,
        keyword: keyword?.trim() || undefined,
        status: status || undefined,
        kind: kind || undefined,
        source: source || undefined,
        from: parseDate(from),
        to: parseDate(to),
        limit: limit ? Number(limit) : undefined,
        offset: offset ? Number(offset) : undefined,
      },
      req.workbenchUser,
    );
  }

  @Get('human-tasks')
  @ApiOperation({ summary: '人工任务中心：列出等待处理或历史人工任务' })
  listHumanTasks(
    @Req() req: WorkbenchAuthenticatedRequest,
    @Query('status') status?: 'pending' | 'all',
    @Query('limit') limit?: string,
  ) {
    return this.executions.listHumanTasks(
      {
        status: status === 'all' ? 'all' : 'pending',
        limit: limit ? Number(limit) : undefined,
      },
      req.workbenchUser,
    );
  }

  @Post('runs/:runId/cancel')
  @ApiOperation({ summary: '取消运行（Conductor 原生 terminate）' })
  cancelRun(
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    const reason =
      body && typeof body === 'object' && typeof (body as { reason?: unknown }).reason === 'string'
        ? (body as { reason: string }).reason
        : undefined;
    return this.executions.cancelRun(
      runId,
      reason,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Post('runs/:runId/pause')
  @ApiOperation({ summary: '暂停运行' })
  pauseRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.pauseRun(runId, req.workbenchUser);
  }

  @Post('runs/:runId/resume')
  @ApiOperation({ summary: '恢复已暂停的运行' })
  resumeRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.resumeRun(runId, req.workbenchUser);
  }

  @Post('runs/:runId/retry')
  @ApiOperation({ summary: '重试最近失败的任务' })
  retryFailedRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.retryFailedRun(runId, req.workbenchUser);
  }

  @Post('runs/:runId/rerun')
  @ApiOperation({ summary: '复用输入重新执行（创建新 Run）' })
  rerunRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.executions.rerunRun(runId, req.workbenchUser, body);
  }

  @Get('runs/:runId/events')
  @ApiOperation({ summary: '运行事件流（由真实任务时间线派生）' })
  getRunEvents(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.getRunEvents(runId, req.workbenchUser);
  }

  @Get('runs/:runId/tasks/:taskId/session')
  @ApiOperation({ summary: '查询指定任务关联的 Agent 多轮只读会话视图' })
  getTaskSession(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.sessionService.getTaskSession(
      runId,
      taskId,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Get('runs/:runId/tasks/:taskId/outputs')
  @ApiOperation({ summary: '查询指定 Agent 任务的 Workbench 产物列表' })
  listTaskOutputs(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.sessionService.listTaskOutputs(
      runId,
      taskId,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Get('runs/:runId/tasks/:taskId/outputs/:outputId/download')
  @ApiOperation({ summary: '下载指定 Agent 任务的 Workbench 产物文件' })
  async downloadTaskOutput(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Param('outputId') outputId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
    @Res() res: ExpressResponse,
  ) {
    const download = await this.sessionService.downloadTaskOutput(
      runId,
      taskId,
      outputId,
      req.workbenchUser,
      req.workbenchUserContext,
    );
    res.setHeader('Content-Type', download.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(download.fileName)}`,
    );
    if (download.sizeBytes !== undefined) {
      res.setHeader('Content-Length', String(download.sizeBytes));
    }
    if (download.response.body) {
      Readable.fromWeb(
        download.response.body as Parameters<typeof Readable.fromWeb>[0],
      ).pipe(res);
      return;
    }
    const buf = Buffer.from(await download.response.arrayBuffer());
    res.end(buf);
  }

  @Sse('runs/:runId/tasks/:taskId/stream')
  @ApiOperation({ summary: '代理订阅指定 Agent 任务的实时 SSE 执行流' })
  streamTaskSession(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ): Observable<MessageEvent> {
    return this.sessionService.streamTaskSessionEvents(
      runId,
      taskId,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Post('workflows/:workflowId/test-runs')
  @ApiOperation({ summary: '草稿测试运行（独立测试快照，不改变正式发布版本；可指定单节点）' })
  startTestRun(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.startDraftTestRun(workflowId, body, req.workbenchUser);
  }

  @Get('workflows/:workflowId/runs')
  @ApiOperation({ summary: '列出工作流运行记录（实时读取 Conductor 状态与任务详情）' })
  listRuns(
    @Param('workflowId') workflowId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.listRuns(workflowId, req.workbenchUser);
  }

  @Get('runs/:runId')
  @ApiOperation({ summary: '查询运行状态、实际任务输入输出与最终结果（实时读取 Conductor）' })
  getRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.getRun(runId, req.workbenchUser);
  }

  @Sse('runs/:runId/stream')
  @ApiOperation({ summary: '实时推送运行状态与节点执行进度（SSE）' })
  streamRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ): Observable<MessageEvent> {
    const currentUser = req.workbenchUser;
    return new Observable<MessageEvent>((subscriber) => {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      let lastDigest = '';
      let cachedMeta: Awaited<ReturnType<ExecutionsService['getRunMeta']>> | null = null;

      const tick = async () => {
        if (stopped) return;
        try {
          // 连接内复用不可变运行快照，状态仍取自引擎。
          cachedMeta ??= await this.executions.getRunMeta(runId, currentUser);
          if (stopped) return;
          const run = await this.executions.buildRunViewFromMeta(cachedMeta);
          if (stopped) return;
          const digest = JSON.stringify({
            status: run.status,
            endTime: run.endTime,
            interventionId: run.pendingIntervention?.id ?? null,
            interventionStatus: run.pendingIntervention?.status ?? null,
            tasks: run.tasks.map((t) => [t.taskId, t.status, t.endTime]),
          });
          if (digest !== lastDigest) {
            lastDigest = digest;
            subscriber.next({ type: 'run', data: run });
          }
          if (terminalStatuses.includes(run.status)) {
            if (
              run.kind === 'production' &&
              (run.status === 'FAILED' || run.status === 'TIMED_OUT')
            ) {
              void this.notifications
                .notifyRunFailedIfConfigured(run.runId)
                .catch(() => {});
            }
            subscriber.next({
              type: 'done',
              data: { runId, status: run.status },
            });
            subscriber.complete();
            return;
          }
          const waitingHuman = run.tasks.some(
            (task) =>
              task.taskType === 'HUMAN' &&
              (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED'),
          );
          const nextDelay =
            run.status === 'PAUSED' ||
            run.status === 'WAITING_HUMAN' ||
            waitingHuman
              ? 1500
              : 500;
          timer = setTimeout(() => void tick(), nextDelay);
        } catch (error) {
          if (!stopped) {
            subscriber.error(error);
          }
        }
      };

      void tick();

      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    });
  }

  @Get('notifications')
  @ApiOperation({ summary: '列出当前用户的应用内交互式站内信通知（与 Workbench 收件箱状态同步）' })
  listInboxNotifications(
    @Query('status') status: string | undefined,
    @Query('limit') limit: string | undefined,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    const parsedLimit = limit ? Number(limit) : undefined;
    return this.notifications.listInboxNotifications(req.workbenchUser, {
      status: status === 'all' ? 'all' : 'pending',
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    });
  }

  @Post('notifications/:recordId/dismiss')
  @ApiOperation({ summary: '关闭应用内站内信并同步关闭 Workbench 远端卡片' })
  dismissNotification(
    @Param('recordId') recordId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.notifications.dismissNotification(recordId, req.workbenchUser);
  }

  @Get('runs/:runId/notifications')
  @ApiOperation({ summary: '查询运行关联的交互式站内信记录与操作执行状态' })
  listRunNotifications(
    @Param('runId') runId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.notifications.listRunNotifications(runId, req.workbenchUser);
  }

  @Post('runs/:runId/notifications/:recordId/reconcile')
  @ApiOperation({ summary: '对账并关闭处于 uncertain 状态的交互式站内信卡片' })
  reconcileRunNotification(
    @Param('runId') runId: string,
    @Param('recordId') recordId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.notifications.reconcileRunNotification(
      runId,
      recordId,
      req.workbenchUser,
    );
  }

  @Post('runs/:runId/human-tasks/:taskId/complete')
  @ApiOperation({ summary: '提交人工任务输出并推进 Conductor HUMAN 任务完成（含输出 Schema 校验与权限审计）' })
  completeHumanTask(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.executions.completeHumanTask(
      runId,
      taskId,
      body,
      req.workbenchUser,
    );
  }

  @Post('interventions/:interventionId/respond')
  @ApiOperation({ summary: '提交 Agent 挂起人工确认结果并沿用原会话继续执行' })
  respondToIntervention(
    @Param('interventionId') interventionId: string,
    @Body() body: { action?: 'reply' | 'terminate'; selectedOption?: string; customInput?: string },
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.interventions.respondToIntervention({
      interventionId,
      action: body?.action === 'terminate' ? 'terminate' : 'reply',
      selectedOption: body?.selectedOption,
      customInput: body?.customInput,
      currentUser: req.workbenchUser,
    });
  }
}

@ApiTags('workbench-notifications')
@Controller('open/notifications')
export class InboxActionsController {
  constructor(
    private readonly notifications: WorkflowNotificationsService,
    private readonly interventions: AgentInterventionsService,
  ) {}

  @Post('runs/retry')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    id: 'workflow.retry',
    scope: 'workflow.execute',
    identities: ['user_delegated'],
    notification: true,
    name: '在站内信交互卡片中执行工作流操作',
    description: '通过 Workbench 收件箱交互卡片重试失败运行或提交人工确认',
    actionDisplayNames: {
      'zh-CN': '从断点继续工作流',
      'en-US': 'Retry workflow from checkpoint',
    },
  })
  @ApiOperation({ summary: 'Workbench 交互式站内信回调：重试失败的工作流运行' })
  retryFromInbox(
    @Body() body: InboxRetryRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @WorkbenchActor() actor: Actor,
  ) {
    return this.notifications.handleInboxRetryAction(
      body,
      idempotencyKey,
      actor,
    );
  }

  @Post('interventions/respond')
  @HttpCode(HttpStatus.OK)
  @ExposeApi({
    id: 'workflow.intervention.respond',
    scope: 'workflow.execute',
    identities: ['user_delegated'],
    notification: true,
    name: '在站内信交互卡片中执行工作流操作',
    description: '通过 Workbench 收件箱交互卡片重试失败运行或提交人工确认',
    actionDisplayNames: {
      'zh-CN': '确认人工介入并继续执行',
      'en-US': 'Respond to workflow intervention',
    },
  })
  @ApiOperation({ summary: 'Workbench 交互式站内信回调：人工介入确认并同会话续跑' })
  respondInterventionFromInbox(
    @Body() body: InterventionRespondRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @WorkbenchActor() actor: Actor,
  ) {
    return this.interventions.respondToIntervention({
      interventionId: body.interventionId,
      action: body.action === 'terminate' ? 'terminate' : 'reply',
      selectedOption: body.selectedOption,
      customInput: body.customInput,
      actorUserId: actor?.userId(),
      idempotencyKey,
    });
  }
}

function resolveOpenApiUser(
  req: WorkbenchOpenApiRequest,
): WorkbenchUserIdentity | undefined {
  const userId = req.workbenchActor?.userId();
  if (!userId) return undefined;
  return {
    userId,
    username: userId,
    roles: [],
    authSource: 'gateway_hmac',
  };
}

@ApiTags('open-executions')
@UseGuards(WorkbenchOpenApiGuard)
@Controller('open/runs')
export class OpenExecutionsController {
  constructor(private readonly executions: ExecutionsService) {}

  @Get(':runId')
  @WorkbenchScope('workflow:runs:read')
  @WorkbenchIdentities('application', 'user_delegated')
  @ApiOperation({ summary: 'OpenAPI: 查询运行状态、实际任务输入输出与最终结果' })
  getRun(
    @Param('runId') runId: string,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.executions.getRun(runId, resolveOpenApiUser(req));
  }

  @Post(':runId/human-tasks/:taskId/complete')
  @WorkbenchScope('workflow:human-tasks:complete')
  @WorkbenchIdentities('user_delegated')
  @ApiOperation({ summary: 'OpenAPI: 提交人工任务输出并推进 Conductor HUMAN 任务完成' })
  completeHumanTask(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.executions.completeHumanTask(
      runId,
      taskId,
      body,
      resolveOpenApiUser(req),
    );
  }
}
