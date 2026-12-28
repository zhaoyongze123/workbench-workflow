import { motion } from 'motion/react'
import {
  Bot,
  CircleDashed,
  Code2,
  Copy,
  FlaskConical,
  GitBranch,
  GitFork,
  GitMerge,
  MoreHorizontal,
  PlayCircle,
  RefreshCw,
  Square,
  Trash2,
  UserCheck,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import type { EditorProps } from '@monaco-editor/react'
import {
  isBusinessIdentifierField,
  type BusinessNodeConfig,
  type ConductorWorkflowDef,
  type SchemaField,
  type WorkflowNodeKind,
} from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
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
import { InfoTooltip } from '@/components/info-tooltip'
import { SPRING_SNAPPY } from '@/components/motion'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { StartTriggerSection } from '@/features/triggers/start-trigger-section'
import type { RunView } from './api/workflows-api'
import { AgentReferenceList } from './components/agent-reference-list'
import { AgentSelector } from './components/agent-selector'
import { NodeDataFlowBar } from './components/node-data-flow-bar'
import { NodePinPanel } from './components/node-pin-panel'
import { SchemaBuilder } from './components/schema-builder'
import { TemplateBadgeTextarea } from './components/template-badge-textarea'
import { WorkflowCapabilitySection } from './components/workflow-capability-section'
import { WorkflowDelegationSection } from './components/workflow-delegation-section'
import { WorkflowNotificationSection } from './components/workflow-notification-section'
import { AgentInputConfigSection } from './config/agent-input-config'
import { ConditionBranchesEditor } from './config/condition-branches-editor'
import { EndOutputsEditor } from './config/end-outputs-editor'
import { HumanNodeEditor } from './config/human-node-editor'
import { LoopNodeEditor } from './config/loop-node-editor'
import { JoinNodeEditor, ParallelNodeEditor } from './config/parallel-join-editor'
import { SupervisorNodeEditor } from './config/supervisor-node-editor'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
import { WorkflowRuns } from './workflow-runs'
import { WorkflowVersionsPanel } from './workflow-versions'

export type NodeConfigPanelTab = 'properties' | 'runs' | 'versions'

const LazyCodeEditor = lazy(() =>
  import('@/components/ui/code-editor').then((module) => ({
    default: module.CodeEditor,
  }))
)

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

const NODE_KIND_META: Record<
  WorkflowNodeKind,
  { label: string; icon: LucideIcon }
> = {
  start: { label: '开始', icon: PlayCircle },
  agent: { label: '智能体步骤', icon: Bot },
  condition: { label: '条件分支', icon: GitBranch },
  parallel: { label: '并行处理', icon: GitFork },
  join: { label: '分支汇聚', icon: GitMerge },
  loop: { label: '循环执行', icon: CircleDashed },
  supervisor: { label: '多智能体调度', icon: Users },
  human: { label: '人工确认', icon: UserCheck },
  end: { label: '结束', icon: Square },
}

const SAMPLE_TAB_LABEL: Partial<Record<WorkflowNodeKind, string>> = {
  start: '输入样本',
  agent: '试跑至此',
  supervisor: '试跑至此',
  human: '试跑样本',
  loop: '试跑样本',
  join: '试跑样本',
}

const DIRECT_TESTABLE_KINDS = new Set<WorkflowNodeKind>([
  'agent',
  'supervisor',
  'human',
])

interface NodeConfigPanelProps {
  workflowId: string
  workflowName: string
  workflowEnabled: boolean
  publishedVersion: number | null
  publishedVersionLabel?: string | null
  publishedInputSchema: SchemaField[] | null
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
type ConditionConfig = Extract<BusinessNodeConfig, { kind: 'condition' }>

const RUN_STATUS_META: Record<
  NodeRunStatus,
  { label: string; className: string }
> = {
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

function MultiSelectionPanel({
  nodeCount,
  edgeCount,
  onDelete,
}: {
  nodeCount: number
  edgeCount: number
  onDelete: () => void
}) {
  const parts: string[] = []
  if (nodeCount > 0) parts.push(`${nodeCount} 个节点`)
  if (edgeCount > 0) parts.push(`${edgeCount} 条连线`)
  const selectionText = parts.join('、')
  return (
    <div className='flex flex-col gap-4 p-4'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-sm font-semibold'>已多选</h2>
        <p className='text-xs text-muted-foreground'>{selectionText}</p>
      </div>
      <Button
        className='w-fit text-destructive hover:text-destructive'
        onClick={onDelete}
        size='sm'
        type='button'
        variant='outline'
      >
        <Trash2 className='size-3.5' />
        删除所选
      </Button>
    </div>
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
        <Suspense
          fallback={
            <div className='flex h-[260px] items-center justify-center text-xs text-muted-foreground'>
              正在加载代码视图…
            </div>
          }
        >
          <LazyCodeEditor
            height='260px'
            language='json'
            options={READONLY_EDITOR_OPTIONS}
            value={text}
          />
        </Suspense>
      </div>
    </div>
  )
}

/**
 * Agent 主配置区：
 * 按业务心智顺排「执行智能体 → 任务指令 → 输入配置 → 输出结果」，仅把运行治理项（会话、重试、超时）收入折叠高级设置。
 */
function AgentPrimaryEditor({
  workflowId,
  nodeId,
  config,
}: {
  workflowId: string
  nodeId: string
  config: AgentConfig
}) {
  const { updateAgentConfig, updateNodeConfig, updateNodeOutputSchema } =
    useWorkflowEditorStore()

  const sessionMode = config.session ?? 'isolated'
  const inheritUpstream = config.inheritUpstream ?? true

  return (
    <div className='flex flex-col gap-4' data-testid='agent-node-editor'>
      <FieldGroup className='gap-4'>
        <AgentSelector
          labelAction={
            <AgentReferenceList
              agentCodes={[config.agentCode]}
              nodeId={nodeId}
              workflowId={workflowId}
            />
          }
          onChange={(agentCode) => updateAgentConfig(nodeId, { agentCode })}
          value={config.agentCode}
        />

        <Field className='gap-1.5'>
          <FieldLabel className='text-xs' htmlFor='instruction'>
            任务指令
            <span className='text-destructive'>*</span>
          </FieldLabel>
          <TemplateBadgeTextarea
            id='instruction'
            onChange={(value) =>
              updateAgentConfig(nodeId, { instruction: value })
            }
            placeholder='描述该步骤的任务目标，输入 @ 可引用上游数据'
            rows={4}
            value={config.instruction}
          />
        </Field>

        <AgentInputConfigSection
          nodeId={nodeId}
          inheritUpstream={inheritUpstream}
          inputs={config.inputs ?? {}}
          onInheritUpstreamChange={(checked) =>
            updateAgentConfig(nodeId, { inheritUpstream: checked })
          }
          onInputsChange={(inputs) => updateAgentConfig(nodeId, { inputs })}
        />

        <div className='flex flex-col gap-1.5'>
          <div className='flex items-center justify-between'>
            <span className='text-xs font-medium'>输出结果</span>
            {(config.outputSchema?.length ?? 0) > 0 && (
              <span className='text-[11px] text-muted-foreground tabular-nums'>
                {config.outputSchema?.length} 个字段
              </span>
            )}
          </div>
          <SchemaBuilder
            addLabel='添加输出字段'
            onChange={(nextSchema) => updateNodeOutputSchema(nodeId, nextSchema)}
            schema={config.outputSchema ?? []}
          />
        </div>
      </FieldGroup>

      <Accordion type='multiple'>
        <AccordionItem className='border-b-0' value='agent-advanced'>
          <AccordionTrigger
            className='py-2 text-xs font-medium'
            data-testid='agent-advanced-trigger'
          >
            高级设置
          </AccordionTrigger>
          <AccordionContent className='flex flex-col gap-4 pt-1'>
            <Field className='gap-1.5'>
              <div className='flex items-center gap-1'>
                <FieldLabel className='text-xs'>会话策略</FieldLabel>
                <InfoTooltip
                  content={
                    sessionMode === 'run'
                      ? '同一次运行中，只有同一节点再次调用同一智能体时才复用会话，例如循环中的下一轮。不会共享其他节点的对话。'
                      : '每次调用新建会话。自动接收和指定输入仍会传入。'
                  }
                />
              </div>
              <ToggleGroup
                className='grid w-full grid-cols-2'
                onValueChange={(value) => {
                  if (value === 'isolated' || value === 'run') {
                    updateNodeConfig(nodeId, { ...config, session: value })
                  }
                }}
                size='sm'
                type='single'
                value={sessionMode}
                variant='outline'
              >
                <ToggleGroupItem className='text-xs' value='isolated'>
                  独立会话
                </ToggleGroupItem>
                <ToggleGroupItem className='text-xs' value='run'>
                  复用本节点会话
                </ToggleGroupItem>
              </ToggleGroup>
            </Field>

            <Field className='gap-1.5'>
              <FieldLabel className='text-xs'>运行超时与重试预设</FieldLabel>
              <div className='flex flex-wrap gap-1.5'>
                {(
                  [
                    { label: '快速响应 45s/0次', timeoutSeconds: 45, retryCount: 0 },
                    { label: '标准任务 120s/1次', timeoutSeconds: 120, retryCount: 1 },
                    { label: '深度分析 300s/2次', timeoutSeconds: 300, retryCount: 2 },
                  ] as const
                ).map((preset) => {
                  const active =
                    config.execution?.timeoutSeconds === preset.timeoutSeconds &&
                    config.execution?.retryCount === preset.retryCount
                  return (
                    <Button
                      className='h-6 px-2 text-[11px]'
                      key={preset.label}
                      onClick={() =>
                        updateNodeConfig(nodeId, {
                          ...config,
                          execution: {
                            ...config.execution,
                            timeoutSeconds: preset.timeoutSeconds,
                            retryCount: preset.retryCount,
                          },
                        })
                      }
                      size='sm'
                      type='button'
                      variant={active ? 'secondary' : 'outline'}
                    >
                      {preset.label}
                    </Button>
                  )
                })}
              </div>
            </Field>

            <div className='grid grid-cols-2 gap-2.5'>
              <Field className='gap-1.5'>
                <FieldLabel className='text-xs' htmlFor='retryCount'>
                  失败重试次数
                </FieldLabel>
                <Input
                  className='h-8 tabular-nums'
                  id='retryCount'
                  min={0}
                  onChange={(e) =>
                    updateNodeConfig(
                      nodeId,
                      restoreExecution(config, 'retryCount', e.target.value)
                    )
                  }
                  placeholder='默认'
                  type='number'
                  value={config.execution?.retryCount ?? ''}
                />
              </Field>
              <Field className='gap-1.5'>
                <FieldLabel className='text-xs' htmlFor='timeoutSeconds'>
                  单次超时（秒）
                </FieldLabel>
                <Input
                  className='h-8 tabular-nums'
                  id='timeoutSeconds'
                  min={1}
                  onChange={(e) =>
                    updateNodeConfig(
                      nodeId,
                      restoreExecution(config, 'timeoutSeconds', e.target.value)
                    )
                  }
                  placeholder='默认'
                  type='number'
                  value={config.execution?.timeoutSeconds ?? ''}
                />
              </Field>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}

/**
 * 右侧属性、运行与版本面板：
 * 按节点真实业务复杂度组织配置，按需披露高级设置，不堆砌空标签页或无意义表单。
 */
export function NodeConfigPanel({
  workflowId,
  workflowName,
  workflowEnabled,
  publishedVersion,
  publishedVersionLabel,
  publishedInputSchema,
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
    testStepRequest,
    undo,
    deleteSelected,
    deleteNode,
    deleteEdge,
    duplicateSelected,
    updateNodeLabel,
    updateNodeConfig,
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

  const [showDefinitionDialog, setShowDefinitionDialog] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [nameInput, setNameInput] = useState(workflowName)
  const [innerTab, setInnerTab] = useState<'basic' | 'sample'>('basic')
  const handledTestNonceRef = useRef(0)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNameInput(workflowName)
  }, [workflowName])

  // 切换选中节点时默认回到主配置
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInnerTab('basic')
  }, [selectedNodeId])

  // 画布快捷工具条点击“试跑至此”时自动切换到当前节点的试跑至此页签
  useEffect(() => {
    if (
      !testStepRequest ||
      testStepRequest.nonce === handledTestNonceRef.current
    ) {
      return
    }
    handledTestNonceRef.current = testStepRequest.nonce
    onActiveTabChange('properties')
    setInnerTab('sample')
  }, [testStepRequest, onActiveTabChange])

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

  const deleteWithUndo = (action: () => void, label: string) => {
    action()
    toast(`已删除${label}`, {
      action: {
        label: '撤销',
        onClick: () => undo(),
      },
    })
  }

  const renderPrimaryConfig = (
    nodeId: string,
    config: BusinessNodeConfig
  ) => {
    switch (config.kind) {
      case 'start': {
        const identifiers = config.inputSchema.filter(
          (field) => field.name && isBusinessIdentifierField(field)
        )
        return (
          <div className='flex flex-col gap-4' data-testid='start-node-editor'>
            <div className='flex flex-col gap-1.5'>
              <div className='flex items-center justify-between'>
                <span className='text-xs font-medium'>流程启动输入</span>
                {config.inputSchema.length > 0 && (
                  <span className='text-[11px] text-muted-foreground tabular-nums'>
                    {config.inputSchema.length} 个字段
                  </span>
                )}
              </div>
              <SchemaBuilder
                addLabel='添加输入字段'
                onChange={(schema) => updateStartInputSchema(nodeId, schema)}
                schema={config.inputSchema}
              />
            </div>
            {identifiers.length > 0 && (
              <Field className='gap-1.5'>
                <FieldLabel className='text-xs' htmlFor='business-identifier'>
                  业务标识（可选）
                </FieldLabel>
                <Select
                  value={config.businessIdentifierField ?? '@none'}
                  onValueChange={(value) =>
                    updateNodeConfig(nodeId, {
                      ...config,
                      businessIdentifierField: value === '@none' ? undefined : value,
                    })
                  }
                >
                  <SelectTrigger className='w-full text-xs' id='business-identifier' size='sm'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='@none'>不设置</SelectItem>
                    {identifiers.map((field) => (
                      <SelectItem key={field.id ?? field.name} value={field.name}>
                        {field.label || field.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className='text-xs text-muted-foreground'>
                  运行列表会显示该字段的值，方便按订单号等信息搜索。请勿选择敏感字段。
                </p>
              </Field>
            )}
            <Separator />
            <StartTriggerSection
              publishedVersion={publishedVersion}
              startSchema={publishedInputSchema ?? []}
              workflowEnabled={workflowEnabled}
              workflowId={workflowId}
              workflowName={workflowName}
            />
          </div>
        )
      }
      case 'agent':
        return (
          <AgentPrimaryEditor
            config={config}
            nodeId={nodeId}
            workflowId={workflowId}
          />
        )
      case 'condition':
        return (
          <ConditionBranchesEditor
            branches={config.branches}
            defaultBranchId={config.defaultBranchId}
            onChange={(patch) => {
              const { defaultBranchId: patchDefault, ...restPatch } = patch
              const { defaultBranchId: currentDefault, ...baseConfig } =
                config as ConditionConfig
              const nextDefault =
                patchDefault === ''
                  ? undefined
                  : (patchDefault ?? currentDefault)
              updateNodeConfig(nodeId, {
                ...baseConfig,
                ...restPatch,
                ...(nextDefault ? { defaultBranchId: nextDefault } : {}),
              })
            }}
          />
        )
      case 'parallel':
        return <ParallelNodeEditor nodeId={nodeId} />
      case 'join':
        return <JoinNodeEditor config={config} nodeId={nodeId} />
      case 'loop':
        return <LoopNodeEditor config={config} nodeId={nodeId} />
      case 'supervisor':
        return (
          <SupervisorNodeEditor
            config={config}
            nodeId={nodeId}
            workflowId={workflowId}
          />
        )
      case 'human':
        return <HumanNodeEditor config={config} nodeId={nodeId} />
      case 'end':
        return (
          <EndOutputsEditor
            onChange={(outputs) => updateEndOutputs(nodeId, outputs)}
            outputs={config.outputs}
          />
        )
    }
  }

  const renderProperties = () => {
    if (hasMultipleSelections) {
      return (
        <MultiSelectionPanel
          edgeCount={selectedEdgeIds.length}
          nodeCount={selectedNodeIds.length}
          onDelete={() => deleteWithUndo(deleteSelected, '选中项')}
        />
      )
    }

    if (selectedEdge && !selectedNode) {
      const sourceNode = canvas.nodes.find((n) => n.id === selectedEdge.source)
      const targetNode = canvas.nodes.find((n) => n.id === selectedEdge.target)
      return (
        <div className='flex flex-col gap-4 p-4'>
          <div className='flex items-center justify-between'>
            <Badge variant='secondary'>连线</Badge>
          </div>
          <div className='flex flex-col gap-2.5 rounded-md border bg-muted/30 p-3 text-xs'>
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
            className='w-fit text-destructive hover:text-destructive'
            onClick={() =>
              deleteWithUndo(() => deleteEdge(selectedEdge.id), '连线')
            }
            size='sm'
            type='button'
            variant='outline'
          >
            <Trash2 className='size-3.5' />
            删除连线
          </Button>
        </div>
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

          <div className='flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums'>
            <span
              className={
                publishedVersion !== null
                  ? 'font-medium text-emerald-700 dark:text-emerald-400'
                  : 'font-medium text-foreground'
              }
            >
              {publishedVersion !== null ? `已发布 v${publishedVersionLabel ?? publishedVersion}` : '草稿'}
            </span>
            <span>·</span>
            <span>{canvas.nodes.length} 个节点</span>
            <span>·</span>
            <span>{canvas.edges.length} 条连线</span>
          </div>

          <Separator />

          <WorkflowCapabilitySection
            publishedVersion={publishedVersion}
            workflowId={workflowId}
            workflowName={workflowName}
          />

          <Separator />

          <WorkflowDelegationSection workflowId={workflowId} />

          <Separator />

          <WorkflowNotificationSection workflowId={workflowId} />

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
    const kindMeta = NODE_KIND_META[selectedNode.kind]
    const KindIcon = kindMeta.icon
    const sampleTabLabel = selectedConfig
      ? SAMPLE_TAB_LABEL[selectedConfig.kind]
      : undefined
    const isSingletonEndpoint =
      selectedNode.kind === 'start' || selectedNode.kind === 'end'
    const showQuickTestButton =
      DIRECT_TESTABLE_KINDS.has(selectedNode.kind) && innerTab !== 'sample'

    return (
      <div className='flex flex-col gap-3.5 p-4'>
        {/* 统一节点头部：图标类型 + 状态 + 显性试跑至此入口 + 溢出菜单 */}
        <div className='flex items-center justify-between gap-2'>
          <div className='flex min-w-0 items-center gap-2'>
            <span className='inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
              <KindIcon className='size-3.5 text-foreground' />
              {kindMeta.label}
            </span>
            {nodeRunStatus && (
              <Badge
                className={RUN_STATUS_META[nodeRunStatus].className}
                variant='outline'
              >
                {RUN_STATUS_META[nodeRunStatus].label}
              </Badge>
            )}
          </div>

          <div className='flex shrink-0 items-center gap-1'>
            {showQuickTestButton && (
              <Button
                className='h-7 px-2 text-xs'
                data-testid='inspector-quick-test-button'
                onClick={() => setInnerTab('sample')}
                size='sm'
                type='button'
                variant='outline'
              >
                <FlaskConical className='size-3.5' />
                试跑至此
              </Button>
            )}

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
                    disabled={isSingletonEndpoint}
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
                    disabled={isSingletonEndpoint}
                    onClick={() =>
                      deleteWithUndo(
                        () => deleteNode(selectedNode.id),
                        `「${selectedNode.label}」`
                      )
                    }
                  >
                    <Trash2 className='size-3.5' />
                    {isSingletonEndpoint ? '起止节点不可删除' : '删除节点'}
                    {!isSingletonEndpoint && (
                      <DropdownMenuShortcut>⌫</DropdownMenuShortcut>
                    )}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* 显性步骤名称编辑 */}
        <Input
          aria-label='步骤名称'
          className='h-8 text-sm font-medium'
          data-testid='inspector-node-label-input'
          onChange={(event) =>
            updateNodeLabel(selectedNode.id, event.target.value)
          }
          placeholder='步骤名称'
          value={selectedNode.label}
        />

        {/* 一行按需展开的数据流摘要 */}
        <NodeDataFlowBar key={selectedNode.id} nodeId={selectedNode.id} />

        {!selectedConfig ? (
          <p className='text-xs text-destructive'>该节点缺少配置</p>
        ) : sampleTabLabel ? (
          <Tabs
            className='flex flex-col gap-3.5'
            onValueChange={(value) => setInnerTab(value as 'basic' | 'sample')}
            value={innerTab}
          >
            <TabsList className='grid w-full grid-cols-2'>
              <TabsTrigger className='relative text-xs' value='basic'>
                {innerTab === 'basic' && (
                  <motion.span
                    aria-hidden='true'
                    className='absolute inset-0 rounded-md bg-background shadow-xs'
                    layoutId='editor-node-subtab'
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className='relative z-10'>配置</span>
              </TabsTrigger>
              <TabsTrigger
                className='relative text-xs'
                data-testid='inspector-sample-tab'
                value='sample'
              >
                {innerTab === 'sample' && (
                  <motion.span
                    aria-hidden='true'
                    className='absolute inset-0 rounded-md bg-background shadow-xs'
                    layoutId='editor-node-subtab'
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className='relative z-10'>{sampleTabLabel}</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent className='mt-0' value='basic'>
              {renderPrimaryConfig(selectedNode.id, selectedConfig)}
            </TabsContent>

            <TabsContent className='mt-0' value='sample'>
              <NodePinPanel
                key={selectedNode.id}
                config={selectedConfig}
                nodeId={selectedNode.id}
                workflowId={workflowId}
              />
            </TabsContent>
          </Tabs>
        ) : (
          renderPrimaryConfig(selectedNode.id, selectedConfig)
        )}
      </div>
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col bg-background'>
      <Tabs
        className='flex h-full min-h-0 flex-col'
        onValueChange={(value) => onActiveTabChange(value as NodeConfigPanelTab)}
        value={activeTab}
      >
        <div className='shrink-0 border-b px-4 py-2'>
          <TabsList className='grid w-full grid-cols-3'>
            {(
              [
                { value: 'properties', label: '属性' },
                { value: 'runs', label: '运行' },
                { value: 'versions', label: '版本' },
              ] as const
            ).map((item) => (
              <TabsTrigger
                className='relative'
                key={item.value}
                value={item.value}
              >
                {activeTab === item.value && (
                  <motion.span
                    aria-hidden='true'
                    className='absolute inset-0 rounded-md bg-background shadow-xs'
                    layoutId='editor-inspector-tab'
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className='relative z-10'>{item.label}</span>
              </TabsTrigger>
            ))}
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
            isActive={activeTab === 'versions'}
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
          </DialogHeader>
          {showDefinitionDialog && (
            <div className='flex flex-col gap-4'>
              {publishedDefinition ? (
                <CodeBlock
                  data={publishedDefinition}
                  title={`已发布引擎定义（v${publishedDefinition.version}）`}
                />
              ) : (
                <div className='rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground'>
                  尚未发布版本
                </div>
              )}
              <CodeBlock
                data={{ canvas, business }}
                title='当前草稿快照'
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
