import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { SchemaField } from '@workbench-workflow/contracts'
import {
  ChevronDown,
  Copy,
  ExternalLink,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Main } from '@/components/layout/main'
import * as opsApi from '@/features/operations/api'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import { HumanOutputForm } from '@/features/operations/human-output-form'
import {
  durationBetween,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  isActiveRunStatus,
  runStatusLabel,
  runStatusVariant,
  sourceLabel,
  taskStatusLabel,
  taskStatusVariant,
} from '@/features/operations/run-status'
import { getStartSchema } from '@/features/operations/start-input-form'
import * as workflowsApi from '@/features/workflows/api/workflows-api'

export interface ExecutionsSearch {
  status?: string
  workflowId?: string
  kind?: string
  source?: string
  runId?: string
}

type DetailTab = 'overview' | 'tasks' | 'events'

interface ExecutionsPageProps {
  search: ExecutionsSearch
  onSearchChange: (next: ExecutionsSearch) => void
}

const PAGE_SIZE = 10

function taskTypeLabel(type: string | null): string {
  switch (type) {
    case 'HUMAN':
      return '人工'
    case 'AGENT':
      return 'Agent'
    case 'TASK':
      return '任务'
    case 'SUB_WORKFLOW':
      return '子流程'
    default:
      return type ?? '任务'
  }
}

/** 去掉后端原因中的全大写错误码前缀，保留面向用户的中文说明 */
function readableReason(reason: string | null): string {
  if (!reason) return ''
  const cleaned = reason.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '').trim()
  return cleaned || reason
}

function isPendingHumanTask(task: workflowsApi.RunTaskView): boolean {
  return (
    task.taskType === 'HUMAN' &&
    (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED') &&
    Boolean(task.taskId)
  )
}

function isPrimitiveValue(
  value: unknown
): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
}

function PayloadView({
  data,
  labels,
  emptyText = '暂无数据',
}: {
  data: Record<string, unknown> | null | undefined
  labels?: Record<string, string>
  emptyText?: string
}) {
  const entries = Object.entries(data ?? {})
  if (entries.length === 0) {
    return <p className='text-sm text-muted-foreground'>{emptyText}</p>
  }
  return (
    <dl className='flex flex-col gap-3 rounded-md border bg-muted/30 p-3 text-sm'>
      {entries.map(([key, value]) => {
        const label = labels?.[key]
        return (
          <div className='flex flex-col gap-1 sm:flex-row sm:gap-3' key={key}>
            <dt className='w-44 shrink-0 text-muted-foreground'>
              {label ?? key}
              {label ? (
                <span className='ml-1 font-mono text-xs'>({key})</span>
              ) : null}
            </dt>
            <dd className='min-w-0 break-words'>
              {isPrimitiveValue(value) ? (
                <span className={value === null ? 'text-muted-foreground' : ''}>
                  {value === null
                    ? '（空）'
                    : typeof value === 'boolean'
                      ? value
                        ? '是'
                        : '否'
                      : String(value)}
                </span>
              ) : (
                <pre className='max-h-40 overflow-auto rounded bg-muted/50 p-2 font-mono text-xs'>
                  {JSON.stringify(value, null, 2)}
                </pre>
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

/** 执行中心：全局运行筛选/分页、运行控制、渐进式详情与人工处理；支持 URL 深链 */
export function ExecutionsPage({
  search,
  onSearchChange,
}: ExecutionsPageProps) {
  const [workflows, setWorkflows] = useState<workflowsApi.WorkflowSummary[]>([])
  const [items, setItems] = useState<workflowsApi.RunView[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)

  const [detailOpen, setDetailOpen] = useState(false)
  const [detailTab, setDetailTab] = useState<DetailTab>('overview')
  const [detail, setDetail] = useState<workflowsApi.RunView | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [events, setEvents] = useState<
    Awaited<ReturnType<typeof opsApi.getRunEvents>>
  >([])
  const [workflowDetail, setWorkflowDetail] =
    useState<workflowsApi.WorkflowDraftResponse | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)

  const [humanTask, setHumanTask] = useState<{
    taskId: string
    nodeName: string
    outputSchema: SchemaField[]
    inputData: Record<string, unknown>
  } | null>(null)
  const [humanOutput, setHumanOutput] = useState<Record<string, unknown>>({})
  const [humanValid, setHumanValid] = useState(true)
  const [submittingHuman, setSubmittingHuman] = useState(false)
  const detailRunIdRef = useRef<string | null>(null)

  useEffect(() => {
    workflowsApi
      .listWorkflows()
      .then(setWorkflows)
      .catch(() => undefined)
  }, [])

  // 外部通过 URL 改变筛选时（如从概览跳转失败运行）重置分页
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOffset(0)
  }, [search.status, search.workflowId, search.kind, search.source])

  const filters = useMemo<opsApi.GlobalRunFilters>(
    () => ({
      status: search.status,
      workflowId: search.workflowId,
      kind: search.kind,
      source: search.source,
      limit: PAGE_SIZE,
      offset,
    }),
    [search.status, search.workflowId, search.kind, search.source, offset]
  )

  const loadRuns = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true)
      try {
        const result = await opsApi.listGlobalRuns(filters)
        setItems(result.items)
        setTotal(result.total)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [filters]
  )

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRuns()
  }, [loadRuns])

  useEffect(() => {
    if (!items.some((run) => isActiveRunStatus(run.status))) return
    const timer = window.setTimeout(() => void loadRuns(false), 3000)
    return () => window.clearTimeout(timer)
  }, [items, loadRuns])

  const updateFilter = (patch: Partial<ExecutionsSearch>) => {
    setOffset(0)
    onSearchChange({ ...search, ...patch })
  }

  const clearFilters = () => {
    setOffset(0)
    onSearchChange({})
  }

  const loadDetail = useCallback(async (runId: string) => {
    setDetailLoading(true)
    setDetailError(null)
    try {
      const run = await workflowsApi.getWorkflowRun(runId)
      setDetail(run)
      const [eventList, workflow] = await Promise.all([
        opsApi.getRunEvents(runId).catch(() => []),
        workflowsApi.getWorkflow(run.workflowId).catch(() => null),
      ])
      setEvents(eventList)
      setWorkflowDetail(workflow)
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err))
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const openDetail = (runId: string, tab: DetailTab = 'overview') => {
    detailRunIdRef.current = runId
    setDetailOpen(true)
    setDetailTab(tab)
    setDetail(null)
    setEvents([])
    setWorkflowDetail(null)
    void loadDetail(runId)
    if (search.runId !== runId) {
      onSearchChange({ ...search, runId })
    }
  }

  // 支持 /executions?runId=xxx 深链：从概览、人工任务或触发记录直达运行详情
  useEffect(() => {
    const runId = search.runId
    if (!runId || detailRunIdRef.current === runId) return
    detailRunIdRef.current = runId
    setDetailTab('overview')
    setDetailOpen(true)
    setDetail(null)
    setEvents([])
    setWorkflowDetail(null)
    void loadDetail(runId)
  }, [search.runId, loadDetail])

  useEffect(() => {
    if (!detailOpen || !detail) return
    if (!isActiveRunStatus(detail.status)) return
    const timer = window.setTimeout(() => {
      const id = detailRunIdRef.current
      if (id) void loadDetail(id)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [detail, detailOpen, loadDetail])

  const handleAction = async (
    action: 'cancel' | 'pause' | 'resume' | 'retry' | 'rerun'
  ) => {
    if (!detail) return
    setActing(action)
    try {
      if (action === 'rerun') {
        const result = await opsApi.rerunRun(detail.runId)
        toast.success('已启动新的运行', {
          action: {
            label: '查看新运行',
            onClick: () => openDetail(result.runId),
          },
        })
        await loadRuns(false)
      } else {
        const updated = await opsApi.controlRun(detail.runId, action)
        setDetail(updated)
        toast.success(
          action === 'cancel'
            ? '已请求取消运行'
            : action === 'pause'
              ? '已暂停运行'
              : action === 'resume'
                ? '已恢复运行'
                : '已请求重试失败任务'
        )
        await loadRuns(false)
        await loadDetail(updated.runId)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setActing(null)
      setCancelOpen(false)
    }
  }

  const resolveNodeLabel = (nodeId: string): string => {
    const node = workflowDetail?.canvas.nodes.find((item) => item.id === nodeId)
    return node?.label ?? nodeId
  }

  const openHumanDialog = (task: {
    taskId: string
    referenceTaskName: string | null
    inputData: Record<string, unknown>
  }) => {
    if (!workflowDetail) {
      toast.error('工作流配置尚未加载，请稍后重试')
      return
    }
    const nodeId = task.referenceTaskName
      ? task.referenceTaskName.replace(/(__\d+)+$/, '')
      : ''
    const nodeConfig = workflowDetail.business.nodes[nodeId]
    const humanConfig =
      nodeConfig && nodeConfig.kind === 'human' ? nodeConfig : undefined
    setHumanTask({
      taskId: task.taskId,
      nodeName: resolveNodeLabel(nodeId) || task.taskId,
      outputSchema: humanConfig?.outputSchema ?? [],
      inputData: task.inputData,
    })
    setHumanOutput({})
    setHumanValid(true)
  }

  const submitHumanTask = async () => {
    if (!detail || !humanTask) return
    if (!humanValid) {
      toast.error('请先修正表单中的错误')
      return
    }
    setSubmittingHuman(true)
    try {
      await workflowsApi.completeHumanTask(
        detail.runId,
        humanTask.taskId,
        humanOutput
      )
      toast.success('已提交，流程继续执行')
      setHumanTask(null)
      await loadDetail(detail.runId)
      await loadRuns(false)
    } catch (err) {
      toast.error(
        `提交人工任务失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setSubmittingHuman(false)
    }
  }

  const hasFilters = Boolean(
    search.status || search.workflowId || search.kind || search.source
  )
  const advancedFilterCount = (search.kind ? 1 : 0) + (search.source ? 1 : 0)
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1
  const hasRunning = items.some((run) => isActiveRunStatus(run.status))
  const startSchema = getStartSchema(workflowDetail?.business)
  const inputLabels = Object.fromEntries(
    startSchema.map((field) => [field.name, field.description || field.name])
  )
  const pendingTasks = detail
    ? detail.tasks.filter((task) => isPendingHumanTask(task))
    : []

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>执行中心</h1>
          <p className='text-sm text-muted-foreground'>
            查看每次运行的结果，处理等待人工确认的步骤，或重试失败的运行
          </p>
        </div>
        <div className='flex items-center gap-2'>
          {hasRunning && (
            <Badge variant='secondary'>运行中自动刷新</Badge>
          )}
          <Button
            disabled={loading}
            onClick={() => void loadRuns()}
            size='sm'
            variant='outline'
          >
            {loading ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
        </div>
      </div>

      <Collapsible className='mb-4'>
        <div className='flex flex-wrap items-end gap-3'>
          <Field className='w-full sm:w-56'>
            <FieldLabel htmlFor='run-filter-workflow'>工作流</FieldLabel>
            <Select
              onValueChange={(value) =>
                updateFilter({
                  workflowId: value === 'all' ? undefined : value,
                })
              }
              value={search.workflowId ?? 'all'}
            >
              <SelectTrigger className='w-full' id='run-filter-workflow'>
                <SelectValue placeholder='全部工作流' />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value='all'>全部工作流</SelectItem>
                  {workflows.map((workflow) => (
                    <SelectItem key={workflow.id} value={workflow.id}>
                      {workflow.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field className='w-full sm:w-40'>
            <FieldLabel htmlFor='run-filter-status'>状态</FieldLabel>
            <Select
              onValueChange={(value) =>
                updateFilter({ status: value === 'all' ? undefined : value })
              }
              value={search.status ?? 'all'}
            >
              <SelectTrigger className='w-full' id='run-filter-status'>
                <SelectValue placeholder='全部状态' />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value='all'>全部状态</SelectItem>
                  <SelectItem value='RUNNING'>运行中</SelectItem>
                  <SelectItem value='PAUSED'>已暂停</SelectItem>
                  <SelectItem value='COMPLETED'>已完成</SelectItem>
                  <SelectItem value='FAILED'>失败</SelectItem>
                  <SelectItem value='TERMINATED'>已终止</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <CollapsibleTrigger asChild>
            <Button size='sm' variant='outline'>
              <ChevronDown data-icon='inline-start' />
              更多筛选
              {advancedFilterCount > 0 && (
                <Badge variant='secondary'>{advancedFilterCount}</Badge>
              )}
            </Button>
          </CollapsibleTrigger>
          {hasFilters && (
            <Button
              className='ml-auto'
              onClick={clearFilters}
              size='sm'
              variant='ghost'
            >
              清除筛选
            </Button>
          )}
        </div>
        <CollapsibleContent>
          <FieldGroup className='mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <Field>
              <FieldLabel htmlFor='run-filter-kind'>运行类型</FieldLabel>
              <Select
                onValueChange={(value) =>
                  updateFilter({ kind: value === 'all' ? undefined : value })
                }
                value={search.kind ?? 'all'}
              >
                <SelectTrigger className='w-full' id='run-filter-kind'>
                  <SelectValue placeholder='全部类型' />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='all'>全部类型</SelectItem>
                    <SelectItem value='production'>正式运行</SelectItem>
                    <SelectItem value='test'>草稿测试</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor='run-filter-source'>触发来源</FieldLabel>
              <Select
                onValueChange={(value) =>
                  updateFilter({ source: value === 'all' ? undefined : value })
                }
                value={search.source ?? 'all'}
              >
                <SelectTrigger className='w-full' id='run-filter-source'>
                  <SelectValue placeholder='全部来源' />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='all'>全部来源</SelectItem>
                    <SelectItem value='manual'>手动运行</SelectItem>
                    <SelectItem value='trigger'>触发器</SelectItem>
                    <SelectItem value='webhook'>Webhook</SelectItem>
                    <SelectItem value='schedule'>定时调度</SelectItem>
                    <SelectItem value='rerun'>重新执行</SelectItem>
                    <SelectItem value='capability'>能力调用</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载运行失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void loadRuns()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && items.length === 0 ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-20 w-full' />
          <Skeleton className='h-20 w-full' />
          <Skeleton className='h-20 w-full' />
        </div>
      ) : items.length === 0 ? (
        <Empty className='border'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <Play />
            </EmptyMedia>
            <EmptyTitle>
              {hasFilters ? '没有符合筛选条件的运行' : '还没有运行记录'}
            </EmptyTitle>
            <EmptyDescription>
              {hasFilters
                ? '可以调整筛选条件，或清除筛选查看全部运行。'
                : '在工作流编辑器中发布并运行；也可以在开始节点配置触发方式，让流程自动启动。'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className='flex flex-wrap justify-center gap-2'>
            {hasFilters ? (
              <Button onClick={clearFilters} size='sm' variant='outline'>
                清除筛选
              </Button>
            ) : (
              <Button size='sm' asChild>
                <Link to='/workflows'>打开工作流</Link>
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <Card className='hidden md:block'>
            <CardHeader>
              <CardTitle>运行列表</CardTitle>
              <CardDescription>
                共 {total} 条记录，当前第 {offset + 1} -{' '}
                {Math.min(offset + PAGE_SIZE, total)} 条；状态实时更新
              </CardDescription>
            </CardHeader>
            <CardContent className='flex flex-col gap-4'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>工作流</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>类型 / 来源</TableHead>
                    <TableHead>开始时间</TableHead>
                    <TableHead>耗时 / 步骤</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((run) => {
                    const duration = durationBetween(run.startTime, run.endTime)
                    const pendingHumans = run.tasks.filter((task) =>
                      isPendingHumanTask(task)
                    ).length
                    return (
                      <TableRow data-testid='run-row' key={run.runId}>
                        <TableCell>
                          <div className='flex flex-col gap-1'>
                            <span className='font-medium'>
                              {run.workflowName ?? run.workflowId}
                            </span>
                            <span className='text-xs text-muted-foreground'>
                              v{run.workflowVersion}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <Badge variant={runStatusVariant(run.status)}>
                              {runStatusLabel(run.status)}
                            </Badge>
                            {pendingHumans > 0 && (
                              <Button
                                onClick={() => openDetail(run.runId, 'tasks')}
                                size='sm'
                                variant='outline'
                              >
                                <UserCheck data-icon='inline-start' />
                                处理人工任务（{pendingHumans}）
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <Badge
                              variant={
                                run.kind === 'test' ? 'outline' : 'secondary'
                              }
                            >
                              {run.kind === 'test' ? '草稿测试' : '正式运行'}
                            </Badge>
                            <Badge variant='outline'>
                              {sourceLabel(run.source)}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell className='text-xs'>
                          <div>{formatDateTime(run.createdAt)}</div>
                          <div className='text-muted-foreground'>
                            {formatRelativeTime(run.createdAt)}
                          </div>
                        </TableCell>
                        <TableCell className='text-xs'>
                          <div>{formatDuration(duration)}</div>
                          <div className='text-muted-foreground'>
                            {run.tasks.length} 个步骤
                          </div>
                        </TableCell>
                        <TableCell className='text-right'>
                          <Button
                            onClick={() => openDetail(run.runId)}
                            size='sm'
                            variant='outline'
                          >
                            查看详情
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <div className='flex flex-col gap-3 md:hidden'>
            {items.map((run) => {
              const duration = durationBetween(run.startTime, run.endTime)
              const pendingHumans = run.tasks.filter((task) =>
                isPendingHumanTask(task)
              ).length
              return (
                <Card data-testid='run-card' key={run.runId}>
                  <CardHeader>
                    <div className='flex items-start justify-between gap-2'>
                      <div className='flex flex-col gap-1'>
                        <CardTitle className='text-base'>
                          {run.workflowName ?? run.workflowId}
                        </CardTitle>
                        <CardDescription className='text-xs'>
                          v{run.workflowVersion} · {sourceLabel(run.source)} ·{' '}
                          {formatRelativeTime(run.createdAt)}
                        </CardDescription>
                      </div>
                      <Badge variant={runStatusVariant(run.status)}>
                        {runStatusLabel(run.status)}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className='flex flex-col gap-3 text-xs'>
                    <div className='flex flex-wrap gap-1.5'>
                      <Badge
                        variant={run.kind === 'test' ? 'outline' : 'secondary'}
                      >
                        {run.kind === 'test' ? '草稿测试' : '正式运行'}
                      </Badge>
                      <Badge variant='outline'>
                        {run.tasks.length} 个步骤
                        {duration !== null
                          ? ` · ${formatDuration(duration)}`
                          : run.status === 'RUNNING'
                            ? ' · 运行中'
                            : ''}
                      </Badge>
                    </div>
                    <div className='flex flex-wrap gap-2'>
                      <Button
                        onClick={() => openDetail(run.runId)}
                        size='sm'
                        variant='outline'
                      >
                        查看详情
                      </Button>
                      {pendingHumans > 0 && (
                        <Button
                          onClick={() => openDetail(run.runId, 'tasks')}
                          size='sm'
                        >
                          <UserCheck data-icon='inline-start' />
                          处理人工任务（{pendingHumans}）
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>

          {total > PAGE_SIZE && (
            <div className='mt-4 flex items-center justify-between gap-2'>
              <span className='text-xs text-muted-foreground'>
                第 {currentPage} / {totalPages} 页 · 共 {total} 条
              </span>
              <div className='flex items-center gap-2'>
                <Button
                  disabled={offset === 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  size='sm'
                  variant='outline'
                >
                  上一页
                </Button>
                <Button
                  disabled={offset + PAGE_SIZE >= total || loading}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  size='sm'
                  variant='outline'
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <Sheet
        onOpenChange={(open) => {
          setDetailOpen(open)
          if (!open) {
            setHumanTask(null)
            detailRunIdRef.current = null
            if (search.runId) {
              onSearchChange({ ...search, runId: undefined })
            }
          }
        }}
        open={detailOpen}
      >
        <SheetContent
          className='w-full overflow-y-auto sm:max-w-xl'
          side='right'
        >
          <SheetHeader>
            <SheetTitle>运行详情</SheetTitle>
            <SheetDescription>
              {detail
                ? `${detail.workflowName ?? detail.workflowId} · v${detail.workflowVersion} · ${sourceLabel(detail.source)}`
                : '正在读取运行详情…'}
            </SheetDescription>
          </SheetHeader>

          {detailLoading && !detail ? (
            <div className='flex flex-col gap-3 px-4 pb-4'>
              <Skeleton className='h-8 w-64' />
              <Skeleton className='h-28 w-full' />
              <Skeleton className='h-40 w-full' />
            </div>
          ) : detailError ? (
            <div className='px-4 pb-4'>
              <Alert variant='destructive'>
                <AlertTitle>读取运行详情失败</AlertTitle>
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            </div>
          ) : detail ? (
            <div className='flex flex-col gap-4 px-4 pb-6'>
              <div className='flex flex-wrap items-center gap-2'>
                <Badge variant={runStatusVariant(detail.status)}>
                  {runStatusLabel(detail.status)}
                </Badge>
                <Badge variant='outline'>
                  {detail.kind === 'test' ? '草稿测试' : '正式运行'}
                </Badge>
                <Badge variant='secondary'>
                  {sourceLabel(detail.source)}
                </Badge>
              </div>

              <div className='flex flex-wrap gap-2'>
                {pendingTasks.length > 0 && (
                  <Button
                    onClick={() =>
                      openHumanDialog({
                        taskId: pendingTasks[0].taskId!,
                        referenceTaskName:
                          pendingTasks[0].referenceTaskName,
                        inputData: pendingTasks[0].inputData,
                      })
                    }
                    size='sm'
                  >
                    <UserCheck data-icon='inline-start' />
                    处理人工任务（{pendingTasks.length}）
                  </Button>
                )}
                {detail.status === 'RUNNING' && (
                  <Button
                    disabled={acting !== null}
                    onClick={() => void handleAction('pause')}
                    size='sm'
                    variant='outline'
                  >
                    <Pause data-icon='inline-start' />
                    暂停
                  </Button>
                )}
                {detail.status === 'PAUSED' && (
                  <Button
                    disabled={acting !== null}
                    onClick={() => void handleAction('resume')}
                    size='sm'
                    variant='outline'
                  >
                    恢复运行
                  </Button>
                )}
                {['FAILED', 'TERMINATED', 'TIMED_OUT'].includes(
                  detail.status
                ) && (
                  <Button
                    disabled={acting !== null}
                    onClick={() => void handleAction('retry')}
                    size='sm'
                    variant='outline'
                  >
                    重试失败任务
                  </Button>
                )}
                <Button
                  disabled={acting !== null}
                  onClick={() => void handleAction('rerun')}
                  size='sm'
                  variant='outline'
                >
                  {acting === 'rerun' ? (
                    <Spinner data-icon='inline-start' />
                  ) : (
                    <RotateCcw data-icon='inline-start' />
                  )}
                  重新执行
                </Button>
                {isActiveRunStatus(detail.status) && (
                  <Button
                    disabled={acting !== null}
                    onClick={() => setCancelOpen(true)}
                    size='sm'
                    variant='outline'
                  >
                    {acting === 'cancel' ? (
                      <Spinner data-icon='inline-start' />
                    ) : (
                      <XCircle data-icon='inline-start' />
                    )}
                    取消运行
                  </Button>
                )}
                <Button size='sm' variant='ghost' asChild>
                  <Link
                    params={{ workflowId: detail.workflowId }}
                    to='/workflows/$workflowId'
                  >
                    <ExternalLink data-icon='inline-start' />
                    打开工作流
                  </Link>
                </Button>
              </div>

              {detail.reasonForIncompletion && (
                <Alert variant='destructive'>
                  <AlertTitle>运行失败</AlertTitle>
                  <AlertDescription className='flex flex-col gap-1'>
                    <span className='whitespace-pre-wrap'>
                      {readableReason(detail.reasonForIncompletion)}
                    </span>
                    <span className='text-xs'>
                      可在“任务”页签查看具体失败步骤，或点击“重试失败任务”。
                    </span>
                  </AlertDescription>
                </Alert>
              )}

              <Tabs
                onValueChange={(value) => setDetailTab(value as DetailTab)}
                value={detailTab}
              >
                <TabsList>
                  <TabsTrigger value='overview'>概览</TabsTrigger>
                  <TabsTrigger value='tasks'>
                    任务（{detail.tasks.length}）
                  </TabsTrigger>
                  <TabsTrigger value='events'>
                    事件（{events.length}）
                  </TabsTrigger>
                </TabsList>
                <TabsContent value='overview'>
                  <div className='flex flex-col gap-4'>
                    <div className='flex flex-col gap-2'>
                      <span className='text-sm font-medium'>输入</span>
                      <PayloadView
                        data={detail.input}
                        emptyText='本次运行没有输入数据'
                        labels={inputLabels}
                      />
                    </div>
                    <Separator />
                    <div className='flex flex-col gap-2'>
                      <span className='text-sm font-medium'>输出</span>
                      <PayloadView
                        data={detail.output}
                        emptyText='运行尚未产出结果'
                      />
                    </div>
                    <Separator />
                    <Collapsible>
                      <CollapsibleTrigger asChild>
                        <Button
                          className='w-fit'
                          size='sm'
                          variant='outline'
                        >
                          <ChevronDown data-icon='inline-start' />
                          运行信息与原始数据
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className='mt-2 flex flex-col gap-3 text-xs'>
                        <div className='flex flex-wrap items-center gap-2'>
                          <span className='text-muted-foreground'>运行 ID：</span>
                          <span className='font-mono break-all'>
                            {detail.runId}
                          </span>
                          <Button
                            aria-label='复制运行 ID'
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(detail.runId)
                                .then(() => toast.success('运行 ID 已复制'))
                                .catch(() => toast.error('复制失败'))
                            }}
                            size='icon'
                            variant='ghost'
                          >
                            <Copy />
                          </Button>
                        </div>
                        <div className='flex flex-col gap-1'>
                          <span className='text-muted-foreground'>
                            原始输入 / 输出（JSON）
                          </span>
                          <pre className='max-h-52 overflow-auto rounded-md bg-muted/50 p-3 font-mono'>
                            {JSON.stringify(
                              {
                                input: detail.input,
                                output: detail.output,
                              },
                              null,
                              2
                            )}
                          </pre>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                </TabsContent>
                <TabsContent value='tasks'>
                  {detail.tasks.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>
                      暂无任务记录
                    </p>
                  ) : (
                    <div className='flex flex-col'>
                      {detail.tasks.map((task, index) => {
                        const taskDuration = durationBetween(
                          task.startTime,
                          task.endTime
                        )
                        const pendingHuman = isPendingHumanTask(task)
                        const nodeId = task.referenceTaskName
                          ? task.referenceTaskName.replace(/(__\d+)+$/, '')
                          : ''
                        const displayName = nodeId
                          ? resolveNodeLabel(nodeId)
                          : '任务'
                        return (
                          <div
                            className='flex flex-col gap-2'
                            key={
                              task.taskId ??
                              `${task.referenceTaskName}-${index}`
                            }
                          >
                            {index > 0 && <Separator />}
                            <div className='flex flex-col gap-2 py-1 text-xs'>
                              <div className='flex flex-wrap items-center justify-between gap-2'>
                                <div className='flex flex-wrap items-center gap-2'>
                                  <span className='text-sm font-medium'>
                                    {displayName}
                                  </span>
                                  <Badge variant='outline'>
                                    {taskTypeLabel(task.taskType)}
                                  </Badge>
                                  <Badge
                                    variant={taskStatusVariant(task.status)}
                                  >
                                    {taskStatusLabel(task.status)}
                                  </Badge>
                                  {task.iteration !== null &&
                                    task.iteration > 0 && (
                                      <Badge variant='secondary'>
                                        第 {task.iteration} 轮
                                      </Badge>
                                    )}
                                  {task.retryCount !== null &&
                                    task.retryCount > 0 && (
                                      <Badge variant='destructive'>
                                        重试 {task.retryCount}
                                      </Badge>
                                    )}
                                </div>
                                <div className='flex items-center gap-3 text-muted-foreground'>
                                  <span>
                                    耗时 {formatDuration(taskDuration)}
                                  </span>
                                  {pendingHuman && (
                                    <Button
                                      data-testid='execution-complete-human'
                                      onClick={() =>
                                        openHumanDialog({
                                          taskId: task.taskId!,
                                          referenceTaskName:
                                            task.referenceTaskName,
                                          inputData: task.inputData,
                                        })
                                      }
                                      size='sm'
                                    >
                                      <UserCheck data-icon='inline-start' />
                                      处理人工任务
                                    </Button>
                                  )}
                                </div>
                              </div>
                              {task.reasonForIncompletion && (
                                <p className='text-destructive'>
                                  {readableReason(task.reasonForIncompletion)}
                                </p>
                              )}
                              <Collapsible>
                                <CollapsibleTrigger asChild>
                                  <Button
                                    className='w-fit'
                                    size='sm'
                                    variant='ghost'
                                  >
                                    <ChevronDown data-icon='inline-start' />
                                    查看输入输出
                                  </Button>
                                </CollapsibleTrigger>
                                <CollapsibleContent>
                                  <div className='mt-2 grid gap-2 sm:grid-cols-2'>
                                    <pre className='max-h-48 overflow-auto rounded bg-muted/50 p-2 font-mono'>
                                      输入：{'\n'}
                                      {JSON.stringify(task.inputData, null, 2)}
                                    </pre>
                                    <pre className='max-h-48 overflow-auto rounded bg-muted/50 p-2 font-mono'>
                                      输出：{'\n'}
                                      {task.outputData
                                        ? JSON.stringify(
                                            task.outputData,
                                            null,
                                            2
                                          )
                                        : '暂无输出'}
                                    </pre>
                                  </div>
                                </CollapsibleContent>
                              </Collapsible>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </TabsContent>
                <TabsContent value='events'>
                  {events.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>暂无事件</p>
                  ) : (
                    <div className='flex flex-col gap-1 rounded-md bg-muted/50 p-3 font-mono text-xs'>
                      {events.map((event, index) => (
                        <div
                          className='flex gap-2'
                          key={`${event.timestamp}-${index}`}
                        >
                          <span className='shrink-0 text-muted-foreground'>
                            {formatDateTime(event.timestamp)}
                          </span>
                          <span>{event.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        description='取消后该运行会立即终止，后续步骤不会继续执行。'
        onConfirm={() => handleAction('cancel')}
        onOpenChange={setCancelOpen}
        open={cancelOpen}
        title='确认取消这次运行？'
        confirmLabel='取消运行'
      />

      <Dialog
        onOpenChange={(open) => {
          if (!open && !submittingHuman) setHumanTask(null)
        }}
        open={humanTask !== null}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>处理人工任务</DialogTitle>
            <DialogDescription>
              步骤「{humanTask?.nodeName}」正在等待人工处理，提交后流程会继续执行。
            </DialogDescription>
          </DialogHeader>
          {humanTask && (
            <div className='flex flex-col gap-3'>
              {Object.keys(humanTask.inputData).length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button className='w-fit' size='sm' variant='outline'>
                      <ChevronDown data-icon='inline-start' />
                      查看任务上下文
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className='mt-2 max-h-40 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-xs'>
                      {JSON.stringify(humanTask.inputData, null, 2)}
                    </pre>
                  </CollapsibleContent>
                </Collapsible>
              )}
              <HumanOutputForm
                key={humanTask.taskId}
                onChange={(next, valid) => {
                  setHumanOutput(next)
                  setHumanValid(valid)
                }}
                schema={humanTask.outputSchema}
                value={humanOutput}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              disabled={submittingHuman}
              onClick={() => setHumanTask(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              data-testid='execution-submit-human'
              disabled={submittingHuman || !humanValid}
              onClick={() => void submitHumanTask()}
            >
              {submittingHuman && <Spinner data-icon='inline-start' />}
              提交并继续流程
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
