import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestBackgroundAccess } from '@basilos-ai/workbench-sdk/client'
import { KeyRound, Loader2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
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
import { apiRequest } from '@/lib/api-client'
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

interface DelegationStatusResponse {
  delegation: WorkflowDelegationView | null
  workbenchOrigin: string | null
}

const POLL_INTERVAL_MS = 2500
const MAX_POLL_ATTEMPTS = 48

/**
 * CAP-04 工作流离线后台执行授权配置区：
 * 支持定时触发与 Webhook 场景下以创建人委托身份在后台调用 Workbench Agent。
 */
export function WorkflowDelegationSection({
  workflowId,
}: {
  workflowId: string
}) {
  const queryClient = useQueryClient()
  const [pollingRequestId, setPollingRequestId] = useState<string | null>(null)
  const [pollCount, setPollCount] = useState(0)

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

  const requestMutation = useMutation({
    mutationFn: () =>
      apiRequest<{
        requestId: string
        workbenchOrigin: string | null
        delegation: WorkflowDelegationView
      }>(`/api/workflows/${encodeURIComponent(workflowId)}/delegation/request`, {
        method: 'POST',
        body: JSON.stringify({ expiresInDays: 90 }),
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ['workflow-delegation', workflowId],
      })
      const origin = res.workbenchOrigin ?? workbenchOrigin
      if (!origin) {
        toast.warning('未配置 Workbench 平台地址，无法发起宿主页授权弹窗')
        return
      }
      try {
        if (typeof window !== 'undefined' && window.parent === window) {
          toast.info('请在 Workbench 托管工作台窗口内点击授权以打开确认弹窗')
          return
        }
        requestBackgroundAccess(res.requestId, origin)
        setPollCount(0)
        setPollingRequestId(res.requestId)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '发起后台授权弹窗失败')
      }
    },
    onError: (err) => {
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
    </div>
  )
}
