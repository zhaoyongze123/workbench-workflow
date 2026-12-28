import { useState, type ReactNode } from 'react'
import {
  AlertCircle,
  Bot,
  Check,
  ChevronsUpDown,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { presentApiError } from '@/lib/error-presenter'
import { cn } from '@/lib/utils'
import { useAgentsQuery } from '@/features/operations/queries'

interface AgentSelectorProps {
  value: string
  onChange: (agentCode: string) => void
  id?: string
  labelAction?: ReactNode
}

/**
 * Workbench Agent 选择器：使用官方 shadcn Combobox（Popover + Command）模式。
 * 当平台 Agent 目录未开放、无权限、限流、超时或连接失败时，展示业务可读状态并只读保留已有配置。
 */
export function AgentSelector({
  value,
  onChange,
  id = 'agent-selector',
  labelAction,
}: AgentSelectorProps) {
  const agentsQuery = useAgentsQuery()
  const agents = agentsQuery.data ?? []
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  const selectedAgent = agents.find((agent) => agent.code === value)
  const preservedValue = value.trim()

  const presentedError = agentsQuery.isError
    ? presentApiError(agentsQuery.error)
    : null
  const isUnsupported = presentedError?.code === 'CAPABILITY_UNSUPPORTED'
  const isAuthIssue =
    presentedError?.code === 'AUTH_EXPIRED' ||
    presentedError?.code === 'WORKBENCH_AUTH_REQUIRED' ||
    presentedError?.code === 'APP_UNAUTHORIZED' ||
    presentedError?.code === 'USER_FORBIDDEN'

  const renderPreservedBadge = () =>
    preservedValue ? (
      <div className='bg-muted/50 text-foreground flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs'>
        <span className='flex min-w-0 items-center gap-1.5'>
          <Bot className='text-muted-foreground size-3.5 shrink-0' />
          <span className='truncate font-mono'>{preservedValue}</span>
        </span>
        <span className='text-muted-foreground shrink-0 text-[11px]'>
          已保留现有配置
        </span>
      </div>
    ) : null

  return (
    <Field className='gap-1.5'>
      <div className='flex items-center justify-between gap-2'>
        <FieldLabel className='text-xs' htmlFor={id}>
          执行 Agent
          <span className='text-destructive' aria-hidden='true'>
            *
          </span>
        </FieldLabel>
        {labelAction}
      </div>

      {agentsQuery.isPending ? (
        <div className='space-y-1.5'>
          <Button
            className='h-9 w-full justify-start gap-2 px-3 font-normal'
            disabled
            id={id}
            type='button'
            variant='outline'
          >
            <Loader2 className='text-muted-foreground size-4 animate-spin' />
            <span className='text-muted-foreground text-sm'>
              正在加载 Agent 目录…
            </span>
          </Button>
          {renderPreservedBadge()}
        </div>
      ) : presentedError ? (
        <div className='space-y-1.5'>
          <div
            className={cn(
              'flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs',
              isUnsupported
                ? 'bg-muted/40 text-muted-foreground'
                : 'border-destructive/30 bg-destructive/5 text-destructive'
            )}
            role={isUnsupported ? 'status' : 'alert'}
          >
            <span className='flex items-start gap-1.5'>
              {isAuthIssue ? (
                <ShieldAlert className='mt-0.5 size-3.5 shrink-0' />
              ) : (
                <AlertCircle className='mt-0.5 size-3.5 shrink-0' />
              )}
              <span>{presentedError.message}</span>
            </span>
            {presentedError.retryable && (
              <Button
                className='h-6 shrink-0 px-2 text-xs'
                onClick={() => void agentsQuery.refetch()}
                size='sm'
                type='button'
                variant='outline'
              >
                <RefreshCw className='mr-1 size-3' />
                重试
              </Button>
            )}
          </div>
          {renderPreservedBadge()}
        </div>
      ) : agents.length === 0 ? (
        <div className='space-y-1.5'>
          <div
            className='bg-muted/40 text-muted-foreground flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs'
            role='status'
          >
            <span>暂无可用 Agent</span>
            <Button
              className='h-6 px-2 text-xs'
              onClick={() => void agentsQuery.refetch()}
              size='sm'
              type='button'
              variant='ghost'
            >
              <RefreshCw className='mr-1 size-3' />
              刷新
            </Button>
          </div>
          {renderPreservedBadge()}
        </div>
      ) : (
        <div className='space-y-1.5'>
          <Popover onOpenChange={setOpen} open={open}>
            <PopoverTrigger asChild>
              <Button
                aria-expanded={open}
                className={cn(
                  'h-auto min-h-9 w-full justify-between px-3 py-1.5 text-left font-normal',
                  preservedValue && !selectedAgent && 'border-amber-500/60'
                )}
                id={id}
                role='combobox'
                type='button'
                variant='outline'
              >
                <div className='flex min-w-0 items-center gap-2'>
                  <Bot className='text-muted-foreground size-4 shrink-0' />
                  {selectedAgent ? (
                    <div className='min-w-0'>
                      <div className='truncate text-sm font-medium'>
                        {selectedAgent.name}
                      </div>
                      <div className='text-muted-foreground truncate text-[11px]'>
                        {selectedAgent.role} · {selectedAgent.code}
                      </div>
                    </div>
                  ) : preservedValue ? (
                    <div className='flex min-w-0 flex-1 items-center justify-between gap-2'>
                      <span className='truncate font-mono text-sm font-medium'>
                        {preservedValue}
                      </span>
                      <Badge
                        className='shrink-0 border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] font-normal text-amber-700 dark:text-amber-400'
                        variant='outline'
                      >
                        未在目录中
                      </Badge>
                    </div>
                  ) : (
                    <span className='text-muted-foreground text-sm'>
                      选择 Agent…
                    </span>
                  )}
                </div>
                <ChevronsUpDown className='text-muted-foreground size-3.5 shrink-0' />
              </Button>
            </PopoverTrigger>
            <PopoverContent align='start' className='w-80 p-0'>
              <Command>
                <CommandInput
                  onValueChange={setSearch}
                  placeholder='搜索 Agent…'
                  value={search}
                />
                <CommandList>
                  <CommandEmpty>未找到匹配的 Agent</CommandEmpty>
                  <CommandGroup heading='可用 Agent'>
                    {agents.map((agent) => {
                      const isSelected = agent.code === value
                      return (
                        <CommandItem
                          key={agent.code}
                          onSelect={() => {
                            onChange(agent.code)
                            setOpen(false)
                            setSearch('')
                          }}
                          value={`${agent.name} ${agent.code} ${agent.role}`}
                        >
                          <Check
                            className={cn(
                              'size-3.5 shrink-0',
                              isSelected ? 'opacity-100' : 'opacity-0'
                            )}
                          />
                          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                            <div className='flex items-center justify-between gap-2'>
                              <span className='truncate text-xs font-medium'>
                                {agent.name}
                              </span>
                              <span className='text-muted-foreground shrink-0 font-mono text-[10px]'>
                                {agent.code}
                              </span>
                            </div>
                            {agent.role && (
                              <span className='text-muted-foreground truncate text-[11px]'>
                                {agent.role}
                              </span>
                            )}
                          </div>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          {preservedValue && !selectedAgent && (
            <p
              className='flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400'
              role='alert'
            >
              <AlertCircle className='mt-0.5 size-3.5 shrink-0' />
              <span>
                当前配置的「{preservedValue}」不在 Workbench 可用目录中，运行将会失败，请重新选择
              </span>
            </p>
          )}
        </div>
      )}
    </Field>
  )
}
