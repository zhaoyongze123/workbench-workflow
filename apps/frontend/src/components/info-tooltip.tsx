import type { ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export interface InfoTooltipProps {
  content: ReactNode
  ariaLabel?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  className?: string
}

/**
 * 统一渐进式披露提示组件：严格复用官方 shadcn/ui Tooltip，
 * 将非必要解释性文案收敛至悬浮提示中。
 */
export function InfoTooltip({
  content,
  ariaLabel = '查看说明',
  side = 'top',
  className,
}: InfoTooltipProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={ariaLabel}
          className={cn(
            'inline-flex shrink-0 items-center text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none',
            className
          )}
          type='button'
        >
          <CircleHelp className='size-3.5' />
        </button>
      </TooltipTrigger>
      <TooltipContent
        className='max-w-64 text-xs leading-relaxed'
        side={side}
      >
        {content}
      </TooltipContent>
    </Tooltip>
  )
}
