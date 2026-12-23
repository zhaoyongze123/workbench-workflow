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

/**
 * Conductor 引擎适配口。
 * 流程定义的注册、启动、状态查询、任务轮询与回写集中在此层，业务模块不直接拼装引擎请求。
 */
@Injectable()
export class ConductorAdapter {
  private clientPromise?: Promise<ConductorClientInstance>;

  constructor(private readonly config: ConfigService) {}

  get serverUrl(): string {
    return this.config.get<string>('CONDUCTOR_URL') ?? 'http://localhost:8080';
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
      const response = await fetch(`${this.serverUrl}/health`);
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

  /** 任务定义不存在则创建，已存在则更新，保证 Worker 与发布流程使用同一份定义 */
  async ensureTaskDef(taskDef: ConductorTaskDef): Promise<void> {
    const path = `/api/metadata/taskdefs/${encodeURIComponent(taskDef.name)}`;
    const response = await fetch(`${this.serverUrl}${path}`);
    await response.text();
    if (response.ok) {
      // Conductor 更新任务定义接口接收单个 TaskDef 对象（创建接口才接收数组）
      await this.request<unknown>('PUT', '/api/metadata/taskdefs', taskDef, true);
      return;
    }
    if (response.status === 404 || response.status === 500) {
      // Conductor 在任务定义不存在时可能返回 404 或空结果，统一走创建
      await this.request<unknown>('POST', '/api/metadata/taskdefs', [taskDef], true);
      return;
    }
    throw new ConductorRequestError(response.status, path, 'check task def failed');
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

  /** 查询定义最新版本号；定义不存在时返回 null（兼容 Conductor 不同状态码） */
  async getWorkflowDefinitionVersion(name: string): Promise<number | null> {
    try {
      const definition = await this.getWorkflowDefinition(name);
      if (
        definition !== null &&
        typeof definition === 'object' &&
        typeof (definition as { version?: unknown }).version === 'number'
      ) {
        return (definition as { version: number }).version;
      }
      return null;
    } catch (error) {
      if (
        error instanceof ConductorRequestError &&
        (error.status === 404 || error.status === 500)
      ) {
        return null;
      }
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
  ): Promise<string> {
    const workflowId = await this.request<string>(
      'POST',
      `/api/workflow/${encodeURIComponent(name)}?version=${version}`,
      input,
    );
    if (typeof workflowId !== 'string' || workflowId.length === 0) {
      throw new Error(`Conductor 未返回有效的 workflowId: ${JSON.stringify(workflowId)}`);
    }
    return workflowId;
  }

  async getWorkflowExecution(workflowId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'GET',
      `/api/workflow/${encodeURIComponent(workflowId)}?includeTasks=true`,
    );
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
  }

  /** 暂停运行：引擎侧挂起后续任务调度，便于人工介入 */
  async pauseWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'PUT',
      `/api/workflow/${encodeURIComponent(workflowId)}/pause`,
      undefined,
      true,
    );
  }

  /** 恢复已暂停的运行 */
  async resumeWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'PUT',
      `/api/workflow/${encodeURIComponent(workflowId)}/resume`,
      undefined,
      true,
    );
  }

  /** 重试最近失败的任务（Conductor 原生 retry 接口） */
  async retryWorkflow(workflowId: string): Promise<void> {
    await this.request<unknown>(
      'POST',
      `/api/workflow/${encodeURIComponent(workflowId)}/retry`,
      undefined,
      true,
    );
  }

  async pollTask(taskType: string, workerId: string): Promise<ConductorPendingTask | null> {
    const response = await fetch(
      `${this.serverUrl}/api/tasks/poll/${encodeURIComponent(taskType)}?workerid=${encodeURIComponent(workerId)}`,
      { headers: { Accept: 'application/json' } },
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

  async updateTask(
    result: Omit<ConductorTaskResult, 'status'> & { status?: string },
  ): Promise<void> {
    const payload = {
      ...result,
      status: conductorTaskResultStatusSchema.parse(result.status ?? 'COMPLETED'),
    };
    await this.request<unknown>('POST', '/api/tasks', payload, true);
  }
}
