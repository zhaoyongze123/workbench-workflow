/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/workflow/workflow-runs.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：
 * - 移除 Jotai/Next Image/插件输出配置依赖，接入本项目 workflow runs API；
 * - 运行记录与步骤日志直接映射 Conductor 真实执行任务，不伪造执行数据；
 * - 变更日志初建于 run.tasks 的真实输入/输出/失败原因，并支持自动刷新运行中记录。
 */
import { RichResultView } from '@/components/rich-result-view'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  UserCheck,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  AnimatedCollapse,
  AnimatedSegmentedControl,
} from '@/components/motion'
import { cn } from '@/lib/utils'
import { AgentSessionInspector } from '@/features/agent-session/agent-session-inspector'
import { ExecutionStepsView } from '@/features/executions/execution-steps-view'
import { durationBetween } from '@/features/operations/run-status'
import {
  completeHumanTask,
  listWorkflowRuns,
  type RunTaskView,
  type RunView,
} from './api/workflows-api'

type LogStatus = 'pending' | 'running' | 'success' | 'error'
type RunStatus = 'pending' | 'running' | 'success' | 'error' | 'cancelled'

type ExecutionLog = {
  id: string
  taskId: string | null
  nodeId: string
  nodeName: string
  nodeType: string
  status: LogStatus
  startedAtMs: number
  durationMs: number | null
  input?: unknown
  output?: unknown
  error: string | null
}

type WorkflowExecution = {
  id: string
  businessIdentifier?: string | null
  conductorWorkflowId: string
  version: number | string
  missingDefinition: boolean
  kind: 'production' | 'test'
  testNodeId: string | null
  status: RunStatus
  startedAtMs: number
  durationMs: number | null
  error: string | null
  input: unknown
  output: RunView['output']
  tasks: ExecutionLog[]
}

type WorkflowRunsProps = {
  workflowId: string
  isActive?: boolean
  refreshRef?: React.MutableRefObject<(() => Promise<void>) | null>
  selectedRunId?: string | null
  onSelectRun?: (run: RunView | null) => void
}

function mapRunStatus(status: string): RunStatus {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'FAILED':
    case 'TIMED_OUT':
      return 'error'
    case 'RUNNING':
    case 'PAUSED':
      return 'running'
    case 'TERMINATED':
    case 'CANCELLED':
    case 'CANCELED':
      return 'cancelled'
    default:
      return 'pending'
  }
}

function mapTaskStatus(status: string | null): LogStatus {
  switch (status) {
    case 'COMPLETED':
      return 'success'
    case 'FAILED':
    case 'FAILED_WITH_TERMINAL_ERROR':
    case 'TIMED_OUT':
    case 'TERMINATED':
    case 'CANCELED':
    case 'CANCELLED':
      return 'error'
    case 'IN_PROGRESS':
      return 'running'
    default:
      return 'pending'
  }
}

function mapTaskToLog(task: RunTaskView, index: number): ExecutionLog {
  const startedAtMs = task.startTime ?? 0
  const durationMs = durationBetween(task.startTime, task.endTime)
  return {
    id: task.taskId ?? `${task.referenceTaskName ?? 'task'}-${index}`,
    taskId: task.taskId,
    nodeId: task.referenceTaskName ?? task.taskId ?? `task-${index}`,
    nodeName: task.referenceTaskName ?? task.taskId ?? `任务 ${index + 1}`,
    nodeType: task.taskType ?? task.taskDefName ?? 'TASK',
    status: mapTaskStatus(task.status),
    startedAtMs,
    durationMs,
    input: task.inputData,
    output: task.outputData ?? undefined,
    error: task.reasonForIncompletion,
  }
}

function mapRunToExecution(run: RunView): WorkflowExecution {
  return {
    id: run.runId,
    businessIdentifier: run.businessIdentifier,
    conductorWorkflowId: run.conductorWorkflowId,
    version: run.versionLabel ?? run.workflowVersion,
    missingDefinition: !run.definitionSnapshot,
    kind: run.kind,
    testNodeId: run.testNodeId,
    status: mapRunStatus(run.status),
    startedAtMs: run.startTime ?? new Date(run.createdAt).getTime(),
    durationMs: durationBetween(run.startTime, run.endTime),
    error: run.reasonForIncompletion,
    input: run.input,
    output: run.output,
    tasks: run.tasks.map((task, index) => {
      const log = mapTaskToLog(task, index)
      const node = run.definitionSnapshot?.canvas.nodes.find(
        (item) => item.id === log.nodeId.replace(/(__\d+)+$/, '')
      )
      return node ? { ...log, nodeName: node.label } : log
    }),
  }
}

function getRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return '刚刚'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(timestamp).toLocaleDateString('zh-CN')
}

function formatDuration(durationMs: number | null): string | null {
  if (durationMs === null) return null
  if (durationMs < 1000) return `${durationMs}ms`
  return `${(durationMs / 1000).toFixed(2)}s`
}

function CopyButton({
  data,
  isError = false,
}: {
  data: unknown
  isError?: boolean
}) {
  return (
    <Button
      className='h-7 px-2'
      onClick={() => {
        const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
        void navigator.clipboard
          .writeText(text)
          .then(() => toast.success('已复制到剪贴板'))
          .catch(() => toast.error('复制失败'))
      }}
      size='sm'
      type='button'
      variant='ghost'
    >
      <Copy className={cn('h-3 w-3', isError && 'text-red-600')} />
    </Button>
  )
}

function CollapsibleSection({
  title,
  children,
  defaultExpanded = false,
  copyData,
  isError = false,
}: {
  title: string
  children: React.ReactNode
  defaultExpanded?: boolean
  copyData?: unknown
  isError?: boolean
}) {
  const [isOpen, setIsOpen] = useState(defaultExpanded)
  return (
    <div>
      <div className='mb-2 flex w-full items-center justify-between'>
        <button
          className='flex items-center gap-1.5'
          onClick={() => setIsOpen(!isOpen)}
          type='button'
        >
          {isOpen ? (
            <ChevronDown className='text-muted-foreground h-3 w-3' />
          ) : (
            <ChevronRight className='text-muted-foreground h-3 w-3' />
          )}
          <span className='text-muted-foreground text-xs font-medium tracking-wide uppercase'>
            {title}
          </span>
        </button>
        {copyData !== undefined && (
          <CopyButton data={copyData} isError={isError} />
        )}
      </div>
      {isOpen && children}
    </div>
  )
}

function OutputDisplay({ output }: { output: unknown }) {
  return (
    <CollapsibleSection copyData={output} title='输出'>
      <pre className='bg-muted/50 overflow-auto rounded-lg border p-3 font-mono text-xs leading-relaxed'>
        {JSON.stringify(output, null, 2)}
      </pre>
    </CollapsibleSection>
  )
}

function ExecutionLogEntry({
  executionId,
  log,
  isExpanded,
  onToggle,
  getStatusIcon,
  getStatusDotClass,
  isFirst,
  isLast,
  onCompleteHuman,
}: {
  executionId: string
  log: ExecutionLog
  isExpanded: boolean
  onToggle: () => void
  getStatusIcon: (status: string) => JSX.Element
  getStatusDotClass: (status: string) => string
  isFirst: boolean
  isLast: boolean
  onCompleteHuman?: () => void
}) {
  const duration = formatDuration(log.durationMs)
  return (
    <div className='relative flex gap-3'>
      <div className='relative -ml-px flex flex-col items-center pt-2'>
        {!isFirst && <div className='bg-border absolute bottom-full h-2 w-px' />}
        <div
          className={cn(
            'z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-0',
            getStatusDotClass(log.status)
          )}
        >
          {getStatusIcon(log.status)}
        </div>
        {!isLast && (
          <div className='bg-border absolute top-[calc(0.5rem+1.25rem)] bottom-0 w-px' />
        )}
      </div>

      <div className='min-w-0 flex-1'>
        <button
          className='group hover:bg-muted/50 w-full rounded-lg py-2 text-left transition-colors'
          onClick={onToggle}
          type='button'
        >
          <div className='flex items-center gap-3'>
            <div className='min-w-0 flex-1'>
              <div className='flex items-center gap-2'>
                {isExpanded ? (
                  <ChevronDown className='text-muted-foreground h-3.5 w-3.5 shrink-0' />
                ) : (
                  <ChevronRight className='text-muted-foreground h-3.5 w-3.5 shrink-0' />
                )}
                <span className='group-hover:text-foreground truncate text-sm font-medium transition-colors'>
                  {log.nodeName}
                </span>
                <Badge className='max-w-32 truncate' variant='outline'>
                  {log.nodeType}
                </Badge>
              </div>
            </div>
            {duration && (
              <span className='text-muted-foreground shrink-0 font-mono text-xs tabular-nums'>
                {duration}
              </span>
            )}
          </div>
        </button>

        {isExpanded && (
          <div className='mt-2 mb-2 space-y-3 px-3'>
            {log.nodeType === 'HUMAN' &&
              log.status === 'running' &&
              onCompleteHuman && (
                <div className='flex items-center justify-between gap-2 rounded-md border border-blue-500/20 bg-blue-500/5 p-2.5'>
                  <span className='text-xs text-blue-700 dark:text-blue-400'>
                    该人工任务正在等待处理，提交后流程继续执行
                  </span>
                  <Button
                    data-testid='complete-human-task'
                    onClick={onCompleteHuman}
                    size='sm'
                    type='button'
                  >
                    <UserCheck className='size-3.5' />
                    处理人工任务
                  </Button>
                </div>
              )}
            {log.taskId &&
            (log.nodeType === 'workbench_agent' ||
              log.nodeType === 'SIMPLE' ||
              log.nodeType === 'AGENT') ? (
              <AgentSessionInspector
                enabled={isExpanded}
                runId={executionId}
                taskId={log.taskId}
              />
            ) : (
              <>
                {log.input !== null && log.input !== undefined && (
                  <CollapsibleSection copyData={log.input} title='输入'>
                    <pre className='bg-muted/50 overflow-auto rounded-lg border p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap'>
                      {JSON.stringify(log.input, null, 2)}
                    </pre>
                  </CollapsibleSection>
                )}
                {log.output !== null && log.output !== undefined && (
                  <OutputDisplay output={log.output} />
                )}
              </>
            )}
            {log.error && (
              <CollapsibleSection
                copyData={log.error}
                defaultExpanded
                isError
                title='错误'
              >
                <pre className='overflow-auto rounded-lg border border-red-500/20 bg-red-500/5 p-3 font-mono text-xs leading-relaxed text-red-600 whitespace-pre-wrap'>
                  {log.error}
                </pre>
              </CollapsibleSection>
            )}
            {!(log.input || log.output || log.error) && (
              <div className='bg-muted/30 text-muted-foreground rounded-lg border py-4 text-center text-xs'>
                暂无任务数据
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function WorkflowRuns({
  workflowId,
  isActive = false,
  refreshRef,
  selectedRunId: controlledSelectedRunId,
  onSelectRun,
}: WorkflowRunsProps) {
  const [executions, setExecutions] = useState<WorkflowExecution[]>([])
  const [rawRuns, setRawRuns] = useState<RunView[]>([])
  const [expandedRuns, setExpandedRuns] = useState<Set<string>>(new Set())
  const [expandedLogs, setExpandedLogs] = useState<Set<string>>(new Set())
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(
    controlledSelectedRunId ?? null
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'all' | 'production' | 'test'>(
    'all'
  )
  const [page, setPage] = useState(1)
  const RUNS_PER_PAGE = 8
  const [humanDialog, setHumanDialog] = useState<{
    runId: string
    taskId: string
    nodeName: string
  } | null>(null)
  const [humanOutput, setHumanOutput] = useState('{}')
  const [humanError, setHumanError] = useState<string | null>(null)
  const [submittingHuman, setSubmittingHuman] = useState(false)
  const autoExpandedExecutionRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const loadedWorkflowIdRef = useRef<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadExecutions = useCallback(
    async (showLoading = true) => {
      if (!workflowId) {
        if (mountedRef.current) setLoading(false)
        return
      }
      try {
        if (showLoading && mountedRef.current) setLoading(true)
        const data = await listWorkflowRuns(workflowId)
        if (!mountedRef.current) return
        loadedWorkflowIdRef.current = workflowId
        setRawRuns(data)
        setExecutions(data.map(mapRunToExecution))
        setError(null)
      } catch (err) {
        if (!mountedRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading && mountedRef.current) setLoading(false)
      }
    },
    [workflowId]
  )

  useEffect(() => {
    if (!isActive) return
    const isInitialForWorkflow = loadedWorkflowIdRef.current !== workflowId
    void loadExecutions(isInitialForWorkflow)
  }, [isActive, workflowId, loadExecutions])

  useEffect(() => {
    if (refreshRef) {
      refreshRef.current = () => loadExecutions(false)
      return () => {
        refreshRef.current = null
      }
    }
  }, [refreshRef, loadExecutions])

  // 仅在面板激活且页面可见时自动刷新运行中记录，终态后停止轮询
  useEffect(() => {
    if (!isActive || executions.length === 0) return
    const hasActive = executions.some(
      (execution) =>
        execution.status === 'running' || execution.status === 'pending'
    )
    if (!hasActive) return

    let timer: number | null = null
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer)
      if (document.hidden) return
      timer = window.setTimeout(() => {
        void loadExecutions(false)
      }, 2000)
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
      } else {
        void loadExecutions(false)
      }
    }

    schedule()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [isActive, executions, loadExecutions])

  useEffect(() => {
    if (selectedExecutionId === null && executions.length > 0) {
      const autoExpandId =
        controlledSelectedRunId ??
        rawRuns.find(
          (run) =>
            ![
              'COMPLETED',
              'FAILED',
              'TERMINATED',
              'TIMED_OUT',
              'CANCELLED',
              'CANCELED',
            ].includes(run.status)
        )?.runId ??
        null
      if (
        autoExpandId &&
        autoExpandedExecutionRef.current !== autoExpandId &&
        executions.some((execution) => execution.id === autoExpandId)
      ) {
        autoExpandedExecutionRef.current = autoExpandId
        setExpandedRuns((prev) => new Set(prev).add(autoExpandId))
      }
    }
  }, [executions, rawRuns, selectedExecutionId, controlledSelectedRunId])

  useEffect(() => {
    if (controlledSelectedRunId !== undefined) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedExecutionId(controlledSelectedRunId)
    }
  }, [controlledSelectedRunId])

  const toggleRun = (runId: string) => {
    setExpandedRuns((prev) => {
      const next = new Set(prev)
      if (next.has(runId)) next.delete(runId)
      else next.add(runId)
      return next
    })
  }

  const toggleLog = (logId: string) => {
    setExpandedLogs((prev) => {
      const next = new Set(prev)
      if (next.has(logId)) next.delete(logId)
      else next.add(logId)
      return next
    })
  }

  const selectRun = (runId: string) => {
    setSelectedExecutionId(runId)
    onSelectRun?.(rawRuns.find((run) => run.runId === runId) ?? null)
  }

  const openHumanDialog = (
    executionId: string,
    log: ExecutionLog
  ) => {
    if (!log.taskId) return
    setHumanDialog({
      runId: executionId,
      taskId: log.taskId,
      nodeName: log.nodeName,
    })
    setHumanOutput('{}')
    setHumanError(null)
  }

  const submitHumanTask = async () => {
    if (!humanDialog) return
    let parsed: unknown
    try {
      parsed = JSON.parse(humanOutput)
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        throw new Error('输出必须为 JSON 对象')
      }
    } catch (err) {
      setHumanError(
        `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
      )
      return
    }
    setSubmittingHuman(true)
    setHumanError(null)
    try {
      await completeHumanTask(
        humanDialog.runId,
        humanDialog.taskId,
        parsed as Record<string, unknown>
      )
      toast.success('人工任务已提交，流程继续执行')
      setHumanDialog(null)
      await loadExecutions(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setHumanError(message)
      toast.error(`提交人工任务失败：${message}`)
    } finally {
      setSubmittingHuman(false)
    }
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'success':
        return <Check className='h-3 w-3 text-white' />
      case 'error':
        return <X className='h-3 w-3 text-white' />
      case 'running':
        return <Loader2 className='h-3 w-3 animate-spin text-white' />
      default:
        return <Clock className='h-3 w-3 text-white' />
    }
  }

  const getStatusDotClass = (status: string) => {
    switch (status) {
      case 'success':
        return 'bg-green-600'
      case 'error':
        return 'bg-red-600'
      case 'running':
        return 'bg-blue-600'
      default:
        return 'bg-muted-foreground'
    }
  }

  const filteredExecutions = useMemo(() => {
    const indexed = executions.map((item, idx) => ({
      execution: item,
      runNumber: executions.length - idx,
    }))
    if (kindFilter === 'all') return indexed
    return indexed.filter((item) => item.execution.kind === kindFilter)
  }, [executions, kindFilter])

  const totalPages = Math.max(
    1,
    Math.ceil(filteredExecutions.length / RUNS_PER_PAGE)
  )
  const safePage = Math.min(page, totalPages)
  const pagedExecutions = filteredExecutions.slice(
    (safePage - 1) * RUNS_PER_PAGE,
    safePage * RUNS_PER_PAGE
  )

  if (loading) {
    return (
      <div className='flex items-center justify-center py-12'>
        <Spinner />
      </div>
    )
  }

  if (error && executions.length === 0) {
    return (
      <div className='flex flex-col items-center justify-center gap-3 py-12 text-center'>
        <p className='text-destructive text-sm'>加载运行记录失败：{error}</p>
        <Button onClick={() => void loadExecutions()} size='sm' variant='outline'>
          重试
        </Button>
      </div>
    )
  }

  if (executions.length === 0) {
    return (
      <div className='flex flex-col items-center justify-center py-16'>
        <div className='mb-3 rounded-lg border border-dashed p-4'>
          <Play className='text-muted-foreground h-6 w-6' />
        </div>
        <div className='text-foreground text-sm font-medium'>暂无运行记录</div>
        <div className='text-muted-foreground mt-1 text-xs'>
          运行已发布的工作流后，真实执行结果会显示在这里
        </div>
      </div>
    )
  }

  return (
    <>
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <AnimatedSegmentedControl
          layoutId='editor-runs-kind'
          onValueChange={(value) => {
            setKindFilter(value)
            setPage(1)
          }}
          options={[
            { value: 'all', label: `全部 (${executions.length})` },
            { value: 'production', label: '正式' },
            { value: 'test', label: '测试' },
          ]}
          value={kindFilter}
        />
        <span className='text-xs text-muted-foreground tabular-nums'>
          共 {filteredExecutions.length} 条
        </span>
      </div>

      {error && <p className='text-destructive text-xs'>刷新失败：{error}</p>}
      {pagedExecutions.length === 0 ? (
        <div className='rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground'>
          当前筛选下暂无运行记录
        </div>
      ) : (
        pagedExecutions.map(({ execution, runNumber }) => {
          const isExpanded = expandedRuns.has(execution.id)
          const isSelected = selectedExecutionId === execution.id
          const duration = formatDuration(execution.durationMs)
          return (
          <div
            className={cn(
              'group/run bg-card overflow-hidden rounded-lg border transition-all',
              isSelected &&
                'ring-primary ring-2 ring-offset-2 ring-offset-background'
            )}
            key={execution.id}
          >
            <div className='flex w-full items-center gap-3 p-4'>
              <button
                className='hover:bg-muted flex size-5 shrink-0 items-center justify-center rounded-full border-0 transition-colors'
                onClick={() => toggleRun(execution.id)}
                type='button'
              >
                <div
                  className={cn(
                    'flex size-5 items-center justify-center rounded-full border-0',
                    getStatusDotClass(execution.status)
                  )}
                >
                  {getStatusIcon(execution.status)}
                </div>
              </button>

              <button
                className='min-w-0 flex-1 text-left transition-colors hover:opacity-80'
                onClick={() => selectRun(execution.id)}
                type='button'
              >
                <div className='mb-1 flex flex-wrap items-center gap-2'>
                  <span className='max-w-full truncate text-sm font-semibold' title={execution.businessIdentifier || undefined}>
                    {execution.businessIdentifier || `Run #${runNumber}`}
                  </span>
                  <Badge variant='outline'>
                    {execution.kind === 'test'
                      ? `测试 v${execution.version}`
                      : `v${execution.version}`}
                  </Badge>
                  {execution.kind === 'test' && (
                    <Badge
                      data-testid='test-run-badge'
                      variant='secondary'
                    >
                      {execution.testNodeId
                        ? `单节点测试 · ${execution.testNodeId}`
                        : '草稿测试'}
                    </Badge>
                  )}
                </div>
                <div className='text-muted-foreground flex flex-wrap items-center gap-2 font-mono text-xs'>
                  <span>{getRelativeTime(execution.startedAtMs)}</span>
                  {duration && (
                    <>
                      <span>•</span>
                      <span className='tabular-nums'>{duration}</span>
                    </>
                  )}
                  <span>•</span>
                  <span>{execution.tasks.length} 个步骤</span>
                </div>
              </button>

              <Link
                aria-label='在执行中心查看'
                className='hover:bg-muted text-muted-foreground hover:text-foreground flex size-6 shrink-0 items-center justify-center rounded opacity-0 transition-opacity group-hover/run:opacity-100'
                search={{ runId: execution.id }}
                title='在执行中心查看'
                to='/executions'
              >
                <ExternalLink className='size-3.5' />
              </Link>

              <button
                className='hover:bg-muted flex shrink-0 items-center justify-center rounded p-1 transition-colors'
                onClick={() => toggleRun(execution.id)}
                type='button'
              >
                {isExpanded ? (
                  <ChevronDown className='text-muted-foreground h-4 w-4' />
                ) : (
                  <ChevronRight className='text-muted-foreground h-4 w-4' />
                )}
              </button>
            </div>

            <AnimatedCollapse open={isExpanded}>
              <div className='bg-muted/20 border-t'>
                <div className='space-y-4 p-4'>
                  {execution.missingDefinition && (
                    <p className='text-muted-foreground text-xs'>缺少本次运行快照，仅展示引擎任务记录。</p>
                  )}
                  {execution.error && (
                    <div className='rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-xs text-red-600 whitespace-pre-wrap'>
                      失败原因：{execution.error}
                    </div>
                  )}
                  {execution.output !== null && execution.output !== undefined && (
                    <CollapsibleSection copyData={execution.output} title='最终输出'>
                      <RichResultView allowExport compact data={execution.output} />
                    </CollapsibleSection>
                  )}
                  {execution.tasks.length === 0 ? (
                    <div className='text-muted-foreground py-4 text-center text-xs'>
                      暂无步骤记录
                    </div>
                  ) : (() => {
                    const rawRun = rawRuns.find(
                      (item) => item.runId === execution.id
                    )
                    const hasLoopTasks = Boolean(
                      rawRun?.tasks.some(
                        (t) =>
                          t.taskType === 'DO_WHILE' ||
                          (t.iteration !== null && t.iteration > 0) ||
                          (t.referenceTaskName ?? '').endsWith('__eval_exit')
                      )
                    )
                    if (rawRun && hasLoopTasks) {
                      return (
                        <ExecutionStepsView
                          business={rawRun.definitionSnapshot?.business}
                          canvas={rawRun.definitionSnapshot?.canvas}
                          onCompleteHuman={(task) =>
                            openHumanDialog(execution.id, {
                              id: task.taskId,
                              taskId: task.taskId,
                              nodeId: task.referenceTaskName ?? task.taskId,
                              nodeName: task.referenceTaskName ?? task.taskId,
                              nodeType: 'HUMAN',
                              status: 'running',
                              startedAtMs: Date.now(),
                              durationMs: null,
                              error: null,
                            })
                          }
                          runId={execution.id}
                          tasks={rawRun.tasks}
                        />
                      )
                    }
                    return (
                      <div>
                        {execution.tasks.map((log, logIndex) => (
                          <ExecutionLogEntry
                            executionId={execution.id}
                            getStatusDotClass={getStatusDotClass}
                            getStatusIcon={getStatusIcon}
                            isExpanded={expandedLogs.has(log.id)}
                            isFirst={logIndex === 0}
                            isLast={logIndex === execution.tasks.length - 1}
                            key={log.id}
                            log={log}
                            onCompleteHuman={
                              (execution.status === 'running' ||
                                execution.status === 'pending') &&
                              log.nodeType === 'HUMAN' &&
                              log.taskId
                                ? () => openHumanDialog(execution.id, log)
                                : undefined
                            }
                            onToggle={() => toggleLog(log.id)}
                          />
                        ))}
                      </div>
                    )
                  })()}
                  <div className='text-muted-foreground font-mono text-[10px]'>
                    运行标识：{execution.conductorWorkflowId}
                  </div>
                </div>
              </div>
            </AnimatedCollapse>
          </div>
          )
        })
      )}
      {totalPages > 1 && (
        <div className='flex items-center justify-between gap-2 pt-1'>
          <span className='text-xs text-muted-foreground tabular-nums'>
            第 {safePage} / {totalPages} 页
          </span>
          <div className='flex items-center gap-1.5'>
            <Button
              disabled={safePage <= 1}
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              size='sm'
              variant='outline'
            >
              上一页
            </Button>
            <Button
              disabled={safePage >= totalPages}
              onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              size='sm'
              variant='outline'
            >
              下一页
            </Button>
          </div>
        </div>
      )}
    </div>
    <Dialog
      onOpenChange={(open) => {
        if (!open && !submittingHuman) setHumanDialog(null)
      }}
      open={humanDialog !== null}
    >
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>处理人工任务</DialogTitle>
          <DialogDescription>
            节点「{humanDialog?.nodeName}」等待人工处理。提交输出后，后续节点将继续执行；请按节点输出约定填写 JSON 对象。
          </DialogDescription>
        </DialogHeader>
        <div className='space-y-2'>
          <Textarea
            className='min-h-28 font-mono text-xs'
            data-testid='human-task-output'
            onChange={(event) => setHumanOutput(event.target.value)}
            placeholder='{"approved": true}'
            value={humanOutput}
          />
          {humanError && (
            <p className='text-destructive text-xs'>{humanError}</p>
          )}
        </div>
        <DialogFooter>
          <Button
            disabled={submittingHuman}
            onClick={() => setHumanDialog(null)}
            type='button'
            variant='outline'
          >
            取消
          </Button>
          <Button
            disabled={submittingHuman}
            onClick={() => void submitHumanTask()}
            type='button'
          >
            {submittingHuman ? (
              <Loader2 className='size-4 animate-spin' />
            ) : null}
            提交并推进流程
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
}
