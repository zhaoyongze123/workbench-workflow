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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { WorkflowSummary } from './api/workflows-api'
import { useWorkflowEditorStore } from './store/workflow-editor-store'

interface WorkflowToolbarProps {
  workflowId: string
  workflowName: string
  workflows: WorkflowSummary[]
  draftRevision: number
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
  const [inputText, setInputText] = useState('{}')
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(inputText.trim().length > 0 ? inputText : '{}')
    } catch (err) {
      setError(
        `启动输入不是合法 JSON：${err instanceof Error ? err.message : String(err)}`
      )
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setError('启动输入必须是 JSON 对象')
      return
    }
    setRunning(true)
    try {
      await onRun(parsed as Record<string, JsonValue>)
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
        <form className='space-y-4' onSubmit={(event) => void handleSubmit(event)}>
          {inputSchema.length > 0 && (
            <div className='bg-muted/40 space-y-1 rounded-md border p-3 text-xs'>
              <div className='font-medium'>Start 输入字段</div>
              {inputSchema.map((field) => (
                <div className='text-muted-foreground font-mono' key={field.name}>
                  {field.name}: {field.type}
                  {field.required ? ' (必填)' : ''}
                  {field.description ? ` · ${field.description}` : ''}
                </div>
              ))}
            </div>
          )}
          <div className='space-y-2'>
            <Label htmlFor='run-input-json'>启动输入（JSON 对象）</Label>
            <Textarea
              className='font-mono text-xs'
              id='run-input-json'
              onChange={(event) => setInputText(event.target.value)}
              placeholder='{"topic": "请输入真实主题"}'
              rows={5}
              value={inputText}
            />
          </div>
          {error && (
            <p className='text-destructive text-xs' data-testid='run-dialog-error'>
              {error}
            </p>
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
                  <Loader2 className='size-4 animate-spin' />
                  启动中…
                </>
              ) : (
                <>
                  <Play className='size-4' />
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
  draftRevision,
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
        clearSelection()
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
            <Badge variant='outline'>草稿 revision {draftRevision}</Badge>
            {publishedVersion !== null ? (
              <Badge>已发布 v{publishedVersion}</Badge>
            ) : (
              <Badge variant='secondary'>未发布</Badge>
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
            type='button'
            variant='outline'
          >
            <ShieldCheck className='size-4' />
            校验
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
            type='button'
            variant='secondary'
          >
            {isPublishing ? (
              <Loader2 className='size-4 animate-spin' />
            ) : (
              <Rocket className='size-4' />
            )}
            发布到 Conductor
          </Button>
          <Button
            disabled={publishedVersion === null}
            onClick={() =>
              setRunDialog({ open: true, mode: 'formal' })
            }
            size='sm'
            title={
              publishedVersion === null ? '请先发布到 Conductor' : '运行已发布版本'
            }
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
            ? '正式运行固定使用最近一次发布到 Conductor 的版本，输入需满足 Start 输入定义。'
            : runDialog.mode === 'test-node'
              ? '仅测试选中节点及其上游依赖：使用当前编辑态草稿生成独立测试快照，不改动正式发布版本。测试会真实调用 Agent，可能产生外部副作用。'
              : '使用当前编辑态草稿生成独立测试快照，不改动正式发布版本。测试会真实调用 Agent，可能产生外部副作用。'
        }
        inputSchema={inputSchema}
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
