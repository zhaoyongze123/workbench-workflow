import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { SPRING_SNAPPY } from './motion-presets'

export type MorphActionState = 'idle' | 'loading' | 'success'

interface MorphActionButtonProps {
  state: MorphActionState
  idleLabel: string
  loadingLabel?: string
  successLabel?: string
  idleIcon?: ReactNode
  variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'default' | 'lg'
  disabled?: boolean
  onClick?: () => void
  className?: string
  type?: 'button' | 'submit' | 'reset'
}

/**
 * 多态变形按钮（参考 Motion Multi-State Button）：
 * 在空闲、加载与完成态之间以弹簧宽度 + 垂直模糊微位移平滑切换，并带 SVG 自绘对勾反馈。
 */
export function MorphActionButton({
  state,
  idleLabel,
  loadingLabel = '处理中…',
  successLabel = '已完成',
  idleIcon,
  variant = 'outline',
  size = 'sm',
  disabled,
  onClick,
  className,
  type = 'button',
}: MorphActionButtonProps) {
  const isBusy = state === 'loading'

  return (
    <motion.div
      className='inline-flex'
      layout
      transition={SPRING_SNAPPY}
      whileTap={disabled || isBusy ? undefined : { scale: 0.97 }}
    >
      <Button
        className={cn('overflow-hidden tabular-nums', className)}
        disabled={disabled || isBusy}
        onClick={onClick}
        size={size}
        type={type}
        variant={variant}
      >
        <AnimatePresence initial={false} mode='popLayout'>
          {state === 'loading' ? (
            <motion.span
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              className='inline-flex items-center gap-1.5'
              exit={{ opacity: 0, y: -6, filter: 'blur(2px)' }}
              initial={{ opacity: 0, y: 6, filter: 'blur(2px)' }}
              key='loading'
              transition={{ duration: 0.16 }}
            >
              <Spinner className='size-3.5' />
              <span>{loadingLabel}</span>
            </motion.span>
          ) : state === 'success' ? (
            <motion.span
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              className='inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400'
              exit={{ opacity: 0, y: -6, filter: 'blur(2px)' }}
              initial={{ opacity: 0, y: 6, filter: 'blur(2px)' }}
              key='success'
              transition={{ duration: 0.16 }}
            >
              <svg
                className='size-3.5'
                fill='none'
                stroke='currentColor'
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth='2.2'
                viewBox='0 0 16 16'
              >
                <motion.path
                  animate={{ pathLength: 1 }}
                  d='M3.5 8.5L6.5 11.5L12.5 4.5'
                  initial={{ pathLength: 0 }}
                  transition={{ duration: 0.22, ease: 'easeOut' }}
                />
              </svg>
              <span>{successLabel}</span>
            </motion.span>
          ) : (
            <motion.span
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              className='inline-flex items-center gap-1.5'
              exit={{ opacity: 0, y: -6, filter: 'blur(2px)' }}
              initial={{ opacity: 0, y: 6, filter: 'blur(2px)' }}
              key='idle'
              transition={{ duration: 0.16 }}
            >
              {idleIcon}
              <span>{idleLabel}</span>
            </motion.span>
          )}
        </AnimatePresence>
      </Button>
    </motion.div>
  )
}
