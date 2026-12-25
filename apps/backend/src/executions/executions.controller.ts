import {
  Body,
  Controller,
  Get,
  type MessageEvent,
  Param,
  Post,
  Query,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchIdentities,
  WorkbenchScope,
} from '@basilos-ai/workbench-sdk/nestjs';
import { Observable } from 'rxjs';
import type {
  WorkflowRunKind,
  WorkflowRunSource,
} from '../common/database/schema.js';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import { ExecutionsService } from './executions.service.js';

const TERMINAL_RUN_STATUSES = new Set([
  'COMPLETED',
  'FAILED',
  'TERMINATED',
  'TIMED_OUT',
  'CANCELLED',
  'CANCELED',
]);

@ApiTags('executions')
@Controller()
export class ExecutionsController {
  constructor(private readonly executions: ExecutionsService) {}

  @Post('workflows/:workflowId/runs')
  @ApiOperation({ summary: '按已发布版本启动真实运行' })
  startRun(@Param('workflowId') workflowId: string, @Body() body: unknown) {
    return this.executions.startRun(workflowId, body, { source: 'manual' });
  }

  @Get('runs')
  @ApiOperation({ summary: '全局运行列表（筛选、分页，状态实时读取 Conductor）' })
  listRunsGlobal(
    @Query('workflowId') workflowId?: string,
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
    return this.executions.listRunsGlobal({
      workflowId: workflowId || undefined,
      status: status || undefined,
      kind: kind || undefined,
      source: source || undefined,
      from: parseDate(from),
      to: parseDate(to),
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Get('human-tasks')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '人工任务中心：列出等待处理或历史人工任务' })
  listHumanTasks(
    @Query('status') status?: 'pending' | 'all',
    @Query('limit') limit?: string,
  ) {
    return this.executions.listHumanTasks({
      status: status === 'all' ? 'all' : 'pending',
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('runs/:runId/cancel')
  @ApiOperation({ summary: '取消运行（Conductor 原生 terminate）' })
  cancelRun(@Param('runId') runId: string, @Body() body: unknown) {
    const reason =
      body && typeof body === 'object' && typeof (body as { reason?: unknown }).reason === 'string'
        ? (body as { reason: string }).reason
        : undefined;
    return this.executions.cancelRun(runId, reason);
  }

  @Post('runs/:runId/pause')
  @ApiOperation({ summary: '暂停运行' })
  pauseRun(@Param('runId') runId: string) {
    return this.executions.pauseRun(runId);
  }

  @Post('runs/:runId/resume')
  @ApiOperation({ summary: '恢复已暂停的运行' })
  resumeRun(@Param('runId') runId: string) {
    return this.executions.resumeRun(runId);
  }

  @Post('runs/:runId/retry')
  @ApiOperation({ summary: '重试最近失败的任务' })
  retryFailedRun(@Param('runId') runId: string) {
    return this.executions.retryFailedRun(runId);
  }

  @Post('runs/:runId/rerun')
  @ApiOperation({ summary: '复用输入重新执行（创建新 Run）' })
  rerunRun(@Param('runId') runId: string) {
    return this.executions.rerunRun(runId);
  }

  @Get('runs/:runId/events')
  @ApiOperation({ summary: '运行事件流（由真实任务时间线派生）' })
  getRunEvents(@Param('runId') runId: string) {
    return this.executions.getRunEvents(runId);
  }

  @Post('workflows/:workflowId/test-runs')
  @ApiOperation({ summary: '草稿测试运行（独立测试快照，不改变正式发布版本；可指定单节点）' })
  startTestRun(@Param('workflowId') workflowId: string, @Body() body: unknown) {
    return this.executions.startDraftTestRun(workflowId, body);
  }

  @Get('workflows/:workflowId/runs')
  @ApiOperation({ summary: '列出工作流运行记录（实时读取 Conductor 状态与任务详情）' })
  listRuns(@Param('workflowId') workflowId: string) {
    return this.executions.listRuns(workflowId);
  }

  @Get('runs/:runId')
  @WorkbenchScope('workflow:runs:read')
  @WorkbenchIdentities('application', 'user_delegated')
  @ApiOperation({ summary: '查询运行状态、实际任务输入输出与最终结果（实时读取 Conductor）' })
  getRun(@Param('runId') runId: string) {
    return this.executions.getRun(runId);
  }

  @Sse('runs/:runId/stream')
  @ApiOperation({ summary: '实时推送运行状态与节点执行进度（SSE）' })
  streamRun(@Param('runId') runId: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      let lastDigest = '';
      let cachedMeta: Awaited<ReturnType<ExecutionsService['getRunMeta']>> | null = null;

      const tick = async () => {
        if (stopped) return;
        try {
          // 仅建连时查一次 PostgreSQL 获取 Run 元数据，后续轮询直接读 Conductor，大幅减轻 DB 负载
          cachedMeta ??= await this.executions.getRunMeta(runId);
          if (stopped) return;
          const run = await this.executions.buildRunViewFromMeta(cachedMeta);
          if (stopped) return;
          const digest = JSON.stringify({
            status: run.status,
            endTime: run.endTime,
            tasks: run.tasks.map((t) => [t.taskId, t.status, t.endTime]),
          });
          if (digest !== lastDigest) {
            lastDigest = digest;
            subscriber.next({ type: 'run', data: run });
          }
          if (TERMINAL_RUN_STATUSES.has(run.status)) {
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
          const nextDelay = run.status === 'PAUSED' || waitingHuman ? 1500 : 500;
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

  @Post('runs/:runId/human-tasks/:taskId/complete')
  @UseGuards(WorkbenchAuthGuard)
  @WorkbenchScope('workflow:human-tasks:complete')
  @WorkbenchIdentities('user_delegated')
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
}
