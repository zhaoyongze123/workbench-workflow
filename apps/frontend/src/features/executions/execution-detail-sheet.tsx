import { failureSuggestion } from '@/features/workflows/lib/workflow-guidance'
import { useState, lazy, Suspense } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  Bell,
  ChevronDown,
  ExternalLink,
  Loader2,
  MessageSquareMore,
  Pause,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { motion } from 'motion/react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { apiRequest } from '@/lib/api-client'
import { presentApiError } from '@/lib/error-presenter'
import { respondToIntervention } from '@/features/workflows/api/workflows-api'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  AnimatedIconTrigger,
  AnimatedRotateCcwIcon,
} from '@/components/animate-icons'
import { AnimatedCopyButton, SPRING_SNAPPY } from '@/components/motion'
import { RichResultView } from '@/components/rich-result-view'
import { StatusIndicator } from '@/components/status-indicator'
import {
  durationBetween,
  formatDateTime,
  formatDuration,
  isActiveRunStatus,
  sourceLabel,
} from '@/features/operations/run-status'
import type * as workflowsApi from '@/features/workflows/api/workflows-api'
import { failedTask, normalizeBaseNodeId } from './execution-failure'
import { ExecutionStepsView } from './execution-steps-view'

const LazyExecutionTopology = lazy(() =>
  import('./execution-topology').then((module) => ({
    default: module.ExecutionTopology,
  }))
)

export type ExecutionDetailTab = 'overview' | 'tasks' | 'events'

function readableReason(reason: string | null): string {
  if (!reason) return ''
  const cleaned = reason.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '').trim()
  return cleaned || reason
}

interface ExecutionDetailSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: workflowsApi.RunView | null | undefined
  isLoading: boolean
  isError: boolean
  error: unknown
  events: Array<{ timestamp: number; message: string }>
  eventsLoaded: boolean
  detailTab: ExecutionDetailTab
  onDetailTabChange: (tab: ExecutionDetailTab) => void
  focusedNodeId: string | null
  onFocusedNodeIdChange: (nodeId: string | null) => void
  acting: string | null
  onAction: (action: 'cancel' | 'pause' | 'resume' | 'retry' | 'rerun') => void
  onRequestCancel: () => void
  pendingTasks: workflowsApi.RunTaskView[]
  onOpenHumanDialog: (task: {
    taskId: string
    referenceTaskName: string | null
    inputData: Record<string, unknown>
  }) => void
  inputLabels: Record<string, string>
  outputLabels: Record<string, string>
}

/**
 * 执行中心右侧运行详情抽屉：展示拓扑进度、启动输入/最终输出、步骤轨迹与事件流。
 */
export function ExecutionDetailSheet({
  open,
  onOpenChange,
  detail,
  isLoading,
  isError,
  error,
  events,
  eventsLoaded,
  detailTab,
  onDetailTabChange,
  focusedNodeId,
  onFocusedNodeIdChange,
  acting,
  onAction,
  onRequestCancel,
  pendingTasks,
  onOpenHumanDialog,
  inputLabels,
  outputLabels,
}: ExecutionDetailSheetProps) {
  const definitionSnapshot = detail?.definitionSnapshot ?? null
  const failed =
    detail && ['FAILED', 'TIMED_OUT', 'TERMINATED'].includes(detail.status)
      ? failedTask(detail.tasks)
      : undefined
  const failureId = normalizeBaseNodeId(
    failed?.referenceTaskName ?? null,
    definitionSnapshot?.canvas
  )
  const failedNode = definitionSnapshot?.canvas.nodes.find(
    (node) => node.id === failureId
  )
  const reason = failed?.reasonForIncompletion || detail?.reasonForIncompletion
  const suggestion = failureSuggestion(reason, failed?.status ?? detail?.status)
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className='flex h-full w-full max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl lg:max-w-2xl'
        side='right'
      >
        <div className='shrink-0 border-b bg-background px-5 pt-4 pr-12 pb-3'>
          <SheetHeader className='p-0'>
            <div className='flex flex-wrap items-center gap-2'>
              <SheetTitle>运行详情</SheetTitle>
              {detail && (
                <AnimatedCopyButton
                  displayText={detail.runId.slice(0, 8)}
                  title='点击复制完整 Run ID'
                  toastMessage='已复制 Run ID'
                  value={detail.runId}
                />
              )}
            </div>
            <SheetDescription className='tabular-nums'>
              {detail
                ? `${detail.workflowName ?? detail.workflowId} · v${detail.versionLabel ?? detail.workflowVersion} · ${detail.kind === 'test' ? '草稿测试' : '正式运行'} · ${sourceLabel(detail.source)}`
                : '正在读取运行详情…'}
            </SheetDescription>
            {detail?.businessIdentifier && (
              <span className='line-clamp-2 text-xs break-all' title={detail.businessIdentifier}>
                业务标识 · {detail.businessIdentifier}
              </span>
            )}
          </SheetHeader>

          {detail && (
            <div className='mt-3 flex flex-wrap items-center justify-between gap-2'>
              <div className='flex flex-wrap items-center gap-3 text-xs tabular-nums'>
                <StatusIndicator status={detail.status} />
                <span className='text-muted-foreground'>
                  {formatDateTime(detail.createdAt)}
                </span>
                {durationBetween(detail.startTime, detail.endTime) !== null && (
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
                      onOpenHumanDialog({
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
                    onClick={() => onAction('pause')}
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
                    onClick={() => onAction('resume')}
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
                    onClick={() => onAction('retry')}
                    title='保留已完成的上游步骤结果，仅从失败节点继续执行，沿用当时的工作流版本'
                    size='sm'
                    variant='outline'
                  >
                    从断点继续
                  </Button>
                )}
                {detail.kind === 'production' && (
                  <AnimatedIconTrigger
                    asChild
                    state={acting === 'rerun' ? 'loading' : 'idle'}
                  >
                    <Button
                      disabled={acting !== null}
                      onClick={() => onAction('rerun')}
                      title='使用原输入，按当前正式版从头执行'
                      size='sm'
                      variant='outline'
                    >
                      <AnimatedRotateCcwIcon className='size-3.5' />
                      重新执行正式版
                    </Button>
                  </AnimatedIconTrigger>
                )}
                {isActiveRunStatus(detail.status) && (
                  <Button
                    disabled={acting !== null}
                    onClick={onRequestCancel}
                    size='sm'
                    variant='outline'
                  >
                    <XCircle data-icon='inline-start' />
                    取消
                  </Button>
                )}
                <Button asChild size='sm' variant='ghost'>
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
          )}
        </div>

        {isLoading && !detail ? (
          <div className='flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4'>
            <Skeleton className='h-56 w-full rounded-lg' />
            <Skeleton className='h-28 w-full rounded-lg' />
          </div>
        ) : isError ? (
          <div className='flex-1 overflow-y-auto px-5 py-4'>
            <Alert variant='destructive'>
              <AlertTitle>读取运行详情失败</AlertTitle>
              <AlertDescription>
                {error instanceof Error ? error.message : String(error)}
              </AlertDescription>
            </Alert>
          </div>
        ) : detail ? (
          <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-5 py-4'>
            {!definitionSnapshot && (
              <Alert>
                <AlertTitle>本次运行没有保存流程快照</AlertTitle>
                <AlertDescription>
                  无法还原当时的拓扑和字段标签。下方展示本次运行记录的输入、输出与任务。
                </AlertDescription>
              </Alert>
            )}

            {detail.pendingIntervention && (
              <PendingInterventionCard
                intervention={detail.pendingIntervention}
                runId={detail.runId}
              />
            )}

            {detail.kind === 'production' && (
              <RunNotificationsBanner runId={detail.runId} />
            )}

            {(reason || failed) && (
              <Alert variant='destructive'>
                <AlertTitle>
                  {failedNode ? `失败节点 · ${failedNode.label}` : '运行异常'}
                </AlertTitle>
                <AlertDescription className='flex flex-col gap-1'>
                  {reason && (
                    <span className='[overflow-wrap:anywhere] whitespace-pre-wrap'>
                      {readableReason(reason)}
                    </span>
                  )}
                  {suggestion && <span className='text-foreground'>{suggestion}</span>}
                  <div className='flex flex-wrap gap-2'>
                    {detail.tasks.length > 0 && (
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={() => {
                          onFocusedNodeIdChange(failureId || null)
                          onDetailTabChange('tasks')
                        }}
                      >
                        {failed ? '查看失败步骤' : '查看步骤'}
                      </Button>
                    )}
                    {failedNode && (
                      <Button asChild size='sm' variant='outline'>
                        <Link
                          to='/workflows/$workflowId'
                          params={{ workflowId: detail.workflowId }}
                          search={{ nodeId: failedNode.id }}
                        >
                          定位到画布
                        </Link>
                      </Button>
                    )}
                  </div>
                </AlertDescription>
              </Alert>
            )}

            <Tabs
              onValueChange={(value) =>
                onDetailTabChange(value as ExecutionDetailTab)
              }
              value={detailTab}
            >
              <TabsList>
                {(
                  [
                    { value: 'overview', label: '概览与拓扑' },
                    {
                      value: 'tasks',
                      label: `步骤 (${detail.tasks.length})`,
                    },
                    {
                      value: 'events',
                      label: `事件${eventsLoaded ? ` (${events.length})` : ''}`,
                    },
                  ] as const
                ).map((tabItem) => (
                  <TabsTrigger
                    className='relative tabular-nums'
                    key={tabItem.value}
                    value={tabItem.value}
                  >
                    {detailTab === tabItem.value && (
                      <motion.span
                        aria-hidden='true'
                        className='absolute inset-0 rounded-md bg-background shadow-xs'
                        layoutId='execution-detail-tab'
                        transition={SPRING_SNAPPY}
                      />
                    )}
                    <span className='relative z-10'>{tabItem.label}</span>
                  </TabsTrigger>
                ))}
              </TabsList>

              <TabsContent className='mt-4' value='overview'>
                <div className='flex flex-col gap-5'>
                  {definitionSnapshot ? (
                    <Suspense
                      fallback={<Skeleton className='h-64 w-full rounded-lg' />}
                    >
                      <LazyExecutionTopology
                        canvas={definitionSnapshot.canvas}
                        onSelectNode={(nodeId) => {
                          onFocusedNodeIdChange(nodeId)
                          onDetailTabChange('tasks')
                        }}
                        run={detail}
                        selectedNodeId={focusedNodeId}
                      />
                    </Suspense>
                  ) : null}

                  <div className='flex flex-col gap-2'>
                    <div className='flex flex-wrap items-center justify-between gap-1'>
                      <span className='text-sm font-medium'>启动输入</span>
                      <Button asChild size='sm' variant='ghost'>
                        <Link
                          to='/workflows/$workflowId'
                          params={{ workflowId: detail.workflowId }}
                          search={{ testRunId: detail.runId }}
                        >
                          使用此输入测试草稿
                        </Link>
                      </Button>
                    </div>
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
                      allowExport
                      data={detail.output}
                      emptyText='运行尚未产出结果'
                      labels={outputLabels}
                    />
                  </div>

                  <Separator />

                  <Collapsible>
                    <CollapsibleTrigger asChild>
                      <Button className='w-fit' size='sm' variant='ghost'>
                        <ChevronDown data-icon='inline-start' />
                        运行标识与原始 JSON
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className='mt-2 flex flex-col gap-3 text-xs'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='text-muted-foreground'>运行 ID：</span>
                        <span className='font-mono break-all'>
                          {detail.runId}
                        </span>
                        <AnimatedCopyButton
                          title='复制运行 ID'
                          toastMessage='运行 ID 已复制'
                          value={detail.runId}
                        />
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
                <ExecutionStepsView
                  business={definitionSnapshot?.business}
                  canvas={definitionSnapshot?.canvas}
                  focusedNodeId={focusedNodeId}
                  onCompleteHuman={onOpenHumanDialog}
                  runId={detail.runId}
                  tasks={detail.tasks}
                />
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
  )
}

interface RunNotificationRecord {
  id: string
  status: string
  completionMode: string
  recipientUsers: string[]
  executions: Array<{
    version: number
    status: string
    outcome: string | null
  }>
}

const NOTIF_STATUS_LABEL: Record<string, string> = {
  sent: '已发送',
  completed: '已受理',
  expired: '已关闭',
  uncertain: '待对账',
  failed: '发送失败',
}

export function PendingInterventionCard({
  intervention,
  runId,
}: {
  intervention: NonNullable<workflowsApi.RunView['pendingIntervention']>
  runId: string
}) {
  const queryClient = useQueryClient()
  const [selectedOption, setSelectedOption] = useState('')
  const [customInput, setCustomInput] = useState('')

  const mutation = useMutation({
    mutationFn: (action: 'reply' | 'terminate') =>
      respondToIntervention(intervention.id, {
        action,
        selectedOption: selectedOption || undefined,
        customInput: customInput.trim() || undefined,
      }),
    onSuccess: async (res) => {
      toast.success(res.message)
      setSelectedOption('')
      setCustomInput('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['run-detail', runId] }),
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['inbox-notifications'] }),
      ])
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  return (
    <Alert className='min-w-0 border-amber-500/40 bg-amber-500/5'>
      <MessageSquareMore className='size-4 text-amber-600' />
      <AlertTitle className='line-clamp-none flex min-w-0 flex-wrap items-center justify-between gap-2'>
        <span className='min-w-0 break-words'>
          等待人工确认 · {intervention.nodeId || intervention.agentCode}（第{' '}
          {intervention.round} 轮）
        </span>
        <Badge className='shrink-0 text-[10px]' variant='secondary'>
          复用原会话
        </Badge>
      </AlertTitle>
      <AlertDescription className='mt-2 flex w-full min-w-0 flex-col gap-2.5'>
        <p className='text-foreground w-full text-xs leading-relaxed break-words whitespace-pre-wrap [overflow-wrap:anywhere]'>
          {intervention.question}
        </p>

        {intervention.status === 'resuming' ? (
          <div className='text-muted-foreground flex items-center gap-2 text-xs'>
            <Loader2 className='size-3.5 animate-spin' />
            <span>已收到确认，正在原会话中继续执行当前节点…</span>
          </div>
        ) : (
          <>
            {intervention.options.length > 0 && (
              <div className='flex w-full min-w-0 flex-wrap gap-1.5'>
                {intervention.options.map((opt) => {
                  const active = selectedOption === opt.value
                  return (
                    <Button
                      className='h-auto max-w-full shrink justify-start py-1.5 text-left leading-snug break-words whitespace-normal [overflow-wrap:anywhere]'
                      key={opt.value}
                      onClick={() =>
                        setSelectedOption(active ? '' : opt.value)
                      }
                      size='sm'
                      type='button'
                      variant={active ? 'default' : 'outline'}
                    >
                      {opt.label}
                    </Button>
                  )
                })}
              </div>
            )}

            {intervention.allowCustomInput && (
              <Textarea
                className='w-full min-w-0'
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder={
                  intervention.inputPlaceholder ??
                  '输入补充业务信息或下一步处理指令…'
                }
                rows={2}
                value={customInput}
              />
            )}

            <div className='flex flex-wrap items-center gap-2'>
              <Button
                disabled={mutation.isPending}
                onClick={() => mutation.mutate('reply')}
                size='sm'
                type='button'
              >
                {mutation.isPending && (
                  <Loader2 className='size-3 animate-spin' />
                )}
                确认并继续
              </Button>
              <Button
                disabled={mutation.isPending}
                onClick={() => mutation.mutate('terminate')}
                size='sm'
                type='button'
                variant='outline'
              >
                终止运行
              </Button>
            </div>
          </>
        )}
      </AlertDescription>
    </Alert>
  )
}

function RunNotificationsBanner({ runId }: { runId: string }) {
  const queryClient = useQueryClient()
  const notificationsQuery = useQuery({
    queryKey: ['run-notifications', runId],
    queryFn: async () => {
      try {
        return await apiRequest<{ items: RunNotificationRecord[] }>(
          `/api/runs/${encodeURIComponent(runId)}/notifications`
        )
      } catch {
        return { items: [] }
      }
    },
    retry: false,
    staleTime: 15_000,
  })

  const reconcileMutation = useMutation({
    mutationFn: (recordId: string) =>
      apiRequest<{ reconciled: boolean; status?: string; message?: string }>(
        `/api/runs/${encodeURIComponent(runId)}/notifications/${encodeURIComponent(recordId)}/reconcile`,
        { method: 'POST' }
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ['run-notifications', runId],
      })
      if (res.reconciled) {
        toast.success(
          res.status === 'completed'
            ? '已核实受理并更新站内信卡片'
            : '确认未执行并已关闭站内信卡片'
        )
      } else {
        toast.info(res.message ?? '无需对账')
      }
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const items = notificationsQuery.data?.items ?? []
  if (items.length === 0) return null

  return (
    <div className='flex flex-col gap-2 rounded-lg border bg-muted/20 px-3.5 py-2.5 text-xs'>
      {items.map((item) => {
        const hasUncertain =
          item.status === 'uncertain' ||
          item.executions.some(
            (e) => e.status === 'uncertain' || e.outcome === 'uncertain'
          )
        const statusLabel =
          NOTIF_STATUS_LABEL[hasUncertain ? 'uncertain' : item.status] ??
          item.status
        return (
          <div
            className='flex flex-wrap items-center justify-between gap-2'
            key={item.id}
          >
            <div className='flex items-center gap-2'>
              <Bell className='size-3.5 text-muted-foreground' />
              <span className='font-medium'>失败站内信通知</span>
              <Badge variant={hasUncertain ? 'destructive' : 'secondary'}>
                {statusLabel}
              </Badge>
              <span className='text-muted-foreground'>
                已通知 {item.recipientUsers.length} 人
              </span>
            </div>
            {hasUncertain && (
              <Button
                disabled={reconcileMutation.isPending}
                onClick={() => reconcileMutation.mutate(item.id)}
                size='sm'
                type='button'
                variant='outline'
              >
                {reconcileMutation.isPending && (
                  <Loader2 className='size-3 animate-spin' />
                )}
                核实对账
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
