import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { WorkbenchClient } from '@basilos-ai/workbench-sdk';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function makeDbStub() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [
            {
              workbenchUserId: '10001',
              active: true,
              version: 0,
              username: 'alice',
              displayName: 'Alice',
              email: null,
              roles: [],
              syncedAt: new Date(),
            },
          ],
        }),
      }),
    }),
  };
}

describe('WorkbenchSdkBridge', () => {
  it('仅当 WORKBENCH_APPLICATION_ID 为纯数字时调用 readBrowserUser，非数字时安全跳过', async () => {
    const readBrowserUser = vi.fn().mockResolvedValue({
      userId: '10001',
      username: 'alice',
      displayName: 'Alice',
    });
    const sdkStub = { readBrowserUser } as unknown as WorkbenchClient;

    // 1. 非数字（未配置或误填字符串）不调用 readBrowserUser
    const bridgeInvalid = new WorkbenchSdkBridge(
      makeConfig({
        WORKBENCH_ORIGIN: 'https://wb.local',
        WORKBENCH_CLIENT_ID: 'workbench-workflow',
      }),
      makeDbStub() as never,
      sdkStub,
    );
    await expect(bridgeInvalid.authenticateRequest({})).resolves.toBeNull();
    expect(readBrowserUser).not.toHaveBeenCalled();

    // 2. 纯数字 WORKBENCH_APPLICATION_ID 正常调用并复用注入的 Singleton
    const bridgeValid = new WorkbenchSdkBridge(
      makeConfig({
        WORKBENCH_ORIGIN: 'https://wb.local',
        WORKBENCH_APPLICATION_ID: '987654321',
        WORKBENCH_CLIENT_ID: 'workbench-workflow',
      }),
      makeDbStub() as never,
      sdkStub,
    );
    const identity = await bridgeValid.authenticateRequest({});
    expect(identity?.userId).toBe('10001');
    expect(readBrowserUser).toHaveBeenCalledWith({}, '987654321');
  });

  it('resolveAgentPlatform 缓存离线委托 DelegatedGatewayCaller 并在驱逐后重新换票', async () => {
    const delegatedCaller = {
      forApp: () => ({ request: vi.fn() }),
      callAction: vi.fn(),
    };
    const asDelegatedUser = vi.fn().mockResolvedValue(delegatedCaller);
    const sdkStub = { asDelegatedUser } as unknown as WorkbenchClient;

    const bridge = new WorkbenchSdkBridge(
      makeConfig({ WORKBENCH_ORIGIN: 'https://wb.local' }),
      makeDbStub() as never,
      sdkStub,
    );

    const grantId = '00000000-0000-4000-8000-000000000001';
    await bridge.resolveAgentPlatform({ offlineGrantId: grantId }, ['agents.invoke']);
    await bridge.resolveAgentPlatform({ offlineGrantId: grantId }, ['agents.invoke']);
    expect(asDelegatedUser).toHaveBeenCalledTimes(1);

    bridge.evictDelegatedCaller(grantId);
    await bridge.resolveAgentPlatform({ offlineGrantId: grantId }, ['agents.invoke']);
    expect(asDelegatedUser).toHaveBeenCalledTimes(2);
  });

  it('listInboxExecutions 兼容数组与 { items } / { executions } 包装结构', async () => {
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: [{ version: 2, status: 'sent', recipientUserId: null }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ version: '3', status: 'uncertain', recipientUserId: '10001' }],
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              executions: [{ version: 4, status: 'completed' }],
            },
          }),
          { status: 200 },
        ),
      );

    const sdkStub = {
      asService: () => ({
        forApp: () => ({ request: requestMock }),
      }),
    } as unknown as WorkbenchClient;

    const bridge = new WorkbenchSdkBridge(
      makeConfig({ WORKBENCH_ORIGIN: 'https://wb.local' }),
      makeDbStub() as never,
      sdkStub,
    );

    expect(await bridge.listInboxExecutions('101')).toMatchObject([
      { version: 2, status: 'sent' },
    ]);
    expect(await bridge.listInboxExecutions('101')).toMatchObject([
      { version: 3, status: 'uncertain', recipientUserId: '10001' },
    ]);
    expect(await bridge.listInboxExecutions('101')).toMatchObject([
      { version: 4, status: 'completed' },
    ]);
  });

  it('listOrgRoles 兼容平台返回的 roleName 与 name 字段', async () => {
    const requestMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 0,
          data: [
            { id: '900000000000000003', roleName: 'Default User' },
            { roleId: 'r2', name: 'Operator' },
          ],
        }),
        { status: 200 },
      ),
    );
    const sdkStub = {
      asService: () => ({
        forApp: () => ({ request: requestMock }),
      }),
    } as unknown as WorkbenchClient;

    const bridge = new WorkbenchSdkBridge(
      makeConfig({ WORKBENCH_ORIGIN: 'https://wb.local' }),
      makeDbStub() as never,
      sdkStub,
    );

    await expect(bridge.listOrgRoles()).resolves.toEqual([
      { roleId: '900000000000000003', name: 'Default User', description: undefined },
      { roleId: 'r2', name: 'Operator', description: undefined },
    ]);
  });

  it('createOfflineDelegation 兼容平台返回 expiresAt: null', async () => {
    const requestMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            requestId: 'f40b4cf1-7f23-4dbd-b1c0-7809888208cd',
            expiresAt: null,
            status: 'pending',
          },
        }),
        { status: 200 },
      ),
    );
    const sdkStub = {
      asService: () => ({
        forApp: () => ({ request: requestMock }),
      }),
    } as unknown as WorkbenchClient;

    const bridge = new WorkbenchSdkBridge(
      makeConfig({ WORKBENCH_ORIGIN: 'https://wb.local' }),
      makeDbStub() as never,
      sdkStub,
    );

    await expect(
      bridge.createOfflineDelegation({
        description: '工作流后台自动执行',
        resourceRef: 'wf-1',
        scopes: ['agents.invoke'],
        expiresInDays: 90,
      }),
    ).resolves.toEqual({
      requestId: 'f40b4cf1-7f23-4dbd-b1c0-7809888208cd',
      expiresAt: undefined,
    });
  });
});
