import { memo, useEffect, useRef, useState } from 'react'
import {
  Handle,
  NodeToolbar,
  Position,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  CircleDashed,
  Clock,
  Copy,
  FlaskConical,
  GitBranch,
  GitFork,
  GitMerge,
  Loader2,
  Pin,
  PlayCircle,
  Plus,
  Square,
  Trash2,
  UserCheck,
  Users,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import type { WorkflowNodeKind } from '@workbench-workflow/contracts'
import { BaseNode } from '@/components/base-node'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  useOptionalWorkflowEditorActions,
  type NodeRunStatus,
} from '../store/workflow-editor-store'

export type WorkflowSourceHandle = {
  id: string
  label: string
  isDefault?: boolean
  connected?: boolean
}

export type WorkflowFlowNodeData = {
  label: string
  kind: WorkflowNodeKind
  summary?: string
  needsConfig?: boolean
  validationErrors?: string[]
  validationWarnings?: string[]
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
  parallel: { label: '并行处理', icon: GitFork },
  join: { label: '分支汇聚', icon: GitMerge },
  loop: { label: '循环', icon: CircleDashed },
  supervisor: { label: '多智能体调度', icon: Users },
  human: { label: '人工确认', icon: UserCheck },
  end: { label: '结束', icon: Square },
}

const TESTABLE_KINDS = new Set<WorkflowNodeKind>([
  'agent',
  'supervisor',
  'human',
])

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

function ValidationCornerIndicator({
  errors,
  warnings,
}: {
  errors?: string[]
  warnings?: string[]
}) {
  const hasErrors = Boolean(errors && errors.length > 0)
  const hasWarnings = Boolean(warnings && warnings.length > 0)
  if (!hasErrors && !hasWarnings) return null

  const items = hasErrors ? errors! : warnings!
  return (
    <TooltipProvider delayDuration={180}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-label={hasErrors ? '节点存在阻断错误' : '节点存在提醒'}
            className={cn(
              'nodrag nopan absolute top-2.5 right-2.5 flex size-4 items-center justify-center',
              hasErrors
                ? 'text-destructive'
                : 'text-amber-600 dark:text-amber-400'
            )}
            data-testid={
              hasErrors ? 'node-validation-error' : 'node-validation-warning'
            }
          >
            {hasErrors ? (
              <AlertCircle className='size-3.5' />
            ) : (
              <AlertTriangle className='size-3.5' />
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent className='max-w-64 space-y-1 text-xs' side='top'>
          {items.slice(0, 3).map((msg, idx) => (
            <p key={idx}>{msg}</p>
          ))}
          {items.length > 3 && (
            <p className='text-muted-foreground'>
              另有 {items.length - 3} 项问题
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function InlineEditableTitle({
  nodeId,
  label,
  className,
}: {
  nodeId: string
  label: string
  className?: string
}) {
  const store = useOptionalWorkflowEditorActions()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(label)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  if (!store) {
    return (
      <div className={cn('truncate leading-tight', className)}>{label}</div>
    )
  }

  const commit = () => {
    const trimmed = draft.trim()
    if (trimmed && trimmed !== label) {
      store.updateNodeLabel(nodeId, trimmed)
    } else {
      setDraft(label)
    }
    setEditing(false)
  }

  if (editing) {
    return (
      <input
        aria-label='重命名节点'
        className={cn(
          'nodrag nopan w-full rounded border border-ring bg-background px-1 py-0.5 text-sm font-medium leading-tight text-foreground outline-none',
          className
        )}
        data-testid='node-inline-rename-input'
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            commit()
          } else if (event.key === 'Escape') {
            setDraft(label)
            setEditing(false)
          }
        }}
        ref={inputRef}
        value={draft}
      />
    )
  }

  return (
    <div
      className={cn('truncate leading-tight', className)}
      data-testid='node-title-label'
      onDoubleClick={(event) => {
        event.stopPropagation()
        setDraft(label)
        setEditing(true)
      }}
      title='双击重命名'
    >
      {label}
    </div>
  )
}

function NodeQuickToolbar({
  id,
  kind,
  label,
  selected,
}: {
  id: string
  kind: WorkflowNodeKind
  label: string
  selected?: boolean
}) {
  const store = useOptionalWorkflowEditorActions()
  if (!selected || !store) return null

  const {
    deleteNode,
    duplicateSelected,
    addParallelBranch,
    requestTestStep,
    undo,
  } = store

  const canTest = TESTABLE_KINDS.has(kind)
  const canAddBranch = kind === 'parallel'
  const canDeleteOrDuplicate = kind !== 'start' && kind !== 'end'

  if (!canTest && !canAddBranch && !canDeleteOrDuplicate) {
    return null
  }

  const handleDelete = () => {
    deleteNode(id)
    toast(`已删除「${label}」`, {
      action: {
        label: '撤销',
        onClick: () => undo(),
      },
    })
  }

  return (
    <NodeToolbar
      align='center'
      isVisible={Boolean(selected)}
      offset={8}
      position={Position.Top}
    >
      <TooltipProvider delayDuration={200}>
        <ButtonGroup
          className='nodrag nopan rounded-md bg-background shadow-sm'
          data-testid='node-quick-toolbar'
        >
          {canTest && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='单步试跑'
                  data-testid='node-toolbar-test'
                  onClick={(event) => {
                    event.stopPropagation()
                    requestTestStep(id)
                  }}
                  size='icon-sm'
                  type='button'
                  variant='outline'
                >
                  <FlaskConical />
                </Button>
              </TooltipTrigger>
              <TooltipContent>单步试跑</TooltipContent>
            </Tooltip>
          )}
          {canAddBranch && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='添加并行分支'
                  data-testid='node-toolbar-add-branch'
                  onClick={(event) => {
                    event.stopPropagation()
                    addParallelBranch(id)
                  }}
                  size='icon-sm'
                  type='button'
                  variant='outline'
                >
                  <Plus />
                </Button>
              </TooltipTrigger>
              <TooltipContent>添加一条并行分支</TooltipContent>
            </Tooltip>
          )}
          {canDeleteOrDuplicate && (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label='复制节点'
                    data-testid='node-toolbar-duplicate'
                    onClick={(event) => {
                      event.stopPropagation()
                      duplicateSelected()
                    }}
                    size='icon-sm'
                    type='button'
                    variant='outline'
                  >
                    <Copy />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>复制</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label='删除节点'
                    data-testid='node-toolbar-delete'
                    onClick={(event) => {
                      event.stopPropagation()
                      handleDelete()
                    }}
                    size='icon-sm'
                    type='button'
                    variant='outline'
                  >
                    <Trash2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>删除</TooltipContent>
              </Tooltip>
            </>
          )}
        </ButtonGroup>
      </TooltipProvider>
    </NodeToolbar>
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
  const store = useOptionalWorkflowEditorActions()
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
          : data.validationErrors && data.validationErrors.length > 0
            ? 'border-destructive/60'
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
      <NodeQuickToolbar
        id={id}
        kind={data.kind}
        label={data.label}
        selected={selected}
      />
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
          <div className='min-w-0 flex-1'>
            <InlineEditableTitle
              className='text-xs font-medium'
              label={data.label}
              nodeId={id}
            />
            <div className='truncate text-[10px] text-muted-foreground tabular-nums'>
              {data.summary ?? '循环'} · {childCount} 步
            </div>
          </div>
        </div>
        {store && (
          <div className='flex items-center gap-1.5 pr-4'>
            <Button
              className='nodrag nopan h-6 px-2 text-[11px]'
              data-testid='loop-add-child-button'
              onClick={(event) => {
                event.stopPropagation()
                store.addNodeToLoop(id, 'agent')
              }}
              size='sm'
              type='button'
              variant='outline'
            >
              <Plus data-icon='inline-start' />
              步骤
            </Button>
          </div>
        )}
      </div>

      {data.status ? (
        <StatusBadge status={data.status} />
      ) : (
        <ValidationCornerIndicator
          errors={data.validationErrors}
          warnings={data.validationWarnings}
        />
      )}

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
 * 画布节点：
 * - 悬浮 NodeToolbar 提供单步试跑 / 添加分支 / 复制 / 删除（撤销）
 * - 标题支持双击就地改名
 * - 右上角展示真实运行状态、实时校验错误/提醒或已固定样本图标
 */
export const WorkflowNodeCard = memo(
  ({ id, data, selected }: NodeProps<WorkflowFlowNode>) => {
    if (data.kind === 'loop') {
      return <LoopSubCanvasContainer data={data} id={id} selected={selected} />
    }

    const meta = KIND_META[data.kind]
    const Icon = meta.icon
    const hasErrors = Boolean(
      data.validationErrors && data.validationErrors.length > 0
    )
    const statusRing =
      data.status === 'success'
        ? 'border-emerald-500/70'
        : data.status === 'running'
          ? 'border-foreground/60'
          : data.status === 'error'
            ? 'border-destructive'
            : hasErrors
              ? 'border-destructive/60'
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
        <NodeQuickToolbar
          id={id}
          kind={data.kind}
          label={data.label}
          selected={selected}
        />
        {data.kind !== 'start' && (
          <Handle
            className='!bg-foreground/45 size-2.5'
            id='target'
            position={Position.Left}
            type='target'
          />
        )}

        {data.status ? (
          <StatusBadge status={data.status} />
        ) : hasErrors ||
          (data.validationWarnings && data.validationWarnings.length > 0) ? (
          <ValidationCornerIndicator
            errors={data.validationErrors}
            warnings={data.validationWarnings}
          />
        ) : data.hasPinnedSample ? (
          <span
            className='absolute top-2.5 right-2.5 flex size-4 items-center justify-center rounded-sm bg-muted text-foreground'
            data-testid='node-pinned-badge'
            title='已固定样本'
          >
            <Pin className='size-3' />
          </span>
        ) : null}

        <div className='flex items-start gap-2.5 pr-5'>
          <div className='mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-foreground'>
            <Icon className='size-3.5' />
          </div>
          <div className='min-w-0 flex-1'>
            <InlineEditableTitle
              className='text-sm font-medium'
              label={data.label}
              nodeId={id}
            />
            <div className='mt-1 flex items-center gap-1 text-[11px] leading-tight'>
              {data.needsConfig ? (
                <span className='inline-flex items-center gap-1 truncate text-amber-600 dark:text-amber-400'>
                  <AlertCircle className='size-3 shrink-0' />
                  <span className='truncate'>{data.summary || '待完善配置'}</span>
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
                const isUnconnected = handle.connected === false
                return (
                  <div key={handle.id}>
                    <Handle
                      className={cn(
                        'size-2.5',
                        isUnconnected
                          ? '!bg-amber-500'
                          : '!bg-foreground/45'
                      )}
                      id={handle.id}
                      position={Position.Right}
                      style={{ top }}
                      type='source'
                    />
                    <span
                      className={cn(
                        'pointer-events-none absolute right-3 max-w-16 truncate text-[10px] leading-none',
                        isUnconnected
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-muted-foreground'
                      )}
                      style={{ top: `calc(${top} - 5px)` }}
                      title={
                        isUnconnected
                          ? `${handle.label}（未连接下游）`
                          : handle.isDefault
                            ? `${handle.label}（默认路径）`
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
