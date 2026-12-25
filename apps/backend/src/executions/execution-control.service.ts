import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { agentExecutions } from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import type { RunEventView, RunView } from './execution-types.js';

/** 运行控制（取消/暂停/恢复/重试）与事件流派生服务 */
@Injectable()
export class ExecutionControlService {
  private readonly logger = new Logger(ExecutionControlService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly projection: ExecutionProjectionService,
    @Optional()
    @Inject(WORKBENCH_PORT)
    private readonly workbench?: WorkbenchPort,
  ) {}

  /** 取消运行：调用 Conductor 原生 terminate 接口，并尝试通知外部 Agent 取消 */
  async cancelRun(
    runId: string,
    reason?: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    const view = await this.runControlAction(
      runId,
      '取消运行',
      (workflowId) =>
        this.conductor.terminateWorkflow(workflowId, reason ?? '用户取消运行'),
      currentUser,
    );

    if (this.workbench) {
      const pendingAgentExecs = await this.db
        .select()
        .from(agentExecutions)
        .where(
          and(
            eq(agentExecutions.conductorWorkflowId, view.conductorWorkflowId),
            inArray(agentExecutions.status, ['submitting', 'running']),
          ),
        );
      for (const exec of pendingAgentExecs) {
        if (!exec.remoteRunId) continue;
        try {
          await this.workbench.cancelExecution(exec.remoteRunId);
          await this.db
            .update(agentExecutions)
            .set({ status: 'cancelled', updatedAt: new Date() })
            .where(eq(agentExecutions.idempotencyKey, exec.idempotencyKey));
        } catch (error) {
          if (error instanceof UnsupportedCapabilityError) {
            this.logger.warn(
              `工作流已取消，但平台暂不支持取消远端 Agent 执行 (remoteRunId=${exec.remoteRunId})`,
            );
          } else {
            this.logger.warn(
              `取消远端 Agent 执行失败 (remoteRunId=${exec.remoteRunId}): ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
    }
    return view;
  }

  async pauseRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.runControlAction(
      runId,
      '暂停运行',
      (workflowId) => this.conductor.pauseWorkflow(workflowId),
      currentUser,
    );
  }

  async resumeRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.runControlAction(
      runId,
      '恢复运行',
      (workflowId) => this.conductor.resumeWorkflow(workflowId),
      currentUser,
    );
  }

  async retryFailedRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.runControlAction(
      runId,
      '重试失败任务',
      (workflowId) => this.conductor.retryWorkflow(workflowId),
      currentUser,
    );
  }

  /** 运行事件流：由 Conductor 真实任务起止时间与最终状态派生，不伪造事件 */
  async getRunEvents(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunEventView[]> {
    const run = await this.projection.getRun(runId, currentUser);
    const events: RunEventView[] = [];
    const workflowStart = run.startTime ?? new Date(run.createdAt).getTime();
    events.push({
      type: 'workflow_started',
      timestamp: workflowStart,
      taskId: null,
      taskName: null,
      taskType: null,
      message: `工作流运行开始（v${run.workflowVersion}）`,
    });
    for (const task of run.tasks) {
      const startedAt = task.startTime ?? task.scheduledTime;
      if (startedAt !== null) {
        events.push({
          type: 'task_started',
          timestamp: startedAt,
          taskId: task.taskId,
          taskName: task.referenceTaskName,
          taskType: task.taskType,
          message: `任务 ${task.referenceTaskName ?? task.taskId ?? ''} 开始执行`,
        });
      }
      if (task.endTime !== null) {
        const failed = !['COMPLETED'].includes(task.status ?? '');
        events.push({
          type: failed ? 'task_failed' : 'task_completed',
          timestamp: task.endTime,
          taskId: task.taskId,
          taskName: task.referenceTaskName,
          taskType: task.taskType,
          message:
            task.reasonForIncompletion ??
            `任务 ${task.referenceTaskName ?? task.taskId ?? ''} ${task.status ?? ''}`,
        });
      }
    }
    if (run.endTime !== null) {
      const failed = run.status !== 'COMPLETED';
      events.push({
        type: failed ? 'workflow_failed' : 'workflow_completed',
        timestamp: run.endTime,
        taskId: null,
        taskName: null,
        taskType: null,
        message:
          run.reasonForIncompletion ??
          `工作流运行${failed ? '结束' : '完成'}（${run.status}）`,
      });
    }
    return events.sort((a, b) => a.timestamp - b.timestamp);
  }

  private async runControlAction(
    runId: string,
    actionLabel: string,
    action: (conductorWorkflowId: string) => Promise<void>,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    const row = await this.projection.requireRunRow(runId, currentUser);
    try {
      await action(row.run.conductorWorkflowId);
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_CONTROL_FAILED',
          message: `${actionLabel}失败: ${error.message}`,
        });
      }
      throw error;
    }
    return this.projection.buildRunView(row.run, row.workflowName);
  }
}
