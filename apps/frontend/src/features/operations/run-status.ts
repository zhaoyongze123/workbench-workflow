export type BadgeVariant =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'

export function runStatusLabel(status: string): string {
  switch (status) {
    case 'COMPLETED':
      return '已完成'
    case 'RUNNING':
      return '运行中'
    case 'WAITING_HUMAN':
      return '等待人工确认'
    case 'PAUSED':
      return '已暂停'
    case 'SCHEDULED':
    case 'PENDING':
      return '等待中'
    case 'FAILED':
      return '失败'
    case 'TERMINATED':
      return '已终止'
    case 'TIMED_OUT':
      return '超时'
    case 'CANCELLED':
    case 'CANCELED':
      return '已取消'
    default:
      return status || '未知'
  }
}

export function runStatusVariant(status: string): BadgeVariant {
  switch (status) {
    case 'COMPLETED':
      return 'default'
    case 'RUNNING':
    case 'WAITING_HUMAN':
    case 'PAUSED':
    case 'SCHEDULED':
    case 'PENDING':
      return 'secondary'
    case 'FAILED':
    case 'TERMINATED':
    case 'TIMED_OUT':
    case 'CANCELLED':
    case 'CANCELED':
      return 'destructive'
    default:
      return 'outline'
  }
}

export function taskStatusLabel(status: string | null): string {
  switch (status) {
    case 'COMPLETED':
      return '已完成'
    case 'IN_PROGRESS':
      return '执行中'
    case 'SCHEDULED':
    case 'READY_FOR_RERUN':
      return '等待调度'
    case 'FAILED':
    case 'FAILED_WITH_TERMINAL_ERROR':
      return '失败'
    case 'TIMED_OUT':
      return '超时'
    case 'TERMINATED':
      return '已终止'
    case 'CANCELED':
    case 'CANCELLED':
      return '已取消'
    default:
      return status ?? '未知'
  }
}

export function taskStatusVariant(status: string | null): BadgeVariant {
  switch (status) {
    case 'COMPLETED':
      return 'default'
    case 'IN_PROGRESS':
    case 'SCHEDULED':
    case 'READY_FOR_RERUN':
      return 'secondary'
    case 'FAILED':
    case 'FAILED_WITH_TERMINAL_ERROR':
    case 'TIMED_OUT':
    case 'TERMINATED':
    case 'CANCELED':
    case 'CANCELLED':
      return 'destructive'
    default:
      return 'outline'
  }
}

export function sourceLabel(source: string): string {
  switch (source) {
    case 'manual':
      return '手动运行'
    case 'trigger':
      return '触发器'
    case 'webhook':
      return 'Webhook'
    case 'schedule':
      return '定时调度'
    case 'rerun':
      return '重新执行'
    case 'capability':
      return '能力调用'
    default:
      return source || '未知来源'
  }
}

export function isActiveRunStatus(status: string): boolean {
  return [
    'RUNNING',
    'WAITING_HUMAN',
    'PAUSED',
    'SCHEDULED',
    'PENDING',
    'UNKNOWN',
  ].includes(status)
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return '—'
  if (durationMs < 1000) return `${durationMs}ms`
  return `${(durationMs / 1000).toFixed(2)}s`
}

/** 运行中记录的 endTime 可能为 0，仅结束时间有效且不早于开始时间时计算耗时 */
export function durationBetween(
  startTime: number | null,
  endTime: number | null
): number | null {
  if (
    startTime === null ||
    endTime === null ||
    endTime <= 0 ||
    endTime < startTime
  ) {
    return null
  }
  return endTime - startTime
}

export function formatDateTime(value: string | number | Date): string {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'number'
        ? new Date(value)
        : new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function formatRelativeTime(value: string | number | Date): string {
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === 'number'
        ? value
        : new Date(value).getTime()
  if (Number.isNaN(ms)) return '—'
  const diff = Date.now() - ms
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return '刚刚'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return formatDateTime(value)
}
