import { memo, useState } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react'
import {
  Bot,
  CircleDashed,
  GitBranch,
  GitFork,
  GitMerge,
  Plus,
  UserCheck,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { WorkflowNodeKind } from '@workbench-workflow/contracts'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useWorkflowEditorActions } from '../store/workflow-editor-store'

export type WorkflowFlowEdgeData = {
  label?: string
}

export type WorkflowFlowEdge = Edge<WorkflowFlowEdgeData, 'workflow'>

export const INSERTABLE_NODE_OPTIONS: Array<{
  kind: WorkflowNodeKind
  label: string
  group: '智能体' | '流程控制'
  icon: LucideIcon
}> = [
  { kind: 'agent', label: 'Agent', group: '智能体', icon: Bot },
  { kind: 'supervisor', label: '多智能体调度', group: '智能体', icon: Users },
  { kind: 'human', label: '人工确认', group: '智能体', icon: UserCheck },
  { kind: 'condition', label: '条件分支', group: '流程控制', icon: GitBranch },
  { kind: 'parallel', label: '并行处理', group: '流程控制', icon: GitFork },
  { kind: 'join', label: '分支汇聚', group: '流程控制', icon: GitMerge },
  { kind: 'loop', label: '循环执行', group: '流程控制', icon: CircleDashed },
]

export const INSERTABLE_AGENT_OPTIONS = INSERTABLE_NODE_OPTIONS.filter(
  (opt) => opt.group === '智能体'
)
export const INSERTABLE_CONTROL_OPTIONS = INSERTABLE_NODE_OPTIONS.filter(
  (opt) => opt.group === '流程控制'
)

/**
 * 自定义连线：中点提供官方 Popover + Command 快捷插步面板，键盘与鼠标均可即时筛选插入。
 */
export const WorkflowEdge = memo(
  ({
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    selected,
    markerEnd,
    style,
  }: EdgeProps<WorkflowFlowEdge>) => {
    const { insertNodeOnEdge } = useWorkflowEditorActions()
    const [open, setOpen] = useState(false)
    const [hovered, setHovered] = useState(false)

    const [edgePath, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    })

    return (
      <g
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <BaseEdge
          id={id}
          interactionWidth={16}
          markerEnd={markerEnd}
          path={edgePath}
          style={{
            strokeWidth: selected ? 2 : 1.5,
            stroke: selected ? 'var(--foreground)' : undefined,
            ...style,
          }}
        />
        <EdgeLabelRenderer>
          <div
            className='nodrag nopan pointer-events-auto absolute'
            onMouseDown={(event) => event.stopPropagation()}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onPointerDown={(event) => event.stopPropagation()}
            style={{
              zIndex: 20,
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            <Popover onOpenChange={setOpen} open={open}>
              <PopoverTrigger asChild>
                <button
                  aria-label='插入节点'
                  className={cn(
                    'flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-xs transition-all hover:border-foreground hover:bg-primary hover:text-primary-foreground',
                    hovered || selected || open
                      ? 'scale-100 opacity-100'
                      : 'scale-95 opacity-70 hover:opacity-100'
                  )}
                  data-edge-id={id}
                  data-testid='edge-insert-button'
                  onClick={(event) => event.stopPropagation()}
                  type='button'
                >
                  <Plus className='size-3.5' />
                </button>
              </PopoverTrigger>
              {open && (
                <PopoverContent
                  align='center'
                  className='w-52 p-0'
                  onClick={(event) => event.stopPropagation()}
                  side='bottom'
                >
                  <Command>
                    <CommandInput className='h-8 text-xs' placeholder='搜索节点…' />
                    <CommandList>
                      <CommandEmpty>无匹配节点</CommandEmpty>
                      <CommandGroup heading='智能体'>
                        {INSERTABLE_AGENT_OPTIONS.map((option) => {
                          const Icon = option.icon
                          return (
                            <CommandItem
                              data-testid={`edge-insert-option-${option.kind}`}
                              key={option.kind}
                              onSelect={() => {
                                insertNodeOnEdge(id, option.kind)
                                setOpen(false)
                              }}
                              value={`${option.label} ${option.kind}`}
                            >
                              <Icon className='text-muted-foreground' />
                              <span>{option.label}</span>
                            </CommandItem>
                          )
                        })}
                      </CommandGroup>
                      <CommandGroup heading='流程控制'>
                        {INSERTABLE_CONTROL_OPTIONS.map((option) => {
                          const Icon = option.icon
                          return (
                            <CommandItem
                              data-testid={`edge-insert-option-${option.kind}`}
                              key={option.kind}
                              onSelect={() => {
                                insertNodeOnEdge(id, option.kind)
                                setOpen(false)
                              }}
                              value={`${option.label} ${option.kind}`}
                            >
                              <Icon className='text-muted-foreground' />
                              <span>{option.label}</span>
                            </CommandItem>
                          )
                        })}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              )}
            </Popover>
          </div>
        </EdgeLabelRenderer>
      </g>
    )
  }
)

WorkflowEdge.displayName = 'WorkflowEdge'
