/**
 * 最小真实执行闭环验证页：开始 → Agent A → Agent B → 结束。
 * 画布配置、保存草稿、刷新加载、发布到 Conductor、启动真实运行并回显结果。
 * 验证通过后再迁移 node-config-panel / workflow-toolbar / workflow-runs 等完整组件。
 */
import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Plus, Trash2 } from 'lucide-react'
import type {
  BusinessNodeConfig,
  EditorCanvasDocument,
  EndOutputMapping,
  JsonValue,
  VisibleVariable,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import * as api from '@/features/workflows/api/workflows-api'
import { SchemaBuilder } from '@/features/workflows/components/schema-builder'
import { TemplateBadgeInput } from '@/features/workflows/components/template-badge-input'
import { WorkflowCanvas } from '@/features/workflows/components/workflow-canvas'
import {
  useVisibleVariables,
  useWorkflowEditorStore,
  WorkflowEditorProvider,
} from '@/features/workflows/store/workflow-editor-store'

type AgentNodeConfig = Extract<BusinessNodeConfig, { kind: 'agent' }>

function formatError(error: unknown): string {
  if (error instanceof api.ApiError) {
    return error.issues.length > 0
      ? `${error.message}：${error.issues.join('；')}`
      : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

function buildSkeletonDraft(): {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
} {
  return {
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
        { id: 'agent_a', kind: 'agent', label: 'Agent A', position: { x: 260, y: 120 } },
        { id: 'agent_b', kind: 'agent', label: 'Agent B', position: { x: 520, y: 120 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 780, y: 120 } },
      ],
      edges: [
        { id: 'e_start_a', source: 'start', target: 'agent_a' },
        { id: 'e_a_b', source: 'agent_a', target: 'agent_b' },
        { id: 'e_b_end', source: 'agent_b', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [
            { name: 'topic', type: 'string', required: true, description: '需要处理的主题' },
          ],
        },
        agent_a: {
          kind: 'agent',
          agentCode: '',
          instruction: '',
          inputs: {},
          outputSchema: [],
        },
        agent_b: {
          kind: 'agent',
          agentCode: '',
          instruction: '',
          inputs: {},
          outputSchema: [],
        },
        end: { kind: 'end', outputs: [] },
      },
    },
  }
}

export const Route = createFileRoute('/workflow-editor-spike')({
  component: WorkflowEditorSpikePage,
})

function WorkflowEditorSpikePage() {
  const [loading, setLoading] = useState(true)
  const [workflow, setWorkflow] = useState<api.WorkflowDraftResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await api.listWorkflows()
        if (list.length > 0) {
          const draft = await api.getWorkflow(list[0].id)
          if (!cancelled) setWorkflow(draft)
        }
      } catch (err) {
        if (!cancelled) setError(formatError(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const handleCreate = async () => {
    setCreating(true)
    setError(null)
    try {
      const created = await api.createWorkflow({
        name: '未命名工作流',
        ...buildSkeletonDraft(),
      })
      setWorkflow(created)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setCreating(false)
    }
  }

  if (loading) {
    return <div className='p-6 text-sm'>正在加载工作流草稿…</div>
  }

  if (!workflow) {
    return (
      <div className='mx-auto max-w-3xl p-6'>
        <Card>
          <CardHeader>
            <CardTitle>最小闭环验证：开始 → Agent A → Agent B → 结束</CardTitle>
            <CardDescription>
              当前没有工作流草稿。新建后将得到一条可编辑的四节点线性流程草稿。
            </CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            {error && <p className='text-destructive text-sm'>{error}</p>}
            <Button disabled={creating} onClick={() => void handleCreate()}>
              {creating ? '创建中…' : '新建工作流'}
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <WorkflowEditorProvider
      initialBusiness={workflow.business}
      initialCanvas={workflow.canvas}
      key={workflow.id}
    >
      <EditorWorkspace workflow={workflow} />
    </WorkflowEditorProvider>
  )
}

function EditorWorkspace({ workflow }: { workflow: api.WorkflowDraftResponse }) {
  const { canvas, business, selectedNodeId, selectNode, moveNode } =
    useWorkflowEditorStore()
  const [draftRevision, setDraftRevision] = useState(workflow.draftRevision)
  const [publishedVersion, setPublishedVersion] = useState<number | null>(
    workflow.publishedVersion
  )
  const [publishResult, setPublishResult] = useState<api.PublishResponse | null>(
    null
  )
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const handleSave = async () => {
    setSaving(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const saved = await api.saveWorkflowDraft(workflow.id, {
        canvas,
        business,
      })
      setDraftRevision(saved.draftRevision)
      setStatusMessage(`草稿已保存（revision ${saved.draftRevision}）`)
    } catch (err) {
      setErrorMessage(formatError(err))
    } finally {
      setSaving(false)
    }
  }

  const handlePublish = async () => {
    setPublishing(true)
    setErrorMessage(null)
    setStatusMessage(null)
    try {
      const result = await api.publishWorkflow(workflow.id)
      setPublishedVersion(result.version)
      setPublishResult(result)
      setStatusMessage(
        `已发布到 Conductor：v${result.version}（正式运行固定使用该发布版本）`
      )
    } catch (err) {
      setErrorMessage(formatError(err))
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className='mx-auto flex max-w-7xl flex-col gap-4 p-4'>
      <div>
        <h1 className='text-2xl font-bold'>工作流最小闭环验证</h1>
        <p className='text-muted-foreground mt-1 text-sm'>
          画布与业务配置保存为草稿，发布时编译为 Conductor 原生 Workflow
          Definition；变量引用使用稳定节点标识与原生 {'${...}'} 表达式。
        </p>
      </div>

      <div className='flex flex-wrap items-center gap-2'>
        <Button disabled={saving} onClick={() => void handleSave()}>
          {saving ? '保存中…' : '保存草稿'}
        </Button>
        <Button
          disabled={publishing}
          onClick={() => void handlePublish()}
          variant='secondary'
        >
          {publishing ? '发布中…' : '发布到 Conductor'}
        </Button>
        {draftRevision > 0 && (
          <Badge variant='outline'>草稿 revision {draftRevision}</Badge>
        )}
        {publishedVersion !== null && (
          <Badge>已发布 v{publishedVersion}</Badge>
        )}
        <span className='text-muted-foreground text-xs'>工作流 {workflow.id}</span>
      </div>

      {statusMessage && (
        <p className='text-sm text-emerald-600' data-testid='status-message'>
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className='text-destructive text-sm' data-testid='error-message'>
          {errorMessage}
        </p>
      )}

      <div className='grid gap-4 lg:grid-cols-[1fr_420px]'>
        <div className='flex min-w-0 flex-col gap-4'>
          <Card>
            <CardHeader>
              <CardTitle>流程画布</CardTitle>
              <CardDescription>
                点击节点选择配置，拖动后保存草稿的位置；节点 id 是变量引用的稳定标识
              </CardDescription>
            </CardHeader>
            <CardContent>
              <WorkflowCanvas
                canvas={canvas}
                onMoveNode={moveNode}
                onSelectNode={selectNode}
                selectedNodeId={selectedNodeId}
              />
            </CardContent>
          </Card>

          {publishResult && (
            <Card>
              <CardHeader>
                <CardTitle>实际编译的 Conductor 工作流定义（v{publishResult.version}）</CardTitle>
                <CardDescription>
                  发布接口返回的 WorkflowDef 原样展示，可直接对照 Conductor API
                </CardDescription>
              </CardHeader>
              <CardContent>
                <pre
                  className='bg-muted max-h-80 overflow-auto rounded-md p-3 font-mono text-xs'
                  data-testid='workflow-def-json'
                >
                  {JSON.stringify(publishResult.workflowDef, null, 2)}
                </pre>
              </CardContent>
            </Card>
          )}

          <RunPanel
            publishedVersion={publishedVersion}
            workflowId={workflow.id}
          />
        </div>

        <Card className='h-fit'>
          <CardHeader>
            <CardTitle>节点配置</CardTitle>
            <CardDescription>
              只保存 Workbench 业务配置，不重复 Conductor 通用流程语义
            </CardDescription>
          </CardHeader>
          <CardContent>
            <NodeConfigPanel />
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function NodeConfigPanel() {
  const {
    canvas,
    business,
    selectedNodeId,
    updateNodeLabel,
    updateStartInputSchema,
    updateAgentConfig,
    updateNodeOutputSchema,
    updateEndOutputs,
  } = useWorkflowEditorStore()
  const node = canvas.nodes.find((item) => item.id === selectedNodeId)
  if (!node) {
    return <p className='text-muted-foreground text-sm'>请选择画布中的节点</p>
  }
  const config = business.nodes[node.id]

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='node-label'>节点名称（仅展示）</Label>
        <Input
          id='node-label'
          onChange={(event) => updateNodeLabel(node.id, event.target.value)}
          value={node.label}
        />
        <p className='text-muted-foreground text-xs'>
          稳定引用标识：<code className='font-mono'>{node.id}</code> ·
          类型 {node.kind}（重命名不改变变量引用）
        </p>
      </div>

      {!config ? (
        <p className='text-destructive text-sm'>节点缺少业务配置</p>
      ) : config.kind === 'start' ? (
        <div className='flex flex-col gap-3'>
          <Label>流程输入定义</Label>
          <SchemaBuilder
            onChange={(schema) => updateStartInputSchema(node.id, schema)}
            schema={config.inputSchema}
          />
          <VisibleVariablesHint nodeId={node.id} />
        </div>
      ) : config.kind === 'agent' ? (
        <div className='flex flex-col gap-4'>
          <AgentConfigEditor
            config={config}
            onChange={(patch) => updateAgentConfig(node.id, patch)}
          />
          <div className='flex flex-col gap-2'>
            <Label>输出约定</Label>
            <SchemaBuilder
              onChange={(schema) => updateNodeOutputSchema(node.id, schema)}
              schema={config.outputSchema ?? []}
            />
          </div>
          <VisibleVariablesHint nodeId={node.id} />
        </div>
      ) : config.kind === 'end' ? (
        <div className='flex flex-col gap-3'>
          <EndOutputsEditor
            nodeId={node.id}
            onChange={(outputs) => updateEndOutputs(node.id, outputs)}
            outputs={config.outputs}
          />
          <VisibleVariablesHint nodeId={node.id} />
        </div>
      ) : (
        <p className='text-muted-foreground text-sm'>
          节点类型 {config.kind} 的配置与编译尚未在本轮最小闭环实现。
        </p>
      )}
    </div>
  )
}

function AgentConfigEditor({
  config,
  onChange,
}: {
  config: AgentNodeConfig
  onChange: (patch: Partial<AgentNodeConfig>) => void
}) {
  const inputEntries = Object.entries(config.inputs ?? {})

  const renameInputKey = (oldKey: string, newKey: string) => {
    if (!newKey || newKey === oldKey) return
    const current = config.inputs ?? {}
    if (newKey in current) return
    const next: Record<string, JsonValue> = {}
    for (const [key, value] of Object.entries(current)) {
      next[key === oldKey ? newKey : key] = value
    }
    onChange({ inputs: next })
  }

  const updateInputValue = (key: string, value: JsonValue) => {
    onChange({ inputs: { ...(config.inputs ?? {}), [key]: value } })
  }

  const addInput = () => {
    const current = config.inputs ?? {}
    let index = inputEntries.length + 1
    let key = `input_${index}`
    while (key in current) {
      index += 1
      key = `input_${index}`
    }
    onChange({ inputs: { ...current, [key]: '' } })
  }

  const removeInput = (key: string) => {
    const next = { ...(config.inputs ?? {}) }
    delete next[key]
    onChange({ inputs: next })
  }

  return (
    <>
      <div className='flex flex-col gap-2'>
        <Label htmlFor='agent-code'>Agent 引用（agentCode）</Label>
        <Input
          id='agent-code'
          onChange={(event) => onChange({ agentCode: event.target.value })}
          placeholder='例如 calc-agent'
          value={config.agentCode}
        />
      </div>

      <div className='flex flex-col gap-2'>
        <Label htmlFor='agent-instruction'>任务指令（输入 @ 引用可见变量）</Label>
        <TemplateBadgeInput
          id='agent-instruction'
          onChange={(value) => onChange({ instruction: value })}
          placeholder='例如：基于 @ 给出结论'
          value={config.instruction}
        />
        <p className='text-muted-foreground text-xs'>
          底层保存原生 {'${nodeId.output.field}'} 表达式，由 Conductor
          在调度任务时解析
        </p>
      </div>

      <div className='flex flex-col gap-2'>
        <div className='flex items-center justify-between'>
          <Label>输入映射（inputs）</Label>
          <Button onClick={addInput} size='sm' type='button' variant='outline'>
            <Plus className='size-4' />
            添加输入
          </Button>
        </div>
        {inputEntries.length === 0 ? (
          <p className='text-muted-foreground text-xs'>暂无输入映射</p>
        ) : (
          <div className='flex flex-col gap-2'>
            {inputEntries.map(([key, value]) => (
              <div className='flex flex-col gap-2 rounded-md border p-2' key={key}>
                <div className='flex items-center gap-2'>
                  <Input
                    onChange={(event) => renameInputKey(key, event.target.value)}
                    value={key}
                  />
                  <Button
                    onClick={() => removeInput(key)}
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <Trash2 className='size-4' />
                  </Button>
                </div>
                <TemplateBadgeInput
                  onChange={(nextValue) => updateInputValue(key, nextValue)}
                  placeholder='输入值或 @ 引用可见变量'
                  value={
                    typeof value === 'string'
                      ? value
                      : JSON.stringify(value)
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

function EndOutputsEditor({
  nodeId,
  outputs,
  onChange,
}: {
  nodeId: string
  outputs: EndOutputMapping[]
  onChange: (outputs: EndOutputMapping[]) => void
}) {
  const updateOutput = (index: number, patch: Partial<EndOutputMapping>) => {
    onChange(
      outputs.map((output, currentIndex) =>
        currentIndex === index ? { ...output, ...patch } : output
      )
    )
  }

  const addOutput = () => {
    let index = outputs.length + 1
    const names = new Set(outputs.map((output) => output.name))
    let name = `output_${index}`
    while (names.has(name)) {
      index += 1
      name = `output_${index}`
    }
    onChange([...outputs, { name, value: '' }])
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <Label>最终输出映射（outputParameters）</Label>
        <Button onClick={addOutput} size='sm' type='button' variant='outline'>
          <Plus className='size-4' />
          添加输出
        </Button>
      </div>
      {outputs.length === 0 ? (
        <p className='text-muted-foreground text-xs'>
          尚未配置最终输出；正式运行后不会返回顶层结果字段
        </p>
      ) : (
        <div className='flex flex-col gap-2'>
          {outputs.map((output, index) => (
            <div
              className='flex flex-col gap-2 rounded-md border p-2'
              key={`${nodeId}-${index}`}
            >
              <div className='flex items-center gap-2'>
                <Input
                  onChange={(event) =>
                    updateOutput(index, { name: event.target.value })
                  }
                  placeholder='输出字段名'
                  value={output.name}
                />
                <Button
                  onClick={() =>
                    onChange(outputs.filter((_, currentIndex) => currentIndex !== index))
                  }
                  size='icon'
                  type='button'
                  variant='ghost'
                >
                  <Trash2 className='size-4' />
                </Button>
              </div>
              <TemplateBadgeInput
                onChange={(value) => updateOutput(index, { value })}
                placeholder='@ 引用上游可见变量'
                value={
                  typeof output.value === 'string'
                    ? output.value
                    : JSON.stringify(output.value)
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function describeVisibleVariable(variable: VisibleVariable): string {
  if (variable.source === 'workflowInput') {
    return `工作流输入.${variable.path.join('.')}`
  }
  if (variable.source === 'loopItem') {
    return `${variable.nodeLabel}.当前元素`
  }
  if (variable.source === 'loopIndex') {
    return `${variable.nodeLabel}.轮次`
  }
  return `${variable.nodeLabel}.${variable.path.join('.')}`
}

function VisibleVariablesHint({ nodeId }: { nodeId: string }) {
  const variables = useVisibleVariables(nodeId)
  return (
    <div className='flex flex-col gap-2'>
      <Label>当前节点可见变量</Label>
      {variables.length === 0 ? (
        <p className='text-muted-foreground text-xs'>
          暂无可引用变量（上游节点需显式声明输出约定）
        </p>
      ) : (
        <ul
          className='bg-muted/40 max-h-40 space-y-1 overflow-auto rounded-md border p-2 font-mono text-xs'
          data-testid='visible-variables'
        >
          {variables.map((variable) => (
            <li key={variable.token}>
              <code>{variable.token}</code>
              <span className='text-muted-foreground ml-2 font-sans'>
                {describeVisibleVariable(variable)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'TERMINATED'])

function RunPanel({
  workflowId,
  publishedVersion,
}: {
  workflowId: string
  publishedVersion: number | null
}) {
  const [inputText, setInputText] = useState('')
  const [run, setRun] = useState<api.RunView | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const startRun = async () => {
    setError(null)
    let parsed: unknown
    try {
      parsed = inputText.trim().length > 0 ? JSON.parse(inputText) : {}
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
    setStarting(true)
    try {
      const started = await api.startWorkflowRun(
        workflowId,
        parsed as Record<string, JsonValue>
      )
      setRun(await api.getWorkflowRun(started.runId))
    } catch (err) {
      setError(formatError(err))
    } finally {
      setStarting(false)
    }
  }

  useEffect(() => {
    if (!run || TERMINAL_STATUSES.has(run.status)) return
    const timer = window.setTimeout(() => {
      void api
        .getWorkflowRun(run.runId)
        .then((next) => setRun(next))
        .catch((err: unknown) => setError(formatError(err)))
    }, 800)
    return () => window.clearTimeout(timer)
  }, [run])

  return (
    <Card>
      <CardHeader>
        <CardTitle>测试运行（固定已发布版本）</CardTitle>
        <CardDescription>
          正式运行只使用最近一次发布快照；结果实时读取 Conductor 执行与任务输入输出
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <div className='flex flex-col gap-2'>
          <Label htmlFor='run-input'>启动输入（JSON 对象，需满足 Start 输入定义）</Label>
          <Textarea
            id='run-input'
            onChange={(event) => setInputText(event.target.value)}
            placeholder='{"topic": "请输入真实主题"}'
            rows={3}
            value={inputText}
          />
        </div>
        <div className='flex items-center gap-2'>
          <Button
            disabled={starting || publishedVersion === null}
            onClick={() => void startRun()}
          >
            {starting ? '启动中…' : '运行'}
          </Button>
          {publishedVersion === null && (
            <span className='text-muted-foreground text-xs'>
              请先发布到 Conductor
            </span>
          )}
        </div>
        {error && (
          <p className='text-destructive text-sm' data-testid='run-error'>
            {error}
          </p>
        )}

        {run && (
          <div className='flex flex-col gap-3' data-testid='run-result'>
            <div className='flex flex-wrap items-center gap-2'>
              <Badge variant={run.status === 'COMPLETED' ? 'default' : 'secondary'}>
                {run.status}
              </Badge>
              <span className='text-muted-foreground text-xs'>
                runId {run.runId} · Conductor {run.conductorWorkflowId} · v
                {run.workflowVersion}
              </span>
            </div>
            {run.reasonForIncompletion && (
              <p className='text-destructive text-sm'>
                失败原因：{run.reasonForIncompletion}
              </p>
            )}
            <div className='flex flex-col gap-2'>
              <Label>最终输出</Label>
              <pre
                className='bg-muted rounded-md p-3 font-mono text-xs whitespace-pre-wrap'
                data-testid='run-output'
              >
                {run.output ? JSON.stringify(run.output, null, 2) : '（尚无最终输出）'}
              </pre>
            </div>
            <div className='flex flex-col gap-2'>
              <Label>实际节点任务（{run.tasks.length}）</Label>
              {run.tasks.map((task) => (
                <div
                  className='flex flex-col gap-2 rounded-md border p-3 text-xs'
                  data-testid={`run-task-${task.referenceTaskName ?? 'unknown'}`}
                  key={task.taskId ?? task.referenceTaskName ?? 'task'}
                >
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='font-mono font-semibold'>
                      {task.referenceTaskName}
                    </span>
                    <Badge variant='outline'>{task.taskType}</Badge>
                    <Badge variant={task.status === 'COMPLETED' ? 'default' : 'secondary'}>
                      {task.status}
                    </Badge>
                  </div>
                  <div>
                    <div className='text-muted-foreground mb-1'>任务输入</div>
                    <pre className='bg-muted max-h-40 overflow-auto rounded p-2 font-mono'>
                      {JSON.stringify(task.inputData, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <div className='text-muted-foreground mb-1'>任务输出</div>
                    <pre className='bg-muted max-h-40 overflow-auto rounded p-2 font-mono'>
                      {task.outputData
                        ? JSON.stringify(task.outputData, null, 2)
                        : '（尚无输出）'}
                    </pre>
                  </div>
                  {task.reasonForIncompletion && (
                    <p className='text-destructive'>
                      失败原因：{task.reasonForIncompletion}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
