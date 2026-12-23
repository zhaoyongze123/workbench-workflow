import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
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
  XCircle,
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

/** 能力与分享：能力开放/关闭/版本兼容升级，分享快照创建/撤销/导入 */
export function CapabilitiesPage() {
  const [tab, setTab] = useState<'capabilities' | 'shares'>('capabilities')
  const [workflows, setWorkflows] = useState<workflowsApi.WorkflowSummary[]>([])
  const [capabilities, setCapabilities] = useState<opsApi.CapabilityView[]>([])
  const [shares, setShares] = useState<opsApi.ShareView[]>([])
  const [compatibilities, setCompatibilities] = useState<
    Record<string, opsApi.CapabilityCompatibilityView>
  >({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [capDialogOpen, setCapDialogOpen] = useState(false)
  const [capWorkflowId, setCapWorkflowId] = useState('')
  const [capKey, setCapKey] = useState('')
  const [capName, setCapName] = useState('')
  const [capError, setCapError] = useState<string | null>(null)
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

  const openCapabilityDialog = () => {
    setCapWorkflowId(workflows[0]?.id ?? '')
    setCapKey('')
    setCapName('')
    setCapError(null)
    setCapDialogOpen(true)
  }

  const submitCapability = async () => {
    if (!capWorkflowId) {
      setCapError('请选择工作流')
      return
    }
    if (!capKey.trim()) {
      setCapError('请填写能力标识')
      return
    }
    setSavingCap(true)
    setCapError(null)
    try {
      await opsApi.openCapability(capWorkflowId, {
        key: capKey.trim(),
        ...(capName.trim() ? { name: capName.trim() } : {}),
      })
      toast.success('能力已开放')
      setCapDialogOpen(false)
      await load(false)
    } catch (err) {
      setCapError(err instanceof Error ? err.message : String(err))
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
    setShareWorkflowId(workflows[0]?.id ?? '')
    setShareName('')
    setShareError(null)
    setShareDialogOpen(true)
  }

  const submitShare = async () => {
    if (!shareWorkflowId) {
      setShareError('请选择工作流')
      return
    }
    setSavingShare(true)
    setShareError(null)
    try {
      await opsApi.createShare(shareWorkflowId, {
        ...(shareName.trim() ? { name: shareName.trim() } : {}),
      })
      toast.success('分享快照已创建')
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
      setImportError('请填写分享 Token')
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
        `导入成功：${result.workflow.name}（触发器导入 ${result.triggers.length} 个，默认停用）`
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

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>能力与分享</h1>
          <p className='text-sm text-muted-foreground'>
            能力开放锁定发布版本并提供稳定调用标识；分享固定版本快照供导入为独立草稿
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
              disabled={workflows.length === 0}
              onClick={openCapabilityDialog}
              size='sm'
            >
              <Plus data-icon='inline-start' />
              开放能力
            </Button>
          ) : (
            <Button
              disabled={workflows.length === 0}
              onClick={openShareDialog}
              size='sm'
            >
              <Plus data-icon='inline-start' />
              创建分享
            </Button>
          )}
        </div>
      </div>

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
              能力开放（{capabilities.length}）
            </TabsTrigger>
            <TabsTrigger value='shares'>
              分享与导入（{shares.length}）
            </TabsTrigger>
          </TabsList>

          <TabsContent value='capabilities'>
            <Card>
              <CardHeader>
                <CardTitle>能力开放列表</CardTitle>
                <CardDescription>
                  外部可通过 POST /api/open/capabilities/:key/invoke
                  以固定版本异步调用；身份鉴权待 Workbench 平台身份 API 接入
                </CardDescription>
              </CardHeader>
              <CardContent>
                {capabilities.length === 0 ? (
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant='icon'>
                        <Boxes />
                      </EmptyMedia>
                      <EmptyTitle>暂无开放能力</EmptyTitle>
                      <EmptyDescription>
                        选择已发布工作流开放一个稳定标识
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>能力标识 / 名称</TableHead>
                        <TableHead>工作流 / 版本</TableHead>
                        <TableHead>契约</TableHead>
                        <TableHead>兼容性</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className='text-right'>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {capabilities.map((capability) => {
                        const compat = compatibilities[capability.id]
                        return (
                          <TableRow
                            data-testid='capability-row'
                            key={capability.id}
                          >
                            <TableCell>
                              <div className='flex flex-col gap-1'>
                                <span className='font-mono text-sm font-medium'>
                                  {capability.key}
                                </span>
                                <span className='text-xs text-muted-foreground'>
                                  {capability.name}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className='text-xs'>
                              <Link
                                className='hover:underline'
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
                                输入{' '}
                                {capability.manifest.inputSchema
                                  .map((field) => field.name)
                                  .join(', ') || '无'}
                              </div>
                              <div className='text-muted-foreground'>
                                输出{' '}
                                {capability.manifest.outputs
                                  .map((output) => output.name)
                                  .join(', ') || '无'}
                              </div>
                            </TableCell>
                            <TableCell className='text-xs'>
                              {compat ? (
                                compat.compatible ? (
                                  <Badge variant='default'>
                                    <CheckCircle2 data-icon='inline-start' />
                                    {compat.needsUpgrade
                                      ? `可升级至 v${compat.currentVersion}`
                                      : '与当前版本兼容'}
                                  </Badge>
                                ) : (
                                  <div className='flex flex-col gap-1.5'>
                                    <Badge variant='destructive'>
                                      <ShieldAlert data-icon='inline-start' />
                                      不兼容（当前 v
                                      {compat.currentVersion ?? '无'}）
                                    </Badge>
                                    <ul className='flex list-disc flex-col gap-1 pl-4 text-xs text-destructive'>
                                      {compat.differences.map((item) => (
                                        <li key={item}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )
                              ) : (
                                <span className='text-muted-foreground'>
                                  检查中…
                                </span>
                              )}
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
                                      {compat?.needsUpgrade &&
                                        compat.compatible && (
                                          <DropdownMenuItem
                                            onSelect={() =>
                                              void upgrade(capability)
                                            }
                                          >
                                            升级到 v{compat.currentVersion}
                                          </DropdownMenuItem>
                                        )}
                                    </DropdownMenuGroup>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuGroup>
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          void toggleCapability(capability)
                                        }
                                      >
                                        <XCircle />
                                        {capability.enabled
                                          ? '关闭能力'
                                          : '重新开放'}
                                      </DropdownMenuItem>
                                    </DropdownMenuGroup>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value='shares'>
            <Card>
              <CardHeader>
                <CardTitle>分享快照</CardTitle>
                <CardDescription>
                  分享固定发布版本的定义与触发器配置；撤销后无法继续导入；导入后的工作流与触发器默认停用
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
                        从已发布工作流创建分享快照供其他环境导入
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>名称 / 工作流</TableHead>
                        <TableHead>版本</TableHead>
                        <TableHead>Token</TableHead>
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
                          <TableCell className='max-w-48 font-mono text-xs break-all'>
                            {share.token}
                          </TableCell>
                          <TableCell className='text-xs'>
                            {share.triggerCount} 个（导入后停用）
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={share.enabled ? 'default' : 'secondary'}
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
                                      onSelect={() => setRevokeTarget(share)}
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
              使用当前已发布版本创建稳定能力标识；调用时固定该版本执行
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
                          ? `（v${workflow.publishedVersion}）`
                          : '（未发布）'}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={capError !== null || undefined}>
              <FieldLabel htmlFor='capability-key'>能力标识</FieldLabel>
              <Input
                aria-invalid={capError !== null || undefined}
                id='capability-key'
                onChange={(event) => setCapKey(event.target.value)}
                placeholder='例如：daily-report'
                value={capKey}
              />
              <FieldDescription>
                小写字母开头，仅包含小写字母、数字、-、_
              </FieldDescription>
              {capError && <FieldError>{capError}</FieldError>}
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
              基于当前已发布版本生成不可变分享快照，包含触发器配置（不包含
              Webhook 密钥）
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
                          ? `（v${workflow.publishedVersion}）`
                          : '（未发布）'}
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
            <DialogTitle>导入分享快照</DialogTitle>
            <DialogDescription>
              导入将创建独立的新工作流草稿；分享中的触发器默认停用，需重新绑定校验后启用
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={importError !== null || undefined}>
              <FieldLabel htmlFor='import-token'>分享 Token</FieldLabel>
              <Input
                aria-invalid={importError !== null || undefined}
                id='import-token'
                onChange={(event) => setImportToken(event.target.value)}
                placeholder='粘贴分享 Token'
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
              <AlertTitle>
                已创建草稿：
                <Link
                  className='underline'
                  params={{ workflowId: importResult.workflow.id }}
                  to='/workflows/$workflowId'
                >
                  {importResult.workflow.name}
                </Link>
              </AlertTitle>
              <AlertDescription className='flex flex-col gap-1.5'>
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
            <Button disabled={importing} onClick={() => void submitImport()}>
              {importing && <Spinner data-icon='inline-start' />}
              导入为新工作流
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
