import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import type { Actor } from '@basilos-ai/workbench-sdk';
import { WorkflowNotificationsService } from './workflow-notifications.service.js';
import type { WorkflowsService } from '../workflows/workflows.service.js';
import type { ExecutionProjectionService } from './execution-projection.service.js';
import type { ExecutionControlService } from './execution-control.service.js';
import type { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';

const RUN_UUID = '11111111-1111-4111-8111-111111111111';

function makeActor(userId: string): Actor {
  return {
    userId: () => userId,
    subject: userId,
  } as unknown as Actor;
}

describe('WorkflowNotificationsService', () => {
  it('handleInboxRetryAction 命中 Idempotency-Key 时直接返回幂等结果', async () => {
    const cached = {
      success: true,
      message: '已受理重试请求',
      notificationUpdate: { status: 'completed', badgeText: '已受理', disableActions: true },
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ actionExecutionId: 'exec-key-1', resultJson: cached }],
          }),
        }),
      }),
    };
    const control = { retryFailedRun: vi.fn() } as unknown as ExecutionControlService;
    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      control,
      {} as WorkbenchSdkBridge,
    );

    const res = await svc.handleInboxRetryAction(
      { executionId: RUN_UUID },
      'exec-key-1',
      makeActor('10001'),
    );
    expect(res).toEqual(cached);
    expect(control.retryFailedRun).not.toHaveBeenCalled();
  });

  it('handleInboxRetryAction 拒绝既非所有者也不在接收名单中的用户', async () => {
    let call = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              call += 1;
              if (call === 1) return []; // no replay
              if (call === 2) return [{ id: RUN_UUID, workflowId: 'wf-1' }];
              if (call === 3) return [{ id: 'wf-1', ownerUserId: '10001' }];
              return [{ recipientUsers: ['10002'] }];
            },
          }),
        }),
      }),
    };
    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      {} as WorkbenchSdkBridge,
    );

    await expect(
      svc.handleInboxRetryAction(
        { executionId: RUN_UUID },
        'exec-key-2',
        makeActor('99999'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('handleInboxRetryAction 校验通过后调用 retryFailedRun 并返回 notificationUpdate', async () => {
    let call = 0;
    const inserted: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              call += 1;
              if (call === 1) return [];
              if (call === 2) return [{ id: RUN_UUID, workflowId: 'wf-1' }];
              if (call === 3) return [{ id: 'wf-1', ownerUserId: '10001' }];
              return [{ recipientUsers: ['10001'] }];
            },
          }),
        }),
      }),
      insert: () => ({
        values: (v: unknown) => {
          inserted.push(v);
          return { onConflictDoNothing: async () => undefined };
        },
      }),
    };
    const projection = {
      getRun: vi.fn().mockResolvedValue({ id: RUN_UUID, status: 'FAILED' }),
    } as unknown as ExecutionProjectionService;
    const control = {
      retryFailedRun: vi.fn().mockResolvedValue({ runId: RUN_UUID }),
    } as unknown as ExecutionControlService;

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      projection,
      control,
      {} as WorkbenchSdkBridge,
    );

    const res = await svc.handleInboxRetryAction(
      { executionId: RUN_UUID, reason: '已修复' },
      'exec-key-3',
      makeActor('10001'),
    );
    expect(res.success).toBe(true);
    expect(res.notificationUpdate?.status).toBe('completed');
    expect(control.retryFailedRun).toHaveBeenCalledTimes(1);
    expect(inserted).toHaveLength(1);
  });
});
