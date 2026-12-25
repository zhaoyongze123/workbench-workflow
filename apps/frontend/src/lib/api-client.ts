export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[] = [],
    readonly code?: string,
    readonly retryable?: boolean,
    readonly actionHint?: string
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** 统一请求封装：解析后端标准错误与网络异常，绝不暴露底层堆栈或敏感地址 */
export async function apiRequest<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ApiError(
        '请求超时，请稍后重试',
        504,
        [],
        'TIMEOUT',
        true,
        'retry'
      )
    }
    throw new ApiError(
      '网络连接异常，请检查服务状态后重试',
      0,
      [],
      'NETWORK_ERROR',
      true,
      'retry'
    )
  }

  const text = await response.text()
  let payload: unknown = undefined
  if (text.length > 0) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = text
    }
  }
  if (!response.ok) {
    const record =
      payload !== null && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {}
    const baseMessage =
      typeof record.message === 'string'
        ? record.message
        : `请求失败 (HTTP ${response.status})`
    const rawIssues = Array.isArray(record.issues)
      ? record.issues
          .map((item) =>
            typeof item === 'string'
              ? item
              : item && typeof item === 'object' && 'message' in item
                ? String((item as { message: unknown }).message)
                : null
          )
          .filter((item): item is string => item !== null)
      : []
    throw new ApiError(
      baseMessage,
      response.status,
      rawIssues,
      typeof record.code === 'string' ? record.code : undefined,
      typeof record.retryable === 'boolean' ? record.retryable : undefined,
      typeof record.actionHint === 'string' ? record.actionHint : undefined
    )
  }
  return payload as T
}
