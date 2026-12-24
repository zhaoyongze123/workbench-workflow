import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Activity,
  RefreshCw,
  UserCheck,
  Workflow as WorkflowIcon,
  XCircle,
  Zap,
} from 'lucide-react'
import { Bar, BarChart, CartesianGrid, XAxis } from 'recharts'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Main } from '@/components/layout/main'
import * as api from '@/features/operations/api'
import {
  durationBetween,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  runStatusLabel,
  runStatusVariant,
  sourceLabel,
} from '@/features/operations/run-status'

const chartConfig = {
  count: {
    label: '运行数',
    color: 'var(--chart-1)',
  },
} satisfies ChartConfig

/** 概览：以“需要处理 → 最近运行 → 趋势”组织真实数据，所有卡片都能进入对应操作 */
export function Dashboard() {
  const [summary, setSummary] = useState<api.DashboardSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true)
    try {
      setSummary(await api.getDashboard())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const pendingHumans = summary?.humanTasks.pending ?? 0
  const failedRuns = summary?.runs.failed ?? 0

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>概览</h1>
          <p className='text-sm text-muted-foreground'>
            查看需要你处理的事项、最近运行情况，以及下一步可以做什么
          </p>
        </div>
        <div className='flex items-center gap-2'>
          <Button
            disabled={loading}
            onClick={() => void load()}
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
          <Button size='sm' asChild>
            <Link to='/workflows'>进入工作流</Link>
          </Button>
        </div>
      </div>

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载概览失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && !summary ? (
        <div className='flex flex-col gap-4'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <Skeleton className='h-44 w-full' />
            <Skeleton className='h-44 w-full' />
            <Skeleton className='h-44 w-full' />
            <Skeleton className='h-44 w-full' />
          </div>
          <div className='grid gap-4 lg:grid-cols-3'>
            <Skeleton className='h-64 w-full lg:col-span-2' />
            <Skeleton className='h-64 w-full' />
          </div>
          <Skeleton className='h-64 w-full' />
        </div>
      ) : summary ? (
        <div className='flex flex-col gap-6'>
          {summary.workflows.total === 0 ? (
            <Card>
              <CardContent>
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <WorkflowIcon />
                    </EmptyMedia>
                    <EmptyTitle>还没有工作流</EmptyTitle>
                    <EmptyDescription>
                      新建工作流并发布后，就可以手动运行、配置定时或
                      Webhook 触发，并在这里看到运行情况与待处理任务。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button size='sm' asChild>
                      <Link to='/workflows'>去新建工作流</Link>
                    </Button>
                  </EmptyContent>
                </Empty>
              </CardContent>
            </Card>
          ) : (
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <Card>
                <CardHeader>
                  <CardTitle className='flex items-center justify-between text-sm font-medium'>
                    待处理人工任务
                    <UserCheck className='text-muted-foreground' />
                  </CardTitle>
                  <CardDescription>
                    {pendingHumans > 0
                      ? '有流程正在等待人工确认，处理后流程会继续'
                      : '当前没有等待处理的人工任务'}
                  </CardDescription>
                </CardHeader>
                <CardContent className='text-3xl font-bold'>
                  {pendingHumans}
                </CardContent>
                <CardFooter>
                  <Button
                    size='sm'
                    variant={pendingHumans > 0 ? 'default' : 'outline'}
                    asChild
                  >
                    <Link to='/human-tasks'>
                      {pendingHumans > 0 ? '去处理' : '查看人工任务'}
                    </Link>
                  </Button>
                </CardFooter>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className='flex items-center justify-between text-sm font-medium'>
                    失败的运行
                    <XCircle className='text-muted-foreground' />
                  </CardTitle>
                  <CardDescription>
                    最近 {summary.runs.recentWindowTotal} 条运行中，有{' '}
                    {failedRuns} 条失败或终止
                  </CardDescription>
                </CardHeader>
                <CardContent className='text-3xl font-bold'>
                  {failedRuns}
                </CardContent>
                <CardFooter>
                  <Button
                    size='sm'
                    variant={failedRuns > 0 ? 'default' : 'outline'}
                    asChild
                  >
                    <Link to='/executions'>查看运行记录</Link>
                  </Button>
                </CardFooter>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className='flex items-center justify-between text-sm font-medium'>
                    工作流
                    <WorkflowIcon className='text-muted-foreground' />
                  </CardTitle>
                  <CardDescription>
                    已发布 {summary.workflows.published} 个 · 已启用{' '}
                    {summary.workflows.enabled} 个
                  </CardDescription>
                </CardHeader>
                <CardContent className='text-3xl font-bold'>
                  {summary.workflows.total}
                </CardContent>
                <CardFooter>
                  <Button size='sm' variant='outline' asChild>
                    <Link to='/workflows'>管理工作流</Link>
                  </Button>
                </CardFooter>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className='flex items-center justify-between text-sm font-medium'>
                    自动触发与对外提供
                    <Zap className='text-muted-foreground' />
                  </CardTitle>
                  <CardDescription>
                    在开始节点配置的触发器 {summary.triggers.enabled} /{' '}
                    {summary.triggers.total} 启用 · 对外调用{' '}
                    {summary.capabilities.enabled} /{' '}
                    {summary.capabilities.total} · 分享 {summary.shares.active} /{' '}
                    {summary.shares.total} 有效
                  </CardDescription>
                </CardHeader>
                <CardContent className='text-3xl font-bold'>
                  {summary.triggers.enabled}
                </CardContent>
                <CardFooter className='flex flex-wrap gap-2'>
                  <Button size='sm' variant='outline' asChild>
                    <Link to='/workflows'>在开始节点配置触发</Link>
                  </Button>
                  <Button size='sm' variant='ghost' asChild>
                    <Link to='/capabilities'>能力与分享</Link>
                  </Button>
                </CardFooter>
              </Card>
            </div>
          )}

          <div className='grid gap-4 lg:grid-cols-3'>
            <Card className='min-w-0 lg:col-span-2'>
              <CardHeader>
                <CardTitle>最近 7 天运行次数</CardTitle>
                <CardDescription>
                  按天统计创建的运行，包含正式运行与草稿测试
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ChartContainer className='h-56 w-full' config={chartConfig}>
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
                    <Bar dataKey='count' fill='var(--color-count)' radius={4} />
                  </BarChart>
                </ChartContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>最近运行状态</CardTitle>
                <CardDescription>
                  最近 {summary.runs.recentWindowTotal} 条运行的实时状态，点击可查看对应运行
                </CardDescription>
              </CardHeader>
              <CardContent className='flex flex-col gap-1'>
                <Button
                  className='justify-between'
                  size='sm'
                  variant='ghost'
                  asChild
                >
                  <Link search={{ status: 'RUNNING' }} to='/executions'>
                    <span>运行中</span>
                    <Badge variant='secondary'>{summary.runs.running}</Badge>
                  </Link>
                </Button>
                <Button
                  className='justify-between'
                  size='sm'
                  variant='ghost'
                  asChild
                >
                  <Link search={{ status: 'COMPLETED' }} to='/executions'>
                    <span>已完成</span>
                    <Badge>{summary.runs.completed}</Badge>
                  </Link>
                </Button>
                <Button
                  className='justify-between'
                  size='sm'
                  variant='ghost'
                  asChild
                >
                  <Link search={{ status: 'PAUSED' }} to='/executions'>
                    <span>已暂停</span>
                    <Badge variant='outline'>{summary.runs.paused}</Badge>
                  </Link>
                </Button>
                <Button
                  className='justify-between'
                  size='sm'
                  variant='ghost'
                  asChild
                >
                  <Link to='/executions'>
                    <span>失败/终止</span>
                    <Badge variant='destructive'>{failedRuns}</Badge>
                  </Link>
                </Button>
              </CardContent>
              <CardFooter>
                <Button size='sm' variant='outline' asChild>
                  <Link to='/executions'>查看全部运行</Link>
                </Button>
              </CardFooter>
            </Card>
          </div>

          <Card>
            <CardHeader className='flex flex-row items-center justify-between gap-3'>
              <div className='flex flex-col gap-1'>
                <CardTitle>最近运行</CardTitle>
                <CardDescription>
                  点击任意运行查看步骤详情、处理人工任务或重新执行
                </CardDescription>
              </div>
              <Button size='sm' variant='outline' asChild>
                <Link to='/executions'>查看全部</Link>
              </Button>
            </CardHeader>
            <CardContent>
              {summary.recentRuns.length === 0 ? (
                <Empty className='p-0 md:p-6'>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Activity />
                    </EmptyMedia>
                    <EmptyTitle>暂无运行记录</EmptyTitle>
                    <EmptyDescription>
                      先在工作流中发布并运行一次，或创建触发器启动运行。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button size='sm' variant='outline' asChild>
                      <Link to='/workflows'>打开工作流</Link>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <div className='flex flex-col'>
                  {summary.recentRuns.map((run, index) => {
                    const duration = durationBetween(run.startTime, run.endTime)
                    return (
                      <div className='flex flex-col' key={run.runId}>
                        {index > 0 && <Separator />}
                        <Link
                          className='-mx-2 flex min-w-0 flex-col gap-1 rounded-md px-2 py-3 transition-colors hover:bg-muted/50'
                          search={{ runId: run.runId }}
                          to='/executions'
                        >
                          <div className='flex flex-wrap items-center gap-2'>
                            <span className='text-sm font-medium'>
                              {run.workflowName ?? run.workflowId}
                            </span>
                            <Badge variant='outline'>
                              v{run.workflowVersion}
                            </Badge>
                            <Badge variant='secondary'>
                              {sourceLabel(run.source)}
                            </Badge>
                            {run.kind === 'test' && (
                              <Badge variant='outline'>草稿测试</Badge>
                            )}
                            <Badge variant={runStatusVariant(run.status)}>
                              {runStatusLabel(run.status)}
                            </Badge>
                            {run.pendingHumanTasks > 0 && (
                              <Badge variant='destructive'>
                                {run.pendingHumanTasks} 个人工任务待处理
                              </Badge>
                            )}
                          </div>
                          <span className='text-xs text-muted-foreground'>
                            {formatRelativeTime(run.createdAt)} ·{' '}
                            {formatDateTime(run.createdAt)} · {run.taskCount}{' '}
                            个步骤
                            {duration !== null
                              ? ` · 耗时 ${formatDuration(duration)}`
                              : run.status === 'RUNNING'
                                ? ' · 运行中'
                                : ''}
                          </span>
                        </Link>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}
    </Main>
  )
}
