import React, { useContext } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { QueryClientContext } from '@tanstack/react-query'
import {
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  Laptop,
  Moon,
  Plus,
  Sun,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { useSearch } from '@/context/search-provider'
import { useTheme } from '@/context/theme-provider'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { useWorkflowsQuery } from '@/features/operations/queries'
import { sidebarData } from './layout/data/sidebar-data'
import { ScrollArea } from './ui/scroll-area'

function CommandMenuWorkflowGroup({
  onSelectWorkflow,
}: {
  onSelectWorkflow: (workflowId: string) => void
}) {
  const workflowsQuery = useWorkflowsQuery()
  const workflows = workflowsQuery.data ?? []

  if (workflows.length === 0) return null

  return (
    <>
      <CommandSeparator />
      <CommandGroup heading='工作流'>
        {workflows.slice(0, 12).map((wf) => (
          <CommandItem
            key={wf.id}
            value={`workflow ${wf.name}`}
            onSelect={() => onSelectWorkflow(wf.id)}
          >
            <WorkflowIcon className='size-4 text-muted-foreground' />
            <span className='truncate'>{wf.name}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    </>
  )
}

export function CommandMenu() {
  const navigate = useNavigate()
  const { setTheme } = useTheme()
  const { open, setOpen } = useSearch()
  const queryClient = useContext(QueryClientContext)

  const runCommand = React.useCallback(
    (command: () => unknown) => {
      setOpen(false)
      command()
    },
    [setOpen]
  )

  return (
    <CommandDialog modal open={open} onOpenChange={setOpen}>
      <CommandInput placeholder='搜索页面、工作流或命令...' />
      <CommandList>
        <ScrollArea type='hover' className='h-80 pe-1'>
          <CommandEmpty>没有匹配结果</CommandEmpty>
          <CommandGroup heading='快捷操作'>
            <CommandItem
              onSelect={() =>
                runCommand(() =>
                  navigate({
                    to: '/executions',
                    search: { status: 'FAILED' },
                  })
                )
              }
            >
              <AlertTriangle className='size-4 text-destructive' />
              <span>查看异常运行</span>
            </CommandItem>
            <CommandItem
              onSelect={() => runCommand(() => navigate({ to: '/workflows' }))}
            >
              <Plus className='size-4 text-muted-foreground' />
              <span>前往流程中心新建工作流</span>
            </CommandItem>
          </CommandGroup>
          {queryClient && open && (
            <CommandMenuWorkflowGroup
              onSelectWorkflow={(workflowId) =>
                runCommand(() =>
                  navigate({
                    to: '/workflows/$workflowId',
                    params: { workflowId },
                  })
                )
              }
            />
          )}
          <CommandSeparator />
          {sidebarData.navGroups.map((group) => (
            <CommandGroup key={group.title} heading={group.title}>
              {group.items.map((navItem, i) => {
                if (navItem.url)
                  return (
                    <CommandItem
                      key={`${navItem.url}-${i}`}
                      value={navItem.title}
                      onSelect={() => {
                        runCommand(() => navigate({ to: navItem.url }))
                      }}
                    >
                      <div className='flex size-4 items-center justify-center'>
                        <ArrowRight className='size-2 text-muted-foreground/80' />
                      </div>
                      {navItem.title}
                    </CommandItem>
                  )

                return navItem.items?.map((subItem, idx) => (
                  <CommandItem
                    key={`${navItem.title}-${subItem.url}-${idx}`}
                    value={`${navItem.title}-${subItem.url}`}
                    onSelect={() => {
                      runCommand(() => navigate({ to: subItem.url }))
                    }}
                  >
                    <div className='flex size-4 items-center justify-center'>
                      <ArrowRight className='size-2 text-muted-foreground/80' />
                    </div>
                    {navItem.title} <ChevronRight /> {subItem.title}
                  </CommandItem>
                ))
              })}
            </CommandGroup>
          ))}
          <CommandSeparator />
          <CommandGroup heading='主题'>
            <CommandItem onSelect={() => runCommand(() => setTheme('light'))}>
              <Sun /> <span>浅色</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('dark'))}>
              <Moon className='scale-90' />
              <span>深色</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('system'))}>
              <Laptop />
              <span>跟随系统</span>
            </CommandItem>
          </CommandGroup>
        </ScrollArea>
      </CommandList>
    </CommandDialog>
  )
}
