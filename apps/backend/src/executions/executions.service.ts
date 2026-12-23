import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  businessConfigSchema,
  compileWorkflowDraft,
  conductorWorkflowDefSchema,
  editorCanvasDocumentSchema,
  jsonValueSchema,
  toConductorWorkflowName,
  validateStartInput,
  type EditorCanvasDocument,
  type JsonValue,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { workflowRuns } from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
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
}

export interface RunView {
  runId: string;
  workflowId: string;
  workflowVersion: number;
  kind: 'production' | 'test';
  testNodeId: string | null;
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

@Injectable()
export class ExecutionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    private readonly workflows: WorkflowsService,
  ) {}

  async startRun(
    workflowId: string,
    body: unknown,
  ): Promise<{
    runId: string;
    workflowId: string;
    workflowVersion: number;
    conductorWorkflowId: string;
  }> {
    const parsed = startRunSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_RUN_REQUEST',
        message: '运行输入必须是 JSON 对象',
      });
    }

    const workflow = await this.workflows.requireRow(workflowId);
    if (workflow.publishedVersion === null || !workflow.publishedSnapshot) {
      throw new BadRequestException({
        code: 'WORKFLOW_NOT_PUBLISHED',
        message: '工作流尚未发布，正式运行固定使用已发布版本',
      });
    }
    const snapshot = workflow.publishedSnapshot;
    const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
    if (!startNode) {
      throw new BadRequestException({
        code: 'INVALID_PUBLISHED_SNAPSHOT',
        message: '已发布快照缺少 Start 节点',
      });
    }
    const startConfig = snapshot.business.nodes[startNode.id];
    if (!startConfig || startConfig.kind !== 'start') {
      throw new BadRequestException({
        code: 'INVALID_PUBLISHED_SNAPSHOT',
        message: '已发布快照缺少 Start 输入定义',
      });
    }

    const validation = validateStartInput(parsed.data.input, startConfig.inputSchema);
    if (!validation.ok) {
      throw new BadRequestException({
        code: 'INVALID_START_INPUT',
        message: validation.message,
      });
    }

    let conductorWorkflowId: string;
    try {
      conductorWorkflowId = await this.conductor.startWorkflow(
        toConductorWorkflowName(workflow.id),
        workflow.publishedVersion,
        validation.value,
      );
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_START_FAILED',
          message: `启动 Conductor 工作流失败: ${error.message}`,
        });
      }
      throw error;
    }

    const [run] = await this.db
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        workflowVersion: workflow.publishedVersion,
        conductorWorkflowId,
        input: validation.value,
      })
      .returning();

    return {
      runId: run.id,
      workflowId: workflow.id,
      workflowVersion: run.workflowVersion,
      conductorWorkflowId: run.conductorWorkflowId,
    };
  }

  /**
   * 草稿测试运行：使用当前草稿（或传入的未保存编辑态）编译独立测试快照，
   * 注册到独立的 Conductor 测试定义名下执行，不改动正式发布版本；
   * 传入 nodeId 时仅截取该节点及其上游依赖并追加测试 End。
   */
  async startDraftTestRun(
    workflowId: string,
    body: unknown,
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

    const workflow = await this.workflows.requireRow(workflowId);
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
      for (const taskDef of compiled.taskDefs) {
        await this.conductor.ensureTaskDef(taskDef);
      }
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
   * 通过 Conductor 原生任务回写推进流程，不伪造人工处理结果。
   */
  async completeHumanTask(
    runId: string,
    taskId: string,
    body: unknown,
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
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    if (!run) {
      throw new NotFoundException('运行不存在');
    }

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
    const workflowInstanceId =
      typeof task.workflowInstanceId === 'string'
        ? task.workflowInstanceId
        : run.conductorWorkflowId;
    try {
      await this.conductor.updateTask({
        workflowInstanceId,
        taskId,
        status: 'COMPLETED',
        outputData: parsed.data.output,
        workerId: 'workbench-human-api',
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
    return this.getRun(runId);
  }

  async getRun(runId: string): Promise<RunView> {
    const parsedId = runIdSchema.safeParse(runId);
    if (!parsedId.success) {
      throw new BadRequestException('无效的运行 ID');
    }
    const [run] = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.id, parsedId.data))
      .limit(1);
    if (!run) {
      throw new NotFoundException(`运行记录不存在: ${runId}`);
    }
    return this.buildRunView(run);
  }

  /** 工作流运行记录列表（按创建时间倒序，状态与任务详情实时读取 Conductor） */
  async listRuns(workflowId: string): Promise<RunView[]> {
    const workflow = await this.workflows.requireRow(workflowId);
    const runs = await this.db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, workflow.id))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(20);
    return Promise.all(runs.map((run) => this.buildRunView(run)));
  }

  private async buildRunView(run: typeof workflowRuns.$inferSelect): Promise<RunView> {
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
      workflowVersion: run.workflowVersion,
      kind: run.kind,
      testNodeId: run.testNodeId,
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
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
