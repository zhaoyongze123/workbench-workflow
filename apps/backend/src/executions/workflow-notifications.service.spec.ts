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
      update: () => ({
        set: () => ({
          where: async () => undefined,
        }),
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

  it('reconcileRunNotification 本地有防重记录时置为 completed，无记录时置为 expired', async () => {
    for (const hasExecuted of [true, false]) {
      let call = 0;
      const updates: unknown[] = [];
      const db = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                call += 1;
                if (call === 1) return [{ id: 'rec-1', runId: RUN_UUID, notificationId: 'notif-1' }];
                return hasExecuted ? [{ actionExecutionId: 'act-1' }] : [];
              },
            }),
          }),
        }),
        update: () => ({
          set: (v: unknown) => {
            updates.push(v);
            return { where: async () => undefined };
          },
        }),
      };
      const projection = { requireRunRow: vi.fn().mockResolvedValue({}) } as unknown as ExecutionProjectionService;
      const updateInboxNotification = vi.fn().mockResolvedValue(undefined);
      const bridge = {
        listInboxExecutions: vi.fn().mockResolvedValue([
          { version: 3, status: 'uncertain', recipientUserId: null, actionExecutionId: 'act-1', outcome: 'uncertain' },
        ]),
        updateInboxNotification,
      } as unknown as WorkbenchSdkBridge;

      const svc = new WorkflowNotificationsService(
        db as never,
        {} as WorkflowsService,
        projection,
        {} as ExecutionControlService,
        bridge,
      );

      const res = await svc.reconcileRunNotification(RUN_UUID, 'rec-1');
      expect(res).toEqual({
        reconciled: true,
        status: hasExecuted ? 'completed' : 'expired',
      });
      expect(updateInboxNotification).toHaveBeenCalledWith(
        'notif-1',
        expect.objectContaining({
          expectedVersion: 3,
          status: hasExecuted ? 'completed' : 'expired',
          disableActions: true,
        }),
      );
      expect(updates[0]).toMatchObject({ status: hasExecuted ? 'completed' : 'expired' });
    }
  });

  it('dispatchPendingFailureNotifications 在未配置 WORKBENCH_ORIGIN 时安全跳过', async () => {
    const bridge = {
      getWorkbenchOrigin: vi.fn().mockReturnValue(null),
    } as unknown as WorkbenchSdkBridge;
    const svc = new WorkflowNotificationsService(
      {} as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      bridge,
    );
    await expect(svc.dispatchPendingFailureNotifications()).resolves.toBe(0);
  });

  it('closeRunNotificationCards 在手动重试或终止后主动关闭站内信卡片', async () => {
    const updates: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: async () => [
            {
              id: 'rec-1',
              runId: RUN_UUID,
              notificationId: 'notif-9',
              completionMode: 'shared',
              status: 'sent',
            },
          ],
        }),
      }),
      update: () => ({
        set: (v: unknown) => {
          updates.push(v);
          return { where: async () => undefined };
        },
      }),
    };
    const updateInboxNotification = vi.fn().mockResolvedValue(undefined);
    const bridge = {
      getWorkbenchOrigin: () => 'https://wb.local',
      listInboxExecutions: vi
        .fn()
        .mockResolvedValue([{ version: 5, status: 'sent', recipientUserId: null }]),
      updateInboxNotification,
    } as unknown as WorkbenchSdkBridge;

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      bridge,
    );

    await svc.closeRunNotificationCards(RUN_UUID, 'completed', '已手动重试');
    expect(updateInboxNotification).toHaveBeenCalledWith('notif-9', {
      expectedVersion: 5,
      status: 'completed',
      badgeText: '已手动重试',
      disableActions: true,
    });
    expect(updates[0]).toMatchObject({ status: 'completed' });
  });

  it('notifyDelegationRequired 发送普通站内信提醒所有者补授权', async () => {
    const sendInboxNotification = vi
      .fn()
      .mockResolvedValue({ notificationId: 'n-1', acceptedAt: '2026-01-01' });
    const bridge = {
      getWorkbenchOrigin: () => 'https://wb.local',
      sendInboxNotification,
    } as unknown as WorkbenchSdkBridge;
    const svc = new WorkflowNotificationsService(
      {} as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      bridge,
    );

    await svc.notifyDelegationRequired('wf-1', '10001', '授权已失效');
    expect(sendInboxNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'notification',
        recipientUsers: ['10001'],
        content: '授权已失效',
      }),
      expect.stringMatching(/^wf-delegation:wf-1:\d{10}$/),
    );
  });
});
