import type { DragEvent } from 'react'
import { useReactFlow } from '@xyflow/react'
import {
  Bot,
  CircleDashed,
  GitBranch,
  GitFork,
  GitMerge,
  GripVertical,
  PanelLeftClose,
  PanelLeftOpen,
  PlayCircle,
  Square,
  UserCheck,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { WorkflowNodeKind } from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'

export const WORKFLOW_NODE_DRAG_MIME = 'application/x-workbench-node-kind'

interface PaletteItem {
  kind: WorkflowNodeKind
  label: string
  description: string
  icon: LucideIcon
  tone: string
}

const PALETTE_GROUPS: Array<{ title: string; items: PaletteItem[] }> = [
  {
    title: '智能体与协同',
    items: [
      {
        kind: 'agent',
        label: 'Agent 节点',
        description: '调用单个智能体完成任务',
        icon: Bot,
        tone: 'text-blue-600 dark:text-blue-400',
      },
      {
        kind: 'supervisor',
        label: '多智能体调度',
        description: '动态协调多个 Agent 协作',
        icon: Users,
        tone: 'text-indigo-600 dark:text-indigo-400',
      },
      {
        kind: 'human',
        label: '人工确认',
        description: '暂停并等待人工审核输入',
        icon: UserCheck,
        tone: 'text-orange-600 dark:text-orange-400',
      },
    ],
  },
  {
    title: '流程控制',
    items: [
      {
        kind: 'condition',
        label: '条件分支',
        description: '按字段规则路由到不同路径',
        icon: GitBranch,
        tone: 'text-amber-600 dark:text-amber-400',
      },
      {
        kind: 'parallel',
        label: '并行分叉',
        description: '同时执行多条独立子路径',
        icon: GitFork,
        tone: 'text-purple-600 dark:text-purple-400',
      },
      {
        kind: 'join',
        label: '分支汇聚',
        description: '等待并行路径完成后汇合',
        icon: GitMerge,
        tone: 'text-purple-600 dark:text-purple-400',
      },
      {
        kind: 'loop',
        label: '循环执行',
        description: '按条件或列表重复执行步骤',
        icon: CircleDashed,
        tone: 'text-cyan-600 dark:text-cyan-400',
      },
    ],
  },
  {
    title: '起止节点',
    items: [
      {
        kind: 'start',
        label: '开始',
        description: '定义输入字段与触发方式',
        icon: PlayCircle,
        tone: 'text-emerald-600 dark:text-emerald-400',
      },
      {
        kind: 'end',
        label: '结束',
        description: '汇总并声明流程最终输出',
        icon: Square,
        tone: 'text-slate-600 dark:text-slate-400',
      },
    ],
  },
]

interface NodePaletteProps {
  collapsed: boolean
  onToggleCollapse: () => void
}

/** 左侧节点面板：支持拖拽落点到画布或单击快速添加 */
export function NodePalette({
  collapsed,
  onToggleCollapse,
}: NodePaletteProps) {
  const { canvas, addNode } = useWorkflowEditorStore()
  const { screenToFlowPosition } = useReactFlow()

  const handleQuickAdd = (kind: WorkflowNodeKind) => {
    const flowWrapper = document.querySelector('.react-flow')
    let position = { x: 220, y: 160 }
    if (flowWrapper) {
      const rect = flowWrapper.getBoundingClientRect()
      position = screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      })
    }
    position = { x: position.x - 112, y: position.y - 28 }
    let attempts = 0
    while (
      attempts < 16 &&
      canvas.nodes.some(
        (node) =>
          Math.abs(node.position.x - position.x) < 24 &&
          Math.abs(node.position.y - position.y) < 24
      )
    ) {
      position = { x: position.x + 28, y: position.y + 28 }
      attempts += 1
    }
    addNode(kind, position)
  }

  const handleDragStart = (
    event: DragEvent<HTMLButtonElement>,
    kind: WorkflowNodeKind
  ) => {
    event.dataTransfer.setData(WORKFLOW_NODE_DRAG_MIME, kind)
    event.dataTransfer.effectAllowed = 'move'
  }

  if (collapsed) {
    return (
      <div className='bg-background hidden w-12 shrink-0 flex-col items-center border-r py-3 lg:flex'>
        <Button
          aria-label='展开节点库'
          onClick={onToggleCollapse}
          size='icon'
          title='展开节点库'
          type='button'
          variant='ghost'
        >
          <PanelLeftOpen className='size-4' />
        </Button>
      </div>
    )
  }

  return (
    <aside className='bg-background hidden w-60 shrink-0 flex-col border-r lg:flex'>
      <div className='flex h-13 shrink-0 items-center justify-between border-b px-3.5'>
        <div>
          <h2 className='text-sm font-semibold'>节点库</h2>
          <p className='text-muted-foreground text-[11px]'>
            拖拽到画布或点击添加
          </p>
        </div>
        <Button
          aria-label='收起节点库'
          className='size-7'
          onClick={onToggleCollapse}
          size='icon'
          title='收起节点库'
          type='button'
          variant='ghost'
        >
          <PanelLeftClose className='size-4' />
        </Button>
      </div>

      <div className='min-h-0 flex-1 space-y-5 overflow-y-auto p-3'>
        {PALETTE_GROUPS.map((group) => (
          <div className='space-y-1.5' key={group.title}>
            <div className='text-muted-foreground px-1 text-[11px] font-medium'>
              {group.title}
            </div>
            <div className='space-y-1'>
              {group.items.map((item) => {
                const Icon = item.icon
                const existsUnique =
                  (item.kind === 'start' || item.kind === 'end') &&
                  canvas.nodes.some((node) => node.kind === item.kind)
                return (
                  <button
                    className={cn(
                      'group flex w-full items-start gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors',
                      existsUnique
                        ? 'cursor-not-allowed opacity-45'
                        : 'hover:border-border hover:bg-muted/50 cursor-grab active:cursor-grabbing'
                    )}
                    disabled={existsUnique}
                    draggable={!existsUnique}
                    key={item.kind}
                    onClick={() => handleQuickAdd(item.kind)}
                    onDragStart={(event) => handleDragStart(event, item.kind)}
                    type='button'
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-card',
                        item.tone
                      )}
                    >
                      <Icon className='size-3.5' />
                    </span>
                    <div className='min-w-0 flex-1'>
                      <div className='flex items-center justify-between gap-1'>
                        <span className='truncate text-xs font-medium'>
                          {item.label}
                        </span>
                        {existsUnique ? (
                          <span className='text-muted-foreground text-[10px]'>
                            已有
                          </span>
                        ) : (
                          <GripVertical className='text-muted-foreground/40 size-3 opacity-0 transition-opacity group-hover:opacity-100' />
                        )}
                      </div>
                      <p className='text-muted-foreground mt-0.5 line-clamp-1 text-[11px]'>
                        {item.description}
                      </p>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </aside>
  )
}
