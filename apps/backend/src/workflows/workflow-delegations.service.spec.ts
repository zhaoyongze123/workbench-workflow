import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { WorkflowDelegationsService } from './workflow-delegations.service.js';
import type { WorkflowsService } from './workflows.service.js';
import type { WorkbenchSdkBridge } from '../integrations/workbench/workbench-sdk.bridge.js';

const USER_A = {
  userId: '10001',
  username: 'alice',
  roles: [],
  authSource: 'gateway_hmac' as const,
};

describe('WorkflowDelegationsService', () => {
  it('创建申请并保存 pending 记录', async () => {
    const inserted: unknown[] = [];
    const db = {
      insert: () => ({
        values: (val: unknown) => {
          inserted.push(val);
          return {
            returning: async () => [
              {
                id: 'd1',
                workflowId: 'wf-1',
                ownerUserId: '10001',
                requestId: 'req-1',
                grantId: null,
                status: 'pending',
                requestedScopes: ['agents.invoke', 'agents.outputs.read'],
                grantedScopes: [],
                description: 'desc',
                expiresAt: null,
                lastError: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ],
          };
        },
      }),
    };
    const workflows = {
      requireRow: vi.fn().mockResolvedValue({ id: 'wf-1', name: '日报流程' }),
    } as unknown as WorkflowsService;
    const bridge = {
      createOfflineDelegation: vi.fn().mockResolvedValue({ requestId: 'req-1' }),
      getWorkbenchOrigin: vi.fn().mockReturnValue('https://wb.local'),
    } as unknown as WorkbenchSdkBridge;

    const svc = new WorkflowDelegationsService(db as never, workflows, bridge);
    const res = await svc.requestDelegation('wf-1', { expiresInDays: 90 }, USER_A);
    expect(res.requestId).toBe('req-1');
    expect(res.workbenchOrigin).toBe('https://wb.local');
    expect(inserted).toHaveLength(1);
  });

  it('pollDelegation 拒绝授权人与工作流所有者不一致的响应', async () => {
    const updates: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 'd1',
                workflowId: 'wf-1',
                ownerUserId: '10001',
                requestId: 'req-1',
                status: 'pending',
              },
            ],
          }),
        }),
      }),
      update: () => ({
        set: (val: unknown) => {
          updates.push(val);
          return { where: async () => undefined };
        },
      }),
    };
    const workflows = {
      requireRow: vi.fn().mockResolvedValue({ id: 'wf-1' }),
    } as unknown as WorkflowsService;
    const bridge = {
      getDelegationRequest: vi.fn().mockResolvedValue({
        status: 'approved',
        userId: '99999', // mismatch
        grantId: 'grant-1',
        scopes: ['agents.invoke'],
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      }),
    } as unknown as WorkbenchSdkBridge;

    const svc = new WorkflowDelegationsService(db as never, workflows, bridge);
    await expect(
      svc.pollDelegation('wf-1', { requestId: 'req-1' }, USER_A),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updates[0]).toMatchObject({ status: 'invalid' });
  });

  it('pollDelegation 核验通过后保存 grantId 与 scopes', async () => {
    const savedRow = {
      id: 'd1',
      workflowId: 'wf-1',
      ownerUserId: '10001',
      requestId: 'req-1',
      grantId: 'grant-1',
      status: 'approved',
      requestedScopes: ['agents.invoke'],
      grantedScopes: ['agents.invoke'],
      description: 'desc',
      expiresAt: new Date(Date.now() + 86400_000),
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 'd1',
                workflowId: 'wf-1',
                ownerUserId: '10001',
                requestId: 'req-1',
                status: 'pending',
              },
            ],
          }),
        }),
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          update: () => ({
            set: () => ({
              where: () => ({
                returning: async () => [savedRow],
              }),
            }),
          }),
        }),
    };
    const workflows = {
      requireRow: vi.fn().mockResolvedValue({ id: 'wf-1' }),
    } as unknown as WorkflowsService;
    const bridge = {
      getDelegationRequest: vi.fn().mockResolvedValue({
        status: 'approved',
        userId: '10001',
        grantId: 'grant-1',
        scopes: ['agents.invoke'],
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      }),
    } as unknown as WorkbenchSdkBridge;

    const svc = new WorkflowDelegationsService(db as never, workflows, bridge);
    const res = await svc.pollDelegation('wf-1', { requestId: 'req-1' }, USER_A);
    expect(res.delegation.status).toBe('approved');
  });

  it('resolveGrantStateForConductorWorkflow 区分 active / revoked / required_missing / none', async () => {
    const makeSvc = (
      runRow: Record<string, unknown> | null,
      delegationRow: Record<string, unknown> | null,
      origin: string | null = 'https://wb.local',
    ) => {
      let selectIdx = 0;
      const db = {
        select: () => ({
          from: () => ({
            innerJoin: () => ({
              where: () => ({
                limit: async () => (runRow ? [runRow] : []),
              }),
            }),
            where: () => ({
              orderBy: () => ({
                limit: async () => {
                  selectIdx += 1;
                  return selectIdx === 1 && delegationRow ? [delegationRow] : [];
                },
              }),
            }),
          }),
        }),
      };
      const bridge = {
        getWorkbenchOrigin: () => origin,
        evictDelegatedCaller: vi.fn(),
      } as unknown as WorkbenchSdkBridge;
      return new WorkflowDelegationsService(
        db as never,
        {} as WorkflowsService,
        bridge,
      );
    };

    // active
    const activeRes = await makeSvc(
      { workflowId: 'wf-1', source: 'schedule', kind: 'production', ownerUserId: '10001' },
      { status: 'approved', grantId: 'g1', expiresAt: new Date(Date.now() + 60_000) },
    ).resolveGrantStateForConductorWorkflow('cwf-1');
    expect(activeRes).toMatchObject({ state: 'active', grantId: 'g1' });

    // revoked
    const revokedRes = await makeSvc(
      { workflowId: 'wf-1', source: 'schedule', kind: 'production', ownerUserId: '10001' },
      { status: 'revoked', grantId: 'g1' },
    ).resolveGrantStateForConductorWorkflow('cwf-1');
    expect(revokedRes.state).toBe('revoked_or_invalid');

    // required_missing
    const missingRes = await makeSvc(
      { workflowId: 'wf-1', source: 'webhook', kind: 'production', ownerUserId: '10001' },
      null,
      'https://wb.local',
    ).resolveGrantStateForConductorWorkflow('cwf-1');
    expect(missingRes.state).toBe('required_missing');

    // none (manual / no origin)
    const noneRes = await makeSvc(
      { workflowId: 'wf-1', source: 'manual', kind: 'production', ownerUserId: '10001' },
      null,
      null,
    ).resolveGrantStateForConductorWorkflow('cwf-1');
    expect(noneRes.state).toBe('none');
  });
});
