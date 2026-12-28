import { ApiError } from './api-client'

export type ErrorActionHint = 'retry' | 'relogin' | 'contact_admin' | 'none'

export interface PresentedError {
  code: string
  message: string
  retryable: boolean
  actionHint: ErrorActionHint
}

const CODE_MESSAGES: Record<string, string> = {
  CAPABILITY_UNSUPPORTED: '该平台能力暂未在 Workbench 平台开放，请联系管理员确认排期',
  APP_UNAUTHORIZED: '当前应用未获得 Workbench 平台授权，请联系管理员检查应用权限',
  USER_FORBIDDEN: '当前账号无权访问该资源，请联系管理员开通权限',
  WORKFLOW_FORBIDDEN: '无权访问其他用户的工作流资源',
  AUTH_EXPIRED: 'Workbench 登录状态已过期，请重新登录后再试',
  WORKBENCH_AUTH_REQUIRED: '需要通过 Workbench SSO 登录后才能继续操作',
  WORKBENCH_UNAUTHENTICATED: '需要通过 Workbench SSO 登录后才能继续操作',
  NETWORK_ERROR: '网络连接异常，请检查服务状态后重试',
  TIMEOUT: '服务响应超时，请稍后重试',
  RATE_LIMITED: '请求过于频繁，请稍后再试',
  UPSTREAM_ERROR: 'Workbench 平台服务暂时不可用，请稍后重试',
  RESOURCE_NOT_FOUND: '请求的 Workbench 资源不存在或未对当前应用开放，请检查配置后重试',
  INVALID_REQUEST: '请求参数不符合 Workbench 平台要求，请检查配置后重试',
  CONTRACT_MISMATCH: '平台返回格式与预期不匹配，请联系技术人员排查',
}

function sanitizeText(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, '[内部地址已脱敏]')
    .replace(/\bat\s+\S+\s+\([^)]+\)/g, '')
    .trim()
}

export function presentApiError(error: unknown): PresentedError {
  if (error instanceof ApiError) {
    const code = error.code ?? ''
    if (code && CODE_MESSAGES[code]) {
      const customMessage =
        code === 'RESOURCE_NOT_FOUND' || code === 'INVALID_REQUEST'
          ? sanitizeText(error.message) || CODE_MESSAGES[code]
          : CODE_MESSAGES[code]
      return {
        code,
        message: customMessage,
        retryable:
          error.retryable ??
          ['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_ERROR'].includes(code),
        actionHint:
          (error.actionHint as ErrorActionHint | undefined) ??
          (code === 'AUTH_EXPIRED' || code === 'WORKBENCH_AUTH_REQUIRED'
            ? 'relogin'
            : code === 'RESOURCE_NOT_FOUND' || code === 'INVALID_REQUEST'
              ? 'none'
              : ['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_ERROR'].includes(code)
                ? 'retry'
                : 'contact_admin'),
      }
    }
    if (error.status === 501) {
      return {
        code: 'CAPABILITY_UNSUPPORTED',
        message: CODE_MESSAGES.CAPABILITY_UNSUPPORTED,
        retryable: false,
        actionHint: 'contact_admin',
      }
    }
    if (error.status === 401) {
      return {
        code: 'AUTH_EXPIRED',
        message: CODE_MESSAGES.AUTH_EXPIRED,
        retryable: false,
        actionHint: 'relogin',
      }
    }
    if (error.status === 403) {
      return {
        code: 'USER_FORBIDDEN',
        message: CODE_MESSAGES.USER_FORBIDDEN,
        retryable: false,
        actionHint: 'contact_admin',
      }
    }
    if (error.status === 429) {
      return {
        code: 'RATE_LIMITED',
        message: CODE_MESSAGES.RATE_LIMITED,
        retryable: true,
        actionHint: 'retry',
      }
    }
    if (error.status === 504 || error.status === 408) {
      return {
        code: 'TIMEOUT',
        message: CODE_MESSAGES.TIMEOUT,
        retryable: true,
        actionHint: 'retry',
      }
    }
    if (error.status >= 500 || error.status === 0) {
      return {
        code: code || 'UPSTREAM_ERROR',
        message: sanitizeText(error.message) || CODE_MESSAGES.UPSTREAM_ERROR,
        retryable: error.retryable ?? true,
        actionHint: 'retry',
      }
    }
    return {
      code: code || 'REQUEST_ERROR',
      message: sanitizeText(error.message) || '操作失败，请检查输入后重试',
      retryable: false,
      actionHint: 'none',
    }
  }

  return {
    code: 'NETWORK_ERROR',
    message: CODE_MESSAGES.NETWORK_ERROR,
    retryable: true,
    actionHint: 'retry',
  }
}
