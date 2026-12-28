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
import {
  agentHumanInterventions,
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
  failedStatuses,
  projectStatus,
  readStatus,
  refreshStatuses,
} from './execution-status.js';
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

  async getRunMeta(runId: string, currentUser?: WorkbenchUserIdentity) {
    const { run, workflowName } = await this.requireRunRow(runId, currentUser);
    return { run, workflowName, definition: await this.definitionFor(run) };
  }

  async buildRunViewFromMeta(
    meta: Awaited<ReturnType<ExecutionProjectionService['getRunMeta']>>,
  ): Promise<RunView> {
    return this.buildRunView(meta.run, meta.workflowName, meta.definition);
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
      .select({
        run: workflowRuns,
        snapshot: workflowVersions.snapshot,
        versionLabel: workflowVersions.versionLabel,
      })
      .from(workflowRuns)
      .leftJoin(workflowVersions, versionJoin)
      .where(eq(workflowRuns.workflowId, wf.id))
      .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
      .limit(50);
    return mapWithConcurrency(rows, 10, (row) =>
      this.buildRunView(row.run, wf.name, definitionFromRow(row), true),
    );
  }

  async refreshProductionStatuses(
    from: Date,
    currentUser?: WorkbenchUserIdentity,
  ) {
    await refreshStatuses(
      this.db,
      this.conductor,
      and(
        currentUser ? eq(workflows.ownerUserId, currentUser.userId) : undefined,
        gte(workflowRuns.createdAt, from),
        eq(workflowRuns.kind, 'production'),
      ),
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
    const keyword = query.keyword?.trim();
    if (keyword) {
      conditions.push(
        sql`strpos(lower(concat_ws(' ', ${workflows.name}, ${workflowRuns.workflowId}, ${workflowRuns.id}, ${workflowRuns.businessIdentifier})), lower(${keyword})) > 0`,
      );
    }
    if (query.status) {
      await refreshStatuses(this.db, this.conductor, and(...conditions));
      conditions.push(
        query.status === 'UNSUCCESSFUL'
          ? inArray(workflowRuns.engineStatus, failedStatuses)
          : eq(workflowRuns.engineStatus, query.status),
      );
    }
    const where = and(...conditions);
    const { total, rows } = await this.db.transaction(
      async (tx) => {
        const [count] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workflowRuns)
          .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
          .where(where);
        const rows = await tx
          .select({
            run: workflowRuns,
            workflowName: workflows.name,
            versionLabel: workflowVersions.versionLabel,
          })
          .from(workflowRuns)
          .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
          .leftJoin(workflowVersions, versionJoin)
          .where(where)
          .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
          .limit(limit)
          .offset(offset);
        return { total: count.count, rows };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const items = await mapWithConcurrency(rows, 10, (row) =>
      this.buildRunView(
        row.run,
        row.workflowName,
        { versionLabel: row.versionLabel },
        true,
      ),
    );
    return { items, total, limit, offset };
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
    const rows = await (
      currentUser
        ? baseQuery.where(eq(workflows.ownerUserId, currentUser.userId))
        : baseQuery
    )
      .orderBy(desc(workflowRuns.createdAt))
      .limit(safeLimit);
    return mapWithConcurrency(rows, 12, (row) =>
      this.buildRunView(row.run, row.workflowName, {}, true),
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

  private async definitionFor(run: typeof workflowRuns.$inferSelect) {
    const [version] =
      run.kind === 'production'
        ? await this.db
            .select({
              snapshot: workflowVersions.snapshot,
              versionLabel: workflowVersions.versionLabel,
            })
            .from(workflowVersions)
            .where(
              and(
                eq(workflowVersions.workflowId, run.workflowId),
                eq(workflowVersions.version, run.workflowVersion),
              ),
            )
            .limit(1)
        : [];
    return definitionFromRow({
      run,
      snapshot: version?.snapshot ?? null,
      versionLabel: version?.versionLabel ?? null,
    });
  }

  async buildRunView(
    run: typeof workflowRuns.$inferSelect,
    workflowName: string | null = null,
    definition?: Pick<RunView, 'versionLabel' | 'definitionSnapshot'>,
    tolerateUnavailable = false,
  ): Promise<RunView> {
    let execution: Record<string, unknown>;
    try {
      execution = await this.conductor.getWorkflowExecution(
        run.conductorWorkflowId,
      );
    } catch (error) {
      if (!tolerateUnavailable) {
        if (error instanceof ConductorRequestError)
          throw new BadGatewayException({
            code: 'CONDUCTOR_QUERY_FAILED',
            message: `查询 Conductor 执行状态失败: ${error.message}`,
          });
        throw error;
      }
      // 列表保留记录，任务和详情不可用时不伪造完成或失败。
      execution = { status: run.engineStatus ?? 'UNKNOWN' };
    }
    let status = readStatus(execution);
    const [activeIntervention] = await this.db
      .select()
      .from(agentHumanInterventions)
      .where(
        and(
          eq(agentHumanInterventions.runId, run.id),
          inArray(agentHumanInterventions.status, ['pending', 'resuming']),
        ),
      )
      .orderBy(desc(agentHumanInterventions.createdAt))
      .limit(1);

    if (
      activeIntervention?.status === 'pending' &&
      (status === 'PAUSED' || status === 'RUNNING')
    ) {
      status = 'WAITING_HUMAN';
    }

    await projectStatus(this.db, run, status);
    run.engineStatus = status;
    const rawTasks = Array.isArray(execution.tasks)
      ? (execution.tasks as Array<Record<string, unknown>>)
      : [];

    return {
      ...(definition ?? (await this.definitionFor(run))),
      runId: run.id,
      workflowId: run.workflowId,
      workflowName,
      workflowVersion: run.workflowVersion,
      kind: run.kind,
      testNodeId: run.testNodeId,
      source: run.source,
      triggerId: run.triggerId,
      conductorWorkflowId: run.conductorWorkflowId,
      status,
      input: run.input,
      businessIdentifier: run.businessIdentifier,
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
      pendingIntervention: activeIntervention
        ? {
            id: activeIntervention.id,
            nodeId: activeIntervention.nodeId,
            agentCode: activeIntervention.agentCode,
            conversationId: activeIntervention.conversationId,
            round: activeIntervention.round,
            question: activeIntervention.question,
            options: activeIntervention.options ?? [],
            allowCustomInput: activeIntervention.allowCustomInput,
            inputPlaceholder: activeIntervention.inputPlaceholder ?? null,
            status: activeIntervention.status,
            createdAt: activeIntervention.createdAt.toISOString(),
          }
        : null,
    };
  }
}

export const versionJoin = and(
  eq(workflowRuns.kind, 'production'),
  eq(workflowRuns.workflowId, workflowVersions.workflowId),
  eq(workflowRuns.workflowVersion, workflowVersions.version),
);

export function definitionFromRow({
  run,
  snapshot,
  versionLabel,
}: {
  run: typeof workflowRuns.$inferSelect;
  snapshot: typeof workflowVersions.$inferSelect.snapshot | null;
  versionLabel: string | null;
}) {
  const definition = run.kind === 'test' ? run.definitionSnapshot : snapshot;
  return {
    versionLabel: run.kind === 'production' ? versionLabel : null,
    definitionSnapshot: definition
      ? { canvas: definition.canvas, business: definition.business }
      : null,
  };
}
