import { lazy, Suspense } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  Copy,
  ExternalLink,
  Pause,
  RotateCcw,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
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
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
  workflowDetail: workflowsApi.WorkflowDraftResponse | null | undefined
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
  workflowDetail,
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
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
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

        {isLoading && !detail ? (
          <div className='flex flex-col gap-3 px-4 pb-4'>
            <Skeleton className='h-56 w-full rounded-lg' />
            <Skeleton className='h-28 w-full rounded-lg' />
          </div>
        ) : isError ? (
          <div className='px-4 pb-4'>
            <Alert variant='destructive'>
              <AlertTitle>读取运行详情失败</AlertTitle>
              <AlertDescription>
                {error instanceof Error ? error.message : String(error)}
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
                    size='sm'
                    variant='outline'
                  >
                    重试失败步骤
                  </Button>
                )}
                <Button
                  disabled={acting !== null}
                  onClick={() => onAction('rerun')}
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
              onValueChange={(value) =>
                onDetailTabChange(value as ExecutionDetailTab)
              }
              value={detailTab}
            >
              <TabsList>
                <TabsTrigger value='overview'>概览与拓扑</TabsTrigger>
                <TabsTrigger className='tabular-nums' value='tasks'>
                  步骤 ({detail.tasks.length})
                </TabsTrigger>
                <TabsTrigger className='tabular-nums' value='events'>
                  事件
                  {eventsLoaded ? ` (${events.length})` : ''}
                </TabsTrigger>
              </TabsList>

              <TabsContent className='mt-4' value='overview'>
                <div className='flex flex-col gap-5'>
                  {workflowDetail && (
                    <Suspense
                      fallback={<Skeleton className='h-64 w-full rounded-lg' />}
                    >
                      <LazyExecutionTopology
                        canvas={workflowDetail.canvas}
                        onSelectNode={(nodeId) => {
                          onFocusedNodeIdChange(nodeId)
                          onDetailTabChange('tasks')
                        }}
                        run={detail}
                        selectedNodeId={focusedNodeId}
                      />
                    </Suspense>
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
                <ExecutionStepsView
                  business={workflowDetail?.business}
                  canvas={workflowDetail?.canvas}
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
