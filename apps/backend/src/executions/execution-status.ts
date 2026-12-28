import {
  and,
  eq,
  gt,
  inArray,
  isNull,
  notInArray,
  or,
  type SQL,
} from 'drizzle-orm';
import type { Database } from '../common/database/database.module.js';
import {
  agentHumanInterventions,
  triggerRecords,
  workflowRuns,
  workflows,
} from '../common/database/schema.js';
import type { ConductorAdapter } from '../integrations/conductor/conductor.adapter.js';
import { mapWithConcurrency } from './execution-types.js';

export const failedStatuses = ['FAILED', 'TIMED_OUT'];
export const cancelledStatuses = ['TERMINATED', 'CANCELLED', 'CANCELED'];
export const terminalStatuses = [
  'COMPLETED',
  ...failedStatuses,
  ...cancelledStatuses,
];

type StatusRow = Pick<
  typeof workflowRuns.$inferSelect,
  'id' | 'conductorWorkflowId' | 'engineStatus' | 'statusRevision'
>;

const unresolved = or(
  isNull(workflowRuns.engineStatus),
  notInArray(workflowRuns.engineStatus, terminalStatuses),
);

export function readStatus(execution: Record<string, unknown>): string {
  const { status } = execution;
  return typeof status === 'string' && status.length > 0 && status.length <= 32
    ? status
    : 'UNKNOWN';
}

// 查询结果只能更新发起查询时的投影，避免旧请求覆盖重试后的状态。
export async function projectStatus(
  db: Database,
  run: StatusRow,
  status: string,
) {
  if (status === run.engineStatus) return;
  await db
    .update(workflowRuns)
    .set({ engineStatus: status })
    .where(
      and(
        eq(workflowRuns.id, run.id),
        eq(workflowRuns.statusRevision, run.statusRevision),
        run.engineStatus === null
          ? isNull(workflowRuns.engineStatus)
          : eq(workflowRuns.engineStatus, run.engineStatus),
      ),
    );
}

/** 只同步筛选范围中未确认终态的记录。按主键游标前进，避免刷新后集合缩小导致跳页。 */
export async function refreshStatuses(
  db: Database,
  conductor: ConductorAdapter,
  scope?: SQL,
) {
  let after: string | undefined;
  const batchSize = 100;
  for (;;) {
    const rows: StatusRow[] = await db
      .select({
        id: workflowRuns.id,
        conductorWorkflowId: workflowRuns.conductorWorkflowId,
        engineStatus: workflowRuns.engineStatus,
        statusRevision: workflowRuns.statusRevision,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId))
      .where(
        and(scope, unresolved, after ? gt(workflowRuns.id, after) : undefined),
      )
      .orderBy(workflowRuns.id)
      .limit(batchSize);
    await mapWithConcurrency(rows, 8, async (run) => {
      let status: string;
      try {
        status = readStatus(
          await conductor.getWorkflowExecution(run.conductorWorkflowId, false),
        );
      } catch {
        // 查询失败是未知状态，不能视作已完成或不存在。
        status = 'UNKNOWN';
      }
      if (status === 'PAUSED' || status === 'RUNNING') {
        const [pending] = await db
          .select({ id: agentHumanInterventions.id })
          .from(agentHumanInterventions)
          .where(
            and(
              eq(agentHumanInterventions.runId, run.id),
              eq(agentHumanInterventions.status, 'pending'),
            ),
          )
          .limit(1);
        if (pending) {
          status = 'WAITING_HUMAN';
        }
      }
      await projectStatus(db, run, status);
    });
    if (rows.length < batchSize) return;
    after = rows[rows.length - 1].id;
  }
}

/** 调用方已锁定 workflows 行。先查受理凭据、再查 Run，回执原子提交时两者不会同时缺失。 */
export async function hasOutstandingProductionRun(
  db: Database,
  workflowId: string,
  exceptRunId?: string,
) {
  const [reservation] = await db
    .select({ id: triggerRecords.id })
    .from(triggerRecords)
    .where(
      and(
        eq(triggerRecords.workflowId, workflowId),
        inArray(triggerRecords.status, ['pending', 'unknown']),
      ),
    )
    .limit(1);
  if (reservation) return true;
  const [active] = await db
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.workflowId, workflowId),
        eq(workflowRuns.kind, 'production'),
        exceptRunId ? notInArray(workflowRuns.id, [exceptRunId]) : undefined,
        unresolved,
      ),
    )
    .limit(1);
  return Boolean(active);
}
