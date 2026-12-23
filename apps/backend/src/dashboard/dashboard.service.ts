import { Inject, Injectable } from '@nestjs/common';
import { count, gte } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowCapabilities,
  workflowRuns,
  workflowShares,
  workflowTriggers,
  workflows,
} from '../common/database/schema.js';
import { ExecutionsService } from '../executions/executions.service.js';

export interface DashboardSummary {
  workflows: { total: number; published: number; enabled: number };
  runs: {
    total: number;
    last24h: number;
    production: number;
    test: number;
    recentWindowTotal: number;
    running: number;
    completed: number;
    failed: number;
    paused: number;
  };
  humanTasks: { pending: number };
  triggers: { total: number; enabled: number };
  capabilities: { total: number; enabled: number };
  shares: { total: number; active: number };
  dailyRuns: Array<{ date: string; count: number }>;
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
 * Dashboard 聚合：仅基于真实工作流、运行投影（实时读取 Conductor）与业务配置统计，
 * 不使用任何演示数据；最近运行状态统计基于最近窗口并明确返回窗口大小。
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly executions: ExecutionsService,
  ) {}

  async getSummary(): Promise<DashboardSummary> {
    const workflowRows = await this.db
      .select({
        enabled: workflows.enabled,
        publishedVersion: workflows.publishedVersion,
      })
      .from(workflows);
    const triggerRows = await this.db
      .select({ enabled: workflowTriggers.enabled })
      .from(workflowTriggers);
    const capabilityRows = await this.db
      .select({ enabled: workflowCapabilities.enabled })
      .from(workflowCapabilities);
    const shareRows = await this.db
      .select({ enabled: workflowShares.enabled })
      .from(workflowShares);

    const [runTotalRow] = await this.db
      .select({ value: count() })
      .from(workflowRuns);
    const [run24hRow] = await this.db
      .select({ value: count() })
      .from(workflowRuns)
      .where(gte(workflowRuns.createdAt, new Date(Date.now() - 24 * 3600 * 1000)));
    const productionRuns = await this.db
      .select({ kind: workflowRuns.kind })
      .from(workflowRuns);
    const productionCount = productionRuns.filter(
      (row) => row.kind === 'production',
    ).length;
    const testCount = productionRuns.filter((row) => row.kind === 'test').length;

    const recentViews = await this.executions.listRecentRunViews(100);
    let running = 0;
    let completed = 0;
    let failed = 0;
    let paused = 0;
    let pendingHumanTasks = 0;
    for (const view of recentViews) {
      if (view.status === 'COMPLETED') completed += 1;
      else if (view.status === 'PAUSED') paused += 1;
      else if (['FAILED', 'TERMINATED', 'TIMED_OUT', 'CANCELLED', 'CANCELED'].includes(view.status)) {
        failed += 1;
      } else if (['RUNNING', 'SCHEDULED', 'PENDING', 'UNKNOWN'].includes(view.status)) {
        running += 1;
      }
      pendingHumanTasks += view.tasks.filter(
        (task) =>
          task.taskType === 'HUMAN' &&
          (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED'),
      ).length;
    }

    // 最近 7 天运行创建量（真实数据库记录聚合）
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setUTCHours(0, 0, 0, 0);
    sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6);
    const recentCreatedRows = await this.db
      .select({ createdAt: workflowRuns.createdAt })
      .from(workflowRuns)
      .where(gte(workflowRuns.createdAt, sevenDaysAgo));
    const countByDate = new Map<string, number>();
    for (const row of recentCreatedRows) {
      const key = row.createdAt.toISOString().slice(0, 10);
      countByDate.set(key, (countByDate.get(key) ?? 0) + 1);
    }
    const dailyRuns: Array<{ date: string; count: number }> = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const day = new Date(sevenDaysAgo.getTime() + offset * 24 * 3600 * 1000);
      const key = day.toISOString().slice(0, 10);
      dailyRuns.push({ date: key, count: countByDate.get(key) ?? 0 });
    }

    return {
      workflows: {
        total: workflowRows.length,
        published: workflowRows.filter((row) => row.publishedVersion !== null)
          .length,
        enabled: workflowRows.filter((row) => row.enabled).length,
      },
      runs: {
        total: Number(runTotalRow?.value ?? 0),
        last24h: Number(run24hRow?.value ?? 0),
        production: productionCount,
        test: testCount,
        recentWindowTotal: recentViews.length,
        running,
        completed,
        failed,
        paused,
      },
      humanTasks: { pending: pendingHumanTasks },
      triggers: {
        total: triggerRows.length,
        enabled: triggerRows.filter((row) => row.enabled).length,
      },
      capabilities: {
        total: capabilityRows.length,
        enabled: capabilityRows.filter((row) => row.enabled).length,
      },
      shares: {
        total: shareRows.length,
        active: shareRows.filter((row) => row.enabled).length,
      },
      dailyRuns,
      recentRuns: recentViews.slice(0, 8).map((view) => ({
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
        pendingHumanTasks: view.tasks.filter(
          (task) =>
            task.taskType === 'HUMAN' &&
            (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED'),
        ).length,
      })),
    };
  }
}
