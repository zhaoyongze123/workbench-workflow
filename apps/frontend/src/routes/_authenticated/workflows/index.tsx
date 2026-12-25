import { lazy, Suspense, useMemo, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  Copy,
  Download,
  History,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Upload,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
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
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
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
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Main } from '@/components/layout/main'
import { StatusIndicator } from '@/components/status-indicator'
import {
  invalidateRunData,
  invalidateWorkflowData,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import { formatRelativeTime } from '@/features/operations/run-status'
import {
  getStartSchema,
  initialRawValues,
  rawToStartInput,
  StartInputFields,
  type StartInputRaw,
} from '@/features/operations/start-input-form'
import * as api from '@/features/workflows/api/workflows-api'
import { downloadWorkflowJson } from '@/features/workflows/lib/download-workflow-json'

const LazyCreateWorkflowDialog = lazy(() =>
  import('@/features/workflows/components/create-workflow-dialog').then(
    (module) => ({ default: module.CreateWorkflowDialog })
  )
)

const LazyImportWorkflowDialog = lazy(() =>
  import('@/features/workflows/components/import-workflow-dialog').then(
    (module) => ({ default: module.ImportWorkflowDialog })
  )
)

export const Route = createFileRoute('/_authenticated/workflows/')({
  component: WorkflowsListPage,
})

type StatusFilter = 'all' | 'published' | 'unpublished' | 'disabled'

/** 流程中心：列表检索、节点拓扑预览、直接运行、运行设置与删除管理 */
function WorkflowsListPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const workflowsQuery = useWorkflowsQuery()
  const workflows = workflowsQuery.data ?? []

  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

  const [createOpen, setCreateOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)

  const [savingId, setSavingId] = useState<string | null>(null)
  const [settingsTarget, setSettingsTarget] =
    useState<api.WorkflowSummary | null>(null)
  const [settingsEnabled, setSettingsEnabled] = useState(true)
  const [settingsPolicy, setSettingsPolicy] = useState<'allow' | 'reject'>(
    'allow'
  )

  const [deleteTarget, setDeleteTarget] =
    useState<api.WorkflowSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  const [runTarget, setRunTarget] = useState<api.WorkflowSummary | null>(null)
  const [runDetail, setRunDetail] =
    useState<api.WorkflowDraftResponse | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [runRaw, setRunRaw] = useState<StartInputRaw>({})
  const [runShowErrors, setRunShowErrors] = useState(false)
  const [startingRun, setStartingRun] = useState(false)

  const filteredWorkflows = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return workflows.filter((workflow) => {
      if (query && !workflow.name.toLowerCase().includes(query)) return false
      if (statusFilter === 'published' && workflow.publishedVersion === null) {
        return false
      }
      if (
        statusFilter === 'unpublished' &&
        workflow.publishedVersion !== null
      ) {
        return false
      }
      if (statusFilter === 'disabled' && workflow.enabled) return false
      return true
    })
  }, [keyword, statusFilter, workflows])

  const counts = useMemo(() => {
    let published = 0
    let unpublished = 0
    let disabled = 0
    for (const wf of workflows) {
      if (wf.publishedVersion !== null) published += 1
      else unpublished += 1
      if (!wf.enabled) disabled += 1
    }
    return { total: workflows.length, published, unpublished, disabled }
  }, [workflows])

  const hasFilter = keyword.trim().length > 0 || statusFilter !== 'all'

  const clearFilters = () => {
    setKeyword('')
    setStatusFilter('all')
  }

  const openCreate = () => {
    setCreateOpen(true)
  }

  const openSettings = (workflow: api.WorkflowSummary) => {
    setSettingsTarget(workflow)
    setSettingsEnabled(workflow.enabled)
    setSettingsPolicy(workflow.concurrencyPolicy)
  }

  const saveSettings = async () => {
    if (!settingsTarget) return
    setSavingId(settingsTarget.id)
    try {
      await api.updateWorkflowSettings(settingsTarget.id, {
        enabled: settingsEnabled,
        concurrencyPolicy: settingsPolicy,
      })
      await invalidateWorkflowData(queryClient)
      toast.success('运行设置已更新')
      setSettingsTarget(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingId(null)
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await api.deleteWorkflow(deleteTarget.id)
      await invalidateWorkflowData(queryClient)
      toast.success(`已删除工作流「${deleteTarget.name}」`)
      setDeleteTarget(null)
    } catch (err) {
      toast.error(
        `删除失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setDeleting(false)
    }
  }

  const handleDuplicate = async (workflow: api.WorkflowSummary) => {
    try {
      const detail = await api.getWorkflow(workflow.id)
      const duplicated = await api.createWorkflow({
        name: `${detail.name}（副本）`,
        canvas: detail.canvas,
        business: detail.business,
      })
      await invalidateWorkflowData(queryClient)
      toast.success(`已复制工作流「${duplicated.name}」`)
    } catch (err) {
      toast.error(
        `复制失败：${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  const handleExport = async (workflow: api.WorkflowSummary) => {
    try {
      const exported = await api.exportWorkflowDefinition(workflow.id)
      downloadWorkflowJson(exported, workflow.name)
      toast.success(`已导出「${workflow.name}」`)
    } catch (err) {
      toast.error(
        `导出失败：${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  const openQuickRun = async (workflow: api.WorkflowSummary) => {
    setRunTarget(workflow)
    setRunDetail(null)
    setRunRaw({})
    setRunShowErrors(false)
    setRunDetailLoading(true)
    try {
      const detail = await api.getWorkflow(workflow.id)
      setRunDetail(detail)
      setRunRaw(initialRawValues(getStartSchema(detail.business)))
    } catch (err) {
      toast.error(
        `读取输入定义失败：${err instanceof Error ? err.message : String(err)}`
      )
      setRunTarget(null)
    } finally {
      setRunDetailLoading(false)
    }
  }

  const runSchema = useMemo(
    () => getStartSchema(runDetail?.business),
    [runDetail]
  )
  const runConversion = useMemo(
    () => rawToStartInput(runSchema, runRaw),
    [runSchema, runRaw]
  )

  const handleQuickRunSubmit = async () => {
    if (!runTarget) return
    setRunShowErrors(true)
    if (!runConversion.valid) return
    setStartingRun(true)
    try {
      const started = await api.startWorkflowRun(
        runTarget.id,
        runConversion.value
      )
      await invalidateRunData(queryClient, started.runId)
      toast.success(`已启动「${runTarget.name}」v${started.workflowVersion}`)
      setRunTarget(null)
      await navigate({
        to: '/executions',
        search: { runId: started.runId },
      })
    } catch (err) {
      toast.error(
        `启动运行失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setStartingRun(false)
    }
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>流程中心</h1>
        <div className='flex items-center gap-2'>
          <Button
            disabled={workflowsQuery.isFetching}
            onClick={() => void workflowsQuery.refetch()}
            size='sm'
            variant='outline'
          >
            {workflowsQuery.isFetching ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
          <Button
            data-testid='import-workflow-button'
            onClick={() => setImportOpen(true)}
            size='sm'
            variant='outline'
          >
            <Upload data-icon='inline-start' />
            导入
          </Button>
          <Button onClick={openCreate} size='sm'>
            <Plus data-icon='inline-start' />
            新建工作流
          </Button>
        </div>
      </div>

      {workflowsQuery.isError && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载工作流失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {workflowsQuery.error instanceof Error
                ? workflowsQuery.error.message
                : String(workflowsQuery.error)}
            </span>
            <Button
              onClick={() => void workflowsQuery.refetch()}
              size='sm'
              variant='outline'
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {workflowsQuery.isLoading && workflows.length === 0 ? (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
          <Skeleton className='h-52 w-full rounded-xl' />
          <Skeleton className='h-52 w-full rounded-xl' />
          <Skeleton className='h-52 w-full rounded-xl' />
        </div>
      ) : workflows.length === 0 ? (
        <Empty className='rounded-lg border bg-card py-16'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <WorkflowIcon />
            </EmptyMedia>
            <EmptyTitle>暂无工作流</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <div className='flex items-center gap-2'>
              <Button
                data-testid='empty-import-workflow-button'
                onClick={() => setImportOpen(true)}
                size='sm'
                variant='outline'
              >
                <Upload data-icon='inline-start' />
                导入
              </Button>
              <Button onClick={openCreate} size='sm'>
                <Plus data-icon='inline-start' />
                新建工作流
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className='mb-5 flex flex-wrap items-center gap-3'>
            <InputGroup className='w-full sm:w-72'>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                onChange={(event) => setKeyword(event.target.value)}
                placeholder='搜索工作流名称'
                value={keyword}
              />
            </InputGroup>
            <ToggleGroup
              onValueChange={(value) => {
                if (
                  value === 'all' ||
                  value === 'published' ||
                  value === 'unpublished' ||
                  value === 'disabled'
                ) {
                  setStatusFilter(value)
                }
              }}
              type='single'
              value={statusFilter}
              variant='outline'
            >
              <ToggleGroupItem className='tabular-nums' value='all'>
                全部 ({counts.total})
              </ToggleGroupItem>
              <ToggleGroupItem className='tabular-nums' value='published'>
                已发布 ({counts.published})
              </ToggleGroupItem>
              <ToggleGroupItem className='tabular-nums' value='unpublished'>
                草稿 ({counts.unpublished})
              </ToggleGroupItem>
              <ToggleGroupItem className='tabular-nums' value='disabled'>
                已停用 ({counts.disabled})
              </ToggleGroupItem>
            </ToggleGroup>
            {hasFilter && (
              <Button
                className='ml-auto'
                onClick={clearFilters}
                size='sm'
                variant='ghost'
              >
                清除筛选
              </Button>
            )}
          </div>

          {filteredWorkflows.length === 0 ? (
            <Empty className='rounded-xl border bg-card'>
              <EmptyHeader>
                <EmptyMedia variant='icon'>
                  <Search />
                </EmptyMedia>
                <EmptyTitle>没有符合条件的工作流</EmptyTitle>
                <EmptyDescription>
                  换个关键词，或清除筛选查看全部工作流。
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={clearFilters} size='sm' variant='outline'>
                  清除筛选
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
              {filteredWorkflows.map((workflow) => {
                const published = workflow.publishedVersion !== null
                const canRun = published && workflow.enabled
                const preview = workflow.nodePreview ?? []
                return (
                  <Card
                    className='flex flex-col justify-between transition-colors hover:border-foreground/20'
                    key={workflow.id}
                  >
                    <CardHeader className='pb-3'>
                      <div className='flex items-start justify-between gap-2'>
                        <div className='min-w-0 flex-1'>
                          <CardTitle className='truncate text-base font-semibold'>
                            <Link
                              className='hover:underline'
                              params={{ workflowId: workflow.id }}
                              to='/workflows/$workflowId'
                            >
                              {workflow.name}
                            </Link>
                          </CardTitle>
                          {/* 无胶囊元数据行：语义色文字 + · 分隔 */}
                          <div className='mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums'>
                            {published ? (
                              <span className='font-mono font-medium text-emerald-700 dark:text-emerald-400'>
                                已发布{' '}
                                {api.formatWorkflowVersion(
                                  workflow.publishedVersion,
                                  workflow.publishedVersionLabel
                                )}
                              </span>
                            ) : (
                              <span className='font-medium text-muted-foreground'>
                                草稿未发布
                              </span>
                            )}
                            {workflow.hasUnpublishedChanges && (
                              <>
                                <span className='text-muted-foreground'>·</span>
                                <span className='font-medium text-amber-600 dark:text-amber-400'>
                                  有未发布更改
                                </span>
                              </>
                            )}
                            <span className='text-muted-foreground'>·</span>
                            <span
                              className={
                                workflow.enabled
                                  ? 'text-muted-foreground'
                                  : 'font-medium text-amber-600 dark:text-amber-400'
                              }
                            >
                              {workflow.enabled ? '已启用' : '已停用'}
                            </span>
                            {workflow.concurrencyPolicy === 'reject' && (
                              <>
                                <span className='text-muted-foreground'>·</span>
                                <span className='text-muted-foreground'>
                                  拒绝并发
                                </span>
                              </>
                            )}
                            {workflow.triggerCount !== undefined &&
                              workflow.triggerCount > 0 && (
                                <>
                                  <span className='text-muted-foreground'>
                                    ·
                                  </span>
                                  <span className='text-muted-foreground'>
                                    {workflow.triggerCount} 个触发器
                                  </span>
                                </>
                              )}
                          </div>
                        </div>

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              aria-label={`${workflow.name} 更多操作`}
                              className='-mr-1 size-7 shrink-0'
                              size='icon'
                              variant='ghost'
                            >
                              <MoreHorizontal className='size-4' />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align='end'>
                            <DropdownMenuItem
                              onClick={() => openSettings(workflow)}
                            >
                              <Settings2 className='size-4' />
                              运行设置
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void handleDuplicate(workflow)}
                            >
                              <Copy className='size-4' />
                              复制工作流
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => void handleExport(workflow)}
                            >
                              <Download className='size-4' />
                              导出工作流
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                              <Link
                                search={{ workflowId: workflow.id }}
                                to='/executions'
                              >
                                <History className='size-4' />
                                查看运行记录
                              </Link>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className='text-destructive focus:text-destructive'
                              onClick={() => setDeleteTarget(workflow)}
                            >
                              <Trash2 className='size-4' />
                              删除工作流
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </CardHeader>

                    <CardContent className='flex flex-col gap-3 pb-4'>
                      {preview.length > 0 ? (
                        <div className='flex flex-wrap items-center gap-1 rounded-md border bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground'>
                          {preview.map((step, idx) => (
                            <span
                              className='inline-flex items-center gap-1'
                              key={`${step}-${idx}`}
                            >
                              {idx > 0 && (
                                <ArrowRight className='size-3 text-muted-foreground/60' />
                              )}
                              <span className='max-w-24 truncate font-medium text-foreground/85'>
                                {step}
                              </span>
                            </span>
                          ))}
                          {workflow.nodeCount !== undefined &&
                            workflow.nodeCount > preview.length && (
                              <span className='ml-1 text-[11px] text-muted-foreground tabular-nums'>
                                +{workflow.nodeCount - preview.length}
                              </span>
                            )}
                        </div>
                      ) : (
                        <p className='text-xs text-muted-foreground'>
                          {!published
                            ? '发布后即可正式运行、配置触发器或对外开放调用。'
                            : !workflow.enabled
                              ? '当前已停用，正式运行与触发器请求将被拒绝。'
                              : '已就绪，可直接运行或通过触发器自动调度。'}
                        </p>
                      )}

                      <div className='flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums'>
                        <span>
                          更新于 {formatRelativeTime(workflow.updatedAt)}
                        </span>
                        {workflow.lastRunStatus ? (
                          <StatusIndicator status={workflow.lastRunStatus} />
                        ) : (
                          <span>尚未运行</span>
                        )}
                      </div>
                    </CardContent>

                    <CardFooter className='flex items-center justify-between gap-2 border-t pt-3'>
                      <Button className='flex-1' size='sm' asChild>
                        <Link
                          params={{ workflowId: workflow.id }}
                          to='/workflows/$workflowId'
                        >
                          <Pencil className='size-3.5' data-icon='inline-start' />
                          {published ? '编辑流程' : '继续编排'}
                        </Link>
                      </Button>
                      <Button
                        disabled={!canRun}
                        onClick={() => void openQuickRun(workflow)}
                        size='sm'
                        title={
                          !published
                            ? '请先在编辑器中发布工作流'
                            : !workflow.enabled
                              ? '工作流当前已停用'
                              : '以已发布版本启动一次运行'
                        }
                        variant='outline'
                      >
                        <Play className='size-3.5' data-icon='inline-start' />
                        运行
                      </Button>
                    </CardFooter>
                  </Card>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* 场景初始化建流弹窗 */}
      {createOpen && (
        <Suspense fallback={null}>
          <LazyCreateWorkflowDialog
            onOpenChange={setCreateOpen}
            open={createOpen}
          />
        </Suspense>
      )}

      {/* 导入工作流 JSON 弹窗 */}
      {importOpen && (
        <Suspense fallback={null}>
          <LazyImportWorkflowDialog
            onOpenChange={setImportOpen}
            open={importOpen}
          />
        </Suspense>
      )}

      {/* 运行设置弹窗 */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setSettingsTarget(null)
        }}
        open={settingsTarget !== null}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>运行设置</DialogTitle>
            <DialogDescription>
              {settingsTarget?.name} · 仅控制正式运行策略，不影响草稿测试
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field orientation='horizontal'>
              <Switch
                checked={settingsEnabled}
                disabled={savingId !== null}
                id='workflow-enabled'
                onCheckedChange={setSettingsEnabled}
              />
              <FieldContent>
                <FieldLabel htmlFor='workflow-enabled'>允许正式运行</FieldLabel>
                <FieldDescription>
                  关闭后，手动运行、触发器和外部调用都会被拒绝并留痕
                </FieldDescription>
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor='workflow-concurrency'>并发策略</FieldLabel>
              <Select
                disabled={savingId !== null}
                onValueChange={(value) =>
                  setSettingsPolicy(value as 'allow' | 'reject')
                }
                value={settingsPolicy}
              >
                <SelectTrigger className='w-full' id='workflow-concurrency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='allow'>允许并发</SelectItem>
                    <SelectItem value='reject'>拒绝并发</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                选择拒绝时，若已有运行中实例，新的正式运行会被拦截
              </FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              disabled={savingId !== null}
              onClick={() => setSettingsTarget(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              disabled={savingId !== null}
              onClick={() => void saveSettings()}
            >
              {savingId !== null && <Spinner data-icon='inline-start' />}
              保存设置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 快捷正式运行弹窗 */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setRunTarget(null)
            setRunDetail(null)
          }
        }}
        open={runTarget !== null}
      >
        <DialogContent className='sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>运行「{runTarget?.name}」</DialogTitle>
            <DialogDescription>
              基于当前正式版本{' '}
              {api.formatWorkflowVersion(
                runTarget?.publishedVersion,
                runTarget?.publishedVersionLabel
              )}{' '}
              启动运行
            </DialogDescription>
          </DialogHeader>
          {runDetailLoading ? (
            <div className='flex flex-col gap-3 py-4'>
              <Skeleton className='h-9 w-full' />
              <Skeleton className='h-9 w-full' />
            </div>
          ) : (
            <StartInputFields
              disabled={startingRun}
              errors={runConversion.errors}
              idPrefix='quick-run'
              onChange={setRunRaw}
              raw={runRaw}
              schema={runSchema}
              showErrors={runShowErrors}
            />
          )}
          <DialogFooter>
            <Button
              disabled={startingRun}
              onClick={() => setRunTarget(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              disabled={runDetailLoading || startingRun}
              onClick={() => void handleQuickRunSubmit()}
            >
              {startingRun ? (
                <Spinner data-icon='inline-start' />
              ) : (
                <Play className='size-3.5' data-icon='inline-start' />
              )}
              立即运行
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除工作流二次确认 */}
      <ConfirmDialog
        cancelBtnText='取消'
        confirmText='确认删除'
        desc={
          deleteTarget &&
          (deleteTarget.publishedVersion !== null ||
            (deleteTarget.triggerCount ?? 0) > 0)
            ? `「${deleteTarget.name}」${
                deleteTarget.publishedVersion !== null ? '已发布上线' : ''
              }${
                (deleteTarget.triggerCount ?? 0) > 0
                  ? `且关联 ${deleteTarget.triggerCount} 个触发器`
                  : ''
              }，删除后关联的定时触发器与开放能力将一并失效且不可撤销。`
            : `删除后「${deleteTarget?.name ?? ''}」将从工作流列表中移除，且不可撤销。`
        }
        destructive
        handleConfirm={() => void handleDelete()}
        isLoading={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        open={deleteTarget !== null}
        title='删除工作流'
      />
    </Main>
  )
}
