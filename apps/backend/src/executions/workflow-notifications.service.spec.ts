import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import type { Actor } from '@basilos-ai/workbench-sdk';
import { WorkflowNotificationsService } from './workflow-notifications.service.js';
import type { WorkflowsService } from '../workflows/workflows.service.js';
import type { ExecutionProjectionService } from './execution-projection.service.js';
import type { ExecutionControlService } from './execution-control.service.js';
import type { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';

const RUN_UUID = '11111111-1111-4111-8111-111111111111';
const WORKFLOW_UUID = '22222222-2222-4222-8222-222222222222';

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
    expect(res.message).toBe('已从失败节点继续执行');
    expect(res.notificationUpdate?.status).toBe('completed');
    expect(res.notificationUpdate?.badgeText).toBe('已断点续跑');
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

  it('listInboxNotifications 按当前用户过滤、计算 pendingCount 并关联 failureReason', async () => {
    const now = new Date('2026-12-28T09:00:00Z');
    let selectCall = 0;
    const db = {
      select: () => {
        selectCall += 1;
        if (selectCall === 1) {
          return {
            from: () => ({
              innerJoin: () => ({
                innerJoin: () => ({
                  leftJoin: () => ({
                    orderBy: () => ({
                      limit: async () => [
                        {
                          id: 'rec-1',
                          kind: 'run_failed',
                          interventionId: null,
                          workflowId: 'wf-1',
                          workflowName: '审批闭环',
                          ownerUserId: '10001',
                          runId: RUN_UUID,
                          conductorWorkflowId: 'cw-1',
                          workflowVersion: 2,
                          businessIdentifier: null,
                          engineStatus: 'FAILED',
                          notificationId: 'notif-1',
                          completionMode: 'shared',
                          status: 'sent',
                          recipientUsers: ['10002'],
                          lastError: null,
                          createdAt: now,
                          updatedAt: now,
                        },
                        {
                          id: 'rec-2',
                          kind: 'run_failed',
                          interventionId: null,
                          workflowId: 'wf-2',
                          workflowName: '他人流程',
                          ownerUserId: '99999',
                          runId: RUN_UUID,
                          conductorWorkflowId: 'cw-2',
                          workflowVersion: 1,
                          businessIdentifier: null,
                          engineStatus: 'FAILED',
                          notificationId: 'notif-2',
                          completionMode: 'shared',
                          status: 'completed',
                          recipientUsers: ['99999'],
                          lastError: null,
                          createdAt: now,
                          updatedAt: now,
                        },
                      ],
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  conductorWorkflowId: 'cw-1',
                  lastError: '[EXECUTION_BLOCKED] Studio requires_authorization',
                },
              ],
            }),
          }),
        };
      },
    };

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      {} as WorkbenchSdkBridge,
    );

    const res = await svc.listInboxNotifications(
      { userId: '10002', username: 'u2', roles: [], authSource: 'sso_bearer' },
      { status: 'pending' },
    );
    expect(res.pendingCount).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      id: 'rec-1',
      workflowName: '审批闭环',
      failureReason: '[EXECUTION_BLOCKED] Studio requires_authorization',
      canRetry: true,
      canDismiss: true,
    });
  });

  it('dismissNotification 校验权限并同步关闭本地及远端卡片', async () => {
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: 'rec-1',
                  runId: RUN_UUID,
                  recipientUsers: ['10002'],
                  ownerUserId: '10001',
                },
              ],
            }),
          }),
        }),
      }),
    };

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      { getWorkbenchOrigin: () => null } as unknown as WorkbenchSdkBridge,
    );
    const closeSpy = vi
      .spyOn(svc, 'closeRunNotificationCards')
      .mockResolvedValue(undefined);

    await expect(
      svc.dismissNotification('rec-1', {
        userId: '88888',
        username: 'stranger',
        roles: [],
        authSource: 'sso_bearer',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      svc.dismissNotification('rec-1', {
        userId: '10002',
        username: 'u2',
        roles: [],
        authSource: 'sso_bearer',
      }),
    ).resolves.toEqual({ dismissed: true, status: 'expired' });
    expect(closeSpy).toHaveBeenCalledWith(RUN_UUID, 'expired', '已关闭');
  });

  it('notifyHumanInterventionRequired 自动生成选项按钮 + 自定义输入 + 终止按钮并投递 CAP-06 卡片', async () => {
    const sendInboxNotification = vi
      .fn()
      .mockResolvedValue({ notificationId: 'ntf-human-1' });
    const sdkBridge = {
      getWorkbenchOrigin: () => 'https://dev.workbench.aos.work',
      sendInboxNotification,
    } as unknown as WorkbenchSdkBridge;

    let selectCount = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              selectCount += 1;
              if (selectCount === 1) {
                return [{ id: RUN_UUID, workflowId: WORKFLOW_UUID, workflowVersion: 1 }];
              }
              if (selectCount === 2) {
                return [
                  {
                    id: WORKFLOW_UUID,
                    name: '采购闭环',
                    ownerUserId: '10001',
                    failureNotificationConfig: null,
                  },
                ];
              }
              return [];
            },
          }),
        }),
      }),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({
            returning: async () => [{ id: 'rec-human-1' }],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: async () => undefined,
        }),
      }),
    };

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      sdkBridge,
    );

    await svc.notifyHumanInterventionRequired({
      id: 'int-uuid-1',
      workflowId: WORKFLOW_UUID,
      runId: RUN_UUID,
      conductorWorkflowId: 'cw-1',
      conductorTaskId: 'task-1',
      nodeId: 'collect_agent',
      agentCode: 'wf-data-collector',
      conversationId: 'conv-1',
      sessionMode: 'isolated',
      outputSchema: null,
      round: 1,
      question: '请选择成本中心',
      options: [
        { label: '研发中心', value: 'rd' },
        { label: '市场部', value: 'mkt' },
      ],
      allowCustomInput: true,
      inputPlaceholder: '填写补充说明',
      status: 'pending',
      selectedOption: null,
      customInput: null,
      actorUserId: null,
      lastError: null,
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(sendInboxNotification).toHaveBeenCalledTimes(1);
    const [payload, key] = sendInboxNotification.mock.calls[0];
    expect(key).toBe('wf-human:int-uuid-1');
    expect(payload.recipientUsers).toEqual(['10001']);
    expect(payload.actions).toHaveLength(2);
    expect(payload.actions.map((a: { actionKey: string }) => a.actionKey)).toEqual([
      'workflow.intervention.respond',
      'workflow.intervention.respond',
    ]);
    expect(payload.actions[0].inputFields).toMatchObject([
      {
        name: 'selectedOption',
        type: 'radio',
        required: false,
        options: [
          { label: '研发中心', value: 'rd' },
          { label: '市场部', value: 'mkt' },
        ],
      },
      {
        name: 'customInput',
        type: 'textarea',
        required: false,
      },
    ]);
    expect(payload.actions[1].payload).toEqual({
      interventionId: 'int-uuid-1',
      action: 'terminate',
    });
  });

  it('notifyHumanInterventionRequired 在超过 4 个选项时切换为 select 下拉并去重', async () => {
    let selectCall = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              selectCall += 1;
              if (selectCall === 1) return [{ id: RUN_UUID, workflowId: WORKFLOW_UUID }];
              if (selectCall === 2) {
                return [{ id: WORKFLOW_UUID, name: '审批流', ownerUserId: '10001', failureNotificationConfig: null }];
              }
              return [];
            },
          }),
        }),
      }),
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({
            returning: async () => [{ id: 'notif-rec-2' }],
          }),
        }),
      }),
      update: () => ({
        set: () => ({ where: async () => undefined }),
      }),
    };
    const sendInboxNotification = vi.fn().mockResolvedValue({ notificationId: 'n-2' });
    const bridge = {
      getWorkbenchOrigin: () => 'https://wb.local',
      sendInboxNotification,
    } as unknown as WorkbenchSdkBridge;

    const svc = new WorkflowNotificationsService(
      db as never,
      {} as WorkflowsService,
      {} as ExecutionProjectionService,
      {} as ExecutionControlService,
      bridge,
    );

    await svc.notifyHumanInterventionRequired({
      id: 'int-uuid-2',
      workflowId: WORKFLOW_UUID,
      runId: RUN_UUID,
      conductorWorkflowId: 'cwf-2',
      conductorTaskId: 'task-2',
      nodeId: 'agent_1',
      agentCode: 'collector',
      conversationId: 'conv-2',
      sessionMode: 'isolated',
      outputSchema: null,
      round: 1,
      question: '请选择仓库',
      options: [
        { label: '上海仓', value: 'sh' },
        { label: '北京仓', value: 'bj' },
        { label: '广州仓', value: 'gz' },
        { label: '成都仓', value: 'cd' },
        { label: '武汉仓', value: 'wh' },
        { label: '上海仓重复', value: 'sh' },
      ],
      allowCustomInput: false,
      inputPlaceholder: null,
      status: 'pending',
      selectedOption: null,
      customInput: null,
      actorUserId: null,
      lastError: null,
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const [payload] = sendInboxNotification.mock.calls[0];
    expect(payload.actions).toHaveLength(2);
    expect(payload.actions[0].inputFields).toHaveLength(1);
    expect(payload.actions[0].inputFields[0]).toMatchObject({
      name: 'selectedOption',
      type: 'select',
      required: true,
    });
    expect(payload.actions[0].inputFields[0].options).toHaveLength(5);
  });
});
