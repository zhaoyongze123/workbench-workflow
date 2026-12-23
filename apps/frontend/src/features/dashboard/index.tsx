import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Activity,
  RefreshCw,
  UserCheck,
  Workflow as WorkflowIcon,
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

/** Dashboard 工作台概览：全部指标来自真实 API /api/dashboard，不使用演示数据 */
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

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>工作台概览</h1>
          <p className='text-sm text-muted-foreground'>
            基于真实工作流、Conductor 运行投影与业务配置的实时统计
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
            <Skeleton className='h-32 w-full' />
            <Skeleton className='h-32 w-full' />
            <Skeleton className='h-32 w-full' />
            <Skeleton className='h-32 w-full' />
          </div>
          <div className='grid gap-4 lg:grid-cols-3'>
            <Skeleton className='h-64 w-full lg:col-span-2' />
            <Skeleton className='h-64 w-full' />
          </div>
        </div>
      ) : summary ? (
        <div className='flex flex-col gap-6'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <Card>
              <CardHeader>
                <CardTitle className='flex items-center justify-between text-sm font-medium'>
                  工作流
                  <WorkflowIcon className='text-muted-foreground' />
                </CardTitle>
                <CardDescription>
                  已发布 {summary.workflows.published} · 已启用{' '}
                  {summary.workflows.enabled}
                </CardDescription>
              </CardHeader>
              <CardContent className='text-2xl font-bold'>
                {summary.workflows.total}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className='flex items-center justify-between text-sm font-medium'>
                  执行总数
                  <Activity className='text-muted-foreground' />
                </CardTitle>
                <CardDescription>
                  近 24 小时 {summary.runs.last24h} · 正式{' '}
                  {summary.runs.production} · 测试 {summary.runs.test}
                </CardDescription>
              </CardHeader>
              <CardContent className='text-2xl font-bold'>
                {summary.runs.total}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className='flex items-center justify-between text-sm font-medium'>
                  待处理人工任务
                  <UserCheck className='text-muted-foreground' />
                </CardTitle>
                <CardDescription>
                  来自最近 {summary.runs.recentWindowTotal} 条运行
                </CardDescription>
              </CardHeader>
              <CardContent className='text-2xl font-bold'>
                {summary.humanTasks.pending}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className='flex items-center justify-between text-sm font-medium'>
                  自动化与开放
                  <Zap className='text-muted-foreground' />
                </CardTitle>
              </CardHeader>
              <CardContent className='flex flex-col gap-1.5 text-sm'>
                <span>
                  触发器：{summary.triggers.enabled} / {summary.triggers.total}{' '}
                  启用
                </span>
                <span>
                  能力：{summary.capabilities.enabled} /{' '}
                  {summary.capabilities.total} 开放
                </span>
                <span>
                  分享：{summary.shares.active} / {summary.shares.total} 有效
                </span>
              </CardContent>
            </Card>
          </div>

          <div className='grid gap-4 lg:grid-cols-3'>
            <Card className='min-w-0 lg:col-span-2'>
              <CardHeader>
                <CardTitle>最近 7 天运行创建量</CardTitle>
                <CardDescription>
                  按数据库实际运行记录聚合，包含正式运行与草稿测试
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
                <CardTitle>
                  近期运行状态（最近 {summary.runs.recentWindowTotal} 条）
                </CardTitle>
                <CardDescription>状态实时读取 Conductor</CardDescription>
              </CardHeader>
              <CardContent className='flex flex-col gap-3'>
                <div className='flex items-center justify-between text-sm'>
                  <span>运行中</span>
                  <Badge variant='secondary'>{summary.runs.running}</Badge>
                </div>
                <div className='flex items-center justify-between text-sm'>
                  <span>已完成</span>
                  <Badge>{summary.runs.completed}</Badge>
                </div>
                <div className='flex items-center justify-between text-sm'>
                  <span>已暂停</span>
                  <Badge variant='outline'>{summary.runs.paused}</Badge>
                </div>
                <div className='flex items-center justify-between text-sm'>
                  <span>失败/终止</span>
                  <Badge variant='destructive'>{summary.runs.failed}</Badge>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className='flex flex-row items-center justify-between gap-3'>
              <div className='flex flex-col gap-1'>
                <CardTitle>最近运行</CardTitle>
                <CardDescription>
                  点击工作流名称进入编排编辑器，执行控制在执行中心处理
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
                    const duration =
                      run.startTime !== null && run.endTime !== null
                        ? run.endTime - run.startTime
                        : null
                    return (
                      <div className='flex flex-col gap-2' key={run.runId}>
                        {index > 0 && <Separator />}
                        <div className='flex min-w-0 flex-col gap-1 py-2'>
                          <div className='flex flex-wrap items-center gap-2'>
                            <Link
                              className='text-sm font-medium hover:underline'
                              params={{ workflowId: run.workflowId }}
                              to='/workflows/$workflowId'
                            >
                              {run.workflowName ?? run.workflowId}
                            </Link>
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
                            个步骤 · 耗时 {formatDuration(duration)}
                          </span>
                        </div>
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
