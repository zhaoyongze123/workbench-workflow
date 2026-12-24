import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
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
import { RichResultView } from '@/components/rich-result-view'
import { StatusIndicator } from '@/components/status-indicator'
import * as opsApi from '@/features/operations/api'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import { HumanOutputForm } from '@/features/operations/human-output-form'
import {
  invalidateRunData,
  useGlobalRunsQuery,
  useRunDetailQuery,
  useRunEventsQuery,
  useWorkflowDetailQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import {
  durationBetween,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  isActiveRunStatus,
  sourceLabel,
} from '@/features/operations/run-status'
import { getStartSchema } from '@/features/operations/start-input-form'
import { useRunStream } from '@/features/operations/use-run-stream'
import * as workflowsApi from '@/features/workflows/api/workflows-api'
import { ExecutionTopology } from './execution-topology'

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
      return '人工确认'
    case 'AGENT':
      return 'Agent'
    case 'TASK':
      return '步骤'
    case 'SUB_WORKFLOW':
      return '子流程'
    default:
      return type ?? '步骤'
  }
}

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

/** 执行中心：TanStack Query 驱动的运行筛选、分页、实时只读拓扑视图与人工任务处理 */
export function ExecutionsPage({
  search,
  onSearchChange,
}: ExecutionsPageProps) {
  const queryClient = useQueryClient()
  const filterKey = `${search.status ?? ''}|${search.workflowId ?? ''}|${search.kind ?? ''}|${search.source ?? ''}`
  const [pagination, setPagination] = useState({ key: filterKey, offset: 0 })
  const offset = pagination.key === filterKey ? pagination.offset : 0
  const setOffset = (nextOffset: number) =>
    setPagination({ key: filterKey, offset: nextOffset })

  const [detailTab, setDetailTab] = useState<DetailTab>('overview')
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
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

  const workflowsQuery = useWorkflowsQuery()
  const workflows = workflowsQuery.data ?? []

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

  const runsQuery = useGlobalRunsQuery(filters)
  const items = runsQuery.data?.items ?? []
  const total = runsQuery.data?.total ?? 0

  const activeRunId = search.runId ?? null
  const detailOpen = Boolean(activeRunId)
  const detailQuery = useRunDetailQuery(activeRunId)
  const detail = detailQuery.data ?? null
  const detailIsActive = detail ? isActiveRunStatus(detail.status) : false
  useRunStream(activeRunId, { enabled: detailOpen && detailIsActive })
  const eventsQuery = useRunEventsQuery(activeRunId, detailIsActive)
  const events = eventsQuery.data ?? []
  const workflowDetailQuery = useWorkflowDetailQuery(detail?.workflowId ?? null)
  const workflowDetail = workflowDetailQuery.data ?? null

  const updateFilter = (patch: Partial<ExecutionsSearch>) => {
    setOffset(0)
    onSearchChange({ ...search, ...patch })
  }

  const clearFilters = () => {
    setOffset(0)
    onSearchChange({})
  }

  const openDetail = (runId: string, tab: DetailTab = 'overview') => {
    setDetailTab(tab)
    setFocusedNodeId(null)
    if (search.runId !== runId) {
      onSearchChange({ ...search, runId })
    }
  }

  const handleAction = async (
    action: 'cancel' | 'pause' | 'resume' | 'retry' | 'rerun'
  ) => {
    if (!detail) return
    setActing(action)
    try {
      if (action === 'rerun') {
        const result = await opsApi.rerunRun(detail.runId)
        await invalidateRunData(queryClient, result.runId)
        toast.success('已启动新的运行', {
          action: {
            label: '查看新运行',
            onClick: () => openDetail(result.runId),
          },
        })
      } else {
        await opsApi.controlRun(detail.runId, action)
        await invalidateRunData(queryClient, detail.runId)
        toast.success(
          action === 'cancel'
            ? '已请求取消运行'
            : action === 'pause'
              ? '已暂停运行'
              : action === 'resume'
                ? '已恢复运行'
                : '已请求重试失败任务'
        )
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
      await invalidateRunData(queryClient, detail.runId)
      toast.success('已提交，流程继续执行')
      setHumanTask(null)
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
  const startSchema = getStartSchema(workflowDetail?.business)
  const inputLabels = Object.fromEntries(
    startSchema.map((field) => [field.name, field.description || field.name])
  )
  const pendingTasks = detail
    ? detail.tasks.filter((task) => isPendingHumanTask(task))
    : []

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>执行中心</h1>
        <Button
          disabled={runsQuery.isFetching}
          onClick={() => void runsQuery.refetch()}
          size='sm'
          variant='outline'
        >
          {runsQuery.isFetching ? (
            <Spinner data-icon='inline-start' />
          ) : (
            <RefreshCw data-icon='inline-start' />
          )}
          刷新
        </Button>
      </div>

      <Collapsible className='mb-5'>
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
              {advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}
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

      {runsQuery.isError && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载运行记录失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {runsQuery.error instanceof Error
                ? runsQuery.error.message
                : String(runsQuery.error)}
            </span>
            <Button
              onClick={() => void runsQuery.refetch()}
              size='sm'
              variant='outline'
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {runsQuery.isLoading && items.length === 0 ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-16 w-full rounded-xl' />
          <Skeleton className='h-16 w-full rounded-xl' />
          <Skeleton className='h-16 w-full rounded-xl' />
        </div>
      ) : items.length === 0 ? (
        <Empty className='rounded-xl border bg-card'>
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
                : '在流程中心发布并运行工作流，或在开始节点配置触发器，运行记录会自动显示在这里。'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className='flex flex-wrap justify-center gap-2'>
            {hasFilters ? (
              <Button onClick={clearFilters} size='sm' variant='outline'>
                清除筛选
              </Button>
            ) : (
              <Button size='sm' asChild>
                <Link to='/workflows'>前往流程中心</Link>
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <Card className='hidden md:block'>
            <CardHeader className='pb-3'>
              <CardTitle className='text-base'>运行列表</CardTitle>
              <CardDescription className='text-xs tabular-nums'>
                共 {total} 条记录，当前展示第 {offset + 1} -{' '}
                {Math.min(offset + PAGE_SIZE, total)} 条
              </CardDescription>
            </CardHeader>
            <CardContent className='pt-0'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>工作流</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>类型与来源</TableHead>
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
                          <div className='flex flex-col gap-0.5'>
                            <span className='font-medium'>
                              {run.workflowName ?? run.workflowId}
                            </span>
                            <span className='text-xs text-muted-foreground tabular-nums'>
                              v{run.workflowVersion}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-2'>
                            <StatusIndicator status={run.status} />
                            {pendingHumans > 0 && (
                              <Button
                                onClick={() => openDetail(run.runId, 'tasks')}
                                size='sm'
                                variant='outline'
                              >
                                <UserCheck data-icon='inline-start' />
                                待人工处理 ({pendingHumans})
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          <span>
                            {run.kind === 'test' ? '草稿测试' : '正式运行'}
                          </span>
                          <span className='mx-1.5'>·</span>
                          <span>{sourceLabel(run.source)}</span>
                        </TableCell>
                        <TableCell className='text-xs tabular-nums'>
                          <div>{formatDateTime(run.createdAt)}</div>
                          <div className='text-muted-foreground'>
                            {formatRelativeTime(run.createdAt)}
                          </div>
                        </TableCell>
                        <TableCell className='text-xs tabular-nums'>
                          <div>{formatDuration(duration)}</div>
                          <div className='text-muted-foreground'>
                            {run.tasks.length} 步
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
                  <CardHeader className='pb-3'>
                    <div className='flex items-start justify-between gap-2'>
                      <div className='flex flex-col gap-1'>
                        <CardTitle className='text-base'>
                          {run.workflowName ?? run.workflowId}
                        </CardTitle>
                        <CardDescription className='text-xs tabular-nums'>
                          v{run.workflowVersion} ·{' '}
                          {run.kind === 'test' ? '草稿测试' : '正式运行'} ·{' '}
                          {sourceLabel(run.source)}
                        </CardDescription>
                      </div>
                      <StatusIndicator status={run.status} />
                    </div>
                  </CardHeader>
                  <CardContent className='flex flex-col gap-3 text-xs'>
                    <div className='text-muted-foreground tabular-nums'>
                      {formatRelativeTime(run.createdAt)} · {run.tasks.length}{' '}
                      步
                      {duration !== null ? ` · ${formatDuration(duration)}` : ''}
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
                          处理人工任务 ({pendingHumans})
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
              <span className='text-xs text-muted-foreground tabular-nums'>
                第 {currentPage} / {totalPages} 页 · 共 {total} 条
              </span>
              <div className='flex items-center gap-2'>
                <Button
                  disabled={offset === 0 || runsQuery.isFetching}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  size='sm'
                  variant='outline'
                >
                  上一页
                </Button>
                <Button
                  disabled={offset + PAGE_SIZE >= total || runsQuery.isFetching}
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
          if (!open) {
            setHumanTask(null)
            setFocusedNodeId(null)
            if (search.runId) {
              onSearchChange({ ...search, runId: undefined })
            }
          }
        }}
        open={detailOpen}
      >
        <SheetContent
          className='w-full overflow-y-auto sm:max-w-2xl'
          side='right'
        >
          <SheetHeader>
            <SheetTitle>运行详情</SheetTitle>
            <SheetDescription className='tabular-nums'>
              {detail
                ? `${detail.workflowName ?? detail.workflowId} · v${detail.workflowVersion} · ${detail.kind === 'test' ? '草稿测试' : '正式运行'} · ${sourceLabel(detail.source)}`
                : '正在读取运行详情…'}
            </SheetDescription>
          </SheetHeader>

          {detailQuery.isLoading && !detail ? (
            <div className='flex flex-col gap-3 px-4 pb-4'>
              <Skeleton className='h-56 w-full rounded-lg' />
              <Skeleton className='h-28 w-full rounded-lg' />
            </div>
          ) : detailQuery.isError ? (
            <div className='px-4 pb-4'>
              <Alert variant='destructive'>
                <AlertTitle>读取运行详情失败</AlertTitle>
                <AlertDescription>
                  {detailQuery.error instanceof Error
                    ? detailQuery.error.message
                    : String(detailQuery.error)}
                </AlertDescription>
              </Alert>
            </div>
          ) : detail ? (
            <div className='flex flex-col gap-4 px-4 pb-6'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <div className='flex flex-wrap items-center gap-3 text-xs tabular-nums'>
                  <StatusIndicator status={detail.status} />
                  <span className='text-muted-foreground'>
                    {formatDateTime(detail.createdAt)}
                  </span>
                  {durationBetween(detail.startTime, detail.endTime) !==
                    null && (
                    <span className='text-muted-foreground'>
                      耗时{' '}
                      {formatDuration(
                        durationBetween(detail.startTime, detail.endTime)
                      )}
                    </span>
                  )}
                </div>

                <div className='flex flex-wrap items-center gap-1.5'>
                  {pendingTasks.length > 0 && (
                    <Button
                      onClick={() =>
                        openHumanDialog({
                          taskId: pendingTasks[0].taskId!,
                          referenceTaskName: pendingTasks[0].referenceTaskName,
                          inputData: pendingTasks[0].inputData,
                        })
                      }
                      size='sm'
                    >
                      <UserCheck data-icon='inline-start' />
                      处理人工任务 ({pendingTasks.length})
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
                      恢复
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
                      重试失败步骤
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
                      <XCircle data-icon='inline-start' />
                      取消
                    </Button>
                  )}
                  <Button size='sm' variant='ghost' asChild>
                    <Link
                      params={{ workflowId: detail.workflowId }}
                      to='/workflows/$workflowId'
                    >
                      <ExternalLink data-icon='inline-start' />
                      打开画布
                    </Link>
                  </Button>
                </div>
              </div>

              {detail.reasonForIncompletion && (
                <Alert variant='destructive'>
                  <AlertTitle>运行异常</AlertTitle>
                  <AlertDescription className='flex flex-col gap-1'>
                    <span className='whitespace-pre-wrap'>
                      {readableReason(detail.reasonForIncompletion)}
                    </span>
                    <span className='text-xs'>
                      可在「步骤」页签查看失败节点详情，或点击「重试失败步骤」。
                    </span>
                  </AlertDescription>
                </Alert>
              )}

              <Tabs
                onValueChange={(value) => setDetailTab(value as DetailTab)}
                value={detailTab}
              >
                <TabsList>
                  <TabsTrigger value='overview'>概览与拓扑</TabsTrigger>
                  <TabsTrigger className='tabular-nums' value='tasks'>
                    步骤 ({detail.tasks.length})
                  </TabsTrigger>
                  <TabsTrigger className='tabular-nums' value='events'>
                    事件 ({events.length})
                  </TabsTrigger>
                </TabsList>

                <TabsContent className='mt-4' value='overview'>
                  <div className='flex flex-col gap-5'>
                    {workflowDetail && (
                      <ExecutionTopology
                        canvas={workflowDetail.canvas}
                        onSelectNode={(nodeId) => {
                          setFocusedNodeId(nodeId)
                          setDetailTab('tasks')
                        }}
                        run={detail}
                        selectedNodeId={focusedNodeId}
                      />
                    )}

                    <div className='flex flex-col gap-2'>
                      <span className='text-sm font-medium'>启动输入</span>
                      <RichResultView
                        compact
                        data={detail.input}
                        emptyText='本次运行没有输入数据'
                        labels={inputLabels}
                      />
                    </div>

                    <div className='flex flex-col gap-2'>
                      <span className='text-sm font-medium'>最终输出</span>
                      <RichResultView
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
                          variant='ghost'
                        >
                          <ChevronDown data-icon='inline-start' />
                          运行标识与原始 JSON
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className='mt-2 flex flex-col gap-3 text-xs'>
                        <div className='flex flex-wrap items-center gap-2'>
                          <span className='text-muted-foreground'>
                            运行 ID：
                          </span>
                          <span className='font-mono break-all'>
                            {detail.runId}
                          </span>
                          <Button
                            aria-label='复制运行 ID'
                            className='size-7'
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(detail.runId)
                                .then(() => toast.success('运行 ID 已复制'))
                                .catch(() => toast.error('复制失败'))
                            }}
                            size='icon'
                            variant='ghost'
                          >
                            <Copy className='size-3.5' />
                          </Button>
                        </div>
                        <pre className='max-h-52 overflow-auto rounded-md border bg-muted/40 p-3 font-mono'>
                          {JSON.stringify(
                            { input: detail.input, output: detail.output },
                            null,
                            2
                          )}
                        </pre>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                </TabsContent>

                <TabsContent className='mt-4' value='tasks'>
                  {detail.tasks.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>
                      暂无步骤记录
                    </p>
                  ) : (
                    <div className='divide-y rounded-lg border'>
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
                          : '步骤'
                        const isFocused = Boolean(
                          focusedNodeId && nodeId === focusedNodeId
                        )
                        return (
                          <div
                            className={
                              isFocused
                                ? 'bg-primary/5 flex flex-col gap-2 p-3 text-xs'
                                : 'flex flex-col gap-2 p-3 text-xs'
                            }
                            key={
                              task.taskId ??
                              `${task.referenceTaskName}-${index}`
                            }
                          >
                            <div className='flex flex-wrap items-center justify-between gap-2'>
                              <div className='flex flex-wrap items-center gap-2'>
                                <span className='text-sm font-medium'>
                                  {displayName}
                                </span>
                                <span className='text-muted-foreground'>
                                  {taskTypeLabel(task.taskType)}
                                </span>
                                <StatusIndicator
                                  kind='task'
                                  status={task.status}
                                />
                                {task.iteration !== null &&
                                  task.iteration > 0 && (
                                    <span className='text-muted-foreground tabular-nums'>
                                      · 第 {task.iteration} 轮
                                    </span>
                                  )}
                                {task.retryCount !== null &&
                                  task.retryCount > 0 && (
                                    <span className='text-red-600 tabular-nums dark:text-red-400'>
                                      · 重试 {task.retryCount} 次
                                    </span>
                                  )}
                              </div>
                              <div className='flex items-center gap-3 text-muted-foreground tabular-nums'>
                                <span>{formatDuration(taskDuration)}</span>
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
                            <Collapsible defaultOpen={isFocused}>
                              <CollapsibleTrigger asChild>
                                <Button
                                  className='-ml-2 w-fit'
                                  size='sm'
                                  variant='ghost'
                                >
                                  <ChevronDown data-icon='inline-start' />
                                  查看步骤输入与输出
                                </Button>
                              </CollapsibleTrigger>
                              <CollapsibleContent>
                                <div className='mt-2 space-y-3'>
                                  <div className='space-y-1'>
                                    <span className='text-muted-foreground text-[11px] font-medium'>
                                      步骤输入
                                    </span>
                                    <RichResultView
                                      compact
                                      data={task.inputData}
                                      emptyText='无输入数据'
                                    />
                                  </div>
                                  <div className='space-y-1'>
                                    <span className='text-muted-foreground text-[11px] font-medium'>
                                      步骤输出
                                    </span>
                                    <RichResultView
                                      compact
                                      data={task.outputData}
                                      emptyText='暂无输出'
                                    />
                                  </div>
                                </div>
                              </CollapsibleContent>
                            </Collapsible>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </TabsContent>

                <TabsContent className='mt-4' value='events'>
                  {events.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>暂无事件</p>
                  ) : (
                    <div className='flex flex-col gap-1.5 rounded-lg border bg-muted/25 p-3 font-mono text-xs tabular-nums'>
                      {events.map((event, index) => (
                        <div
                          className='flex gap-3'
                          key={`${event.timestamp}-${index}`}
                        >
                          <span className='shrink-0 text-muted-foreground'>
                            {formatDateTime(event.timestamp)}
                          </span>
                          <span className='font-sans'>{event.message}</span>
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
        confirmLabel='取消运行'
        description='取消后该运行会立即终止，后续步骤不会继续执行。'
        onConfirm={() => handleAction('cancel')}
        onOpenChange={setCancelOpen}
        open={cancelOpen}
        title='确认取消这次运行？'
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
              步骤「{humanTask?.nodeName}」正在等待人工确认，提交后流程将继续执行。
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
                  <CollapsibleContent className='mt-2'>
                    <RichResultView
                      compact
                      data={humanTask.inputData}
                      emptyText='无上下文数据'
                    />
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
