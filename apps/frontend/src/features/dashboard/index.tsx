import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  AnimatedArrowRightIcon,
  AnimatedIconTrigger,
  AnimatedPlusIcon,
  AnimatedRefreshIcon,
  AnimatedRotateCcwIcon,
  type AnimatedIconState,
} from '@/components/animate-icons'
import { Main } from '@/components/layout/main'
import {
  AnimatedNumber,
  AnimatedSegmentedControl,
  MotionSpotlightCard,
} from '@/components/motion'
import { StatusIndicator } from '@/components/status-indicator'
import { useRerun, type StartRerun } from '@/features/operations/use-rerun'
import {
  invalidateRunData,
  useDashboardQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import {
  durationBetween,
  formatDuration,
  formatRelativeTime,
  sourceLabel,
} from '@/features/operations/run-status'

const LazyCreateWorkflowDialog = lazy(() =>
  import('@/features/workflows/components/create-workflow-dialog').then(
    (module) => ({ default: module.CreateWorkflowDialog })
  )
)

const chartConfig = {
  production: {
    label: '正式运行',
    color: 'var(--chart-1)',
  },
  test: {
    label: '草稿测试',
    color: 'var(--chart-2)',
  },
} satisfies ChartConfig

type TimeRange = '7d' | '14d' | '30d'

/** 工作台概览：Dashboard-01 指标卡、双系列交互趋势图与异常行动区 */
export function Dashboard() {
  const queryClient = useQueryClient()
  const dashboardQuery = useDashboardQuery()
  const workflowsQuery = useWorkflowsQuery()

  const [createOpen, setCreateOpen] = useState(false)
  const [timeRange, setTimeRange] = useState<TimeRange>('14d')
  const [rerunningId, setRerunningId] = useState<string | null>(null)
  const [refreshSuccess, setRefreshSuccess] = useState(false)

  useEffect(() => {
    if (!refreshSuccess) return
    const timer = window.setTimeout(() => setRefreshSuccess(false), 1200)
    return () => window.clearTimeout(timer)
  }, [refreshSuccess])

  const summary = dashboardQuery.data
  const failedRuns = summary?.runs.failed ?? 0
  const runningRuns = summary?.runs.running ?? 0
  const completedRuns = summary?.runs.completed ?? 0
  const pausedRuns = summary?.runs.paused ?? 0
  const cancelledRuns = summary?.runs.cancelled ?? 0
  const unknownRuns = summary?.runs.unknown ?? 0
  const recentWindowTotal = summary?.runs.recentWindowTotal ?? 0
  const successRateDenominator = completedRuns + failedRuns
  const successRate =
    successRateDenominator > 0
      ? `${Math.round((completedRuns / successRateDenominator) * 100)}%`
      : '暂无数据'
  const recentProductionFailureSearch = {
    kind: 'production' as const,
    status: 'UNSUCCESSFUL' as const,
    from: summary?.runs.windowStart,
  }

  const chartData = useMemo(() => {
    const raw = summary?.dailyRuns ?? []
    const days = timeRange === '7d' ? 7 : timeRange === '14d' ? 14 : 30
    return raw.slice(-days).map((item) => ({
      date: item.date,
      production: item.production ?? item.count,
      test: item.test ?? 0,
    }))
  }, [summary?.dailyRuns, timeRange])
  const selectedRangeTotals = useMemo(
    () =>
      chartData.reduce(
        (totals, item) => ({
          production: totals.production + item.production,
          test: totals.test + item.test,
        }),
        { production: 0, test: 0 }
      ),
    [chartData]
  )

  const workflows = workflowsQuery.data ?? []
  const rerun = useRerun(workflows)
  const failedList = summary?.recentFailedRuns ?? []
  const isInitialLoading = dashboardQuery.isLoading && !summary
  const isRefreshing = dashboardQuery.isFetching || workflowsQuery.isFetching

  const handleRefresh = async () => {
    const [d, w] = await Promise.all([
      dashboardQuery.refetch(),
      workflowsQuery.refetch(),
    ])
    if (!d.isError && !w.isError) setRefreshSuccess(true)
  }

  const refreshButtonState: AnimatedIconState = isRefreshing
    ? 'loading'
    : refreshSuccess
      ? 'done'
      : 'idle'

  const handleQuickRerun = async (runId: string, start: StartRerun) => {
    setRerunningId(runId)
    try {
      const next = await start(runId)
      toast.success('已重新发起运行', {
        description: `新运行 ID：${next.runId.slice(0, 8)}`,
      })
      await invalidateRunData(queryClient)
      await dashboardQuery.refetch()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新执行失败')
    } finally {
      setRerunningId(null)
    }
  }

  return (
    <Main>
      {rerun.confirmation}
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>概览</h1>
        <div className='flex items-center gap-2'>
          <AnimatedIconTrigger asChild state={refreshButtonState}>
            <Button
              disabled={isRefreshing}
              onClick={() => void handleRefresh()}
              size='sm'
              variant='outline'
            >
              <AnimatedRefreshIcon className='size-3.5' />
              刷新
            </Button>
          </AnimatedIconTrigger>
          <AnimatedIconTrigger asChild>
            <Button onClick={() => setCreateOpen(true)} size='sm'>
              <AnimatedPlusIcon className='size-3.5' />
              新建工作流
            </Button>
          </AnimatedIconTrigger>
        </div>
      </div>

      {dashboardQuery.isError && (
        <Alert className='mb-5' variant='destructive'>
          <AlertTitle>加载失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {dashboardQuery.error instanceof Error
                ? dashboardQuery.error.message
                : String(dashboardQuery.error)}
            </span>
            <Button onClick={handleRefresh} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {isInitialLoading ? (
        <div className='flex flex-col gap-5'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <Skeleton className='h-32 w-full rounded-xl' />
            <Skeleton className='h-32 w-full rounded-xl' />
            <Skeleton className='h-32 w-full rounded-xl' />
            <Skeleton className='h-32 w-full rounded-xl' />
          </div>
          <div className='grid gap-5 lg:grid-cols-12'>
            <Skeleton className='h-72 w-full rounded-xl lg:col-span-8' />
            <Skeleton className='h-72 w-full rounded-xl lg:col-span-4' />
          </div>
        </div>
      ) : summary && summary.workflows.total === 0 ? (
        <Empty className='rounded-xl border bg-card py-16'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <WorkflowIcon />
            </EmptyMedia>
            <EmptyTitle>暂无工作流</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <AnimatedIconTrigger asChild>
              <Button onClick={() => setCreateOpen(true)} size='sm'>
                <AnimatedPlusIcon className='size-3.5' />
                新建工作流
              </Button>
            </AnimatedIconTrigger>
          </EmptyContent>
        </Empty>
      ) : summary ? (
        <div className='flex flex-col gap-6'>
          {/* Dashboard-01 指标卡组：Pointer Spotlight + 弹簧数字 + 错峰入场 */}
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <MotionSpotlightCard delay={0}>
              <Card className='h-full bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card'>
                <CardHeader>
                  <CardDescription>异常待干预</CardDescription>
                  <CardTitle
                    className={
                      failedRuns > 0
                        ? 'text-2xl font-semibold text-destructive tabular-nums'
                        : 'text-2xl font-semibold tabular-nums'
                    }
                  >
                    <AnimatedNumber value={failedRuns} />
                  </CardTitle>
                  <CardAction>
                    {failedRuns > 0 ? (
                      <Badge variant='destructive'>需处理</Badge>
                    ) : (
                      <Badge variant='outline'>
                        <CheckCircle2 className='size-3 text-emerald-600' />
                        正常
                      </Badge>
                    )}
                  </CardAction>
                </CardHeader>
                <CardFooter className='flex items-center justify-between text-xs text-muted-foreground'>
                  <span>近 24 小时正式运行 {recentWindowTotal} 次</span>
                  <Link
                    className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
                    search={recentProductionFailureSearch}
                    to='/executions'
                  >
                    查看
                    <ArrowRight className='size-3' />
                  </Link>
                </CardFooter>
              </Card>
            </MotionSpotlightCard>

            <MotionSpotlightCard delay={0.04}>
              <Card className='h-full bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card'>
                <CardHeader>
                  <CardDescription>近 24 小时正式运行</CardDescription>
                  <CardTitle className='text-2xl font-semibold tabular-nums'>
                    <AnimatedNumber value={summary.runs.last24h} />
                  </CardTitle>
                  <CardAction>
                    <Badge variant='outline' className='tabular-nums'>
                      成功率 {successRate}
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardFooter className='flex items-center justify-between text-xs text-muted-foreground tabular-nums'>
                  <span className='flex flex-col gap-1'>
                    <span>
                      完成 {completedRuns} · 失败 {failedRuns} · 运行中{' '}
                      {runningRuns}
                    </span>
                    <span>
                      暂停 {pausedRuns} · 取消 {cancelledRuns} · 未知{' '}
                      {unknownRuns}
                    </span>
                  </span>
                  <Link
                    className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
                    search={{
                      kind: 'production',
                      from: recentProductionFailureSearch.from,
                    }}
                    to='/executions'
                  >
                    执行中心
                    <ArrowRight className='size-3' />
                  </Link>
                </CardFooter>
              </Card>
            </MotionSpotlightCard>

            <MotionSpotlightCard delay={0.08}>
              <Card className='h-full bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card'>
                <CardHeader>
                  <CardDescription>工作流</CardDescription>
                  <CardTitle className='text-2xl font-semibold tabular-nums'>
                    <AnimatedNumber value={summary.workflows.total} />
                  </CardTitle>
                  <CardAction>
                    <Badge variant='outline' className='tabular-nums'>
                      已发布 {summary.workflows.published}
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardFooter className='flex items-center justify-between text-xs text-muted-foreground tabular-nums'>
                  <span>已启用 {summary.workflows.enabled} 个</span>
                  <Link
                    className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
                    to='/workflows'
                  >
                    管理
                    <ArrowRight className='size-3' />
                  </Link>
                </CardFooter>
              </Card>
            </MotionSpotlightCard>

            <MotionSpotlightCard delay={0.12}>
              <Card className='h-full bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card'>
                <CardHeader>
                  <CardDescription>自动化入口</CardDescription>
                  <CardTitle className='text-2xl font-semibold tabular-nums'>
                    <AnimatedNumber
                      value={
                        summary.triggers.enabled + summary.capabilities.enabled
                      }
                    />
                  </CardTitle>
                  <CardAction>
                    <Badge variant='outline' className='tabular-nums'>
                      已激活
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardFooter className='flex items-center justify-between text-xs text-muted-foreground tabular-nums'>
                  <span>
                    触发器 {summary.triggers.enabled} · 开放能力{' '}
                    {summary.capabilities.enabled}
                  </span>
                  <Link
                    className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
                    to='/workflows'
                  >
                    前往配置
                    <ArrowRight className='size-3' />
                  </Link>
                </CardFooter>
              </Card>
            </MotionSpotlightCard>
          </div>

          {/* 交互式双系列 AreaChart */}
          <Card className='@container/card'>
            <CardHeader>
              <CardTitle className='text-base'>运行趋势</CardTitle>
              <CardDescription className='tabular-nums'>
                正式 {selectedRangeTotals.production} · 测试{' '}
                {selectedRangeTotals.test}
              </CardDescription>
              <CardAction>
                <AnimatedSegmentedControl
                  layoutId='dashboard-time-range'
                  onValueChange={setTimeRange}
                  options={[
                    { value: '7d', label: '近 7 天' },
                    { value: '14d', label: '近 14 天' },
                    { value: '30d', label: '近 30 天' },
                  ]}
                  value={timeRange}
                />
              </CardAction>
            </CardHeader>
            <CardContent className='px-2 pt-2 sm:px-6'>
              <ChartContainer
                className='aspect-auto h-64 w-full'
                config={chartConfig}
              >
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient
                      id='fillProduction'
                      x1='0'
                      x2='0'
                      y1='0'
                      y2='1'
                    >
                      <stop
                        offset='5%'
                        stopColor='var(--color-production)'
                        stopOpacity={0.8}
                      />
                      <stop
                        offset='95%'
                        stopColor='var(--color-production)'
                        stopOpacity={0.05}
                      />
                    </linearGradient>
                    <linearGradient id='fillTest' x1='0' x2='0' y1='0' y2='1'>
                      <stop
                        offset='5%'
                        stopColor='var(--color-test)'
                        stopOpacity={0.6}
                      />
                      <stop
                        offset='95%'
                        stopColor='var(--color-test)'
                        stopOpacity={0.05}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    axisLine={false}
                    dataKey='date'
                    minTickGap={24}
                    tickFormatter={(value: string) => value.slice(5)}
                    tickLine={false}
                    tickMargin={8}
                  />
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        indicator='dot'
                        labelFormatter={(value) => String(value)}
                      />
                    }
                    cursor={false}
                  />
                  <Area
                    dataKey='test'
                    fill='url(#fillTest)'
                    stackId='runs'
                    stroke='var(--color-test)'
                    type='natural'
                  />
                  <Area
                    dataKey='production'
                    fill='url(#fillProduction)'
                    stackId='runs'
                    stroke='var(--color-production)'
                    type='natural'
                  />
                  <ChartLegend content={<ChartLegendContent />} />
                </AreaChart>
              </ChartContainer>
            </CardContent>
          </Card>

          <div className='grid gap-6 lg:grid-cols-12'>
            <div className='flex min-w-0 flex-col gap-6 lg:col-span-8'>
              {failedList.length > 0 && (
                <Card className='border-destructive/30'>
                  <CardHeader className='flex flex-row items-center justify-between gap-3 pb-2'>
                    <div className='flex items-center gap-2'>
                      <AlertTriangle className='size-4 text-destructive' />
                      <CardTitle className='text-sm font-medium'>
                        异常待处理
                      </CardTitle>
                    </div>
                    <Button size='sm' variant='ghost' asChild>
                      <Link
                        search={recentProductionFailureSearch}
                        to='/executions'
                      >
                        全部异常
                        <ArrowRight data-icon='inline-end' />
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent className='pt-0'>
                    <div className='divide-y'>
                      <AnimatePresence initial={false}>
                        {failedList.map((item) => (
                          <motion.div
                            animate={{ opacity: 1, height: 'auto' }}
                            className='flex flex-wrap items-center justify-between gap-3 py-2.5'
                            exit={{ opacity: 0, height: 0 }}
                            initial={{ opacity: 0, height: 0 }}
                            key={item.runId}
                            transition={{ duration: 0.18 }}
                          >
                            <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                              <div className='flex flex-wrap items-center gap-2'>
                                <span className='truncate text-sm font-medium'>
                                  {item.workflowName ?? item.workflowId}
                                </span>
                                <span className='text-xs text-muted-foreground tabular-nums'>
                                  v{item.versionLabel ?? item.workflowVersion} ·{' '}
                                  {formatRelativeTime(item.createdAt)}
                                </span>
                              </div>
                              {item.errorMessage && (
                                <p className='truncate text-xs text-muted-foreground'>
                                  {item.errorMessage}
                                </p>
                              )}
                            </div>
                            <div className='flex shrink-0 items-center gap-2'>
                              <Button size='sm' variant='outline' asChild>
                                <Link
                                  search={{ runId: item.runId }}
                                  to='/executions'
                                >
                                  排查
                                </Link>
                              </Button>
                              <AnimatedIconTrigger
                                asChild
                                state={
                                  rerunningId === item.runId
                                    ? 'loading'
                                    : 'idle'
                                }
                              >
                                <Button
                                  disabled={rerunningId !== null}
                                  title='使用原输入，按当前正式版从头执行'
                                  onClick={() =>
                                    rerun.request(item, (start) => void handleQuickRerun(item.runId, start))
                                  }
                                  size='sm'
                                  variant='secondary'
                                >
                                  <AnimatedRotateCcwIcon className='size-3.5' />
                                  重新执行
                                </Button>
                              </AnimatedIconTrigger>
                            </div>
                          </motion.div>
                        ))}
                      </AnimatePresence>
                    </div>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader className='flex flex-row items-center justify-between gap-3 pb-2'>
                  <CardTitle className='text-sm font-medium'>
                    最近运行
                  </CardTitle>
                  <AnimatedIconTrigger asChild>
                    <Button size='sm' variant='ghost' asChild>
                      <Link to='/executions'>
                        全部
                        <AnimatedArrowRightIcon className='size-3.5' />
                      </Link>
                    </Button>
                  </AnimatedIconTrigger>
                </CardHeader>
                <CardContent className='pt-0'>
                  {summary.recentRuns.length === 0 ? (
                    <div className='py-8 text-center text-xs text-muted-foreground'>
                      暂无运行记录
                    </div>
                  ) : (
                    <div className='divide-y'>
                      {summary.recentRuns.map((run) => {
                        const duration = durationBetween(
                          run.startTime,
                          run.endTime
                        )
                        return (
                          <Link
                            className='-mx-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50'
                            key={run.runId}
                            search={{ runId: run.runId }}
                            to='/executions'
                          >
                            <div className='flex min-w-0 flex-col gap-0.5'>
                              <div className='flex flex-wrap items-center gap-2'>
                                <span className='truncate text-sm font-medium'>
                                  {run.workflowName ?? run.workflowId}
                                </span>
                                <span className='text-xs text-muted-foreground tabular-nums'>
                                  v{run.workflowVersion}
                                </span>
                                {run.kind === 'test' && (
                                  <Badge
                                    className='h-4 px-1 text-[10px]'
                                    variant='secondary'
                                  >
                                    测试
                                  </Badge>
                                )}
                                {run.pendingHumanTasks > 0 && (
                                  <span className='text-xs font-medium text-amber-600 dark:text-amber-400'>
                                    · {run.pendingHumanTasks} 待人工
                                  </span>
                                )}
                              </div>
                              <div className='flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums'>
                                <span>{sourceLabel(run.source)}</span>
                                <span>·</span>
                                <span>{run.taskCount} 步</span>
                                {duration !== null && (
                                  <>
                                    <span>·</span>
                                    <span>{formatDuration(duration)}</span>
                                  </>
                                )}
                                <span>·</span>
                                <span>{formatRelativeTime(run.createdAt)}</span>
                              </div>
                            </div>
                            <StatusIndicator status={run.status} />
                          </Link>
                        )
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className='flex min-w-0 flex-col gap-6 lg:col-span-4'>
              <Card>
                <CardHeader className='flex flex-row items-center justify-between gap-2 pb-2'>
                  <CardTitle className='text-sm font-medium'>工作流</CardTitle>
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/workflows'>全部</Link>
                  </Button>
                </CardHeader>
                <CardContent className='pt-0'>
                  <div className='divide-y'>
                    {workflows.slice(0, 6).map((wf) => (
                      <HoverCard key={wf.id} openDelay={300}>
                        <HoverCardTrigger asChild>
                          <Link
                            className='-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50'
                            params={{ workflowId: wf.id }}
                            to='/workflows/$workflowId'
                          >
                            <div className='flex min-w-0 flex-col gap-0.5'>
                              <span className='truncate text-sm font-medium'>
                                {wf.name}
                              </span>
                              <span className='text-xs text-muted-foreground tabular-nums'>
                                {wf.publishedVersion !== null
                                  ? `v${wf.publishedVersionLabel ?? wf.publishedVersion}`
                                  : '草稿'}
                                {' · '}
                                {formatRelativeTime(wf.updatedAt)}
                              </span>
                            </div>
                            <ArrowRight className='size-3.5 shrink-0 text-muted-foreground' />
                          </Link>
                        </HoverCardTrigger>
                        <HoverCardContent
                          align='end'
                          className='w-64 space-y-2 text-xs'
                        >
                          <div className='flex items-center justify-between gap-2'>
                            <span className='font-medium'>{wf.name}</span>
                            <Badge
                              variant={wf.enabled ? 'default' : 'secondary'}
                            >
                              {wf.enabled ? '已启用' : '已停用'}
                            </Badge>
                          </div>
                          <div className='text-muted-foreground tabular-nums'>
                            发布版本：
                            {wf.publishedVersion !== null
                              ? `v${wf.publishedVersionLabel ?? wf.publishedVersion}`
                              : '未发布'}
                          </div>
                          <div className='text-muted-foreground'>
                            最近更新：{formatRelativeTime(wf.updatedAt)}
                          </div>
                        </HoverCardContent>
                      </HoverCard>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      ) : null}

      {createOpen && (
        <Suspense fallback={null}>
          <LazyCreateWorkflowDialog
            onOpenChange={setCreateOpen}
            open={createOpen}
          />
        </Suspense>
      )}
    </Main>
  )
}
