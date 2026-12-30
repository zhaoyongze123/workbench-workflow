import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestBackgroundAccess } from '@basilos-ai/workbench-sdk/client'
import { Clock, KeyRound, Loader2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { InfoTooltip } from '@/components/info-tooltip'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ApiError, apiRequest } from '@/lib/api-client'
import { presentApiError } from '@/lib/error-presenter'

interface WorkflowDelegationView {
  id: string
  workflowId: string
  requestId: string
  status: string
  requestedScopes: string[]
  grantedScopes: string[]
  description: string
  expiresAt: string | null
  lastError: string | null
  updatedAt: string
}

interface DelegationPermissionApp {
  appCode: string
  appName: string
  scopes: Array<{ code: string; name: string }>
}

interface DelegationRequestResponse {
  requestId: string
  requestExpiresAt: string | null
  maxDays: number | null
  availableDurations: number[]
  permissionMode: 'current' | 'scoped'
  permissions: DelegationPermissionApp[]
  canApproveInline: boolean
  workbenchOrigin: string | null
  delegation: WorkflowDelegationView
}

interface DelegationStatusResponse {
  delegation: WorkflowDelegationView | null
  workbenchOrigin: string | null
}

const POLL_INTERVAL_MS = 2500
const MAX_POLL_ATTEMPTS = 48

function pickDefaultDuration(durations: number[]): number {
  if (durations.includes(90)) return 90
  if (durations.length > 0) return durations[durations.length - 1]
  return 90
}

/**
 * CAP-04 工作流离线后台执行授权配置区：
 * 支持动态权限申请、应用内 90 秒倒计时确认（approveOfflineDelegation）与宿主弹窗回退。
 */
export function WorkflowDelegationSection({
  workflowId,
}: {
  workflowId: string
}) {
  const queryClient = useQueryClient()
  const [pollingRequestId, setPollingRequestId] = useState<string | null>(null)
  const [pollCount, setPollCount] = useState(0)
  const [pendingRequest, setPendingRequest] =
    useState<DelegationRequestResponse | null>(null)
  const [selectedDays, setSelectedDays] = useState<number>(90)
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0)

  const statusQuery = useQuery({
    queryKey: ['workflow-delegation', workflowId],
    queryFn: () =>
      apiRequest<DelegationStatusResponse>(
        `/api/workflows/${encodeURIComponent(workflowId)}/delegation`
      ),
    retry: false,
    staleTime: 15_000,
  })

  const delegation = statusQuery.data?.delegation ?? null
  const workbenchOrigin = statusQuery.data?.workbenchOrigin ?? null

  useEffect(() => {
    if (!pendingRequest?.requestExpiresAt) {
      setRemainingSeconds(pendingRequest ? 90 : 0)
      return
    }
    const expiresAtMs = Date.parse(pendingRequest.requestExpiresAt)
    const update = () => {
      const left = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
      setRemainingSeconds(left)
    }
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [pendingRequest])

  useEffect(() => {
    if (!pollingRequestId) return
    const timer = window.setTimeout(() => {
      if (pollCount >= MAX_POLL_ATTEMPTS) {
        setPollingRequestId(null)
        toast.info('等待授权确认超时，如已完成确认请刷新查看状态')
        return
      }
      void apiRequest<{ delegation: WorkflowDelegationView }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/delegation/poll`,
        {
          method: 'POST',
          body: JSON.stringify({ requestId: pollingRequestId }),
        }
      )
        .then((res) => {
          if (res.delegation.status === 'pending') {
            setPollCount((c) => c + 1)
            return
          }
          setPollingRequestId(null)
          void queryClient.invalidateQueries({
            queryKey: ['workflow-delegation', workflowId],
          })
          if (res.delegation.status === 'approved') {
            toast.success('已完成后台执行授权')
          } else {
            toast.info('本次授权申请未生效')
          }
        })
        .catch((err) => {
          setPollingRequestId(null)
          toast.error(presentApiError(err).message)
        })
    }, POLL_INTERVAL_MS)

    return () => window.clearTimeout(timer)
  }, [pollCount, pollingRequestId, queryClient, workflowId])

  const fallbackToHostModal = (requestId: string, origin: string | null) => {
    if (!origin) {
      toast.warning('未配置 Workbench 平台地址，无法发起宿主页授权弹窗')
      return
    }
    if (typeof window !== 'undefined' && window.parent === window) {
      toast.info('请在 Workbench 托管工作台窗口内点击授权以打开确认弹窗')
      return
    }
    try {
      requestBackgroundAccess(requestId, origin)
      setPendingRequest(null)
      setPollCount(0)
      setPollingRequestId(requestId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起后台授权弹窗失败')
    }
  }

  const requestMutation = useMutation({
    mutationFn: () =>
      apiRequest<DelegationRequestResponse>(
        `/api/workflows/${encodeURIComponent(workflowId)}/delegation/request`,
        {
          method: 'POST',
          body: JSON.stringify({ expiresInDays: 90 }),
        }
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ['workflow-delegation', workflowId],
      })
      const durations =
        res.availableDurations?.length > 0
          ? res.availableDurations
          : [7, 30, 90, 180]
      setSelectedDays(pickDefaultDuration(durations))
      setPendingRequest(res)
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const approveMutation = useMutation({
    mutationFn: (input: { requestId: string; expiresInDays: number }) =>
      apiRequest<{ delegation: WorkflowDelegationView }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/delegation/approve`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        }
      ),
    onSuccess: () => {
      setPendingRequest(null)
      toast.success('已完成后台执行授权')
      void queryClient.invalidateQueries({
        queryKey: ['workflow-delegation', workflowId],
      })
    },
    onError: (err) => {
      if (
        err instanceof ApiError &&
        err.code === 'DELEGATION_INLINE_APPROVE_UNAVAILABLE' &&
        pendingRequest
      ) {
        fallbackToHostModal(
          pendingRequest.requestId,
          pendingRequest.workbenchOrigin ?? workbenchOrigin
        )
        return
      }
      toast.error(presentApiError(err).message)
    },
  })

  const revokeMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ revoked: boolean }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/delegation`,
        { method: 'DELETE' }
      ),
    onSuccess: () => {
      toast.success('已撤销后台执行授权')
      void queryClient.invalidateQueries({
        queryKey: ['workflow-delegation', workflowId],
      })
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const isApproved = delegation?.status === 'approved'
  const isInvalidOrExpired =
    delegation?.status === 'invalid' || delegation?.status === 'expired'
  const requestExpired = Boolean(pendingRequest && remainingSeconds <= 0)
  const durations =
    pendingRequest && pendingRequest.availableDurations.length > 0
      ? pendingRequest.availableDurations
      : [7, 30, 90, 180]

  const handleConfirmClick = () => {
    if (!pendingRequest || requestExpired) return
    if (pendingRequest.canApproveInline) {
      approveMutation.mutate({
        requestId: pendingRequest.requestId,
        expiresInDays: selectedDays,
      })
      return
    }
    fallbackToHostModal(
      pendingRequest.requestId,
      pendingRequest.workbenchOrigin ?? workbenchOrigin
    )
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5'>
          <KeyRound className='size-3.5 text-muted-foreground' />
          <span className='text-xs font-medium'>后台执行授权</span>
          <InfoTooltip content='定时调度或 Webhook 触发时，以您的 Workbench 委托身份在后台调用 Agent，可随时在个人安全设置或此处撤销。' />
        </div>
        {isApproved ? (
          <Badge
            className='border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
            variant='outline'
          >
            <ShieldCheck className='mr-1 size-3' />
            已授权
          </Badge>
        ) : isInvalidOrExpired ? (
          <Badge
            className='border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
            variant='outline'
          >
            <ShieldAlert className='mr-1 size-3' />
            {delegation?.status === 'expired' ? '已过期' : '已失效'}
          </Badge>
        ) : (
          <Badge variant='secondary'>未授权</Badge>
        )}
      </div>

      {isApproved && delegation?.expiresAt && (
        <p className='text-[11px] text-muted-foreground'>
          有效期至 {new Date(delegation.expiresAt).toLocaleDateString('zh-CN')}
        </p>
      )}

      {isInvalidOrExpired && delegation?.lastError && (
        <p className='text-[11px] text-amber-600 dark:text-amber-400'>
          {delegation.lastError}
        </p>
      )}

      <div className='flex flex-wrap items-center gap-2'>
        <Button
          disabled={
            requestMutation.isPending ||
            Boolean(pollingRequestId) ||
            !workbenchOrigin
          }
          onClick={() => requestMutation.mutate()}
          size='sm'
          type='button'
          variant={isApproved ? 'outline' : 'default'}
        >
          {(requestMutation.isPending || pollingRequestId) && (
            <Loader2 className='size-3.5 animate-spin' />
          )}
          {pollingRequestId
            ? '等待确认…'
            : isApproved
              ? '重新授权'
              : '申请后台授权'}
        </Button>

        {isApproved && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                disabled={revokeMutation.isPending}
                size='sm'
                type='button'
                variant='ghost'
              >
                <Trash2 className='size-3.5 text-destructive' />
                撤销
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>确认撤销后台执行授权？</AlertDialogTitle>
                <AlertDialogDescription>
                  撤销后，该工作流的定时任务与 Webhook 将无法以您的委托身份调用需要个人授权的 Agent。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={() => revokeMutation.mutate()}>
                  确认撤销
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>

      {!workbenchOrigin && !statusQuery.isPending && (
        <p className='text-[11px] text-muted-foreground'>
          未连接 Workbench 平台环境，暂不可发起授权
        </p>
      )}

      <Dialog
        onOpenChange={(open) => {
          if (!open && !approveMutation.isPending) {
            setPendingRequest(null)
          }
        }}
        open={Boolean(pendingRequest)}
      >
        <DialogContent className='max-w-lg'>
          <DialogHeader>
            <DialogTitle>确认后台执行授权</DialogTitle>
            <DialogDescription>
              {pendingRequest?.delegation.description || '允许该工作流在后台以您的身份运行'}
            </DialogDescription>
          </DialogHeader>

          <div className='space-y-3 text-xs'>
            <div className='flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2'>
              <span className='inline-flex items-center gap-1.5 text-muted-foreground'>
                <Clock className='size-3.5' />
                {requestExpired
                  ? '本次授权申请已过期（90 秒超时），请重新申请'
                  : `请在 ${remainingSeconds} 秒内确认`}
              </span>
              <Badge variant={requestExpired ? 'destructive' : 'secondary'}>
                {pendingRequest?.permissionMode === 'current' ? '动态权限' : '限定权限'}
              </Badge>
            </div>

            {pendingRequest?.permissionMode === 'current' && (
              <p className='text-[11px] leading-relaxed text-muted-foreground'>
                授权期间应用新增权限会自动生效；以下为当前权限摘要，实际执行仍受您的个人权限与在线规则限制。
              </p>
            )}

            {pendingRequest && pendingRequest.permissions.length > 0 && (
              <div className='max-h-52 space-y-2 overflow-y-auto rounded-md border p-2.5'>
                {pendingRequest.permissions.map((app) => (
                  <div key={app.appCode} className='space-y-1'>
                    <p className='font-medium'>{app.appName || app.appCode}</p>
                    <div className='flex flex-wrap gap-1'>
                      {app.scopes.map((scope) => (
                        <Badge
                          key={`${app.appCode}:${scope.code}`}
                          className='px-1.5 py-0 text-[10px]'
                          variant='outline'
                        >
                          {scope.name || scope.code}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className='flex items-center justify-between gap-3'>
              <span className='text-muted-foreground'>授权有效期</span>
              <Select
                onValueChange={(value) => setSelectedDays(Number(value))}
                value={String(selectedDays)}
              >
                <SelectTrigger className='h-8 w-36 text-xs'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {durations.map((days) => (
                    <SelectItem key={days} value={String(days)}>
                      {days} 天
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button
              disabled={approveMutation.isPending}
              onClick={() => setPendingRequest(null)}
              type='button'
              variant='ghost'
            >
              取消
            </Button>
            {requestExpired ? (
              <Button
                disabled={requestMutation.isPending}
                onClick={() => requestMutation.mutate()}
                type='button'
              >
                {requestMutation.isPending && (
                  <Loader2 className='size-3.5 animate-spin' />
                )}
                重新申请
              </Button>
            ) : (
              <Button
                disabled={approveMutation.isPending}
                onClick={handleConfirmClick}
                type='button'
              >
                {approveMutation.isPending && (
                  <Loader2 className='size-3.5 animate-spin' />
                )}
                同意并授权
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
