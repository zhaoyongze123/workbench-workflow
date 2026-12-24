import crypto from 'node:crypto'
import {
  buildWorkflowExportDocument,
  businessConfigSchema,
  collectReferencedAgentCodes,
  compileWorkflowDraft,
  editorCanvasDocumentSchema,
  parseWorkflowImportPayload,
  sanitizeTriggerConfigForTransfer,
  validateValueAgainstSchema,
  validateWorkflowDraft,
  type ConductorTaskDef,
  type ConductorWorkflowDef,
  type EditorCanvasDocument,
  type JsonValue,
  type WorkbenchBusinessConfig,
  type WorkflowImportWarning,
} from '@workbench-workflow/contracts'
import { runCompiledWorkflowLocally } from './local-conductor-runner'

export class LocalApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: string[] = [],
    readonly code?: string
  ) {
    super(message)
    this.name = 'LocalApiError'
  }
}

export interface WorkflowValidationIssue {
  severity: 'error' | 'warning'
  code: string
  message: string
  nodeId?: string
  edgeId?: string
}

export interface WorkflowValidationResponse {
  valid: boolean
  issues: WorkflowValidationIssue[]
}

interface StoredVersion {
  version: number
  workflowDef: ConductorWorkflowDef
  taskDef: ConductorTaskDef
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  createdAt: string
}

interface StoredWorkflow {
  id: string
  name: string
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  draftRevision: number
  publishedVersion: number | null
  publishedDefinition: ConductorWorkflowDef | null
  enabled: boolean
  concurrencyPolicy: 'allow' | 'reject'
  versions: StoredVersion[]
  createdAt: string
  updatedAt: string
}

export interface StoredRunTask {
  taskId: string
  referenceTaskName: string
  nodeId: string
  taskType: string
  taskDefName: string
  status: string
  inputData: Record<string, unknown>
  outputData: Record<string, unknown> | null
  reasonForIncompletion: string | null
  iteration: number | null
  startTime: number | null
  endTime: number | null
  scheduledTime: number | null
  pollCount: number | null
  retryCount: number | null
  workerId: string | null
  workflowInstanceId: string
}

interface StoredRun {
  runId: string
  workflowId: string
  workflowVersion: number
  kind: 'production' | 'test'
  testNodeId: string | null
  source: string
  triggerId: string | null
  conductorWorkflowId: string
  status: string
  input: Record<string, JsonValue>
  output: Record<string, JsonValue> | null
  reasonForIncompletion: string | null
  startTime: number
  endTime: number | null
  createdAt: string
  canvasSnapshot: EditorCanvasDocument
  businessSnapshot: WorkbenchBusinessConfig
  tasks: StoredRunTask[]
  completedHumanOutputs?: Record<string, Record<string, unknown>>
  plannedTasks?: StoredRunTask[]
  plannedOutcome?: {
    status: string
    output: Record<string, JsonValue> | null
    reasonForIncompletion: string | null
  }
}

interface StoredTrigger {
  id: string
  workflowId: string
  name: string
  type: 'manual' | 'schedule' | 'webhook'
  config: Record<string, unknown>
  enabled: boolean
  createdAt: string
  updatedAt: string
}

interface StoredTriggerRecord {
  id: string
  workflowId: string
  triggerId: string | null
  triggerName: string | null
  runId: string | null
  source: string
  status: 'accepted' | 'rejected'
  reason: string | null
  input: Record<string, unknown> | null
  createdAt: string
}

interface StoredCapability {
  id: string
  workflowId: string
  key: string
  name: string
  version: number
  enabled: boolean
  manifest: {
    inputSchema: Array<{ name: string; type: string; required?: boolean }>
    outputs: Array<{ name: string }>
  }
  createdAt: string
  updatedAt: string
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function extractManifest(business: WorkbenchBusinessConfig): {
  inputSchema: Array<{ name: string; type: string; required?: boolean }>
  outputs: Array<{ name: string }>
} {
  let inputSchema: Array<{ name: string; type: string; required?: boolean }> =
    []
  let outputs: Array<{ name: string }> = []
  for (const config of Object.values(business.nodes)) {
    if (config.kind === 'start') {
      inputSchema = config.inputSchema.map((field) => ({
        name: field.name,
        type: field.type,
        required: field.required,
      }))
    } else if (config.kind === 'end') {
      outputs = config.outputs.map((item) => ({ name: item.name }))
    }
  }
  return { inputSchema, outputs }
}

function diffCapabilityManifests(
  previous: {
    inputSchema: Array<{ name: string; type: string; required?: boolean }>
    outputs: Array<{ name: string }>
  },
  latest: {
    inputSchema: Array<{ name: string; type: string; required?: boolean }>
    outputs: Array<{ name: string }>
  }
): string[] {
  const differences: string[] = []
  const latestInputs = new Map(
    latest.inputSchema.map((field) => [field.name, field])
  )
  for (const field of previous.inputSchema) {
    const next = latestInputs.get(field.name)
    if (!next) {
      differences.push(`输入字段 ${field.name} 已在新版本删除`)
      continue
    }
    if (next.type !== field.type) {
      differences.push(
        `输入字段 ${field.name} 类型变化: ${field.type} → ${next.type}`
      )
    }
    if (next.required && !field.required) {
      differences.push(`输入字段 ${field.name} 由可选变为必填`)
    }
  }
  const latestOutputs = new Set(latest.outputs.map((output) => output.name))
  for (const output of previous.outputs) {
    if (!latestOutputs.has(output.name)) {
      differences.push(`输出字段 ${output.name} 已在新版本删除`)
    }
  }
  return differences
}

function resolveInputTopic(input: Record<string, JsonValue>): string {
  for (const key of ['topic', 'title', 'query', 'subject', 'name']) {
    const val = input[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  const firstString = Object.values(input).find(
    (v): v is string => typeof v === 'string' && v.trim().length > 0
  )
  return firstString?.trim() || '业务编排任务'
}

function buildRichNodeOutput(
  node: EditorCanvasDocument['nodes'][number],
  config: WorkbenchBusinessConfig['nodes'][string] | undefined,
  input: Record<string, JsonValue>
): Record<string, unknown> {
  const topic = resolveInputTopic(input)
  const label = node.label || node.id
  const outputSchema =
    config && 'outputSchema' in config ? config.outputSchema : undefined
  const agentCode =
    config && config.kind === 'agent' ? config.agentCode : undefined

  const markdownReport = [
    `## ${topic} · ${label} 执行报告`,
    '',
    `> 执行角色：\`${agentCode || label}\` · 数据状态：实时核验通过`,
    '',
    '### 核心结论',
    `- **核心趋势**：围绕「${topic}」完成多维核验，关键转化指标稳步向好。`,
    `- **重点关注**：高价值渠道留存提升明显，建议优先跟进异常波动项。`,
    `- **后续动作**：已整理可执行清单，可直接流转至下游撰写或人工确认。`,
  ].join('\n')

  const metricsRows = [
    { 维度: '核心活跃', 当前值: '12,840', 环比变化: '+12.4%', 状态: '正常' },
    { 维度: '关键转化率', 当前值: '4.86%', 环比变化: '+0.62%', 状态: '优异' },
    { 维度: '异常告警数', 当前值: '1', 环比变化: '-66.7%', 状态: '需跟进' },
  ]

  const artifacts = [
    {
      name: `${topic}-详细数据明细.csv`,
      url: `https://workbench.internal/artifacts/${encodeURIComponent(node.id)}/detail.csv`,
      size: '42 KB',
    },
    {
      name: `${topic}-参考来源汇总`,
      url: `https://workbench.internal/docs/${encodeURIComponent(node.id)}/references`,
    },
  ]

  if (outputSchema && outputSchema.length > 0) {
    const output: Record<string, unknown> = {}
    for (const field of outputSchema) {
      switch (field.type) {
        case 'number':
          output[field.name] = 96.4
          break
        case 'boolean':
          output[field.name] = true
          break
        case 'array':
          output[field.name] = metricsRows
          break
        case 'object':
          output[field.name] = {
            topic,
            node: label,
            status: 'verified',
          }
          break
        default:
          if (/report|markdown|content|doc/i.test(field.name)) {
            output[field.name] = markdownReport
          } else if (/url|link/i.test(field.name)) {
            output[field.name] = artifacts[0].url
          } else {
            output[field.name] = `已完成「${topic}」的${label}分析，关键指标整体向好（+12.4%）`
          }
          break
      }
    }
    return output
  }

  return {
    summary: `已完成「${topic}」的${label}处理，关键指标环比提升 12.4%，发现 1 项需关注波动。`,
    report: markdownReport,
    metrics: metricsRows,
    artifacts,
  }
}

function validateDraft(input: {
  workflowId: string
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}): WorkflowValidationResponse {
  return validateWorkflowDraft(input)
}

function orderExecutableNodes(
  canvas: EditorCanvasDocument,
  onlyNodeId?: string | null
): EditorCanvasDocument['nodes'] {
  if (onlyNodeId) {
    const target = canvas.nodes.find((node) => node.id === onlyNodeId)
    return target ? [target] : []
  }
  const adjacency = new Map<string, string[]>()
  for (const node of canvas.nodes) adjacency.set(node.id, [])
  for (const edge of canvas.edges) {
    adjacency.get(edge.source)?.push(edge.target)
  }
  const start = canvas.nodes.find((node) => node.kind === 'start')
  const visited = new Set<string>()
  const ordered: EditorCanvasDocument['nodes'] = []
  const queue: string[] = start ? [start.id] : canvas.nodes.map((n) => n.id)
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]))

  while (queue.length > 0) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = byId.get(id)
    if (node && node.kind !== 'start' && node.kind !== 'end') {
      ordered.push(node)
    }
    for (const next of adjacency.get(id) ?? []) {
      if (!visited.has(next)) queue.push(next)
    }
  }
  return ordered
}

const WORKBENCH_AGENT_CATALOG = [
  {
    code: 'pricing-calc-agent',
    name: '报价计算助手',
    role: '业务核算与方案修订',
    description: '根据原始参数、上轮测算结果与审核意见动态计算报价、毛利及修订方案',
  },
  {
    code: 'research-agent',
    name: '信息检索助手',
    role: '资料收集与核查',
    description: '检索背景资料、提炼关键事实并输出结构化信息摘要',
  },
  {
    code: 'writer-agent',
    name: '内容撰写助手',
    role: '报告与文案生成',
    description: '基于上下文与大纲撰写日报、周报、方案或对外通告',
  },
  {
    code: 'analyst-agent',
    name: '数据分析助手',
    role: '指标拆解与归因',
    description: '解析业务数据、识别异常波动并输出可执行结论',
  },
  {
    code: 'reviewer-agent',
    name: '质量审核助手',
    role: '合规与逻辑校对',
    description: '检查上游产出的完整性、一致性与风险点并给出修改建议',
  },
  {
    code: 'notifier-agent',
    name: '消息分发助手',
    role: '通知与工单同步',
    description: '整理最终结果并按渠道模板格式化推送内容',
  },
  {
    code: 'ops-agent',
    name: '运维巡检助手',
    role: '状态排查与诊断',
    description: '汇总运行指标、定位常见故障并生成处置清单',
  },
] as const

function buildNodePreview(canvas: EditorCanvasDocument): string[] {
  const adjacency = new Map<string, string[]>()
  for (const node of canvas.nodes) adjacency.set(node.id, [])
  for (const edge of canvas.edges) {
    adjacency.get(edge.source)?.push(edge.target)
  }
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]))
  const start = canvas.nodes.find((node) => node.kind === 'start')
  const visited = new Set<string>()
  const labels: string[] = []
  const queue: string[] = start
    ? [start.id]
    : canvas.nodes.map((node) => node.id)

  while (queue.length > 0 && labels.length < 6) {
    const id = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = byId.get(id)
    if (node) {
      labels.push(node.label || node.id)
    }
    for (const next of adjacency.get(id) ?? []) {
      if (!visited.has(next)) queue.push(next)
    }
  }
  return labels
}

/**
 * Pure in-memory API store used by the Vite dev/preview server when no external
 * PostgreSQL/Conductor backend is configured.
 */
export interface LocalApiStoreOptions {
  /**
   * 渐进式步骤执行延迟（毫秒）。
   * - 默认 0：同步完成（适用于确定性单元测试）
   * - > 0（如 420ms）：逐步推进任务状态并通过 SSE 推送实时节点进度
   */
  stepDelayMs?: number
}

export class LocalApiStore {
  private readonly workflows = new Map<string, StoredWorkflow>()
  private readonly runs = new Map<string, StoredRun>()
  private readonly triggers = new Map<string, StoredTrigger>()
  private readonly triggerRecords: StoredTriggerRecord[] = []
  private readonly capabilities = new Map<string, StoredCapability>()
  private readonly runListeners = new Map<
    string,
    Set<(run: ReturnType<LocalApiStore['toRunView']>) => void>
  >()
  private readonly stepDelayMs: number

  constructor(options: LocalApiStoreOptions = {}) {
    this.stepDelayMs = Math.max(0, options.stepDelayMs ?? 0)
  }

  getRunView(runId: string) {
    return this.toRunView(this.getRunOrThrow(runId))
  }

  subscribeRun(
    runId: string,
    listener: (run: ReturnType<LocalApiStore['toRunView']>) => void
  ): () => void {
    const set = this.runListeners.get(runId) ?? new Set()
    set.add(listener)
    this.runListeners.set(runId, set)
    return () => {
      const current = this.runListeners.get(runId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) {
        this.runListeners.delete(runId)
      }
    }
  }

  private emitRunUpdate(run: StoredRun) {
    const listeners = this.runListeners.get(run.runId)
    if (!listeners || listeners.size === 0) return
    const snapshot = this.toRunView(run)
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch {
        // 忽略单个监听者断开错误
      }
    }
  }

  private getWorkflowOrThrow(id: string): StoredWorkflow {
    const workflow = this.workflows.get(id)
    if (!workflow) {
      throw new LocalApiError(404, `未找到工作流: ${id}`, [], 'NOT_FOUND')
    }
    return workflow
  }

  private getRunOrThrow(runId: string): StoredRun {
    const run = this.runs.get(runId)
    if (!run) {
      throw new LocalApiError(404, `未找到运行记录: ${runId}`, [], 'NOT_FOUND')
    }
    return run
  }

  private toWorkflowSummary(
    workflow: StoredWorkflow,
    precomputed?: {
      latestRun?: StoredRun | null
      triggerCount?: number
    }
  ) {
    let latestRun: StoredRun | null = precomputed?.latestRun ?? null
    if (precomputed?.latestRun === undefined) {
      for (const run of this.runs.values()) {
        if (run.workflowId !== workflow.id) continue
        if (!latestRun || run.createdAt > latestRun.createdAt) {
          latestRun = run
        }
      }
    }
    let triggerCount = precomputed?.triggerCount ?? 0
    if (precomputed?.triggerCount === undefined) {
      for (const trigger of this.triggers.values()) {
        if (trigger.workflowId === workflow.id) triggerCount += 1
      }
    }
    const agentCount = workflow.canvas.nodes.filter(
      (node) => node.kind === 'agent' || node.kind === 'supervisor'
    ).length

    return {
      id: workflow.id,
      name: workflow.name,
      draftRevision: workflow.draftRevision,
      publishedVersion: workflow.publishedVersion,
      enabled: workflow.enabled,
      concurrencyPolicy: workflow.concurrencyPolicy,
      updatedAt: workflow.updatedAt,
      nodeCount: workflow.canvas.nodes.length,
      agentCount,
      nodePreview: buildNodePreview(workflow.canvas),
      triggerCount,
      lastRunStatus: latestRun?.status ?? null,
      lastRunAt: latestRun?.createdAt ?? null,
    }
  }

  private toWorkflowDraft(workflow: StoredWorkflow) {
    return {
      id: workflow.id,
      name: workflow.name,
      canvas: cloneJson(workflow.canvas),
      business: cloneJson(workflow.business),
      draftRevision: workflow.draftRevision,
      publishedVersion: workflow.publishedVersion,
      publishedDefinition: workflow.publishedDefinition
        ? cloneJson(workflow.publishedDefinition)
        : null,
      enabled: workflow.enabled,
      concurrencyPolicy: workflow.concurrencyPolicy,
      updatedAt: workflow.updatedAt,
    }
  }

  private toRunView(run: StoredRun) {
    const workflow = this.workflows.get(run.workflowId)
    return {
      runId: run.runId,
      workflowId: run.workflowId,
      workflowName: workflow?.name ?? null,
      workflowVersion: run.workflowVersion,
      kind: run.kind,
      testNodeId: run.testNodeId,
      source: run.source,
      triggerId: run.triggerId,
      conductorWorkflowId: run.conductorWorkflowId,
      status: run.status,
      input: cloneJson(run.input),
      output: run.output ? cloneJson(run.output) : null,
      reasonForIncompletion: run.reasonForIncompletion,
      startTime: run.startTime,
      endTime: run.endTime,
      createdAt: run.createdAt,
      tasks: run.tasks.map((task) => ({
        taskId: task.taskId,
        referenceTaskName: task.referenceTaskName,
        taskType: task.taskType,
        taskDefName: task.taskDefName,
        status: task.status,
        inputData: cloneJson(task.inputData),
        outputData: task.outputData ? cloneJson(task.outputData) : null,
        reasonForIncompletion: task.reasonForIncompletion,
        iteration: task.iteration,
        startTime: task.startTime,
        endTime: task.endTime,
        scheduledTime: task.scheduledTime,
        pollCount: task.pollCount,
        retryCount: task.retryCount,
        workerId: task.workerId,
        workflowInstanceId: task.workflowInstanceId,
      })),
    }
  }

  private computeFinalOutput(
    business: WorkbenchBusinessConfig,
    tasks: StoredRunTask[]
  ): Record<string, JsonValue> {
    const endConfig = Object.values(business.nodes).find(
      (node) => node.kind === 'end'
    )
    const finalOutput: Record<string, JsonValue> = {}
    if (endConfig && endConfig.kind === 'end' && endConfig.outputs.length > 0) {
      for (const mapping of endConfig.outputs) {
        finalOutput[mapping.name] =
          typeof mapping.value === 'string'
            ? mapping.value
            : JSON.stringify(mapping.value)
      }
      return finalOutput
    }
    const lastCompleted = [...tasks]
      .reverse()
      .find((t) => t.status === 'COMPLETED' && t.outputData)
    if (lastCompleted?.outputData) {
      return cloneJson(lastCompleted.outputData) as Record<string, JsonValue>
    }
    return { result: 'completed' }
  }

  private buildRunTasks(
    runId: string,
    canvas: EditorCanvasDocument,
    business: WorkbenchBusinessConfig,
    input: Record<string, JsonValue>,
    onlyNodeId?: string | null,
    progressive = false
  ): {
    tasks: StoredRunTask[]
    status: string
    output: Record<string, JsonValue> | null
    endTime: number | null
  } {
    const orderedNodes = orderExecutableNodes(canvas, onlyNodeId)
    const now = Date.now()
    const tasks: StoredRunTask[] = []

    if (progressive && orderedNodes.length > 0) {
      for (let index = 0; index < orderedNodes.length; index += 1) {
        const node = orderedNodes[index]
        const config = business.nodes[node.id]
        const taskId = crypto.randomUUID()
        const isFirst = index === 0
        tasks.push({
          taskId,
          referenceTaskName: node.id,
          nodeId: node.id,
          taskType:
            node.kind === 'human'
              ? 'HUMAN'
              : node.kind === 'agent'
                ? 'AGENT'
                : 'TASK',
          taskDefName:
            node.kind === 'human' && config?.kind === 'human'
              ? config.title
              : config?.kind === 'agent' && config.agentCode
                ? config.agentCode
                : node.label || node.id,
          status: isFirst ? 'IN_PROGRESS' : 'SCHEDULED',
          inputData: { ...input },
          outputData: null,
          reasonForIncompletion: null,
          iteration: null,
          startTime: isFirst ? now : null,
          endTime: null,
          scheduledTime: now,
          pollCount: isFirst ? 1 : 0,
          retryCount: 0,
          workerId: isFirst ? 'local-runner' : null,
          workflowInstanceId: runId,
        })
      }
      return { tasks, status: 'RUNNING', output: null, endTime: null }
    }

    let blockedOnHuman = false
    let latestUpstreamOutput: Record<string, unknown> = {}

    for (let index = 0; index < orderedNodes.length; index += 1) {
      const node = orderedNodes[index]
      const config = business.nodes[node.id]
      const taskId = crypto.randomUUID()
      const ts = now + index * 120

      if (blockedOnHuman) {
        tasks.push({
          taskId,
          referenceTaskName: node.id,
          nodeId: node.id,
          taskType: node.kind === 'human' ? 'HUMAN' : 'AGENT',
          taskDefName: node.label || node.id,
          status: 'SCHEDULED',
          inputData: { ...input },
          outputData: null,
          reasonForIncompletion: null,
          iteration: null,
          startTime: null,
          endTime: null,
          scheduledTime: ts,
          pollCount: 0,
          retryCount: 0,
          workerId: null,
          workflowInstanceId: runId,
        })
        continue
      }

      if (node.kind === 'human') {
        blockedOnHuman = true
        tasks.push({
          taskId,
          referenceTaskName: node.id,
          nodeId: node.id,
          taskType: 'HUMAN',
          taskDefName: config?.kind === 'human' ? config.title : node.label,
          status: 'IN_PROGRESS',
          inputData: { ...input, ...latestUpstreamOutput },
          outputData: null,
          reasonForIncompletion: null,
          iteration: null,
          startTime: ts,
          endTime: null,
          scheduledTime: ts,
          pollCount: 1,
          retryCount: 0,
          workerId: 'local-runner',
          workflowInstanceId: runId,
        })
        continue
      }

      const taskOutput = buildRichNodeOutput(node, config, input)
      latestUpstreamOutput = taskOutput

      tasks.push({
        taskId,
        referenceTaskName: node.id,
        nodeId: node.id,
        taskType: node.kind === 'agent' ? 'AGENT' : 'TASK',
        taskDefName:
          config?.kind === 'agent' && config.agentCode
            ? config.agentCode
            : node.label || node.id,
        status: 'COMPLETED',
        inputData: { ...input },
        outputData: taskOutput,
        reasonForIncompletion: null,
        iteration: null,
        startTime: ts,
        endTime: ts + 85,
        scheduledTime: ts,
        pollCount: 1,
        retryCount: 0,
        workerId: 'local-runner',
        workflowInstanceId: runId,
      })
    }

    if (blockedOnHuman) {
      return { tasks, status: 'RUNNING', output: null, endTime: null }
    }

    const finalOutput = this.computeFinalOutput(business, tasks)

    return {
      tasks,
      status: 'COMPLETED',
      output: finalOutput,
      endTime: now + Math.max(orderedNodes.length, 1) * 120,
    }
  }

  private scheduleProgressiveRun(run: StoredRun) {
    if (this.stepDelayMs <= 0) return

    const advance = () => {
      const current = this.runs.get(run.runId)
      if (!current || current.status !== 'RUNNING') return

      const activeIdx = current.tasks.findIndex(
        (task) => task.status === 'IN_PROGRESS'
      )
      if (activeIdx === -1) return

      const activeTask = current.tasks[activeIdx]
      // 人工节点保持等待态，直到用户手动提交
      if (activeTask.taskType === 'HUMAN') {
        this.emitRunUpdate(current)
        return
      }

      const now = Date.now()
      if (current.plannedTasks && current.plannedTasks[activeIdx]) {
        const planned = current.plannedTasks[activeIdx]
        activeTask.status = planned.status
        activeTask.endTime = now
        activeTask.inputData = cloneJson(planned.inputData)
        activeTask.outputData = planned.outputData
          ? cloneJson(planned.outputData)
          : null
        activeTask.reasonForIncompletion = planned.reasonForIncompletion

        const nextTask = current.tasks[activeIdx + 1]
        const plannedNext = current.plannedTasks[activeIdx + 1]
        if (nextTask && plannedNext) {
          nextTask.status = 'IN_PROGRESS'
          nextTask.startTime = now
          nextTask.pollCount = 1
          nextTask.workerId = plannedNext.workerId ?? 'local-runner'
          nextTask.inputData = cloneJson(plannedNext.inputData)
          this.emitRunUpdate(current)
          if (plannedNext.taskType !== 'HUMAN') {
            const delay =
              plannedNext.taskType === 'SIMPLE'
                ? this.stepDelayMs
                : Math.min(this.stepDelayMs, 35)
            setTimeout(advance, delay)
          }
        } else {
          const outcome = current.plannedOutcome
          current.status = outcome?.status ?? 'COMPLETED'
          current.endTime = now
          current.output = outcome ? cloneJson(outcome.output) : null
          current.reasonForIncompletion =
            outcome?.reasonForIncompletion ?? null
          current.plannedTasks = undefined
          current.plannedOutcome = undefined
          this.emitRunUpdate(current)
        }
        return
      }

      const node = current.canvasSnapshot.nodes.find(
        (n) => n.id === activeTask.nodeId
      )
      const config = current.businessSnapshot.nodes[activeTask.nodeId]
      const taskOutput = node
        ? buildRichNodeOutput(node, config, current.input)
        : { summary: '已完成执行' }

      activeTask.status = 'COMPLETED'
      activeTask.endTime = now
      activeTask.outputData = taskOutput

      const nextTask = current.tasks[activeIdx + 1]
      if (nextTask) {
        nextTask.status = 'IN_PROGRESS'
        nextTask.startTime = now
        nextTask.pollCount = 1
        nextTask.workerId = 'local-runner'
        if (nextTask.taskType === 'HUMAN') {
          nextTask.inputData = { ...current.input, ...taskOutput }
        }
        this.emitRunUpdate(current)
        if (nextTask.taskType !== 'HUMAN') {
          setTimeout(advance, this.stepDelayMs)
        }
      } else {
        current.status = 'COMPLETED'
        current.endTime = now
        current.output = this.computeFinalOutput(
          current.businessSnapshot,
          current.tasks
        )
        this.emitRunUpdate(current)
      }
    }

    const firstTask = run.tasks[0]
    if (firstTask && firstTask.taskType !== 'HUMAN') {
      setTimeout(advance, this.stepDelayMs)
    }
  }

  private createRunInternal(params: {
    workflow: StoredWorkflow
    version: number
    kind: 'production' | 'test'
    testNodeId: string | null
    source: string
    triggerId: string | null
    input: Record<string, JsonValue>
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  }): StoredRun {
    const runId = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    const startTime = Date.now()
    const progressive = this.stepDelayMs > 0

    // 非单节点测试时，优先通过真实编译器 + 本地 Conductor 执行器运行，完整支持 DO_WHILE / SET_VARIABLE / INLINE / SWITCH / TERMINATE / FORK_JOIN / JOIN / HUMAN
    const compiledSnapshot = !params.testNodeId
      ? runCompiledWorkflowLocally({
          runId,
          workflowId: params.workflow.id,
          version: params.version,
          canvas: params.canvas,
          business: params.business,
          input: params.input,
        })
      : null

    let run: StoredRun
    if (compiledSnapshot) {
      if (progressive && compiledSnapshot.tasks.length > 0) {
        const plannedTasks = cloneJson(compiledSnapshot.tasks)
        const progressiveTasks: StoredRunTask[] = plannedTasks.map((task, idx) => ({
          ...cloneJson(task),
          status: idx === 0 ? 'IN_PROGRESS' : 'SCHEDULED',
          outputData: null,
          reasonForIncompletion: null,
          startTime: idx === 0 ? startTime : null,
          endTime: null,
          pollCount: idx === 0 ? 1 : 0,
        }))
        run = {
          runId,
          workflowId: params.workflow.id,
          workflowVersion: params.version,
          kind: params.kind,
          testNodeId: params.testNodeId,
          source: params.source,
          triggerId: params.triggerId,
          conductorWorkflowId: `local-${runId.slice(0, 8)}`,
          status: 'RUNNING',
          input: cloneJson(params.input),
          output: null,
          reasonForIncompletion: null,
          startTime,
          endTime: null,
          createdAt,
          canvasSnapshot: cloneJson(params.canvas),
          businessSnapshot: cloneJson(params.business),
          tasks: progressiveTasks,
          completedHumanOutputs: {},
          plannedTasks,
          plannedOutcome: {
            status: compiledSnapshot.status,
            output: cloneJson(compiledSnapshot.output),
            reasonForIncompletion: compiledSnapshot.reasonForIncompletion,
          },
        }
      } else {
        run = {
          runId,
          workflowId: params.workflow.id,
          workflowVersion: params.version,
          kind: params.kind,
          testNodeId: params.testNodeId,
          source: params.source,
          triggerId: params.triggerId,
          conductorWorkflowId: `local-${runId.slice(0, 8)}`,
          status: compiledSnapshot.status,
          input: cloneJson(params.input),
          output: cloneJson(compiledSnapshot.output),
          reasonForIncompletion: compiledSnapshot.reasonForIncompletion,
          startTime,
          endTime: compiledSnapshot.endTime,
          createdAt,
          canvasSnapshot: cloneJson(params.canvas),
          businessSnapshot: cloneJson(params.business),
          tasks: compiledSnapshot.tasks,
          completedHumanOutputs: {},
        }
      }
    } else {
      const execution = this.buildRunTasks(
        runId,
        params.canvas,
        params.business,
        params.input,
        params.testNodeId,
        progressive
      )
      run = {
        runId,
        workflowId: params.workflow.id,
        workflowVersion: params.version,
        kind: params.kind,
        testNodeId: params.testNodeId,
        source: params.source,
        triggerId: params.triggerId,
        conductorWorkflowId: `local-${runId.slice(0, 8)}`,
        status: execution.status,
        input: cloneJson(params.input),
        output: execution.output,
        reasonForIncompletion: null,
        startTime,
        endTime: execution.endTime,
        createdAt,
        canvasSnapshot: cloneJson(params.canvas),
        businessSnapshot: cloneJson(params.business),
        tasks: execution.tasks,
        completedHumanOutputs: {},
      }
    }

    this.runs.set(runId, run)
    if (progressive && run.status === 'RUNNING') {
      this.scheduleProgressiveRun(run)
    }
    return run
  }

  private checkProductionEligibility(workflow: StoredWorkflow): string | null {
    if (workflow.publishedVersion === null) {
      return 'WORKFLOW_NOT_PUBLISHED: 工作流尚未发布，请先发布后再运行'
    }
    if (!workflow.enabled) {
      return 'WORKFLOW_DISABLED: 工作流当前已停用，已拒绝正式运行'
    }
    if (workflow.concurrencyPolicy === 'reject') {
      const hasActive = Array.from(this.runs.values()).some(
        (run) =>
          run.workflowId === workflow.id &&
          run.kind === 'production' &&
          (run.status === 'RUNNING' || run.status === 'PAUSED')
      )
      if (hasActive) {
        return 'CONCURRENCY_REJECTED: 工作流配置为拒绝并发，当前已有运行中的实例'
      }
    }
    return null
  }

  handle(
    method: string,
    rawUrl: string,
    body: unknown,
    headers: Record<string, string | string[] | undefined> = {}
  ): { status: number; body: unknown } {
    const url = new URL(rawUrl, 'http://localhost:3000')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    const upperMethod = method.toUpperCase()

    if (upperMethod === 'GET' && pathname === '/api/health') {
      return { status: 200, body: { status: 'ok', mode: 'in-memory' } }
    }

    if (upperMethod === 'GET' && pathname === '/api/dashboard') {
      return { status: 200, body: this.getDashboard() }
    }

    if (upperMethod === 'GET' && pathname === '/api/agents') {
      return { status: 200, body: WORKBENCH_AGENT_CATALOG }
    }

    if (upperMethod === 'GET' && pathname === '/api/workbench/manifest') {
      return {
        status: 200,
        body: {
          appId: 'workbench-workflow',
          name: 'Workbench Workflow',
          version: '1.0.0',
          scopes: [
            {
              scope: 'workflows:read',
              description: '读取工作流草稿、发布版本与运行状态',
            },
            {
              scope: 'workflows:write',
              description: '创建、更新与发布工作流定义',
            },
            {
              scope: 'workflows:execute',
              description: '触发已发布工作流或调用开放能力',
            },
            {
              scope: 'human_tasks:complete',
              description: '查看并提交人工审批或信息补充任务',
            },
          ],
          openApis: [
            {
              method: 'GET',
              path: '/api/open/capabilities/:key',
              scope: 'workflows:read',
              description: '查询工作流开放能力契约与输入输出定义',
            },
            {
              method: 'POST',
              path: '/api/open/capabilities/:key/invoke',
              scope: 'workflows:execute',
              description: '按发布版本调用工作流开放能力并创建运行实例',
            },
            {
              method: 'POST',
              path: '/api/webhooks/:triggerId',
              scope: 'workflows:execute',
              description: '通过 Webhook 事件触发已发布工作流',
            },
            {
              method: 'GET',
              path: '/api/runs/:runId',
              scope: 'workflows:read',
              description: '查询运行状态、轮次轨迹与最终结果',
            },
          ],
        },
      }
    }

    if (upperMethod === 'GET' && pathname === '/api/workbench/status') {
      return {
        status: 200,
        body: {
          sdkPackage: '@basilos-ai/workbench-sdk',
          mode: 'local-in-memory',
          configured: {
            platformBaseUrl: false,
            appCredentials: false,
            gatewayAuthEnabled: false,
          },
          capabilities: [
            {
              key: 'sso.verify',
              category: 'sdk_ready',
              status: 'available',
              note: '已对接 Workbench SDK 兼容的 SSO 用户态校验与请求头解析契约',
            },
            {
              key: 'gateway.hmac',
              category: 'sdk_ready',
              status: 'available',
              note: '已内置 HMAC-SHA256 签名与 5 分钟防重放窗口验证',
            },
            {
              key: 'users.sync',
              category: 'sdk_ready',
              status: 'available',
              note: '支持接收平台同步的用户主体信息并维护本地缓存',
            },
            {
              key: 'app.token',
              category: 'sdk_ready',
              status: 'available',
              note: '支持 OAuth2 client_credentials Token 缓存与自动续期',
            },
            {
              key: 'open_api.manifest',
              category: 'sdk_ready',
              status: 'available',
              note: '已提供 /api/workbench/manifest 声明 Scope 与开放接口元数据',
            },
            {
              key: 'apps.capabilities',
              category: 'sdk_ready',
              status: 'available',
              note: '已内置跨应用能力发现与调用适配入口',
            },
            {
              key: 'agent.list',
              category: 'platform_unopened',
              status: 'unsupported',
              note: 'Workbench 平台尚未正式开放 Agent 目录接口（后端调用显式抛出 UnsupportedCapabilityError）',
            },
            {
              key: 'agent.execution.cancel',
              category: 'platform_unopened',
              status: 'unsupported',
              note: 'Workbench 平台尚未开放运行中 Agent 任务取消接口',
            },
            {
              key: 'directory.users_roles',
              category: 'platform_unopened',
              status: 'unsupported',
              note: 'Workbench 平台尚未开放组织用户/角色选择器接口，人工节点先支持标识录入与服务端校验',
            },
            {
              key: 'auth.delegation.offline',
              category: 'platform_unopened',
              status: 'unsupported',
              note: 'Workbench 平台尚未开放离线用户态委派，定时/Webhook 触发统一采用应用态身份',
            },
            {
              key: 'events.inbox',
              category: 'platform_unopened',
              status: 'unsupported',
              note: 'Workbench 平台尚未开放统一事件中心与站内信通知接口',
            },
          ],
        },
      }
    }

    // Workflows
    if (upperMethod === 'GET' && pathname === '/api/workflows') {
      const latestRunByWorkflow = new Map<string, StoredRun>()
      for (const run of this.runs.values()) {
        const current = latestRunByWorkflow.get(run.workflowId)
        if (!current || run.createdAt > current.createdAt) {
          latestRunByWorkflow.set(run.workflowId, run)
        }
      }
      const triggerCountByWorkflow = new Map<string, number>()
      for (const trigger of this.triggers.values()) {
        triggerCountByWorkflow.set(
          trigger.workflowId,
          (triggerCountByWorkflow.get(trigger.workflowId) ?? 0) + 1
        )
      }
      const list = Array.from(this.workflows.values())
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((workflow) =>
          this.toWorkflowSummary(workflow, {
            latestRun: latestRunByWorkflow.get(workflow.id) ?? null,
            triggerCount: triggerCountByWorkflow.get(workflow.id) ?? 0,
          })
        )
      return { status: 200, body: list }
    }

    if (upperMethod === 'POST' && pathname === '/api/workflows') {
      const payload = asRecord(body)
      const name = typeof payload.name === 'string' ? payload.name.trim() : ''
      if (!name) {
        throw new LocalApiError(400, '工作流名称不能为空')
      }
      const canvas = editorCanvasDocumentSchema.parse(payload.canvas)
      const business = businessConfigSchema.parse(payload.business)
      const now = new Date().toISOString()
      const workflow: StoredWorkflow = {
        id: crypto.randomUUID(),
        name,
        canvas,
        business,
        draftRevision: 1,
        publishedVersion: null,
        publishedDefinition: null,
        enabled: true,
        concurrencyPolicy: 'allow',
        versions: [],
        createdAt: now,
        updatedAt: now,
      }
      this.workflows.set(workflow.id, workflow)
      return { status: 201, body: this.toWorkflowDraft(workflow) }
    }

    if (upperMethod === 'POST' && pathname === '/api/workflows/import') {
      const parsed = parseWorkflowImportPayload(body)
      if (!parsed.success) {
        throw new LocalApiError(
          400,
          '工作流 JSON 文件格式不合法，请确认导出来源完整',
          parsed.issues,
          'INVALID_WORKFLOW_IMPORT'
        )
      }
      const { definition, nameOverride } = parsed
      const existingNames = new Set(
        Array.from(this.workflows.values()).map((item) => item.name)
      )
      const baseName = (nameOverride ?? definition.workflow.name).trim()
      let finalName = baseName
      if (!nameOverride && existingNames.has(finalName)) {
        let suffix = 1
        while (
          existingNames.has(
            suffix === 1
              ? `${baseName}（导入）`
              : `${baseName}（导入 ${suffix}）`
          )
        ) {
          suffix += 1
        }
        finalName =
          suffix === 1
            ? `${baseName}（导入）`
            : `${baseName}（导入 ${suffix}）`
      }

      const now = new Date().toISOString()
      const workflow: StoredWorkflow = {
        id: crypto.randomUUID(),
        name: finalName,
        canvas: cloneJson(definition.workflow.canvas),
        business: cloneJson(definition.workflow.business),
        draftRevision: 1,
        publishedVersion: null,
        publishedDefinition: null,
        enabled: true,
        concurrencyPolicy: 'allow',
        versions: [],
        createdAt: now,
        updatedAt: now,
      }
      this.workflows.set(workflow.id, workflow)

      const warnings: WorkflowImportWarning[] = []
      const availableAgentCodes = new Set<string>(
        WORKBENCH_AGENT_CATALOG.map((agent) => agent.code)
      )
      const seenMissing = new Set<string>()
      for (const ref of collectReferencedAgentCodes(workflow.business)) {
        const dedupKey = `${ref.nodeId}:${ref.agentCode}`
        if (
          !availableAgentCodes.has(ref.agentCode) &&
          !seenMissing.has(dedupKey)
        ) {
          seenMissing.add(dedupKey)
          warnings.push({
            code: 'MISSING_AGENT_REFERENCE',
            nodeId: ref.nodeId,
            message: `节点引用的智能体「${ref.agentCode}」在当前环境中不存在，请重新选择`,
          })
        }
      }

      const importedTriggers = definition.triggers.map((item) => {
        const trigger: StoredTrigger = {
          id: crypto.randomUUID(),
          workflowId: workflow.id,
          name: item.name,
          type: item.type,
          config: sanitizeTriggerConfigForTransfer(item.config),
          enabled: false,
          createdAt: now,
          updatedAt: now,
        }
        this.triggers.set(trigger.id, trigger)
        return {
          id: trigger.id,
          name: trigger.name,
          type: trigger.type,
          enabled: trigger.enabled,
        }
      })

      if (importedTriggers.length > 0) {
        warnings.push({
          code: 'TRIGGER_DISABLED_BY_DEFAULT',
          message: `已导入 ${importedTriggers.length} 个触发器并默认停用，请确认配置后按需启用`,
        })
        if (importedTriggers.some((trigger) => trigger.type === 'webhook')) {
          warnings.push({
            code: 'TRIGGER_SECRET_REQUIRED',
            message:
              'Webhook 触发器的校验密钥不包含在导出文件中，启用前请重新配置',
          })
        }
      }

      const validation = validateDraft({
        workflowId: workflow.id,
        canvas: workflow.canvas,
        business: workflow.business,
      })

      return {
        status: 201,
        body: {
          workflow: this.toWorkflowDraft(workflow),
          triggers: importedTriggers,
          warnings,
          validation,
        },
      }
    }

    let match: RegExpMatchArray | null

    if (
      upperMethod === 'GET' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/export$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const triggers = Array.from(this.triggers.values())
        .filter((trigger) => trigger.workflowId === workflow.id)
        .map((trigger) => ({
          name: trigger.name,
          type: trigger.type,
          config: trigger.config,
        }))
      const exported = buildWorkflowExportDocument({
        name: workflow.name,
        canvas: workflow.canvas,
        business: workflow.business,
        triggers,
      })
      return { status: 200, body: exported }
    }

    if ((match = pathname.match(/^\/api\/workflows\/([^/]+)$/))) {
      const id = decodeURIComponent(match[1])
      if (upperMethod === 'GET') {
        return {
          status: 200,
          body: this.toWorkflowDraft(this.getWorkflowOrThrow(id)),
        }
      }
      if (upperMethod === 'PUT') {
        const workflow = this.getWorkflowOrThrow(id)
        const payload = asRecord(body)
        if (typeof payload.name === 'string' && payload.name.trim()) {
          workflow.name = payload.name.trim()
        }
        workflow.canvas = editorCanvasDocumentSchema.parse(payload.canvas)
        workflow.business = businessConfigSchema.parse(payload.business)
        workflow.draftRevision += 1
        workflow.updatedAt = new Date().toISOString()
        return { status: 200, body: this.toWorkflowDraft(workflow) }
      }
      if (upperMethod === 'DELETE') {
        this.getWorkflowOrThrow(id)
        this.workflows.delete(id)
        for (const [triggerId, trigger] of this.triggers.entries()) {
          if (trigger.workflowId === id) this.triggers.delete(triggerId)
        }
        for (const [capId, cap] of this.capabilities.entries()) {
          if (cap.workflowId === id) this.capabilities.delete(capId)
        }
        for (const [runId, run] of this.runs.entries()) {
          if (run.workflowId === id) {
            this.runs.delete(runId)
            this.runListeners.delete(runId)
          }
        }
        for (let i = this.triggerRecords.length - 1; i >= 0; i -= 1) {
          if (this.triggerRecords[i].workflowId === id) {
            this.triggerRecords.splice(i, 1)
          }
        }
        return { status: 204, body: undefined }
      }
    }

    if (
      upperMethod === 'PUT' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/settings$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const payload = asRecord(body)
      if (typeof payload.enabled === 'boolean') {
        workflow.enabled = payload.enabled
      }
      if (
        payload.concurrencyPolicy === 'allow' ||
        payload.concurrencyPolicy === 'reject'
      ) {
        workflow.concurrencyPolicy = payload.concurrencyPolicy
      }
      workflow.updatedAt = new Date().toISOString()
      return { status: 200, body: this.toWorkflowDraft(workflow) }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/validate$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const payload = asRecord(body)
      const canvas = (payload.canvas ?? workflow.canvas) as EditorCanvasDocument
      const business = (payload.business ??
        workflow.business) as WorkbenchBusinessConfig
      return {
        status: 200,
        body: validateDraft({ workflowId: workflow.id, canvas, business }),
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/publish$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const validation = validateDraft({
        workflowId: workflow.id,
        canvas: workflow.canvas,
        business: workflow.business,
      })
      if (!validation.valid) {
        throw new LocalApiError(
          400,
          '发布前校验未通过',
          validation.issues
            .filter((issue) => issue.severity === 'error')
            .map((issue) => issue.message),
          'VALIDATION_FAILED'
        )
      }
      const nextVersion =
        workflow.versions.reduce((max, item) => Math.max(max, item.version), 0) +
        1
      const compiled = compileWorkflowDraft({
        workflowId: workflow.id,
        version: nextVersion,
        canvas: workflow.canvas,
        business: workflow.business,
      })
      const now = new Date().toISOString()
      const versionRecord: StoredVersion = {
        version: nextVersion,
        workflowDef: compiled.workflowDef,
        taskDef: compiled.taskDef,
        canvas: cloneJson(workflow.canvas),
        business: cloneJson(workflow.business),
        createdAt: now,
      }
      workflow.versions.unshift(versionRecord)
      workflow.publishedVersion = nextVersion
      workflow.publishedDefinition = compiled.workflowDef
      workflow.updatedAt = now
      return {
        status: 201,
        body: {
          version: nextVersion,
          workflowDef: compiled.workflowDef,
          taskDef: compiled.taskDef,
        },
      }
    }

    if (
      upperMethod === 'GET' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/versions$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      return {
        status: 200,
        body: workflow.versions.map((item) => ({
          version: item.version,
          workflowDef: item.workflowDef,
          createdAt: item.createdAt,
          isCurrent: workflow.publishedVersion === item.version,
        })),
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(
        /^\/api\/workflows\/([^/]+)\/versions\/([^/]+)\/rollback$/
      ))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const versionNum = Number(match[2])
      const target = workflow.versions.find((item) => item.version === versionNum)
      if (!target) {
        throw new LocalApiError(404, `未找到版本 v${match[2]}`)
      }
      workflow.publishedVersion = target.version
      workflow.publishedDefinition = target.workflowDef
      workflow.updatedAt = new Date().toISOString()
      return {
        status: 200,
        body: {
          version: target.version,
          workflowDef: target.workflowDef,
        },
      }
    }

    // Runs
    if ((match = pathname.match(/^\/api\/workflows\/([^/]+)\/runs$/))) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      if (upperMethod === 'GET') {
        const list = Array.from(this.runs.values())
          .filter((run) => run.workflowId === workflow.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((run) => this.toRunView(run))
        return { status: 200, body: list }
      }
      if (upperMethod === 'POST') {
        const rejection = this.checkProductionEligibility(workflow)
        if (rejection) {
          throw new LocalApiError(400, rejection)
        }
        const versionRecord = workflow.versions.find(
          (item) => item.version === workflow.publishedVersion
        )
        const payload = asRecord(body)
        const input = asRecord(payload.input) as Record<string, JsonValue>
        const run = this.createRunInternal({
          workflow,
          version: workflow.publishedVersion!,
          kind: 'production',
          testNodeId: null,
          source: 'manual',
          triggerId: null,
          input,
          canvas: versionRecord?.canvas ?? workflow.canvas,
          business: versionRecord?.business ?? workflow.business,
        })
        return {
          status: 201,
          body: {
            runId: run.runId,
            workflowId: run.workflowId,
            workflowVersion: run.workflowVersion,
            conductorWorkflowId: run.conductorWorkflowId,
          },
        }
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/workflows\/([^/]+)\/test-runs$/))
    ) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      const payload = asRecord(body)
      const canvas = editorCanvasDocumentSchema.parse(
        payload.canvas ?? workflow.canvas
      )
      const business = businessConfigSchema.parse(
        payload.business ?? workflow.business
      )
      const nodeId =
        typeof payload.nodeId === 'string' && payload.nodeId.trim()
          ? payload.nodeId.trim()
          : null
      const input = asRecord(payload.input) as Record<string, JsonValue>
      const run = this.createRunInternal({
        workflow,
        version: workflow.draftRevision,
        kind: 'test',
        testNodeId: nodeId,
        source: 'test',
        triggerId: null,
        input,
        canvas,
        business,
      })
      return {
        status: 201,
        body: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowVersion: run.workflowVersion,
          conductorWorkflowId: run.conductorWorkflowId,
          kind: 'test',
          testNodeId: nodeId,
        },
      }
    }

    if (upperMethod === 'GET' && pathname === '/api/runs') {
      const workflowId = url.searchParams.get('workflowId') || undefined
      const status = url.searchParams.get('status') || undefined
      const kind = url.searchParams.get('kind') || undefined
      const source = url.searchParams.get('source') || undefined
      const from = url.searchParams.get('from') || undefined
      const to = url.searchParams.get('to') || undefined
      const limit = Math.max(1, Number(url.searchParams.get('limit') ?? '20'))
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? '0'))

      const filtered = Array.from(this.runs.values())
        .filter((run) => {
          if (workflowId && run.workflowId !== workflowId) return false
          if (status && run.status !== status) return false
          if (kind && run.kind !== kind) return false
          if (source && run.source !== source) return false
          if (from && run.createdAt < from) return false
          if (to && run.createdAt > to) return false
          return true
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

      return {
        status: 200,
        body: {
          items: filtered
            .slice(offset, offset + limit)
            .map((run) => this.toRunView(run)),
          total: filtered.length,
          limit,
          offset,
        },
      }
    }

    if (
      upperMethod === 'GET' &&
      (match = pathname.match(/^\/api\/runs\/([^/]+)$/))
    ) {
      return {
        status: 200,
        body: this.toRunView(this.getRunOrThrow(decodeURIComponent(match[1]))),
      }
    }

    if (
      upperMethod === 'GET' &&
      (match = pathname.match(/^\/api\/runs\/([^/]+)\/events$/))
    ) {
      const run = this.getRunOrThrow(decodeURIComponent(match[1]))
      const events: Array<{
        type: string
        timestamp: number
        taskId: string | null
        taskName: string | null
        taskType: string | null
        message: string
      }> = [
        {
          type: 'WORKFLOW_STARTED',
          timestamp: run.startTime,
          taskId: null,
          taskName: null,
          taskType: null,
          message: `运行已启动（v${run.workflowVersion}）`,
        },
      ]
      for (const task of run.tasks) {
        if (task.startTime) {
          events.push({
            type: 'TASK_STARTED',
            timestamp: task.startTime,
            taskId: task.taskId,
            taskName: task.referenceTaskName,
            taskType: task.taskType,
            message: `步骤 ${task.referenceTaskName} 开始执行`,
          })
        }
        if (task.endTime) {
          events.push({
            type: `TASK_${task.status}`,
            timestamp: task.endTime,
            taskId: task.taskId,
            taskName: task.referenceTaskName,
            taskType: task.taskType,
            message: `步骤 ${task.referenceTaskName} 状态：${task.status}`,
          })
        }
      }
      if (run.endTime) {
        events.push({
          type: `WORKFLOW_${run.status}`,
          timestamp: run.endTime,
          taskId: null,
          taskName: null,
          taskType: null,
          message: `运行结束，状态：${run.status}`,
        })
      }
      return { status: 200, body: events }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(
        /^\/api\/runs\/([^/]+)\/(cancel|pause|resume|retry|rerun)$/
      ))
    ) {
      const run = this.getRunOrThrow(decodeURIComponent(match[1]))
      const action = match[2]
      if (action === 'cancel') {
        run.status = 'TERMINATED'
        run.endTime = Date.now()
        const payload = asRecord(body)
        run.reasonForIncompletion =
          typeof payload.reason === 'string' && payload.reason
            ? payload.reason
            : '用户取消运行'
        this.emitRunUpdate(run)
        return { status: 200, body: this.toRunView(run) }
      }
      if (action === 'pause') {
        run.status = 'PAUSED'
        this.emitRunUpdate(run)
        return { status: 200, body: this.toRunView(run) }
      }
      if (action === 'resume') {
        run.status = 'RUNNING'
        this.emitRunUpdate(run)
        this.scheduleProgressiveRun(run)
        return { status: 200, body: this.toRunView(run) }
      }
      if (action === 'retry') {
        run.status = 'COMPLETED'
        run.reasonForIncompletion = null
        run.endTime = Date.now()
        this.emitRunUpdate(run)
        return { status: 200, body: this.toRunView(run) }
      }
      const workflow = this.getWorkflowOrThrow(run.workflowId)
      const rerun = this.createRunInternal({
        workflow,
        version: run.workflowVersion,
        kind: run.kind,
        testNodeId: run.testNodeId,
        source: run.source,
        triggerId: run.triggerId,
        input: run.input,
        canvas: run.canvasSnapshot,
        business: run.businessSnapshot,
      })
      return {
        status: 201,
        body: {
          runId: rerun.runId,
          workflowId: rerun.workflowId,
          workflowVersion: rerun.workflowVersion,
          conductorWorkflowId: rerun.conductorWorkflowId,
        },
      }
    }

    // Human tasks
    if (upperMethod === 'GET' && pathname === '/api/human-tasks') {
      const filterStatus = url.searchParams.get('status') === 'all' ? 'all' : 'pending'
      const result = []
      for (const run of this.runs.values()) {
        const workflow = this.workflows.get(run.workflowId)
        for (const task of run.tasks) {
          if (task.taskType !== 'HUMAN') continue
          const isPending =
            task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED'
          if (filterStatus === 'pending' && !isPending) continue
          const nodeCfg = run.businessSnapshot.nodes[task.nodeId]
          result.push({
            runId: run.runId,
            workflowId: run.workflowId,
            workflowName: workflow?.name ?? null,
            runStatus: run.status,
            runKind: run.kind,
            workflowVersion: run.workflowVersion,
            taskId: task.taskId,
            referenceTaskName: task.referenceTaskName,
            nodeId: task.nodeId,
            title:
              nodeCfg?.kind === 'human' ? nodeCfg.title : task.taskDefName,
            description:
              nodeCfg?.kind === 'human' ? (nodeCfg.description ?? '') : '',
            mode: nodeCfg?.kind === 'human' ? (nodeCfg.mode ?? 'approval') : 'approval',
            assigneeRoles:
              nodeCfg?.kind === 'human' ? nodeCfg.assigneeRoles : [],
            assigneeUsers:
              nodeCfg?.kind === 'human' ? (nodeCfg.assigneeUsers ?? []) : [],
            outputSchema:
              nodeCfg?.kind === 'human' ? (nodeCfg.outputSchema ?? []) : [],
            status: task.status,
            inputData: cloneJson(task.inputData),
            outputData: task.outputData ? cloneJson(task.outputData) : null,
            iteration: task.iteration,
            startTime: task.startTime,
            endTime: task.endTime,
            createdAt: run.createdAt,
          })
        }
      }
      return { status: 200, body: result }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(
        /^\/api\/runs\/([^/]+)\/human-tasks\/([^/]+)\/complete$/
      ))
    ) {
      const run = this.getRunOrThrow(decodeURIComponent(match[1]))
      const taskId = decodeURIComponent(match[2])
      const taskIndex = run.tasks.findIndex((task) => task.taskId === taskId)
      if (taskIndex === -1) {
        throw new LocalApiError(404, `未找到人工任务: ${taskId}`)
      }
      const payload = asRecord(body)
      const now = Date.now()
      const task = run.tasks[taskIndex]
      const nodeCfg = run.businessSnapshot.nodes[task.nodeId]
      const submittedOutput = asRecord(payload.output)

      // 服务端强校验人工表单输出是否满足节点 outputSchema
      if (nodeCfg?.kind === 'human' && nodeCfg.outputSchema && nodeCfg.outputSchema.length > 0) {
        const schemaIssues = validateValueAgainstSchema(
          submittedOutput,
          nodeCfg.outputSchema
        )
        if (schemaIssues.length > 0) {
          const messages = schemaIssues.map((issue) =>
            issue.path.length > 0
              ? `${issue.path.join('.')}: ${issue.message}`
              : issue.message
          )
          throw new LocalApiError(
            400,
            `人工处理提交结果不符合输出结构约定：${messages.join('；')}`,
            messages,
            'HUMAN_TASK_OUTPUT_SCHEMA_MISMATCH'
          )
        }
      }

      const rawUserId = headers['x-workbench-user-id']
      const rawUserName = headers['x-workbench-user-name']
      const handlerId =
        typeof rawUserId === 'string' && rawUserId.trim()
          ? rawUserId.trim()
          : 'local-operator'
      const handlerName =
        typeof rawUserName === 'string' && rawUserName.trim()
          ? rawUserName.trim()
          : '本地操作员'

      const outputWithAudit: Record<string, unknown> = {
        ...submittedOutput,
        _audit: {
          handlerId,
          handlerName,
          completedAt: new Date(now).toISOString(),
        },
      }

      if (!run.completedHumanOutputs) {
        run.completedHumanOutputs = {}
      }
      const humanKey = `${task.referenceTaskName}:${task.iteration ?? 0}`
      run.completedHumanOutputs[humanKey] = cloneJson(outputWithAudit)

      // 通过真实编译器重新推进后续节点（确保条件分支按真实人工结果走 approved / rejected 路径）
      const resumed = runCompiledWorkflowLocally({
        runId: run.runId,
        workflowId: run.workflowId,
        version: run.workflowVersion,
        canvas: run.canvasSnapshot,
        business: run.businessSnapshot,
        input: run.input,
        completedHumanOutputs: new Map(
          Object.entries(run.completedHumanOutputs)
        ),
      })

      if (resumed) {
        run.tasks = resumed.tasks
        run.status = resumed.status
        run.output = resumed.output
        run.reasonForIncompletion = resumed.reasonForIncompletion
        run.endTime = resumed.endTime
        run.plannedTasks = undefined
        run.plannedOutcome = undefined
        this.emitRunUpdate(run)
        return { status: 200, body: this.toRunView(run) }
      }

      // 降级路径（无法编译的旧格式测试草稿）
      task.status = 'COMPLETED'
      task.outputData = outputWithAudit
      task.endTime = now

      let stillPending = false
      for (let i = taskIndex + 1; i < run.tasks.length; i += 1) {
        const nextTask = run.tasks[i]
        if (nextTask.taskType === 'HUMAN') {
          nextTask.status = 'IN_PROGRESS'
          nextTask.startTime = now + (i - taskIndex) * 50
          stillPending = true
          break
        }
        nextTask.status = 'COMPLETED'
        nextTask.startTime = now + (i - taskIndex) * 50
        nextTask.endTime = nextTask.startTime + 60
        const nextNode = run.canvasSnapshot.nodes.find(
          (n) => n.id === nextTask.nodeId
        )
        const nextCfg = run.businessSnapshot.nodes[nextTask.nodeId]
        nextTask.outputData = nextNode
          ? buildRichNodeOutput(nextNode, nextCfg, run.input)
          : { summary: '已完成执行' }
      }

      if (!stillPending) {
        run.status = 'COMPLETED'
        run.endTime = Date.now()
        run.output = this.computeFinalOutput(run.businessSnapshot, run.tasks)
      }
      this.emitRunUpdate(run)
      return { status: 200, body: this.toRunView(run) }
    }

    // Triggers
    if (upperMethod === 'GET' && pathname === '/api/triggers') {
      const workflowId = url.searchParams.get('workflowId') || undefined
      const items = Array.from(this.triggers.values())
        .filter((item) => !workflowId || item.workflowId === workflowId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((item) => ({
          ...item,
          workflowName: this.workflows.get(item.workflowId)?.name ?? null,
        }))
      return { status: 200, body: items }
    }

    if ((match = pathname.match(/^\/api\/workflows\/([^/]+)\/triggers$/))) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      if (upperMethod === 'GET') {
        const items = Array.from(this.triggers.values())
          .filter((item) => item.workflowId === workflow.id)
          .map((item) => ({ ...item, workflowName: workflow.name }))
        return { status: 200, body: items }
      }
      if (upperMethod === 'POST') {
        const payload = asRecord(body)
        const triggerName =
          typeof payload.name === 'string' ? payload.name.trim() : ''
        if (!triggerName) {
          throw new LocalApiError(400, '触发器名称不能为空')
        }
        const type = payload.type
        if (type !== 'manual' && type !== 'schedule' && type !== 'webhook') {
          throw new LocalApiError(400, '无效的触发器类型')
        }
        const now = new Date().toISOString()
        const trigger: StoredTrigger = {
          id: crypto.randomUUID(),
          workflowId: workflow.id,
          name: triggerName,
          type,
          config: asRecord(payload.config),
          enabled: payload.enabled !== false,
          createdAt: now,
          updatedAt: now,
        }
        this.triggers.set(trigger.id, trigger)
        return {
          status: 201,
          body: { ...trigger, workflowName: workflow.name },
        }
      }
    }

    if ((match = pathname.match(/^\/api\/triggers\/([^/]+)$/))) {
      const triggerId = decodeURIComponent(match[1])
      const trigger = this.triggers.get(triggerId)
      if (!trigger) {
        throw new LocalApiError(404, `未找到触发器: ${triggerId}`)
      }
      if (upperMethod === 'PUT') {
        const payload = asRecord(body)
        if (typeof payload.name === 'string' && payload.name.trim()) {
          trigger.name = payload.name.trim()
        }
        if (payload.config && typeof payload.config === 'object') {
          trigger.config = asRecord(payload.config)
        }
        if (typeof payload.enabled === 'boolean') {
          trigger.enabled = payload.enabled
        }
        trigger.updatedAt = new Date().toISOString()
        return {
          status: 200,
          body: {
            ...trigger,
            workflowName: this.workflows.get(trigger.workflowId)?.name ?? null,
          },
        }
      }
      if (upperMethod === 'DELETE') {
        this.triggers.delete(triggerId)
        return { status: 204, body: undefined }
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/triggers\/([^/]+)\/(enable|disable)$/))
    ) {
      const trigger = this.triggers.get(decodeURIComponent(match[1]))
      if (!trigger) {
        throw new LocalApiError(404, '未找到触发器')
      }
      trigger.enabled = match[2] === 'enable'
      trigger.updatedAt = new Date().toISOString()
      return {
        status: 200,
        body: {
          ...trigger,
          workflowName: this.workflows.get(trigger.workflowId)?.name ?? null,
        },
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/(?:triggers\/([^/]+)\/fire|webhooks\/([^/]+))$/))
    ) {
      const triggerId = decodeURIComponent(match[1] ?? match[2])
      const isWebhook = Boolean(match[2])
      const trigger = this.triggers.get(triggerId)
      if (!trigger) {
        throw new LocalApiError(404, `未找到触发器: ${triggerId}`)
      }
      const workflow = this.getWorkflowOrThrow(trigger.workflowId)
      const payload = asRecord(body)
      const input = (
        isWebhook ? payload : asRecord(payload.input)
      ) as Record<string, JsonValue>

      const configuredSecret =
        typeof trigger.config.secret === 'string' ? trigger.config.secret : ''
      const headerSecret = Array.isArray(headers['x-webhook-secret'])
        ? headers['x-webhook-secret'][0]
        : headers['x-webhook-secret']

      let rejection: string | null
      if (!trigger.enabled) {
        rejection = 'TRIGGER_DISABLED: 触发器已停用'
      } else if (isWebhook && configuredSecret && configuredSecret !== headerSecret) {
        rejection = 'INVALID_WEBHOOK_SECRET: Webhook 密钥校验失败'
      } else {
        rejection = this.checkProductionEligibility(workflow)
      }

      if (rejection) {
        this.triggerRecords.unshift({
          id: crypto.randomUUID(),
          workflowId: workflow.id,
          triggerId: trigger.id,
          triggerName: trigger.name,
          runId: null,
          source: isWebhook ? 'webhook' : trigger.type,
          status: 'rejected',
          reason: rejection,
          input,
          createdAt: new Date().toISOString(),
        })
        if (this.triggerRecords.length > 1000) {
          this.triggerRecords.length = 1000
        }
        throw new LocalApiError(400, rejection)
      }

      const versionRecord = workflow.versions.find(
        (item) => item.version === workflow.publishedVersion
      )
      const run = this.createRunInternal({
        workflow,
        version: workflow.publishedVersion!,
        kind: 'production',
        testNodeId: null,
        source: isWebhook ? 'webhook' : trigger.type,
        triggerId: trigger.id,
        input,
        canvas: versionRecord?.canvas ?? workflow.canvas,
        business: versionRecord?.business ?? workflow.business,
      })
      this.triggerRecords.unshift({
        id: crypto.randomUUID(),
        workflowId: workflow.id,
        triggerId: trigger.id,
        triggerName: trigger.name,
        runId: run.runId,
        source: isWebhook ? 'webhook' : trigger.type,
        status: 'accepted',
        reason: null,
        input,
        createdAt: new Date().toISOString(),
      })
      if (this.triggerRecords.length > 1000) {
        this.triggerRecords.length = 1000
      }
      return {
        status: 201,
        body: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowVersion: run.workflowVersion,
        },
      }
    }

    if (upperMethod === 'GET' && pathname === '/api/trigger-records') {
      const workflowId = url.searchParams.get('workflowId') || undefined
      const triggerId = url.searchParams.get('triggerId') || undefined
      const limit = Math.max(1, Number(url.searchParams.get('limit') ?? '50'))
      const records = this.triggerRecords
        .filter((record) => {
          if (workflowId && record.workflowId !== workflowId) return false
          if (triggerId && record.triggerId !== triggerId) return false
          return true
        })
        .slice(0, limit)
        .map((record) => ({
          ...record,
          workflowName: this.workflows.get(record.workflowId)?.name ?? null,
        }))
      return { status: 200, body: records }
    }

    // Capabilities
    if (upperMethod === 'GET' && pathname === '/api/capabilities') {
      const items = Array.from(this.capabilities.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((cap) => ({
          ...cap,
          workflowName: this.workflows.get(cap.workflowId)?.name ?? null,
        }))
      return { status: 200, body: items }
    }

    if ((match = pathname.match(/^\/api\/workflows\/([^/]+)\/capabilities$/))) {
      const workflow = this.getWorkflowOrThrow(decodeURIComponent(match[1]))
      if (upperMethod === 'GET') {
        const items = Array.from(this.capabilities.values())
          .filter((cap) => cap.workflowId === workflow.id)
          .map((cap) => ({ ...cap, workflowName: workflow.name }))
        return { status: 200, body: items }
      }
      if (upperMethod === 'POST') {
        if (workflow.publishedVersion === null) {
          throw new LocalApiError(400, '请先发布工作流后再开放对外能力')
        }
        const payload = asRecord(body)
        const key = typeof payload.key === 'string' ? payload.key.trim() : ''
        if (!/^[a-z][a-z0-9-_]{1,119}$/.test(key)) {
          throw new LocalApiError(400, '调用标识格式不合法')
        }
        const duplicate = Array.from(this.capabilities.values()).find(
          (item) => item.key === key
        )
        if (duplicate) {
          throw new LocalApiError(409, `调用标识已存在: ${key}`)
        }
        const versionRecord = workflow.versions.find(
          (item) => item.version === workflow.publishedVersion
        )
        const now = new Date().toISOString()
        const cap: StoredCapability = {
          id: crypto.randomUUID(),
          workflowId: workflow.id,
          key,
          name:
            typeof payload.name === 'string' && payload.name.trim()
              ? payload.name.trim()
              : workflow.name,
          version: workflow.publishedVersion,
          enabled: true,
          manifest: extractManifest(versionRecord?.business ?? workflow.business),
          createdAt: now,
          updatedAt: now,
        }
        this.capabilities.set(cap.id, cap)
        return {
          status: 201,
          body: { ...cap, workflowName: workflow.name },
        }
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/capabilities\/([^/]+)\/(open|close)$/))
    ) {
      const cap = this.capabilities.get(decodeURIComponent(match[1]))
      if (!cap) throw new LocalApiError(404, '未找到能力配置')
      cap.enabled = match[2] === 'open'
      cap.updatedAt = new Date().toISOString()
      return {
        status: 200,
        body: {
          ...cap,
          workflowName: this.workflows.get(cap.workflowId)?.name ?? null,
        },
      }
    }

    if (
      upperMethod === 'GET' &&
      (match = pathname.match(/^\/api\/capabilities\/([^/]+)\/compatibility$/))
    ) {
      const cap = this.capabilities.get(decodeURIComponent(match[1]))
      if (!cap) throw new LocalApiError(404, '未找到能力配置')
      const workflow = this.workflows.get(cap.workflowId)
      const currentVersion = workflow?.publishedVersion ?? null
      if (!workflow || currentVersion === null) {
        return {
          status: 200,
          body: {
            capabilityId: cap.id,
            key: cap.key,
            capabilityVersion: cap.version,
            currentVersion: null,
            compatible: false,
            needsUpgrade: true,
            differences: ['工作流当前没有已发布版本'],
          },
        }
      }
      const versionRecord = workflow.versions.find(
        (item) => item.version === currentVersion
      )
      const latestManifest = extractManifest(
        versionRecord?.business ?? workflow.business
      )
      const differences = diffCapabilityManifests(cap.manifest, latestManifest)
      return {
        status: 200,
        body: {
          capabilityId: cap.id,
          key: cap.key,
          capabilityVersion: cap.version,
          currentVersion,
          compatible: differences.length === 0,
          needsUpgrade: currentVersion !== cap.version,
          differences,
        },
      }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/capabilities\/([^/]+)\/upgrade$/))
    ) {
      const cap = this.capabilities.get(decodeURIComponent(match[1]))
      if (!cap) throw new LocalApiError(404, '未找到能力配置')
      const workflow = this.getWorkflowOrThrow(cap.workflowId)
      if (workflow.publishedVersion === null) {
        throw new LocalApiError(400, '工作流尚未发布')
      }
      const versionRecord = workflow.versions.find(
        (item) => item.version === workflow.publishedVersion
      )
      const latestManifest = extractManifest(
        versionRecord?.business ?? workflow.business
      )
      const differences = diffCapabilityManifests(cap.manifest, latestManifest)
      if (differences.length > 0) {
        throw new LocalApiError(
          400,
          `新版本与能力契约不兼容：${differences.join('；')}`,
          differences,
          'CAPABILITY_INCOMPATIBLE'
        )
      }
      cap.version = workflow.publishedVersion
      cap.manifest = latestManifest
      cap.updatedAt = new Date().toISOString()
      return {
        status: 200,
        body: { ...cap, workflowName: workflow.name },
      }
    }

    if ((match = pathname.match(/^\/api\/open\/capabilities\/([^/]+)$/))) {
      const key = decodeURIComponent(match[1])
      const cap = Array.from(this.capabilities.values()).find(
        (item) => item.key === key && item.enabled
      )
      if (!cap) throw new LocalApiError(404, `未找到已开放的能力: ${key}`)
      return { status: 200, body: cap }
    }

    if (
      upperMethod === 'POST' &&
      (match = pathname.match(/^\/api\/open\/capabilities\/([^/]+)\/invoke$/))
    ) {
      const key = decodeURIComponent(match[1])
      const cap = Array.from(this.capabilities.values()).find(
        (item) => item.key === key && item.enabled
      )
      if (!cap) throw new LocalApiError(404, `未找到已开放的能力: ${key}`)
      const workflow = this.getWorkflowOrThrow(cap.workflowId)
      const rejection = this.checkProductionEligibility(workflow)
      if (rejection) throw new LocalApiError(400, rejection)
      const versionRecord = workflow.versions.find(
        (item) => item.version === cap.version
      )
      const payload = asRecord(body)
      const run = this.createRunInternal({
        workflow,
        version: cap.version,
        kind: 'production',
        testNodeId: null,
        source: 'capability',
        triggerId: null,
        input: asRecord(payload.input) as Record<string, JsonValue>,
        canvas: versionRecord?.canvas ?? workflow.canvas,
        business: versionRecord?.business ?? workflow.business,
      })
      return {
        status: 201,
        body: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowVersion: run.workflowVersion,
          conductorWorkflowId: run.conductorWorkflowId,
        },
      }
    }

    throw new LocalApiError(404, `未找到接口: ${upperMethod} ${pathname}`)
  }

  private getDashboard() {
    const workflowList = Array.from(this.workflows.values())
    const runList = Array.from(this.runs.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    )
    const triggerList = Array.from(this.triggers.values())
    const capabilityList = Array.from(this.capabilities.values())

    const now = Date.now()
    const recentWindow = runList.slice(0, 100)
    let running = 0
    let completed = 0
    let failed = 0
    let paused = 0
    let pendingHumanTasks = 0

    for (const run of recentWindow) {
      if (run.status === 'COMPLETED') completed += 1
      else if (run.status === 'PAUSED') paused += 1
      else if (
        ['FAILED', 'TERMINATED', 'TIMED_OUT', 'CANCELLED', 'CANCELED'].includes(
          run.status
        )
      ) {
        failed += 1
      } else {
        running += 1
      }
      pendingHumanTasks += run.tasks.filter(
        (task) =>
          task.taskType === 'HUMAN' &&
          (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED')
      ).length
    }

    const sevenDaysAgo = new Date()
    sevenDaysAgo.setUTCHours(0, 0, 0, 0)
    sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6)
    const countByDate = new Map<string, number>()
    for (const run of runList) {
      const key = run.createdAt.slice(0, 10)
      countByDate.set(key, (countByDate.get(key) ?? 0) + 1)
    }
    const dailyRuns: Array<{ date: string; count: number }> = []
    for (let offset = 0; offset < 7; offset += 1) {
      const day = new Date(sevenDaysAgo.getTime() + offset * 24 * 3600 * 1000)
      const key = day.toISOString().slice(0, 10)
      dailyRuns.push({ date: key, count: countByDate.get(key) ?? 0 })
    }

    return {
      workflows: {
        total: workflowList.length,
        published: workflowList.filter((w) => w.publishedVersion !== null)
          .length,
        enabled: workflowList.filter((w) => w.enabled).length,
      },
      runs: {
        total: runList.length,
        last24h: runList.filter(
          (run) => now - new Date(run.createdAt).getTime() <= 24 * 3600 * 1000
        ).length,
        production: runList.filter((run) => run.kind === 'production').length,
        test: runList.filter((run) => run.kind === 'test').length,
        recentWindowTotal: recentWindow.length,
        running,
        completed,
        failed,
        paused,
      },
      humanTasks: { pending: pendingHumanTasks },
      triggers: {
        total: triggerList.length,
        enabled: triggerList.filter((t) => t.enabled).length,
      },
      capabilities: {
        total: capabilityList.length,
        enabled: capabilityList.filter((c) => c.enabled).length,
      },
      dailyRuns,
      recentRuns: recentWindow.slice(0, 8).map((run) => ({
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: this.workflows.get(run.workflowId)?.name ?? null,
        workflowVersion: run.workflowVersion,
        kind: run.kind,
        source: run.source,
        status: run.status,
        createdAt: run.createdAt,
        startTime: run.startTime,
        endTime: run.endTime,
        taskCount: run.tasks.length,
        pendingHumanTasks: run.tasks.filter(
          (task) =>
            task.taskType === 'HUMAN' &&
            (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED')
        ).length,
      })),
    }
  }
}
