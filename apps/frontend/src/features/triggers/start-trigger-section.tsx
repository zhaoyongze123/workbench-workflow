import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { SchemaField } from '@workbench-workflow/contracts'
import {
  ChevronDown,
  Copy,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { InfoTooltip } from '@/components/info-tooltip'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import {
  formatDateTime,
  formatRelativeTime,
} from '@/features/operations/run-status'
import * as opsApi from '@/features/operations/api'
import {
  describeSchedule,
  describeTriggerInputs,
  readableTriggerReason,
  triggerTypeLabel,
} from './trigger-config'
import { TriggerFireDialog } from './trigger-fire-dialog'
import { TriggerFormDialog } from './trigger-form-dialog'

interface StartTriggerSectionProps {
  workflowId: string
  workflowName: string
  workflowEnabled: boolean
  publishedVersion: number | null
  startSchema: SchemaField[]
}

/**
 * 开始节点上的触发方式配置区：
 * 触发器是工作流的配置而不是独立资产，创建/编辑/启停/触发/查看记录都在这里完成。
 */
export function StartTriggerSection({
  workflowId,
  workflowName,
  workflowEnabled,
  publishedVersion,
  startSchema,
}: StartTriggerSectionProps) {
  const [triggers, setTriggers] = useState<opsApi.TriggerView[]>([])
  const [records, setRecords] = useState<opsApi.TriggerRecordView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<opsApi.TriggerView | null>(null)
  const [fireTarget, setFireTarget] = useState<opsApi.TriggerView | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<opsApi.TriggerView | null>(
    null
  )

  const load = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true)
      try {
        const [triggerList, recordList] = await Promise.all([
          opsApi.listTriggers(workflowId),
          opsApi.listTriggerRecords({ workflowId, limit: 20 }),
        ])
        setTriggers(triggerList)
        setRecords(recordList)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [workflowId]
  )

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const latestRecordByTrigger = useMemo(() => {
    const map = new Map<string, opsApi.TriggerRecordView>()
    for (const record of records) {
      if (record.triggerId && !map.has(record.triggerId)) {
        map.set(record.triggerId, record)
      }
    }
    return map
  }, [records])

  useEffect(() => {
    if (!records.some(({status}) => status === 'pending' || status === 'unknown')) return
    const timer = window.setInterval(() => void load(false), 15000)
    return () => window.clearInterval(timer)
  }, [records, load])

  const canCreate = publishedVersion !== null && workflowEnabled

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(`${label}已复制`))
      .catch(() => toast.error('复制失败'))
  }

  const toggleTrigger = async (trigger: opsApi.TriggerView) => {
    try {
      await opsApi.setTriggerEnabled(trigger.id, !trigger.enabled)
      toast.success(trigger.enabled ? '触发器已停用' : '触发器已启用')
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const removeTrigger = async (trigger: opsApi.TriggerView) => {
    try {
      await opsApi.deleteTrigger(trigger.id)
      toast.success('触发器已删除')
      setDeleteTarget(null)
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      className='flex flex-col gap-3'
      data-testid='workflow-trigger-section'
    >
      <div className='flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5'>
          <h3 className='text-xs font-medium'>触发方式</h3>
          <InfoTooltip content='支持配置定时调度、Webhook 外部调用或手动触发，自动启动正式运行。' />
        </div>
        <div className='flex shrink-0 items-center gap-1'>
          <Button
            aria-label='刷新触发方式'
            className='size-7'
            disabled={loading}
            onClick={() => void load()}
            size='icon'
            variant='ghost'
          >
            {loading ? <Spinner /> : <RefreshCw className='size-3.5' />}
          </Button>
          <Button
            aria-label='添加触发方式'
            className='h-7 px-2 text-xs'
            disabled={!canCreate}
            onClick={() => {
              setEditing(null)
              setFormOpen(true)
            }}
            size='sm'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加
          </Button>
        </div>
      </div>

      {!canCreate && (
        <p className='text-xs text-muted-foreground'>
          {publishedVersion === null
            ? '发布流程后，可在此添加定时、Webhook 或手动触发方式。'
            : '当前工作流已停用，启用后可添加或接收触发请求。'}
        </p>
      )}

      {error && (
        <Alert variant='destructive'>
          <AlertTitle>加载触发方式失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && triggers.length === 0 ? (
        <div className='flex flex-col gap-2'>
          <Skeleton className='h-20 w-full' />
          <Skeleton className='h-20 w-full' />
        </div>
      ) : triggers.length === 0 ? (
        <Empty className='border border-dashed p-4 md:p-4'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <Zap />
            </EmptyMedia>
            <EmptyTitle>尚未配置触发方式</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className='flex flex-col gap-2'>
          {triggers.map((trigger) => {
            const latest = latestRecordByTrigger.get(trigger.id)
            return (
              <div
                className='flex flex-col gap-2 rounded-md border p-3'
                data-testid='workflow-trigger-item'
                key={trigger.id}
              >
                <div className='flex items-start justify-between gap-2'>
                  <div className='flex min-w-0 flex-col gap-1'>
                    <div className='flex flex-wrap items-center gap-1.5'>
                      <span className='truncate text-sm font-medium'>
                        {trigger.name}
                      </span>
                      <Badge
                        variant={trigger.enabled ? 'default' : 'secondary'}
                      >
                        {trigger.enabled ? '已启用' : '已停用'}
                      </Badge>
                    </div>
                    <div className='flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground'>
                      <Badge variant='outline'>
                        {triggerTypeLabel(trigger.type)}
                      </Badge>
                      {trigger.type === 'schedule' ? (
                        <span>
                          {describeSchedule(
                            String(trigger.config.cronExpression ?? ''),
                            String(trigger.config.zoneId ?? 'UTC')
                          )}
                        </span>
                      ) : trigger.type === 'webhook' ? (
                        <span className='font-mono break-all'>
                          POST /api/webhooks/{trigger.id}
                        </span>
                      ) : trigger.type === 'event' ? (
                        <span className='font-mono break-all'>
                          {String(trigger.config.sourceApp ?? '')}/{String(trigger.config.eventKey ?? '')}@{String(trigger.config.version ?? 1)}
                        </span>
                      ) : (
                        <span>点击“触发一次”启动</span>
                      )}
                    </div>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-label={`${trigger.name} 更多操作`}
                        size='icon'
                        variant='ghost'
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end'>
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          onSelect={() => {
                            setEditing(trigger)
                            setFormOpen(true)
                          }}
                        >
                          <Pencil />
                          编辑
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void toggleTrigger(trigger)}
                        >
                          <Power />
                          {trigger.enabled ? '停用' : '启用'}
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          onSelect={() => setDeleteTarget(trigger)}
                          variant='destructive'
                        >
                          <Trash2 />
                          删除
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                {latest && (
                  <div className='flex flex-wrap items-center gap-1.5 text-xs'>
                    <span className='text-muted-foreground'>最近触发：</span>
                    <Badge
                      variant={
                        latest.status === 'rejected' ? 'destructive' : 'secondary'
                      }
                    >
                      {triggerStatusLabel[latest.status]}
                    </Badge>
                    <span className='text-muted-foreground'>
                      {formatRelativeTime(latest.createdAt)}
                    </span>
                    {latest.runId ? (
                      <Link
                        className='text-primary hover:underline'
                        search={{ runId: latest.runId }}
                        to='/executions'
                      >
                        查看运行
                      </Link>
                    ) : latest.reason ? (
                      <span className={latest.status === 'rejected' ? 'text-destructive' : 'text-muted-foreground'}>
                        {readableTriggerReason(latest.reason)}
                      </span>
                    ) : null}
                  </div>
                )}

                <div className='flex flex-wrap items-center gap-1.5'>
                  <Button
                    disabled={!canCreate || !trigger.enabled}
                    onClick={() => setFireTarget(trigger)}
                    size='sm'
                    variant='outline'
                  >
                    <Play data-icon='inline-start' />
                    触发一次
                  </Button>
                  {trigger.type === 'webhook' && (
                    <Button
                      onClick={() =>
                        copyText(
                          `${window.location.origin}/api/webhooks/${trigger.id}`,
                          'Webhook 地址'
                        )
                      }
                      size='sm'
                      variant='ghost'
                    >
                      <Copy data-icon='inline-start' />
                      复制地址
                    </Button>
                  )}
                  <Collapsible>
                    <CollapsibleTrigger asChild>
                      <Button
                        className='h-auto px-0'
                        size='sm'
                        variant='link'
                      >
                        <ChevronDown data-icon='inline-start' />
                        输入设置
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <ul className='mt-1 flex flex-col gap-1 text-xs text-muted-foreground'>
                        {describeTriggerInputs(trigger).map((line, index) => (
                          <li key={`${line}-${index}`}>{line}</li>
                        ))}
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {records.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button className='h-auto w-fit px-0' size='sm' variant='link'>
              <ChevronDown data-icon='inline-start' />
              最近触发记录（{records.length}）
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className='mt-1 flex flex-col gap-2 rounded-md border p-2 text-xs'>
              {records.slice(0, 10).map((record) => (
                <div className='flex flex-col gap-0.5' key={record.id}>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    <Badge
                      variant={
                        record.status === 'rejected' ? 'destructive' : 'secondary'
                      }
                    >
                      {triggerStatusLabel[record.status]}
                    </Badge>
                    <span className='text-muted-foreground'>
                      {record.triggerName ?? '—'} ·{' '}
                      {formatDateTime(record.createdAt)}
                    </span>
                    {record.runId && (
                      <Link
                        className='text-primary hover:underline'
                        search={{ runId: record.runId }}
                        to='/executions'
                      >
                        查看运行
                      </Link>
                    )}
                  </div>
                  {record.reason && record.status !== 'accepted' && (
                    <span className={record.status === 'rejected' ? 'text-destructive' : 'text-muted-foreground'}>
                      {record.status === 'unknown' ? record.reason : readableTriggerReason(record.reason)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      {formOpen && (
        <TriggerFormDialog
          editing={editing}
          key={editing?.id ?? 'new'}
          onOpenChange={(open) => {
            setFormOpen(open)
            if (!open) setEditing(null)
          }}
          onSaved={() => load(false)}
          startSchema={startSchema}
          workflowId={workflowId}
          workflowName={workflowName}
        />
      )}

      {fireTarget && (
        <TriggerFireDialog
          onOpenChange={(open) => {
            if (!open) setFireTarget(null)
          }}
          onTriggered={() => load(false)}
          trigger={fireTarget}
        />
      )}

      <ConfirmDialog
        confirmLabel='删除触发器'
        description='删除后该触发器将不再接受手动、Webhook 或定时触发；历史触发记录会保留。'
        onConfirm={async () => {
          if (deleteTarget) await removeTrigger(deleteTarget)
        }}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        open={deleteTarget !== null}
        title={`确认删除触发器「${deleteTarget?.name ?? ''}」？`}
      />
    </div>
  )
}

const triggerStatusLabel = {
  accepted: '已受理',
  rejected: '已拒绝',
  pending: '受理中',
  unknown: '结果待核对',
} as const
