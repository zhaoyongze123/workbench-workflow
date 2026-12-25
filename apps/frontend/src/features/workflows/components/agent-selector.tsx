import { useState } from 'react'
import {
  AlertCircle,
  Bot,
  Check,
  ChevronsUpDown,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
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
import { ApiError } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import { useAgentsQuery } from '@/features/operations/queries'

interface AgentSelectorProps {
  value: string
  onChange: (agentCode: string) => void
  id?: string
}

/**
 * Workbench Agent 选择器：使用官方 shadcn Combobox（Popover + Command）模式。
 * 当平台 Agent 目录未开放、无权限、连接失败或为空时，展示清晰状态并只读保留已有配置。
 */
export function AgentSelector({
  value,
  onChange,
  id = 'agent-selector',
}: AgentSelectorProps) {
  const agentsQuery = useAgentsQuery()
  const agents = agentsQuery.data ?? []
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  const selectedAgent = agents.find((agent) => agent.code === value)
  const preservedValue = value.trim()

  const apiError =
    agentsQuery.error instanceof ApiError ? agentsQuery.error : null
  const isUnsupported =
    apiError?.status === 501 || apiError?.code === 'CAPABILITY_UNSUPPORTED'
  const isUnauthorized = apiError?.status === 401 || apiError?.status === 403
  const isError = agentsQuery.isError && !isUnsupported && !isUnauthorized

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
      <FieldLabel className='text-xs' htmlFor={id}>
        执行 Agent
        <span className='text-destructive' aria-hidden='true'>
          *
        </span>
      </FieldLabel>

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
      ) : isUnsupported ? (
        <div className='space-y-1.5'>
          <div
            className='bg-muted/40 text-muted-foreground flex items-start gap-2 rounded-md border px-3 py-2 text-xs'
            role='status'
          >
            <AlertCircle className='mt-0.5 size-3.5 shrink-0' />
            <span>Agent 目录能力暂未在 Workbench 平台开放</span>
          </div>
          {renderPreservedBadge()}
        </div>
      ) : isUnauthorized ? (
        <div className='space-y-1.5'>
          <div
            className='border-destructive/30 bg-destructive/5 text-destructive flex items-start gap-2 rounded-md border px-3 py-2 text-xs'
            role='alert'
          >
            <ShieldAlert className='mt-0.5 size-3.5 shrink-0' />
            <span>无权限访问 Agent 目录，请确认 Workbench 登录状态或权限</span>
          </div>
          {renderPreservedBadge()}
        </div>
      ) : isError ? (
        <div className='space-y-1.5'>
          <div
            className='border-destructive/30 bg-destructive/5 text-destructive flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs'
            role='alert'
          >
            <span className='flex items-center gap-1.5'>
              <AlertCircle className='size-3.5 shrink-0' />
              <span>Agent 目录加载失败</span>
            </span>
            <Button
              className='h-6 px-2 text-xs'
              onClick={() => void agentsQuery.refetch()}
              size='sm'
              type='button'
              variant='outline'
            >
              <RefreshCw className='mr-1 size-3' />
              重试
            </Button>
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
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger asChild>
            <Button
              aria-expanded={open}
              className='h-auto min-h-9 w-full justify-between px-3 py-1.5 text-left font-normal'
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
                  <span className='truncate text-sm font-medium'>
                    {preservedValue}
                  </span>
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
      )}
    </Field>
  )
}
