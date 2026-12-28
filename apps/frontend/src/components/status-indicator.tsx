import {
  CheckCircle2,
  Clock,
  PauseCircle,
  XCircle,
} from 'lucide-react'
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'
import { runStatusLabel, taskStatusLabel } from '@/features/operations/run-status'

export type SemanticTone = 'success' | 'running' | 'warning' | 'danger' | 'neutral'

export function resolveStatusTone(status: string | null | undefined): SemanticTone {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'RUNNING':
    case 'IN_PROGRESS':
      return 'running'
    case 'PAUSED':
    case 'WAITING_HUMAN':
    case 'SCHEDULED':
    case 'PENDING':
    case 'READY_FOR_RERUN':
      return 'warning'
    case 'FAILED':
    case 'FAILED_WITH_TERMINAL_ERROR':
    case 'TERMINATED':
    case 'TIMED_OUT':
    case 'CANCELLED':
    case 'CANCELED':
      return 'danger'
    default:
      return 'neutral'
  }
}

const TONE_CLASSES: Record<SemanticTone, string> = {
  success: 'text-emerald-700 dark:text-emerald-400',
  running: 'text-blue-700 dark:text-blue-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-red-700 dark:text-red-400',
  neutral: 'text-muted-foreground',
}

/**
 * 语义状态指示器（无胶囊边框堆砌，以明确图标 + 中文标签 + 语义色传达运行与任务状态）。
 */
export function StatusIndicator({
  status,
  kind = 'run',
  className,
}: {
  status: string | null | undefined
  kind?: 'run' | 'task'
  className?: string
}) {
  const tone = resolveStatusTone(status)
  const label =
    kind === 'task'
      ? taskStatusLabel(status ?? null)
      : runStatusLabel(status ?? '')

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap',
        TONE_CLASSES[tone],
        className
      )}
    >
      {tone === 'success' && <CheckCircle2 className='size-3.5 shrink-0' />}
      {tone === 'running' && (
        <span className='relative flex size-3.5 shrink-0 items-center justify-center'>
          <motion.span
            animate={{ scale: [1, 2.2], opacity: [0.65, 0] }}
            aria-hidden='true'
            className='absolute size-2 rounded-full bg-blue-500'
            transition={{
              duration: 1.6,
              ease: 'easeOut',
              repeat: Infinity,
            }}
          />
          <span className='relative size-2 rounded-full bg-blue-600 dark:bg-blue-400' />
        </span>
      )}
      {tone === 'warning' &&
        (status === 'PAUSED' ? (
          <PauseCircle className='size-3.5 shrink-0' />
        ) : (
          <Clock className='size-3.5 shrink-0' />
        ))}
      {tone === 'danger' && <XCircle className='size-3.5 shrink-0' />}
      {tone === 'neutral' && <Clock className='size-3.5 shrink-0' />}
      <span>{label}</span>
    </span>
  )
}
