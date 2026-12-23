export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[] = [],
    readonly code?: string
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** 统一请求封装：解析后端错误 message/code/issues，保持真实错误透传 */
export async function apiRequest<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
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
      typeof record.code === 'string' ? record.code : undefined
    )
  }
  return payload as T
}
