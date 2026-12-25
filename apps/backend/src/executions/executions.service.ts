import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  compileWorkflowDraft,
  conductorWorkflowDefSchema,
  toConductorWorkflowName,
  validateStartInput,
  type JsonValue,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  workflowRuns,
  workflows,
  type TriggerType,
  type WorkflowRunKind,
  type WorkflowRunSource,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { ExecutionControlService } from './execution-control.service.js';
import { ExecutionHumanTasksService } from './execution-human-tasks.service.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import {
  ACTIVE_RUN_STATUSES,
  buildNodeTestDraft,
  mapWithConcurrency,
  startRunSchema,
  testRunSchema,
  toTestWorkflowName,
  type HumanTaskView,
  type RunEventView,
  type RunListQuery,
  type RunListResult,
  type RunTaskView,
  type RunView,
  type StartRunMeta,
} from './execution-types.js';

export type {
  HumanTaskView,
  RunEventView,
  RunListQuery,
  RunListResult,
  RunTaskView,
  RunView,
  StartRunMeta,
};

@Injectable()
export class ExecutionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly workflows: WorkflowsService,
    private readonly projection: ExecutionProjectionService,
    private readonly humanTasks: ExecutionHumanTasksService,
    private readonly control: ExecutionControlService,
  ) {}

  /**
   * 启动正式运行：固定已发布版本，校验启停状态与输入，
   * 按工作流并发策略决定受理或拒绝，并将受理/拒绝结果写入触发记录。
   */
  async startRun(
    workflowId: string,
    body: unknown,
    meta: StartRunMeta = {},
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    conductorWorkflowId: string;
    source: WorkflowRunSource;
  }> {
    const source = meta.source ?? 'manual';
    const triggerId = meta.triggerId ?? null;
    const parsed = startRunSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_RUN_REQUEST',
        message: '运行输入必须是 JSON 对象',
      });
    }

    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const reject = async (
      code: string,
      message: string,
      input?: Record<string, JsonValue>,
    ): Promise<never> => {
      await this.recordTrigger(
        workflow.id,
        triggerId,
        source,
        'rejected',
        `${code}: ${message}`,
        input ?? null,
      );
      throw new BadRequestException({ code, message });
    };

    if (workflow.publishedVersion === null || !workflow.publishedSnapshot) {
      return reject(
        'WORKFLOW_NOT_PUBLISHED',
        '工作流尚未发布，正式运行固定使用已发布版本',
        parsed.data.input,
      );
    }
    if (!workflow.enabled) {
      return reject(
        'WORKFLOW_DISABLED',
        '工作流已停用，请先启用后再运行',
        parsed.data.input,
      );
    }
    const snapshot = workflow.publishedSnapshot;
    const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
    if (!startNode) {
      return reject('INVALID_PUBLISHED_SNAPSHOT', '已发布快照缺少 Start 节点');
    }
    const startConfig = snapshot.business.nodes[startNode.id];
    if (!startConfig || startConfig.kind !== 'start') {
      return reject(
        'INVALID_PUBLISHED_SNAPSHOT',
        '已发布快照缺少 Start 输入定义',
      );
    }

    const validation = validateStartInput(parsed.data.input, startConfig.inputSchema);
    if (!validation.ok) {
      return reject('INVALID_START_INPUT', validation.message, parsed.data.input);
    }

    // 并发拒绝策略：使用 PostgreSQL 咨询锁串行化同工作流的“活跃检查 + 启动 + 落库”，避免并发竞态
    const useRejectLock = workflow.concurrencyPolicy === 'reject';
    const lockKey = `workflow_start:${workflow.id}`;
    if (useRejectLock) {
      await this.db.execute(sql`SELECT pg_advisory_lock(hashtext(${lockKey}))`);
    }

    let conductorWorkflowId: string;
    let run: typeof workflowRuns.$inferSelect;
    try {
      if (useRejectLock && (await this.hasActiveProductionRun(workflow.id))) {
        return reject(
          'CONCURRENT_RUN_REJECTED',
          '工作流存在进行中的运行，当前并发策略为拒绝新运行',
          validation.value,
        );
      }

      try {
        conductorWorkflowId = await this.conductor.startWorkflow(
          toConductorWorkflowName(workflow.id),
          workflow.publishedVersion,
          validation.value,
        );
      } catch (error) {
        if (error instanceof ConductorRequestError) {
          await this.recordTrigger(
            workflow.id,
            triggerId,
            source,
            'rejected',
            `CONDUCTOR_START_FAILED: ${error.message}`,
            validation.value,
          );
          throw new BadGatewayException({
            code: 'CONDUCTOR_START_FAILED',
            message: `启动 Conductor 工作流失败: ${error.message}`,
          });
        }
        throw error;
      }

      [run] = await this.db
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          workflowVersion: workflow.publishedVersion,
          source,
          triggerId,
          conductorWorkflowId,
          input: validation.value,
        })
        .returning();
    } finally {
      if (useRejectLock) {
        await this.db.execute(sql`SELECT pg_advisory_unlock(hashtext(${lockKey}))`);
      }
    }

    await this.recordTrigger(
      workflow.id,
      triggerId,
      source,
      'accepted',
      null,
      validation.value,
      run.id,
    );

    return {
      runId: run.id,
      workflowId: workflow.id,
      workflowVersion: run.workflowVersion,
      conductorWorkflowId: run.conductorWorkflowId,
      source,
    };
  }

  /**
   * 以固定版本启动运行（用于能力开放调用）：能力开放锁定某个发布版本，
   * 即使工作流后续发布新版本，能力调用仍按开放时版本执行并记录版本号。
   */
  async startPinnedRun(
    workflowId: string,
    version: number,
    snapshot: NonNullable<typeof workflows.$inferSelect.publishedSnapshot>,
    input: Record<string, JsonValue>,
    meta: StartRunMeta = {},
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    conductorWorkflowId: string;
    source: WorkflowRunSource;
  }> {
    const source = meta.source ?? 'capability';
    const triggerId = meta.triggerId ?? null;
    const workflow = await this.workflows.requireRow(workflowId);
    const reject = async (code: string, message: string): Promise<never> => {
      await this.recordTrigger(
        workflow.id,
        triggerId,
        source,
        'rejected',
        `${code}: ${message}`,
        input,
      );
      throw new BadRequestException({ code, message });
    };
    if (!workflow.enabled) {
      return reject('WORKFLOW_DISABLED', '工作流已停用，能力暂不可调用');
    }
    const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
    const startConfig =
      startNode && startNode.kind === 'start'
        ? snapshot.business.nodes[startNode.id]
        : undefined;
    if (!startConfig || startConfig.kind !== 'start') {
      return reject('INVALID_PUBLISHED_SNAPSHOT', '能力快照缺少 Start 输入定义');
    }
    const validation = validateStartInput(input, startConfig.inputSchema);
    if (!validation.ok) {
      return reject('INVALID_START_INPUT', validation.message);
    }
    let conductorWorkflowId: string;
    try {
      conductorWorkflowId = await this.conductor.startWorkflow(
        toConductorWorkflowName(workflow.id),
        version,
        validation.value,
      );
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        await this.recordTrigger(
          workflow.id,
          triggerId,
          source,
          'rejected',
          `CONDUCTOR_START_FAILED: ${error.message}`,
          validation.value,
        );
        throw new BadGatewayException({
          code: 'CONDUCTOR_START_FAILED',
          message: `启动能力对应流程失败: ${error.message}`,
        });
      }
      throw error;
    }
    const [run] = await this.db
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        workflowVersion: version,
        source,
        triggerId,
        conductorWorkflowId,
        input: validation.value,
      })
      .returning();
    await this.recordTrigger(
      workflow.id,
      triggerId,
      source,
      'accepted',
      null,
      validation.value,
      run.id,
    );
    return {
      runId: run.id,
      workflowId: workflow.id,
      workflowVersion: run.workflowVersion,
      conductorWorkflowId: run.conductorWorkflowId,
      source,
    };
  }

  /** 写入触发记录；记录失败不阻断主流程，但会输出告警便于排查 */
  private async recordTrigger(
    workflowId: string,
    triggerId: string | null,
    source: WorkflowRunSource,
    status: 'accepted' | 'rejected',
    reason: string | null,
    input: Record<string, JsonValue> | null,
    runId: string | null = null,
  ): Promise<void> {
    try {
      await this.db.insert(triggerRecords).values({
        workflowId,
        triggerId,
        runId,
        source,
        status,
        reason: reason ? reason.slice(0, 1000) : null,
        input,
      });
    } catch {
      // 触发记录为审计辅助，不因记录失败影响运行主链路
    }
  }

  /** 判断工作流是否存在进行中的正式运行（实时读取 Conductor 状态） */
  private async hasActiveProductionRun(workflowId: string): Promise<boolean> {
    const rows = await this.db
      .select({ conductorWorkflowId: workflowRuns.conductorWorkflowId })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.workflowId, workflowId),
          eq(workflowRuns.kind, 'production'),
        ),
      )
      .orderBy(desc(workflowRuns.createdAt))
      .limit(10);
    if (rows.length === 0) return false;
    const statuses = await mapWithConcurrency(rows, 5, async (row) => {
      try {
        const execution = await this.conductor.getWorkflowExecution(
          row.conductorWorkflowId,
        );
        return typeof execution.status === 'string'
          ? execution.status
          : 'UNKNOWN';
      } catch (error) {
        if (
          error instanceof ConductorRequestError &&
          (error.status === 404 || error.status === 500)
        ) {
          return 'NOT_FOUND';
        }
        throw error;
      }
    });
    return statuses.some((status) => ACTIVE_RUN_STATUSES.has(status));
  }

  /**
   * 草稿测试运行：使用当前草稿（或传入的未保存编辑态）编译独立测试快照，
   * 注册到独立的 Conductor 测试定义名下执行，不改动正式发布版本；
   * 传入 nodeId 时仅截取该节点及其上游依赖并追加测试 End。
   */
  async startDraftTestRun(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    kind: 'test';
    testNodeId: string | null;
    conductorWorkflowId: string;
  }> {
    const parsed = testRunSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TEST_REQUEST',
        message: '测试运行请求不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    if (
      (parsed.data.canvas && !parsed.data.business) ||
      (!parsed.data.canvas && parsed.data.business)
    ) {
      throw new BadRequestException({
        code: 'INVALID_TEST_REQUEST',
        message: '传入草稿测试时 canvas 与 business 必须同时提供',
      });
    }

    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    let canvas = parsed.data.canvas ?? workflow.canvas;
    let business = parsed.data.business ?? workflow.businessConfig;
    const testNodeId = parsed.data.nodeId ?? null;

    if (testNodeId) {
      const clipped = buildNodeTestDraft(canvas, business, testNodeId);
      canvas = clipped.canvas;
      business = clipped.business;
    }

    const startNode = canvas.nodes.find((node) => node.kind === 'start');
    if (!startNode) {
      throw new BadRequestException({
        code: 'INVALID_TEST_DRAFT',
        message: '测试草稿缺少 Start 节点',
      });
    }
    const startConfig = business.nodes[startNode.id];
    if (!startConfig || startConfig.kind !== 'start') {
      throw new BadRequestException({
        code: 'INVALID_TEST_DRAFT',
        message: '测试草稿缺少 Start 输入定义',
      });
    }
    const validation = validateStartInput(parsed.data.input, startConfig.inputSchema);
    if (!validation.ok) {
      throw new BadRequestException({
        code: 'INVALID_START_INPUT',
        message: validation.message,
      });
    }

    const testName = toTestWorkflowName(workflow.id);
    let testVersion = 1;
    try {
      const latestVersion =
        await this.conductor.getWorkflowDefinitionVersion(testName);
      testVersion = (latestVersion ?? 0) + 1;
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_QUERY_FAILED',
          message: `查询测试定义版本失败: ${error.message}`,
        });
      }
      throw error;
    }

    let workflowDef;
    try {
      const compiled = compileWorkflowDraft({
        workflowId: workflow.id,
        version: testVersion,
        canvas,
        business,
      });
      workflowDef = conductorWorkflowDefSchema.parse({
        ...compiled.workflowDef,
        name: testName,
      });
      await Promise.all(
        compiled.taskDefs.map((taskDef) =>
          this.conductor.ensureTaskDef(taskDef),
        ),
      );
      await this.conductor.registerWorkflow(workflowDef);
    } catch (error) {
      if (error instanceof CompileValidationError) {
        throw new BadRequestException({
          code: error.code,
          message: error.message,
          issues: error.issues,
        });
      }
      if (error instanceof UnsupportedCompileFeatureError) {
        throw new BadRequestException({
          code: error.code,
          message: error.message,
          nodeId: error.nodeId,
          nodeKind: error.nodeKind,
        });
      }
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_REGISTER_FAILED',
          message: `注册测试定义失败: ${error.message}`,
        });
      }
      throw error;
    }

    let conductorWorkflowId: string;
    try {
      conductorWorkflowId = await this.conductor.startWorkflow(
        testName,
        testVersion,
        validation.value,
      );
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_START_FAILED',
          message: `启动测试工作流失败: ${error.message}`,
        });
      }
      throw error;
    }

    const [run] = await this.db
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        workflowVersion: testVersion,
        kind: 'test',
        testNodeId,
        conductorWorkflowId,
        input: validation.value,
      })
      .returning();

    return {
      runId: run.id,
      workflowId: workflow.id,
      workflowVersion: run.workflowVersion,
      kind: 'test',
      testNodeId: run.testNodeId,
      conductorWorkflowId: run.conductorWorkflowId,
    };
  }
  async completeHumanTask(
    runId: string,
    taskId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.humanTasks.completeHumanTask(runId, taskId, body, currentUser);
  }

  async getRunMeta(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
  }> {
    return this.projection.getRunMeta(runId, currentUser);
  }

  async buildRunViewFromMeta(meta: {
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
  }): Promise<RunView> {
    return this.projection.buildRunViewFromMeta(meta);
  }

  async getRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.projection.getRun(runId, currentUser);
  }

  async listRuns(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView[]> {
    return this.projection.listRuns(workflowId, currentUser);
  }

  async listRunsGlobal(
    query: RunListQuery,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunListResult> {
    return this.projection.listRunsGlobal(query, currentUser);
  }

  async listRecentRunViews(
    limit = 80,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView[]> {
    return this.projection.listRecentRunViews(limit, currentUser);
  }

  async cancelRun(
    runId: string,
    reason?: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.control.cancelRun(runId, reason, currentUser);
  }

  async pauseRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.control.pauseRun(runId, currentUser);
  }

  async resumeRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.control.resumeRun(runId, currentUser);
  }

  async retryFailedRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    return this.control.retryFailedRun(runId, currentUser);
  }

  /** 重新执行：复用原运行输入创建一个新的真实 Run（固定当前发布版本） */
  async rerunRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    conductorWorkflowId: string;
    source: WorkflowRunSource;
  }> {
    const row = await this.projection.requireRunRow(runId, currentUser);
    return this.startRun(
      row.run.workflowId,
      { input: row.run.input },
      { source: 'rerun' },
      currentUser,
    );
  }

  async getRunEvents(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunEventView[]> {
    return this.control.getRunEvents(runId, currentUser);
  }

  async listHumanTasks(
    params: {
      status?: 'pending' | 'all';
      limit?: number;
    } = {},
    currentUser?: WorkbenchUserIdentity,
  ): Promise<HumanTaskView[]> {
    return this.humanTasks.listHumanTasks(params, currentUser);
  }
}
