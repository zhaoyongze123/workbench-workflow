import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import {
  CheckCircle2,
  CircleDashed,
  Clock,
  GitBranch,
  Loader2,
  PlayCircle,
  Square,
  UserCheck,
  Workflow,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import type { WorkflowNodeKind } from '@workbench-workflow/contracts'
import { BaseNode } from '@/components/base-node'
import { cn } from '@/lib/utils'
import type { NodeRunStatus } from '../store/workflow-editor-store'

export type WorkflowSourceHandle = {
  id: string
  label: string
  isDefault?: boolean
}

export type WorkflowFlowNodeData = {
  label: string
  kind: WorkflowNodeKind
  status?: NodeRunStatus
  /** 控制节点多出口：Condition 分支 / Loop 循环体与退出；为空时使用默认 source 端口 */
  sourceHandles?: WorkflowSourceHandle[]
}

export type WorkflowFlowNode = Node<WorkflowFlowNodeData, 'workflow'>

const KIND_META: Record<
  WorkflowNodeKind,
  { label: string; icon: LucideIcon; tone: string }
> = {
  start: { label: '开始', icon: PlayCircle, tone: 'bg-emerald-500/10 text-emerald-600' },
  agent: { label: 'Agent', icon: Workflow, tone: 'bg-blue-500/10 text-blue-600' },
  condition: { label: '条件', icon: GitBranch, tone: 'bg-amber-500/10 text-amber-600' },
  parallel: { label: '并行', icon: GitBranch, tone: 'bg-purple-500/10 text-purple-600' },
  join: { label: '汇聚', icon: GitBranch, tone: 'bg-purple-500/10 text-purple-600' },
  loop: { label: '循环', icon: CircleDashed, tone: 'bg-cyan-500/10 text-cyan-600' },
  supervisor: { label: 'Supervisor', icon: Workflow, tone: 'bg-indigo-500/10 text-indigo-600' },
  human: { label: '人工', icon: UserCheck, tone: 'bg-orange-500/10 text-orange-600' },
  end: { label: '结束', icon: Square, tone: 'bg-slate-500/10 text-slate-600' },
}

function StatusBadge({ status }: { status?: NodeRunStatus }) {
  if (!status) return null
  if (status === 'running') {
    return (
      <span className='absolute top-1.5 right-1.5 rounded-full bg-blue-500/15 p-0.5'>
        <Loader2 className='size-3.5 animate-spin text-blue-600' />
      </span>
    )
  }
  if (status === 'success') {
    return (
      <span className='absolute top-1.5 right-1.5 rounded-full bg-emerald-500/15 p-0.5'>
        <CheckCircle2 className='size-3.5 text-emerald-600' />
      </span>
    )
  }
  if (status === 'error') {
    return (
      <span className='absolute top-1.5 right-1.5 rounded-full bg-red-500/15 p-0.5'>
        <XCircle className='size-3.5 text-red-600' />
      </span>
    )
  }
  return (
    <span className='absolute top-1.5 right-1.5 rounded-full bg-slate-500/10 p-0.5'>
      <Clock className='size-3.5 text-slate-500' />
    </span>
  )
}

/**
 * 画布节点（基于 shadcn-admin 的 BaseNode/BaseHandle，节点数据来自契约画布与运行任务状态）。
 */
export const WorkflowNodeCard = memo(
  ({ id, data, selected }: NodeProps<WorkflowFlowNode>) => {
    const meta = KIND_META[data.kind]
    const Icon = meta.icon
    return (
      <BaseNode
        className={cn(
          'w-56 px-3 py-2 shadow-sm',
          data.sourceHandles && data.sourceHandles.length > 1 && 'min-h-16',
          selected && 'border-primary ring-primary/20 ring-2'
        )}
      >
        {data.kind !== 'start' && (
          <Handle
            className='!bg-muted-foreground/50 size-2.5'
            id='target'
            position={Position.Left}
            type='target'
          />
        )}
        <StatusBadge status={data.status} />
        <div className='flex items-center gap-2 pr-4'>
          <div className={cn('rounded p-1', meta.tone)}>
            <Icon className='size-4' />
          </div>
          <div className='min-w-0 flex-1'>
            <div className='truncate text-sm font-medium'>{data.label}</div>
            <div className='text-muted-foreground truncate font-mono text-[10px]'>
              {meta.label} · {id}
            </div>
          </div>
        </div>
        {data.kind !== 'end' &&
          (data.sourceHandles && data.sourceHandles.length > 0 ? (
            <>
              {data.sourceHandles.map((handle, index) => {
                const top = `${((index + 1) / (data.sourceHandles!.length + 1)) * 100}%`
                return (
                  <div key={handle.id}>
                    <Handle
                      className='!bg-muted-foreground/60 size-2.5'
                      id={handle.id}
                      position={Position.Right}
                      style={{ top }}
                      type='source'
                    />
                    <span
                      className='text-muted-foreground pointer-events-none absolute right-3 max-w-16 truncate text-[9px] leading-none'
                      style={{ top: `calc(${top} - 5px)` }}
                      title={handle.isDefault ? `${handle.label}（默认分支）` : handle.label}
                    >
                      {handle.label}
                    </span>
                  </div>
                )
              })}
            </>
          ) : (
            <Handle
              className='!bg-muted-foreground/50 size-2.5'
              id='source'
              position={Position.Right}
              type='source'
            />
          ))}
      </BaseNode>
    )
  }
)

WorkflowNodeCard.displayName = 'WorkflowNodeCard'
