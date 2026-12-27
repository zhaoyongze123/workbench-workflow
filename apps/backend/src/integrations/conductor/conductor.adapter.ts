import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConductorClient } from '@io-orkes/conductor-javascript';
import {
  conductorTaskResultStatusSchema,
  type ConductorTaskDef,
  type ConductorTaskResult,
  type ConductorWorkflowDef,
  type JsonValue,
} from '@workbench-workflow/contracts';

export type ConductorClientInstance = Awaited<
  ReturnType<typeof createConductorClient>
>;

export interface ConductorPendingTask {
  taskId: string;
  workflowInstanceId: string;
  taskType: string;
  referenceTaskName?: string;
  inputData?: Record<string, unknown>;
  attempt?: number;
  iteration?: number;
}

export class ConductorRequestError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly body: string,
  ) {
    super(`Conductor 请求失败 (${status}) ${path}: ${body.slice(0, 500)}`);
    this.name = 'ConductorRequestError';
  }
}

const TASK_DEF_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_TASK_DEF_CACHE_ENTRIES = 200;
const MAX_TERMINAL_EXECUTION_CACHE = 500;

/**
 * Conductor 引擎适配口。
 * 流程定义的注册、启动、状态查询、任务轮询与回写集中在此层，业务模块不直接拼装引擎请求。
 */
@Injectable()
export class ConductorAdapter {
  private clientPromise?: Promise<ConductorClientInstance>;
  private readonly taskDefCache = new Map<
    string,
    { serialized: string; expiresAt: number }
  >();
  private readonly terminalExecutionCache = new Map<
    string,
    Record<string, unknown>
  >();
  private readonly inflightExecutions = new Map<
    string,
    Promise<Record<string, unknown>>
  >();
  private batchPollSupported = true;

  constructor(private readonly config: ConfigService) {}

  get serverUrl(): string {
    return this.config.get<string>('CONDUCTOR_URL') ?? 'http://localhost:8080';
  }

  private get requestTimeoutMs(): number {
    const raw = Number(this.config.get<string>('CONDUCTOR_TIMEOUT_MS') ?? '15000');
    return Number.isFinite(raw) && raw > 0 ? raw : 15000;
  }

  getClient(): Promise<ConductorClientInstance> {
    this.clientPromise ??= createConductorClient({
      serverUrl: this.serverUrl,
      useEnvVars: false,
    });
    return this.clientPromise;
  }

  async isHealthy(): Promise<boolean> {
    try {
      const response = await fetch(`${this.serverUrl}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        return false;
      }
      const body = (await response.json()) as { healthy?: boolean };
      return body.healthy === true;
    } catch {
      return false;
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    allowEmpty = false,
  ): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new ConductorRequestError(response.status, path, text);
    }
    if (text.length === 0) {
      if (!allowEmpty && response.status !== 204) {
        return undefined as T;
      }
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  /** 任务定义不存在则创建，已存在则更新，保证 Worker 与发布流程使用同一份定义（带短时缓存避免重复注册） */
  async ensureTaskDef(taskDef: ConductorTaskDef): Promise<void> {
    const serialized = JSON.stringify(taskDef);
    const cached = this.taskDefCache.get(taskDef.name);
    const now = Date.now();
    if (cached && cached.serialized === serialized && cached.expiresAt > now) {
      return;
    }
    const path = `/api/metadata/taskdefs/${encodeURIComponent(taskDef.name)}`;
    const response = await fetch(`${this.serverUrl}${path}`, {
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    await response.text();
    if (response.ok) {
      // Conductor 更新任务定义接口接收单个 TaskDef 对象（创建接口才接收数组）
      await this.request<unknown>('PUT', '/api/metadata/taskdefs', taskDef, true);
    } else if (response.status === 404 || response.status === 500) {
      // Conductor 在任务定义不存在时可能返回 404 或空结果，统一走创建
      await this.request<unknown>('POST', '/api/metadata/taskdefs', [taskDef], true);
    } else {
      throw new ConductorRequestError(response.status, path, 'check task def failed');
    }

    if (this.taskDefCache.size >= MAX_TASK_DEF_CACHE_ENTRIES) {
      const oldestKey = this.taskDefCache.keys().next().value;
      if (oldestKey !== undefined) this.taskDefCache.delete(oldestKey);
    }
    this.taskDefCache.set(taskDef.name, {
      serialized,
      expiresAt: now + TASK_DEF_CACHE_TTL_MS,
    });
  }

  async registerWorkflow(workflowDef: ConductorWorkflowDef): Promise<void> {
    await this.request<unknown>('POST', '/api/metadata/workflow', workflowDef, true);
  }

  async getWorkflowDefinition(name: string, version?: number): Promise<unknown> {
    const query = version ? `?version=${version}` : '';
    return this.request<unknown>(
      'GET',
      `/api/metadata/workflow/${encodeURIComponent(name)}${query}`,
    );
  }

  /** 只有明确的 404 才允许从初始版本分配，异常响应不能视作未注册。 */
  async getWorkflowDefinitionVersion(name: string): Promise<number | null> {
    try {
      const definition = await this.getWorkflowDefinition(name);
      if (definition && typeof definition === 'object' && 'version' in definition &&
          typeof definition.version === 'number' && Number.isSafeInteger(definition.version) && definition.version > 0) {
        return definition.version;
      }
      throw new ConductorRequestError(502, '/api/metadata/workflow', '无法确认当前定义版本');
    } catch (error) {
      if (error instanceof ConductorRequestError && error.status === 404) return null;
      throw error;
    }
  }

  /** 删除 Conductor 上的工作流定义版本，避免删除业务工作流后引擎侧残留 */
  async deleteWorkflowDefinition(name: string, version: number): Promise<void> {
    await this.request<unknown>(
      'DELETE',
      `/api/metadata/workflow/${encodeURIComponent(name)}/${version}`,
      undefined,
      true,
    );
  }

  async startWorkflow(
    name: string,
    version: number,
    input: Record<string, JsonValue>,
    correlationId?: string,
  ): Promise<string> {
    const query = new URLSearchParams({ version: String(version) });
    if (correlationId) query.set('correlationId', correlationId);
    const workflowId = await this.request<string>(
      'POST',
      `/api/workflow/${encodeURIComponent(name)}?${query}`,
      input,
    );
    if (typeof workflowId !== 'string' || workflowId.length === 0) {
      throw new Error(`Conductor 未返回有效的 workflowId: ${JSON.stringify(workflowId)}`);
    }
    return workflowId;
  }

  /** 关联标识用于核对回执。引擎不保证按此字段幂等，不能据空结果直接重发。 */
  async findCorrelatedWorkflow(name: string, correlationId: string): Promise<string | null> {
    const matches = await this.request<Array<{ workflowId: string; correlationId: string }>>(
      'GET',
      `/api/workflow/${encodeURIComponent(name)}/correlated/${encodeURIComponent(correlationId)}?includeClosed=true&includeTasks=false`,
    );
    if (matches.length !== 1 || matches[0].correlationId !== correlationId) return null;
    return matches[0].workflowId || null;
  }

  /** 主动失效执行缓存（在暂停/恢复/重试/取消或任务回写后调用） */
  invalidateExecution(workflowId: string): void {
    this.terminalExecutionCache.delete(workflowId);
    this.inflightExecutions.delete(workflowId);
  }

  async getWorkflowExecution(workflowId: string, includeTasks = true): Promise<Record<string, unknown>> {
    // 批量刷新状态不用传递每个任务的完整输入输出，精简响应也不能污染详情缓存。
    if (!includeTasks) return this.request<Record<string, unknown>>(
      'GET', `/api/workflow/${encodeURIComponent(workflowId)}?includeTasks=false`,
    );
    const cached = this.terminalExecutionCache.get(workflowId);
    if (cached) {
      // LRU refresh
      this.terminalExecutionCache.delete(workflowId);
      this.terminalExecutionCache.set(workflowId, cached);
      return cached;
    }
    const inflight = this.inflightExecutions.get(workflowId);
    if (inflight) {
      return inflight;
    }
    const promise = this.request<Record<string, unknown>>(
      'GET',
      `/api/workflow/${encodeURIComponent(workflowId)}?includeTasks=true`,
    )
      .then((execution) => {
        const status =
          execution && typeof execution.status === 'string'
            ? execution.status
            : '';
        // 失败和超时可能被另一实例重试，不能长期缓存。
        if (status === 'COMPLETED') {
          this.setTerminalExecutionCache(workflowId, execution);
        }
        return execution;
      })
      .finally(() => {
        if (this.inflightExecutions.get(workflowId) === promise) this.inflightExecutions.delete(workflowId);
      });

    this.inflightExecutions.set(workflowId, promise);
    return promise;
  }

  private setTerminalExecutionCache(
    workflowId: string,
    execution: Record<string, unknown>,
  ): void {
    if (this.terminalExecutionCache.has(workflowId)) {
      this.terminalExecutionCache.delete(workflowId);
    } else if (this.terminalExecutionCache.size >= MAX_TERMINAL_EXECUTION_CACHE) {
      const oldestKey = this.terminalExecutionCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.terminalExecutionCache.delete(oldestKey);
      }
    }
    this.terminalExecutionCache.set(workflowId, execution);
  }

  /** 终止运行（Conductor 原生 terminate 接口，用于用户取消） */
  async terminateWorkflow(workflowId: string, reason?: string): Promise<void> {
    const query = reason ? `?reason=${encodeURIComponent(reason)}` : '';
    await this.request<unknown>(
      'DELETE',
      `/api/workflow/${encodeURIComponent(workflowId)}${query}`,
      undefined,
      true,
    );
    this.invalidateExecution(workflowId);
  }

  /** 暂停运行：引擎侧挂起后续任务调度，便于人工介入 */
  async pauseWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'PUT',
      `/api/workflow/${encodeURIComponent(workflowId)}/pause`,
      undefined,
      true,
    );
    this.invalidateExecution(workflowId);
  }

  /** 恢复已暂停的运行 */
  async resumeWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'PUT',
      `/api/workflow/${encodeURIComponent(workflowId)}/resume`,
      undefined,
      true,
    );
    this.invalidateExecution(workflowId);
  }

  /** 重试最近失败的任务（Conductor 原生 retry 接口） */
  async retryWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'POST',
      `/api/workflow/${encodeURIComponent(workflowId)}/retry`,
      undefined,
      true,
    );
    this.invalidateExecution(workflowId);
  }

  async pollTask(taskType: string, workerId: string): Promise<ConductorPendingTask | null> {
    const response = await fetch(
      `${this.serverUrl}/api/tasks/poll/${encodeURIComponent(taskType)}?workerid=${encodeURIComponent(workerId)}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      },
    );
    if (response.status === 204 || response.status === 404) {
      await response.text();
      return null;
    }
    const text = await response.text();
    if (!response.ok) {
      throw new ConductorRequestError(
        response.status,
        `/api/tasks/poll/${taskType}`,
        text,
      );
    }
    if (text.trim().length === 0) {
      return null;
    }
    return JSON.parse(text) as ConductorPendingTask;
  }

  /** 批量拉取待执行任务（支持并发 Worker）；若旧版引擎不支持 batch 接口则自动退回单次拉取 */
  async pollTasksBatch(
    taskType: string,
    workerId: string,
    count: number,
  ): Promise<ConductorPendingTask[]> {
    const safeCount = Math.min(Math.max(Math.floor(count), 1), 32);
    if (!this.batchPollSupported || safeCount === 1) {
      const task = await this.pollTask(taskType, workerId);
      return task ? [task] : [];
    }
    const path = `/api/tasks/poll/batch/${encodeURIComponent(taskType)}?workerid=${encodeURIComponent(workerId)}&count=${safeCount}&timeout=100`;
    const response = await fetch(`${this.serverUrl}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (response.status === 404 || response.status === 405) {
      await response.text();
      this.batchPollSupported = false;
      const task = await this.pollTask(taskType, workerId);
      return task ? [task] : [];
    }
    if (response.status === 204) {
      await response.text();
      return [];
    }
    const text = await response.text();
    if (!response.ok) {
      throw new ConductorRequestError(response.status, path, text);
    }
    if (text.trim().length === 0) {
      return [];
    }
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is ConductorPendingTask =>
          item !== null &&
          typeof item === 'object' &&
          typeof (item as { taskId?: unknown }).taskId === 'string',
      );
    }
    return [];
  }

  async updateTask(
    result: Omit<ConductorTaskResult, 'status'> & { status?: string },
  ): Promise<void> {
    const payload = {
      ...result,
      status: conductorTaskResultStatusSchema.parse(result.status ?? 'COMPLETED'),
    };
    await this.request<unknown>('POST', '/api/tasks', payload, true);
    if (result.workflowInstanceId) {
      this.invalidateExecution(result.workflowInstanceId);
    }
  }
}
