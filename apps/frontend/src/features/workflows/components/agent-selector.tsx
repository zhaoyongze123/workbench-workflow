import { useState } from 'react'
import { Bot, Check, ChevronsUpDown } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useAgentsQuery } from '@/features/operations/queries'

interface AgentSelectorProps {
  value: string
  onChange: (agentCode: string) => void
  id?: string
}

/**
 * Workbench Agent 选择器：使用官方 shadcn Combobox（Popover + Command）模式。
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
  const trimmedSearch = search.trim()
  const showCustomOption =
    trimmedSearch.length > 0 &&
    !agents.some((agent) => agent.code === trimmedSearch)

  return (
    <Field className='gap-1.5'>
      <FieldLabel className='text-xs' htmlFor={id}>
        执行 Agent
        <span className='text-destructive' aria-hidden='true'>
          *
        </span>
      </FieldLabel>

      {agents.length > 0 ? (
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
                ) : value.trim() ? (
                  <span className='truncate text-sm font-medium'>{value}</span>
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
                placeholder='搜索 Agent 或输入自定义标识…'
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
                {showCustomOption && (
                  <CommandGroup heading='自定义'>
                    <CommandItem
                      onSelect={() => {
                        onChange(trimmedSearch)
                        setOpen(false)
                        setSearch('')
                      }}
                      value={`custom-${trimmedSearch}`}
                    >
                      <Bot className='size-3.5 shrink-0' />
                      <span className='truncate text-xs'>
                        使用「{trimmedSearch}」
                      </span>
                    </CommandItem>
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      ) : (
        <Input
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder='例如 writer-agent'
          value={value}
        />
      )}
    </Field>
  )
}
