import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { cn } from '@/lib/utils'
import { SPRING_SNAPPY } from './motion-presets'

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  ariaLabel?: string
}

interface AnimatedSegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>
  value: T
  onValueChange: (value: T) => void
  layoutId: string
  className?: string
  size?: 'sm' | 'md'
}

/**
 * 共享元素滑块分段控制器：
 * 切换选项时，底层高光胶囊通过 layoutId + 紧致弹簧平滑滑过，兼具瞬时响应与视觉引导。
 */
export function AnimatedSegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  layoutId,
  className,
  size = 'sm',
}: AnimatedSegmentedControlProps<T>) {
  return (
    <div
      className={cn(
        'inline-flex items-center rounded-lg border bg-muted/40 p-0.5',
        className
      )}
      role='group'
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            aria-label={option.ariaLabel}
            aria-pressed={active}
            className={cn(
              'relative inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-xs',
              active
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
            key={option.value}
            onClick={() => onValueChange(option.value)}
            type='button'
          >
            {active && (
              <motion.span
                aria-hidden='true'
                className='absolute inset-0 rounded-md border border-border/60 bg-background shadow-xs'
                layoutId={layoutId}
                transition={SPRING_SNAPPY}
              />
            )}
            <span className='relative z-10 inline-flex items-center gap-1.5 tabular-nums'>
              {option.label}
            </span>
          </button>
        )
      })}
    </div>
  )
}
