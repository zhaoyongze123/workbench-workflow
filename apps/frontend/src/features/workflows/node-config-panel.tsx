/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/workflow/node-config-panel.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：
 * - 移除 Jotai/Next/插件/Overlay 依赖，接入本项目 WorkflowEditor Context 与契约业务配置；
 * - 保留完整属性面板框架：多选/连线/工作区/节点属性、运行记录、定义查看；
 * - 节点表单通过 action-config-renderer 声明式渲染，模板字段复用 TemplateBadgeInput / TemplateBadgeTextarea，
 *   SchemaBuilder / Condition / End 输出等沿用已验证实现；
 * - 定义页签使用迁移后的 Monaco CodeEditor 展示真实 Conductor 定义与草稿契约。
 */
import { Copy, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import type { EditorProps } from '@monaco-editor/react'
import type {
  BusinessNodeConfig,
  ConductorWorkflowDef,
  SchemaField,
} from '@workbench-workflow/contracts'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { StartTriggerSection } from '@/features/triggers/start-trigger-section'
import type { RunView } from './api/workflows-api'
import { ActionConfigRenderer } from './config/action-config-renderer'
import { AgentInputsEditor } from './config/agent-inputs-editor'
import { ConditionBranchesEditor } from './config/condition-branches-editor'
import { EndOutputsEditor } from './config/end-outputs-editor'
import { getNodeConfigFields } from './config/node-config-fields'
import { SchemaBuilder } from './components/schema-builder'
import { VisibleVariablesHint } from './components/visible-variables-hint'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
import { WorkflowRuns } from './workflow-runs'
import { WorkflowVersionsPanel } from './workflow-versions'

export type NodeConfigPanelTab =
  | 'properties'
  | 'runs'
  | 'versions'
  | 'definition'

// 只读 JSON 展示：关闭 minimap 与折叠，保持固定高度内滚动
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

const RUN_STATUS_META: Record<
  NodeRunStatus,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  running: { label: '运行中', variant: 'secondary' },
  success: { label: '执行成功', variant: 'default' },
  error: { label: '执行失败', variant: 'destructive' },
  pending: { label: '等待执行', variant: 'outline' },
}

function parseSchemaField(value: unknown): SchemaField[] {
  if (typeof value !== 'string' || value.trim().length === 0) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? (parsed as SchemaField[]) : []
  } catch {
    return []
  }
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
        outputSchema: JSON.stringify(config.outputSchema ?? []),
      }
    case 'loop':
      return {
        mode: config.mode,
        collection: config.collection ?? '',
        condition: config.condition ?? '',
        maxIterations: config.maxIterations,
        outputSchema: JSON.stringify(config.outputSchema ?? []),
      }
    case 'supervisor':
      return {
        goal: config.goal,
        allowedAgents: config.allowedAgents.join(', '),
        maxSteps: config.maxSteps,
        outputSchema: JSON.stringify(config.outputSchema ?? []),
      }
    case 'human':
      return {
        title: config.title,
        description: config.description ?? '',
        assigneeRoles: config.assigneeRoles.join(', '),
        outputSchema: JSON.stringify(config.outputSchema ?? []),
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
    retryCount:
      key === 'retryCount' ? parsed : config.execution?.retryCount,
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

function AgentConfigForm({
  nodeId,
  config,
}: {
  nodeId: string
  config: AgentConfig
}) {
  const { updateAgentConfig, updateNodeConfig } = useWorkflowEditorStore()
  const formConfig: Record<string, unknown> = {
    agentCode: config.agentCode,
    instruction: config.instruction,
    retryCount: config.execution?.retryCount ?? '',
    timeoutSeconds: config.execution?.timeoutSeconds ?? '',
    outputSchema: JSON.stringify(config.outputSchema ?? []),
  }

  const handleUpdateConfig = (key: string, value: unknown) => {
    switch (key) {
      case 'agentCode':
        updateAgentConfig(nodeId, { agentCode: String(value ?? '') })
        return
      case 'instruction':
        updateAgentConfig(nodeId, { instruction: String(value ?? '') })
        return
      case 'retryCount':
      case 'timeoutSeconds':
        updateNodeConfig(
          nodeId,
          restoreExecution(config, key, value)
        )
        return
      case 'outputSchema':
        updateAgentConfig(nodeId, { outputSchema: parseSchemaField(value) })
        return
      default:
        return
    }
  }

  return (
    <div className='space-y-4'>
      <ActionConfigRenderer
        config={formConfig}
        fields={getNodeConfigFields('agent')}
        onUpdateConfig={handleUpdateConfig}
      />
      <AgentInputsEditor
        inputs={config.inputs ?? {}}
        onChange={(inputs) => updateAgentConfig(nodeId, { inputs })}
      />
    </div>
  )
}

function DeclarativeNodeConfigForm({
  nodeId,
  config,
}: {
  nodeId: string
  config: JoinConfig | LoopConfig | SupervisorConfig | HumanConfig
}) {
  const { updateNodeConfig } = useWorkflowEditorStore()
  const formConfig = buildDeclarativeFormConfig(config)

  const handleUpdateConfig = (key: string, value: unknown) => {
    switch (config.kind) {
      case 'join': {
        const next: JoinConfig = { ...config }
        if (key === 'waitFor') {
          next.waitFor = value === 'any' ? 'any' : 'all'
        } else if (key === 'outputSchema') {
          next.outputSchema = parseSchemaField(value)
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
        } else if (key === 'outputSchema') {
          next.outputSchema = parseSchemaField(value)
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
        } else if (key === 'outputSchema') {
          next.outputSchema = parseSchemaField(value)
        }
        updateNodeConfig(nodeId, next)
        return
      }
      case 'human': {
        const next: HumanConfig = { ...config }
        if (key === 'title') next.title = String(value ?? '')
        else if (key === 'description') next.description = String(value ?? '')
        else if (key === 'assigneeRoles') next.assigneeRoles = splitList(value)
        else if (key === 'outputSchema') {
          next.outputSchema = parseSchemaField(value)
        }
        updateNodeConfig(nodeId, next)
        return
      }
    }
  }

  return (
    <ActionConfigRenderer
      config={formConfig}
      fields={getNodeConfigFields(config.kind)}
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
      <div className='space-y-4 p-4'>
        <h2 className='font-semibold'>已选择多个对象</h2>
        <div className='space-y-2'>
          <Label>当前选择</Label>
          <p className='text-muted-foreground text-sm'>
            已选择 {selectionText}
          </p>
        </div>
        <Button
          className='text-muted-foreground'
          onClick={() => setShowDeleteAlert(true)}
          size='sm'
          variant='ghost'
        >
          <Trash2 className='mr-2 size-4' />
          删除所选
        </Button>
      </div>
      <AlertDialog onOpenChange={setShowDeleteAlert} open={showDeleteAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除所选对象</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除 {selectionText} 吗？该操作会从草稿中移除对应节点、连线与业务配置。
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
    <div className='space-y-2'>
      <div className='flex items-center justify-between'>
        <Label>{title}</Label>
        <Button
          onClick={() => {
            void navigator.clipboard
              .writeText(text)
              .then(() => toast.success('已复制'))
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
          height='380px'
          language='json'
          options={READONLY_EDITOR_OPTIONS}
          value={text}
        />
      </div>
    </div>
  )
}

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
    selectNode,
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

  const [showDeleteNodeAlert, setShowDeleteNodeAlert] = useState(false)
  const [showDeleteEdgeAlert, setShowDeleteEdgeAlert] = useState(false)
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
      toast.success('工作流名称已更新')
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
      return (
        <>
          <div className='space-y-4 p-4'>
            <div>
              <h2 className='font-semibold'>连线属性</h2>
              <p className='text-muted-foreground font-mono text-xs'>
                {selectedEdge.id}
              </p>
            </div>
            <div className='space-y-2'>
              <Label htmlFor='edge-id'>连线 ID</Label>
              <Input disabled id='edge-id' value={selectedEdge.id} />
            </div>
            <div className='space-y-2'>
              <Label htmlFor='edge-source'>源节点</Label>
              <Input disabled id='edge-source' value={selectedEdge.source} />
            </div>
            <div className='space-y-2'>
              <Label htmlFor='edge-target'>目标节点</Label>
              <Input disabled id='edge-target' value={selectedEdge.target} />
            </div>
            <div className='space-y-2'>
              <Label htmlFor='edge-handle'>分支出口（sourceHandle）</Label>
              <Input
                disabled
                id='edge-handle'
                placeholder='默认出口'
                value={selectedEdge.sourceHandle ?? ''}
              />
            </div>
            <Button
              className='text-muted-foreground'
              onClick={() => setShowDeleteEdgeAlert(true)}
              size='sm'
              variant='ghost'
            >
              <Trash2 className='mr-2 size-4' />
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
                  确认删除这条连接（{selectedEdge.source} →{' '}
                  {selectedEdge.target}）吗？草稿历史将记录本次操作。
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
        <div className='space-y-4 p-4'>
          <div>
            <h2 className='font-semibold'>工作流属性</h2>
            <p className='text-muted-foreground mt-1 text-xs'>
              未选择节点时展示工作区属性；在画布中选择节点或连线查看对应配置。
            </p>
          </div>
          <div className='space-y-2'>
            <Label htmlFor='workspace-name'>工作流名称</Label>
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
          </div>
          <div className='space-y-2'>
            <Label>工作流 ID</Label>
            <Input className='font-mono' disabled value={workflowId} />
          </div>
          <div className='flex flex-wrap gap-2'>
            {publishedVersion !== null ? (
              <Badge>已发布 v{publishedVersion}</Badge>
            ) : (
              <Badge variant='secondary'>尚未发布</Badge>
            )}
            <Badge variant='outline'>{canvas.nodes.length} 节点</Badge>
            <Badge variant='outline'>{canvas.edges.length} 连线</Badge>
          </div>
          <div className='bg-muted/40 text-muted-foreground rounded-md border p-3 text-xs leading-relaxed'>
            草稿保存画布与业务配置；点击工具栏“保存草稿”保存修改，点击“发布”生成可正式运行的版本。正式运行和触发器固定使用最近一次发布的版本。
          </div>
          {canvas.nodes.some((node) => node.kind === 'start') && (
            <div className='rounded-md border p-3 text-xs leading-relaxed'>
              <p className='font-medium'>配置触发方式</p>
              <p className='text-muted-foreground mt-1'>
                定时、Webhook 与手动触发属于工作流配置，在「开始」节点上设置；触发输入取值也按开始输入字段配置。
              </p>
              <Button
                className='mt-2'
                onClick={() => {
                  const startNode = canvas.nodes.find(
                    (node) => node.kind === 'start'
                  )
                  if (startNode) selectNode(startNode.id)
                }}
                size='sm'
                variant='outline'
              >
                选择开始节点
              </Button>
            </div>
          )}
        </div>
      )
    }

    const nodeRunStatus = nodeRunStatuses[selectedNode.id]

    return (
      <>
        <div className='space-y-4 p-4'>
          <div className='flex items-start justify-between gap-2'>
            <div className='min-w-0'>
              <h2 className='font-semibold'>节点属性</h2>
              <p className='text-muted-foreground truncate font-mono text-xs'>
                {selectedNode.kind} · {selectedNode.id}
              </p>
            </div>
            {nodeRunStatus && (
              <Badge variant={RUN_STATUS_META[nodeRunStatus].variant}>
                {RUN_STATUS_META[nodeRunStatus].label}
              </Badge>
            )}
          </div>

          <div className='space-y-2'>
            <Label htmlFor='node-label'>节点名称（仅展示）</Label>
            <Input
              id='node-label'
              onChange={(event) =>
                updateNodeLabel(selectedNode.id, event.target.value)
              }
              value={selectedNode.label}
            />
            <p className='text-muted-foreground text-xs'>
              稳定引用标识为{' '}
              <code className='font-mono'>{selectedNode.id}</code>
              ，重命名不会改变变量引用表达式
            </p>
          </div>

          {!selectedConfig && (
            <p className='text-destructive text-sm'>节点缺少业务配置</p>
          )}

          {selectedConfig?.kind === 'start' && (
            <div className='flex flex-col gap-3'>
              <Label>流程输入定义</Label>
              <SchemaBuilder
                onChange={(schema) =>
                  updateStartInputSchema(selectedNode.id, schema)
                }
                schema={selectedConfig.inputSchema}
              />
              <VisibleVariablesHint nodeId={selectedNode.id} />
              <StartTriggerSection
                publishedVersion={publishedVersion}
                startSchema={selectedConfig.inputSchema}
                workflowEnabled={workflowEnabled}
                workflowId={workflowId}
                workflowName={workflowName}
              />
            </div>
          )}

          {selectedConfig?.kind === 'end' && (
            <>
              <EndOutputsEditor
                onChange={(outputs) =>
                  updateEndOutputs(selectedNode.id, outputs)
                }
                outputs={selectedConfig.outputs}
              />
              <VisibleVariablesHint nodeId={selectedNode.id} />
            </>
          )}

          {selectedConfig?.kind === 'agent' && (
            <>
              <AgentConfigForm
                config={selectedConfig}
                nodeId={selectedNode.id}
              />
              <VisibleVariablesHint nodeId={selectedNode.id} />
            </>
          )}

          {selectedConfig?.kind === 'condition' && (
            <>
              <p className='text-muted-foreground rounded-md border bg-muted/30 p-2 text-[11px] leading-relaxed'>
                在画布中从条件节点右侧对应的分支端口连线到目标节点；所有分支最终需汇聚到同一节点或 End 后继续执行。
              </p>
              <ConditionBranchesEditor
                branches={selectedConfig.branches}
                defaultBranchId={selectedConfig.defaultBranchId}
                onChange={(patch) => {
                  const {
                    defaultBranchId: patchDefault,
                    ...restPatch
                  } = patch
                  const { defaultBranchId: currentDefault, ...baseConfig } =
                    selectedConfig as ConditionConfig
                  const nextDefault =
                    patchDefault === ''
                      ? undefined
                      : patchDefault ?? currentDefault
                  updateNodeConfig(selectedNode.id, {
                    ...baseConfig,
                    ...restPatch,
                    ...(nextDefault ? { defaultBranchId: nextDefault } : {}),
                  })
                }}
                disabled={false}
              />
              <p className='text-muted-foreground text-xs'>
                条件规则以结构化 ConditionRule
                保存；SWITCH 原生编译由控制节点开发线接入。
              </p>
              <VisibleVariablesHint nodeId={selectedNode.id} />
            </>
          )}

          {selectedConfig?.kind === 'parallel' && (
            <div className='bg-muted/40 space-y-1 rounded-md border p-3 text-xs'>
              <p className='font-medium'>并行节点无需额外业务配置</p>
              <p className='text-muted-foreground'>
                分支归属由画布连线与 sourceHandle 表达，编译时映射 Conductor
                FORK_JOIN。
              </p>
            </div>
          )}

          {selectedConfig &&
            (selectedConfig.kind === 'join' ||
              selectedConfig.kind === 'loop' ||
              selectedConfig.kind === 'supervisor' ||
              selectedConfig.kind === 'human') && (
              <>
                <DeclarativeNodeConfigForm
                  config={selectedConfig}
                  nodeId={selectedNode.id}
                />
                <VisibleVariablesHint nodeId={selectedNode.id} />
              </>
            )}

          <div className='flex items-center gap-2 pt-4'>
            <Button
              disabled={
                selectedNode.kind === 'start' || selectedNode.kind === 'end'
              }
              onClick={duplicateSelected}
              size='sm'
              title='复制节点（⌘D）'
              variant='ghost'
            >
              <Copy className='mr-2 size-4' />
              复制节点
            </Button>
            <Button
              className='text-muted-foreground'
              onClick={() => setShowDeleteNodeAlert(true)}
              size='sm'
              variant='ghost'
            >
              <Trash2 className='mr-2 size-4' />
              删除节点
            </Button>
          </div>
        </div>

        <AlertDialog
          onOpenChange={setShowDeleteNodeAlert}
          open={showDeleteNodeAlert}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除节点</AlertDialogTitle>
              <AlertDialogDescription>
                确认删除节点「{selectedNode.label}」（{selectedNode.id}
                ）吗？相关连线、业务配置及循环体子节点会一并移除，该操作可通过撤销恢复。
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
        <TabsList className='h-13 w-full shrink-0 justify-start gap-1 rounded-none border-b bg-transparent px-4 py-2'>
          <TabsTrigger value='properties'>属性</TabsTrigger>
          <TabsTrigger value='runs'>运行记录</TabsTrigger>
          <TabsTrigger value='versions'>版本</TabsTrigger>
          <TabsTrigger value='definition'>定义</TabsTrigger>
        </TabsList>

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
            <div>
              <h2 className='font-semibold'>运行记录</h2>
              <p className='text-muted-foreground mt-0.5 text-xs'>
                查看每次运行的状态与步骤输入输出
              </p>
            </div>
            <Button
              disabled={isRefreshing}
              onClick={() => void handleRefreshRuns()}
              size='sm'
              type='button'
              variant='outline'
            >
              <RefreshCw
                className={isRefreshing ? 'size-3.5 animate-spin' : 'size-3.5'}
              />
              刷新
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

        <TabsContent
          className='mt-0 min-h-0 flex-1 space-y-4 overflow-y-auto p-4'
          value='definition'
        >
          <div>
            <h2 className='font-semibold'>运行定义</h2>
            <p className='text-muted-foreground mt-0.5 text-xs'>
              展示实际发布提交给执行引擎的定义，以及当前草稿数据，便于核对与排查问题
            </p>
          </div>
          {publishedDefinition ? (
            <CodeBlock
              data={publishedDefinition}
              title={`已发布定义（v${publishedDefinition.version}）`}
            />
          ) : (
            <div className='text-muted-foreground rounded-lg border border-dashed p-4 text-center text-xs'>
              工作流尚未发布，发布后将在此展示实际提交给执行引擎的定义。
            </div>
          )}
          <CodeBlock
            data={{
              canvas,
              business,
            }}
            title='当前草稿数据（画布与业务配置）'
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
