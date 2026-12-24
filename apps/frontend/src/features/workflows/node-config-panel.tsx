import {
  Code2,
  Copy,
  GitFork,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { useEffect, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import type { EditorProps } from '@monaco-editor/react'
import type {
  BusinessNodeConfig,
  ConductorWorkflowDef,
  SchemaField,
  WorkflowNodeKind,
} from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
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
import { CodeEditor } from '@/components/ui/code-editor'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { StartTriggerSection } from '@/features/triggers/start-trigger-section'
import type { RunView } from './api/workflows-api'
import { AgentSelector } from './components/agent-selector'
import { NodePinPanel } from './components/node-pin-panel'
import { SchemaBuilder } from './components/schema-builder'
import { TemplateBadgeTextarea } from './components/template-badge-textarea'
import { VisibleVariablesHint } from './components/visible-variables-hint'
import { ActionConfigRenderer } from './config/action-config-renderer'
import { AgentInputsEditor } from './config/agent-inputs-editor'
import { ConditionBranchesEditor } from './config/condition-branches-editor'
import { EndOutputsEditor } from './config/end-outputs-editor'
import { getNodeConfigFields, isFieldGroup } from './config/node-config-fields'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
import { WorkflowRuns } from './workflow-runs'
import { WorkflowVersionsPanel } from './workflow-versions'

export type NodeConfigPanelTab = 'properties' | 'runs' | 'versions'

const READONLY_EDITOR_OPTIONS: EditorProps['options'] = {
  readOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontSize: 12,
  lineNumbers: 'on',
  folding: false,
  wordWrap: 'on',
  padding: { top: 12, bottom: 12 },
  automaticLayout: true,
}

const NODE_KIND_LABEL: Record<WorkflowNodeKind, string> = {
  start: '开始',
  agent: 'Agent',
  condition: '条件分支',
  parallel: '并行分叉',
  join: '分支汇聚',
  loop: '循环容器',
  supervisor: '多智能体',
  human: '人工确认',
  end: '结束',
}

interface NodeConfigPanelProps {
  workflowId: string
  workflowName: string
  workflowEnabled: boolean
  publishedVersion: number | null
  publishedDefinition: ConductorWorkflowDef | null
  activeTab: NodeConfigPanelTab
  onActiveTabChange: (tab: NodeConfigPanelTab) => void
  onRenameWorkflow: (name: string) => Promise<void>
  onRollbackVersion: (version: number) => Promise<void>
  runsRefreshRef?: MutableRefObject<(() => Promise<void>) | null>
  selectedRunId?: string | null
  onSelectRun?: (run: RunView | null) => void
}

type AgentConfig = Extract<BusinessNodeConfig, { kind: 'agent' }>
type JoinConfig = Extract<BusinessNodeConfig, { kind: 'join' }>
type LoopConfig = Extract<BusinessNodeConfig, { kind: 'loop' }>
type SupervisorConfig = Extract<BusinessNodeConfig, { kind: 'supervisor' }>
type HumanConfig = Extract<BusinessNodeConfig, { kind: 'human' }>
type ConditionConfig = Extract<BusinessNodeConfig, { kind: 'condition' }>

const RUN_STATUS_META: Record<NodeRunStatus, { label: string; className: string }> =
  {
    running: {
      label: '运行中',
      className: 'border-foreground/30 text-foreground',
    },
    success: {
      label: '成功',
      className:
        'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
    },
    error: {
      label: '失败',
      className: 'border-destructive/40 text-destructive',
    },
    pending: {
      label: '等待',
      className: 'text-muted-foreground',
    },
  }

function parseNumberOrUndefined(value: unknown): number | undefined {
  const raw = String(value ?? '').trim()
  if (raw.length === 0) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function splitList(value: unknown): string[] {
  const parts = String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  return parts.length > 0 ? parts : ['']
}

function buildDeclarativeFormConfig(
  config: JoinConfig | LoopConfig | SupervisorConfig | HumanConfig
): Record<string, unknown> {
  switch (config.kind) {
    case 'join':
      return {
        waitFor: config.waitFor ?? 'all',
      }
    case 'loop':
      return {
        mode: config.mode,
        collection: config.collection ?? '',
        condition: config.condition ?? '',
        maxIterations: config.maxIterations,
      }
    case 'supervisor':
      return {
        goal: config.goal,
        allowedAgents: config.allowedAgents.join(', '),
        maxSteps: config.maxSteps,
      }
    case 'human':
      return {
        title: config.title,
        description: config.description ?? '',
        assigneeRoles: config.assigneeRoles.join(', '),
      }
  }
}

function restoreExecution(
  config: AgentConfig,
  key: 'retryCount' | 'timeoutSeconds',
  value: unknown
): AgentConfig {
  const parsed = parseNumberOrUndefined(value)
  const nextExecution = {
    retryCount: key === 'retryCount' ? parsed : config.execution?.retryCount,
    timeoutSeconds:
      key === 'timeoutSeconds' ? parsed : config.execution?.timeoutSeconds,
  }
  const hasAny =
    nextExecution.retryCount !== undefined ||
    nextExecution.timeoutSeconds !== undefined
  return {
    ...config,
    execution: hasAny ? nextExecution : undefined,
  }
}

function DeclarativePrimaryForm({
  nodeId,
  config,
}: {
  nodeId: string
  config: JoinConfig | LoopConfig | SupervisorConfig | HumanConfig
}) {
  const { updateNodeConfig } = useWorkflowEditorStore()
  const formConfig = buildDeclarativeFormConfig(config)
  // 仅保留主配置字段，输出字段约定统一归入「高级」Accordion
  const primaryFields = getNodeConfigFields(config.kind).filter(
    (field) => !isFieldGroup(field)
  )

  const handleUpdateConfig = (key: string, value: unknown) => {
    switch (config.kind) {
      case 'join': {
        const next: JoinConfig = { ...config }
        if (key === 'waitFor') {
          next.waitFor = value === 'any' ? 'any' : 'all'
        }
        updateNodeConfig(nodeId, next)
        return
      }
      case 'loop': {
        const next: LoopConfig = { ...config }
        if (key === 'mode') {
          next.mode = value === 'collection' ? 'collection' : 'condition'
        } else if (key === 'collection') {
          const raw = String(value ?? '')
          next.collection = raw.length > 0 ? raw : undefined
        } else if (key === 'condition') {
          const raw = String(value ?? '')
          next.condition = raw.length > 0 ? raw : undefined
        } else if (key === 'maxIterations') {
          const parsed = parseNumberOrUndefined(value)
          next.maxIterations =
            parsed !== undefined && parsed >= 1
              ? Math.floor(parsed)
              : config.maxIterations
        }
        updateNodeConfig(nodeId, next)
        return
      }
      case 'supervisor': {
        const next: SupervisorConfig = { ...config }
        if (key === 'goal') next.goal = String(value ?? '')
        else if (key === 'allowedAgents') next.allowedAgents = splitList(value)
        else if (key === 'maxSteps') {
          const parsed = parseNumberOrUndefined(value)
          next.maxSteps =
            parsed !== undefined && parsed >= 1
              ? Math.floor(parsed)
              : config.maxSteps
        }
        updateNodeConfig(nodeId, next)
        return
      }
      case 'human': {
        const next: HumanConfig = { ...config }
        if (key === 'title') next.title = String(value ?? '')
        else if (key === 'description') next.description = String(value ?? '')
        else if (key === 'assigneeRoles') next.assigneeRoles = splitList(value)
        updateNodeConfig(nodeId, next)
        return
      }
    }
  }

  return (
    <ActionConfigRenderer
      config={formConfig}
      fields={primaryFields}
      onUpdateConfig={handleUpdateConfig}
    />
  )
}

function MultiSelectionPanel({
  nodeCount,
  edgeCount,
  onDelete,
}: {
  nodeCount: number
  edgeCount: number
  onDelete: () => void
}) {
  const [showDeleteAlert, setShowDeleteAlert] = useState(false)
  const parts: string[] = []
  if (nodeCount > 0) parts.push(`${nodeCount} 个节点`)
  if (edgeCount > 0) parts.push(`${edgeCount} 条连线`)
  const selectionText = parts.join('、')
  return (
    <>
      <div className='flex flex-col gap-4 p-4'>
        <div className='flex flex-col gap-1'>
          <h2 className='text-sm font-semibold'>已多选</h2>
          <p className='text-muted-foreground text-xs'>{selectionText}</p>
        </div>
        <Button
          className='text-destructive hover:text-destructive w-fit'
          onClick={() => setShowDeleteAlert(true)}
          size='sm'
          variant='outline'
        >
          <Trash2 className='size-3.5' />
          删除所选
        </Button>
      </div>
      <AlertDialog onOpenChange={setShowDeleteAlert} open={showDeleteAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除所选对象</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除 {selectionText} 吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onDelete()
                setShowDeleteAlert(false)
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function CodeBlock({ title, data }: { title: string; data: unknown }) {
  const text = JSON.stringify(data, null, 2)
  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <Label className='text-xs'>{title}</Label>
        <Button
          onClick={() => {
            void navigator.clipboard
              .writeText(text)
              .then(() => toast.success('已复制 JSON'))
              .catch(() => toast.error('复制失败'))
          }}
          size='sm'
          variant='ghost'
        >
          复制
        </Button>
      </div>
      <div className='overflow-hidden rounded-md border'>
        <CodeEditor
          height='260px'
          language='json'
          options={READONLY_EDITOR_OPTIONS}
          value={text}
        />
      </div>
    </div>
  )
}

function NodeOutputSchemaSection({
  nodeId,
  config,
}: {
  nodeId: string
  config:
    | AgentConfig
    | JoinConfig
    | LoopConfig
    | SupervisorConfig
    | HumanConfig
}) {
  const { updateNodeOutputSchema } = useWorkflowEditorStore()
  const schema: SchemaField[] = config.outputSchema ?? []
  return (
    <SchemaBuilder
      onChange={(nextSchema) => updateNodeOutputSchema(nodeId, nextSchema)}
      schema={schema}
    />
  )
}

/**
 * 右侧属性、运行与版本面板：遵循官方 shadcn 渐进式披露模式（Tabs + Accordion + FieldGroup）。
 */
export function NodeConfigPanel({
  workflowId,
  workflowName,
  workflowEnabled,
  publishedVersion,
  publishedDefinition,
  activeTab,
  onActiveTabChange,
  onRenameWorkflow,
  onRollbackVersion,
  runsRefreshRef,
  selectedRunId,
  onSelectRun,
}: NodeConfigPanelProps) {
  const {
    canvas,
    business,
    selectedNodeId,
    selectedEdgeId,
    selectedNodeIds,
    selectedEdgeIds,
    hasMultipleSelections,
    nodeRunStatuses,
    deleteSelected,
    deleteNode,
    deleteEdge,
    duplicateSelected,
    updateNodeLabel,
    updateNodeConfig,
    updateAgentConfig,
    updateStartInputSchema,
    updateEndOutputs,
  } = useWorkflowEditorStore()

  const selectedNode =
    canvas.nodes.find((node) => node.id === selectedNodeId) ?? null
  const selectedEdge =
    canvas.edges.find((edge) => edge.id === selectedEdgeId) ?? null
  const selectedConfig = selectedNode
    ? business.nodes[selectedNode.id]
    : undefined

  const [showDeleteNodeAlert, setShowDeleteNodeAlert] = useState(false)
  const [showDeleteEdgeAlert, setShowDeleteEdgeAlert] = useState(false)
  const [showDefinitionDialog, setShowDefinitionDialog] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [nameInput, setNameInput] = useState(workflowName)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNameInput(workflowName)
  }, [workflowName])

  const commitRename = async () => {
    const trimmed = nameInput.trim()
    if (trimmed.length === 0) {
      toast.error('工作流名称不能为空')
      setNameInput(workflowName)
      return
    }
    if (trimmed === workflowName) return
    try {
      await onRenameWorkflow(trimmed)
      toast.success('已重命名')
    } catch (error) {
      setNameInput(workflowName)
      toast.error(
        `重命名失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  const handleRefreshRuns = async () => {
    setIsRefreshing(true)
    try {
      await runsRefreshRef?.current?.()
    } finally {
      setIsRefreshing(false)
    }
  }

  const renderProperties = () => {
    if (hasMultipleSelections) {
      return (
        <MultiSelectionPanel
          edgeCount={selectedEdgeIds.length}
          nodeCount={selectedNodeIds.length}
          onDelete={deleteSelected}
        />
      )
    }

    if (selectedEdge && !selectedNode) {
      const sourceNode = canvas.nodes.find((n) => n.id === selectedEdge.source)
      const targetNode = canvas.nodes.find((n) => n.id === selectedEdge.target)
      return (
        <>
          <div className='flex flex-col gap-4 p-4'>
            <div className='flex items-center justify-between'>
              <Badge variant='secondary'>连线</Badge>
            </div>
            <div className='bg-muted/30 flex flex-col gap-2.5 rounded-md border p-3 text-xs'>
              <div className='flex items-center justify-between gap-2'>
                <span className='text-muted-foreground'>来源</span>
                <span className='font-medium'>
                  {sourceNode?.label ?? selectedEdge.source}
                </span>
              </div>
              <div className='flex items-center justify-between gap-2'>
                <span className='text-muted-foreground'>目标</span>
                <span className='font-medium'>
                  {targetNode?.label ?? selectedEdge.target}
                </span>
              </div>
              {selectedEdge.sourceHandle && (
                <div className='flex items-center justify-between gap-2'>
                  <span className='text-muted-foreground'>出口</span>
                  <span className='font-mono font-medium'>
                    {selectedEdge.sourceHandle}
                  </span>
                </div>
              )}
            </div>
            <Button
              className='text-destructive hover:text-destructive w-fit'
              onClick={() => setShowDeleteEdgeAlert(true)}
              size='sm'
              variant='outline'
            >
              <Trash2 className='size-3.5' />
              删除连线
            </Button>
          </div>
          <AlertDialog
            onOpenChange={setShowDeleteEdgeAlert}
            open={showDeleteEdgeAlert}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>删除连线</AlertDialogTitle>
                <AlertDialogDescription>
                  确认移除「{sourceNode?.label ?? selectedEdge.source}」到「
                  {targetNode?.label ?? selectedEdge.target}」的连接吗？
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    deleteEdge(selectedEdge.id)
                    setShowDeleteEdgeAlert(false)
                  }}
                >
                  删除
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )
    }

    if (!selectedNode) {
      return (
        <div className='flex flex-col gap-5 p-4'>
          <FieldGroup className='gap-4'>
            <Field className='gap-1.5'>
              <FieldLabel className='text-xs' htmlFor='workspace-name'>
                工作流名称
              </FieldLabel>
              <Input
                id='workspace-name'
                onBlur={() => void commitRename()}
                onChange={(event) => setNameInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.currentTarget.blur()
                  }
                }}
                value={nameInput}
              />
            </Field>
          </FieldGroup>

          <div className='flex flex-wrap items-center gap-2 text-xs tabular-nums'>
            <Badge
              className={
                publishedVersion !== null
                  ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'
                  : ''
              }
              variant={publishedVersion !== null ? 'outline' : 'secondary'}
            >
              {publishedVersion !== null ? `v${publishedVersion}` : '草稿'}
            </Badge>
            <Badge variant='secondary'>{canvas.nodes.length} 节点</Badge>
            <Badge variant='secondary'>{canvas.edges.length} 连线</Badge>
          </div>

          <Separator />

          <div className='flex flex-wrap items-center gap-2'>
            <Button
              onClick={() => setShowDefinitionDialog(true)}
              size='sm'
              variant='outline'
            >
              <Code2 className='size-3.5' />
              查看 JSON 定义
            </Button>
            <Button
              onClick={() => {
                void navigator.clipboard
                  .writeText(workflowId)
                  .then(() => toast.success('已复制工作流 ID'))
                  .catch(() => toast.error('复制失败'))
              }}
              size='sm'
              variant='ghost'
            >
              <Copy className='size-3.5' />
              复制 ID
            </Button>
          </div>
        </div>
      )
    }

    const nodeRunStatus = nodeRunStatuses[selectedNode.id]
    const hasSecondaryTabs =
      selectedConfig?.kind === 'agent' ||
      selectedConfig?.kind === 'start' ||
      selectedConfig?.kind === 'loop' ||
      selectedConfig?.kind === 'supervisor' ||
      selectedConfig?.kind === 'human' ||
      selectedConfig?.kind === 'join'

    return (
      <>
        <div className='flex flex-col gap-4 p-4'>
          {/* 节点头部：类型徽章 + 运行态 + 溢出菜单 */}
          <div className='flex items-center justify-between gap-2'>
            <div className='flex min-w-0 items-center gap-2'>
              <Badge variant='secondary'>
                {NODE_KIND_LABEL[selectedNode.kind]}
              </Badge>
              {nodeRunStatus && (
                <Badge
                  className={RUN_STATUS_META[nodeRunStatus].className}
                  variant='outline'
                >
                  {RUN_STATUS_META[nodeRunStatus].label}
                </Badge>
              )}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label='节点操作'
                  size='icon-sm'
                  type='button'
                  variant='ghost'
                >
                  <MoreHorizontal className='size-4' />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-44'>
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    disabled={
                      selectedNode.kind === 'start' ||
                      selectedNode.kind === 'end'
                    }
                    onClick={duplicateSelected}
                  >
                    <Copy className='size-3.5' />
                    复制节点
                    <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(selectedNode.id)
                        .then(() => toast.success('已复制节点引用 ID'))
                        .catch(() => toast.error('复制失败'))
                    }}
                  >
                    <Code2 className='size-3.5' />
                    复制引用 ID
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    className='text-destructive focus:text-destructive'
                    onClick={() => setShowDeleteNodeAlert(true)}
                  >
                    <Trash2 className='size-3.5' />
                    删除节点
                    <DropdownMenuShortcut>⌫</DropdownMenuShortcut>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <Field className='gap-1.5'>
            <FieldLabel className='text-xs' htmlFor='node-label'>
              步骤名称
            </FieldLabel>
            <Input
              id='node-label'
              onChange={(event) =>
                updateNodeLabel(selectedNode.id, event.target.value)
              }
              value={selectedNode.label}
            />
          </Field>

          {!selectedConfig && (
            <p className='text-destructive text-xs'>该节点缺少配置</p>
          )}

          {selectedConfig && hasSecondaryTabs && (
            <Tabs
              className='flex flex-col gap-3'
              defaultValue='basic'
              key={selectedNode.id}
            >
              <TabsList className='grid w-full grid-cols-3'>
                <TabsTrigger className='text-xs' value='basic'>
                  配置
                </TabsTrigger>
                <TabsTrigger className='text-xs' value='sample'>
                  调试样本
                </TabsTrigger>
                <TabsTrigger className='text-xs' value='advanced'>
                  高级
                </TabsTrigger>
              </TabsList>

              {/* 主配置：仅呈现高频必要项 */}
              <TabsContent className='mt-0 flex flex-col gap-4' value='basic'>
                {selectedConfig.kind === 'agent' && (
                  <FieldGroup className='gap-4'>
                    <AgentSelector
                      onChange={(agentCode) =>
                        updateAgentConfig(selectedNode.id, { agentCode })
                      }
                      value={selectedConfig.agentCode}
                    />
                    <Field className='gap-1.5'>
                      <FieldLabel className='text-xs' htmlFor='instruction'>
                        任务指令
                        <span className='text-destructive'>*</span>
                      </FieldLabel>
                      <TemplateBadgeTextarea
                        id='instruction'
                        onChange={(value) =>
                          updateAgentConfig(selectedNode.id, {
                            instruction: value,
                          })
                        }
                        placeholder='描述该步骤的任务，输入 @ 可插入上游变量'
                        rows={4}
                        value={selectedConfig.instruction}
                      />
                    </Field>
                  </FieldGroup>
                )}

                {selectedConfig.kind === 'start' && (
                  <div className='flex flex-col gap-4'>
                    <Field className='gap-1.5'>
                      <FieldLabel className='text-xs'>流程启动输入</FieldLabel>
                      <SchemaBuilder
                        onChange={(schema) =>
                          updateStartInputSchema(selectedNode.id, schema)
                        }
                        schema={selectedConfig.inputSchema}
                      />
                    </Field>
                    <Separator />
                    <StartTriggerSection
                      publishedVersion={publishedVersion}
                      startSchema={selectedConfig.inputSchema}
                      workflowEnabled={workflowEnabled}
                      workflowId={workflowId}
                      workflowName={workflowName}
                    />
                  </div>
                )}

                {(selectedConfig.kind === 'join' ||
                  selectedConfig.kind === 'loop' ||
                  selectedConfig.kind === 'supervisor' ||
                  selectedConfig.kind === 'human') && (
                  <DeclarativePrimaryForm
                    config={selectedConfig}
                    nodeId={selectedNode.id}
                  />
                )}
              </TabsContent>

              {/* 调试样本：单步试跑与 Data Pinning */}
              <TabsContent className='mt-0' value='sample'>
                <NodePinPanel
                  config={selectedConfig}
                  nodeId={selectedNode.id}
                  workflowId={workflowId}
                />
              </TabsContent>

              {/* 高级：按需展开的官方 Accordion */}
              <TabsContent className='mt-0' value='advanced'>
                <Accordion type='multiple'>
                  {selectedConfig.kind !== 'start' && (
                    <AccordionItem value='output-schema'>
                      <AccordionTrigger className='py-2.5 text-xs font-medium'>
                        输出字段约定
                      </AccordionTrigger>
                      <AccordionContent>
                        <NodeOutputSchemaSection
                          config={selectedConfig}
                          nodeId={selectedNode.id}
                        />
                      </AccordionContent>
                    </AccordionItem>
                  )}

                  {selectedConfig.kind === 'agent' && (
                    <>
                      <AccordionItem value='agent-inputs'>
                        <AccordionTrigger className='py-2.5 text-xs font-medium'>
                          输入参数映射
                        </AccordionTrigger>
                        <AccordionContent>
                          <AgentInputsEditor
                            inputs={selectedConfig.inputs ?? {}}
                            onChange={(inputs) =>
                              updateAgentConfig(selectedNode.id, { inputs })
                            }
                          />
                        </AccordionContent>
                      </AccordionItem>
                      <AccordionItem value='retry-timeout'>
                        <AccordionTrigger className='py-2.5 text-xs font-medium'>
                          重试与超时
                        </AccordionTrigger>
                        <AccordionContent>
                          <FieldGroup className='gap-3 pt-1'>
                            <Field className='gap-1.5'>
                              <FieldLabel
                                className='text-xs'
                                htmlFor='retryCount'
                              >
                                失败重试次数
                              </FieldLabel>
                              <Input
                                id='retryCount'
                                min={0}
                                onChange={(e) =>
                                  updateNodeConfig(
                                    selectedNode.id,
                                    restoreExecution(
                                      selectedConfig,
                                      'retryCount',
                                      e.target.value
                                    )
                                  )
                                }
                                placeholder='平台默认'
                                type='number'
                                value={
                                  selectedConfig.execution?.retryCount ?? ''
                                }
                              />
                            </Field>
                            <Field className='gap-1.5'>
                              <FieldLabel
                                className='text-xs'
                                htmlFor='timeoutSeconds'
                              >
                                单次超时（秒）
                              </FieldLabel>
                              <Input
                                id='timeoutSeconds'
                                min={1}
                                onChange={(e) =>
                                  updateNodeConfig(
                                    selectedNode.id,
                                    restoreExecution(
                                      selectedConfig,
                                      'timeoutSeconds',
                                      e.target.value
                                    )
                                  )
                                }
                                placeholder='平台默认'
                                type='number'
                                value={
                                  selectedConfig.execution?.timeoutSeconds ?? ''
                                }
                              />
                            </Field>
                          </FieldGroup>
                        </AccordionContent>
                      </AccordionItem>
                    </>
                  )}

                  <AccordionItem value='visible-variables'>
                    <AccordionTrigger className='py-2.5 text-xs font-medium'>
                      可用上游变量
                    </AccordionTrigger>
                    <AccordionContent>
                      <VisibleVariablesHint nodeId={selectedNode.id} />
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </TabsContent>
            </Tabs>
          )}

          {selectedConfig?.kind === 'condition' && (
            <div className='flex flex-col gap-3'>
              <ConditionBranchesEditor
                branches={selectedConfig.branches}
                defaultBranchId={selectedConfig.defaultBranchId}
                disabled={false}
                onChange={(patch) => {
                  const { defaultBranchId: patchDefault, ...restPatch } = patch
                  const { defaultBranchId: currentDefault, ...baseConfig } =
                    selectedConfig as ConditionConfig
                  const nextDefault =
                    patchDefault === ''
                      ? undefined
                      : (patchDefault ?? currentDefault)
                  updateNodeConfig(selectedNode.id, {
                    ...baseConfig,
                    ...restPatch,
                    ...(nextDefault ? { defaultBranchId: nextDefault } : {}),
                  })
                }}
              />
              <Accordion type='multiple'>
                <AccordionItem value='visible-variables'>
                  <AccordionTrigger className='py-2.5 text-xs font-medium'>
                    可用上游变量
                  </AccordionTrigger>
                  <AccordionContent>
                    <VisibleVariablesHint nodeId={selectedNode.id} />
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </div>
          )}

          {selectedConfig?.kind === 'end' && (
            <div className='flex flex-col gap-3'>
              <EndOutputsEditor
                onChange={(outputs) =>
                  updateEndOutputs(selectedNode.id, outputs)
                }
                outputs={selectedConfig.outputs}
              />
              <Accordion type='multiple'>
                <AccordionItem value='visible-variables'>
                  <AccordionTrigger className='py-2.5 text-xs font-medium'>
                    可用上游变量
                  </AccordionTrigger>
                  <AccordionContent>
                    <VisibleVariablesHint nodeId={selectedNode.id} />
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </div>
          )}

          {selectedConfig?.kind === 'parallel' && (
            <Empty className='border py-6'>
              <EmptyHeader>
                <EmptyMedia variant='icon'>
                  <GitFork className='size-4' />
                </EmptyMedia>
                <EmptyTitle className='text-xs'>并行分叉</EmptyTitle>
                <EmptyDescription className='text-xs'>
                  从右侧端口连接多个下游节点即可并行执行
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>

        <AlertDialog
          onOpenChange={setShowDeleteNodeAlert}
          open={showDeleteNodeAlert}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除节点</AlertDialogTitle>
              <AlertDialogDescription>
                确认删除「{selectedNode.label}」吗？
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  deleteNode(selectedNode.id)
                  setShowDeleteNodeAlert(false)
                }}
              >
                删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    )
  }

  return (
    <div className='bg-background flex h-full min-h-0 flex-col'>
      <Tabs
        className='flex h-full min-h-0 flex-col'
        onValueChange={(value) => onActiveTabChange(value as NodeConfigPanelTab)}
        value={activeTab}
      >
        <div className='shrink-0 border-b px-4 py-2'>
          <TabsList className='grid w-full grid-cols-3'>
            <TabsTrigger value='properties'>属性</TabsTrigger>
            <TabsTrigger value='runs'>运行</TabsTrigger>
            <TabsTrigger value='versions'>版本</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent
          className='mt-0 min-h-0 flex-1 overflow-y-auto'
          value='properties'
        >
          {renderProperties()}
        </TabsContent>

        <TabsContent
          className='mt-0 min-h-0 flex-1 overflow-y-auto p-4'
          value='runs'
        >
          <div className='mb-3 flex items-center justify-between'>
            <h2 className='text-sm font-semibold'>运行记录</h2>
            <Button
              aria-label='刷新运行记录'
              disabled={isRefreshing}
              onClick={() => void handleRefreshRuns()}
              size='icon-sm'
              type='button'
              variant='outline'
            >
              <RefreshCw
                className={isRefreshing ? 'size-3.5 animate-spin' : 'size-3.5'}
              />
            </Button>
          </div>
          <WorkflowRuns
            isActive={activeTab === 'runs'}
            onSelectRun={onSelectRun}
            refreshRef={runsRefreshRef}
            selectedRunId={selectedRunId}
            workflowId={workflowId}
          />
        </TabsContent>

        <TabsContent
          className='mt-0 min-h-0 flex-1 overflow-y-auto'
          value='versions'
        >
          <WorkflowVersionsPanel
            currentVersion={publishedVersion}
            onRollbackVersion={onRollbackVersion}
            refreshKey={publishedVersion}
            workflowId={workflowId}
          />
        </TabsContent>
      </Tabs>

      <Dialog
        onOpenChange={setShowDefinitionDialog}
        open={showDefinitionDialog}
      >
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-2xl'>
          <DialogHeader>
            <DialogTitle>流程定义 (JSON)</DialogTitle>
            <DialogDescription>
              只读定义快照，包含最新已发布版本与当前草稿。
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-4'>
            {publishedDefinition ? (
              <CodeBlock
                data={publishedDefinition}
                title={`已发布引擎定义（v${publishedDefinition.version}）`}
              />
            ) : (
              <div className='text-muted-foreground rounded-lg border border-dashed p-4 text-center text-xs'>
                尚未发布版本
              </div>
            )}
            <CodeBlock
              data={{ canvas, business }}
              title='当前草稿快照'
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
