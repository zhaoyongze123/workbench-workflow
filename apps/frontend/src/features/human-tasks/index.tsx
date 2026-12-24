import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { CheckCheck, ChevronDown, RefreshCw, UserCheck } from 'lucide-react'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Main } from '@/components/layout/main'
import * as opsApi from '@/features/operations/api'
import { HumanOutputForm } from '@/features/operations/human-output-form'
import {
  formatDateTime,
  formatRelativeTime,
  runStatusLabel,
  taskStatusLabel,
} from '@/features/operations/run-status'
import { completeHumanTask } from '@/features/workflows/api/workflows-api'

/** 人工任务中心：待办列表 + 任务上下文 + 按输出定义生成的提交表单 */
export function HumanTasksPage() {
  const [status, setStatus] = useState<'pending' | 'all'>('pending')
  const [tasks, setTasks] = useState<opsApi.HumanTaskView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<opsApi.HumanTaskView | null>(null)
  const [output, setOutput] = useState<Record<string, unknown>>({})
  const [valid, setValid] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true)
      try {
        setTasks(await opsApi.listHumanTasks(status))
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [status]
  )

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => void load(false), 5000)
    return () => window.clearInterval(timer)
  }, [load])

  const submit = async () => {
    if (!selected) return
    if (!valid) {
      toast.error('请先修正表单中的错误')
      return
    }
    setSubmitting(true)
    try {
      await completeHumanTask(selected.runId, selected.taskId, output)
      toast.success('已提交，流程继续执行')
      setSelected(null)
      await load(false)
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
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold'>人工任务</h1>
          <p className='text-sm text-muted-foreground'>
            需要你填写或确认的步骤；提交后，对应的运行会继续执行
          </p>
        </div>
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
            <ToggleGroupItem value='all'>全部</ToggleGroupItem>
          </ToggleGroup>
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
        </div>
      </div>

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载人工任务失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && tasks.length === 0 ? (
        <div className='grid gap-4 lg:grid-cols-2'>
          <Skeleton className='h-52 w-full' />
          <Skeleton className='h-52 w-full' />
        </div>
      ) : tasks.length === 0 ? (
        <Empty className='border'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <CheckCheck />
            </EmptyMedia>
            <EmptyTitle>
              {status === 'pending' ? '暂无待处理人工任务' : '暂无人工任务记录'}
            </EmptyTitle>
            <EmptyDescription>
              {status === 'pending'
                ? '当流程运行到需要人工确认的步骤时，待办会出现在这里；你也可以去执行中心查看正在运行的流程。'
                : '工作流中包含人工节点并运行时，这里会记录每次人工任务的处理结果。'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className='flex flex-wrap justify-center gap-2'>
            <Button size='sm' variant='outline' asChild>
              <Link to='/executions'>查看运行</Link>
            </Button>
            <Button size='sm' variant='outline' asChild>
              <Link to='/workflows'>打开工作流</Link>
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
                <CardHeader>
                  <div className='flex flex-wrap items-start justify-between gap-2'>
                    <div className='flex flex-col gap-1'>
                      <CardTitle>{task.title}</CardTitle>
                      <CardDescription>
                        {task.workflowName ?? task.workflowId} · v
                        {task.workflowVersion}
                        {task.referenceTaskName
                          ? ` · 步骤 ${task.referenceTaskName}`
                          : ''}
                      </CardDescription>
                    </div>
                    <Badge variant={isPending ? 'default' : 'secondary'}>
                      {isPending ? '待处理' : taskStatusLabel(task.status)}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className='flex flex-col gap-3 text-sm'>
                  {task.description && (
                    <p className='text-muted-foreground'>{task.description}</p>
                  )}
                  <div className='flex flex-wrap items-center gap-1.5'>
                    {task.assigneeRoles.length > 0 ? (
                      task.assigneeRoles.map((role) => (
                        <Badge key={role} variant='outline'>
                          处理角色：{role}
                        </Badge>
                      ))
                    ) : (
                      <Badge variant='outline'>未限定处理角色</Badge>
                    )}
                    <Badge variant='outline'>
                      运行状态：{runStatusLabel(task.runStatus)}
                    </Badge>
                    {task.runKind === 'test' && (
                      <Badge variant='secondary'>草稿测试</Badge>
                    )}
                    {task.iteration !== null && task.iteration > 0 && (
                      <Badge variant='secondary'>第 {task.iteration} 轮</Badge>
                    )}
                  </div>
                  <span className='text-xs text-muted-foreground'>
                    创建于 {formatDateTime(task.createdAt)}（
                    {formatRelativeTime(task.createdAt)}）
                    {task.outputSchema.length > 0
                      ? ` · 需要填写 ${task.outputSchema.length} 个字段`
                      : ' · 未定义输出字段'}
                  </span>
                  <div className='flex flex-wrap items-center gap-2'>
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
                        处理任务
                      </Button>
                    )}
                    <Button size='sm' variant='outline' asChild>
                      <Link search={{ runId: task.runId }} to='/executions'>
                        查看运行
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
              {selected?.workflowVersion} · 步骤「{selected?.title}」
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
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button className='w-fit' size='sm' variant='outline'>
                      <ChevronDown data-icon='inline-start' />
                      查看任务上下文
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className='mt-2 max-h-40 overflow-auto rounded-md border bg-muted/50 p-2 font-mono text-xs'>
                      {JSON.stringify(selected.inputData, null, 2)}
                    </pre>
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
