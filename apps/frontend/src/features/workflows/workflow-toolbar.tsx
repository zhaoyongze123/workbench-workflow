import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  Download,
  FlaskConical,
  Loader2,
  MoreHorizontal,
  PanelRight,
  Play,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { InboxPopover } from '@/components/layout/inbox-popover'
import { ThemeSwitch } from '@/components/theme-switch'
import { queryKeys } from '@/features/operations/queries'
import {
  initialRawValues,
  rawToStartInput,
  StartInputFields,
  type StartInputRaw,
} from '@/features/operations/start-input-form'
import {
  bumpSemverLabel,
  formatWorkflowVersion,
  listWorkflowRunInputHistory,
  getWorkflowRun,
  type PublishWorkflowOptions,
  type WorkflowDraftResponse,
  type WorkflowRunInputHistoryItem,
  type WorkflowSummary,
} from './api/workflows-api'
import { summarizePublishChanges } from './lib/publish-change-summary'
import { describeNodeTest } from './lib/test-scope'
import { workflowErrorMessage } from './lib/workflow-guidance'
import { useWorkflowEditorStore } from './store/workflow-editor-store'

export type AutoSaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface WorkflowToolbarProps {
  workflowId: string
  workflowName: string
  workflows: WorkflowSummary[]
  publishedVersion: number | null
  publishedVersionLabel?: string | null
  publishedInputSchema: SchemaField[] | null
  hasUnpublishedChanges?: boolean
  publishedSnapshot?: WorkflowDraftResponse['publishedSnapshot']
  isSaving: boolean
  isPublishing: boolean
  isExporting?: boolean
  autoSaveStatus?: AutoSaveStatus
  lastSavedAt?: string | null
  validationSummary?: { errors: number; warnings: number } | null
  onSave: () => void | Promise<void>
  onValidate: () => void | Promise<void>
  onPublish: (options?: PublishWorkflowOptions) => void | Promise<void>
  onExport: () => void | Promise<void>
  onDuplicate: () => void | Promise<void>
  onDelete: () => void | Promise<void>
  onRun: (
    input: Record<string, JsonValue>,
    expectedVersion: number
  ) => Promise<void>
  onTestRun: (
    input: Record<string, JsonValue>,
    options?: { nodeId?: string }
  ) => Promise<void>
  onSwitchWorkflow: (workflowId: string) => void
  onBackToList: () => void
  onOpenPanel: () => void
  onOpenGuide: () => void
  initialTestRunId?: string
}

function getStartInputSchema(
  business: ReturnType<typeof useWorkflowEditorStore>['business']
): SchemaField[] {
  const startNode = Object.values(business.nodes).find(
    (config) => config.kind === 'start'
  )
  return startNode?.kind === 'start' ? startNode.inputSchema : []
}

function RunDialog({
  open,
  onOpenChange,
  inputSchema,
  initialInput,
  history,
  historyLoading,
  historyError,
  onRun,
  title,
  submitLabel,
  scopeHint,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  inputSchema: SchemaField[]
  initialInput?: Record<string, JsonValue>
  history: WorkflowRunInputHistoryItem[]
  historyLoading: boolean
  historyError: string | null
  onRun: (input: Record<string, JsonValue>) => Promise<void>
  title: string
  submitLabel: string
  scopeHint?: string
}) {
  const [raw, setRaw] = useState<StartInputRaw>(() =>
    initialRawValues(inputSchema, initialInput)
  )
  const [jsonText, setJsonText] = useState(() =>
    JSON.stringify(initialInput ?? {}, null, 2)
  )
  const [showErrors, setShowErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const conversion = rawToStartInput(inputSchema, raw)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    let input: Record<string, JsonValue>
    if (inputSchema.length > 0) {
      if (!conversion.valid) {
        setShowErrors(true)
        setError('请填写必填字段并修正格式错误')
        return
      }
      input = conversion.value
    } else {
      let parsed: unknown
      try {
        parsed = JSON.parse(jsonText.trim().length > 0 ? jsonText : '{}')
      } catch (err) {
        setError(
          `启动输入不是合法 JSON：${err instanceof Error ? err.message : String(err)}`
        )
        return
      }
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        setError('启动输入必须是 JSON 对象')
        return
      }
      input = parsed as Record<string, JsonValue>
    }
    setRunning(true)
    try {
      await onRun(input)
      onOpenChange(false)
    } catch (err) {
      setError(workflowErrorMessage(err))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className='max-h-[85dvh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle className='[overflow-wrap:anywhere]'>
            {title}
          </DialogTitle>
          {scopeHint && (
            <DialogDescription className='[overflow-wrap:anywhere]'>
              {scopeHint}
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className='flex flex-col gap-4'
          onSubmit={(event) => void handleSubmit(event)}
        >
          {(history.length > 0 || historyLoading || Boolean(historyError)) && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor='test-history-input'>
                  复用历史输入（可选）
                </FieldLabel>
                <Select
                  disabled={historyLoading || !history.length || running}
                  onValueChange={(runId) => {
                    const selected = history.find((run) => run.runId === runId)
                    if (!selected) return
                    setRaw(initialRawValues(inputSchema, selected.input))
                    setJsonText(JSON.stringify(selected.input, null, 2))
                    setShowErrors(false)
                    setError(null)
                  }}
                >
                  <SelectTrigger
                    id='test-history-input'
                    className='h-8 w-full min-w-0'
                  >
                    <SelectValue placeholder='选择本流程的历史运行' />
                  </SelectTrigger>
                  <SelectContent>
                    {history.map((run) => (
                      <SelectItem key={run.runId} value={run.runId}>
                        {run.businessIdentifier && (
                          <span className='inline-block max-w-24 truncate align-middle'>
                            {run.businessIdentifier} ·{' '}
                          </span>
                        )}
                        {run.kind === 'test' ? '草稿测试' : '正式运行'} ·{' '}
                        {new Date(run.createdAt).toLocaleString('zh-CN')}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {historyLoading && (
                  <p className='text-xs text-muted-foreground'>
                    正在读取本流程历史输入…
                  </p>
                )}
                {historyError && (
                  <p className='text-xs text-destructive'>{historyError}</p>
                )}
              </Field>
            </FieldGroup>
          )}
          {inputSchema.length > 0 ? (
            <StartInputFields
              errors={conversion.errors}
              idPrefix='run-field'
              onChange={setRaw}
              raw={raw}
              schema={inputSchema}
              showErrors={showErrors}
            />
          ) : (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor='run-input-json'>
                  启动输入 (JSON)
                </FieldLabel>
                <Textarea
                  className='font-mono text-xs'
                  id='run-input-json'
                  onChange={(event) => setJsonText(event.target.value)}
                  placeholder='{}'
                  rows={5}
                  value={jsonText}
                />
              </Field>
            </FieldGroup>
          )}
          {error && (
            <FieldError data-testid='run-dialog-error'>{error}</FieldError>
          )}
          <DialogFooter>
            <Button
              disabled={running}
              onClick={() => onOpenChange(false)}
              type='button'
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={running} type='submit'>
              {running ? (
                <>
                  <Spinner data-icon='inline-start' />
                  启动中…
                </>
              ) : (
                submitLabel
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type RunDialogMode = 'formal' | 'test-draft' | 'test-node'

/**
 * 与 AppHeader 同规格的统一编辑器顶栏：
 * 左侧为 SidebarTrigger + 官方 Breadcrumb（含内联工作流切换）+ 自动保存状态，
 * 右侧仅保留高频核心操作（测试/运行 ButtonGroup、发布主按钮、更多菜单与主题切换）。
 */
export function WorkflowToolbar({
  workflowId,
  workflowName,
  workflows,
  publishedVersion,
  publishedVersionLabel = null,
  publishedInputSchema,
  hasUnpublishedChanges = false,
  publishedSnapshot = null,
  isSaving,
  isPublishing,
  isExporting = false,
  autoSaveStatus = 'idle',
  lastSavedAt = null,
  validationSummary,
  onSave,
  onValidate,
  onPublish,
  onExport,
  onDuplicate,
  onDelete,
  onRun,
  onTestRun,
  initialTestRunId,
  onSwitchWorkflow,
  onBackToList,
  onOpenPanel,
  onOpenGuide,
}: WorkflowToolbarProps) {
  const {
    canvas,
    business,
    dirty,
    undo,
    redo,
    deleteSelected,
    selectedNodeIds,
    selectedEdgeIds,
    copySelected,
    pasteClipboard,
    duplicateSelected,
    selectAll,
    clearSelection,
  } = useWorkflowEditorStore()
  const [showPublishAlert, setShowPublishAlert] = useState(false)
  const [publishVersionInput, setPublishVersionInput] = useState('1.0.0')
  const [publishReleaseNotes, setPublishReleaseNotes] = useState('')
  const [publishVersionError, setPublishVersionError] = useState<string | null>(
    null
  )
  const [showDeleteAlert, setShowDeleteAlert] = useState(false)

  const currentSemver =
    publishedVersion !== null
      ? formatWorkflowVersion(publishedVersion, publishedVersionLabel).replace(
          /^v/,
          ''
        )
      : null

  const openPublishDialog = () => {
    setPublishVersionInput(
      currentSemver ? bumpSemverLabel(currentSemver, 'patch') : '1.0.0'
    )
    setPublishReleaseNotes('')
    setPublishVersionError(null)
    setShowPublishAlert(true)
  }
  const [runDialog, setRunDialog] = useState<{
    open: boolean
    mode: RunDialogMode
    nodeId?: string
    expectedVersion?: number
    expectedInputSchema?: SchemaField[] | null
    expectedLabel?: string | null
    initialInput?: Record<string, JsonValue>
  }>({ open: false, mode: 'test-draft' })
  const queryClient = useQueryClient()
  const showHistory = runDialog.open && runDialog.mode !== 'formal'
  const historyQuery = useQuery({
    queryKey: ['test-input-history', workflowId],
    queryFn: () => listWorkflowRunInputHistory(workflowId),
    enabled: showHistory,
    gcTime: 0,
    retry: false,
  })

  useEffect(() => {
    if (!initialTestRunId) return
    let cancelled = false
    // 从运行详情跳入只预填草稿测试，既不直接派发，也不覆盖已打开的表单。
    void queryClient
      .fetchQuery({
        queryKey: queryKeys.run(initialTestRunId),
        queryFn: () => getWorkflowRun(initialTestRunId),
        staleTime: 30_000,
        retry: false,
      })
      .then((run) => {
        if (cancelled) return
        if (run.workflowId !== workflowId) {
          toast.error('这次运行不属于当前工作流，未载入输入')
          return
        }
        setRunDialog((current) =>
          current.open
            ? current
            : {
                open: true,
                mode: 'test-draft',
                initialInput: run.input,
              }
        )
      })
      .catch(() => {
        if (!cancelled) toast.error('无法读取历史运行输入，请稍后重试')
      })
    return () => {
      cancelled = true
    }
  }, [initialTestRunId, workflowId, queryClient])

  const selectionCount = selectedNodeIds.length + selectedEdgeIds.length
  const inputSchema = getStartInputSchema(business)
  const publishChanges = showPublishAlert
    ? summarizePublishChanges({ canvas, business }, publishedSnapshot ?? null)
    : null
  const selectedNode =
    selectedNodeIds.length === 1
      ? (canvas.nodes.find((node) => node.id === selectedNodeIds[0]) ?? null)
      : null
  const scope = selectedNode && describeNodeTest(canvas, selectedNode.id)
  const canTestSelectedNode = scope && !scope.disabled

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isEditable = Boolean(
        target?.closest(
          'input, textarea, select, [contenteditable="true"], .monaco-editor'
        )
      )
      const inDialog = Boolean(
        target?.closest('[role="dialog"], [role="alertdialog"]')
      )
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()

      if (mod && key === 's') {
        event.preventDefault()
        void onSave()
        return
      }
      if (isEditable || inDialog) return

      if (mod && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (mod && key === 'c') {
        event.preventDefault()
        copySelected()
        return
      }
      if (mod && key === 'v') {
        event.preventDefault()
        pasteClipboard()
        return
      }
      if (mod && key === 'd') {
        event.preventDefault()
        duplicateSelected()
        return
      }
      if (mod && key === 'a') {
        event.preventDefault()
        selectAll()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectionCount > 0) {
          event.preventDefault()
          const removableNodes = selectedNodeIds.filter((id) => {
            const node = canvas.nodes.find((item) => item.id === id)
            return node && node.kind !== 'start' && node.kind !== 'end'
          })
          if (removableNodes.length === 0 && selectedEdgeIds.length === 0) {
            toast('开始和结束节点不可删除')
            return
          }
          deleteSelected()
          toast('已删除选中项', {
            action: {
              label: '撤销',
              onClick: () => undo(),
            },
          })
        }
        return
      }
      if (event.key === 'Escape') {
        const targetEl = event.target as HTMLElement | null
        const activeEl = document.activeElement as HTMLElement | null
        const overlaySelector =
          '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-trigger"], [data-slot="select-content"], [data-slot="select-trigger"], [data-slot="popover-content"], [role="menu"], [role="listbox"]'
        const isOverlayEscape = Boolean(
          targetEl?.closest(overlaySelector) ||
          activeEl?.closest(overlaySelector) ||
          document.querySelector(
            '[role="menu"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="popover-content"]'
          )
        )
        if (!isOverlayEscape) clearSelection()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    onSave,
    undo,
    redo,
    copySelected,
    pasteClipboard,
    duplicateSelected,
    selectAll,
    selectionCount,
    selectedNodeIds,
    selectedEdgeIds,
    canvas.nodes,
    deleteSelected,
    clearSelection,
  ])

  const hasIssues =
    validationSummary &&
    (validationSummary.errors > 0 || validationSummary.warnings > 0)

  return (
    <>
      <header className='flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b bg-background px-2 py-2 sm:gap-x-2 sm:px-4 lg:h-16 lg:flex-nowrap'>
        <SidebarTrigger className='max-md:scale-125' variant='outline' />
        <Separator className='h-6' orientation='vertical' />

        <Breadcrumb className='min-w-0 max-lg:flex-1'>
          <BreadcrumbList className='flex-nowrap'>
            <BreadcrumbItem className='hidden lg:inline-flex'>
              <BreadcrumbLink asChild>
                <Link to='/workflows'>流程中心</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className='hidden lg:inline-flex' />
            <BreadcrumbItem className='max-w-full min-w-0'>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    className='h-7 max-w-full min-w-0 gap-1 px-1 text-sm font-medium lg:max-w-[220px] lg:px-2'
                    size='sm'
                    variant='ghost'
                  >
                    <span className='truncate'>{workflowName}</span>
                    <ChevronDown className='text-muted-foreground' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' className='w-64'>
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>切换工作流</DropdownMenuLabel>
                    {workflows.length === 0 ? (
                      <DropdownMenuItem disabled>
                        暂无其他工作流
                      </DropdownMenuItem>
                    ) : (
                      workflows.map((workflow) => (
                        <DropdownMenuItem
                          className='flex items-center justify-between gap-2'
                          key={workflow.id}
                          onSelect={() => {
                            if (workflow.id !== workflowId) {
                              onSwitchWorkflow(workflow.id)
                            }
                          }}
                        >
                          <span className='truncate'>{workflow.name}</span>
                          {workflow.id === workflowId && (
                            <Check className='shrink-0' />
                          )}
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={onBackToList}>
                      返回流程中心
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        <div className='flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums max-lg:order-last max-lg:w-full max-lg:ps-1 lg:flex-nowrap lg:whitespace-nowrap max-lg:[&>span:first-child]:hidden'>
          <span>·</span>
          <span
            className={
              publishedVersion !== null
                ? 'font-mono font-medium text-emerald-700 dark:text-emerald-400'
                : undefined
            }
          >
            {publishedVersion !== null
              ? formatWorkflowVersion(publishedVersion, publishedVersionLabel)
              : '草稿'}
          </span>
          {(hasUnpublishedChanges || (publishedVersion !== null && dirty)) && (
            <>
              <span>·</span>
              <span className='text-amber-600 dark:text-amber-400'>
                有未发布更改
              </span>
            </>
          )}
          {autoSaveStatus === 'saving' ? (
            <>
              <span>·</span>
              <span
                className='inline-flex items-center gap-1'
                data-testid='autosave-indicator'
              >
                <Loader2 className='size-3 animate-spin' />
                保存中…
              </span>
            </>
          ) : autoSaveStatus === 'error' ? (
            <>
              <span>·</span>
              <button
                className='text-destructive hover:underline'
                data-testid='autosave-indicator'
                onClick={() => void onSave()}
                type='button'
              >
                保存失败，重试
              </button>
            </>
          ) : dirty ? (
            <>
              <span>·</span>
              <span data-testid='autosave-indicator'>未保存</span>
            </>
          ) : lastSavedAt ? (
            <>
              <span>·</span>
              <span data-testid='autosave-indicator'>已保存 {lastSavedAt}</span>
            </>
          ) : null}
        </div>

        <div className='ms-auto flex shrink-0 items-center gap-1 sm:gap-2'>
          {hasIssues && (
            <Button
              className={
                validationSummary.errors > 0
                  ? 'hidden text-destructive md:inline-flex'
                  : 'hidden text-amber-600 md:inline-flex dark:text-amber-400'
              }
              onClick={() => void onValidate()}
              size='sm'
              type='button'
              variant='ghost'
            >
              <AlertCircle data-icon='inline-start' />
              {validationSummary.errors > 0
                ? `${validationSummary.errors} 项错误`
                : `${validationSummary.warnings} 项提醒`}
            </Button>
          )}

          <ButtonGroup>
            <Button
              onClick={() => setRunDialog({ open: true, mode: 'test-draft' })}
              size='sm'
              type='button'
              variant='outline'
            >
              <FlaskConical
                className='hidden sm:inline'
                data-icon='inline-start'
              />
              测试
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label='更多运行选项'
                  size='icon-sm'
                  type='button'
                  variant='outline'
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-48'>
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onSelect={() =>
                      setRunDialog({ open: true, mode: 'test-draft' })
                    }
                  >
                    <FlaskConical />
                    测试当前草稿
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canTestSelectedNode}
                    onSelect={() => {
                      if (!selectedNode) return
                      setRunDialog({
                        open: true,
                        mode: 'test-node',
                        nodeId: selectedNode.id,
                      })
                    }}
                  >
                    <Play />
                    {canTestSelectedNode
                      ? `试跑至「${selectedNode?.label}」`
                      : (scope?.warning ?? '试跑至此（先选节点）')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    disabled={
                      publishedVersion === null || !publishedInputSchema
                    }
                    onSelect={() =>
                      setRunDialog({
                        open: true,
                        mode: 'formal',
                        expectedVersion: publishedVersion ?? undefined,
                        expectedInputSchema: publishedInputSchema,
                        expectedLabel: publishedVersionLabel,
                      })
                    }
                  >
                    <Play />
                    {publishedVersion !== null
                      ? `运行正式版 ${formatWorkflowVersion(publishedVersion, publishedVersionLabel)}`
                      : '运行正式版（未发布）'}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>

          <Button
            data-testid='toolbar-publish-button'
            disabled={isPublishing}
            onClick={openPublishDialog}
            size='sm'
            type='button'
          >
            {isPublishing && <Spinner data-icon='inline-start' />}
            发布
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label='更多操作'
                data-testid='toolbar-more-button'
                size='icon-sm'
                type='button'
                variant='ghost'
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-48'>
              <DropdownMenuGroup>
                <DropdownMenuItem
                  disabled={isSaving}
                  onSelect={() => void onSave()}
                >
                  <Save />
                  保存草稿
                  <DropdownMenuShortcut>⌘S</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void onValidate()}>
                  <ShieldCheck />
                  校验流程
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onOpenGuide}>
                  <CircleHelp />
                  操作帮助
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  data-testid='toolbar-duplicate-workflow'
                  disabled={isExporting}
                  onSelect={() => void onDuplicate()}
                >
                  <Copy />
                  复制工作流
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid='toolbar-export-workflow'
                  disabled={isExporting}
                  onSelect={() => void onExport()}
                >
                  <Download />
                  导出工作流
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={onBackToList}>
                  返回流程中心
                </DropdownMenuItem>
                <DropdownMenuItem
                  className='text-destructive focus:text-destructive'
                  data-testid='toolbar-delete-workflow'
                  onSelect={() => setShowDeleteAlert(true)}
                >
                  <Trash2 />
                  删除工作流
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            aria-label='打开配置面板'
            className='md:hidden'
            onClick={onOpenPanel}
            size='icon-sm'
            type='button'
            variant='outline'
          >
            <PanelRight />
          </Button>

          <div className='hidden items-center gap-1.5 sm:flex'>
            <InboxPopover />
            <ThemeSwitch />
          </div>
        </div>
      </header>

      <RunDialog
        history={showHistory ? (historyQuery.data ?? []) : []}
        historyError={
          showHistory && historyQuery.isError
            ? '无法读取历史输入，仍可手动填写'
            : null
        }
        historyLoading={showHistory && historyQuery.isPending}
        initialInput={runDialog.initialInput}
        inputSchema={
          runDialog.mode === 'formal'
            ? (runDialog.expectedInputSchema ?? [])
            : inputSchema
        }
        key={`${runDialog.mode}-${runDialog.nodeId ?? 'all'}-${runDialog.open ? 'open' : 'closed'}`}
        onOpenChange={(open) => setRunDialog((prev) => ({ ...prev, open }))}
        onRun={(input) => {
          if (runDialog.mode === 'formal') {
            if (!runDialog.expectedVersion || !runDialog.expectedInputSchema) {
              return Promise.reject(new Error('正式版本不可用，请刷新后重试'))
            }
            return onRun(input, runDialog.expectedVersion)
          }
          return onTestRun(
            input,
            runDialog.mode === 'test-node'
              ? { nodeId: runDialog.nodeId }
              : undefined
          )
        }}
        open={runDialog.open}
        scopeHint={
          runDialog.mode === 'test-node' && runDialog.nodeId
            ? describeNodeTest(canvas, runDialog.nodeId).warning
            : runDialog.mode === 'test-draft'
              ? '将从开始节点测试整个草稿。智能体可能发送消息或写入外部数据。'
              : undefined
        }
        submitLabel={runDialog.mode === 'formal' ? '启动运行' : '开始测试'}
        title={
          runDialog.mode === 'formal'
            ? `运行正式版 ${formatWorkflowVersion(runDialog.expectedVersion, runDialog.expectedLabel)}`
            : runDialog.mode === 'test-node'
              ? `试跑至：${canvas.nodes.find((node) => node.id === runDialog.nodeId)?.label ?? ''}`
              : '测试当前草稿'
        }
      />

      <Dialog onOpenChange={setShowPublishAlert} open={showPublishAlert}>
        <DialogContent
          className='flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-md'
          data-testid='publish-confirm-dialog'
        >
          <DialogHeader>
            <DialogTitle>发布「{workflowName}」</DialogTitle>
          </DialogHeader>
          <section
            aria-label='发布变化摘要'
            className='max-h-36 shrink-0 space-y-2 overflow-y-auto rounded-md bg-muted/50 px-3 py-2.5 text-xs'
            data-testid='publish-change-summary'
          >
            <p className='font-medium'>发布内容摘要</p>
            {publishChanges?.map((change, index) => (
              <p className='break-words text-muted-foreground' key={index}>
                {change}
              </p>
            ))}
          </section>
          <form
            className='flex min-h-0 flex-1 flex-col gap-3'
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = publishVersionInput.trim()
              if (!/^\d+\.\d+\.\d+$/.test(trimmed)) {
                setPublishVersionError('请输入 3 位版本号，如 1.0.0')
                return
              }
              setShowPublishAlert(false)
              void onPublish({
                versionLabel: trimmed,
                ...(publishReleaseNotes.trim()
                  ? { releaseNotes: publishReleaseNotes.trim() }
                  : {}),
              })
            }}
          >
            <div className='min-h-0 flex-1 overflow-y-auto'>
              <FieldGroup>
                <Field>
                  <div className='flex items-center justify-between gap-2'>
                    <FieldLabel className='text-xs' htmlFor='publish-semver'>
                      发布版本号（3 位）
                    </FieldLabel>
                    {currentSemver && (
                      <span className='font-mono text-[11px] text-muted-foreground'>
                        当前线上：v{currentSemver}
                      </span>
                    )}
                  </div>
                  <Input
                    className='h-8 font-mono text-xs'
                    id='publish-semver'
                    onChange={(event) => {
                      setPublishVersionInput(event.target.value)
                      setPublishVersionError(null)
                    }}
                    placeholder='1.0.0'
                    value={publishVersionInput}
                  />
                  <div className='flex flex-wrap gap-1.5 pt-1'>
                    {(
                      [
                        ['patch', '修订 +0.0.1'],
                        ['minor', '次版本 +0.1.0'],
                        ['major', '主版本 +1.0.0'],
                      ] as const
                    ).map(([bump, label]) => (
                      <Button
                        className='h-6 px-2 text-[11px]'
                        key={bump}
                        onClick={() => {
                          setPublishVersionInput(
                            bumpSemverLabel(currentSemver, bump)
                          )
                          setPublishVersionError(null)
                        }}
                        size='sm'
                        type='button'
                        variant='outline'
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  {publishVersionError && (
                    <FieldError>{publishVersionError}</FieldError>
                  )}
                </Field>
                <Field>
                  <FieldLabel className='text-xs' htmlFor='publish-notes'>
                    发布说明（可选）
                  </FieldLabel>
                  <Textarea
                    className='min-h-16 text-xs'
                    id='publish-notes'
                    onChange={(event) =>
                      setPublishReleaseNotes(event.target.value)
                    }
                    placeholder='简要记录本次改动内容，便于版本回溯'
                    value={publishReleaseNotes}
                  />
                </Field>
              </FieldGroup>
            </div>
            <DialogFooter>
              <Button
                onClick={() => setShowPublishAlert(false)}
                type='button'
                variant='outline'
              >
                取消
              </Button>
              <Button data-testid='publish-confirm-submit' type='submit'>
                确认发布
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog onOpenChange={setShowDeleteAlert} open={showDeleteAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{workflowName}」？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后该工作流的草稿、已发布版本和关联配置将被清除，且不可撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className='text-destructive-foreground bg-destructive hover:bg-destructive/90'
              onClick={() => {
                setShowDeleteAlert(false)
                void onDelete()
              }}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
