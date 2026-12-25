import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { JsonValue } from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { workflowRuns, workflows } from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import {
  isRecord,
  mapTask,
  mapWithConcurrency,
  runIdSchema,
  type RunListQuery,
  type RunListResult,
  type RunView,
} from './execution-types.js';

/**
 * 运行投影与 Conductor 状态查询服务：
 * 负责读取 workflow_runs 元数据并实时聚合 Conductor 执行状态，供启动、控制与人工任务服务共用。
 */
@Injectable()
export class ExecutionProjectionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly workflows: WorkflowsService,
  ) {}

  async getRunMeta(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
  }> {
    const row = await this.requireRunRow(runId, currentUser);
    return { run: row.run, workflowName: row.workflowName };
  }

  async buildRunViewFromMeta(meta: {
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
  }): Promise<RunView> {
    return this.buildRunView(meta.run, meta.workflowName);
  }

  async getRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    const row = await this.requireRunRow(runId, currentUser);
    return this.buildRunView(row.run, row.workflowName);
  }

  async listRuns(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView[]> {
    const wf = await this.workflows.requireRow(workflowId, currentUser);
    const rows = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, wf.id))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(50);

    return mapWithConcurrency(rows, 10, (row) =>
      this.buildRunView(row, wf.name),
    );
  }

  async listRunsGlobal(
    query: RunListQuery,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunListResult> {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const offset = Math.max(query.offset ?? 0, 0);

    const conditions = [];
    if (currentUser) {
      conditions.push(eq(workflows.ownerUserId, currentUser.userId));
    }
    if (query.workflowId) {
      await this.workflows.requireRow(query.workflowId, currentUser);
      conditions.push(eq(workflowRuns.workflowId, query.workflowId));
    }
    if (query.kind) {
      conditions.push(eq(workflowRuns.kind, query.kind));
    }
    if (query.source) {
      conditions.push(eq(workflowRuns.source, query.source));
    }
    if (query.from) {
      conditions.push(gte(workflowRuns.createdAt, query.from));
    }
    if (query.to) {
      conditions.push(lte(workflowRuns.createdAt, query.to));
    }
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    if (!query.status) {
      const [countRow] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(whereClause);
      const total = countRow?.count ?? 0;

      const rows = await this.db
        .select({ run: workflowRuns, workflowName: workflows.name })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(whereClause)
        .orderBy(desc(workflowRuns.createdAt))
        .limit(limit)
        .offset(offset);

      const items = await mapWithConcurrency(rows, 10, (row) =>
        this.buildRunView(row.run, row.workflowName),
      );
      return { items, total, limit, offset };
    }

    const candidates = await this.db
      .select({ run: workflowRuns, workflowName: workflows.name })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(whereClause)
      .orderBy(desc(workflowRuns.createdAt))
      .limit(200);
    const views = await mapWithConcurrency(candidates, 12, (row) =>
      this.buildRunView(row.run, row.workflowName),
    );
    const matched = views.filter((item) => item.status === query.status);
    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
      limit,
      offset,
    };
  }

  /** 供 Dashboard / 人工任务中心复用的最近运行投影（限制上限且有界并发避免雪崩） */
  async listRecentRunViews(
    limit = 80,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const baseQuery = this.db
      .select({ run: workflowRuns, workflowName: workflows.name })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id));
    const rows = await (currentUser
      ? baseQuery.where(eq(workflows.ownerUserId, currentUser.userId))
      : baseQuery
    )
      .orderBy(desc(workflowRuns.createdAt))
      .limit(safeLimit);
    return mapWithConcurrency(rows, 12, (row) =>
      this.buildRunView(row.run, row.workflowName),
    );
  }

  async requireRunRow(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
    ownerUserId: string | null;
  }> {
    const parsedId = runIdSchema.safeParse(runId);
    if (!parsedId.success) {
      throw new BadRequestException('无效的运行 ID');
    }
    const [row] = await this.db
      .select({
        run: workflowRuns,
        workflowName: workflows.name,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(eq(workflowRuns.id, parsedId.data))
      .limit(1);
    if (!row) {
      throw new NotFoundException(`运行记录不存在: ${runId}`);
    }
    if (currentUser && row.ownerUserId !== currentUser.userId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_FORBIDDEN',
        message: '无权访问其他用户的运行记录',
      });
    }
    return {
      run: row.run,
      workflowName: row.workflowName,
      ownerUserId: row.ownerUserId,
    };
  }

  async buildRunView(
    run: typeof workflowRuns.$inferSelect,
    workflowName: string | null = null,
  ): Promise<RunView> {
    let execution: Record<string, unknown>;
    try {
      execution = await this.conductor.getWorkflowExecution(
        run.conductorWorkflowId,
      );
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_QUERY_FAILED',
          message: `查询 Conductor 执行状态失败: ${error.message}`,
        });
      }
      throw error;
    }

    const rawTasks = Array.isArray(execution.tasks)
      ? (execution.tasks as Array<Record<string, unknown>>)
      : [];

    return {
      runId: run.id,
      workflowId: run.workflowId,
      workflowName,
      workflowVersion: run.workflowVersion,
      kind: run.kind,
      testNodeId: run.testNodeId,
      source: run.source,
      triggerId: run.triggerId,
      conductorWorkflowId: run.conductorWorkflowId,
      status: typeof execution.status === 'string' ? execution.status : 'UNKNOWN',
      input: run.input,
      output: isRecord(execution.output)
        ? (execution.output as Record<string, JsonValue>)
        : null,
      reasonForIncompletion:
        typeof execution.reasonForIncompletion === 'string'
          ? execution.reasonForIncompletion
          : null,
      startTime:
        typeof execution.startTime === 'number' ? execution.startTime : null,
      endTime: typeof execution.endTime === 'number' ? execution.endTime : null,
      createdAt: run.createdAt,
      tasks: rawTasks.map(mapTask),
    };
  }
}
