import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  schemaFieldSchema,
  validateValueAgainstSchema,
  type JsonValue,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowRuns,
  workflows,
  workflowVersions,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import {
  ExecutionProjectionService,
  versionJoin,
  definitionFromRow,
} from './execution-projection.service.js';
import {
  completeHumanTaskSchema,
  isHumanTaskAuthorized,
  isRecord,
  mapWithConcurrency,
  runIdSchema,
  type HumanTaskView,
  type RunView,
} from './execution-types.js';

/** 人工任务查询、授权校验与回写推进服务 */
@Injectable()
export class ExecutionHumanTasksService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly projection: ExecutionProjectionService,
  ) {}

  async completeHumanTask(
    runId: string,
    taskId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    if (!runIdSchema.safeParse(runId).success) {
      throw new BadRequestException('runId 不合法');
    }
    const taskIdResult = z.string().min(1).safeParse(taskId);
    if (!taskIdResult.success) {
      throw new BadRequestException('taskId 不合法');
    }
    const parsed = completeHumanTaskSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_HUMAN_TASK_OUTPUT',
        message: '人工任务输出必须是 JSON 对象',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const row = await this.projection.requireRunRow(runId);
    const run = row.run;

    let execution: Record<string, unknown>;
    try {
      const raw = await this.conductor.getWorkflowExecution(
        run.conductorWorkflowId,
      );
      if (!isRecord(raw)) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_EXECUTION_INVALID',
          message: 'Conductor 执行结果格式异常',
        });
      }
      execution = raw;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_QUERY_FAILED',
          message: `查询 Conductor 执行失败: ${error.message}`,
        });
      }
      throw error;
    }

    const tasks = Array.isArray(execution.tasks)
      ? execution.tasks.filter(isRecord)
      : [];
    const task = tasks.find((item) => item.taskId === taskId);
    if (!task) {
      throw new NotFoundException('人工任务不存在或不属于当前运行');
    }
    const taskType = typeof task.taskType === 'string' ? task.taskType : '';
    if (taskType !== 'HUMAN') {
      throw new BadRequestException({
        code: 'NOT_HUMAN_TASK',
        message: `任务 ${taskId} 不是 HUMAN 任务（当前类型 ${taskType || '未知'}）`,
      });
    }
    const status = typeof task.status === 'string' ? task.status : '';
    if (status !== 'IN_PROGRESS' && status !== 'SCHEDULED') {
      throw new BadRequestException({
        code: 'HUMAN_TASK_NOT_ACTIVE',
        message: `人工任务当前状态为 ${status || '未知'}，不能重复提交`,
      });
    }

    const taskInput = isRecord(task.inputData) ? task.inputData : {};
    const assigneeRoles = Array.isArray(taskInput.assigneeRoles)
      ? taskInput.assigneeRoles.filter(
          (r): r is string => typeof r === 'string' && r.trim().length > 0,
        )
      : [];
    const assigneeUsers = Array.isArray(taskInput.assigneeUsers)
      ? taskInput.assigneeUsers.filter(
          (u): u is string => typeof u === 'string' && u.trim().length > 0,
        )
      : [];
    if (
      currentUser &&
      !isHumanTaskAuthorized(
        currentUser,
        row.ownerUserId,
        assigneeUsers,
        assigneeRoles,
      )
    ) {
      throw new ForbiddenException({
        code: 'HUMAN_TASK_UNAUTHORIZED',
        message: `当前用户（${currentUser.username}）无权处理该人工任务`,
      });
    }

    const parsedOutputSchema = z
      .array(schemaFieldSchema)
      .safeParse(taskInput.outputSchema);
    if (parsedOutputSchema.success && parsedOutputSchema.data.length > 0) {
      const schemaIssues = validateValueAgainstSchema(
        parsed.data.output,
        parsedOutputSchema.data,
      );
      if (schemaIssues.length > 0) {
        throw new BadRequestException({
          code: 'HUMAN_TASK_OUTPUT_SCHEMA_MISMATCH',
          message: `人工任务提交内容不满足字段约定：${schemaIssues
            .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
            .join('；')}`,
          issues: schemaIssues.map(
            (i) => `${i.path.join('.') || '(root)'}: ${i.message}`,
          ),
        });
      }
    }

    const outputWithAudit: Record<string, JsonValue> = {
      ...parsed.data.output,
      _audit: {
        completedBy: currentUser?.userId ?? 'local-operator',
        completedByName:
          currentUser?.displayName ?? currentUser?.username ?? '本地操作人',
        authSource: currentUser?.authSource ?? 'local',
        completedAt: new Date().toISOString(),
      },
    };
    const workflowInstanceId =
      typeof task.workflowInstanceId === 'string'
        ? task.workflowInstanceId
        : run.conductorWorkflowId;
    try {
      await this.conductor.updateTask({
        workflowInstanceId,
        taskId,
        status: 'COMPLETED',
        outputData: outputWithAudit,
        workerId: currentUser
          ? `workbench-user:${currentUser.userId}`
          : 'workbench-human-api',
      });
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_TASK_UPDATE_FAILED',
          message: `提交人工任务失败: ${error.message}`,
        });
      }
      throw error;
    }
    return this.projection.buildRunView(row.run, row.workflowName);
  }

  async listHumanTasks(
    params: {
      status?: 'pending' | 'all';
      limit?: number;
    } = {},
    currentUser?: WorkbenchUserIdentity,
  ): Promise<HumanTaskView[]> {
    const statusFilter = params.status ?? 'pending';
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
    const runRows = await this.db
      .select({
        run: workflowRuns,
        workflowName: workflows.name,
        ownerUserId: workflows.ownerUserId,
        snapshot: workflowVersions.snapshot,
        versionLabel: workflowVersions.versionLabel,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .leftJoin(workflowVersions, versionJoin)
      .orderBy(desc(workflowRuns.createdAt))
      .limit(300);

    const viewsWithMeta = await mapWithConcurrency(
      runRows,
      12,
      async (row) => ({
        view: await this.projection.buildRunView(
          row.run,
          row.workflowName,
          definitionFromRow(row),
          true,
        ),
        ownerUserId: row.ownerUserId,
      }),
    );

    const items: HumanTaskView[] = [];
    for (const { view: run, ownerUserId } of viewsWithMeta) {
      const business = run.definitionSnapshot?.business;
      for (const task of run.tasks) {
        if (task.taskType !== 'HUMAN' || !task.taskId) continue;
        const taskStatus = task.status ?? '';
        const isPending =
          taskStatus === 'IN_PROGRESS' || taskStatus === 'SCHEDULED';
        if (statusFilter === 'pending' && !isPending) continue;

        const nodeId = task.referenceTaskName
          ? task.referenceTaskName.replace(/(__\d+)+$/, '')
          : null;
        const nodeConfig = nodeId ? business?.nodes[nodeId] : undefined;
        const humanConfig =
          nodeConfig && nodeConfig.kind === 'human' ? nodeConfig : undefined;

        const taskRoles = Array.isArray(task.inputData.assigneeRoles)
          ? task.inputData.assigneeRoles.filter(
              (r): r is string => typeof r === 'string' && r.trim().length > 0,
            )
          : (humanConfig?.assigneeRoles ?? []);
        const taskUsers = Array.isArray(task.inputData.assigneeUsers)
          ? task.inputData.assigneeUsers.filter(
              (u): u is string => typeof u === 'string' && u.trim().length > 0,
            )
          : (humanConfig?.assigneeUsers ?? []);

        if (
          currentUser &&
          !isHumanTaskAuthorized(currentUser, ownerUserId, taskUsers, taskRoles)
        ) {
          continue;
        }

        items.push({
          runId: run.runId,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          runStatus: run.status,
          runKind: run.kind,
          workflowVersion: run.workflowVersion,
          taskId: task.taskId,
          referenceTaskName: task.referenceTaskName,
          nodeId,
          title:
            humanConfig?.title ??
            (typeof task.inputData.title === 'string'
              ? task.inputData.title
              : '人工任务'),
          description:
            humanConfig?.description ??
            (typeof task.inputData.description === 'string'
              ? task.inputData.description
              : ''),
          assigneeRoles: taskRoles,
          outputSchema: humanConfig?.outputSchema ?? [],
          status: taskStatus,
          inputData: task.inputData,
          outputData: task.outputData,
          iteration: task.iteration,
          startTime: task.startTime,
          endTime: task.endTime,
          createdAt: run.createdAt,
        });
      }
    }
    items.sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0));
    return items.slice(0, limit);
  }
}
