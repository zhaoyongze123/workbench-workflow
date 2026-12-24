import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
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
import { formatDateTime } from '@/features/operations/run-status'
import * as workflowsApi from '@/features/workflows/api/workflows-api'

const CAPABILITY_KEY_PATTERN = /^[a-z][a-z0-9-_]{1,119}$/

function capabilityKeyError(value: string): string | null {
  const key = value.trim()
  if (!key) return '请填写调用标识'
  if (!CAPABILITY_KEY_PATTERN.test(key)) {
    return '调用标识需小写字母开头，只包含小写字母、数字、-、_，至少 2 位'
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

/** 能力与分享：对外调用能力开放/关闭/升级，分享快照创建/撤销/导入 */
export function CapabilitiesPage() {
  const navigate = useNavigate()
  const [tab, setTab] = useState<'capabilities' | 'shares'>('capabilities')
  const [workflows, setWorkflows] = useState<workflowsApi.WorkflowSummary[]>([])
  const [capabilities, setCapabilities] = useState<opsApi.CapabilityView[]>([])
  const [shares, setShares] = useState<opsApi.ShareView[]>([])
  const [compatibilities, setCompatibilities] = useState<
    Record<string, opsApi.CapabilityCompatibilityView>
  >({})
  const [compatReady, setCompatReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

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
  const [invokeTarget, setInvokeTarget] = useState<opsApi.CapabilityView | null>(
    null
  )

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true)
    try {
      const [workflowList, capabilityList, shareList] = await Promise.all([
        workflowsApi.listWorkflows(),
        opsApi.listCapabilities(),
        opsApi.listShares(),
      ])
      setWorkflows(workflowList)
      setCapabilities(capabilityList)
      setShares(shareList)
      setCompatReady(false)
      const compatRows = await Promise.all(
        capabilityList.map(async (capability) => {
          try {
            const compatibility = await opsApi.getCapabilityCompatibility(
              capability.id
            )
            return [capability.id, compatibility] as const
          } catch {
            return null
          }
        })
      )
      const nextCompat: Record<string, opsApi.CapabilityCompatibilityView> = {}
      for (const row of compatRows) {
        if (row) nextCompat[row[0]] = row[1]
      }
      setCompatibilities(nextCompat)
      setCompatReady(true)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const publishedWorkflows = workflows.filter(
    (workflow) => workflow.publishedVersion !== null
  )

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
      toast.success('能力已开放，可复制调用地址给其他系统使用')
      setCapDialogOpen(false)
      await load(false)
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
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const upgrade = async (capability: opsApi.CapabilityView) => {
    try {
      const updated = await opsApi.upgradeCapability(capability.id)
      toast.success(`能力已升级到 v${updated.version}`)
      await load(false)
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
      toast.success('分享快照已创建，复制 Token 发送给接收方即可')
      setShareDialogOpen(false)
      await load(false)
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
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const submitImport = async () => {
    if (!importToken.trim()) {
      setImportError('请粘贴分享 Token')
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
      await load(false)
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
            <MoreHorizontal />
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
        <Badge variant='secondary'>
          <CheckCircle2 data-icon='inline-start' />
          与当前发布版本一致
        </Badge>
      )
    }
    if (compat.compatible && compat.needsUpgrade) {
      return (
        <div className='flex flex-col gap-1'>
          <Badge variant='secondary'>
            <CheckCircle2 data-icon='inline-start' />
            有新版本 v{compat.currentVersion}，可升级
          </Badge>
          <span className='text-xs text-muted-foreground'>
            开放版本 v{compat.capabilityVersion}
          </span>
        </div>
      )
    }
    return (
      <div className='flex flex-col gap-1.5'>
        <Badge variant='destructive'>
          <ShieldAlert data-icon='inline-start' />
          与当前发布版本不兼容
        </Badge>
        {compat.differences.length > 0 && (
          <ul className='flex list-disc flex-col gap-1 pl-4 text-xs text-destructive'>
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
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>能力与分享</h1>
          <p className='text-sm text-muted-foreground'>
            把已发布的工作流开放给其他系统异步调用，或生成分享快照迁移到其他环境
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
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
              只有已发布的工作流才能开放对外调用或创建分享快照。请先到工作流编辑器完成发布。
            </span>
            <Button size='sm' variant='outline' asChild>
              <Link to='/workflows'>前往工作流</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载能力与分享失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && capabilities.length === 0 && shares.length === 0 ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-10 w-64' />
          <Skeleton className='h-40 w-full' />
        </div>
      ) : (
        <Tabs
          onValueChange={(value) => {
            if (value === 'capabilities' || value === 'shares') setTab(value)
          }}
          value={tab}
        >
          <TabsList className='mb-4'>
            <TabsTrigger value='capabilities'>
              对外调用（{capabilities.length}）
            </TabsTrigger>
            <TabsTrigger value='shares'>
              分享与导入（{shares.length}）
            </TabsTrigger>
          </TabsList>

          <TabsContent value='capabilities'>
            <Card>
              <CardHeader>
                <CardTitle>对外调用能力</CardTitle>
                <CardDescription>
                  开放后，其他系统可通过 HTTP
                  接口异步启动该工作流；每次调用固定使用开放时的发布版本。列表同时显示与当前发布版本的差异。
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
                        选择一个已发布的工作流，设置调用标识后即可开放给其他系统调用。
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
                            <TableHead>工作流 / 开放版本</TableHead>
                            <TableHead>输入与输出</TableHead>
                            <TableHead>版本状态</TableHead>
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
                                <div className='flex flex-col gap-1'>
                                  <span className='font-medium'>
                                    {capability.name}
                                  </span>
                                  <span className='font-mono text-xs text-muted-foreground'>
                                    {capability.key}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell className='text-xs'>
                                <Link
                                  className='font-medium hover:underline'
                                  params={{ workflowId: capability.workflowId }}
                                  to='/workflows/$workflowId'
                                >
                                  {capability.workflowName ??
                                    capability.workflowId}
                                </Link>
                                <div className='text-muted-foreground'>
                                  开放版本 v{capability.version}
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
                                <Badge
                                  variant={
                                    capability.enabled ? 'default' : 'secondary'
                                  }
                                >
                                  {capability.enabled ? '已开放' : '已关闭'}
                                </Badge>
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
                          <CardHeader>
                            <div className='flex items-start justify-between gap-2'>
                              <div className='flex flex-col gap-1'>
                                <CardTitle className='text-base'>
                                  {capability.name}
                                </CardTitle>
                                <CardDescription className='font-mono text-xs'>
                                  {capability.key}
                                </CardDescription>
                              </div>
                              <Badge
                                variant={
                                  capability.enabled ? 'default' : 'secondary'
                                }
                              >
                                {capability.enabled ? '已开放' : '已关闭'}
                              </Badge>
                            </div>
                          </CardHeader>
                          <CardContent className='flex flex-col gap-3 text-xs'>
                            <Link
                              className='font-medium hover:underline'
                              params={{ workflowId: capability.workflowId }}
                              to='/workflows/$workflowId'
                            >
                              {capability.workflowName ?? capability.workflowId}
                            </Link>
                            <span className='text-muted-foreground'>
                              开放版本 v{capability.version} · 输入：
                              {capability.manifest.inputSchema
                                .map((field) => field.name)
                                .join('、') || '无'}{' '}
                              · 输出：
                              {capability.manifest.outputs
                                .map((output) => output.name)
                                .join('、') || '无'}
                            </span>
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
              <CardHeader>
                <CardTitle>分享快照</CardTitle>
                <CardDescription>
                  分享固定发布版本的定义与触发器配置；对方导入后会创建独立的新工作流草稿，触发器默认停用。撤销后该
                  Token 无法继续导入。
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
                        从已发布的工作流创建分享快照，把流程定义和触发器配置带到其他环境导入。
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
                            <TableHead>分享 Token</TableHead>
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
                              <TableCell className='text-xs'>
                                v{share.version}
                              </TableCell>
                              <TableCell>
                                <div className='flex items-center gap-1'>
                                  <span className='font-mono text-xs'>
                                    {shortToken(share.token)}
                                  </span>
                                  <Button
                                    aria-label='复制分享 Token'
                                    onClick={() =>
                                      copyText(share.token, '分享 Token')
                                    }
                                    size='icon'
                                    variant='ghost'
                                  >
                                    <Copy />
                                  </Button>
                                </div>
                              </TableCell>
                              <TableCell className='text-xs'>
                                {share.triggerCount} 个（导入后停用）
                              </TableCell>
                              <TableCell>
                                <Badge
                                  variant={
                                    share.enabled ? 'default' : 'secondary'
                                  }
                                >
                                  {share.enabled ? '有效' : '已撤销'}
                                </Badge>
                              </TableCell>
                              <TableCell className='text-xs'>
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
                                        <MoreHorizontal />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align='end'>
                                      <DropdownMenuGroup>
                                        <DropdownMenuItem
                                          onSelect={() =>
                                            copyText(share.token, '分享 Token')
                                          }
                                        >
                                          <Copy />
                                          复制 Token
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
                          <CardHeader>
                            <div className='flex items-start justify-between gap-2'>
                              <div className='flex flex-col gap-1'>
                                <CardTitle className='text-base'>
                                  {share.name}
                                </CardTitle>
                                <CardDescription className='text-xs'>
                                  {share.workflowName ?? share.workflowId} · v
                                  {share.version}
                                </CardDescription>
                              </div>
                              <Badge
                                variant={
                                  share.enabled ? 'default' : 'secondary'
                                }
                              >
                                {share.enabled ? '有效' : '已撤销'}
                              </Badge>
                            </div>
                          </CardHeader>
                          <CardContent className='flex flex-col gap-3 text-xs'>
                            <span className='text-muted-foreground'>
                              触发器 {share.triggerCount} 个（导入后停用） ·
                              创建于 {formatDateTime(share.createdAt)}
                            </span>
                            <div className='flex flex-wrap items-center gap-2'>
                              <Button
                                onClick={() =>
                                  copyText(share.token, '分享 Token')
                                }
                                size='sm'
                                variant='outline'
                              >
                                <Copy data-icon='inline-start' />
                                复制 Token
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

      <Dialog onOpenChange={setCapDialogOpen} open={capDialogOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>开放能力</DialogTitle>
            <DialogDescription>
              使用当前发布版本创建调用入口；外部系统调用时会固定执行该版本。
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
                用于接口地址：/api/open/capabilities/{'{调用标识}'}
                /invoke；需小写字母开头，只能包含小写字母、数字、-、_，至少 2 位。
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
              开放能力
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={setShareDialogOpen} open={shareDialogOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>创建分享快照</DialogTitle>
            <DialogDescription>
              基于当前已发布版本生成不可变的分享快照，包含触发器配置（不包含
              Webhook 密钥）；对方导入后触发器默认停用。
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

      <Dialog
        onOpenChange={(open) => {
          if (!open && !importing) setImportOpen(false)
        }}
        open={importOpen}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>导入分享</DialogTitle>
            <DialogDescription>
              粘贴对方提供的分享 Token，导入后会创建独立的新工作流草稿；触发器默认停用，发布并启用后才会接收触发。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={importError !== null || undefined}>
              <FieldLabel htmlFor='import-token'>
                分享 Token
                <span className='text-destructive' aria-hidden='true'>
                  *
                </span>
              </FieldLabel>
              <Input
                aria-invalid={importError !== null || undefined}
                id='import-token'
                onChange={(event) => setImportToken(event.target.value)}
                placeholder='在对方的「分享与导入」中复制 Token'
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
              <AlertTitle>导入完成，已创建草稿</AlertTitle>
              <AlertDescription className='flex flex-col gap-1.5'>
                <Link
                  className='underline underline-offset-4'
                  params={{ workflowId: importResult.workflow.id }}
                  to='/workflows/$workflowId'
                >
                  {importResult.workflow.name}
                </Link>
                <span>
                  导入触发器 {importResult.triggers.length} 个（全部默认停用）；
                  工作流默认停用，发布并启用后才会接收触发。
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

      <Dialog
        onOpenChange={(open) => {
          if (!open) setInvokeTarget(null)
        }}
        open={invokeTarget !== null}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-xl'>
          <DialogHeader>
            <DialogTitle>
              如何调用：{invokeTarget?.name ?? invokeTarget?.key}
            </DialogTitle>
            <DialogDescription>
              其他系统通过 HTTP POST 异步启动该工作流，运行时固定使用开放版本
              v{invokeTarget?.version}。
            </DialogDescription>
          </DialogHeader>
          {invokeTarget && (
            <div className='flex flex-col gap-4 text-sm'>
              <div className='flex flex-col gap-2'>
                <span className='text-sm font-medium'>调用地址</span>
                <div className='flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2'>
                  <Badge variant='outline'>POST</Badge>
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
                <span className='text-sm font-medium'>请求示例</span>
                <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs'>
                  {buildInvokeExample(invokeTarget).curl}
                </pre>
                <div className='flex flex-wrap gap-2'>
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
                    复制 curl 示例
                  </Button>
                </div>
              </div>
              <div className='flex flex-col gap-2'>
                <span className='text-sm font-medium'>请求体字段</span>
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
                    该能力没有输入字段，请求体传 {'{"input": {}}'} 即可。
                  </p>
                )}
              </div>
              <Alert>
                <AlertTitle>说明</AlertTitle>
                <AlertDescription>
                  调用受理成功后可在执行中心查看对应运行；当前调用接口未启用身份鉴权，请仅在可信网络内使用。
                </AlertDescription>
              </Alert>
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
        description='撤销后该 Token 无法继续导入，已导入的工作流不受影响。'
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
