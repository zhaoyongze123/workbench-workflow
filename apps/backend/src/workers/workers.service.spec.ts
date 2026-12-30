import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { WorkersService } from './workers.service.js';
import type { ConductorAdapter, ConductorPendingTask } from '../integrations/conductor/conductor.adapter.js';
import type { WorkbenchPort } from '../integrations/workbench/workbench.port.js';
import type { AgentInterventionsService } from '../executions/agent-interventions.service.js';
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

  it('Agent 返回 _needHuman: true 时绕过 outputSchema 挂起等待人工确认，不标失败也不标完成', async () => {
    const updateTask = vi.fn().mockResolvedValue(undefined);
    const conductor = { updateTask } as unknown as ConductorAdapter;

    const executeAgent = vi.fn().mockResolvedValue({
      executionId: 'exec-human-1',
      sessionId: 'conv-abc-123',
    });
    const getExecution = vi.fn().mockResolvedValue({
      executionId: 'exec-human-1',
      status: 'succeeded',
      output: {
        _needHuman: true,
        _question: '存在两个同名客户，请确认使用哪一个？',
        _options: [
          { label: '上海意谱（总部）', value: 'cust_1' },
          { label: '意谱北京分公司', value: 'cust_2' },
        ],
        _allowCustomInput: true,
      },
    });
    const workbench = { executeAgent, getExecution } as unknown as WorkbenchPort;

    const suspendForHuman = vi.fn().mockResolvedValue({ id: 'int-1' });
    const interventions = {
      suspendForHuman,
      registerResumeHandler: vi.fn(),
      listResumingInterventionIds: vi.fn().mockResolvedValue([]),
    } as unknown as AgentInterventionsService;

    const worker = new WorkersService(
      conductor,
      workbench,
      {} as never,
      createConfigMock(),
      undefined,
      undefined,
      interventions,
    );

    const task: ConductorPendingTask = {
      taskId: 'task-human-1',
      workflowInstanceId: 'cw-human-1',
      referenceTaskName: 'collect_agent__1',
      iteration: 1,
      inputData: {
        agentCode: 'wf-data-collector',
        instruction: '查询客户资料',
        outputSchema: [{ name: 'customerId', type: 'string', required: true }],
      },
    } as unknown as ConductorPendingTask;

    await (worker as unknown as { handleTask: (t: ConductorPendingTask, type: string) => Promise<void> }).handleTask(
      task,
      'workbench_agent',
    );

    expect(suspendForHuman).toHaveBeenCalledWith(
      expect.objectContaining({
        conductorWorkflowId: 'cw-human-1',
        conductorTaskId: 'task-human-1',
        conversationId: 'conv-abc-123',
        round: 1,
        needHuman: expect.objectContaining({
          question: '存在两个同名客户，请确认使用哪一个？',
          options: [
            { label: '上海意谱（总部）', value: 'cust_1' },
            { label: '意谱北京分公司', value: 'cust_2' },
          ],
        }),
      }),
    );
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('resumeHumanIntervention 沿用原 conversationId 续聊并在成功后恢复并推进任务', async () => {
    const updateTask = vi.fn().mockResolvedValue(undefined);
    const resumeWorkflow = vi.fn().mockResolvedValue(undefined);
    const conductor = { updateTask, resumeWorkflow } as unknown as ConductorAdapter;

    const executeAgent = vi.fn().mockResolvedValue({
      executionId: 'exec-human-2',
      sessionId: 'conv-abc-123',
    });
    const getExecution = vi.fn().mockResolvedValue({
      executionId: 'exec-human-2',
      status: 'succeeded',
      output: { customerId: 'cust_1' },
    });
    const workbench = { executeAgent, getExecution } as unknown as WorkbenchPort;

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 'int-1',
                workflowId: 'wf-1',
                runId: 'run-1',
                conductorWorkflowId: 'cw-human-1',
                conductorTaskId: 'task-human-1',
                nodeId: 'collect_agent',
                agentCode: 'wf-data-collector',
                conversationId: 'conv-abc-123',
                sessionMode: 'isolated',
                outputSchema: [{ name: 'customerId', type: 'string', required: true }],
                round: 1,
                question: '存在两个同名客户，请确认使用哪一个？',
                options: [{ label: '上海意谱（总部）', value: 'cust_1' }],
                allowCustomInput: true,
                status: 'resuming',
                selectedOption: 'cust_1',
                customInput: '优先总部门店',
              },
            ],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: updateWhere,
        }),
      }),
    };

    const worker = new WorkersService(
      conductor,
      workbench,
      db as never,
      createConfigMock(),
    );

    await worker.resumeHumanIntervention('int-1');

    expect(executeAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'wf-data-collector',
        sessionId: 'conv-abc-123',
        idempotencyKey: 'cw-human-1:task-human-1:human:1',
        instruction: expect.stringContaining('上海意谱（总部）'),
      }),
      undefined,
    );
    expect(resumeWorkflow).toHaveBeenCalledWith('cw-human-1');
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowInstanceId: 'cw-human-1',
        taskId: 'task-human-1',
        status: 'COMPLETED',
        outputData: { customerId: 'cust_1' },
      }),
    );
  });

  it('节点完成后自动归档产物并写入 _artifacts，不破坏严格 outputSchema 校验', async () => {
    const updateTask = vi.fn().mockResolvedValue(undefined);
    const conductor = { updateTask } as unknown as ConductorAdapter;
    const executeAgent = vi.fn().mockResolvedValue({
      executionId: 'exec-art-1',
      sessionId: 'sess-art-1',
    });
    const getExecution = vi.fn().mockResolvedValue({
      executionId: 'exec-art-1',
      status: 'succeeded',
      output: { summary: 'ok' },
    });
    const workbench = { executeAgent, getExecution } as unknown as WorkbenchPort;
    const archiveRunOutputs = vi.fn().mockResolvedValue([
      {
        ref: 'art_abc123',
        fileName: 'report.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sizeBytes: 4096,
        sha256: 'a'.repeat(64),
        sourceNodeId: 'collect_agent',
      },
    ]);

    const worker = new WorkersService(
      conductor,
      workbench,
      {} as never,
      createConfigMock(),
      undefined,
      undefined,
      undefined,
      { archiveRunOutputs } as never,
    );

    const task: ConductorPendingTask = {
      taskId: 'task-art-1',
      workflowInstanceId: 'cw-art-1',
      referenceTaskName: 'collect_agent__1',
      iteration: 1,
      inputData: {
        agentCode: 'wf-data-collector',
        instruction: '生成报表',
        outputSchema: [{ name: 'summary', type: 'string', required: true }],
      },
    } as unknown as ConductorPendingTask;

    await (worker as unknown as { handleTask: (t: ConductorPendingTask, type: string) => Promise<void> }).handleTask(
      task,
      'workbench_agent',
    );

    expect(archiveRunOutputs).toHaveBeenCalledWith(
      expect.objectContaining({
        conductorWorkflowId: 'cw-art-1',
        conductorTaskId: 'task-art-1',
        nodeId: 'collect_agent',
        remoteRunId: 'exec-art-1',
      }),
    );
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'COMPLETED',
        outputData: {
          summary: 'ok',
          _artifacts: [
            {
              ref: 'art_abc123',
              fileName: 'report.xlsx',
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              sizeBytes: 4096,
            },
          ],
        },
      }),
    );
  });
});
