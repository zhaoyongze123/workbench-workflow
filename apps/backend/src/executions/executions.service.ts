import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  businessConfigSchema,
  compileWorkflowDraft,
  conductorWorkflowDefSchema,
  editorCanvasDocumentSchema,
  jsonValueSchema,
  schemaFieldSchema,
  toConductorWorkflowName,
  validateStartInput,
  validateValueAgainstSchema,
  type EditorCanvasDocument,
  type JsonValue,
  type SchemaField,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  agentExecutions,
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
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

const runIdSchema = z.string().uuid();

const startRunSchema = z
  .object({
    input: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

const completeHumanTaskSchema = z
  .object({
    output: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

const testRunSchema = z
  .object({
    input: z.record(z.string(), jsonValueSchema).default({}),
    /** 指定后仅测试该节点及其上游依赖；不传则测试整个草稿 */
    nodeId: z.string().min(1).optional(),
    canvas: editorCanvasDocumentSchema.optional(),
    business: businessConfigSchema.optional(),
  })
  .strict();

/** 草稿测试使用独立的 Conductor 定义名，绝不覆盖正式发布版本 */
function toTestWorkflowName(workflowId: string): string {
  return `ww_test_${workflowId}`;
}

export interface RunTaskView {
  taskId: string | null;
  referenceTaskName: string | null;
  taskType: string | null;
  taskDefName: string | null;
  status: string | null;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown> | null;
  reasonForIncompletion: string | null;
  iteration: number | null;
  startTime: number | null;
  endTime: number | null;
  scheduledTime: number | null;
  pollCount: number | null;
  retryCount: number | null;
  workerId: string | null;
  workflowInstanceId: string | null;
}

export interface RunView {
  runId: string;
  workflowId: string;
  workflowName: string | null;
  workflowVersion: number;
  kind: 'production' | 'test';
  testNodeId: string | null;
  source: WorkflowRunSource;
  triggerId: string | null;
  conductorWorkflowId: string;
  status: string;
  input: Record<string, JsonValue>;
  output: Record<string, JsonValue> | null;
  reasonForIncompletion: string | null;
  startTime: number | null;
  endTime: number | null;
  createdAt: Date;
  tasks: RunTaskView[];
}

export interface StartRunMeta {
  source?: WorkflowRunSource;
  triggerId?: string | null;
}

export interface RunListQuery {
  workflowId?: string;
  status?: string;
  kind?: WorkflowRunKind;
  source?: WorkflowRunSource;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

export interface RunListResult {
  items: RunView[];
  total: number;
  limit: number;
  offset: number;
}

export interface HumanTaskView {
  runId: string;
  workflowId: string;
  workflowName: string | null;
  runStatus: string;
  runKind: WorkflowRunKind;
  workflowVersion: number;
  taskId: string;
  referenceTaskName: string | null;
  nodeId: string | null;
  title: string;
  description: string;
  assigneeRoles: string[];
  outputSchema: SchemaField[];
  status: string;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown> | null;
  iteration: number | null;
  startTime: number | null;
  endTime: number | null;
  createdAt: Date;
}

export interface RunEventView {
  type:
    | 'workflow_started'
    | 'workflow_completed'
    | 'workflow_failed'
    | 'task_started'
    | 'task_completed'
    | 'task_failed';
  timestamp: number;
  taskId: string | null;
  taskName: string | null;
  taskType: string | null;
  message: string;
}

const ACTIVE_RUN_STATUSES = new Set([
  'RUNNING',
  'PAUSED',
  'SCHEDULED',
  'PENDING',
  'UNKNOWN',
]);

@Injectable()
export class ExecutionsService {
  private readonly logger = new Logger(ExecutionsService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly workflows: WorkflowsService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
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

  /**
   * 提交人工任务输出：校验任务确实属于该运行且为待处理 HUMAN 任务，
   * 执行服务端角色/人员权限校验与输出 Schema 校验，记录处理人审计并通过 Conductor 原生任务回写推进流程。
   */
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
    const row = await this.requireRunRow(runId);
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
    const taskType =
      typeof task.taskType === 'string' ? task.taskType : '';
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

    // 1. 服务端权限校验：
    // - 若任务配置了指定处理人或授权角色，仅允许命中者提交（不要求同时是工作流所有者）；
    // - 若未配置处理人/角色，仅允许工作流所有者提交，禁止其他登录用户越权提交。
    const taskInput = isRecord(task.inputData) ? task.inputData : {};
    const assigneeRoles = Array.isArray(taskInput.assigneeRoles)
      ? taskInput.assigneeRoles.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : [];
    const assigneeUsers = Array.isArray(taskInput.assigneeUsers)
      ? taskInput.assigneeUsers.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : [];
    if (currentUser && !isHumanTaskAuthorized(currentUser, row.ownerUserId, assigneeUsers, assigneeRoles)) {
      throw new ForbiddenException({
        code: 'HUMAN_TASK_UNAUTHORIZED',
        message: `当前用户（${currentUser.username}）无权处理该人工任务`,
      });
    }

    // 2. 服务端按节点声明的 outputSchema 严格校验提交内容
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

    // 3. 记录实际处理人审计信息并回写 Conductor
    const outputWithAudit: Record<string, JsonValue> = {
      ...parsed.data.output,
      _audit: {
        completedBy: currentUser?.userId ?? 'local-operator',
        completedByName: currentUser?.displayName ?? currentUser?.username ?? '本地操作人',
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
    return this.buildRunView(row.run, row.workflowName);
  }

  async getRunMeta(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    run: typeof workflowRuns.$inferSelect;
    workflowName: string | null;
  }> {
    return this.requireRunRow(runId, currentUser);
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

  /** 工作流运行记录列表（按创建时间倒序，状态与任务详情实时读取 Conductor） */
  async listRuns(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView[]> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const rows = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, workflow.id))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(20);
    return mapWithConcurrency(rows, 10, (run) =>
      this.buildRunView(run, workflow.name),
    );
  }

  /**
   * 全局运行列表：支持工作流/状态/类型/来源/时间筛选与分页。
   * 无状态筛选时直接在数据库分页并仅对当前页请求 Conductor；有状态筛选时以有界并发拉取候选后过滤。
   */
  async listRunsGlobal(
    query: RunListQuery = {},
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunListResult> {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const offset = Math.max(query.offset ?? 0, 0);
    const conditions = [];
    if (currentUser) {
      conditions.push(eq(workflows.ownerUserId, currentUser.userId));
    }
    if (query.workflowId) {
      if (!runIdSchema.safeParse(query.workflowId).success) {
        throw new BadRequestException('workflowId 不合法');
      }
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
      const [countRows, rows] = await Promise.all([
        this.db
          .select({ total: sql<number>`count(*)::int` })
          .from(workflowRuns)
          .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
          .where(whereClause),
        this.db
          .select({ run: workflowRuns, workflowName: workflows.name })
          .from(workflowRuns)
          .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
          .where(whereClause)
          .orderBy(desc(workflowRuns.createdAt))
          .limit(limit)
          .offset(offset),
      ]);
      const items = await mapWithConcurrency(rows, 12, (row) =>
        this.buildRunView(row.run, row.workflowName),
      );
      return {
        items,
        total: countRows[0]?.total ?? items.length,
        limit,
        offset,
      };
    }

    const rows = await this.db
      .select({ run: workflowRuns, workflowName: workflows.name })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(whereClause)
      .orderBy(desc(workflowRuns.createdAt))
      .limit(200);
    const views = await mapWithConcurrency(rows, 12, (row) =>
      this.buildRunView(row.run, row.workflowName),
    );
    const filtered = views.filter((view) => view.status === query.status);
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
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
    const row = await this.requireRunRow(runId, currentUser);
    return this.startRun(
      row.run.workflowId,
      { input: row.run.input },
      { source: 'rerun' },
      currentUser,
    );
  }

  /** 运行事件流：由 Conductor 真实任务起止时间与最终状态派生，不伪造事件 */
  async getRunEvents(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunEventView[]> {
    const run = await this.getRun(runId, currentUser);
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

  /**
   * 人工任务中心：从真实 Conductor 任务中提取 HUMAN 任务，
   * 按任务被指派人 / 角色（未配置时回退到工作流所有者）独立过滤，
   * 确保跨用户审核人能够看到并处理分配给自己的待办任务。
   */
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
        businessConfig: workflows.businessConfig,
        publishedSnapshot: workflows.publishedSnapshot,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(300);

    const viewsWithMeta = await mapWithConcurrency(runRows, 12, async (row) => ({
      view: await this.buildRunView(row.run, row.workflowName),
      ownerUserId: row.ownerUserId,
      businessConfig: row.businessConfig,
      publishedSnapshot: row.publishedSnapshot,
    }));

    const items: HumanTaskView[] = [];
    for (const { view: run, ownerUserId, businessConfig, publishedSnapshot } of viewsWithMeta) {
      const business = publishedSnapshot?.business ?? businessConfig;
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

  private async requireRunRow(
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

  private async runControlAction(
    runId: string,
    actionLabel: string,
    action: (conductorWorkflowId: string) => Promise<void>,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<RunView> {
    const row = await this.requireRunRow(runId, currentUser);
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
    return this.buildRunView(row.run, row.workflowName);
  }

  private async buildRunView(
    run: typeof workflowRuns.$inferSelect,
    workflowName: string | null = null,
  ): Promise<RunView> {
    let execution: Record<string, unknown>;
    try {
      execution = await this.conductor.getWorkflowExecution(run.conductorWorkflowId);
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
      startTime: typeof execution.startTime === 'number' ? execution.startTime : null,
      endTime: typeof execution.endTime === 'number' ? execution.endTime : null,
      createdAt: run.createdAt,
      tasks: rawTasks.map(mapTask),
    };
  }
}

/**
 * 截取目标节点及其全部上游依赖，生成可编译的测试草稿。
 * 若目标不是 End，自动追加一个无输出的测试 End 节点作为终点。
 */
function buildNodeTestDraft(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  targetNodeId: string,
): { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig } {
  const target = canvas.nodes.find((node) => node.id === targetNodeId);
  if (!target) {
    throw new BadRequestException({
      code: 'TEST_NODE_NOT_FOUND',
      message: `测试节点不存在: ${targetNodeId}`,
    });
  }
  if (target.kind === 'start') {
    throw new BadRequestException({
      code: 'START_NODE_NOT_TESTABLE',
      message: 'Start 节点无需单独测试，请测试后续节点或整个草稿',
    });
  }
  if (
    target.kind === 'parallel' ||
    target.kind === 'join' ||
    target.kind === 'loop'
  ) {
    throw new BadRequestException({
      code: 'CONTROL_NODE_NEEDS_FULL_TEST',
      message: `${target.kind} 节点依赖分支/循环体结构，请使用“测试整个草稿”`,
    });
  }

  const included = new Set<string>([targetNodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of canvas.edges) {
      if (included.has(edge.target) && !included.has(edge.source)) {
        included.add(edge.source);
        changed = true;
      }
    }
  }

  const start = canvas.nodes.find((node) => node.kind === 'start');
  if (!start || !included.has(start.id)) {
    throw new BadRequestException({
      code: 'TEST_NODE_NOT_CONNECTED',
      message: `节点 ${target.label}（${target.id}）未连接到 Start 节点，无法单独测试`,
    });
  }

  const nodes = canvas.nodes.filter((node) => included.has(node.id));
  const edges = canvas.edges.filter(
    (edge) => included.has(edge.source) && included.has(edge.target),
  );
  const businessNodes: WorkbenchBusinessConfig['nodes'] = {};
  for (const [nodeId, config] of Object.entries(business.nodes)) {
    if (included.has(nodeId)) businessNodes[nodeId] = config;
  }

  if (target.kind !== 'end') {
    // 合成节点 id 必须满足契约：字母开头、仅包含字母数字下划线
    let endId = 'test_end';
    let endSuffix = 2;
    while (included.has(endId) || business.nodes[endId]) {
      endId = `test_end_${endSuffix}`;
      endSuffix += 1;
    }
    nodes.push({
      id: endId,
      kind: 'end',
      label: '测试结束',
      position: { x: target.position.x + 260, y: target.position.y },
    });
    businessNodes[endId] = { kind: 'end', outputs: [] };
    const edgeIds = new Set(edges.map((edge) => edge.id));
    const addEdge = (sourceHandle?: string) => {
      let edgeId = `e_${target.id}_${sourceHandle ?? endId}`;
      let suffix = 2;
      while (edgeIds.has(edgeId)) {
        edgeId = `e_${target.id}_${sourceHandle ?? endId}_${suffix}`;
        suffix += 1;
      }
      edgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: target.id,
        target: endId,
        ...(sourceHandle ? { sourceHandle } : {}),
      });
    };

    if (target.kind === 'condition') {
      // 条件节点单测：所有分支直接汇入测试 End，仅验证条件选择链路
      const targetConfig = businessNodes[target.id];
      if (targetConfig?.kind !== 'condition') {
        throw new BadRequestException({
          code: 'INVALID_TEST_DRAFT',
          message: `条件节点 ${target.id} 缺少业务配置`,
        });
      }
      for (const branch of targetConfig.branches) {
        addEdge(branch.id);
      }
    } else {
      addEdge();
    }
  }

  return {
    canvas: { ...canvas, nodes, edges },
    business: { nodes: businessNodes },
  };
}

function mapTask(task: Record<string, unknown>): RunTaskView {
  return {
    taskId: typeof task.taskId === 'string' ? task.taskId : null,
    referenceTaskName:
      typeof task.referenceTaskName === 'string' ? task.referenceTaskName : null,
    taskType: typeof task.taskType === 'string' ? task.taskType : null,
    taskDefName:
      typeof task.taskDefName === 'string'
        ? task.taskDefName
        : typeof task.type === 'string'
          ? task.type
          : null,
    status: typeof task.status === 'string' ? task.status : null,
    inputData: isRecord(task.inputData) ? task.inputData : {},
    outputData: isRecord(task.outputData) ? task.outputData : null,
    reasonForIncompletion:
      typeof task.reasonForIncompletion === 'string'
        ? task.reasonForIncompletion
        : null,
    iteration: typeof task.iteration === 'number' ? task.iteration : null,
    startTime: typeof task.startTime === 'number' ? task.startTime : null,
    endTime: typeof task.endTime === 'number' ? task.endTime : null,
    scheduledTime:
      typeof task.scheduledTime === 'number' ? task.scheduledTime : null,
    pollCount: typeof task.pollCount === 'number' ? task.pollCount : null,
    retryCount: typeof task.retryCount === 'number' ? task.retryCount : null,
    workerId: typeof task.workerId === 'string' ? task.workerId : null,
    workflowInstanceId:
      typeof task.workflowInstanceId === 'string'
        ? task.workflowInstanceId
        : null,
  };
}

function isHumanTaskAuthorized(
  currentUser: WorkbenchUserIdentity,
  workflowOwnerUserId: string | null,
  assigneeUsers: string[],
  assigneeRoles: string[],
): boolean {
  if (assigneeUsers.length > 0 || assigneeRoles.length > 0) {
    const userMatched =
      assigneeUsers.includes(currentUser.userId) ||
      assigneeUsers.includes(currentUser.username);
    const roleMatched = currentUser.roles.some((role) =>
      assigneeRoles.includes(role),
    );
    return userMatched || roleMatched;
  }
  return workflowOwnerUserId === null || workflowOwnerUserId === currentUser.userId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await mapper(items[current], current);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
