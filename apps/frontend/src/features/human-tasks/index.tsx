import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCheck, ChevronDown, RefreshCw, UserCheck } from 'lucide-react'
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
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Main } from '@/components/layout/main'
import { RichResultView } from '@/components/rich-result-view'
import { StatusIndicator } from '@/components/status-indicator'
import type * as opsApi from '@/features/operations/api'
import { HumanOutputForm } from '@/features/operations/human-output-form'
import {
  invalidateRunData,
  useHumanTasksQuery,
} from '@/features/operations/queries'
import {
  formatDateTime,
  formatRelativeTime,
  runStatusLabel,
} from '@/features/operations/run-status'
import { completeHumanTask } from '@/features/workflows/api/workflows-api'

/** 人工协同中心：TanStack Query 驱动的待办队列 + 任务上下文 + 动态提交表单 */
export function HumanTasksPage() {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<'pending' | 'all'>('pending')
  const tasksQuery = useHumanTasksQuery(status)
  const tasks = tasksQuery.data ?? []

  const [selected, setSelected] = useState<opsApi.HumanTaskView | null>(null)
  const [output, setOutput] = useState<Record<string, unknown>>({})
  const [valid, setValid] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  const submit = async () => {
    if (!selected) return
    if (!valid) {
      toast.error('请先修正表单中的错误')
      return
    }
    setSubmitting(true)
    try {
      await completeHumanTask(selected.runId, selected.taskId, output)
      await invalidateRunData(queryClient, selected.runId)
      toast.success('已提交，流程继续执行')
      setSelected(null)
    } catch (err) {
      toast.error(
        `提交人工任务失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>人工协同</h1>
        <div className='flex items-center gap-2'>
          <ToggleGroup
            onValueChange={(value) => {
              if (value === 'pending' || value === 'all') setStatus(value)
            }}
            type='single'
            value={status}
            variant='outline'
          >
            <ToggleGroupItem value='pending'>待处理</ToggleGroupItem>
            <ToggleGroupItem value='all'>全部记录</ToggleGroupItem>
          </ToggleGroup>
          <Button
            disabled={tasksQuery.isFetching}
            onClick={() => void tasksQuery.refetch()}
            size='sm'
            variant='outline'
          >
            {tasksQuery.isFetching ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
        </div>
      </div>

      {tasksQuery.isError && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载人工任务失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {tasksQuery.error instanceof Error
                ? tasksQuery.error.message
                : String(tasksQuery.error)}
            </span>
            <Button
              onClick={() => void tasksQuery.refetch()}
              size='sm'
              variant='outline'
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {tasksQuery.isLoading && tasks.length === 0 ? (
        <div className='grid gap-4 lg:grid-cols-2'>
          <Skeleton className='h-48 w-full rounded-xl' />
          <Skeleton className='h-48 w-full rounded-xl' />
        </div>
      ) : tasks.length === 0 ? (
        <Empty className='rounded-lg border bg-card py-16'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <CheckCheck />
            </EmptyMedia>
            <EmptyTitle>
              {status === 'pending' ? '暂无待处理任务' : '暂无任务记录'}
            </EmptyTitle>
          </EmptyHeader>
          <EmptyContent className='flex flex-wrap justify-center gap-2'>
            <Button size='sm' variant='outline' asChild>
              <Link to='/executions'>查看运行记录</Link>
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className='grid gap-4 lg:grid-cols-2'>
          {tasks.map((task) => {
            const isPending =
              task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED'
            return (
              <Card data-testid='human-task-card' key={task.taskId}>
                <CardHeader className='pb-3'>
                  <div className='flex items-start justify-between gap-2'>
                    <div className='min-w-0 flex-1'>
                      <CardTitle className='truncate text-base'>
                        {task.title}
                      </CardTitle>
                      <CardDescription className='mt-1 text-xs tabular-nums'>
                        {task.workflowName ?? task.workflowId} · v
                        {task.workflowVersion}
                        {task.runKind === 'test' ? ' · 草稿测试' : ''}
                      </CardDescription>
                    </div>
                    {isPending ? (
                      <span className='shrink-0 text-xs font-medium text-amber-600 dark:text-amber-400'>
                        待处理
                      </span>
                    ) : (
                      <StatusIndicator kind='task' status={task.status} />
                    )}
                  </div>
                </CardHeader>
                <CardContent className='flex flex-col gap-3 text-xs'>
                  {task.description && (
                    <p className='text-sm leading-relaxed text-muted-foreground'>
                      {task.description}
                    </p>
                  )}
                  <div className='flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground tabular-nums'>
                    <span>
                      负责角色：
                      {task.assigneeRoles.length > 0
                        ? task.assigneeRoles.join('、')
                        : '未限定'}
                    </span>
                    <span>·</span>
                    <span>运行状态：{runStatusLabel(task.runStatus)}</span>
                    {task.iteration !== null && task.iteration > 0 && (
                      <>
                        <span>·</span>
                        <span>第 {task.iteration} 轮</span>
                      </>
                    )}
                    <span>·</span>
                    <span>
                      {task.outputSchema.length > 0
                        ? `需填写 ${task.outputSchema.length} 个字段`
                        : '直接确认提交'}
                    </span>
                  </div>
                  <div className='text-muted-foreground tabular-nums'>
                    创建于 {formatDateTime(task.createdAt)}（
                    {formatRelativeTime(task.createdAt)}）
                  </div>
                  <div className='flex flex-wrap items-center gap-2 border-t pt-3'>
                    {isPending && (
                      <Button
                        data-testid='human-task-process'
                        onClick={() => {
                          setSelected(task)
                          setOutput({})
                          setValid(true)
                        }}
                        size='sm'
                      >
                        <UserCheck data-icon='inline-start' />
                        立即处理
                      </Button>
                    )}
                    <Button size='sm' variant='outline' asChild>
                      <Link search={{ runId: task.runId }} to='/executions'>
                        查看所属运行
                      </Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <Dialog
        onOpenChange={(open) => {
          if (!open && !submitting) setSelected(null)
        }}
        open={selected !== null}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>处理人工任务</DialogTitle>
            <DialogDescription>
              {selected?.workflowName ?? selected?.workflowId} · v
              {selected?.workflowVersion} · 「{selected?.title}」
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className='flex flex-col gap-3'>
              {selected.description && (
                <p className='text-sm text-muted-foreground'>
                  {selected.description}
                </p>
              )}
              {Object.keys(selected.inputData).length > 0 && (
                <Collapsible defaultOpen>
                  <CollapsibleTrigger asChild>
                    <Button className='w-fit' size='sm' variant='outline'>
                      <ChevronDown data-icon='inline-start' />
                      上游上下文与待审核内容
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className='mt-2'>
                    <RichResultView
                      compact
                      data={selected.inputData}
                      emptyText='暂无上游上下文'
                    />
                  </CollapsibleContent>
                </Collapsible>
              )}
              <HumanOutputForm
                key={selected.taskId}
                onChange={(next, nextValid) => {
                  setOutput(next)
                  setValid(nextValid)
                }}
                schema={selected.outputSchema}
                value={output}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              disabled={submitting}
              onClick={() => setSelected(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              data-testid='human-task-submit'
              disabled={submitting || !valid}
              onClick={() => void submit()}
            >
              {submitting && <Spinner data-icon='inline-start' />}
              提交并继续流程
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
