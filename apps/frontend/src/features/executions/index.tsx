import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { SchemaField } from '@workbench-workflow/contracts'
import {
  ChevronDown,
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
import * as workflowsApi from '@/features/workflows/api/workflows-api'

/** 执行中心：全局运行筛选/分页、运行控制、渐进式详情（概览/任务/事件）与人工处理 */
export function ExecutionsPage() {
  const [workflows, setWorkflows] = useState<workflowsApi.WorkflowSummary[]>([])
  const [items, setItems] = useState<workflowsApi.RunView[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filters, setFilters] = useState<opsApi.GlobalRunFilters>({
    limit: 10,
    offset: 0,
  })

  const [detailOpen, setDetailOpen] = useState(false)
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

  const loadRuns = useCallback(
    async (showLoading = true, nextFilters?: opsApi.GlobalRunFilters) => {
      if (showLoading) setLoading(true)
      try {
        const result = await opsApi.listGlobalRuns(nextFilters ?? filters)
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

  const updateFilter = (patch: Partial<opsApi.GlobalRunFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch, offset: 0 }))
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

  const openDetail = (runId: string) => {
    detailRunIdRef.current = runId
    setDetailOpen(true)
    setDetail(null)
    setEvents([])
    setWorkflowDetail(null)
    void loadDetail(runId)
  }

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
        toast.success(`已重新执行，新 Run：${result.runId.slice(0, 8)}`)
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
      nodeName: nodeId || task.taskId,
      outputSchema: humanConfig?.outputSchema ?? [],
      inputData: task.inputData,
    })
    setHumanOutput({})
    setHumanValid(true)
  }

  const submitHumanTask = async () => {
    if (!detail || !humanTask) return
    if (!humanValid) {
      toast.error('请先修正输出表单中的错误')
      return
    }
    setSubmittingHuman(true)
    try {
      await workflowsApi.completeHumanTask(
        detail.runId,
        humanTask.taskId,
        humanOutput
      )
      toast.success('人工任务已提交，流程继续执行')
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

  const currentOffset = filters.offset ?? 0
  const limit = filters.limit ?? 10
  const advancedFilterCount = (filters.kind ? 1 : 0) + (filters.source ? 1 : 0)

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>执行中心</h1>
          <p className='text-sm text-muted-foreground'>
            查看全部工作流运行、控制运行状态并处理人工任务；状态实时读取
            Conductor
          </p>
        </div>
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
              value={filters.workflowId ?? 'all'}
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
              value={filters.status ?? 'all'}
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
        </div>
        <CollapsibleContent>
          <FieldGroup className='mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <Field>
              <FieldLabel htmlFor='run-filter-kind'>运行类型</FieldLabel>
              <Select
                onValueChange={(value) =>
                  updateFilter({ kind: value === 'all' ? undefined : value })
                }
                value={filters.kind ?? 'all'}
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
                value={filters.source ?? 'all'}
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
            <EmptyTitle>暂无符合条件的运行</EmptyTitle>
            <EmptyDescription>
              从工作流编辑器运行已发布工作流，或通过触发器启动运行
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>运行列表</CardTitle>
            <CardDescription>
              共 {total} 条匹配记录，当前显示第 {currentOffset + 1} -{' '}
              {Math.min(currentOffset + limit, total)} 条
            </CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>工作流 / 版本</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>类型 / 来源</TableHead>
                  <TableHead>开始时间</TableHead>
                  <TableHead>耗时 / 步骤</TableHead>
                  <TableHead className='text-right'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((run) => {
                  const duration =
                    run.startTime !== null && run.endTime !== null
                      ? run.endTime - run.startTime
                      : null
                  const pendingHumans = run.tasks.filter(
                    (task) =>
                      task.taskType === 'HUMAN' &&
                      (task.status === 'IN_PROGRESS' ||
                        task.status === 'SCHEDULED')
                  ).length
                  return (
                    <TableRow data-testid='run-row' key={run.runId}>
                      <TableCell>
                        <div className='flex flex-col gap-1'>
                          <Link
                            className='font-medium hover:underline'
                            params={{ workflowId: run.workflowId }}
                            to='/workflows/$workflowId'
                          >
                            {run.workflowName ?? run.workflowId}
                          </Link>
                          <span className='font-mono text-xs text-muted-foreground'>
                            v{run.workflowVersion} · {run.runId.slice(0, 8)}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-1.5'>
                          <Badge variant={runStatusVariant(run.status)}>
                            {runStatusLabel(run.status)}
                          </Badge>
                          {pendingHumans > 0 && (
                            <Badge variant='destructive'>
                              {pendingHumans} 人工待处理
                            </Badge>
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
            <div className='flex items-center justify-between gap-2'>
              <span className='text-xs text-muted-foreground'>
                第 {Math.floor(currentOffset / limit) + 1} 页
              </span>
              <div className='flex items-center gap-2'>
                <Button
                  disabled={currentOffset === 0 || loading}
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      offset: Math.max(0, (prev.offset ?? 0) - limit),
                    }))
                  }
                  size='sm'
                  variant='outline'
                >
                  上一页
                </Button>
                <Button
                  disabled={currentOffset + limit >= total || loading}
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      offset: (prev.offset ?? 0) + limit,
                    }))
                  }
                  size='sm'
                  variant='outline'
                >
                  下一页
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Sheet
        onOpenChange={(open) => {
          setDetailOpen(open)
          if (!open) {
            setHumanTask(null)
            detailRunIdRef.current = null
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
                <span className='font-mono text-xs text-muted-foreground'>
                  Run {detail.runId}
                </span>
                <span className='font-mono text-xs text-muted-foreground'>
                  Conductor {detail.conductorWorkflowId}
                </span>
              </div>

              <div className='flex flex-wrap gap-2'>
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
                {detail.status === 'RUNNING' && (
                  <Button
                    disabled={acting !== null}
                    onClick={() => void handleAction('pause')}
                    size='sm'
                    variant='outline'
                  >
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
              </div>

              {detail.reasonForIncompletion && (
                <Alert variant='destructive'>
                  <AlertTitle>失败原因</AlertTitle>
                  <AlertDescription className='whitespace-pre-wrap'>
                    {detail.reasonForIncompletion}
                  </AlertDescription>
                </Alert>
              )}

              <Tabs defaultValue='overview'>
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
                  <div className='flex flex-col gap-3'>
                    <div className='flex flex-col gap-1.5'>
                      <span className='text-sm font-medium'>输入快照</span>
                      <pre className='max-h-52 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs'>
                        {JSON.stringify(detail.input, null, 2)}
                      </pre>
                    </div>
                    <Separator />
                    <div className='flex flex-col gap-1.5'>
                      <span className='text-sm font-medium'>最终输出</span>
                      <pre className='max-h-52 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs'>
                        {detail.output
                          ? JSON.stringify(detail.output, null, 2)
                          : '暂无输出'}
                      </pre>
                    </div>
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
                        const taskDuration =
                          task.startTime !== null && task.endTime !== null
                            ? task.endTime - task.startTime
                            : null
                        const isPendingHuman =
                          task.taskType === 'HUMAN' &&
                          (task.status === 'IN_PROGRESS' ||
                            task.status === 'SCHEDULED') &&
                          task.taskId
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
                                    {task.referenceTaskName ??
                                      task.taskId ??
                                      '任务'}
                                  </span>
                                  <Badge variant='outline'>
                                    {task.taskType ?? 'TASK'}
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
                                  {isPendingHuman && (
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
                                  {task.reasonForIncompletion}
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
        description='取消后 Conductor 将终止该运行，后续任务不会继续执行。'
        onConfirm={() => handleAction('cancel')}
        onOpenChange={setCancelOpen}
        open={cancelOpen}
        title='确认取消运行？'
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
              节点「{humanTask?.nodeName}」等待人工处理，提交后将推进流程。
            </DialogDescription>
          </DialogHeader>
          {humanTask && (
            <div className='flex flex-col gap-3'>
              {Object.keys(humanTask.inputData).length > 0 && (
                <div className='flex flex-col gap-1.5'>
                  <span className='text-sm font-medium'>任务上下文</span>
                  <pre className='max-h-40 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-xs'>
                    {JSON.stringify(humanTask.inputData, null, 2)}
                  </pre>
                </div>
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
              提交并推进流程
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
