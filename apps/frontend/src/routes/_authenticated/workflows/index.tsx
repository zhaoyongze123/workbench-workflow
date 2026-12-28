import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  Download,
  History,
  LayoutGrid,
  List,
  MoreHorizontal,
  Play,
  Plus,
  Search,
  Settings2,
  Trash2,
  Upload,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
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
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import {
  DataTableColumnHeader,
  DataTablePagination,
} from '@/components/data-table'
import {
  AnimatedIconTrigger,
  AnimatedPencilIcon,
  AnimatedPlayIcon,
  AnimatedPlusIcon,
  AnimatedRefreshIcon,
  AnimatedUploadIcon,
} from '@/components/animate-icons'
import {
  AnimatedSegmentedControl,
  EASE_SMOOTH,
  MotionSpotlightCard,
} from '@/components/motion'
import { Main } from '@/components/layout/main'
import { StatusIndicator } from '@/components/status-indicator'
import { cn } from '@/lib/utils'
import {
  invalidateRunData,
  invalidateWorkflowData,
  useAgentReferencesQuery,
  useAgentsQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import { formatRelativeTime } from '@/features/operations/run-status'
import {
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
type ViewMode = 'card' | 'table'
type SortMode = 'updatedAt' | 'name' | 'published'

const VIEW_STORAGE_KEY = 'workbench-workflow:workflows-view'
const CARD_PAGE_SIZE = 12

/** 流程中心：双视图切换（卡片/表格）、排序分页、HoverCard 速览与快捷操作 */
function WorkflowsListPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const workflowsQuery = useWorkflowsQuery()
  const workflows = workflowsQuery.data ?? []
  const agentReferencesQuery = useAgentReferencesQuery()
  const agentsQuery = useAgentsQuery()

  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [agentFilter, setAgentFilter] = useState<string | null>(null)
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false)
  const [sortMode, setSortMode] = useState<SortMode>('updatedAt')
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem(VIEW_STORAGE_KEY) === 'table'
        ? 'table'
        : 'card'
    } catch {
      return 'card'
    }
  })
  const [cardPage, setCardPage] = useState(1)
  const [sorting, setSorting] = useState<SortingState>([])
  const [refreshSuccess, setRefreshSuccess] = useState(false)

  useEffect(() => {
    if (!refreshSuccess) return
    const timer = window.setTimeout(() => setRefreshSuccess(false), 1200)
    return () => window.clearTimeout(timer)
  }, [refreshSuccess])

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
  const runRequest = useRef(0)
  const [runDetail, setRunDetail] =
    useState<api.WorkflowDraftResponse | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [runRaw, setRunRaw] = useState<StartInputRaw>({})
  const [runShowErrors, setRunShowErrors] = useState(false)
  const [startingRun, setStartingRun] = useState(false)

  const agentFilterOptions = useMemo(() => {
    const refs = agentReferencesQuery.data?.references ?? []
    const workflowIdsByAgent = new Map<string, Set<string>>()
    for (const ref of refs) {
      const code = ref.agentCode.trim()
      if (!code) continue
      let set = workflowIdsByAgent.get(code)
      if (!set) {
        set = new Set<string>()
        workflowIdsByAgent.set(code, set)
      }
      set.add(ref.workflowId)
    }
    const nameMap = new Map(
      (agentsQuery.data ?? []).map((agent) => [agent.code, agent.name])
    )
    return Array.from(workflowIdsByAgent.entries())
      .map(([code, wfIds]) => ({
        code,
        label: nameMap.get(code) ?? code,
        workflowIds: wfIds,
        count: wfIds.size,
      }))
      .sort(
        (a, b) =>
          b.count - a.count || a.label.localeCompare(b.label, 'zh-CN')
      )
  }, [agentReferencesQuery.data?.references, agentsQuery.data])

  const selectedAgentOption = useMemo(
    () => agentFilterOptions.find((item) => item.code === agentFilter) ?? null,
    [agentFilter, agentFilterOptions]
  )

  const filteredWorkflows = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    const list = workflows.filter((workflow) => {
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
      if (agentFilter) {
        if (!selectedAgentOption?.workflowIds.has(workflow.id)) return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      if (sortMode === 'name') {
        return a.name.localeCompare(b.name, 'zh-CN')
      }
      if (sortMode === 'published') {
        const aPub = a.publishedVersion !== null ? 1 : 0
        const bPub = b.publishedVersion !== null ? 1 : 0
        if (aPub !== bPub) return bPub - aPub
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    })
  }, [
    agentFilter,
    keyword,
    selectedAgentOption,
    sortMode,
    statusFilter,
    workflows,
  ])

  const cardTotalPages = Math.max(
    1,
    Math.ceil(filteredWorkflows.length / CARD_PAGE_SIZE)
  )
  const safeCardPage = Math.min(cardPage, cardTotalPages)
  const pagedCardWorkflows = filteredWorkflows.slice(
    (safeCardPage - 1) * CARD_PAGE_SIZE,
    safeCardPage * CARD_PAGE_SIZE
  )

  const columns = useMemo<ColumnDef<api.WorkflowSummary>[]>(
    () => [
      {
        accessorKey: 'name',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='工作流' />
        ),
        cell: ({ row }) => {
          const wf = row.original
          const published = wf.publishedVersion !== null
          return (
            <HoverCard openDelay={300}>
              <HoverCardTrigger asChild>
                <div className='flex min-w-0 items-center gap-2'>
                  <span className='max-w-64 truncate font-medium hover:underline'>
                    {wf.name}
                  </span>
                  {wf.hasUnpublishedChanges && (
                    <Badge className='h-4 px-1 text-[10px]' variant='secondary'>
                      待发布
                    </Badge>
                  )}
                </div>
              </HoverCardTrigger>
              <HoverCardContent align='start' className='w-64 space-y-2 text-xs'>
                <div className='flex items-center justify-between gap-2'>
                  <span className='font-medium'>{wf.name}</span>
                  <Badge variant={wf.enabled ? 'default' : 'secondary'}>
                    {wf.enabled ? '已启用' : '已停用'}
                  </Badge>
                </div>
                <div className='text-muted-foreground tabular-nums'>
                  版本：
                  {published
                    ? api.formatWorkflowVersion(
                        wf.publishedVersion,
                        wf.publishedVersionLabel
                      )
                    : '草稿未发布'}
                  {wf.triggerCount ? ` · ${wf.triggerCount} 个触发器` : ''}
                </div>
                <div className='text-muted-foreground'>
                  最近更新：{formatRelativeTime(wf.updatedAt)}
                </div>
              </HoverCardContent>
            </HoverCard>
          )
        },
      },
      {
        id: 'version',
        accessorFn: (row) => row.publishedVersion ?? -1,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='版本状态' />
        ),
        cell: ({ row }) => {
          const wf = row.original
          return wf.publishedVersion !== null ? (
            <span className='font-mono text-xs font-medium text-emerald-700 dark:text-emerald-400'>
              {api.formatWorkflowVersion(
                wf.publishedVersion,
                wf.publishedVersionLabel
              )}
            </span>
          ) : (
            <span className='text-xs text-muted-foreground'>草稿</span>
          )
        },
      },
      {
        accessorKey: 'enabled',
        header: '启用状态',
        cell: ({ row }) => (
          <Badge variant={row.original.enabled ? 'outline' : 'secondary'}>
            {row.original.enabled ? '已启用' : '已停用'}
          </Badge>
        ),
      },
      {
        id: 'lastProductionRun',
        accessorFn: (row) => row.lastProductionRun?.createdAt ?? '',
        header: '最近正式运行',
        cell: ({ row }) => {
          const run = row.original.lastProductionRun
          if (!run) {
            return (
              <span className='text-xs text-muted-foreground'>暂无正式运行</span>
            )
          }
          return (
            <Link
              className='flex min-w-28 flex-col items-start gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              onClick={(event) => event.stopPropagation()}
              search={{ workflowId: row.original.id, runId: run.runId }}
              to='/executions'
            >
              {run.status ? (
                <StatusIndicator status={run.status} />
              ) : (
                <span className='text-xs text-muted-foreground'>状态无法确认</span>
              )}
              <span className='text-[11px] text-muted-foreground tabular-nums'>
                {formatRelativeTime(run.createdAt)}
              </span>
            </Link>
          )
        },
      },
      {
        id: 'updatedAt',
        accessorFn: (row) => new Date(row.updatedAt).getTime(),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='更新时间' />
        ),
        cell: ({ row }) => (
          <span className='text-xs text-muted-foreground tabular-nums'>
            {formatRelativeTime(row.original.updatedAt)}
          </span>
        ),
      },
      {
        id: 'actions',
        cell: ({ row }) => {
          const wf = row.original
          const canRun = wf.publishedVersion !== null && wf.enabled
          return (
            <div
              className='flex items-center justify-end gap-1'
              onClick={(event) => event.stopPropagation()}
            >
              <AnimatedIconTrigger asChild>
                <Button
                  disabled={!canRun}
                  onClick={() => void openQuickRun(wf)}
                  size='sm'
                  variant='outline'
                >
                  <AnimatedPlayIcon className='size-3.5' />
                  运行
                </Button>
              </AnimatedIconTrigger>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    aria-label={`${wf.name} 更多操作`}
                    className='size-8'
                    size='icon'
                    variant='ghost'
                  >
                    <MoreHorizontal className='size-4' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end'>
                  <DropdownMenuItem onClick={() => openSettings(wf)}>
                    <Settings2 className='size-4' />
                    运行设置
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void handleDuplicate(wf)}>
                    <Copy className='size-4' />
                    复制工作流
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void handleExport(wf)}>
                    <Download className='size-4' />
                    导出工作流
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link search={{ workflowId: wf.id }} to='/executions'>
                      <History className='size-4' />
                      查看运行记录
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className='text-destructive focus:text-destructive'
                    onClick={() => setDeleteTarget(wf)}
                  >
                    <Trash2 className='size-4' />
                    删除工作流
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const table = useReactTable({
    data: filteredWorkflows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  })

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

  const hasFilter =
    keyword.trim().length > 0 || statusFilter !== 'all' || agentFilter !== null

  const clearFilters = () => {
    setKeyword('')
    setStatusFilter('all')
    setAgentFilter(null)
    setCardPage(1)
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
    const requestId = ++runRequest.current
    setRunDetail(null)
    setRunRaw({})
    setRunShowErrors(false)
    setRunDetailLoading(true)
    try {
      const detail = await api.getWorkflow(workflow.id)
      if (requestId !== runRequest.current) return
      if (!detail.publishedVersion || !detail.publishedInputSchema) throw new Error('正式版本不可用')
      setRunDetail(detail)
      setRunTarget((current) =>
        current && current.id === detail.id
          ? {
              ...current,
              publishedVersion: detail.publishedVersion,
              publishedVersionLabel: detail.publishedVersionLabel,
            }
          : current
      )
      setRunRaw(initialRawValues(detail.publishedInputSchema ?? []))
    } catch (err) {
      if (requestId !== runRequest.current) return
      toast.error(
        `读取输入定义失败：${err instanceof Error ? err.message : String(err)}`
      )
      setRunTarget(null)
    } finally {
      if (requestId === runRequest.current) setRunDetailLoading(false)
    }
  }

  const runSchema = useMemo(
    () => runDetail?.publishedInputSchema ?? [],
    [runDetail]
  )
  const runConversion = useMemo(
    () => rawToStartInput(runSchema, runRaw),
    [runSchema, runRaw]
  )

  const handleQuickRunSubmit = async () => {
    if (!runTarget || runDetail?.id !== runTarget.id || !runDetail.publishedVersion) return
    setRunShowErrors(true)
    if (!runConversion.valid) return
    setStartingRun(true)
    try {
      const started = await api.startWorkflowRun(
        runTarget.id,
        runConversion.value,
        runDetail.publishedVersion
      )
      await invalidateRunData(queryClient, started.runId)
      toast.success(`已启动「${runTarget.name}」${api.formatWorkflowVersion(started.workflowVersion, runDetail.publishedVersionLabel)}`)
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
          <AnimatedIconTrigger
            asChild
            state={
              workflowsQuery.isFetching
                ? 'loading'
                : refreshSuccess
                  ? 'done'
                  : 'idle'
            }
          >
            <Button
              disabled={workflowsQuery.isFetching}
              onClick={() =>
                void workflowsQuery.refetch().then((res) => {
                  if (!res.isError) setRefreshSuccess(true)
                })
              }
              size='sm'
              variant='outline'
            >
              <AnimatedRefreshIcon className='size-3.5' />
              刷新
            </Button>
          </AnimatedIconTrigger>
          <AnimatedIconTrigger asChild>
            <Button
              data-testid='import-workflow-button'
              onClick={() => setImportOpen(true)}
              size='sm'
              variant='outline'
            >
              <AnimatedUploadIcon className='size-3.5' />
              导入
            </Button>
          </AnimatedIconTrigger>
          <AnimatedIconTrigger asChild>
            <Button onClick={openCreate} size='sm'>
              <AnimatedPlusIcon className='size-3.5' />
              新建工作流
            </Button>
          </AnimatedIconTrigger>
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
            <AnimatedSegmentedControl
              layoutId='workflows-status-filter'
              onValueChange={setStatusFilter}
              options={[
                { value: 'all', label: `全部 (${counts.total})` },
                { value: 'published', label: `已发布 (${counts.published})` },
                {
                  value: 'unpublished',
                  label: `草稿 (${counts.unpublished})`,
                },
                { value: 'disabled', label: `已停用 (${counts.disabled})` },
              ]}
              value={statusFilter}
            />
            {(agentFilterOptions.length > 0 || agentFilter !== null) && (
              <Popover
                onOpenChange={setAgentPopoverOpen}
                open={agentPopoverOpen}
              >
                <PopoverTrigger asChild>
                  <Button
                    className='h-8 border-dashed'
                    data-testid='workflows-agent-filter'
                    size='sm'
                    variant='outline'
                  >
                    <Bot className='size-3.5' />
                    Agent
                    {agentFilter && (
                      <>
                        <Separator
                          className='mx-1.5 h-4'
                          orientation='vertical'
                        />
                        <Badge
                          className='max-w-32 truncate rounded-sm px-1.5 font-normal'
                          variant='secondary'
                        >
                          {selectedAgentOption?.label ?? agentFilter}
                        </Badge>
                      </>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align='start' className='w-60 p-0'>
                  <Command>
                    <CommandInput placeholder='筛选 Agent…' />
                    <CommandList>
                      <CommandEmpty>无匹配 Agent</CommandEmpty>
                      <CommandGroup>
                        {agentFilterOptions.map((option) => {
                          const active = option.code === agentFilter
                          return (
                            <CommandItem
                              key={option.code}
                              onSelect={() => {
                                setAgentFilter(active ? null : option.code)
                                setCardPage(1)
                                setAgentPopoverOpen(false)
                              }}
                              value={`${option.label} ${option.code}`}
                            >
                              <div
                                className={cn(
                                  'flex size-4 items-center justify-center rounded-sm border border-primary',
                                  active
                                    ? 'bg-primary text-primary-foreground'
                                    : 'opacity-50 [&_svg]:invisible'
                                )}
                              >
                                <Check className='size-3.5 text-background' />
                              </div>
                              <span className='min-w-0 flex-1 truncate'>
                                {option.label}
                              </span>
                              <span className='ms-auto font-mono text-xs text-muted-foreground tabular-nums'>
                                {option.count}
                              </span>
                            </CommandItem>
                          )
                        })}
                      </CommandGroup>
                      {agentFilter && (
                        <>
                          <CommandSeparator />
                          <CommandGroup>
                            <CommandItem
                              className='justify-center text-center'
                              onSelect={() => {
                                setAgentFilter(null)
                                setCardPage(1)
                                setAgentPopoverOpen(false)
                              }}
                            >
                              清除筛选
                            </CommandItem>
                          </CommandGroup>
                        </>
                      )}
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            )}
            {hasFilter && (
              <Button onClick={clearFilters} size='sm' variant='ghost'>
                清除筛选
              </Button>
            )}
            <div className='ml-auto flex items-center gap-2'>
              <Select
                onValueChange={(value) => setSortMode(value as SortMode)}
                value={sortMode}
              >
                <SelectTrigger className='h-8 w-32 text-xs'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='updatedAt'>最近更新</SelectItem>
                    <SelectItem value='name'>名称排序</SelectItem>
                    <SelectItem value='published'>已发布优先</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <AnimatedSegmentedControl
                layoutId='workflows-view-mode'
                onValueChange={(value) => {
                  setViewMode(value)
                  try {
                    localStorage.setItem(VIEW_STORAGE_KEY, value)
                  } catch {
                    // ignore storage error
                  }
                }}
                options={[
                  {
                    value: 'card',
                    ariaLabel: '卡片视图',
                    label: <LayoutGrid className='size-4' />,
                  },
                  {
                    value: 'table',
                    ariaLabel: '表格视图',
                    label: <List className='size-4' />,
                  },
                ]}
                value={viewMode}
              />
            </div>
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
            <AnimatePresence mode='wait'>
              {viewMode === 'table' ? (
                <motion.div
                  animate={{ opacity: 1, y: 0 }}
                  className='flex flex-col gap-4'
                  exit={{ opacity: 0, y: -4 }}
                  initial={{ opacity: 0, y: 4 }}
                  key='table-view'
                  transition={{ duration: 0.16, ease: EASE_SMOOTH }}
                >
                  <div className='overflow-hidden rounded-lg border bg-card'>
                    <Table>
                      <TableHeader>
                        {table.getHeaderGroups().map((headerGroup) => (
                          <TableRow key={headerGroup.id}>
                            {headerGroup.headers.map((header) => (
                              <TableHead key={header.id}>
                                {header.isPlaceholder
                                  ? null
                                  : flexRender(
                                      header.column.columnDef.header,
                                      header.getContext()
                                    )}
                              </TableHead>
                            ))}
                          </TableRow>
                        ))}
                      </TableHeader>
                      <TableBody>
                        {table.getRowModel().rows.map((row) => (
                          <TableRow
                            className='cursor-pointer'
                            key={row.id}
                            onClick={() =>
                              void navigate({
                                to: '/workflows/$workflowId',
                                params: { workflowId: row.original.id },
                              })
                            }
                          >
                            {row.getVisibleCells().map((cell) => (
                              <TableCell key={cell.id}>
                                {flexRender(
                                  cell.column.columnDef.cell,
                                  cell.getContext()
                                )}
                              </TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <DataTablePagination
                    table={table}
                    totalCount={filteredWorkflows.length}
                  />
                </motion.div>
              ) : (
                <motion.div
                  animate={{ opacity: 1, y: 0 }}
                  className='flex flex-col gap-4'
                  exit={{ opacity: 0, y: -4 }}
                  initial={{ opacity: 0, y: 4 }}
                  key='card-view'
                  transition={{ duration: 0.16, ease: EASE_SMOOTH }}
                >
                  <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
                    {pagedCardWorkflows.map((workflow, index) => {
                      const published = workflow.publishedVersion !== null
                      const canRun = published && workflow.enabled
                      const preview = workflow.nodePreview ?? []
                      return (
                        <MotionSpotlightCard
                          delay={Math.min(index * 0.03, 0.18)}
                          key={workflow.id}
                          layout='position'
                        >
                          <Card className='flex h-full flex-col justify-between transition-colors hover:border-foreground/20'>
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
                        {workflow.lastProductionRun ? (
                          <Link
                            className='inline-flex min-w-0 flex-wrap items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                            onClick={(event) => event.stopPropagation()}
                            search={{
                              workflowId: workflow.id,
                              runId: workflow.lastProductionRun.runId,
                            }}
                            to='/executions'
                          >
                            <span>最近正式运行</span>
                            {workflow.lastProductionRun.status ? (
                              <StatusIndicator
                                status={workflow.lastProductionRun.status}
                              />
                            ) : (
                              <span className='truncate'>状态无法确认</span>
                            )}
                            <span className='shrink-0'>
                              {formatRelativeTime(
                                workflow.lastProductionRun.createdAt
                              )}
                            </span>
                          </Link>
                        ) : (
                          <span>暂无正式运行</span>
                        )}
                      </div>
                    </CardContent>

                    <CardFooter className='flex items-center justify-between gap-2 border-t pt-3'>
                      <AnimatedIconTrigger asChild>
                        <Button className='flex-1' size='sm' asChild>
                          <Link
                            params={{ workflowId: workflow.id }}
                            to='/workflows/$workflowId'
                          >
                            <AnimatedPencilIcon className='size-3.5' />
                            {published ? '编辑流程' : '继续编排'}
                          </Link>
                        </Button>
                      </AnimatedIconTrigger>
                      <AnimatedIconTrigger asChild>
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
                          <AnimatedPlayIcon className='size-3.5' />
                          运行
                        </Button>
                      </AnimatedIconTrigger>
                      </CardFooter>
                    </Card>
                  </MotionSpotlightCard>
                      )
                    })}
                  </div>
                  {cardTotalPages > 1 && (
                    <div className='flex items-center justify-between gap-2'>
                      <span className='text-xs text-muted-foreground tabular-nums'>
                        共 {filteredWorkflows.length} 条 · 第 {safeCardPage} /{' '}
                        {cardTotalPages} 页
                      </span>
                      <div className='flex items-center gap-2'>
                        <Button
                          disabled={safeCardPage <= 1}
                          onClick={() =>
                            setCardPage((prev) => Math.max(1, prev - 1))
                          }
                          size='sm'
                          variant='outline'
                        >
                          上一页
                        </Button>
                        <Button
                          disabled={safeCardPage >= cardTotalPages}
                          onClick={() =>
                            setCardPage((prev) =>
                              Math.min(cardTotalPages, prev + 1)
                            )
                          }
                          size='sm'
                          variant='outline'
                        >
                          下一页
                        </Button>
                      </div>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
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
