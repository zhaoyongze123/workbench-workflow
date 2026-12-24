/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/workflow/workflow-toolbar.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：
 * - 移除 Jotai/Next/Overlay/认证/模板插件依赖，接入本项目 WorkflowEditor Context 与 API；
 * - 保留工具栏模块结构：工作流切换菜单、添加节点、撤销/重做、删除确认、保存/发布/运行；
 * - 运行入口使用真实启动输入 JSON，固定已发布版本，不再调用模板的 Vercel 执行逻辑。
 */
import { useReactFlow } from '@xyflow/react'
import {
  Check,
  ChevronDown,
  CircleDashed,
  Copy,
  Crosshair,
  FlaskConical,
  GitBranch,
  LayoutGrid,
  Loader2,
  PanelRight,
  Play,
  Plus,
  Redo2,
  Rocket,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Undo2,
  UserCheck,
  Workflow,
  WorkflowIcon,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ButtonGroup,
  ButtonGroupSeparator,
} from '@/components/ui/button-group'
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import {
  initialRawValues,
  rawToStartInput,
  StartInputFields,
  type StartInputRaw,
} from '@/features/operations/start-input-form'
import type { WorkflowSummary } from './api/workflows-api'
import { useWorkflowEditorStore } from './store/workflow-editor-store'

interface WorkflowToolbarProps {
  workflowId: string
  workflowName: string
  workflows: WorkflowSummary[]
  publishedVersion: number | null
  isSaving: boolean
  isPublishing: boolean
  validationSummary?: { errors: number; warnings: number } | null
  onSave: () => void | Promise<void>
  onValidate: () => void | Promise<void>
  onPublish: () => void | Promise<void>
  onRun: (input: Record<string, JsonValue>) => Promise<void>
  onTestRun: (
    input: Record<string, JsonValue>,
    options?: { nodeId?: string }
  ) => Promise<void>
  onSwitchWorkflow: (workflowId: string) => void
  onBackToList: () => void
  onOpenPanel: () => void
}

const ADD_NODE_OPTIONS = [
  { kind: 'start', label: '开始节点', icon: Play },
  { kind: 'agent', label: 'Agent 节点', icon: Workflow },
  { kind: 'human', label: '人工节点', icon: UserCheck },
  { kind: 'condition', label: '条件分支', icon: GitBranch },
  { kind: 'parallel', label: '并行', icon: GitBranch },
  { kind: 'join', label: '汇聚', icon: GitBranch },
  { kind: 'loop', label: '循环', icon: CircleDashed },
  { kind: 'supervisor', label: 'Supervisor', icon: Workflow },
  { kind: 'end', label: '结束节点', icon: Square },
] as const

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
  onRun,
  title,
  description,
  submitLabel,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  inputSchema: SchemaField[]
  onRun: (input: Record<string, JsonValue>) => Promise<void>
  title: string
  description: string
  submitLabel: string
}) {
  const [raw, setRaw] = useState<StartInputRaw>(() =>
    initialRawValues(inputSchema)
  )
  const [jsonText, setJsonText] = useState('{}')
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
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className='flex flex-col gap-4'
          onSubmit={(event) => void handleSubmit(event)}
        >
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
                  启动输入（JSON，可选）
                </FieldLabel>
                <Textarea
                  className='font-mono text-xs'
                  id='run-input-json'
                  onChange={(event) => setJsonText(event.target.value)}
                  placeholder='{}'
                  rows={5}
                  value={jsonText}
                />
                <FieldDescription>
                  该工作流未定义开始输入字段，通常保持 {'{}'} 即可；如需传入额外数据可填写 JSON 对象。
                </FieldDescription>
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
                  <Loader2 data-icon='inline-start' className='animate-spin' />
                  启动中…
                </>
              ) : (
                <>
                  <Play data-icon='inline-start' />
                  {submitLabel}
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type RunDialogMode = 'formal' | 'test-draft' | 'test-node'

export function WorkflowToolbar({
  workflowId,
  workflowName,
  workflows,
  publishedVersion,
  isSaving,
  isPublishing,
  validationSummary,
  onSave,
  onValidate,
  onPublish,
  onRun,
  onTestRun,
  onSwitchWorkflow,
  onBackToList,
  onOpenPanel,
}: WorkflowToolbarProps) {
  const {
    canvas,
    business,
    dirty,
    canUndo,
    canRedo,
    undo,
    redo,
    addNode,
    deleteSelected,
    selectedNodeIds,
    selectedEdgeIds,
    focusNode,
    copySelected,
    pasteClipboard,
    duplicateSelected,
    autoLayout,
    selectAll,
    clearSelection,
  } = useWorkflowEditorStore()
  const { screenToFlowPosition } = useReactFlow()
  const [showDeleteAlert, setShowDeleteAlert] = useState(false)
  const [runDialog, setRunDialog] = useState<{
    open: boolean
    mode: RunDialogMode
    nodeId?: string
  }>({ open: false, mode: 'formal' })

  const selectionCount = selectedNodeIds.length + selectedEdgeIds.length
  const inputSchema = getStartInputSchema(business)
  const selectedNode =
    selectedNodeIds.length === 1
      ? canvas.nodes.find((node) => node.id === selectedNodeIds[0]) ?? null
      : null
  const canDuplicate =
    selectedNodeIds.length > 0 &&
    selectedNodeIds.some((id) => {
      const node = canvas.nodes.find((item) => item.id === id)
      return node && node.kind !== 'start' && node.kind !== 'end'
    })
  const canTestSelectedNode = Boolean(
    selectedNode && selectedNode.kind !== 'start'
  )

  // 编辑器快捷键（输入框/编辑器内不拦截，保留原生编辑能力）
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
          setShowDeleteAlert(true)
        }
        return
      }
      if (event.key === 'Escape') {
        // 下拉菜单/选择器/浮层打开时，Esc 归浮层处理，避免清空节点选择与属性面板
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
    clearSelection,
  ])

  const handleAddNode = (kind: (typeof ADD_NODE_OPTIONS)[number]['kind']) => {
    const flowWrapper = document.querySelector('.react-flow')
    let position = { x: 160, y: 120 }
    if (flowWrapper) {
      const rect = flowWrapper.getBoundingClientRect()
      position = screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      })
    }
    position.x -= 112
    position.y -= 24
    // 避免与已有节点完全重叠
    let attempts = 0
    let hasOverlap = true
    while (hasOverlap && attempts < 20) {
      hasOverlap = canvas.nodes.some(
        (node) =>
          Math.abs(node.position.x - position.x) < 24 &&
          Math.abs(node.position.y - position.y) < 24
      )
      if (hasOverlap) {
        position = { x: position.x + 26, y: position.y + 26 }
        attempts += 1
      }
    }
    addNode(kind, position)
  }

  return (
    <>
      <div className='pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-wrap items-start justify-between gap-2 p-3'>
        <div className='pointer-events-auto flex flex-wrap items-center gap-2'>
          <div className='bg-secondary text-secondary-foreground flex h-9 max-w-[220px] items-center overflow-hidden rounded-md border sm:max-w-[320px]'>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className='hover:bg-accent flex h-full items-center gap-2 px-3 text-sm font-medium transition-colors'
                  type='button'
                >
                  <WorkflowIcon className='size-4 shrink-0' />
                  <span className='truncate'>{workflowName}</span>
                  <ChevronDown className='size-3 shrink-0 opacity-50' />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='start' className='w-64'>
                <DropdownMenuItem onClick={onBackToList}>
                  <ChevronDown className='size-4 rotate-90' />
                  返回工作流列表
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>切换工作流</DropdownMenuLabel>
                {workflows.length === 0 ? (
                  <DropdownMenuItem disabled>暂无其他工作流</DropdownMenuItem>
                ) : (
                  workflows.map((workflow) => (
                    <DropdownMenuItem
                      className='flex items-center justify-between gap-2'
                      key={workflow.id}
                      onClick={() => {
                        if (workflow.id !== workflowId) {
                          onSwitchWorkflow(workflow.id)
                        }
                      }}
                    >
                      <span className='truncate'>{workflow.name}</span>
                      {workflow.id === workflowId && (
                        <Check className='size-4 shrink-0' />
                      )}
                    </DropdownMenuItem>
                  ))
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className='flex items-center gap-1.5'>
            {dirty && (
              <Badge data-testid='unsaved-indicator' variant='secondary'>
                未保存
              </Badge>
            )}
            {publishedVersion !== null ? (
              <Badge>已发布 v{publishedVersion}</Badge>
            ) : (
              <Badge variant='secondary'>未发布草稿</Badge>
            )}
          </div>
        </div>

        <div className='pointer-events-auto flex flex-wrap items-center justify-end gap-2'>
          <ButtonGroup>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size='sm' type='button' variant='secondary'>
                  <Plus className='size-4' />
                  添加节点
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-48'>
                {ADD_NODE_OPTIONS.map((option) => {
                  const Icon = option.icon
                  const existingSingle =
                    (option.kind === 'start' || option.kind === 'end') &&
                    canvas.nodes.some((node) => node.kind === option.kind)
                  return (
                    <DropdownMenuItem
                      disabled={existingSingle}
                      key={option.kind}
                      onClick={() => handleAddNode(option.kind)}
                    >
                      <Icon className='size-4' />
                      {option.label}
                      {existingSingle && (
                        <span className='text-muted-foreground ml-auto text-xs'>
                          已存在
                        </span>
                      )}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <ButtonGroupSeparator />
            <Button
              disabled={!canUndo}
              onClick={undo}
              size='icon'
              title='撤销'
              type='button'
              variant='secondary'
            >
              <Undo2 className='size-4' />
            </Button>
            <Button
              disabled={!canRedo}
              onClick={redo}
              size='icon'
              title='重做（⌘⇧Z）'
              type='button'
              variant='secondary'
            >
              <Redo2 className='size-4' />
            </Button>
            <Button
              disabled={!canDuplicate}
              onClick={duplicateSelected}
              size='icon'
              title='复制所选节点（⌘D）'
              type='button'
              variant='secondary'
            >
              <Copy className='size-4' />
            </Button>
            <Button
              disabled={selectionCount === 0}
              onClick={() => setShowDeleteAlert(true)}
              size='icon'
              title='删除所选（Delete）'
              type='button'
              variant='secondary'
            >
              <Trash2 className='size-4' />
            </Button>
            <Button
              onClick={autoLayout}
              size='icon'
              title='自动布局'
              type='button'
              variant='secondary'
            >
              <LayoutGrid className='size-4' />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label='定位节点'
                  size='icon'
                  title='定位节点'
                  type='button'
                  variant='secondary'
                >
                  <Crosshair className='size-4' />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='max-h-72 w-56 overflow-y-auto'>
                <DropdownMenuLabel>定位节点</DropdownMenuLabel>
                {canvas.nodes.map((node) => (
                  <DropdownMenuItem
                    className='flex items-center justify-between gap-2'
                    key={node.id}
                    onClick={() => focusNode(node.id)}
                  >
                    <span className='truncate'>{node.label}</span>
                    <span className='text-muted-foreground font-mono text-[10px]'>
                      {node.id}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>

          <Button
            aria-label='打开配置面板'
            className='md:hidden'
            onClick={onOpenPanel}
            size='sm'
            title='打开配置面板'
            type='button'
            variant='outline'
          >
            <PanelRight />
            配置
          </Button>

          <Button
            disabled={isSaving}
            onClick={() => void onSave()}
            size='sm'
            title='保存草稿（⌘S）'
            type='button'
            variant='outline'
          >
            {isSaving ? (
              <Loader2 className='size-4 animate-spin' />
            ) : (
              <Save className='size-4' />
            )}
            保存草稿
          </Button>

          <Button
            onClick={() => void onValidate()}
            size='sm'
            title='检查阻断问题与风险提示'
            type='button'
            variant='outline'
          >
            <ShieldCheck className='size-4' />
            检查
            {validationSummary && validationSummary.errors > 0 && (
              <Badge
                className='ml-0.5 px-1.5 py-0 text-[10px]'
                variant='destructive'
              >
                {validationSummary.errors}
              </Badge>
            )}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size='sm' type='button' variant='outline'>
                <FlaskConical className='size-4' />
                测试
                <ChevronDown className='size-3 opacity-60' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-60'>
              <DropdownMenuLabel>草稿测试（不改正式版本）</DropdownMenuLabel>
              <DropdownMenuItem
                onClick={() =>
                  setRunDialog({ open: true, mode: 'test-draft' })
                }
              >
                <FlaskConical className='size-4' />
                测试整个草稿
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canTestSelectedNode}
                onClick={() => {
                  if (!selectedNode) return
                  setRunDialog({
                    open: true,
                    mode: 'test-node',
                    nodeId: selectedNode.id,
                  })
                }}
              >
                <Crosshair className='size-4' />
                <span className='truncate'>
                  {selectedNode
                    ? selectedNode.kind === 'start'
                      ? 'Start 节点无需单独测试'
                      : `仅测试选中节点：${selectedNode.label}`
                    : '仅测试选中节点（请先选择节点）'}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            disabled={isPublishing}
            onClick={() => void onPublish()}
            size='sm'
            title='发布后可用于正式运行、触发器和对外调用'
            type='button'
            variant='secondary'
          >
            {isPublishing ? (
              <Loader2 className='size-4 animate-spin' />
            ) : (
              <Rocket className='size-4' />
            )}
            发布
          </Button>
          <Button
            disabled={publishedVersion === null}
            onClick={() =>
              setRunDialog({ open: true, mode: 'formal' })
            }
            size='sm'
            title={publishedVersion === null ? '请先发布' : '运行已发布版本'}
            type='button'
          >
            <Play className='size-4' />
            运行
          </Button>
        </div>
      </div>

      <AlertDialog onOpenChange={setShowDeleteAlert} open={showDeleteAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除所选对象</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除已选择的 {selectedNodeIds.length} 个节点和{' '}
              {selectedEdgeIds.length} 条连线吗？相关业务配置会同步移除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                deleteSelected()
                setShowDeleteAlert(false)
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <RunDialog
        description={
          runDialog.mode === 'formal'
            ? '正式运行固定使用最近一次发布的版本；填写开始输入后启动。'
            : runDialog.mode === 'test-node'
              ? '仅测试选中节点及其上游步骤：使用当前编辑中的草稿生成独立测试快照，不改动正式发布版本。测试会真实调用 Agent，可能产生外部副作用。'
              : '使用当前编辑中的草稿生成独立测试快照，不改动正式发布版本。测试会真实调用 Agent，可能产生外部副作用。'
        }
        inputSchema={inputSchema}
        key={`${runDialog.open}-${runDialog.mode}-${runDialog.nodeId ?? ''}`}
        onOpenChange={(open) =>
          setRunDialog((prev) => ({ ...prev, open }))
        }
        onRun={async (input) => {
          if (runDialog.mode === 'formal') {
            await onRun(input)
          } else {
            await onTestRun(
              input,
              runDialog.mode === 'test-node' ? { nodeId: runDialog.nodeId } : undefined
            )
          }
        }}
        open={runDialog.open}
        submitLabel={
          runDialog.mode === 'formal' ? '启动运行' : '启动测试'
        }
        title={
          runDialog.mode === 'formal'
            ? '运行工作流'
            : runDialog.mode === 'test-node'
              ? '单节点测试'
              : '草稿流程测试'
        }
      />
    </>
  )
}
