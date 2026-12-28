import { WorkbenchError } from '@basilos-ai/workbench-sdk';
import { describe, expect, it } from 'vitest';
import {
  PlatformIntegrationError,
  classifyPlatformError,
  sanitizePlatformMessage,
} from './platform-error.js';
import { UnsupportedCapabilityError } from './workbench.port.js';

describe('classifyPlatformError', () => {
  it('覆盖全部 9 类平台异常、可重试标记与 HTTP 状态码', () => {
    const cases: Array<{
      err: unknown;
      code: string;
      status: number;
      retryable: boolean;
    }> = [
      {
        err: new UnsupportedCapabilityError('agent.list'),
        code: 'CAPABILITY_UNSUPPORTED',
        status: 501,
        retryable: false,
      },
      {
        err: new WorkbenchError('insufficient_scope', 'missing scope', 403),
        code: 'APP_UNAUTHORIZED',
        status: 403,
        retryable: false,
      },
      {
        err: new WorkbenchError('identity_not_allowed', 'forbidden', 403),
        code: 'USER_FORBIDDEN',
        status: 403,
        retryable: false,
      },
      {
        err: new WorkbenchError('invalid_token', 'expired', 401),
        code: 'AUTH_EXPIRED',
        status: 401,
        retryable: false,
      },
      {
        err: new WorkbenchError('network_error', 'connect ECONNREFUSED https://internal.local:8443/token'),
        code: 'NETWORK_ERROR',
        status: 503,
        retryable: true,
      },
      {
        err: Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
        code: 'TIMEOUT',
        status: 504,
        retryable: true,
      },
      {
        err: new WorkbenchError('http_error', 'too many requests', 429),
        code: 'RATE_LIMITED',
        status: 429,
        retryable: true,
      },
      {
        err: new WorkbenchError('http_error', 'bad gateway', 502),
        code: 'UPSTREAM_ERROR',
        status: 502,
        retryable: true,
      },
      {
        err: new WorkbenchError('invalid_response', 'bad json'),
        code: 'CONTRACT_MISMATCH',
        status: 502,
        retryable: false,
      },
    ];

    for (const item of cases) {
      const result = classifyPlatformError(item.err);
      expect(result).not.toBeNull();
      expect(result?.code).toBe(item.code);
      expect(result?.httpStatus).toBe(item.status);
      expect(result?.retryable).toBe(item.retryable);
      // 脱敏校验：绝不泄露内部 URL 或堆栈
      expect(result?.message).not.toContain('http://');
      expect(result?.message).not.toContain('https://');
      expect(result?.message).not.toContain('at ');
    }
  });

  it('支持直接识别 PlatformIntegrationError 与底层 fetch 网络错误', () => {
    const custom = new PlatformIntegrationError('RATE_LIMITED');
    expect(classifyPlatformError(custom)?.httpStatus).toBe(429);

    const netErr = new TypeError('fetch failed: ECONNREFUSED 10.0.0.5:8080');
    const netClassified = classifyPlatformError(netErr);
    expect(netClassified?.code).toBe('NETWORK_ERROR');
    expect(netClassified?.retryable).toBe(true);
    expect(netClassified?.message).not.toContain('10.0.0.5');

    const notFound = classifyPlatformError(
      new WorkbenchError('http_error', 'status 404', 404),
    );
    expect(notFound?.code).toBe('RESOURCE_NOT_FOUND');
    expect(notFound?.httpStatus).toBe(404);
    expect(notFound?.retryable).toBe(false);

    for (const status of [400, 409, 422]) {
      const classified = classifyPlatformError(
        new WorkbenchError('http_error', `status ${status}`, status),
      );
      expect(classified?.code).toBe('INVALID_REQUEST');
      expect(classified?.httpStatus).toBe(400);
      expect(classified?.retryable).toBe(false);
    }

    expect(
      sanitizePlatformMessage('bad input at https://internal.local/v1 at fn (file.ts:1:2)'),
    ).toBe('bad input at');
    expect(sanitizePlatformMessage('https://only-url.local/path')).toBeUndefined();
  });
});
