import { HttpStatus } from '@nestjs/common';
import { WorkbenchError } from '@basilos-ai/workbench-sdk';
import { UnsupportedCapabilityError } from './workbench.port.js';

export type PlatformErrorCode =
  | 'CAPABILITY_UNSUPPORTED'
  | 'APP_UNAUTHORIZED'
  | 'USER_FORBIDDEN'
  | 'AUTH_EXPIRED'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'RESOURCE_NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'CONTRACT_MISMATCH';

export type PlatformActionHint = 'retry' | 'relogin' | 'contact_admin' | 'none';

export interface ClassifiedPlatformError {
  code: PlatformErrorCode;
  httpStatus: number;
  message: string;
  retryable: boolean;
  actionHint: PlatformActionHint;
}

const DEFAULT_MESSAGES: Record<PlatformErrorCode, string> = {
  CAPABILITY_UNSUPPORTED: '该平台能力暂未在 Workbench 平台开放，请联系管理员确认平台排期',
  APP_UNAUTHORIZED: '当前应用未获得 Workbench 平台授权，请联系管理员检查应用权限配置',
  USER_FORBIDDEN: '当前账号无权访问该 Workbench 平台能力，请联系管理员开通权限',
  AUTH_EXPIRED: 'Workbench 平台登录或授权已过期，请重新登录后再试',
  NETWORK_ERROR: '无法连接到 Workbench 平台服务，请稍后重试',
  TIMEOUT: 'Workbench 平台响应超时，请稍后重试',
  RATE_LIMITED: 'Workbench 平台请求过于频繁，请稍后再试',
  UPSTREAM_ERROR: 'Workbench 平台服务暂时不可用，请稍后重试',
  RESOURCE_NOT_FOUND: '请求的 Workbench 资源不存在或未对当前应用开放，请检查配置后重试',
  INVALID_REQUEST: '请求参数不符合 Workbench 平台要求，请检查配置后重试',
  CONTRACT_MISMATCH: 'Workbench 平台返回格式与契约不匹配，请联系技术人员排查',
};

const HTTP_STATUS_MAP: Record<PlatformErrorCode, number> = {
  CAPABILITY_UNSUPPORTED: HttpStatus.NOT_IMPLEMENTED,
  APP_UNAUTHORIZED: HttpStatus.FORBIDDEN,
  USER_FORBIDDEN: HttpStatus.FORBIDDEN,
  AUTH_EXPIRED: HttpStatus.UNAUTHORIZED,
  NETWORK_ERROR: HttpStatus.SERVICE_UNAVAILABLE,
  TIMEOUT: HttpStatus.GATEWAY_TIMEOUT,
  RATE_LIMITED: HttpStatus.TOO_MANY_REQUESTS,
  UPSTREAM_ERROR: HttpStatus.BAD_GATEWAY,
  RESOURCE_NOT_FOUND: HttpStatus.NOT_FOUND,
  INVALID_REQUEST: HttpStatus.BAD_REQUEST,
  CONTRACT_MISMATCH: HttpStatus.BAD_GATEWAY,
};

const ACTION_HINT_MAP: Record<PlatformErrorCode, PlatformActionHint> = {
  CAPABILITY_UNSUPPORTED: 'contact_admin',
  APP_UNAUTHORIZED: 'contact_admin',
  USER_FORBIDDEN: 'contact_admin',
  AUTH_EXPIRED: 'relogin',
  NETWORK_ERROR: 'retry',
  TIMEOUT: 'retry',
  RATE_LIMITED: 'retry',
  UPSTREAM_ERROR: 'retry',
  RESOURCE_NOT_FOUND: 'none',
  INVALID_REQUEST: 'none',
  CONTRACT_MISMATCH: 'contact_admin',
};

const RETRYABLE_CODES = new Set<PlatformErrorCode>([
  'NETWORK_ERROR',
  'TIMEOUT',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
]);

export class PlatformIntegrationError extends Error {
  readonly code: PlatformErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly actionHint: PlatformActionHint;

  constructor(code: PlatformErrorCode, message?: string) {
    const safeMessage = message?.trim() || DEFAULT_MESSAGES[code];
    super(safeMessage);
    this.name = 'PlatformIntegrationError';
    this.code = code;
    this.httpStatus = HTTP_STATUS_MAP[code];
    this.retryable = RETRYABLE_CODES.has(code);
    this.actionHint = ACTION_HINT_MAP[code];
  }
}

export function makePlatformError(
  code: PlatformErrorCode,
  customMessage?: string,
): ClassifiedPlatformError {
  return {
    code,
    httpStatus: HTTP_STATUS_MAP[code],
    message: customMessage?.trim() || DEFAULT_MESSAGES[code],
    retryable: RETRYABLE_CODES.has(code),
    actionHint: ACTION_HINT_MAP[code],
  };
}

export function sanitizePlatformMessage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bat\s+\S+\s+\([^)]+\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 200);
}

export function classifyHttpStatus(status: number): PlatformErrorCode {
  if (status === 401) return 'AUTH_EXPIRED';
  if (status === 403) return 'APP_UNAUTHORIZED';
  if (status === 404) return 'RESOURCE_NOT_FOUND';
  if (status === 400 || status === 409 || status === 422) return 'INVALID_REQUEST';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 501) return 'CAPABILITY_UNSUPPORTED';
  if (status === 408 || status === 504) return 'TIMEOUT';
  if (status >= 500) return 'UPSTREAM_ERROR';
  return 'CONTRACT_MISMATCH';
}

export function classifyPlatformError(
  error: unknown,
): ClassifiedPlatformError | null {
  if (error instanceof PlatformIntegrationError) {
    return {
      code: error.code,
      httpStatus: error.httpStatus,
      message: error.message,
      retryable: error.retryable,
      actionHint: error.actionHint,
    };
  }

  if (error instanceof UnsupportedCapabilityError) {
    return makePlatformError('CAPABILITY_UNSUPPORTED');
  }

  if (error instanceof WorkbenchError) {
    switch (error.code) {
      case 'unsupported_feature':
        return makePlatformError('CAPABILITY_UNSUPPORTED');
      case 'invalid_token':
        return makePlatformError('AUTH_EXPIRED');
      case 'insufficient_scope':
      case 'consent_required':
      case 'configuration_error':
        return makePlatformError('APP_UNAUTHORIZED');
      case 'identity_not_allowed':
        return makePlatformError('USER_FORBIDDEN');
      case 'network_error':
        return makePlatformError('NETWORK_ERROR');
      case 'invalid_response':
      case 'invalid_manifest':
        return makePlatformError('CONTRACT_MISMATCH');
      case 'http_error':
        return makePlatformError(classifyHttpStatus(error.status ?? 502));
      default:
        return makePlatformError('UPSTREAM_ERROR');
    }
  }

  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return makePlatformError('TIMEOUT');
    }
    const lower = error.message.toLowerCase();
    if (
      error.name === 'TypeError' ||
      lower.includes('fetch failed') ||
      lower.includes('econnrefused') ||
      lower.includes('enotfound') ||
      lower.includes('econnreset')
    ) {
      return makePlatformError('NETWORK_ERROR');
    }
  }

  return null;
}
