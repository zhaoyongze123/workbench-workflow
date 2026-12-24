import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  CircleDashed,
  Clock,
  GitBranch,
  GitFork,
  GitMerge,
  Loader2,
  Pin,
  PlayCircle,
  Plus,
  Square,
  UserCheck,
  Users,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import type { WorkflowNodeKind } from '@workbench-workflow/contracts'
import { BaseNode } from '@/components/base-node'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from '../store/workflow-editor-store'

export type WorkflowSourceHandle = {
  id: string
  label: string
  isDefault?: boolean
}

export type WorkflowFlowNodeData = {
  label: string
  kind: WorkflowNodeKind
  summary?: string
  needsConfig?: boolean
  hasPinnedSample?: boolean
  status?: NodeRunStatus
  sourceHandles?: WorkflowSourceHandle[]
  loopBox?: { width: number; height: number; childCount: number }
}

export type WorkflowFlowNode = Node<WorkflowFlowNodeData, 'workflow'>

const KIND_META: Record<
  WorkflowNodeKind,
  { label: string; icon: LucideIcon }
> = {
  start: { label: '开始', icon: PlayCircle },
  agent: { label: 'Agent', icon: Bot },
  condition: { label: '条件分支', icon: GitBranch },
  parallel: { label: '并行分叉', icon: GitFork },
  join: { label: '分支汇聚', icon: GitMerge },
  loop: { label: '循环', icon: CircleDashed },
  supervisor: { label: '多智能体调度', icon: Users },
  human: { label: '人工确认', icon: UserCheck },
  end: { label: '结束', icon: Square },
}

function StatusBadge({ status }: { status?: NodeRunStatus }) {
  if (!status) return null
  if (status === 'running') {
    return (
      <span className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center'>
        <Loader2 className='size-3.5 animate-spin text-foreground' />
      </span>
    )
  }
  if (status === 'success') {
    return (
      <span className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center'>
        <CheckCircle2 className='size-3.5 text-emerald-600 dark:text-emerald-400' />
      </span>
    )
  }
  if (status === 'error') {
    return (
      <span className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center'>
        <XCircle className='size-3.5 text-destructive' />
      </span>
    )
  }
  return (
    <span className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center'>
      <Clock className='size-3.5 text-muted-foreground' />
    </span>
  )
}

function LoopSubCanvasContainer({
  id,
  data,
  selected,
}: {
  id: string
  data: WorkflowFlowNodeData
  selected?: boolean
}) {
  const { addNodeToLoop } = useWorkflowEditorStore()
  const width = data.loopBox?.width ?? 340
  const height = data.loopBox?.height ?? 172
  const childCount = data.loopBox?.childCount ?? 0

  const statusRing =
    data.status === 'success'
      ? 'border-emerald-500/70'
      : data.status === 'running'
        ? 'border-foreground/60'
        : data.status === 'error'
          ? 'border-destructive'
          : 'border-border'

  return (
    <div
      className={cn(
        'relative rounded-lg border border-dashed bg-muted/30 transition-shadow',
        statusRing,
        selected && 'border-foreground ring-foreground/15 ring-2'
      )}
      data-testid='loop-subcanvas-container'
      style={{ width, height }}
    >
      <Handle
        className='!bg-foreground/50 size-2.5'
        id='target'
        position={Position.Left}
        style={{ top: 24 }}
        type='target'
      />
      <Handle
        className='!bg-foreground/50 size-2.5'
        id='body'
        position={Position.Right}
        style={{ left: -5, right: 'auto', top: 96 }}
        type='source'
      />
      <Handle
        className='!bg-foreground/50 size-2.5'
        id='next'
        position={Position.Right}
        style={{ top: 96 }}
        type='source'
      />

      <div className='flex h-11 items-center justify-between gap-2 rounded-t-[7px] border-b border-dashed bg-muted/60 px-3'>
        <div className='flex min-w-0 items-center gap-2'>
          <div className='flex size-6 shrink-0 items-center justify-center rounded-md border bg-background text-foreground'>
            <CircleDashed className='size-3.5' />
          </div>
          <div className='min-w-0'>
            <div className='truncate text-xs font-medium leading-tight'>
              {data.label}
            </div>
            <div className='truncate text-[10px] text-muted-foreground tabular-nums'>
              {data.summary ?? '循环'} · {childCount} 步
            </div>
          </div>
        </div>
        <div className='flex items-center gap-1.5'>
          <Button
            className='nodrag nopan h-6 px-2 text-[11px]'
            data-testid='loop-add-child-button'
            onClick={(event) => {
              event.stopPropagation()
              addNodeToLoop(id, 'agent')
            }}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus data-icon='inline-start' />
            步骤
          </Button>
          {data.status && <StatusBadge status={data.status} />}
        </div>
      </div>

      <div className='pointer-events-none flex h-[calc(100%-2.75rem)] items-center justify-center px-4 text-center'>
        {childCount === 0 ? (
          <span className='text-xs text-muted-foreground'>空循环体</span>
        ) : null}
      </div>

      <span
        className='pointer-events-none absolute left-2.5 text-[10px] text-muted-foreground'
        style={{ top: 50 }}
      >
        循环体
      </span>
      <span
        className='pointer-events-none absolute right-2.5 text-[10px] text-muted-foreground'
        style={{ top: 50 }}
      >
        退出
      </span>
    </div>
  )
}

/**
 * 画布节点：严格使用 shadcn 中性语义 Token，仅在真实运行状态时使用语义色提示。
 */
export const WorkflowNodeCard = memo(
  ({ id, data, selected }: NodeProps<WorkflowFlowNode>) => {
    if (data.kind === 'loop') {
      return <LoopSubCanvasContainer data={data} id={id} selected={selected} />
    }

    const meta = KIND_META[data.kind]
    const Icon = meta.icon
    const statusRing =
      data.status === 'success'
        ? 'border-emerald-500/70'
        : data.status === 'running'
          ? 'border-foreground/60'
          : data.status === 'error'
            ? 'border-destructive'
            : ''

    return (
      <BaseNode
        className={cn(
          'w-60 rounded-lg px-3 py-2.5 shadow-xs transition-shadow',
          data.sourceHandles && data.sourceHandles.length > 1 && 'min-h-18',
          statusRing,
          selected && 'border-foreground ring-foreground/15 ring-2'
        )}
      >
        {data.kind !== 'start' && (
          <Handle
            className='!bg-foreground/45 size-2.5'
            id='target'
            position={Position.Left}
            type='target'
          />
        )}
        <StatusBadge status={data.status} />
        {data.hasPinnedSample && !data.status && (
          <span
            className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center rounded-sm bg-muted text-foreground'
            data-testid='node-pinned-badge'
            title='已固定样本'
          >
            <Pin className='size-3' />
          </span>
        )}
        <div className='flex items-start gap-2.5 pr-5'>
          <div className='mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-foreground'>
            <Icon className='size-3.5' />
          </div>
          <div className='min-w-0 flex-1'>
            <div className='truncate text-sm font-medium leading-tight'>
              {data.label}
            </div>
            <div className='mt-1 flex items-center gap-1 text-[11px] leading-tight'>
              {data.needsConfig ? (
                <span className='inline-flex items-center gap-1 truncate text-amber-600 dark:text-amber-400'>
                  <AlertCircle className='size-3 shrink-0' />
                  <span className='truncate'>{data.summary || '待配置'}</span>
                </span>
              ) : (
                <span className='truncate text-muted-foreground'>
                  {data.summary || meta.label}
                </span>
              )}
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
                      className='!bg-foreground/45 size-2.5'
                      id={handle.id}
                      position={Position.Right}
                      style={{ top }}
                      type='source'
                    />
                    <span
                      className='pointer-events-none absolute right-3 max-w-16 truncate text-[10px] leading-none text-muted-foreground'
                      style={{ top: `calc(${top} - 5px)` }}
                      title={
                        handle.isDefault
                          ? `${handle.label}（默认分支）`
                          : handle.label
                      }
                    >
                      {handle.label}
                    </span>
                  </div>
                )
              })}
            </>
          ) : (
            <Handle
              className='!bg-foreground/45 size-2.5'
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
