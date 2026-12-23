import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import {
  WORKBENCH_AGENT_TASK_NAME,
  jsonValueSchema,
  schemaFieldSchema,
  validateValueAgainstSchema,
  type JsonValue,
  type SchemaField,
} from '@workbench-workflow/contracts';
import {
  ConductorAdapter,
  type ConductorPendingTask,
} from '../integrations/conductor/conductor.adapter.js';
import {
  WORKBENCH_PORT,
  type AgentExecutionResult,
  type WorkbenchPort,
} from '../integrations/workbench/workbench.port.js';

/**
 * Conductor Worker：轮询 workbench_agent 任务，调用 WORKBENCH_PORT 执行真实 Agent，
 * 校验输出约定后回写任务结果。任何失败都如实回写 FAILED 与原因，不伪造成功。
 */
@Injectable()
export class WorkersService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkersService.name);
  private readonly workerId = `workbench-worker-${process.pid}`;
  private running = false;
  private loopPromise?: Promise<void>;

  constructor(
    private readonly conductor: ConductorAdapter,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    const enabled = (this.config.get<string>('WORKER_ENABLED') ?? 'true') !== 'false';
    if (!enabled) {
      this.logger.log('WORKER_ENABLED=false，未启动 Conductor Worker');
      return;
    }
    this.running = true;
    this.loopPromise = this.pollLoop();
    this.logger.log(
      `Conductor Worker 已启动 workerId=${this.workerId} taskType=${WORKBENCH_AGENT_TASK_NAME}`,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    await this.loopPromise;
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      try {
        const task = await this.conductor.pollTask(WORKBENCH_AGENT_TASK_NAME, this.workerId);
        if (!task) {
          await sleep(300);
          continue;
        }
        await this.handleTask(task);
      } catch (error) {
        this.logger.error(
          `Worker 轮询或处理异常: ${error instanceof Error ? error.message : String(error)}`,
        );
        await sleep(1000);
      }
    }
  }

  private async handleTask(task: ConductorPendingTask): Promise<void> {
    try {
      const inputData = task.inputData ?? {};
      const agentCode = typeof inputData.agentCode === 'string' ? inputData.agentCode : '';
      const instruction =
        typeof inputData.instruction === 'string' ? inputData.instruction : '';
      if (!agentCode || !instruction) {
        await this.failTask(task, '任务缺少 agentCode 或 instruction，无法调用 Agent');
        return;
      }

      let outputSchema: SchemaField[] | undefined;
      if (inputData.outputSchema !== undefined && inputData.outputSchema !== null) {
        const parsedSchema = z.array(schemaFieldSchema).safeParse(inputData.outputSchema);
        if (!parsedSchema.success) {
          await this.failTask(
            task,
            `任务 outputSchema 不合法: ${parsedSchema.error.issues
              .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
              .join('; ')}`,
          );
          return;
        }
        outputSchema = parsedSchema.data;
      }

      const inputs =
        inputData.inputs !== null &&
        typeof inputData.inputs === 'object' &&
        !Array.isArray(inputData.inputs)
          ? (inputData.inputs as Record<string, unknown>)
          : undefined;

      this.logger.log(
        `开始执行任务 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} agentCode=${agentCode}`,
      );
      const handle = await this.workbench.executeAgent({
        agentId: agentCode,
        instruction,
        input: inputs,
        outputSchema,
      });
      const result = await this.waitForExecution(handle.executionId);
      if (result.status !== 'succeeded') {
        await this.failTask(
          task,
          result.error ?? `Agent 执行未成功，状态=${result.status}`,
        );
        return;
      }

      const rawOutput = result.output;
      const outputData: Record<string, JsonValue> =
        rawOutput !== null && typeof rawOutput === 'object' && !Array.isArray(rawOutput)
          ? (JSON.parse(JSON.stringify(rawOutput)) as Record<string, JsonValue>)
          : { data: toJsonValue(rawOutput ?? null) };

      if (outputSchema && outputSchema.length > 0) {
        const issues = validateValueAgainstSchema(outputData, outputSchema);
        if (issues.length > 0) {
          await this.failTask(
            task,
            `Agent 输出不满足输出约定: ${issues
              .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
              .join('; ')}`,
          );
          return;
        }
      }

      await this.conductor.updateTask({
        workflowInstanceId: task.workflowInstanceId,
        taskId: task.taskId,
        status: 'COMPLETED',
        outputData,
        workerId: this.workerId,
      });
      this.logger.log(
        `任务完成 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} executionId=${handle.executionId}`,
      );
    } catch (error) {
      await this.failTask(
        task,
        `Worker 执行异常: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async waitForExecution(executionId: string): Promise<AgentExecutionResult> {
    const timeoutMs = this.getTaskTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const result = await this.workbench.getExecution(executionId);
      if (result.status !== 'pending' && result.status !== 'running') {
        return result;
      }
      if (Date.now() > deadline) {
        throw new Error(`Agent 执行在 ${timeoutMs}ms 内未返回终态 (executionId=${executionId})`);
      }
      await sleep(300);
    }
  }

  private getTaskTimeoutMs(): number {
    const raw = Number(this.config.get<string>('WORKER_TASK_TIMEOUT_MS') ?? '300000');
    return Number.isFinite(raw) && raw > 0 ? raw : 300000;
  }

  private async failTask(task: ConductorPendingTask, reason: string): Promise<void> {
    const truncated = reason.slice(0, 1000);
    this.logger.warn(
      `任务失败 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} reason=${truncated}`,
    );
    try {
      await this.conductor.updateTask({
        workflowInstanceId: task.workflowInstanceId,
        taskId: task.taskId,
        status: 'FAILED',
        reasonForIncompletion: truncated,
        workerId: this.workerId,
      });
    } catch (error) {
      this.logger.error(
        `回写 FAILED 任务结果失败 taskId=${task.taskId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function toJsonValue(value: unknown): JsonValue {
  return jsonValueSchema.parse(JSON.parse(JSON.stringify(value ?? null)));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
