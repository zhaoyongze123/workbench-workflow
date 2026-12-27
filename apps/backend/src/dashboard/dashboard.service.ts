import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowCapabilities,
  workflowRuns,
  workflowTriggers,
  workflows,
} from '../common/database/schema.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import {
  cancelledStatuses,
  failedStatuses,
} from '../executions/execution-status.js';
import { ExecutionsService } from '../executions/executions.service.js';

export interface DashboardSummary {
  workflows: { total: number; published: number; enabled: number };
  runs: {
    total: number;
    last24h: number;
    windowStart: Date;
    production: number;
    test: number;
    recentWindowTotal: number;
    running: number;
    completed: number;
    failed: number;
    paused: number;
    cancelled: number;
    unknown: number;
  };
  humanTasks: { pending: number };
  triggers: { total: number; enabled: number };
  capabilities: { total: number; enabled: number };
  dailyRuns: Array<{
    date: string;
    count: number;
    production: number;
    test: number;
  }>;
  recentFailedRuns: Array<{
    runId: string;
    workflowId: string;
    workflowName: string | null;
    workflowVersion: number;
    versionLabel?: string | null;
    status: string;
    createdAt: Date;
    errorMessage: string | null;
  }>;
  recentRuns: Array<{
    runId: string;
    workflowId: string;
    workflowName: string | null;
    workflowVersion: number;
    kind: 'production' | 'test';
    source: string;
    status: string;
    createdAt: Date;
    startTime: number | null;
    endTime: number | null;
    taskCount: number;
    pendingHumanTasks: number;
  }>;
}

/**
 * Dashboard 聚合：使用数据库侧并行聚合统计 + 有界并发的最近运行投影，
 * 避免全表加载运行记录到内存，保持真实数据口径。
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly executions: ExecutionsService,
  ) {}

  async getSummary(
    currentUser?: WorkbenchUserIdentity,
  ): Promise<DashboardSummary> {
    const since24h = new Date(Date.now() - 24 * 3600 * 1000);
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setUTCHours(0, 0, 0, 0);
    thirtyDaysAgo.setUTCDate(thirtyDaysAgo.getUTCDate() - 29);
    const ownerFilter = currentUser
      ? eq(workflows.ownerUserId, currentUser.userId)
      : undefined;

    await this.executions.refreshProductionStatuses(since24h, currentUser);
    const window = and(
      ownerFilter,
      gte(workflowRuns.createdAt, since24h),
      eq(workflowRuns.kind, 'production'),
    );
    // 所有独立统计查询与最近运行投影并行执行，消除串行等待与全表内存加载
    const [
      [workflowStats],
      [triggerStats],
      [capabilityStats],
      [runStats],
      dailyRows,
      recentViews,
      statusRows,
    ] = await Promise.all([
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          published: sql<number>`count(*) filter (where ${workflows.publishedVersion} is not null)::int`,
          enabled: sql<number>`count(*) filter (where ${workflows.enabled} = true)::int`,
        })
        .from(workflows)
        .where(ownerFilter),
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          enabled: sql<number>`count(*) filter (where ${workflowTriggers.enabled} = true)::int`,
        })
        .from(workflowTriggers)
        .innerJoin(workflows, eq(workflowTriggers.workflowId, workflows.id))
        .where(ownerFilter),
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          enabled: sql<number>`count(*) filter (where ${workflowCapabilities.enabled} = true)::int`,
        })
        .from(workflowCapabilities)
        .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id))
        .where(ownerFilter),
      this.db
        .select({
          total: sql<number>`count(*)::int`,
          production: sql<number>`count(*) filter (where ${workflowRuns.kind} = 'production')::int`,
          test: sql<number>`count(*) filter (where ${workflowRuns.kind} = 'test')::int`,
        })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(ownerFilter),
      this.db
        .select({
          day: sql<string>`to_char(${workflowRuns.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`,
          count: sql<number>`count(*)::int`,
          production: sql<number>`count(*) filter (where ${workflowRuns.kind} = 'production')::int`,
          test: sql<number>`count(*) filter (where ${workflowRuns.kind} = 'test')::int`,
        })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(
          ownerFilter
            ? and(gte(workflowRuns.createdAt, thirtyDaysAgo), ownerFilter)
            : gte(workflowRuns.createdAt, thirtyDaysAgo),
        )
        .groupBy(
          sql`to_char(${workflowRuns.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`,
        ),
      this.executions.listRecentRunViews(100, currentUser),
      this.db
        .select({
          status: workflowRuns.engineStatus,
          count: sql<number>`count(*)::int`,
        })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(window)
        .groupBy(workflowRuns.engineStatus),
    ]);

    const counts = {
      running: 0,
      completed: 0,
      failed: 0,
      paused: 0,
      cancelled: 0,
      unknown: 0,
    };
    let last24h = 0;
    for (const row of statusRows) {
      const status = row.status ?? 'UNKNOWN';
      last24h += row.count;
      if (status === 'COMPLETED') counts.completed += row.count;
      else if (status === 'PAUSED') counts.paused += row.count;
      else if (failedStatuses.includes(status)) counts.failed += row.count;
      else if (cancelledStatuses.includes(status))
        counts.cancelled += row.count;
      else if (['RUNNING', 'SCHEDULED', 'PENDING'].includes(status))
        counts.running += row.count;
      else counts.unknown += row.count;
    }
    let pendingHumanTasks = 0;
    for (const view of recentViews) {
      for (const task of view.tasks) {
        if (
          task.taskType === 'HUMAN' &&
          (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED')
        ) {
          pendingHumanTasks += 1;
        }
      }
    }

    const statsByDate = new Map(
      dailyRows.map((row) => [
        row.day,
        {
          count: Number(row.count ?? 0),
          production: Number(row.production ?? 0),
          test: Number(row.test ?? 0),
        },
      ]),
    );
    const dailyRuns: Array<{
      date: string;
      count: number;
      production: number;
      test: number;
    }> = [];
    for (let offset = 0; offset < 30; offset += 1) {
      const day = new Date(thirtyDaysAgo.getTime() + offset * 24 * 3600 * 1000);
      const key = day.toISOString().slice(0, 10);
      const bucket = statsByDate.get(key);
      dailyRuns.push({
        date: key,
        count: bucket?.count ?? 0,
        production: bucket?.production ?? 0,
        test: bucket?.test ?? 0,
      });
    }

    const recentFailedRuns = (
      counts.failed
        ? (
            await this.executions.listRunsGlobal(
              {
                status: 'UNSUCCESSFUL',
                kind: 'production',
                from: since24h,
                limit: 5,
              },
              currentUser,
            )
          ).items
        : []
    ).map((view) => {
      const failedTask = view.tasks.find((task) => task.reasonForIncompletion);
      return {
        runId: view.runId,
        workflowId: view.workflowId,
        workflowName: view.workflowName,
        workflowVersion: view.workflowVersion,
        versionLabel: view.versionLabel,
        status: view.status,
        createdAt: view.createdAt,
        errorMessage:
          failedTask?.reasonForIncompletion ??
          view.reasonForIncompletion ??
          null,
      };
    });

    return {
      workflows: {
        total: Number(workflowStats?.total ?? 0),
        published: Number(workflowStats?.published ?? 0),
        enabled: Number(workflowStats?.enabled ?? 0),
      },
      runs: {
        total: Number(runStats?.total ?? 0),
        last24h,
        windowStart: since24h,
        production: Number(runStats?.production ?? 0),
        test: Number(runStats?.test ?? 0),
        recentWindowTotal: last24h,
        ...counts,
      },
      humanTasks: { pending: pendingHumanTasks },
      triggers: {
        total: Number(triggerStats?.total ?? 0),
        enabled: Number(triggerStats?.enabled ?? 0),
      },
      capabilities: {
        total: Number(capabilityStats?.total ?? 0),
        enabled: Number(capabilityStats?.enabled ?? 0),
      },
      dailyRuns,
      recentFailedRuns,
      recentRuns: recentViews.slice(0, 8).map((view) => {
        let viewPendingHumans = 0;
        for (const task of view.tasks) {
          if (
            task.taskType === 'HUMAN' &&
            (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED')
          ) {
            viewPendingHumans += 1;
          }
        }
        return {
          runId: view.runId,
          workflowId: view.workflowId,
          workflowName: view.workflowName,
          workflowVersion: view.workflowVersion,
          kind: view.kind,
          source: view.source,
          status: view.status,
          createdAt: view.createdAt,
          startTime: view.startTime,
          endTime: view.endTime,
          taskCount: view.tasks.length,
          pendingHumanTasks: viewPendingHumans,
        };
      }),
    };
  }
}
