import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { WorkersService } from './workers.service.js';
import type { ConductorAdapter, ConductorPendingTask } from '../integrations/conductor/conductor.adapter.js';
import type { WorkbenchPort } from '../integrations/workbench/workbench.port.js';
import type { WorkflowNotificationsService } from '../executions/workflow-notifications.service.js';

function createConfigMock(): ConfigService {
  return {
    get: (key: string) => (key === 'WORKER_TASK_TIMEOUT_MS' ? '5000' : undefined),
  } as unknown as ConfigService;
}

describe('WorkersService (_blocked halt & taskId idempotency)', () => {
  it('Agent 返回 _blocked: true 时绕过 outputSchema 立即以 FAILED_WITH_TERMINAL_ERROR 停机并触发失败通知', async () => {
    const updateTask = vi.fn().mockResolvedValue(undefined);
    const conductor = { updateTask } as unknown as ConductorAdapter;

    const executeAgent = vi.fn().mockResolvedValue({ executionId: 'exec-1' });
    const getExecution = vi.fn().mockResolvedValue({
      executionId: 'exec-1',
      status: 'succeeded',
      output: {
        _blocked: true,
        _blockReason: 'Studio requires_authorization',
      },
    });
    const workbench = { executeAgent, getExecution } as unknown as WorkbenchPort;

    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'run-uuid-1' }],
          }),
        }),
      }),
    };

    const notifyRunFailedIfConfigured = vi.fn().mockResolvedValue(undefined);
    const notifications = {
      notifyRunFailedIfConfigured,
    } as unknown as WorkflowNotificationsService;

    const worker = new WorkersService(
      conductor,
      workbench,
      db as never,
      createConfigMock(),
      undefined,
      notifications,
    );

    const task: ConductorPendingTask = {
      taskId: 'task-uuid-1',
      workflowInstanceId: 'cw-1',
      referenceTaskName: 'collect_agent__1',
      iteration: 1,
      inputData: {
        agentCode: 'wf-data-collector',
        instruction: '采集 Studio',
        outputSchema: [{ name: 'sourceCount', type: 'number', required: true }],
      },
    } as unknown as ConductorPendingTask;

    await (worker as unknown as { handleTask: (t: ConductorPendingTask, type: string) => Promise<void> }).handleTask(
      task,
      'workbench_agent',
    );

    expect(executeAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'cw-1:task-uuid-1',
      }),
      undefined,
    );
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowInstanceId: 'cw-1',
        taskId: 'task-uuid-1',
        status: 'FAILED_WITH_TERMINAL_ERROR',
        reasonForIncompletion: '[EXECUTION_BLOCKED] Studio requires_authorization',
      }),
    );
    expect(notifyRunFailedIfConfigured).toHaveBeenCalledWith('run-uuid-1');
  });

  it('断点续跑生成新 taskId 时使用新 idempotencyKey，不会复用旧任务结果', async () => {
    const updateTask = vi.fn().mockResolvedValue(undefined);
    const conductor = { updateTask } as unknown as ConductorAdapter;
    const executeAgent = vi.fn().mockResolvedValue({ executionId: 'exec-2' });
    const getExecution = vi.fn().mockResolvedValue({
      executionId: 'exec-2',
      status: 'succeeded',
      output: { ok: true },
    });
    const workbench = { executeAgent, getExecution } as unknown as WorkbenchPort;

    const worker = new WorkersService(
      conductor,
      workbench,
      {} as never,
      createConfigMock(),
    );

    const resumedTask: ConductorPendingTask = {
      taskId: 'task-uuid-2',
      workflowInstanceId: 'cw-1',
      referenceTaskName: 'collect_agent__1',
      iteration: 1,
      inputData: {
        agentCode: 'wf-data-collector',
        instruction: '采集 Studio',
      },
    } as unknown as ConductorPendingTask;

    await (worker as unknown as { handleTask: (t: ConductorPendingTask, type: string) => Promise<void> }).handleTask(
      resumedTask,
      'workbench_agent',
    );

    expect(executeAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'cw-1:task-uuid-2',
      }),
      undefined,
    );
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task-uuid-2',
        status: 'COMPLETED',
        outputData: { ok: true },
      }),
    );
  });
});
