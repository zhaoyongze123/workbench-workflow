import { lazy, Suspense, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  Plus,
  RefreshCw,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { Bar, BarChart, CartesianGrid, XAxis } from 'recharts'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ChartContainer,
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
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Main } from '@/components/layout/main'
import { StatusIndicator } from '@/components/status-indicator'
import {
  useDashboardQuery,
  useHumanTasksQuery,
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
  count: {
    label: '运行次数',
    color: 'var(--chart-1)',
  },
} satisfies ChartConfig

/** 工作台概览：中性高克制指标条、运行趋势与高频业务入口 */
export function Dashboard() {
  const dashboardQuery = useDashboardQuery()
  const workflowsQuery = useWorkflowsQuery()

  const [createOpen, setCreateOpen] = useState(false)

  const summary = dashboardQuery.data
  const pendingHumans = summary?.humanTasks.pending ?? 0
  const failedRuns = summary?.runs.failed ?? 0
  const runningRuns = summary?.runs.running ?? 0

  const pendingHumansQuery = useHumanTasksQuery('pending', {
    enabled: pendingHumans > 0,
  })

  const workflows = workflowsQuery.data ?? []
  const pendingTaskItems = pendingHumans > 0 ? (pendingHumansQuery.data ?? []) : []
  const isInitialLoading = dashboardQuery.isLoading && !summary
  const isRefreshing = dashboardQuery.isFetching || workflowsQuery.isFetching

  const handleRefresh = () => {
    const tasks: Array<Promise<unknown>> = [
      dashboardQuery.refetch(),
      workflowsQuery.refetch(),
    ]
    if (pendingHumans > 0) {
      tasks.push(pendingHumansQuery.refetch())
    }
    void Promise.all(tasks)
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>概览</h1>
        <div className='flex items-center gap-2'>
          <Button
            disabled={isRefreshing}
            onClick={handleRefresh}
            size='sm'
            variant='outline'
          >
            {isRefreshing ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
          <Button onClick={() => setCreateOpen(true)} size='sm'>
            <Plus data-icon='inline-start' />
            新建工作流
          </Button>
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
          <Skeleton className='h-24 w-full rounded-lg' />
          <div className='grid gap-5 lg:grid-cols-12'>
            <Skeleton className='h-72 w-full rounded-lg lg:col-span-8' />
            <Skeleton className='h-72 w-full rounded-lg lg:col-span-4' />
          </div>
        </div>
      ) : summary && summary.workflows.total === 0 ? (
        <Empty className='rounded-lg border bg-card py-16'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <WorkflowIcon />
            </EmptyMedia>
            <EmptyTitle>暂无工作流</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setCreateOpen(true)} size='sm'>
              <Plus data-icon='inline-start' />
              新建工作流
            </Button>
          </EmptyContent>
        </Empty>
      ) : summary ? (
        <div className='flex flex-col gap-6'>
          {/* 紧凑单层指标条：零多余文案、纯数字层级 */}
          <div className='grid divide-y rounded-lg border bg-card sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x'>
            <Link
              className='group flex flex-col gap-2 px-5 py-4 transition-colors hover:bg-muted/40'
              to='/human-tasks'
            >
              <div className='flex items-center justify-between text-xs text-muted-foreground'>
                <span>待处理人工任务</span>
                <ArrowRight className='size-3.5 opacity-0 transition-opacity group-hover:opacity-100' />
              </div>
              <div className='flex items-baseline gap-2 tabular-nums'>
                <span
                  className={
                    pendingHumans > 0
                      ? 'text-2xl font-semibold tracking-tight text-amber-600 dark:text-amber-400'
                      : 'text-2xl font-semibold tracking-tight'
                  }
                >
                  {pendingHumans}
                </span>
                <span className='text-xs text-muted-foreground'>项</span>
              </div>
            </Link>

            <Link
              className='group flex flex-col gap-2 px-5 py-4 transition-colors hover:bg-muted/40 sm:border-l xl:border-l-0'
              to='/executions'
            >
              <div className='flex items-center justify-between text-xs text-muted-foreground'>
                <span>近 24 小时运行</span>
                <ArrowRight className='size-3.5 opacity-0 transition-opacity group-hover:opacity-100' />
              </div>
              <div className='flex items-baseline gap-2 tabular-nums'>
                <span className='text-2xl font-semibold tracking-tight'>
                  {summary.runs.last24h}
                </span>
                <span className='text-xs text-muted-foreground'>
                  累计 {summary.runs.total}
                </span>
                {runningRuns > 0 && (
                  <span className='text-xs font-medium text-foreground'>
                    · {runningRuns} 运行中
                  </span>
                )}
                {failedRuns > 0 && (
                  <span className='text-xs font-medium text-destructive'>
                    · {failedRuns} 异常
                  </span>
                )}
              </div>
            </Link>

            <Link
              className='group flex flex-col gap-2 border-t px-5 py-4 transition-colors hover:bg-muted/40 xl:border-t-0'
              to='/workflows'
            >
              <div className='flex items-center justify-between text-xs text-muted-foreground'>
                <span>工作流</span>
                <ArrowRight className='size-3.5 opacity-0 transition-opacity group-hover:opacity-100' />
              </div>
              <div className='flex items-baseline gap-2 tabular-nums'>
                <span className='text-2xl font-semibold tracking-tight'>
                  {summary.workflows.total}
                </span>
                <span className='text-xs text-muted-foreground'>
                  已发布 {summary.workflows.published} · 启用{' '}
                  {summary.workflows.enabled}
                </span>
              </div>
            </Link>

            <Link
              className='group flex flex-col gap-2 border-t px-5 py-4 transition-colors hover:bg-muted/40 sm:border-l xl:border-t-0 xl:border-l-0'
              to='/workflows'
            >
              <div className='flex items-center justify-between text-xs text-muted-foreground'>
                <span>触发器与开放调用</span>
                <ArrowRight className='size-3.5 opacity-0 transition-opacity group-hover:opacity-100' />
              </div>
              <div className='flex items-baseline gap-2 tabular-nums'>
                <span className='text-2xl font-semibold tracking-tight'>
                  {summary.triggers.enabled + summary.capabilities.enabled}
                </span>
                <span className='text-xs text-muted-foreground'>
                  触发器 {summary.triggers.enabled} · 能力{' '}
                  {summary.capabilities.enabled}
                </span>
              </div>
            </Link>
          </div>

          <div className='grid gap-6 lg:grid-cols-12'>
            <div className='flex min-w-0 flex-col gap-6 lg:col-span-8'>
              <Card>
                <CardHeader className='flex flex-row items-center justify-between gap-3 pb-2'>
                  <CardTitle className='text-sm font-medium'>
                    近 7 天运行趋势
                  </CardTitle>
                  <span className='text-xs text-muted-foreground tabular-nums'>
                    正式 {summary.runs.production} · 测试 {summary.runs.test}
                  </span>
                </CardHeader>
                <CardContent>
                  <ChartContainer className='h-48 w-full' config={chartConfig}>
                    <BarChart accessibilityLayer data={summary.dailyRuns}>
                      <CartesianGrid vertical={false} />
                      <XAxis
                        axisLine={false}
                        dataKey='date'
                        tickFormatter={(value: string) => value.slice(5)}
                        tickLine={false}
                      />
                      <ChartTooltip
                        content={<ChartTooltipContent />}
                        cursor={false}
                      />
                      <Bar
                        dataKey='count'
                        fill='var(--color-count)'
                        maxBarSize={32}
                        radius={[3, 3, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className='flex flex-row items-center justify-between gap-3 pb-2'>
                  <CardTitle className='text-sm font-medium'>最近运行</CardTitle>
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/executions'>
                      全部
                      <ArrowRight data-icon='inline-end' />
                    </Link>
                  </Button>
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
                                  <span className='text-xs text-muted-foreground'>
                                    · 测试
                                  </span>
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
                  <CardTitle className='text-sm font-medium'>
                    待处理人工任务
                  </CardTitle>
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/human-tasks'>全部</Link>
                  </Button>
                </CardHeader>
                <CardContent className='pt-0'>
                  {pendingTaskItems.length === 0 ? (
                    <div className='py-6 text-center text-xs text-muted-foreground'>
                      暂无待处理任务
                    </div>
                  ) : (
                    <div className='divide-y'>
                      {pendingTaskItems.slice(0, 4).map((task) => (
                        <Link
                          className='-mx-2 flex flex-col gap-0.5 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50'
                          key={`${task.runId}-${task.taskId}`}
                          to='/human-tasks'
                        >
                          <div className='flex items-center justify-between gap-2'>
                            <span className='truncate text-sm font-medium'>
                              {task.title}
                            </span>
                            <span className='shrink-0 text-xs font-medium text-amber-600 dark:text-amber-400'>
                              待处理
                            </span>
                          </div>
                          <span className='truncate text-xs text-muted-foreground'>
                            {task.workflowName ?? task.workflowId} ·{' '}
                            {formatRelativeTime(task.createdAt)}
                          </span>
                        </Link>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className='flex flex-row items-center justify-between gap-2 pb-2'>
                  <CardTitle className='text-sm font-medium'>工作流</CardTitle>
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/workflows'>全部</Link>
                  </Button>
                </CardHeader>
                <CardContent className='pt-0'>
                  <div className='divide-y'>
                    {workflows.slice(0, 5).map((wf) => (
                      <Link
                        className='-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-muted/50'
                        key={wf.id}
                        params={{ workflowId: wf.id }}
                        to='/workflows/$workflowId'
                      >
                        <div className='flex min-w-0 flex-col gap-0.5'>
                          <span className='truncate text-sm font-medium'>
                            {wf.name}
                          </span>
                          <span className='text-xs text-muted-foreground tabular-nums'>
                            {wf.publishedVersion !== null
                              ? `v${wf.publishedVersion}`
                              : '草稿'}
                            {' · '}
                            {formatRelativeTime(wf.updatedAt)}
                          </span>
                        </div>
                        <ArrowRight className='size-3.5 shrink-0 text-muted-foreground' />
                      </Link>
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
