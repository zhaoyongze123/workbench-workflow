import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

interface FieldIdentifierPopoverProps {
  name: string
  error?: string | null
  disabled?: boolean
  onNameChange: (nextName: string) => void
  onRegenerate?: () => void
  canRegenerate?: boolean
  triggerLabel?: string
}

/**
 * 将英文技术标识收纳到官方 shadcn Popover 中，
 * 默认主行仅展示中文业务名称，按需点击齿轮图标查看或手动修改变量标识。
 */
export function FieldIdentifierPopover({
  name,
  error,
  disabled,
  onNameChange,
  onRegenerate,
  canRegenerate = true,
  triggerLabel = '变量标识设置',
}: FieldIdentifierPopoverProps) {
  return (
    <TooltipProvider delayDuration={300}>
      <Popover>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                aria-label={triggerLabel}
                className={cn(
                  'size-7 shrink-0',
                  error
                    ? 'text-destructive hover:text-destructive'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                disabled={disabled}
                size='icon-sm'
                type='button'
                variant='ghost'
              >
                <SlidersHorizontal className='size-3.5' />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side='top'>
            {error ? error : `变量标识：${name || '未设置'}`}
          </TooltipContent>
        </Tooltip>

        <PopoverContent align='end' className='w-72 p-3'>
          <Field className='gap-1.5'>
            <div className='flex items-center justify-between gap-2'>
              <FieldLabel className='text-xs'>变量标识（英文）</FieldLabel>
              {onRegenerate && (
                <Button
                  className='h-6 px-1.5 text-[11px] text-muted-foreground'
                  disabled={disabled || !canRegenerate}
                  onClick={onRegenerate}
                  size='sm'
                  type='button'
                  variant='ghost'
                >
                  <RotateCcw className='size-3' />
                  重新生成
                </Button>
              )}
            </div>
            <Input
              aria-invalid={Boolean(error)}
              aria-label='变量标识'
              className={cn(
                'h-8 font-mono text-xs',
                error && 'border-destructive focus-visible:ring-destructive/20'
              )}
              disabled={disabled}
              onChange={(event) => onNameChange(event.target.value.trim())}
              placeholder='如 final_report'
              value={name}
            />
            {error ? (
              <p className='text-[11px] text-destructive'>{error}</p>
            ) : (
              <p className='text-[11px] text-muted-foreground'>
                用于底层流程表达式引用，修改业务名称时若未手动改过会自动同步。
              </p>
            )}
          </Field>
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  )
}
