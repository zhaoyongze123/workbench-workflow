import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  type MessageEvent,
} from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import { asc, eq } from 'drizzle-orm';
import { Observable } from 'rxjs';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { WorkflowArtifactsService } from '../artifacts/workflow-artifacts.service.js';
import {
  agentExecutions,
  type AgentExecutionUsageRecord,
} from '../common/database/schema.js';
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type AgentCallerContext,
  type AgentOutputDownload,
  type AgentRunOutputSummary,
  type AgentStreamEvent,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import type { RunTaskView } from './execution-types.js';

export interface AgentToolTraceSummary {
  toolCallId: string;
  toolKey: string;
  displayName?: string;
  actionKey?: string;
  status: 'running' | 'completed' | 'failed';
  durationMs?: number;
  resultSuccess?: boolean;
  resultImageCount?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface AgentSessionTurnView {
  turnIndex: number;
  taskId: string;
  referenceTaskName: string | null;
  remoteRunId: string | null;
  status: string;
  sourceLabel: string;
  inputMessage: string;
  answer: string | null;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown> | null;
  modelName: string | null;
  interactionRequired: boolean;
  usage: AgentExecutionUsageRecord | null;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
  toolTraces?: AgentToolTraceSummary[];
}

export interface AgentSessionView {
  runId: string;
  workflowId: string;
  activeTaskId: string;
  nodeId: string;
  agentCode: string;
  conversationId: string | null;
  hasLiveStream: boolean;
  turns: AgentSessionTurnView[];
}

function normalizeNodeId(refName: string | null): string {
  if (!refName) return '';
  return refName.replace(/(__\d+)+$/, '');
}

function extractInputMessage(
  execInputMessage: string | null | undefined,
  taskInput: Record<string, unknown>,
): string {
  const trimmedExec = execInputMessage?.trimStart() ?? '';
  if (trimmedExec.startsWith('[人工确认回复]')) {
    const lines = execInputMessage!
      .split('\n')
      .filter((line) => line.startsWith('- 选择方案：') || line.startsWith('- 补充说明'));
    if (lines.length > 0) {
      return lines.join('\n');
    }
    return execInputMessage!;
  }
  const instruction =
    typeof taskInput.instruction === 'string' ? taskInput.instruction.trim() : '';
  if (instruction && trimmedExec.startsWith('[节点任务指令]')) {
    return instruction;
  }
  if (execInputMessage?.trim()) return execInputMessage;
  if (instruction) {
    return instruction;
  }
  return '';
}

function extractAnswerText(
  execAnswer: string | null | undefined,
  outputData: Record<string, unknown> | null,
): string | null {
  if (execAnswer !== null && execAnswer !== undefined) return execAnswer;
  if (!outputData) return null;
  if (typeof outputData.answer === 'string') return outputData.answer;
  if (typeof outputData.result === 'string') return outputData.result;
  if (typeof outputData.text === 'string') return outputData.text;
  if (Object.keys(outputData).length > 0) {
    return JSON.stringify(outputData, null, 2);
  }
  return null;
}

/**
 * Agent 会话聚合与实时流代理服务：
 * - 结合 Conductor 任务与 agent_executions 持久化表，为指定任务构建多轮只读会话视图；
 * - 对接 Workbench A 通道真实 SSE 事件流并向前端代理转发。
 */
@Injectable()
export class ExecutionSessionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly projection: ExecutionProjectionService,
    @Optional()
    @Inject(WORKBENCH_PORT)
    private readonly workbench?: WorkbenchPort,
    @Optional()
    private readonly artifacts?: WorkflowArtifactsService,
  ) {}

  async getTaskSession(
    runId: string,
    taskId: string,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AgentSessionView> {
    const run = await this.projection.getRun(runId, currentUser);
    const targetTask = run.tasks.find((t) => t.taskId === taskId);
    if (!targetTask) {
      throw new NotFoundException(`运行 ${runId} 中不存在任务 ${taskId}`);
    }

    const execRows = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.conductorWorkflowId, run.conductorWorkflowId))
      .orderBy(asc(agentExecutions.createdAt));

    const targetExec = execRows.find((row) => row.conductorTaskId === taskId);
    const targetNodeId =
      targetExec?.nodeId || normalizeNodeId(targetTask.referenceTaskName);
    const conversationId = targetExec?.conversationId ?? null;
    const agentCode =
      targetExec?.agentCode ||
      (typeof targetTask.inputData.agentCode === 'string'
        ? targetTask.inputData.agentCode
        : '');

    // 同会话（conversationId）或同节点多轮循环下的全部任务
    const relatedTasks = this.collectRelatedTasks(
      run.tasks,
      execRows,
      targetTask,
      targetNodeId,
      conversationId,
    );

    const execsByTaskId = new Map<string, Array<typeof agentExecutions.$inferSelect>>();
    for (const row of execRows) {
      const list = execsByTaskId.get(row.conductorTaskId) ?? [];
      list.push(row);
      execsByTaskId.set(row.conductorTaskId, list);
    }

    const turns: AgentSessionTurnView[] = [];
    for (const task of relatedTasks) {
      const taskExecs = task.taskId ? (execsByTaskId.get(task.taskId) ?? []) : [];
      if (taskExecs.length <= 1) {
        const exec = taskExecs[0];
        turns.push({
          turnIndex: turns.length + 1,
          taskId: task.taskId ?? '',
          referenceTaskName: task.referenceTaskName,
          remoteRunId: exec?.remoteRunId ?? null,
          status: exec?.status ?? (task.status ?? 'UNKNOWN').toLowerCase(),
          sourceLabel: `工作流 · ${normalizeNodeId(task.referenceTaskName) || '上游节点'}`,
          inputMessage: extractInputMessage(exec?.inputMessage, task.inputData),
          answer: extractAnswerText(exec?.answer, task.outputData),
          inputData: task.inputData,
          outputData: task.outputData,
          modelName: exec?.modelName ?? null,
          interactionRequired: exec?.interactionRequired ?? false,
          usage: exec?.usage ?? null,
          error: exec?.lastError ?? task.reasonForIncompletion ?? null,
          startedAt: task.startTime,
          endedAt: task.endTime,
        });
        continue;
      }

      taskExecs.forEach((exec, subIdx) => {
        const isHumanFollowup = subIdx > 0;
        const isLastSub = subIdx === taskExecs.length - 1;
        turns.push({
          turnIndex: turns.length + 1,
          taskId: task.taskId ?? '',
          referenceTaskName: task.referenceTaskName,
          remoteRunId: exec.remoteRunId ?? null,
          status: exec.status,
          sourceLabel: isHumanFollowup
            ? '人工确认 · 同会话续跑'
            : `工作流 · ${normalizeNodeId(task.referenceTaskName) || '上游节点'}`,
          inputMessage: extractInputMessage(exec.inputMessage, task.inputData),
          answer: extractAnswerText(
            exec.answer,
            isLastSub ? task.outputData : null,
          ),
          inputData: task.inputData,
          outputData: isLastSub ? task.outputData : null,
          modelName: exec.modelName ?? null,
          interactionRequired: exec.interactionRequired,
          usage: exec.usage ?? null,
          error: exec.lastError ?? (isLastSub ? task.reasonForIncompletion : null),
          startedAt: exec.createdAt.getTime(),
          endedAt: exec.updatedAt.getTime(),
        });
      });
    }

    const caller: AgentCallerContext = {
      userContext,
      offlineGrantId: targetExec?.delegationGrantId ?? null,
    };

    if (conversationId && this.workbench?.listConversationTurns) {
      try {
        const page = await this.workbench.listConversationTurns(
          conversationId,
          { limit: 50 },
          caller,
        );
        const byRemoteRunId = new Map<string, AgentSessionTurnView>();
        for (const t of turns) {
          if (t.remoteRunId) byRemoteRunId.set(t.remoteRunId, t);
        }
        for (const item of page.items) {
          const matched = byRemoteRunId.get(item.runId);
          if (matched) {
            if (matched.answer === null && item.answer !== null) {
              matched.answer = item.answer;
            }
            continue;
          }
          turns.push({
            turnIndex: turns.length + 1,
            taskId: `platform-turn-${item.runId}`,
            referenceTaskName: null,
            remoteRunId: item.runId,
            status: item.status,
            sourceLabel: '平台会话历史',
            inputMessage: item.question,
            answer: item.answer,
            inputData: {},
            outputData: null,
            modelName: null,
            interactionRequired: false,
            usage: null,
            error: null,
            startedAt: null,
            endedAt: null,
          });
        }
      } catch {
        // 平台历史查询失败时降级保留本地会话记录
      }
    }

    if (this.workbench?.listExecutionEvents) {
      const targetTurns = this.pickRichEventTargets(turns, taskId);
      await Promise.all(
        targetTurns.map(async (turn) => {
          if (!turn.remoteRunId) return;
          const turnExec = execRows.find(
            (r) => r.remoteRunId === turn.remoteRunId,
          );
          const turnCaller: AgentCallerContext = {
            userContext,
            offlineGrantId:
              turnExec?.delegationGrantId ?? targetExec?.delegationGrantId ?? null,
          };
          try {
            const page = await this.workbench!.listExecutionEvents!(
              turn.remoteRunId,
              { includeRichEvents: true, limit: 200 },
              turnCaller,
            );
            const traces = foldToolTraces(page.items);
            if (traces.length > 0) {
              turn.toolTraces = traces;
            }
          } catch {
            // 详细事件查询失败时保持静默降级
          }
        }),
      );
    }

    return {
      runId: run.runId,
      workflowId: run.workflowId,
      activeTaskId: taskId,
      nodeId: targetNodeId,
      agentCode,
      conversationId,
      hasLiveStream: Boolean(
        targetExec?.remoteRunId && this.workbench?.streamExecutionEvents,
      ),
      turns,
    };
  }

  private pickRichEventTargets(
    turns: AgentSessionTurnView[],
    activeTaskId: string,
  ): AgentSessionTurnView[] {
    const selected: AgentSessionTurnView[] = [];
    const seen = new Set<string>();
    const activeTurn = turns.find((t) => t.taskId === activeTaskId);
    if (activeTurn?.remoteRunId) {
      selected.push(activeTurn);
      seen.add(activeTurn.remoteRunId);
    }
    for (let i = turns.length - 1; i >= 0 && selected.length < 3; i -= 1) {
      const t = turns[i];
      if (!t.remoteRunId || seen.has(t.remoteRunId)) continue;
      selected.push(t);
      seen.add(t.remoteRunId);
    }
    return selected;
  }

  async listTaskOutputs(
    runId: string,
    taskId: string,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<{
    items: AgentRunOutputSummary[];
    available: boolean;
    unavailableReason?: string;
  }> {
    const run = await this.projection.getRun(runId, currentUser);
    const targetTask = run.tasks.find((t) => t.taskId === taskId);
    if (!targetTask) {
      throw new NotFoundException(`运行 ${runId} 中不存在任务 ${taskId}`);
    }
    const [exec] = await this.db
      .select()
      .from(agentExecutions)
      .where(eq(agentExecutions.conductorTaskId, taskId))
      .limit(1);
    const localItems: AgentRunOutputSummary[] = [];
    if (this.artifacts) {
      const archived = await this.artifacts
        .listArtifactsForRun(runId, currentUser)
        .catch(() => ({ items: [] }));
      for (const item of archived.items) {
        if (item.sourceOutputId) continue;
        localItems.push({
          outputId: item.ref,
          name: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          createdAt: item.createdAt,
        });
      }
    }

    if (!this.workbench?.listExecutionOutputs) {
      if (localItems.length > 0) {
        return { items: localItems, available: true };
      }
      return {
        items: [],
        available: false,
        unavailableReason: '当前平台未开放执行产物查询能力',
      };
    }
    if (!exec?.remoteRunId) {
      if (localItems.length > 0) {
        return { items: localItems, available: true };
      }
      return {
        items: [],
        available: false,
        unavailableReason: '该任务尚未关联远端 Agent 执行记录，无法查询产物',
      };
    }
    try {
      const page = await this.workbench.listExecutionOutputs(
        exec.remoteRunId,
        { limit: 100 },
        { userContext, offlineGrantId: exec.delegationGrantId },
      );
      return { items: [...page.items, ...localItems], available: true };
    } catch (error) {
      if (error instanceof UnsupportedCapabilityError) {
        if (localItems.length > 0) {
          return { items: localItems, available: true };
        }
        return {
          items: [],
          available: false,
          unavailableReason: '当前平台未开放执行产物查询能力',
        };
      }
      if (localItems.length > 0) {
        return { items: localItems, available: true };
      }
      throw error;
    }
  }

  async downloadTaskOutput(
    runId: string,
    taskId: string,
    outputId: string,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AgentOutputDownload> {
    const { items } = await this.listTaskOutputs(
      runId,
      taskId,
      currentUser,
      userContext,
    );
    const matched = items.find((item) => item.outputId === outputId);
    if (!matched || !this.workbench?.downloadOutput) {
      throw new NotFoundException(
        `任务 ${taskId} 不存在产物 ${outputId} 或平台未开放下载`,
      );
    }
    const [exec] = await this.db
      .select({ delegationGrantId: agentExecutions.delegationGrantId })
      .from(agentExecutions)
      .where(eq(agentExecutions.conductorTaskId, taskId))
      .limit(1);
    return this.workbench.downloadOutput(outputId, undefined, {
      userContext,
      offlineGrantId: exec?.delegationGrantId,
    });
  }

  streamTaskSessionEvents(
    runId: string,
    taskId: string,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      const controller = new AbortController();
      let closed = false;

      const finish = (status: string) => {
        if (closed) return;
        subscriber.next({ type: 'done', data: { runId, taskId, status } });
        closed = true;
        subscriber.complete();
      };

      void (async () => {
        try {
          const session = await this.getTaskSession(runId, taskId, currentUser);
          if (closed) return;

          subscriber.next({ type: 'session_snapshot', data: session });

          const activeTurn = session.turns.find((t) => t.taskId === taskId);
          const isTerminal =
            activeTurn &&
            ['succeeded', 'completed', 'failed', 'cancelled'].includes(
              activeTurn.status.toLowerCase(),
            );

          if (
            !session.hasLiveStream ||
            !activeTurn?.remoteRunId ||
            isTerminal ||
            !this.workbench?.streamExecutionEvents
          ) {
            finish(activeTurn?.status ?? 'completed');
            return;
          }

          const [targetExec] = await this.db
            .select({ delegationGrantId: agentExecutions.delegationGrantId })
            .from(agentExecutions)
            .where(eq(agentExecutions.conductorTaskId, taskId))
            .limit(1);
          const caller = {
            userContext,
            offlineGrantId: targetExec?.delegationGrantId,
          };

          for await (const event of this.workbench.streamExecutionEvents(
            activeTurn.remoteRunId,
            controller.signal,
            caller,
            { includeRichEvents: true },
          )) {
            if (closed) break;
            subscriber.next({ type: 'agent_event', data: event });
            if (
              event.type === 'run.completed' ||
              event.type === 'run.failed' ||
              event.type === 'run.cancelled'
            ) {
              // 收到终态后按契约核对一次 resultUrl 最终 answer 与 usage
              await this.workbench
                .getExecution(activeTurn.remoteRunId, caller)
                .catch(() => null);
              const refreshed = await this.getTaskSession(
                runId,
                taskId,
                currentUser,
              ).catch(() => null);
              if (refreshed && !closed) {
                subscriber.next({ type: 'session_snapshot', data: refreshed });
              }
              finish(event.status);
              return;
            }
          }
          finish('completed');
        } catch (err) {
          if (!closed) {
            subscriber.next({
              type: 'stream_error',
              data: {
                message: err instanceof Error ? err.message : String(err),
              },
            });
            closed = true;
            subscriber.complete();
          }
        }
      })();

      return () => {
        closed = true;
        controller.abort();
      };
    });
  }

  private collectRelatedTasks(
    tasks: RunTaskView[],
    execRows: Array<typeof agentExecutions.$inferSelect>,
    targetTask: RunTaskView,
    targetNodeId: string,
    conversationId: string | null,
  ): RunTaskView[] {
    if (conversationId) {
      const sameConvTaskIds = new Set(
        execRows
          .filter((r) => r.conversationId === conversationId)
          .map((r) => r.conductorTaskId),
      );
      const matched = tasks.filter(
        (t) => t.taskId && sameConvTaskIds.has(t.taskId),
      );
      if (matched.length > 0) return matched;
    }

    if (targetNodeId) {
      const matched = tasks.filter(
        (t) =>
          (t.taskType === 'workbench_agent' || t.taskType === 'SIMPLE') &&
          normalizeNodeId(t.referenceTaskName) === targetNodeId,
      );
      if (matched.length > 0) return matched;
    }

    return [targetTask];
  }
}

function foldToolTraces(events: AgentStreamEvent[]): AgentToolTraceSummary[] {
  const order: string[] = [];
  const byId = new Map<string, AgentToolTraceSummary>();
  for (const event of events) {
    if (
      event.type !== 'tool.started' &&
      event.type !== 'tool.completed' &&
      event.type !== 'tool.failed'
    ) {
      continue;
    }
    const id = event.toolExecutionId || event.toolCallId;
    if (!id) continue;
    const prev = byId.get(id);
    if (!prev) {
      order.push(id);
    }
    if (event.type === 'tool.started') {
      byId.set(id, {
        toolCallId: id,
        toolKey: event.toolKey || prev?.toolKey || 'tool',
        displayName: event.displayName ?? prev?.displayName,
        actionKey: event.actionKey ?? prev?.actionKey,
        status: prev?.status ?? 'running',
        durationMs: prev?.durationMs,
        resultSuccess: prev?.resultSuccess,
        resultImageCount: prev?.resultImageCount,
        errorCode: prev?.errorCode,
        errorMessage: prev?.errorMessage,
      });
    } else if (event.type === 'tool.completed') {
      byId.set(id, {
        toolCallId: id,
        toolKey: event.toolKey || prev?.toolKey || 'tool',
        displayName: event.displayName ?? prev?.displayName,
        actionKey: event.actionKey ?? prev?.actionKey,
        status: 'completed',
        durationMs: event.durationMs ?? prev?.durationMs,
        resultSuccess: event.resultSummary?.success ?? prev?.resultSuccess,
        resultImageCount:
          event.resultSummary?.imageCount ?? prev?.resultImageCount,
        errorCode: prev?.errorCode,
        errorMessage: prev?.errorMessage,
      });
    } else {
      byId.set(id, {
        toolCallId: id,
        toolKey: event.toolKey || prev?.toolKey || 'tool',
        displayName: event.displayName ?? prev?.displayName,
        actionKey: event.actionKey ?? prev?.actionKey,
        status: 'failed',
        durationMs: event.durationMs ?? prev?.durationMs,
        resultSuccess: event.resultSummary?.success ?? prev?.resultSuccess,
        resultImageCount:
          event.resultSummary?.imageCount ?? prev?.resultImageCount,
        errorCode: event.errorCode ?? event.code ?? prev?.errorCode ?? null,
        errorMessage: event.message ?? prev?.errorMessage ?? null,
      });
    }
  }
  return order.map((id) => byId.get(id)!).filter(Boolean);
}
