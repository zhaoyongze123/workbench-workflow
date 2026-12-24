import { useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  Boxes,
  CheckCircle2,
  Copy,
  FileDown,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Share2,
  ShieldAlert,
} from 'lucide-react'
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Main } from '@/components/layout/main'
import * as opsApi from '@/features/operations/api'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import {
  invalidateWorkflowData,
  queryKeys,
  useCapabilitiesQuery,
  useSharesQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import { formatDateTime } from '@/features/operations/run-status'

const CAPABILITY_KEY_PATTERN = /^[a-z][a-z0-9-_]{1,119}$/

function capabilityKeyError(value: string): string | null {
  const key = value.trim()
  if (!key) return '请填写调用标识'
  if (!CAPABILITY_KEY_PATTERN.test(key)) {
    return '需以小写字母开头，仅包含小写字母、数字、-、_，至少 2 位'
  }
  return null
}

function shortToken(token: string): string {
  if (token.length <= 12) return token
  return `${token.slice(0, 6)}…${token.slice(-4)}`
}

function sampleValue(type: string): unknown {
  switch (type) {
    case 'number':
      return 1
    case 'boolean':
      return true
    case 'array':
      return []
    case 'object':
      return {}
    case 'datetime':
      return '2026-01-01T09:00'
    case 'file':
      return 'https://example.com/file.pdf'
    default:
      return '示例文本'
  }
}

function buildInvokeExample(capability: opsApi.CapabilityView) {
  const url = `${window.location.origin}/api/open/capabilities/${capability.key}/invoke`
  const input: Record<string, unknown> = {}
  for (const field of capability.manifest.inputSchema) {
    input[field.name] = sampleValue(field.type)
  }
  const body = JSON.stringify({ input }, null, 2)
  const compactBody = JSON.stringify({ input })
  const curl = `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${compactBody}'`
  return { url, body, curl }
}

/** 能力开放与分享：TanStack Query 驱动的外部能力接口与分享快照管理 */
export function CapabilitiesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<'capabilities' | 'shares'>('capabilities')

  const workflowsQuery = useWorkflowsQuery()
  const capabilitiesQuery = useCapabilitiesQuery()
  const sharesQuery = useSharesQuery()

  const workflows = workflowsQuery.data ?? []
  const capabilities = capabilitiesQuery.data ?? []
  const shares = sharesQuery.data ?? []

  const [compatibilities, setCompatibilities] = useState<
    Record<string, opsApi.CapabilityCompatibilityView>
  >({})
  const [compatReady, setCompatReady] = useState(false)

  const [capDialogOpen, setCapDialogOpen] = useState(false)
  const [capWorkflowId, setCapWorkflowId] = useState('')
  const [capKey, setCapKey] = useState('')
  const [capName, setCapName] = useState('')
  const [capKeyError, setCapKeyError] = useState<string | null>(null)
  const [capFormError, setCapFormError] = useState<string | null>(null)
  const [savingCap, setSavingCap] = useState(false)

  const [shareDialogOpen, setShareDialogOpen] = useState(false)
  const [shareWorkflowId, setShareWorkflowId] = useState('')
  const [shareName, setShareName] = useState('')
  const [shareError, setShareError] = useState<string | null>(null)
  const [savingShare, setSavingShare] = useState(false)

  const [importOpen, setImportOpen] = useState(false)
  const [importToken, setImportToken] = useState('')
  const [importName, setImportName] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<Awaited<
    ReturnType<typeof opsApi.importShare>
  > | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<opsApi.ShareView | null>(
    null
  )
  const [invokeTarget, setInvokeTarget] =
    useState<opsApi.CapabilityView | null>(null)

  const capabilityIdsKey = capabilities
    .map((item) => `${item.id}:${item.version}`)
    .join(',')

  useEffect(() => {
    if (capabilities.length === 0) return
    let cancelled = false
    void Promise.all(
      capabilities.map(async (capability) => {
        try {
          const compatibility = await opsApi.getCapabilityCompatibility(
            capability.id
          )
          return [capability.id, compatibility] as const
        } catch {
          return null
        }
      })
    ).then((rows) => {
      if (cancelled) return
      const next: Record<string, opsApi.CapabilityCompatibilityView> = {}
      for (const row of rows) {
        if (row) next[row[0]] = row[1]
      }
      setCompatibilities(next)
      setCompatReady(true)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capabilityIdsKey])

  const publishedWorkflows = workflows.filter(
    (workflow) => workflow.publishedVersion !== null
  )
  const loading =
    workflowsQuery.isLoading ||
    capabilitiesQuery.isLoading ||
    sharesQuery.isLoading
  const refreshing =
    workflowsQuery.isFetching ||
    capabilitiesQuery.isFetching ||
    sharesQuery.isFetching
  const queryError =
    capabilitiesQuery.error ?? sharesQuery.error ?? workflowsQuery.error

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
      queryClient.invalidateQueries({ queryKey: queryKeys.shares }),
      invalidateWorkflowData(queryClient),
    ])
  }

  const openCapabilityDialog = () => {
    setCapWorkflowId(publishedWorkflows[0]?.id ?? '')
    setCapKey('')
    setCapName('')
    setCapKeyError(null)
    setCapFormError(null)
    setCapDialogOpen(true)
  }

  const submitCapability = async () => {
    if (!capWorkflowId) {
      setCapFormError('请选择已发布的工作流')
      return
    }
    const keyError = capabilityKeyError(capKey)
    setCapKeyError(keyError)
    if (keyError) return
    setSavingCap(true)
    setCapFormError(null)
    try {
      await opsApi.openCapability(capWorkflowId, {
        key: capKey.trim(),
        ...(capName.trim() ? { name: capName.trim() } : {}),
      })
      toast.success('能力已开放，可复制调用地址供其他系统使用')
      setCapDialogOpen(false)
      await refreshAll()
    } catch (err) {
      setCapFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingCap(false)
    }
  }

  const toggleCapability = async (capability: opsApi.CapabilityView) => {
    try {
      await opsApi.setCapabilityEnabled(capability.id, !capability.enabled)
      toast.success(capability.enabled ? '能力已关闭' : '能力已重新开放')
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const upgrade = async (capability: opsApi.CapabilityView) => {
    try {
      const updated = await opsApi.upgradeCapability(capability.id)
      toast.success(`能力已升级到 v${updated.version}`)
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const openShareDialog = () => {
    setShareWorkflowId(publishedWorkflows[0]?.id ?? '')
    setShareName('')
    setShareError(null)
    setShareDialogOpen(true)
  }

  const submitShare = async () => {
    if (!shareWorkflowId) {
      setShareError('请选择已发布的工作流')
      return
    }
    setSavingShare(true)
    setShareError(null)
    try {
      await opsApi.createShare(shareWorkflowId, {
        ...(shareName.trim() ? { name: shareName.trim() } : {}),
      })
      toast.success('分享快照已创建，复制分享口令即可迁移')
      setShareDialogOpen(false)
      await refreshAll()
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingShare(false)
    }
  }

  const revokeShare = async (share: opsApi.ShareView) => {
    try {
      await opsApi.revokeShare(share.id)
      toast.success('分享已撤销')
      setRevokeTarget(null)
      await refreshAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const submitImport = async () => {
    if (!importToken.trim()) {
      setImportError('请粘贴分享口令')
      return
    }
    setImporting(true)
    setImportError(null)
    try {
      const result = await opsApi.importShare(importToken.trim(), {
        ...(importName.trim() ? { name: importName.trim() } : {}),
      })
      setImportResult(result)
      toast.success(
        `导入成功：${result.workflow.name}（触发器 ${result.triggers.length} 个，默认停用）`
      )
      await refreshAll()
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(`${label}已复制`))
      .catch(() => toast.error('复制失败'))
  }

  const renderCapabilityActions = (capability: opsApi.CapabilityView) => {
    const compat = compatibilities[capability.id]
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`${capability.key} 更多操作`}
            size='icon'
            variant='ghost'
          >
            <MoreHorizontal className='size-4' />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => setInvokeTarget(capability)}>
              查看调用方式
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                copyText(
                  `${window.location.origin}/api/open/capabilities/${capability.key}/invoke`,
                  '调用地址'
                )
              }
            >
              <Copy />
              复制调用地址
            </DropdownMenuItem>
            {compat?.needsUpgrade && compat.compatible && (
              <DropdownMenuItem onSelect={() => void upgrade(capability)}>
                升级到 v{compat.currentVersion}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => void toggleCapability(capability)}>
              {capability.enabled ? '关闭能力' : '重新开放'}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const renderCompatibility = (capability: opsApi.CapabilityView) => {
    const compat = compatibilities[capability.id]
    if (!compat) {
      return (
        <span className='text-xs text-muted-foreground'>
          {compatReady ? '无法检查' : '检查中…'}
        </span>
      )
    }
    if (compat.compatible && !compat.needsUpgrade) {
      return (
        <span className='inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400'>
          <CheckCircle2 className='size-3.5' />
          与当前发布版本一致
        </span>
      )
    }
    if (compat.compatible && compat.needsUpgrade) {
      return (
        <div className='flex flex-col gap-0.5 text-xs tabular-nums'>
          <span className='inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400'>
            <CheckCircle2 className='size-3.5' />
            可升级至 v{compat.currentVersion}
          </span>
          <span className='text-muted-foreground'>
            当前开放 v{compat.capabilityVersion}
          </span>
        </div>
      )
    }
    return (
      <div className='flex flex-col gap-1 text-xs'>
        <span className='inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400'>
          <ShieldAlert className='size-3.5' />
          与当前发布版本不兼容
        </span>
        {compat.differences.length > 0 && (
          <ul className='flex list-disc flex-col gap-0.5 pl-4 text-destructive'>
            {compat.differences.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>
          能力开放与分享
        </h1>
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            disabled={refreshing}
            onClick={() => void refreshAll()}
            size='sm'
            variant='outline'
          >
            {refreshing ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
          <Button
            onClick={() => {
              setImportToken('')
              setImportName('')
              setImportError(null)
              setImportResult(null)
              setImportOpen(true)
            }}
            size='sm'
            variant='outline'
          >
            <FileDown data-icon='inline-start' />
            导入分享
          </Button>
          {tab === 'capabilities' ? (
            <Button
              disabled={publishedWorkflows.length === 0}
              onClick={openCapabilityDialog}
              size='sm'
            >
              <Plus data-icon='inline-start' />
              开放能力
            </Button>
          ) : (
            <Button
              disabled={publishedWorkflows.length === 0}
              onClick={openShareDialog}
              size='sm'
            >
              <Plus data-icon='inline-start' />
              创建分享
            </Button>
          )}
        </div>
      </div>

      {publishedWorkflows.length === 0 && !loading && (
        <Alert className='mb-4'>
          <AlertTitle>需要先发布工作流</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              仅已发布版本可对外开放调用或创建分享快照，请先前往流程中心发布工作流。
            </span>
            <Button size='sm' variant='outline' asChild>
              <Link to='/workflows'>前往流程中心</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {queryError && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载能力与分享失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {queryError instanceof Error
                ? queryError.message
                : String(queryError)}
            </span>
            <Button
              onClick={() => void refreshAll()}
              size='sm'
              variant='outline'
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && capabilities.length === 0 && shares.length === 0 ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-10 w-64' />
          <Skeleton className='h-44 w-full rounded-xl' />
        </div>
      ) : (
        <Tabs
          onValueChange={(value) => {
            if (value === 'capabilities' || value === 'shares') setTab(value)
          }}
          value={tab}
        >
          <TabsList className='mb-4'>
            <TabsTrigger className='tabular-nums' value='capabilities'>
              对外调用 ({capabilities.length})
            </TabsTrigger>
            <TabsTrigger className='tabular-nums' value='shares'>
              分享与导入 ({shares.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value='capabilities'>
            <Card>
              <CardHeader className='pb-3'>
                <CardTitle className='text-base'>对外调用能力</CardTitle>
                <CardDescription className='text-xs'>
                  开放后，外部系统可通过 HTTP
                  接口异步启动该工作流，运行时固定使用开放时绑定的发布版本。
                </CardDescription>
              </CardHeader>
              <CardContent>
                {capabilities.length === 0 ? (
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant='icon'>
                        <Boxes />
                      </EmptyMedia>
                      <EmptyTitle>暂无对外调用能力</EmptyTitle>
                      <EmptyDescription>
                        选择已发布的工作流并设置调用标识，即可生成外部 HTTP
                        调用入口。
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button
                        disabled={publishedWorkflows.length === 0}
                        onClick={openCapabilityDialog}
                        size='sm'
                        variant='outline'
                      >
                        开放能力
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : (
                  <>
                    <div className='hidden md:block'>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>名称 / 调用标识</TableHead>
                            <TableHead>绑定工作流</TableHead>
                            <TableHead>输入与输出</TableHead>
                            <TableHead>版本兼容性</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead className='text-right'>操作</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {capabilities.map((capability) => (
                            <TableRow
                              data-testid='capability-row'
                              key={capability.id}
                            >
                              <TableCell>
                                <div className='flex flex-col gap-0.5'>
                                  <span className='font-medium'>
                                    {capability.name}
                                  </span>
                                  <span className='font-mono text-xs text-muted-foreground'>
                                    {capability.key}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell className='text-xs tabular-nums'>
                                <Link
                                  className='font-medium hover:underline'
                                  params={{ workflowId: capability.workflowId }}
                                  to='/workflows/$workflowId'
                                >
                                  {capability.workflowName ??
                                    capability.workflowId}
                                </Link>
                                <div className='text-muted-foreground'>
                                  v{capability.version}
                                </div>
                              </TableCell>
                              <TableCell className='text-xs'>
                                <div>
                                  输入：
                                  {capability.manifest.inputSchema
                                    .map((field) => field.name)
                                    .join('、') || '无'}
                                </div>
                                <div className='text-muted-foreground'>
                                  输出：
                                  {capability.manifest.outputs
                                    .map((output) => output.name)
                                    .join('、') || '无'}
                                </div>
                              </TableCell>
                              <TableCell className='text-xs'>
                                {renderCompatibility(capability)}
                              </TableCell>
                              <TableCell>
                                <span
                                  className={
                                    capability.enabled
                                      ? 'text-xs font-medium text-emerald-700 dark:text-emerald-400'
                                      : 'text-xs text-muted-foreground'
                                  }
                                >
                                  {capability.enabled ? '已开放' : '已关闭'}
                                </span>
                              </TableCell>
                              <TableCell>
                                <div className='flex justify-end'>
                                  {renderCapabilityActions(capability)}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>

                    <div className='flex flex-col gap-3 md:hidden'>
                      {capabilities.map((capability) => (
                        <Card key={capability.id}>
                          <CardHeader className='pb-3'>
                            <div className='flex items-start justify-between gap-2'>
                              <div className='flex flex-col gap-0.5'>
                                <CardTitle className='text-base'>
                                  {capability.name}
                                </CardTitle>
                                <CardDescription className='font-mono text-xs'>
                                  {capability.key}
                                </CardDescription>
                              </div>
                              <span
                                className={
                                  capability.enabled
                                    ? 'text-xs font-medium text-emerald-700 dark:text-emerald-400'
                                    : 'text-xs text-muted-foreground'
                                }
                              >
                                {capability.enabled ? '已开放' : '已关闭'}
                              </span>
                            </div>
                          </CardHeader>
                          <CardContent className='flex flex-col gap-3 text-xs'>
                            <Link
                              className='font-medium hover:underline'
                              params={{ workflowId: capability.workflowId }}
                              to='/workflows/$workflowId'
                            >
                              {capability.workflowName ?? capability.workflowId}{' '}
                              · v{capability.version}
                            </Link>
                            <div>{renderCompatibility(capability)}</div>
                            <div className='flex flex-wrap items-center gap-2'>
                              <Button
                                onClick={() => setInvokeTarget(capability)}
                                size='sm'
                                variant='outline'
                              >
                                查看调用方式
                              </Button>
                              {renderCapabilityActions(capability)}
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value='shares'>
            <Card>
              <CardHeader className='pb-3'>
                <CardTitle className='text-base'>分享快照</CardTitle>
                <CardDescription className='text-xs'>
                  分享已发布版本的流程定义与触发器配置；接收方导入后会生成独立草稿且触发器默认停用。
                </CardDescription>
              </CardHeader>
              <CardContent>
                {shares.length === 0 ? (
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant='icon'>
                        <Share2 />
                      </EmptyMedia>
                      <EmptyTitle>暂无分享快照</EmptyTitle>
                      <EmptyDescription>
                        从已发布的工作流创建分享快照，通过口令将流程安全迁移到其他环境。
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button
                        disabled={publishedWorkflows.length === 0}
                        onClick={openShareDialog}
                        size='sm'
                        variant='outline'
                      >
                        创建分享
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : (
                  <>
                    <div className='hidden md:block'>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>名称 / 工作流</TableHead>
                            <TableHead>版本</TableHead>
                            <TableHead>分享口令</TableHead>
                            <TableHead>触发器</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead>创建时间</TableHead>
                            <TableHead className='text-right'>操作</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {shares.map((share) => (
                            <TableRow data-testid='share-row' key={share.id}>
                              <TableCell className='text-xs'>
                                <div className='font-medium'>{share.name}</div>
                                <Link
                                  className='text-muted-foreground hover:underline'
                                  params={{ workflowId: share.workflowId }}
                                  to='/workflows/$workflowId'
                                >
                                  {share.workflowName ?? share.workflowId}
                                </Link>
                              </TableCell>
                              <TableCell className='text-xs tabular-nums'>
                                v{share.version}
                              </TableCell>
                              <TableCell>
                                <div className='flex items-center gap-1'>
                                  <span className='font-mono text-xs'>
                                    {shortToken(share.token)}
                                  </span>
                                  <Button
                                    aria-label='复制分享口令'
                                    className='size-7'
                                    onClick={() =>
                                      copyText(share.token, '分享口令')
                                    }
                                    size='icon'
                                    variant='ghost'
                                  >
                                    <Copy className='size-3.5' />
                                  </Button>
                                </div>
                              </TableCell>
                              <TableCell className='text-xs tabular-nums'>
                                {share.triggerCount} 个（导入后停用）
                              </TableCell>
                              <TableCell>
                                <span
                                  className={
                                    share.enabled
                                      ? 'text-xs font-medium text-emerald-700 dark:text-emerald-400'
                                      : 'text-xs text-muted-foreground'
                                  }
                                >
                                  {share.enabled ? '有效' : '已撤销'}
                                </span>
                              </TableCell>
                              <TableCell className='text-xs tabular-nums'>
                                {formatDateTime(share.createdAt)}
                              </TableCell>
                              <TableCell>
                                <div className='flex justify-end'>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        aria-label={`${share.name} 更多操作`}
                                        size='icon'
                                        variant='ghost'
                                      >
                                        <MoreHorizontal className='size-4' />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align='end'>
                                      <DropdownMenuGroup>
                                        <DropdownMenuItem
                                          onSelect={() =>
                                            copyText(share.token, '分享口令')
                                          }
                                        >
                                          <Copy />
                                          复制分享口令
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          disabled={!share.enabled}
                                          onSelect={() => {
                                            setImportToken(share.token)
                                            setImportName('')
                                            setImportError(null)
                                            setImportResult(null)
                                            setImportOpen(true)
                                          }}
                                        >
                                          导入为新工作流
                                        </DropdownMenuItem>
                                      </DropdownMenuGroup>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuGroup>
                                        <DropdownMenuItem
                                          disabled={!share.enabled}
                                          onSelect={() =>
                                            setRevokeTarget(share)
                                          }
                                          variant='destructive'
                                        >
                                          撤销分享
                                        </DropdownMenuItem>
                                      </DropdownMenuGroup>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>

                    <div className='flex flex-col gap-3 md:hidden'>
                      {shares.map((share) => (
                        <Card key={share.id}>
                          <CardHeader className='pb-3'>
                            <div className='flex items-start justify-between gap-2'>
                              <div className='flex flex-col gap-0.5'>
                                <CardTitle className='text-base'>
                                  {share.name}
                                </CardTitle>
                                <CardDescription className='text-xs tabular-nums'>
                                  {share.workflowName ?? share.workflowId} · v
                                  {share.version}
                                </CardDescription>
                              </div>
                              <span
                                className={
                                  share.enabled
                                    ? 'text-xs font-medium text-emerald-700 dark:text-emerald-400'
                                    : 'text-xs text-muted-foreground'
                                }
                              >
                                {share.enabled ? '有效' : '已撤销'}
                              </span>
                            </div>
                          </CardHeader>
                          <CardContent className='flex flex-col gap-3 text-xs'>
                            <span className='text-muted-foreground tabular-nums'>
                              触发器 {share.triggerCount} 个 · 创建于{' '}
                              {formatDateTime(share.createdAt)}
                            </span>
                            <div className='flex flex-wrap items-center gap-2'>
                              <Button
                                onClick={() =>
                                  copyText(share.token, '分享口令')
                                }
                                size='sm'
                                variant='outline'
                              >
                                <Copy data-icon='inline-start' />
                                复制口令
                              </Button>
                              <Button
                                disabled={!share.enabled}
                                onClick={() => {
                                  setImportToken(share.token)
                                  setImportName('')
                                  setImportError(null)
                                  setImportResult(null)
                                  setImportOpen(true)
                                }}
                                size='sm'
                                variant='outline'
                              >
                                导入
                              </Button>
                              <Button
                                disabled={!share.enabled}
                                onClick={() => setRevokeTarget(share)}
                                size='sm'
                                variant='ghost'
                              >
                                撤销
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}

      {/* 开放能力弹窗 */}
      <Dialog onOpenChange={setCapDialogOpen} open={capDialogOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>开放外部调用能力</DialogTitle>
            <DialogDescription>
              基于当前发布版本生成稳定调用入口，外部调用固定执行该版本。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor='capability-workflow'>工作流</FieldLabel>
              <Select onValueChange={setCapWorkflowId} value={capWorkflowId}>
                <SelectTrigger className='w-full' id='capability-workflow'>
                  <SelectValue placeholder='请选择工作流' />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {workflows.map((workflow) => (
                      <SelectItem
                        disabled={workflow.publishedVersion === null}
                        key={workflow.id}
                        value={workflow.id}
                      >
                        {workflow.name}
                        {workflow.publishedVersion !== null
                          ? `（已发布 v${workflow.publishedVersion}）`
                          : '（未发布，无法开放）'}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={capKeyError !== null || undefined}>
              <FieldLabel htmlFor='capability-key'>
                调用标识
                <span className='text-destructive' aria-hidden='true'>
                  *
                </span>
              </FieldLabel>
              <Input
                aria-invalid={capKeyError !== null || undefined}
                id='capability-key'
                onChange={(event) => {
                  setCapKey(event.target.value)
                  if (capKeyError) setCapKeyError(null)
                }}
                placeholder='例如：daily-report'
                value={capKey}
              />
              <FieldDescription>
                用于拼接接口路径 /api/open/capabilities/{'{调用标识}'}/invoke
              </FieldDescription>
              {capKeyError && <FieldError>{capKeyError}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor='capability-name'>
                展示名称（可选）
              </FieldLabel>
              <Input
                id='capability-name'
                onChange={(event) => setCapName(event.target.value)}
                placeholder='默认使用工作流名称'
                value={capName}
              />
            </Field>
          </FieldGroup>
          {capFormError && (
            <Alert variant='destructive'>
              <AlertTitle>开放能力失败</AlertTitle>
              <AlertDescription>{capFormError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              disabled={savingCap}
              onClick={() => setCapDialogOpen(false)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              disabled={savingCap}
              onClick={() => void submitCapability()}
            >
              {savingCap && <Spinner data-icon='inline-start' />}
              确认开放
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 创建分享弹窗 */}
      <Dialog onOpenChange={setShareDialogOpen} open={shareDialogOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>创建分享快照</DialogTitle>
            <DialogDescription>
              打包当前发布版本与触发器配置（自动剔除 Webhook
              密钥），对方导入后触发器默认停用。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor='share-workflow'>工作流</FieldLabel>
              <Select
                onValueChange={setShareWorkflowId}
                value={shareWorkflowId}
              >
                <SelectTrigger className='w-full' id='share-workflow'>
                  <SelectValue placeholder='请选择工作流' />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {workflows.map((workflow) => (
                      <SelectItem
                        disabled={workflow.publishedVersion === null}
                        key={workflow.id}
                        value={workflow.id}
                      >
                        {workflow.name}
                        {workflow.publishedVersion !== null
                          ? `（已发布 v${workflow.publishedVersion}）`
                          : '（未发布，无法分享）'}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={shareError !== null || undefined}>
              <FieldLabel htmlFor='share-name'>分享名称（可选）</FieldLabel>
              <Input
                aria-invalid={shareError !== null || undefined}
                id='share-name'
                onChange={(event) => setShareName(event.target.value)}
                placeholder='默认使用工作流名称与版本'
                value={shareName}
              />
              {shareError && <FieldError>{shareError}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              disabled={savingShare}
              onClick={() => setShareDialogOpen(false)}
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={savingShare} onClick={() => void submitShare()}>
              {savingShare && <Spinner data-icon='inline-start' />}
              创建分享
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 导入分享弹窗 */}
      <Dialog
        onOpenChange={(open) => {
          if (!open && !importing) setImportOpen(false)
        }}
        open={importOpen}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>导入分享工作流</DialogTitle>
            <DialogDescription>
              粘贴分享口令后会在当前工作区生成独立草稿，触发器默认停用。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={importError !== null || undefined}>
              <FieldLabel htmlFor='import-token'>
                分享口令
                <span className='text-destructive' aria-hidden='true'>
                  *
                </span>
              </FieldLabel>
              <Input
                aria-invalid={importError !== null || undefined}
                id='import-token'
                onChange={(event) => setImportToken(event.target.value)}
                placeholder='粘贴对方复制的分享口令'
                value={importToken}
              />
              {importError && <FieldError>{importError}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor='import-name'>
                新工作流名称（可选）
              </FieldLabel>
              <Input
                id='import-name'
                onChange={(event) => setImportName(event.target.value)}
                placeholder='默认在原名称后追加“（导入）”'
                value={importName}
              />
            </Field>
          </FieldGroup>
          {importResult && (
            <Alert>
              <AlertTitle>导入完成，已生成新草稿</AlertTitle>
              <AlertDescription className='flex flex-col gap-1.5'>
                <Link
                  className='underline underline-offset-4'
                  params={{ workflowId: importResult.workflow.id }}
                  to='/workflows/$workflowId'
                >
                  {importResult.workflow.name}
                </Link>
                <span>
                  导入触发器 {importResult.triggers.length} 个（默认停用）。
                </span>
                {importResult.validation.issues.length > 0 && (
                  <ul className='flex list-disc flex-col gap-1 pl-4'>
                    {importResult.validation.issues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`}>{issue.message}</li>
                    ))}
                  </ul>
                )}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              disabled={importing}
              onClick={() => setImportOpen(false)}
              variant='outline'
            >
              关闭
            </Button>
            {importResult ? (
              <Button
                onClick={() => {
                  const workflowId = importResult.workflow.id
                  setImportOpen(false)
                  void navigate({
                    to: '/workflows/$workflowId',
                    params: { workflowId },
                  })
                }}
              >
                打开导入的工作流
              </Button>
            ) : (
              <Button disabled={importing} onClick={() => void submitImport()}>
                {importing && <Spinner data-icon='inline-start' />}
                导入为新工作流
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 查看调用方式弹窗 */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setInvokeTarget(null)
        }}
        open={invokeTarget !== null}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-xl'>
          <DialogHeader>
            <DialogTitle>
              调用指引：{invokeTarget?.name ?? invokeTarget?.key}
            </DialogTitle>
            <DialogDescription>
              通过 HTTP POST 异步触发该工作流，固定执行开放版本 v
              {invokeTarget?.version}。
            </DialogDescription>
          </DialogHeader>
          {invokeTarget && (
            <div className='flex flex-col gap-4 text-sm'>
              <div className='flex flex-col gap-2'>
                <span className='text-xs font-medium'>调用地址</span>
                <div className='flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2'>
                  <span className='font-mono text-xs font-semibold text-primary'>
                    POST
                  </span>
                  <span className='min-w-0 flex-1 font-mono text-xs break-all'>
                    {buildInvokeExample(invokeTarget).url}
                  </span>
                  <Button
                    onClick={() =>
                      copyText(buildInvokeExample(invokeTarget).url, '调用地址')
                    }
                    size='sm'
                    variant='outline'
                  >
                    <Copy data-icon='inline-start' />
                    复制
                  </Button>
                </div>
              </div>
              <div className='flex flex-col gap-2'>
                <span className='text-xs font-medium'>cURL 示例</span>
                <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs'>
                  {buildInvokeExample(invokeTarget).curl}
                </pre>
                <div>
                  <Button
                    onClick={() =>
                      copyText(
                        buildInvokeExample(invokeTarget).curl,
                        '请求示例'
                      )
                    }
                    size='sm'
                    variant='outline'
                  >
                    <Copy data-icon='inline-start' />
                    复制 cURL 示例
                  </Button>
                </div>
              </div>
              <div className='flex flex-col gap-2'>
                <span className='text-xs font-medium'>请求体示例</span>
                <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs'>
                  {buildInvokeExample(invokeTarget).body}
                </pre>
                {invokeTarget.manifest.inputSchema.length > 0 ? (
                  <ul className='flex flex-col gap-1 text-xs text-muted-foreground'>
                    {invokeTarget.manifest.inputSchema.map((field) => (
                      <li key={field.name}>
                        <span className='font-mono'>{field.name}</span> ·{' '}
                        {field.type}
                        {field.required ? ' · 必填' : ' · 可选'}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className='text-xs text-muted-foreground'>
                    该能力未定义入参字段，请求体传 {'{"input": {}}'} 即可。
                  </p>
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setInvokeTarget(null)} variant='outline'>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        confirmLabel='撤销分享'
        description='撤销后该分享口令无法再用于导入，已导入的工作流不受影响。'
        onConfirm={async () => {
          if (revokeTarget) await revokeShare(revokeTarget)
        }}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null)
        }}
        open={revokeTarget !== null}
        title={`确认撤销分享「${revokeTarget?.name ?? ''}」？`}
      />
    </Main>
  )
}
