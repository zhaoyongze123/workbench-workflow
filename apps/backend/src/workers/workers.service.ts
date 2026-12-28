import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  WORKBENCH_AGENT_TASK_NAME,
  WORKBENCH_SUPERVISOR_TASK_NAME,
  jsonValueSchema,
  schemaFieldSchema,
  validateValueAgainstSchema,
  type JsonValue,
  type SchemaField,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { workflowRunSessions, workflowRuns } from '../common/database/schema.js';
import { WorkflowNotificationsService } from '../executions/workflow-notifications.service.js';
import {
  ConductorAdapter,
  type ConductorPendingTask,
} from '../integrations/conductor/conductor.adapter.js';
import {
  WORKBENCH_PORT,
  type AgentCallerContext,
  type AgentExecutionResult,
  type WorkbenchPort,
} from '../integrations/workbench/workbench.port.js';
import {
  PlatformIntegrationError,
  classifyPlatformError,
} from '../integrations/workbench/platform-error.js';
import { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';

/**
 * Conductor Worker：
 * - workbench_agent：调用真实 Agent 并校验输出约定；
 * - workbench_supervisor：按 allowedAgents/maxSteps 受控调度真实 Agent，聚合最终输出。
 * 任何失败都如实回写 FAILED 与原因，不伪造成功。
 */
@Injectable()
export class WorkersService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkersService.name);
  private readonly workerId = `workbench-worker-${process.pid}`;
  private running = false;
  private loopPromises: Promise<void>[] = [];
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly conductor: ConductorAdapter,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Inject(DATABASE) private readonly db: Database,
    private readonly config: ConfigService,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
    @Optional() private readonly notifications?: WorkflowNotificationsService,
  ) {}

  private get concurrencyPerType(): number {
    const raw = Number(this.config.get<string>('WORKER_CONCURRENCY') ?? '8');
    return Number.isInteger(raw) && raw >= 1 ? Math.min(raw, 64) : 8;
  }

  onApplicationBootstrap(): void {
    const enabled = (this.config.get<string>('WORKER_ENABLED') ?? 'true') !== 'false';
    if (!enabled) {
      this.logger.log('WORKER_ENABLED=false，未启动 Conductor Worker');
      return;
    }
    this.running = true;
    const taskTypes = [WORKBENCH_AGENT_TASK_NAME, WORKBENCH_SUPERVISOR_TASK_NAME];
    this.loopPromises = taskTypes.map((taskType) => this.pollLoop(taskType));
    this.logger.log(
      `Conductor Worker 已启动 workerId=${this.workerId} concurrency=${this.concurrencyPerType} taskTypes=${taskTypes.join(',')}`,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    await Promise.allSettled(this.loopPromises);
    if (this.inFlight.size > 0) {
      this.logger.log(`等待 ${this.inFlight.size} 个进行中的 Worker 任务完成...`);
      await Promise.allSettled(Array.from(this.inFlight));
    }
  }

  private async pollLoop(taskType: string): Promise<void> {
    const maxConcurrency = this.concurrencyPerType;
    let activeCount = 0;
    let idleDelayMs = 150;

    while (this.running) {
      try {
        const available = maxConcurrency - activeCount;
        if (available <= 0) {
          await sleep(50);
          continue;
        }
        const tasks = await this.conductor.pollTasksBatch(
          taskType,
          this.workerId,
          available,
        );
        if (tasks.length === 0) {
          await sleep(idleDelayMs);
          idleDelayMs = Math.min(idleDelayMs * 2, 1000);
          continue;
        }
        idleDelayMs = 150;
        for (const task of tasks) {
          activeCount += 1;
          const job = this.handleTask(task, taskType)
            .catch((error) => {
              this.logger.error(
                `Worker[${taskType}] 任务未捕获异常 taskId=${task.taskId}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            })
            .finally(() => {
              activeCount -= 1;
              this.inFlight.delete(job);
            });
          this.inFlight.add(job);
        }
      } catch (error) {
        this.logger.error(
          `Worker[${taskType}] 轮询或处理异常: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        await sleep(1000);
      }
    }
  }

  private async handleTask(task: ConductorPendingTask, taskType: string): Promise<void> {
    if (taskType === WORKBENCH_SUPERVISOR_TASK_NAME) {
      await this.handleSupervisorTask(task);
      return;
    }
    await this.handleAgentTask(task);
  }

  private async handleAgentTask(task: ConductorPendingTask): Promise<void> {
    try {
      const inputData = task.inputData ?? {};
      const agentCode = typeof inputData.agentCode === 'string' ? inputData.agentCode : '';
      const instruction =
        typeof inputData.instruction === 'string' ? inputData.instruction : '';
      if (!agentCode || !instruction) {
        await this.failTask(task, '任务缺少 agentCode 或 instruction，无法调用 Agent');
        return;
      }
      const outputSchema = this.parseSchema(inputData.outputSchema);
      const inputs =
        inputData.inputs !== null &&
        typeof inputData.inputs === 'object' &&
        !Array.isArray(inputData.inputs)
          ? (inputData.inputs as Record<string, unknown>)
          : undefined;
      const rawUpstreamHandoff =
        inputData.upstreamHandoff !== null &&
        typeof inputData.upstreamHandoff === 'object' &&
        !Array.isArray(inputData.upstreamHandoff) &&
        Object.keys(inputData.upstreamHandoff as Record<string, unknown>).length > 0
          ? (inputData.upstreamHandoff as Record<string, unknown>)
          : undefined;
      const nodeId = (task.referenceTaskName ?? task.taskId).replace(/(__\d+)+$/, '');
      const session: 'isolated' | 'run' =
        inputData.session === 'run' ? 'run' : 'isolated';
      const existingSessionId =
        session === 'run'
          ? await this.loadRunSession(task.workflowInstanceId, nodeId, agentCode)
          : undefined;
      // 使用 Conductor 任务实例 taskId 保证同一任务重投幂等；断点续跑会生成新 taskId，不复用旧输出。
      const idempotencyKey = `${task.workflowInstanceId}:${task.taskId}`;

      this.logger.log(
        `开始执行任务 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} agentCode=${agentCode} session=${session}`,
      );
      const { outputData, sessionId } = await this.executeAgentOnce({
        agentCode,
        instruction,
        upstreamHandoff: rawUpstreamHandoff,
        inputs,
        outputSchema,
        session,
        sessionId: existingSessionId,
        idempotencyKey,
        conductorWorkflowId: task.workflowInstanceId,
        conductorTaskId: task.taskId,
        nodeId,
      });
      if (session === 'run' && sessionId) {
        await this.saveRunSession(task.workflowInstanceId, nodeId, agentCode, sessionId);
      }
      await this.conductor.updateTask({
        workflowInstanceId: task.workflowInstanceId,
        taskId: task.taskId,
        status: 'COMPLETED',
        outputData,
        workerId: this.workerId,
      });
      this.logger.log(`任务完成 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId}`);
    } catch (error) {
      await this.failTaskFromError(task, error);
    }
  }

  /**
   * Supervisor 受控调度：无 Conductor 原生对应，由 Worker 按 allowedAgents 顺序
   * 在 maxSteps 内真实调用 Agent；最后一步按 outputSchema 约束输出。
   * 输出包含最后一步字段以及 supervisor 元数据（步数、各步结果）。
   */
  private async handleSupervisorTask(task: ConductorPendingTask): Promise<void> {
    try {
      const inputData = task.inputData ?? {};
      const goal = typeof inputData.goal === 'string' ? inputData.goal.trim() : '';
      const allowedAgents = Array.isArray(inputData.allowedAgents)
        ? inputData.allowedAgents.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0,
          )
        : [];
      const rawMaxSteps =
        typeof inputData.maxSteps === 'number'
          ? inputData.maxSteps
          : Number(inputData.maxSteps);
      const maxSteps =
        Number.isInteger(rawMaxSteps) && rawMaxSteps >= 1
          ? Math.min(rawMaxSteps, 100)
          : 0;
      if (!goal || allowedAgents.length === 0 || maxSteps < 1) {
        await this.failTask(
          task,
          'Supervisor 任务缺少合法的 goal / allowedAgents / maxSteps',
        );
        return;
      }
      const outputSchema = this.parseSchema(inputData.outputSchema);

      const history: Array<{
        step: number;
        agentCode: string;
        output: Record<string, JsonValue>;
      }> = [];
      let lastOutput: Record<string, JsonValue> | null = null;
      for (let step = 1; step <= maxSteps; step += 1) {
        const agentCode = allowedAgents[(step - 1) % allowedAgents.length];
        // 大段目标与历史只通过指定输入传一次，保留步骤和执行者的对应关系。
        const isLast = step === maxSteps;
        const instruction = [
          '你是 Supervisor 受控调度中的执行 Agent。',
          '请按指定输入中的 goal 完成总体目标。',
          `当前步骤：第 ${step}/${maxSteps} 步（执行 Agent：${agentCode}）`,
          history.length
            ? `请按顺序参考指定输入中的 previousResults，对应执行者为：${history.map((item) => item.agentCode).join('、')}。`
            : '这是第一步，尚无前序结果。',
          isLast
            ? '这是最后一步，请综合前序结果完成目标并按要求输出。'
            : '请完成本步骤；如目标已达成，请在输出 JSON 中包含 "done": true。',
        ].join('\n');

        this.logger.log(
          `Supervisor step=${step}/${maxSteps} ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} agentCode=${agentCode}`,
        );
        const { outputData: stepOutput } = await this.executeAgentOnce({
          agentCode,
          instruction,
          inputs: {
            goal,
            step,
            maxSteps,
            previousResults: history.map((item) => item.output),
          },
          // 仅最后一步强制 outputSchema；若提前 done 则下方兜底校验
          outputSchema: isLast ? outputSchema : undefined,
          idempotencyKey: `${task.workflowInstanceId}:${task.taskId}:step:${step}`,
          conductorWorkflowId: task.workflowInstanceId,
          conductorTaskId: task.taskId,
          nodeId: (task.referenceTaskName ?? task.taskId).replace(/(__\d+)+$/, ''),
        });
        history.push({ step, agentCode, output: stepOutput });
        lastOutput = stepOutput;
        if (stepOutput.done === true) break;
      }

      const finalOutput: Record<string, JsonValue> = lastOutput ?? {};
      if (outputSchema && outputSchema.length > 0) {
        const issues = validateValueAgainstSchema(finalOutput, outputSchema);
        if (issues.length > 0) {
          throw new Error(
            `Supervisor 输出不满足输出约定: ${issues
              .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
              .join('; ')}`,
          );
        }
      }
      const outputData: Record<string, JsonValue> = {
        ...finalOutput,
        supervisor: {
          steps: history.length,
          results: history,
        },
      };
      await this.conductor.updateTask({
        workflowInstanceId: task.workflowInstanceId,
        taskId: task.taskId,
        status: 'COMPLETED',
        outputData,
        workerId: this.workerId,
      });
      this.logger.log(
        `Supervisor 任务完成 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} steps=${history.length}`,
      );
    } catch (error) {
      await this.failTaskFromError(task, error);
    }
  }

  private parseSchema(raw: unknown): SchemaField[] | undefined {
    if (raw === undefined || raw === null) return undefined;
    const parsed = z.array(schemaFieldSchema).safeParse(raw);
    if (!parsed.success) {
      throw new Error(
        `任务 outputSchema 不合法: ${parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    return parsed.data;
  }

  private async loadRunSession(
    conductorWorkflowId: string,
    nodeId: string,
    agentCode: string,
  ): Promise<string | undefined> {
    const [row] = await this.db
      .select({ sessionId: workflowRunSessions.sessionId })
      .from(workflowRunSessions)
      .where(
        and(
          eq(workflowRunSessions.conductorWorkflowId, conductorWorkflowId),
          eq(workflowRunSessions.nodeId, nodeId),
          eq(workflowRunSessions.agentCode, agentCode),
        ),
      )
      .limit(1);
    return row?.sessionId;
  }

  private async saveRunSession(
    conductorWorkflowId: string,
    nodeId: string,
    agentCode: string,
    sessionId: string,
  ): Promise<void> {
    await this.db
      .insert(workflowRunSessions)
      .values({
        conductorWorkflowId,
        nodeId,
        agentCode,
        sessionId,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          workflowRunSessions.conductorWorkflowId,
          workflowRunSessions.nodeId,
          workflowRunSessions.agentCode,
        ],
        set: {
          sessionId,
          updatedAt: new Date(),
        },
      });
  }

  private async executeAgentOnce(params: {
    agentCode: string;
    instruction: string;
    upstreamHandoff?: Record<string, unknown>;
    inputs?: Record<string, unknown>;
    outputSchema?: SchemaField[];
    session?: 'isolated' | 'run';
    sessionId?: string;
    idempotencyKey?: string;
    conductorWorkflowId?: string;
    conductorTaskId?: string;
    nodeId?: string;
  }): Promise<{ outputData: Record<string, JsonValue>; sessionId?: string }> {
    const grantState = params.conductorWorkflowId
      ? await this.delegations
          ?.resolveGrantStateForConductorWorkflow(params.conductorWorkflowId)
          .catch(() => ({ state: 'none' as const }))
      : { state: 'none' as const };

    if (
      grantState &&
      (grantState.state === 'revoked_or_invalid' ||
        grantState.state === 'required_missing')
    ) {
      void this.notifications
        ?.notifyDelegationRequired(
          grantState.workflowId,
          grantState.ownerUserId,
          grantState.reason,
        )
        .catch(() => {});
      throw new PlatformIntegrationError('AUTH_EXPIRED', grantState.reason);
    }

    const offlineGrantId =
      grantState?.state === 'active' ? grantState.grantId : null;
    const caller: AgentCallerContext | undefined = offlineGrantId
      ? { offlineGrantId }
      : undefined;

    try {
      const handle = await this.workbench.executeAgent(
        {
          agentId: params.agentCode,
          instruction: params.instruction,
          upstreamHandoff: params.upstreamHandoff,
          input: params.inputs,
          outputSchema: params.outputSchema,
          session: params.session,
          sessionId: params.sessionId,
          idempotencyKey: params.idempotencyKey,
          conductorWorkflowId: params.conductorWorkflowId,
          conductorTaskId: params.conductorTaskId,
          nodeId: params.nodeId,
        },
        caller,
      );
      const result = await this.waitForExecution(handle.executionId, caller);
      if (result.status !== 'succeeded') {
        throw new Error(result.error ?? `Agent 执行未成功，状态=${result.status}`);
      }
      const rawOutput = result.output;
      const outputData: Record<string, JsonValue> =
        rawOutput !== null && typeof rawOutput === 'object' && !Array.isArray(rawOutput)
          ? (JSON.parse(JSON.stringify(rawOutput)) as Record<string, JsonValue>)
          : { data: toJsonValue(rawOutput ?? null) };

      if (outputData._blocked === true) {
        const rawReason =
          typeof outputData._blockReason === 'string'
            ? outputData._blockReason.trim()
            : '';
        const blockReason =
          rawReason.slice(0, 500) ||
          '外部依赖或授权受阻，已在当前节点断点停机，请解除阻塞后从断点继续';
        throw new Error(`[EXECUTION_BLOCKED] ${blockReason}`);
      }

      if (params.outputSchema && params.outputSchema.length > 0) {
        const issues = validateValueAgainstSchema(outputData, params.outputSchema);
        if (issues.length > 0) {
          throw new Error(
            `Agent 输出不满足输出约定: ${issues
              .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
              .join('; ')}`,
          );
        }
      }
      return { outputData, sessionId: handle.sessionId };
    } catch (error) {
      if (offlineGrantId && this.isDelegationInvalidError(error)) {
        const msg =
          error instanceof Error ? error.message : '后台执行委托已失效或被撤销';
        await this.delegations
          ?.markGrantInvalid(offlineGrantId, msg)
          .catch(() => {});
        if (grantState?.state === 'active') {
          void this.notifications
            ?.notifyDelegationRequired(
              grantState.workflowId,
              grantState.ownerUserId,
              '工作流后台执行委托已失效或被撤销，请重新确认授权',
            )
            .catch(() => {});
        }
      }
      throw error;
    }
  }

  private isDelegationInvalidError(error: unknown): boolean {
    const classified = classifyPlatformError(error);
    if (classified?.code === 'AUTH_EXPIRED') return true;
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    return msg.includes('invalid_grant') || msg.includes('consent_required');
  }

  private async waitForExecution(
    executionId: string,
    caller?: AgentCallerContext,
  ): Promise<AgentExecutionResult> {
    const timeoutMs = this.getTaskTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    const delays = [150, 250, 400, 700, 1000];
    let attempt = 0;
    while (true) {
      const result = await this.workbench.getExecution(executionId, caller);
      if (result.status !== 'pending' && result.status !== 'running') {
        return result;
      }
      if (Date.now() > deadline) {
        throw new Error(`Agent 执行在 ${timeoutMs}ms 内未返回终态 (executionId=${executionId})`);
      }
      const delay = delays[Math.min(attempt, delays.length - 1)];
      attempt += 1;
      await sleep(delay);
    }
  }

  private getTaskTimeoutMs(): number {
    const raw = Number(this.config.get<string>('WORKER_TASK_TIMEOUT_MS') ?? '300000');
    return Number.isFinite(raw) && raw > 0 ? raw : 300000;
  }

  private async failTaskFromError(
    task: ConductorPendingTask,
    error: unknown,
  ): Promise<void> {
    const classified = classifyPlatformError(error);
    if (classified) {
      await this.failTask(
        task,
        `[${classified.code}] ${classified.message}`,
        classified.retryable ? 'FAILED' : 'FAILED_WITH_TERMINAL_ERROR',
      );
      return;
    }
    const rawReason = error instanceof Error ? error.message : String(error);
    await this.failTask(task, rawReason, 'FAILED_WITH_TERMINAL_ERROR');
  }

  private async failTask(
    task: ConductorPendingTask,
    reason: string,
    status: 'FAILED' | 'FAILED_WITH_TERMINAL_ERROR' = 'FAILED',
  ): Promise<void> {
    const truncated = reason.slice(0, 1000);
    this.logger.warn(
      `任务失败 ref=${task.referenceTaskName ?? '-'} taskId=${task.taskId} status=${status} reason=${truncated}`,
    );
    try {
      await this.conductor.updateTask({
        workflowInstanceId: task.workflowInstanceId,
        taskId: task.taskId,
        status,
        reasonForIncompletion: truncated,
        workerId: this.workerId,
      });
      if (status === 'FAILED_WITH_TERMINAL_ERROR' && this.notifications) {
        const [run] = await this.db
          .select({ id: workflowRuns.id })
          .from(workflowRuns)
          .where(eq(workflowRuns.conductorWorkflowId, task.workflowInstanceId))
          .limit(1);
        if (run) {
          void this.notifications.notifyRunFailedIfConfigured(run.id).catch(() => {});
        }
      }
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
