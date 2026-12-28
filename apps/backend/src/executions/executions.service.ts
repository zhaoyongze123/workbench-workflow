import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import { ExecutionAdmission } from './execution-admission.js';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  compileWorkflowDraft,
  conductorWorkflowDefSchema,
  validateStartInput,
  type JsonValue,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowRuns,
  workflows,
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
import { WorkflowNotificationsService } from './workflow-notifications.service.js';
import { resolveRunBusinessIdentifier } from './business-identifier.js';
import {
  buildNodeTestDraft,
  rerunSchema,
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
    @Optional() private readonly notifications?: WorkflowNotificationsService,
  ) {
    this.admission = new ExecutionAdmission(db, conductor);
  }

  private readonly admission: ExecutionAdmission;

  async startRun(
    workflowId: string,
    body: unknown,
    meta: StartRunMeta = {},
    currentUser?: WorkbenchUserIdentity,
  ) {
    const parsed = startRunSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new BadRequestException({
        code: 'INVALID_RUN_REQUEST',
        message: '运行输入或版本不合法',
      });
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    return this.admission.start(
      workflow,
      parsed.data.input,
      meta,
      parsed.data.expectedVersion,
    );
  }

  async startPinnedRun(
    workflowId: string,
    version: number,
    snapshot: NonNullable<typeof workflows.$inferSelect.publishedSnapshot>,
    input: Record<string, JsonValue>,
    meta: StartRunMeta = {},
  ) {
    const workflow = await this.workflows.requireRow(workflowId);
    return this.admission.start(workflow, input, meta, undefined, {
      version,
      snapshot,
    });
  }

  private recoveryTimer?: NodeJS.Timeout;
  private recovering = false;

  onModuleInit() {
    this.recoveryTimer = setInterval(() => {
      if (this.recovering) return;
      this.recovering = true;
      void this.reconcileStarts()
        .catch(() =>
          Logger.error(
            '启动回执核对失败，请检查数据库',
            ExecutionsService.name,
          ),
        )
        .then(() =>
          this.notifications?.dispatchPendingFailureNotifications().catch(() =>
            Logger.error(
              '失败站内信后台巡检异常',
              ExecutionsService.name,
            ),
          ),
        )
        .finally(() => {
          this.recovering = false;
        });
    }, 30000);
    this.recoveryTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.recoveryTimer);
  }

  reconcileStarts() {
    return this.admission.reconcile();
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
    const validation = validateStartInput(
      parsed.data.input,
      startConfig.inputSchema,
    );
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
        definitionSnapshot: { canvas, business },
        businessIdentifier: resolveRunBusinessIdentifier(
          canvas,
          business,
          validation.value,
        ),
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

  async getRunMeta(runId: string, currentUser?: WorkbenchUserIdentity) {
    return this.projection.getRunMeta(runId, currentUser);
  }

  async buildRunViewFromMeta(
    meta: Awaited<ReturnType<ExecutionProjectionService['getRunMeta']>>,
  ): Promise<RunView> {
    return this.projection.buildRunViewFromMeta(meta);
  }

  refreshProductionStatuses(from: Date, currentUser?: WorkbenchUserIdentity) {
    return this.projection.refreshProductionStatuses(from, currentUser);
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
    userContext?: GatewayUserContext | null,
  ): Promise<RunView> {
    const view = await this.control.cancelRun(
      runId,
      reason,
      currentUser,
      userContext,
    );
    void this.notifications
      ?.closeRunNotificationCards(runId, 'expired', '已手动终止')
      .catch(() => {});
    return view;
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
    const view = await this.control.retryFailedRun(runId, currentUser);
    void this.notifications
      ?.closeRunNotificationCards(runId, 'completed', '已手动重试')
      .catch(() => {});
    return view;
  }

  /** 重新执行：复用原运行输入创建一个新的真实 Run（固定当前发布版本） */
  async rerunRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
    body?: unknown,
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    conductorWorkflowId: string;
    source: WorkflowRunSource;
  }> {
    const row = await this.projection.requireRunRow(runId, currentUser);
    if (row.run.kind !== 'production') {
      throw new BadRequestException({
        code: 'TEST_RERUN_FORBIDDEN',
        message: '测试记录不能重新执行为正式流程，请在编辑器中重新测试',
      });
    }
    const parsed = rerunSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException('重新执行的版本参数不合法');
    // 未确认新版本的旧客户端只能重跑同版，输入始终来自原运行。
    return this.startRun(
      row.run.workflowId,
      {
        input: row.run.input,
        expectedVersion: parsed.data.expectedVersion ?? row.run.workflowVersion,
      },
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
