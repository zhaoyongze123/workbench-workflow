import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  dismissInboxNotification,
  listInboxNotifications,
  reconcileInboxNotification,
  respondToIntervention,
  retryRunFromInbox,
  type InboxNotificationListItem,
} from '@/features/workflows/api/workflows-api'
import { formatDateTime } from '@/features/operations/run-status'
import { presentApiError } from '@/lib/error-presenter'

const STATUS_META: Record<
  InboxNotificationListItem['status'],
  { label: string; variant: 'destructive' | 'secondary' | 'outline' | 'default' }
> = {
  sent: { label: '待处理', variant: 'destructive' },
  uncertain: { label: '待核对', variant: 'outline' },
  failed: { label: '平台投递失败', variant: 'outline' },
  completed: { label: '已受理', variant: 'secondary' },
  expired: { label: '已关闭', variant: 'secondary' },
}

/**
 * Workflow 应用内交互式站内信中心：
 * 与 Workbench 收件箱共享同一批通知记录与状态，支持在任意一端直接重试、对账或关闭，双端状态同步。
 */
export function InboxPopover() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'pending' | 'all'>('pending')
  const [activeRetryId, setActiveRetryId] = useState<string | null>(null)
  const [retryReason, setRetryReason] = useState('')
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>(
    {}
  )
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({})

  const inboxQuery = useQuery({
    queryKey: ['inbox-notifications', tab],
    queryFn: () => listInboxNotifications({ status: tab, limit: 30 }),
    refetchInterval: 15_000,
  })

  const invalidateInbox = async () => {
    await queryClient.invalidateQueries({ queryKey: ['inbox-notifications'] })
    await queryClient.invalidateQueries({ queryKey: ['runs'] })
  }

  const retryMutation = useMutation({
    mutationFn: (item: InboxNotificationListItem) => retryRunFromInbox(item.runId),
    onSuccess: async (_res, item) => {
      toast.success(
        `已从失败节点继续执行「${item.workflowName}」，Workbench 站内信已同步关闭`
      )
      setActiveRetryId(null)
      setRetryReason('')
      await invalidateInbox()
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const dismissMutation = useMutation({
    mutationFn: (recordId: string) => dismissInboxNotification(recordId),
    onSuccess: async () => {
      toast.success('已关闭站内信并同步远端卡片')
      await invalidateInbox()
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const reconcileMutation = useMutation({
    mutationFn: (item: InboxNotificationListItem) =>
      reconcileInboxNotification(item.runId, item.id),
    onSuccess: async (res) => {
      if (res.reconciled) {
        toast.success(`已核对状态：${res.status === 'completed' ? '已受理' : '已关闭'}`)
      } else {
        toast.info(res.message ?? '当前无需对账')
      }
      await invalidateInbox()
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const respondMutation = useMutation({
    mutationFn: ({
      interventionId,
      action,
      selectedOption,
      customInput,
    }: {
      interventionId: string
      action: 'reply' | 'terminate'
      selectedOption?: string
      customInput?: string
    }) =>
      respondToIntervention(interventionId, {
        action,
        selectedOption,
        customInput,
      }),
    onSuccess: async (res, vars) => {
      toast.success(res.message)
      setSelectedOptions((prev) => {
        const next = { ...prev }
        delete next[vars.interventionId]
        return next
      })
      setCustomInputs((prev) => {
        const next = { ...prev }
        delete next[vars.interventionId]
        return next
      })
      await invalidateInbox()
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const pendingCount = inboxQuery.data?.pendingCount ?? 0
  const items = inboxQuery.data?.items ?? []

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          void inboxQuery.refetch()
        }
      }}
      open={open}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              aria-label='站内信'
              className='relative size-8'
              data-testid='inbox-popover-trigger'
              size='icon'
              type='button'
              variant='ghost'
            >
              <Bell className='size-4' />
              {pendingCount > 0 && (
                <span
                  className='bg-destructive text-destructive-foreground absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-medium tabular-nums'
                  data-testid='inbox-pending-badge'
                >
                  {pendingCount > 99 ? '99+' : pendingCount}
                </span>
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>站内信</TooltipContent>
      </Tooltip>

      <PopoverContent align='end' className='w-[380px] overflow-hidden p-0'>
        <div className='flex items-center justify-between border-b px-3 py-2.5'>
          <div className='flex items-center gap-2'>
            <span className='text-sm font-medium'>站内信</span>
            {pendingCount > 0 && (
              <Badge className='px-1.5 py-0 text-[10px]' variant='secondary'>
                {pendingCount} 待处理
              </Badge>
            )}
          </div>
          <Button
            aria-label='刷新站内信'
            className='size-7'
            disabled={inboxQuery.isFetching}
            onClick={() => void inboxQuery.refetch()}
            size='icon'
            type='button'
            variant='ghost'
          >
            <RefreshCw
              className={inboxQuery.isFetching ? 'size-3.5 animate-spin' : 'size-3.5'}
            />
          </Button>
        </div>

        <div className='border-b px-3 py-1.5'>
          <Tabs
            onValueChange={(val) => setTab(val as 'pending' | 'all')}
            value={tab}
          >
            <TabsList className='h-7 w-full'>
              <TabsTrigger className='flex-1 text-xs' value='pending'>
                待处理
              </TabsTrigger>
              <TabsTrigger className='flex-1 text-xs' value='all'>
                全部
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <ScrollArea className='[&_[data-slot=scroll-area-viewport]]:max-h-[420px] [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:min-w-0'>
          {inboxQuery.isPending ? (
            <div className='text-muted-foreground flex items-center justify-center gap-2 py-10 text-xs'>
              <Loader2 className='size-4 animate-spin' />
              正在加载站内信…
            </div>
          ) : items.length === 0 ? (
            <div className='text-muted-foreground flex flex-col items-center justify-center gap-1.5 py-10 text-xs'>
              <CheckCircle2 className='size-5 opacity-50' />
              <span>{tab === 'pending' ? '暂无待处理站内信' : '暂无站内信记录'}</span>
            </div>
          ) : (
            <div className='divide-y'>
              {items.map((item) => {
                const meta = STATUS_META[item.status]
                const isEditingRetry = activeRetryId === item.id

                return (
                  <div
                    className='space-y-2 p-3 text-xs'
                    data-testid={`inbox-card-${item.id}`}
                    key={item.id}
                  >
                    <div className='flex items-start justify-between gap-2'>
                      <div className='flex min-w-0 items-start gap-1.5'>
                        <AlertTriangle
                          className={
                            item.kind === 'human_intervention'
                              ? 'mt-0.5 size-3.5 shrink-0 text-amber-600'
                              : 'text-destructive mt-0.5 size-3.5 shrink-0'
                          }
                        />
                        <span className='leading-snug font-medium'>
                          {item.title}
                        </span>
                      </div>
                      <Badge
                        className='shrink-0 px-1.5 py-0 text-[10px]'
                        variant={meta.variant}
                      >
                        {item.kind === 'human_intervention' && item.status === 'sent'
                          ? '待确认'
                          : meta.label}
                      </Badge>
                    </div>

                    <p className='text-muted-foreground leading-relaxed break-words whitespace-pre-line [overflow-wrap:anywhere]'>
                      {item.content}
                    </p>

                    {item.failureReason && (
                      <p className='text-destructive bg-destructive/5 rounded px-2 py-1 text-[11px]'>
                        阻塞/失败原因：{item.failureReason}
                      </p>
                    )}

                    {item.lastError && item.status === 'failed' && (
                      <p className='text-destructive bg-destructive/5 rounded px-2 py-1 text-[11px]'>
                        平台发送失败：{item.lastError}
                      </p>
                    )}

                    <div className='text-muted-foreground flex items-center justify-between text-[11px]'>
                      <span>{formatDateTime(item.createdAt)}</span>
                      <span className='font-mono'>
                        v{item.workflowVersion}
                        {item.notificationId ? ' · 已同步收件箱' : ''}
                      </span>
                    </div>

                    {item.kind === 'human_intervention' &&
                    item.intervention &&
                    item.intervention.status === 'pending' &&
                    (item.status === 'sent' || item.status === 'failed') ? (
                      <div className='bg-muted/40 space-y-2 rounded-md border p-2'>
                        {item.intervention.options.length > 0 && (
                          <div className='flex flex-wrap gap-1.5'>
                            {item.intervention.options.map((opt) => {
                              const isSelected =
                                selectedOptions[item.intervention!.id] ===
                                opt.value
                              return (
                                <Button
                                  className='h-auto max-w-full shrink justify-start py-1.5 text-left leading-snug break-words whitespace-normal [overflow-wrap:anywhere]'
                                  key={opt.value}
                                  onClick={() =>
                                    setSelectedOptions((prev) => ({
                                      ...prev,
                                      [item.intervention!.id]: isSelected
                                        ? ''
                                        : opt.value,
                                    }))
                                  }
                                  size='sm'
                                  type='button'
                                  variant={isSelected ? 'default' : 'outline'}
                                >
                                  {opt.label}
                                </Button>
                              )
                            })}
                          </div>
                        )}
                        {item.intervention.allowCustomInput && (
                          <Textarea
                            onChange={(e) =>
                              setCustomInputs((prev) => ({
                                ...prev,
                                [item.intervention!.id]: e.target.value,
                              }))
                            }
                            placeholder={
                              item.intervention.inputPlaceholder ??
                              '输入补充业务信息或下一步处理指令…'
                            }
                            rows={2}
                            value={customInputs[item.intervention.id] ?? ''}
                          />
                        )}
                        <div className='flex flex-wrap items-center gap-1.5'>
                          <Button
                            disabled={respondMutation.isPending}
                            onClick={() =>
                              respondMutation.mutate({
                                interventionId: item.intervention!.id,
                                action: 'reply',
                                selectedOption:
                                  selectedOptions[item.intervention!.id] ||
                                  undefined,
                                customInput:
                                  customInputs[item.intervention!.id]?.trim() ||
                                  undefined,
                              })
                            }
                            size='sm'
                            type='button'
                          >
                            {respondMutation.isPending && (
                              <Loader2 className='size-3 animate-spin' />
                            )}
                            确认并继续
                          </Button>
                          <Button
                            disabled={respondMutation.isPending}
                            onClick={() =>
                              respondMutation.mutate({
                                interventionId: item.intervention!.id,
                                action: 'terminate',
                              })
                            }
                            size='sm'
                            type='button'
                            variant='ghost'
                          >
                            终止流程
                          </Button>
                          <Button
                            asChild
                            className='ms-auto'
                            size='sm'
                            variant='outline'
                          >
                            <Link
                              onClick={() => setOpen(false)}
                              to='/executions'
                            >
                              <ExternalLink className='size-3' />
                              查看执行
                            </Link>
                          </Button>
                        </div>
                      </div>
                    ) : isEditingRetry ? (
                      <div className='bg-muted/40 space-y-2 rounded-md border p-2'>
                        <Textarea
                          onChange={(e) => setRetryReason(e.target.value)}
                          placeholder='可选：填写解阻或恢复说明（已完成的上游步骤将自动保留）'
                          rows={2}
                          value={retryReason}
                        />
                        <div className='flex items-center justify-end gap-1.5'>
                          <Button
                            onClick={() => {
                              setActiveRetryId(null)
                              setRetryReason('')
                            }}
                            size='sm'
                            type='button'
                            variant='ghost'
                          >
                            取消
                          </Button>
                          <Button
                            disabled={retryMutation.isPending}
                            onClick={() => retryMutation.mutate(item)}
                            size='sm'
                            type='button'
                          >
                            {retryMutation.isPending && (
                              <Loader2 className='size-3 animate-spin' />
                            )}
                            确认从断点继续
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className='flex flex-wrap items-center gap-1.5 pt-0.5'>
                        {item.canRetry && (
                          <Button
                            onClick={() => {
                              setActiveRetryId(item.id)
                              setRetryReason('')
                            }}
                            size='sm'
                            type='button'
                          >
                            <RotateCcw className='size-3' />
                            从断点继续
                          </Button>
                        )}
                        {item.status === 'uncertain' && (
                          <Button
                            disabled={reconcileMutation.isPending}
                            onClick={() => reconcileMutation.mutate(item)}
                            size='sm'
                            type='button'
                            variant='outline'
                          >
                            核对状态
                          </Button>
                        )}
                        <Button asChild size='sm' variant='outline'>
                          <Link
                            onClick={() => setOpen(false)}
                            to='/executions'
                          >
                            <ExternalLink className='size-3' />
                            查看执行
                          </Link>
                        </Button>
                        {item.canDismiss && (
                          <Button
                            className='ms-auto'
                            disabled={dismissMutation.isPending}
                            onClick={() => dismissMutation.mutate(item.id)}
                            size='sm'
                            type='button'
                            variant='ghost'
                          >
                            <X className='size-3' />
                            关闭
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}
