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
  jsonValueSchema,
  toConductorWorkflowName,
  validateStartInput,
  type JsonValue,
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
