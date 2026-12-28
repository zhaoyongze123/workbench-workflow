import { failureSuggestion } from '@/features/workflows/lib/workflow-guidance'
import { lazy, Suspense } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  ExternalLink,
  Pause,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { motion } from 'motion/react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
                    title='在原运行中重试失败步骤，沿用当时的工作流版本'
                    size='sm'
                    variant='outline'
                  >
                    重试失败步骤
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
          <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4'>
            {!definitionSnapshot && (
              <Alert>
                <AlertTitle>本次运行没有保存流程快照</AlertTitle>
                <AlertDescription>
                  无法还原当时的拓扑和字段标签。下方展示本次运行记录的输入、输出与任务。
                </AlertDescription>
              </Alert>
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
