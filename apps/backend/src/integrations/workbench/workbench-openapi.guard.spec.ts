import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WorkbenchOpenApiGuard } from './workbench-openapi.guard.js';
import type { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';

describe('WorkbenchOpenApiGuard', () => {
  it('正确读取 SDK beta.12 元数据键 workbench:sdk:scope 与 workbench:sdk:identities', async () => {
    const handler = function testHandler() {};
    class TestController {}
    const reflector = new Reflector();
    Reflect.defineMetadata(
      'workbench:sdk:scope',
      { code: 'workflow.execute', id: 'workflow.retry' },
      handler,
    );
    Reflect.defineMetadata(
      'workbench:sdk:identities',
      ['user_delegated'],
      handler,
    );

    const verifyMock = vi.fn().mockResolvedValue({ subject: '10001' });
    const bridge = {
      verifyOpenApiRequest: verifyMock,
    } as unknown as WorkbenchSdkBridge;

    const guard = new WorkbenchOpenApiGuard(reflector, bridge);
    const req: Record<string, unknown> = {
      headers: {},
      method: 'POST',
      path: '/api/open/notifications/runs/retry',
    };
    const ctx = {
      getHandler: () => handler,
      getClass: () => TestController,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    const ok = await guard.canActivate(ctx);
    expect(ok).toBe(true);
    expect(verifyMock).toHaveBeenCalledWith(
      {},
      { scopes: ['workflow.execute'], identities: ['user_delegated'] },
      'workflow.retry',
      'POST',
    );
  });
});
