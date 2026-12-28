import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Cross2Icon, PlusCircledIcon } from '@radix-ui/react-icons'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table'
import {
  schemaFieldSchema,
  type SchemaField,
} from '@workbench-workflow/contracts'
import {
  CheckIcon,
  ChevronDown,
  Copy,
  Eye,
  MoreHorizontal,
  Play,
  RotateCcw,
  Square,
  UserCheck,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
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
import { Checkbox } from '@/components/ui/checkbox'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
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
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  AnimatedIconTrigger,
  AnimatedRefreshIcon,
  AnimatedRotateCcwIcon,
  type AnimatedIconState,
} from '@/components/animate-icons'
import {
  DataTableBulkActions,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableViewOptions,
} from '@/components/data-table'
import { Main } from '@/components/layout/main'
import { EASE_SMOOTH } from '@/components/motion'
import { RichResultView } from '@/components/rich-result-view'
import { StatusIndicator } from '@/components/status-indicator'
import * as opsApi from '@/features/operations/api'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import { HumanOutputForm } from '@/features/operations/human-output-form'
import {
  invalidateRunData,
  useGlobalRunsQuery,
  useRunDetailQuery,
  useRunEventsQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import {
  durationBetween,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  isActiveRunStatus,
  sourceLabel,
} from '@/features/operations/run-status'
import { getStartSchema } from '@/features/operations/start-input-form'
import { useRerun, type StartRerun } from '@/features/operations/use-rerun'
import { useRunStream } from '@/features/operations/use-run-stream'
import * as workflowsApi from '@/features/workflows/api/workflows-api'
import {
  ExecutionDetailSheet,
  type ExecutionDetailTab,
} from './execution-detail-sheet'

export interface ExecutionsSearch {
  status?: string
  workflowId?: string
  kind?: string
  source?: string
  from?: string
  to?: string
  keyword?: string
  runId?: string
  page?: number
  pageSize?: number
}

type DetailTab = ExecutionDetailTab

interface ExecutionsPageProps {
  search: ExecutionsSearch
  onSearchChange: (next: ExecutionsSearch) => void
}

const DEFAULT_PAGE_SIZE = 10

const STATUS_OPTIONS = [
  { value: 'RUNNING', label: '运行中' },
  { value: 'WAITING_HUMAN', label: '等待人工确认' },
  { value: 'PAUSED', label: '已暂停' },
  { value: 'COMPLETED', label: '已完成' },
  { value: 'FAILED', label: '失败' },
  { value: 'TIMED_OUT', label: '超时' },
  { value: 'UNKNOWN', label: '状态未知' },
  { value: 'UNSUCCESSFUL', label: '失败与超时' },
  { value: 'TERMINATED', label: '已终止' },
]

const SOURCE_OPTIONS = [
  { value: 'manual', label: '手动运行' },
  { value: 'trigger', label: '触发器' },
  { value: 'webhook', label: 'Webhook' },
  { value: 'schedule', label: '定时调度' },
  { value: 'rerun', label: '重新执行' },
  { value: 'capability', label: '能力调用' },
]

function isPendingHumanTask(task: workflowsApi.RunTaskView): boolean {
  return (
    task.taskType === 'HUMAN' &&
    (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED') &&
    Boolean(task.taskId)
  )
}

function SingleFacetFilter({
  title,
  value,
  options,
  onChange,
}: {
  title: string
  value?: string
  options: Array<{ value: string; label: string }>
  onChange: (next?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find((item) => item.value === value)
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button className='h-8 border-dashed' size='sm' variant='outline'>
          <PlusCircledIcon className='size-4' />
          {title}
          {selected && (
            <>
              <Separator className='mx-1.5 h-4' orientation='vertical' />
              <Badge
                className='rounded-sm px-1.5 font-normal'
                variant='secondary'
              >
                {selected.label}
              </Badge>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-52 p-0'>
        <Command>
          <CommandInput placeholder={title} />
          <CommandList>
            <CommandEmpty>无匹配项</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const active = option.value === value
                return (
                  <CommandItem
                    key={option.value}
                    onSelect={() => {
                      onChange(active ? undefined : option.value)
                      setOpen(false)
                    }}
                  >
                    <div
                      className={cn(
                        'flex size-4 items-center justify-center rounded-sm border border-primary',
                        active
                          ? 'bg-primary text-primary-foreground'
                          : 'opacity-50 [&_svg]:invisible'
                      )}
                    >
                      <CheckIcon className='size-3.5 text-background' />
                    </div>
                    <span className='truncate'>{option.label}</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
            {value && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    className='justify-center text-center'
                    onSelect={() => {
                      onChange(undefined)
                      setOpen(false)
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
  )
}

/** 执行中心：shadcn DataTable 控制台 + 分面筛选 + 批量操作 + 完整分页 + 实时详情抽屉 */
export function ExecutionsPage({
  search,
  onSearchChange,
}: ExecutionsPageProps) {
  const queryClient = useQueryClient()
  const pageSize = search.pageSize ?? DEFAULT_PAGE_SIZE
  const currentPage = Math.max(1, search.page ?? 1)
  const offset = (currentPage - 1) * pageSize

  const [keyword, setKeyword] = useState(search.keyword ?? '')
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  const [rowSelection, setRowSelection] = useState<Record<string, boolean>>({})
  const [bulkCancelOpen, setBulkCancelOpen] = useState(false)
  const [bulkActing, setBulkActing] = useState(false)
  const [rerunResults, setRerunResults] = useState<
    Array<{
      runId: string
      name: string
      status: 'pending' | 'running' | 'success' | 'failed' | 'skipped'
      message?: string
    }>
  >([])
  const [rerunReportOpen, setRerunReportOpen] = useState(false)
  const [refreshSuccess, setRefreshSuccess] = useState(false)

  useEffect(() => {
    if (!refreshSuccess) return
    const timer = window.setTimeout(() => setRefreshSuccess(false), 1200)
    return () => window.clearTimeout(timer)
  }, [refreshSuccess])

  const [detailTab, setDetailTab] = useState<DetailTab>('overview')
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [acting, setActing] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)

  const [humanTask, setHumanTask] = useState<{
    taskId: string
    nodeName: string
    outputSchema: SchemaField[]
    inputData: Record<string, unknown>
  } | null>(null)
  const [humanOutput, setHumanOutput] = useState<Record<string, unknown>>({})
  const [humanValid, setHumanValid] = useState(true)
  const [submittingHuman, setSubmittingHuman] = useState(false)

  const workflowsQuery = useWorkflowsQuery()
  const workflows = workflowsQuery.data ?? []
  const { request: requestRerun, confirmation } = useRerun(workflows)

  const filters = useMemo<opsApi.GlobalRunFilters>(
    () => ({
      status: search.status,
      workflowId: search.workflowId,
      kind: search.kind,
      source: search.source,
      from: search.from,
      to: search.to,
      keyword: search.keyword,
      limit: pageSize,
      offset,
    }),
    [
      search.status,
      search.workflowId,
      search.kind,
      search.source,
      search.from,
      search.to,
      search.keyword,
      pageSize,
      offset,
    ]
  )

  const runsQuery = useGlobalRunsQuery(filters)
  const items = useMemo(
    () => runsQuery.data?.items ?? [],
    [runsQuery.data?.items]
  )
  const total = runsQuery.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const visibleItems = items

  const activeRunId = search.runId ?? null
  const detailOpen = Boolean(activeRunId)
  const streamActiveRef = useRef(false)
  const detailQuery = useRunDetailQuery(activeRunId, {
    pollingEnabled: () => !streamActiveRef.current,
  })
  const detail = detailQuery.data ?? null
  const detailIsActive = detail ? isActiveRunStatus(detail.status) : false
  const streamState = useRunStream(activeRunId, {
    enabled: detailOpen && detailIsActive,
  })
  useEffect(() => {
    streamActiveRef.current =
      streamState === 'live' || streamState === 'connecting'
  }, [streamState])
  const eventsQuery = useRunEventsQuery(activeRunId, detailIsActive, {
    enabled: detailOpen && detailTab === 'events',
  })
  const events = eventsQuery.data ?? []
  const workflowSnapshot = detail?.definitionSnapshot ?? null

  useEffect(() => {
    setKeyword(search.keyword ?? '')
  }, [search.keyword])

  useEffect(() => {
    const next = keyword.trim()
    if (next === (search.keyword ?? '')) return
    const timer = window.setTimeout(() => {
      setRowSelection({})
      onSearchChange({ ...search, keyword: next || undefined, page: 1 })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [keyword, search, onSearchChange])

  useEffect(() => {
    setRowSelection({})
  }, [
    search.page,
    search.pageSize,
    search.status,
    search.workflowId,
    search.kind,
    search.source,
    search.from,
    search.to,
    search.keyword,
  ])

  const updateFilter = (patch: Partial<ExecutionsSearch>) => {
    setRowSelection({})
    onSearchChange({ ...search, ...patch, page: 1 })
  }

  const clearFilters = () => {
    setKeyword('')
    setRowSelection({})
    onSearchChange({ pageSize: search.pageSize })
  }

  const openDetail = useCallback(
    (runId: string, tab: DetailTab = 'overview') => {
      setDetailTab(tab)
      setFocusedNodeId(null)
      if (search.runId !== runId) {
        onSearchChange({ ...search, runId })
      }
    },
    [onSearchChange, search]
  )

  const handleAction = useCallback(
    async (
      action: 'cancel' | 'pause' | 'resume' | 'retry' | 'rerun',
      targetRunId?: string
    ) => {
      const runId = targetRunId ?? detail?.runId
      if (!runId) return
      if (action === 'rerun') {
        const run = items.find((item) => item.runId === runId) ?? detail
        if (!run || run.runId !== runId || run.kind !== 'production') return
        requestRerun(run, async (start) => {
          setActing('rerun')
          try {
            const result = await start(runId)
            await invalidateRunData(queryClient, result.runId)
            toast.success('已启动新的运行', {
              action: {
                label: '查看新运行',
                onClick: () => openDetail(result.runId),
              },
            })
          } catch (err) {
            toast.error(err instanceof Error ? err.message : String(err))
          } finally {
            setActing(null)
          }
        })
        return
      }
      setActing(action)
      try {
        await opsApi.controlRun(runId, action)
        await invalidateRunData(queryClient, runId)
        toast.success(
          action === 'cancel'
            ? '已请求取消运行'
            : action === 'pause'
              ? '已暂停运行'
              : action === 'resume'
                ? '已恢复运行'
                : '已请求在原运行中重试失败步骤'
        )
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      } finally {
        setActing(null)
        setCancelOpen(false)
      }
    },
    [detail, items, openDetail, queryClient, requestRerun]
  )

  const resolveNodeLabel = (nodeId: string): string => {
    const node = workflowSnapshot?.canvas.nodes.find(
      (item) => item.id === nodeId
    )
    return node?.label ?? nodeId
  }

  const openHumanDialog = (task: {
    taskId: string
    referenceTaskName: string | null
    inputData: Record<string, unknown>
  }) => {
    const taskSchema = schemaFieldSchema
      .array()
      .safeParse(task.inputData.outputSchema)
    const nodeId = task.referenceTaskName
      ? task.referenceTaskName.replace(/(__\d+)+$/, '')
      : ''
    const nodeConfig = workflowSnapshot?.business.nodes[nodeId]
    const humanConfig =
      nodeConfig && nodeConfig.kind === 'human' ? nodeConfig : undefined
    setHumanTask({
      taskId: task.taskId,
      nodeName: resolveNodeLabel(nodeId) || task.taskId,
      outputSchema: taskSchema.success
        ? taskSchema.data
        : (humanConfig?.outputSchema ?? []),
      inputData: task.inputData,
    })
    setHumanOutput({})
    setHumanValid(true)
  }

  const submitHumanTask = async () => {
    if (!detail || !humanTask) return
    if (!humanValid) {
      toast.error('请先修正表单中的错误')
      return
    }
    setSubmittingHuman(true)
    try {
      await workflowsApi.completeHumanTask(
        detail.runId,
        humanTask.taskId,
        humanOutput
      )
      await invalidateRunData(queryClient, detail.runId)
      toast.success('已提交，流程继续执行')
      setHumanTask(null)
    } catch (err) {
      toast.error(
        `提交人工任务失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setSubmittingHuman(false)
    }
  }

  const columns = useMemo<ColumnDef<workflowsApi.RunView>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => (
          <Checkbox
            aria-label='全选当前页'
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && 'indeterminate')
            }
            onCheckedChange={(value) =>
              table.toggleAllPageRowsSelected(!!value)
            }
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label={`选择运行 ${row.original.runId}`}
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            onClick={(event) => event.stopPropagation()}
          />
        ),
        enableSorting: false,
        enableHiding: false,
      },
      {
        accessorKey: 'workflowName',
        meta: { label: '工作流' },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='工作流' />
        ),
        cell: ({ row }) => {
          const run = row.original
          return (
            <div className='flex min-w-0 flex-col gap-0.5'>
              <div className='flex items-center gap-2'>
                <span className='max-w-60 truncate font-medium'>
                  {run.workflowName ?? run.workflowId}
                </span>
                <Badge
                  className='h-4 px-1 text-[10px] tabular-nums'
                  variant='outline'
                >
                  v{run.versionLabel ?? run.workflowVersion}
                </Badge>
              </div>
              <span
                className='max-w-60 truncate text-xs text-muted-foreground'
                title={run.businessIdentifier ?? run.runId}
              >
                {run.businessIdentifier || run.runId.slice(0, 12)}
              </span>
            </div>
          )
        },
      },
      {
        accessorKey: 'status',
        meta: { label: '状态' },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='状态' />
        ),
        cell: ({ row }) => {
          const run = row.original
          const pendingHumans = run.tasks.filter((task) =>
            isPendingHumanTask(task)
          ).length
          return (
            <div className='flex flex-col items-start gap-1'>
              <StatusIndicator status={run.status} />
              {pendingHumans > 0 && (
                <button
                  className='inline-flex items-center gap-1 text-xs font-medium text-amber-600 hover:underline dark:text-amber-400'
                  onClick={(event) => {
                    event.stopPropagation()
                    openDetail(run.runId, 'tasks')
                  }}
                  type='button'
                >
                  <UserCheck className='size-3' />
                  {pendingHumans} 项待处理
                </button>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: 'source',
        meta: { label: '类型与来源' },
        header: '类型与来源',
        cell: ({ row }) => {
          const run = row.original
          return (
            <div className='flex items-center gap-1.5 text-xs'>
              <Badge variant={run.kind === 'test' ? 'secondary' : 'outline'}>
                {run.kind === 'test' ? '草稿测试' : '正式运行'}
              </Badge>
              <span className='text-muted-foreground'>
                {sourceLabel(run.source)}
              </span>
            </div>
          )
        },
      },
      {
        id: 'createdAt',
        accessorFn: (row) => new Date(row.createdAt).getTime(),
        meta: { label: '开始时间' },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='开始时间' />
        ),
        cell: ({ row }) => (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className='text-xs text-muted-foreground tabular-nums'>
                {formatRelativeTime(row.original.createdAt)}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {formatDateTime(row.original.createdAt)}
            </TooltipContent>
          </Tooltip>
        ),
      },
      {
        id: 'duration',
        accessorFn: (row) => durationBetween(row.startTime, row.endTime) ?? -1,
        meta: { label: '耗时 / 步骤' },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title='耗时 / 步骤' />
        ),
        cell: ({ row }) => {
          const run = row.original
          const duration = durationBetween(run.startTime, run.endTime)
          return (
            <span className='text-xs text-muted-foreground tabular-nums'>
              {duration !== null ? formatDuration(duration) : '—'} ·{' '}
              {run.tasks.length} 步
            </span>
          )
        },
      },
      {
        id: 'actions',
        enableHiding: false,
        cell: ({ row }) => {
          const run = row.original
          const active = isActiveRunStatus(run.status)
          return (
            <div
              className='flex justify-end'
              onClick={(event) => event.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    aria-label='运行操作'
                    className='size-8 p-0'
                    size='icon'
                    variant='ghost'
                  >
                    <MoreHorizontal className='size-4' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end'>
                  <DropdownMenuItem onClick={() => openDetail(run.runId)}>
                    <Eye className='size-4' />
                    查看详情
                  </DropdownMenuItem>
                  {run.kind === 'production' && (
                    <DropdownMenuItem
                      disabled={acting !== null || bulkActing}
                      onClick={() => void handleAction('rerun', run.runId)}
                    >
                      <RotateCcw className='size-4' />
                      按当前正式版重新执行
                    </DropdownMenuItem>
                  )}
                  {active && (
                    <DropdownMenuItem
                      className='text-destructive focus:text-destructive'
                      onClick={() => void handleAction('cancel', run.runId)}
                    >
                      <Square className='size-4' />
                      取消运行
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      void navigator.clipboard.writeText(run.runId)
                      toast.success('已复制 Run ID')
                    }}
                  >
                    <Copy className='size-4' />
                    复制 Run ID
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    [acting, bulkActing, handleAction, openDetail]
  )

  const table = useReactTable({
    data: visibleItems,
    columns,
    getRowId: (row) => row.runId,
    state: {
      sorting,
      columnVisibility,
      rowSelection,
      pagination: {
        pageIndex: currentPage - 1,
        pageSize,
      },
    },
    manualPagination: true,
    pageCount: totalPages,
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    onPaginationChange: (updater) => {
      const next =
        typeof updater === 'function'
          ? updater({ pageIndex: currentPage - 1, pageSize })
          : updater
      setRowSelection({})
      onSearchChange({
        ...search,
        page: next.pageIndex + 1,
        pageSize: next.pageSize,
      })
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  const selectedRuns = table
    .getFilteredSelectedRowModel()
    .rows.map((row) => row.original)
  const selectedActiveRuns = selectedRuns.filter((run) =>
    isActiveRunStatus(run.status)
  )
  const selectedProductionRuns = selectedRuns.filter(
    (run) => run.kind === 'production'
  )

  const handleBulkRerun = async (
    start: StartRerun
  ) => {
    if (selectedProductionRuns.length === 0) return
    const initialResults = selectedRuns.map((run) => ({
      runId: run.runId,
      name: run.workflowName ?? run.workflowId,
      status: run.kind === 'test' ? ('skipped' as const) : ('pending' as const),
      ...(run.kind === 'test'
        ? { message: '草稿测试记录不可重跑，已跳过' }
        : {}),
    }))
    setRerunResults(initialResults)
    setRerunReportOpen(true)
    setBulkActing(true)
    try {
      for (const run of selectedProductionRuns) {
        setRerunResults((current) =>
          current.map((item) =>
            item.runId === run.runId ? { ...item, status: 'running' } : item
          )
        )
        try {
          const result = await start(run.runId)
          setRerunResults((current) =>
            current.map((item) =>
              item.runId === run.runId
                ? {
                    ...item,
                    status: 'success',
                    message: `新运行 ${result.runId}`,
                  }
                : item
            )
          )
        } catch (err) {
          setRerunResults((current) =>
            current.map((item) =>
              item.runId === run.runId
                ? {
                    ...item,
                    status: 'failed',
                    message: err instanceof Error ? err.message : String(err),
                  }
                : item
            )
          )
        }
      }
      await invalidateRunData(queryClient)
      table.resetRowSelection()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量重跑结果刷新失败')
    } finally {
      setBulkActing(false)
    }
  }

  const handleBulkCancel = async () => {
    if (selectedActiveRuns.length === 0) return
    setBulkActing(true)
    try {
      await Promise.all(
        selectedActiveRuns.map((run) => opsApi.controlRun(run.runId, 'cancel'))
      )
      await invalidateRunData(queryClient)
      table.resetRowSelection()
      toast.success(`已请求取消 ${selectedActiveRuns.length} 条运行`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量取消失败')
    } finally {
      setBulkActing(false)
      setBulkCancelOpen(false)
    }
  }

  const hasFilters = Boolean(
    keyword.trim() ||
    search.status ||
    search.workflowId ||
    search.kind ||
    search.source ||
    search.from ||
    search.to
  )

  const startSchema = getStartSchema(workflowSnapshot?.business)
  const inputLabels = Object.fromEntries(
    Object.keys(detail?.input ?? {}).map((name) => [name, name])
  )
  for (const field of startSchema) {
    inputLabels[field.name] =
      field.label?.trim() || field.description?.trim() || field.name
  }
  const outputLabels = useMemo(() => {
    const map: Record<string, string> = {}
    const nodes = workflowSnapshot?.business.nodes
    if (!nodes) return map
    for (const config of Object.values(nodes)) {
      if (config.kind === 'end') {
        for (const o of config.outputs) {
          if (o.label?.trim()) map[o.name] = o.label.trim()
        }
      } else if (
        config.kind === 'agent' ||
        config.kind === 'supervisor' ||
        config.kind === 'human'
      ) {
        for (const f of config.outputSchema ?? []) {
          if (f.label?.trim() && !map[f.name]) map[f.name] = f.label.trim()
        }
      }
    }
    return map
  }, [workflowSnapshot])
  const pendingTasks = detail
    ? detail.tasks.filter((task) => isPendingHumanTask(task))
    : []

  const refreshButtonState: AnimatedIconState = runsQuery.isFetching
    ? 'loading'
    : refreshSuccess
      ? 'done'
      : 'idle'

  const handleRefresh = async () => {
    const res = await runsQuery.refetch()
    if (!res.isError) setRefreshSuccess(true)
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-center justify-between gap-3'>
        <h1 className='text-xl font-semibold tracking-tight'>执行中心</h1>
        <AnimatedIconTrigger asChild state={refreshButtonState}>
          <Button
            disabled={runsQuery.isFetching}
            onClick={() => void handleRefresh()}
            size='sm'
            variant='outline'
          >
            <AnimatedRefreshIcon className='size-3.5' />
            刷新
          </Button>
        </AnimatedIconTrigger>
      </div>

      {/* 单行高密度 DataTable Toolbar */}
      <div className='mb-4 flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-1 flex-wrap items-center gap-2'>
          <Input
            aria-label='搜索运行记录'
            className='h-8 w-full sm:w-56'
            onChange={(event) => setKeyword(event.target.value)}
            placeholder='搜索业务标识、工作流或运行 ID'
            value={keyword}
          />
          {(search.from || search.to) && (
            <Button
              className='h-8 text-xs'
              variant='outline'
              onClick={() => updateFilter({ from: undefined, to: undefined })}
            >
              {search.from ? formatDateTime(search.from) : '开始'} 至{' '}
              {search.to ? formatDateTime(search.to) : '现在'}
              <Cross2Icon aria-label='清除时间范围' />
            </Button>
          )}
          <SingleFacetFilter
            onChange={(status) => updateFilter({ status })}
            options={STATUS_OPTIONS}
            title='状态'
            value={search.status}
          />
          <SingleFacetFilter
            onChange={(workflowId) => updateFilter({ workflowId })}
            options={workflows.map((wf) => ({ value: wf.id, label: wf.name }))}
            title='工作流'
            value={search.workflowId}
          />
          <SingleFacetFilter
            onChange={(source) => updateFilter({ source })}
            options={SOURCE_OPTIONS}
            title='来源'
            value={search.source}
          />
          <label
            className='flex h-8 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-xs'
            htmlFor='run-hide-test'
          >
            <Switch
              checked={search.kind === 'production'}
              id='run-hide-test'
              onCheckedChange={(checked) =>
                updateFilter({ kind: checked ? 'production' : undefined })
              }
            />
            <span>仅看正式运行</span>
          </label>
          <AnimatePresence initial={false}>
            {hasFilters && (
              <motion.div
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                initial={{ opacity: 0, scale: 0.92 }}
                transition={{ duration: 0.14 }}
              >
                <Button
                  className='h-8 px-2.5'
                  onClick={clearFilters}
                  size='sm'
                  variant='ghost'
                >
                  重置
                  <Cross2Icon className='ms-1.5 size-3.5' />
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <DataTableViewOptions table={table} />
      </div>

      {runsQuery.isError && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载运行记录失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>
              {runsQuery.error instanceof Error
                ? runsQuery.error.message
                : String(runsQuery.error)}
            </span>
            <Button
              onClick={() => void runsQuery.refetch()}
              size='sm'
              variant='outline'
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {runsQuery.isLoading && items.length === 0 ? (
        <div className='flex flex-col gap-3'>
          <Skeleton className='h-14 w-full rounded-xl' />
          <Skeleton className='h-14 w-full rounded-xl' />
          <Skeleton className='h-14 w-full rounded-xl' />
        </div>
      ) : visibleItems.length === 0 ? (
        <Empty className='rounded-xl border bg-card'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <Play />
            </EmptyMedia>
            <EmptyTitle>
              {hasFilters ? '没有符合筛选条件的运行' : '还没有运行记录'}
            </EmptyTitle>
            <EmptyDescription>
              {hasFilters
                ? '可以调整筛选条件，或重置筛选查看全部运行。'
                : '在流程中心发布并运行工作流，或在开始节点配置触发器，运行记录会自动显示在这里。'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className='flex flex-wrap justify-center gap-2'>
            {hasFilters ? (
              <Button onClick={clearFilters} size='sm' variant='outline'>
                重置筛选
              </Button>
            ) : (
              <Button size='sm' asChild>
                <Link to='/workflows'>前往流程中心</Link>
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <div className='flex flex-col gap-4'>
          <div className='hidden overflow-hidden rounded-lg border bg-card md:block'>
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
                {table.getRowModel().rows.map((row, rowIndex) => (
                  <motion.tr
                    animate={{ opacity: 1, y: 0 }}
                    className='cursor-pointer border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted'
                    data-slot='table-row'
                    data-state={row.getIsSelected() && 'selected'}
                    data-testid='run-row'
                    initial={{ opacity: 0, y: 4 }}
                    key={row.id}
                    onClick={() => openDetail(row.original.runId)}
                    transition={{
                      duration: 0.16,
                      delay: Math.min(rowIndex * 0.018, 0.12),
                      ease: EASE_SMOOTH,
                    }}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext()
                        )}
                      </TableCell>
                    ))}
                  </motion.tr>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className='flex flex-col gap-3 md:hidden'>
            {visibleItems.map((run) => {
              const duration = durationBetween(run.startTime, run.endTime)
              const pendingHumans = run.tasks.filter((task) =>
                isPendingHumanTask(task)
              ).length
              return (
                <Card data-testid='run-card' key={run.runId}>
                  <CardHeader className='pb-3'>
                    <div className='flex items-start justify-between gap-2'>
                      <div className='flex flex-col gap-1'>
                        <CardTitle className='text-base'>
                          {run.workflowName ?? run.workflowId}
                        </CardTitle>
                        {run.businessIdentifier && (
                          <span className='text-xs break-all'>
                            {run.businessIdentifier}
                          </span>
                        )}
                        <CardDescription className='text-xs tabular-nums'>
                          v{run.versionLabel ?? run.workflowVersion} ·{' '}
                          {run.kind === 'test' ? '草稿测试' : '正式运行'} ·{' '}
                          {sourceLabel(run.source)}
                        </CardDescription>
                      </div>
                      <StatusIndicator status={run.status} />
                    </div>
                  </CardHeader>
                  <CardContent className='flex flex-col gap-3 text-xs'>
                    <div className='text-muted-foreground tabular-nums'>
                      {formatRelativeTime(run.createdAt)} · {run.tasks.length}{' '}
                      步
                      {duration !== null
                        ? ` · ${formatDuration(duration)}`
                        : ''}
                    </div>
                    <div className='flex flex-wrap gap-2'>
                      <Button
                        onClick={() => openDetail(run.runId)}
                        size='sm'
                        variant='outline'
                      >
                        查看详情
                      </Button>
                      {pendingHumans > 0 && (
                        <Button
                          onClick={() => openDetail(run.runId, 'tasks')}
                          size='sm'
                        >
                          <UserCheck data-icon='inline-start' />
                          处理人工任务 ({pendingHumans})
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>

          <DataTablePagination table={table} totalCount={total} />
        </div>
      )}

      <DataTableBulkActions entityName='运行' table={table}>
        <AnimatedIconTrigger asChild state={bulkActing ? 'loading' : 'idle'}>
          <Button
            disabled={bulkActing || selectedProductionRuns.length === 0}
            onClick={() =>
              requestRerun(selectedProductionRuns, handleBulkRerun)
            }
            size='sm'
            variant='outline'
          >
            <AnimatedRotateCcwIcon className='size-3.5' />
            重新执行
            {selectedRuns.some((run) => run.kind === 'test') && (
              <span className='ms-1 text-muted-foreground'>
                （测试记录将跳过）
              </span>
            )}
          </Button>
        </AnimatedIconTrigger>
        {selectedActiveRuns.length > 0 && (
          <Button
            disabled={bulkActing}
            onClick={() => setBulkCancelOpen(true)}
            size='sm'
            variant='destructive'
          >
            <Square className='size-3.5' />
            取消运行 ({selectedActiveRuns.length})
          </Button>
        )}
      </DataTableBulkActions>

      {confirmation}
      <ExecutionDetailSheet
        acting={acting}
        detail={detail}
        detailTab={detailTab}
        error={detailQuery.error}
        events={events}
        eventsLoaded={eventsQuery.data !== undefined}
        focusedNodeId={focusedNodeId}
        inputLabels={inputLabels}
        isError={detailQuery.isError}
        isLoading={detailQuery.isLoading}
        onAction={(action) => void handleAction(action)}
        onDetailTabChange={setDetailTab}
        onFocusedNodeIdChange={setFocusedNodeId}
        onOpenChange={(open) => {
          if (!open) {
            setHumanTask(null)
            setFocusedNodeId(null)
            if (search.runId) {
              onSearchChange({ ...search, runId: undefined })
            }
          }
        }}
        onOpenHumanDialog={openHumanDialog}
        onRequestCancel={() => setCancelOpen(true)}
        open={detailOpen}
        outputLabels={outputLabels}
        pendingTasks={pendingTasks}
      />

      <ConfirmDialog
        confirmLabel='取消运行'
        description='取消后该运行会立即终止，后续步骤不会继续执行。'
        onConfirm={() => handleAction('cancel')}
        onOpenChange={setCancelOpen}
        open={cancelOpen}
        title='确认取消这次运行？'
      />

      <ConfirmDialog
        confirmLabel='批量取消'
        description={`将取消选中的 ${selectedActiveRuns.length} 条进行中运行，已结束的记录不会受影响。`}
        onConfirm={handleBulkCancel}
        onOpenChange={setBulkCancelOpen}
        open={bulkCancelOpen}
        title='确认批量取消运行？'
      />

      <Dialog
        onOpenChange={(open) => {
          if (!bulkActing) setRerunReportOpen(open)
        }}
        open={rerunReportOpen}
      >
        <DialogContent className='max-h-[80vh] overflow-y-auto sm:max-w-2xl'>
          <DialogHeader>
            <DialogTitle>批量重新执行结果</DialogTitle>
            <DialogDescription>
              仅重新执行正式运行，草稿测试记录自动跳过。
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-2'>
            {rerunResults.map((item) => (
              <div
                className='flex flex-col gap-1 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between'
                key={item.runId}
              >
                <div className='min-w-0'>
                  <div className='truncate text-sm font-medium'>
                    {item.name}
                  </div>
                  <div className='truncate font-mono text-xs text-muted-foreground'>
                    {item.runId}
                  </div>
                  {item.message && (
                    <div className='mt-1 text-xs break-words text-muted-foreground'>
                      {item.message}
                    </div>
                  )}
                </div>
                <Badge
                  variant={
                    item.status === 'failed'
                      ? 'destructive'
                      : item.status === 'success'
                        ? 'default'
                        : 'secondary'
                  }
                >
                  {
                    {
                      pending: '等待',
                      running: '处理中',
                      success: '已启动',
                      failed: '失败',
                      skipped: '已跳过',
                    }[item.status]
                  }
                </Badge>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button
              disabled={bulkActing}
              onClick={() => setRerunReportOpen(false)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open && !submittingHuman) setHumanTask(null)
        }}
        open={humanTask !== null}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>处理人工任务</DialogTitle>
            <DialogDescription>
              步骤「{humanTask?.nodeName}
              」正在等待人工确认，提交后流程将继续执行。
            </DialogDescription>
          </DialogHeader>
          {humanTask && (
            <div className='flex flex-col gap-3'>
              {Object.keys(humanTask.inputData).length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button className='w-fit' size='sm' variant='outline'>
                      <ChevronDown data-icon='inline-start' />
                      查看任务上下文
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className='mt-2'>
                    <RichResultView
                      compact
                      data={humanTask.inputData}
                      emptyText='无上下文数据'
                    />
                  </CollapsibleContent>
                </Collapsible>
              )}
              <HumanOutputForm
                key={humanTask.taskId}
                onChange={(next, valid) => {
                  setHumanOutput(next)
                  setHumanValid(valid)
                }}
                schema={humanTask.outputSchema}
                value={humanOutput}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              disabled={submittingHuman}
              onClick={() => setHumanTask(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              data-testid='execution-submit-human'
              disabled={submittingHuman || !humanValid}
              onClick={() => void submitHumanTask()}
            >
              {submittingHuman && <Spinner data-icon='inline-start' />}
              提交并继续流程
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
