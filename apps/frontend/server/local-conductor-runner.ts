import crypto from 'node:crypto'
import {
  compileWorkflowDraft,
  evaluateConditionRule,
  toLoopExitMetVariableKey,
  type BusinessNodeConfig,
  type ConductorWorkflowDef,
  type EditorCanvasDocument,
  type JsonValue,
  type SchemaField,
  type ValueExpr,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

export interface RunnerTask {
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

export interface RunnerExecutionSnapshot {
  tasks: RunnerTask[]
  status: string
  output: Record<string, JsonValue> | null
  reasonForIncompletion: string | null
  endTime: number | null
  variables: Record<string, unknown>
}

interface ExecutionState {
  runId: string
  workflowDef: ConductorWorkflowDef
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  nodeMap: Map<string, EditorCanvasDocument['nodes'][number]>
  workflowInput: Record<string, JsonValue>
  variables: Record<string, unknown>
  taskOutputs: Record<string, Record<string, unknown>>
  loopContext: Map<string, { loopIndex: number; loopItem: unknown }>
  tasks: RunnerTask[]
  clock: number
  terminated: boolean
  terminationStatus: string | null
  terminationReason: string | null
  pausedOnHuman: boolean
  /** 人工任务已完成的历史结果，用于提交人工任务后从同一份 Compiled WorkflowDef 确定性恢复后续步骤 */
  completedHumanOutputs: Map<string, Record<string, unknown>>
}

const TOKEN_REGEX = /\$\{([^}]+)\}/g

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function getByPath(root: unknown, path: string[]): unknown {
  let current: unknown = root
  for (const segment of path) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const idx = Number(segment)
      current = Number.isInteger(idx) ? current[idx] : undefined
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return current
}

function resolveExpression(expr: string, state: ExecutionState): unknown {
  const trimmed = expr.trim()
  const segments = trimmed.split('.').filter(Boolean)
  if (segments.length === 0) return undefined

  if (segments[0] === 'workflow' && segments[1] === 'input') {
    return getByPath(state.workflowInput, segments.slice(2))
  }
  if (segments[0] === 'workflow' && segments[1] === 'variables') {
    return getByPath(state.variables, segments.slice(2))
  }
  if (segments.length >= 3 && segments[1] === 'vars') {
    const loopId = segments[0]
    const safeLoop = loopId.replace(/[^a-zA-Z0-9_]/g, '_')
    const safeVar = segments[2].replace(/[^a-zA-Z0-9_]/g, '_')
    const key = `loop_${safeLoop}_${safeVar}`
    return getByPath(state.variables[key], segments.slice(3))
  }
  if (segments.length >= 3 && segments[1] === 'output') {
    const refName = segments[0]
    if (segments[2] === 'loopIndex') {
      return state.loopContext.get(refName)?.loopIndex ?? 0
    }
    if (segments[2] === 'loopItem') {
      const item = state.loopContext.get(refName)?.loopItem
      return segments.length > 3 ? getByPath(item, segments.slice(3)) : item
    }
    const taskOut = state.taskOutputs[refName]
    return getByPath(taskOut, segments.slice(2))
  }
  return undefined
}

function resolveTemplateValue(value: unknown, state: ExecutionState): unknown {
  if (typeof value === 'string') {
    const exactMatch = value.match(/^\$\{([^}]+)\}$/)
    if (exactMatch) {
      const resolved = resolveExpression(exactMatch[1], state)
      return resolved === undefined ? null : resolved
    }
    return value.replace(TOKEN_REGEX, (_full, inner: string) => {
      const resolved = resolveExpression(inner, state)
      if (resolved === undefined || resolved === null) return ''
      if (typeof resolved === 'object') return JSON.stringify(resolved)
      return String(resolved)
    })
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, state))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = resolveTemplateValue(entry, state)
    }
    return out
  }
  return value
}

function resolveValueExpr(expr: ValueExpr, state: ExecutionState): unknown {
  if (expr.kind === 'literal') return expr.value
  if (expr.kind === 'workflowInput') {
    return getByPath(state.workflowInput, expr.path)
  }
  if (expr.kind === 'loopIndex') {
    return state.loopContext.get(expr.loopNodeId)?.loopIndex ?? 0
  }
  if (expr.kind === 'loopItem') {
    const item = state.loopContext.get(expr.loopNodeId)?.loopItem
    return expr.path.length > 0 ? getByPath(item, expr.path) : item
  }
  if (expr.kind === 'loopVariable') {
    const safeLoop = expr.loopNodeId.replace(/[^a-zA-Z0-9_]/g, '_')
    const safeVar = expr.name.replace(/[^a-zA-Z0-9_]/g, '_')
    const base = state.variables[`loop_${safeLoop}_${safeVar}`]
    return expr.path && expr.path.length > 0 ? getByPath(base, expr.path) : base
  }
  if (expr.kind === 'nodeOutput') {
    const direct = getByPath(state.taskOutputs[expr.nodeId], expr.path)
    if (direct !== undefined) return direct
    // 支持读取经 SET_VARIABLE 映射的 Loop / Join / Condition 输出
    const safeNode = expr.nodeId.replace(/[^a-zA-Z0-9_]/g, '_')
    const first = expr.path[0]
    if (first) {
      const safeField = first.replace(/[^a-zA-Z0-9_]/g, '_')
      for (const prefix of ['loop_out', 'join_out', 'cond_out']) {
        const key = `${prefix}_${safeNode}_${safeField}`
        if (key in state.variables) {
          return expr.path.length > 1
            ? getByPath(state.variables[key], expr.path.slice(1))
            : state.variables[key]
        }
      }
    }
  }
  return undefined
}

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function formatPct(rate: number): string {
  return `${(rate * 100).toFixed(2)}%`
}

function formatMoney(amount: number): string {
  return `¥${Math.round(amount).toLocaleString('zh-CN')}`
}

function detectCalculationAgent(
  nodeLabel: string,
  agentCode: string,
  outputSchema: SchemaField[]
): boolean {
  const fieldNames = new Set(outputSchema.map((f) => f.name))
  if (
    fieldNames.has('finalAmount') ||
    fieldNames.has('grossMargin') ||
    fieldNames.has('appliedDiscount')
  ) {
    return true
  }
  const text = `${nodeLabel} ${agentCode}`.toLowerCase()
  return (
    text.includes('calc') ||
    text.includes('pricing') ||
    text.includes('报价计算') ||
    text.includes('计算')
  )
}

function detectReviewAgent(
  nodeLabel: string,
  agentCode: string,
  outputSchema: SchemaField[]
): boolean {
  const fieldNames = new Set(outputSchema.map((f) => f.name))
  if (fieldNames.has('approved') && fieldNames.has('feedback')) {
    return true
  }
  const text = `${nodeLabel} ${agentCode}`.toLowerCase()
  return (
    text.includes('review') ||
    text.includes('audit') ||
    text.includes('审核') ||
    text.includes('合规')
  )
}

function executeAgentTaskLogic(params: {
  nodeId: string
  nodeLabel: string
  agentCode: string
  instruction: string
  inputs: Record<string, unknown>
  outputSchema: SchemaField[]
  iteration: number | null
  state: ExecutionState
}): Record<string, unknown> {
  const {
    nodeLabel,
    agentCode,
    instruction,
    inputs,
    outputSchema,
    iteration,
    state,
  } = params
  const round = iteration ?? 1
  const wfIn = state.workflowInput

  // 1. 业务计算 Agent（报价/毛利率/预算迭代核算，真实读取上一轮变量与审核反馈进行修正）
  if (detectCalculationAgent(nodeLabel, agentCode, outputSchema)) {
    const basePrice = toFiniteNumber(
      inputs.basePrice ?? wfIn.basePrice ?? wfIn.listPrice ?? wfIn.amount,
      100000
    )
    const costPrice = toFiniteNumber(
      inputs.costPrice ?? wfIn.costPrice,
      roundTo(basePrice * 0.65, 2)
    )
    const requestedDiscount = toFiniteNumber(
      inputs.targetDiscount ??
        inputs.discountRate ??
        inputs.discount ??
        wfIn.targetDiscount ??
        wfIn.discountRate ??
        wfIn.discount,
      0.22
    )
    const adjustStep = Math.max(
      0.01,
      toFiniteNumber(
        inputs.adjustStep ??
          inputs.maxDiscountStep ??
          wfIn.adjustStep ??
          wfIn.maxDiscountStep,
        0.1
      )
    )

    const prevFeedback = String(
      inputs.reviewFeedback ?? inputs.feedback ?? ''
    ).trim()
    const prevResultText = String(
      inputs.prevResult ?? inputs.lastResult ?? ''
    ).trim()
    const rawPrevDiscount =
      inputs.currentDiscount ?? inputs.prevDiscount ?? inputs.discount
    const hasPrevDiscount =
      typeof rawPrevDiscount === 'number' &&
      Number.isFinite(rawPrevDiscount) &&
      rawPrevDiscount > 0

    let appliedDiscount = requestedDiscount
    let adjustmentNote = `第 ${round} 轮按客户申请折扣 ${formatPct(requestedDiscount)} 首次测算报价`

    if (round > 1 && (prevFeedback.length > 0 || hasPrevDiscount)) {
      const priorDiscount = hasPrevDiscount
        ? Number(rawPrevDiscount)
        : Math.max(0, roundTo(requestedDiscount - (round - 2) * adjustStep, 4))
      appliedDiscount = Math.max(0, roundTo(priorDiscount - adjustStep, 4))
      adjustmentNote = `第 ${round} 轮依据上轮审核反馈「${prevFeedback || '毛利率未达标'}」修订：将折扣由 ${formatPct(priorDiscount)} 收窄至 ${formatPct(appliedDiscount)}（收窄 ${formatPct(priorDiscount - appliedDiscount)}）`
    }

    const finalAmount = roundTo(basePrice * (1 - appliedDiscount), 2)
    const grossProfit = roundTo(finalAmount - costPrice, 2)
    const grossMargin =
      finalAmount > 0 ? roundTo(grossProfit / finalAmount, 4) : 0
    const planSummary = `第 ${round} 轮报价方案：成交价 ${formatMoney(finalAmount)}，折扣 ${formatPct(appliedDiscount)}，预计毛利 ${formatMoney(grossProfit)}，毛利率 ${formatPct(grossMargin)}`

    const output: Record<string, unknown> = {
      round,
      basePrice,
      costPrice,
      appliedDiscount,
      finalAmount,
      finalPrice: finalAmount,
      grossProfit,
      grossMargin,
      grossMarginPct: formatPct(grossMargin),
      adjustmentNote,
      referencedPrevResult: prevResultText || '首轮无历史方案',
      referencedFeedback: prevFeedback || '首轮无审核反馈',
      planSummary,
      summary: `${planSummary}。${adjustmentNote}`,
    }
    return ensureSchemaFields(output, outputSchema, instruction)
  }

  // 2. 合规审核 Agent（真实校验计算 Agent 本轮结构化结果并输出通过标记与可执行的修改意见）
  if (detectReviewAgent(nodeLabel, agentCode, outputSchema)) {
    const minMargin = toFiniteNumber(
      inputs.minMargin ??
        inputs.minMarginRate ??
        wfIn.minMargin ??
        wfIn.minMarginRate,
      0.22
    )
    const grossMargin = toFiniteNumber(inputs.grossMargin, 0)
    const finalAmount = toFiniteNumber(inputs.finalAmount ?? inputs.finalPrice, 0)
    const appliedDiscount = toFiniteNumber(inputs.appliedDiscount, 0)
    const gap = roundTo(Math.max(0, minMargin - grossMargin), 4)
    const approved = grossMargin >= minMargin
    const score = approved
      ? Math.min(100, Math.round(85 + (grossMargin - minMargin) * 150))
      : Math.max(35, Math.round(78 - gap * 220))

    const feedback = approved
      ? `第 ${round} 轮审核通过：报价 ${formatMoney(finalAmount)}（折扣 ${formatPct(appliedDiscount)}），毛利率 ${formatPct(grossMargin)} 达到最低红线 ${formatPct(minMargin)}，准予进入审批流程。`
      : `第 ${round} 轮审核不通过：当前报价 ${formatMoney(finalAmount)}（折扣 ${formatPct(appliedDiscount)}）对应毛利率仅 ${formatPct(grossMargin)}，低于最低合规红线 ${formatPct(minMargin)}（差额 ${formatPct(gap)}）。请收窄折扣并重新核算报价。`

    const output: Record<string, unknown> = {
      round,
      approved,
      passed: approved,
      score,
      gap,
      minMargin,
      checkedMargin: grossMargin,
      checkedAmount: finalAmount,
      feedback,
      summary: feedback,
    }
    return ensureSchemaFields(output, outputSchema, instruction)
  }

  // 3. 通用 / 下游 Agent（如审批通知、财务/法务分支、综合报告撰写）
  const topic = String(
    wfIn.topic ??
      wfIn.title ??
      wfIn.customerName ??
      inputs.topic ??
      inputs.customerName ??
      Object.values(wfIn).find((v) => typeof v === 'string' && v.trim()) ??
      '业务流程任务'
  )
  const inputHighlights = Object.entries(inputs)
    .filter(([, val]) => val !== null && val !== undefined && val !== '')
    .map(([k, val]) => `${k}=${typeof val === 'object' ? JSON.stringify(val) : String(val)}`)
    .join('；')

  const isWriterOrSummary =
    agentCode.includes('writer') ||
    agentCode.includes('summary') ||
    agentCode.includes('notifier') ||
    nodeLabel.includes('撰写') ||
    nodeLabel.includes('汇总') ||
    nodeLabel.includes('审批') ||
    nodeLabel.includes('通知')

  const baseOutput: Record<string, unknown> = {
    agentCode,
    nodeLabel,
    summary: inputHighlights
      ? `${nodeLabel}已完成处理（${inputHighlights}）`
      : `${nodeLabel}已完成「${topic}」分析与处理`,
    resolvedInstruction: instruction,
  }

  if (isWriterOrSummary) {
    baseOutput.report = [
      `# ${topic} · ${nodeLabel}交付结果`,
      '',
      `> 由 **${nodeLabel}**（\`${agentCode}\`）基于上游实时数据自动生成。`,
      '',
      '## 关键交付摘要',
      inputHighlights
        ? `- 接收上游上下文：${inputHighlights}`
        : `- 执行指令：${instruction}`,
      '- 状态：已完成校验并生成结构化输出',
    ].join('\n')
    baseOutput.metrics = [
      { indicator: '处理步骤', current: nodeLabel, target: '已完成', delta: 'OK' },
      {
        indicator: '输入参数数',
        current: String(Object.keys(inputs).length),
        target: '完整透传',
        delta: '100%',
      },
    ]
    baseOutput.artifacts = [
      {
        name: `${topic}-${nodeLabel}.md`,
        type: 'markdown',
        size: '2.4 KB',
        preview: baseOutput.summary,
      },
    ]
  }

  return ensureSchemaFields(baseOutput, outputSchema, instruction)
}

function ensureSchemaFields(
  base: Record<string, unknown>,
  outputSchema: SchemaField[],
  instruction: string
): Record<string, unknown> {
  const result = { ...base }
  for (const field of outputSchema) {
    if (result[field.name] !== undefined) continue
    switch (field.type) {
      case 'boolean':
        result[field.name] = true
        break
      case 'number':
        result[field.name] = 1
        break
      case 'array':
        result[field.name] = []
        break
      case 'object':
        result[field.name] = {}
        break
      default:
        result[field.name] =
          typeof result.summary === 'string' && result.summary
            ? result.summary
            : instruction.slice(0, 120)
        break
    }
  }
  return result
}

function extractLoopIdFromEvalRef(refName: string): string | null {
  return refName.endsWith('__eval_exit')
    ? refName.slice(0, -'__eval_exit'.length)
    : null
}

function extractLoopIdFromMaxGuardRef(refName: string): string | null {
  return refName.endsWith('__max_guard')
    ? refName.slice(0, -'__max_guard'.length)
    : null
}

function executeTaskList(
  tasks: Array<Record<string, unknown>>,
  state: ExecutionState,
  iteration: number | null
): void {
  for (const taskDef of tasks) {
    if (state.terminated || state.pausedOnHuman) break
    executeSingleTask(taskDef, state, iteration)
  }
}

function executeSingleTask(
  taskDef: Record<string, unknown>,
  state: ExecutionState,
  iteration: number | null
): void {
  const refName = String(taskDef.taskReferenceName ?? taskDef.name ?? 'task')
  const taskType = String(taskDef.type ?? 'SIMPLE')
  const description =
    typeof taskDef.description === 'string' && taskDef.description
      ? taskDef.description
      : refName
  const rawInputParams = asRecord(taskDef.inputParameters)

  if (taskType === 'SET_VARIABLE') {
    const resolved = asRecord(resolveTemplateValue(rawInputParams, state))
    const changes: Record<string, { before: unknown; after: unknown }> = {}
    for (const [key, nextVal] of Object.entries(resolved)) {
      const prevVal = state.variables[key] ?? null
      state.variables[key] = nextVal
      changes[key] = { before: prevVal, after: nextVal }
    }
    const ts = state.clock
    state.clock += 20
    const outputData = { variables: cloneJson(resolved), changes: cloneJson(changes) }
    state.taskOutputs[refName] = outputData
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName.split('__')[0] || refName,
      taskType: 'SET_VARIABLE',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: cloneJson(resolved),
      outputData,
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: ts + 10,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    return
  }

  if (taskType === 'INLINE') {
    const resolvedInputs = asRecord(resolveTemplateValue(rawInputParams, state))
    const loopId = extractLoopIdFromEvalRef(refName)
    const loopConfig = loopId ? state.business.nodes[loopId] : undefined
    let exitMet = false
    let details: unknown[] = []
    if (loopConfig?.kind === 'loop' && loopConfig.exitCondition) {
      const evalResult = evaluateConditionRule(
        loopConfig.exitCondition,
        (expr) => resolveValueExpr(expr, state)
      )
      exitMet = evalResult.matched
      details = evalResult.details
    }
    const ts = state.clock
    state.clock += 20
    const outputData = {
      result: { exitMet },
      exitMet,
      details,
      loopId,
      iteration,
      maxIterations:
        loopConfig?.kind === 'loop' ? loopConfig.maxIterations : null,
    }
    state.taskOutputs[refName] = outputData
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: loopId ?? refName,
      taskType: 'INLINE',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: cloneJson(
        Object.fromEntries(
          Object.entries(resolvedInputs).filter(
            ([k]) => k !== 'expression' && k !== 'evaluatorType'
          )
        )
      ),
      outputData: cloneJson(outputData),
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: ts + 10,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    return
  }

  if (taskType === 'DO_WHILE') {
    const loopConfig = state.business.nodes[refName]
    const maxIterations =
      loopConfig?.kind === 'loop' ? loopConfig.maxIterations : 10
    const loopOver = Array.isArray(taskDef.loopOver)
      ? (taskDef.loopOver as Array<Record<string, unknown>>)
      : []

    let collectionItems: unknown[] | null = null
    if (loopConfig?.kind === 'loop' && loopConfig.mode === 'collection') {
      const rawItems =
        typeof taskDef.items === 'string'
          ? resolveTemplateValue(taskDef.items, state)
          : []
      collectionItems = Array.isArray(rawItems)
        ? rawItems
        : rawItems !== null && rawItems !== undefined && rawItems !== ''
          ? [rawItems]
          : []
    }

    const totalPossible = collectionItems
      ? Math.min(collectionItems.length, maxIterations)
      : maxIterations

    const startTs = state.clock
    let executedIterations = 0
    let exitedByCondition = false

    for (let iter = 1; iter <= totalPossible; iter += 1) {
      if (state.terminated || state.pausedOnHuman) break
      executedIterations = iter
      state.loopContext.set(refName, {
        loopIndex: iter - 1,
        loopItem: collectionItems ? collectionItems[iter - 1] : null,
      })

      executeTaskList(loopOver, state, iter)
      if (state.terminated || state.pausedOnHuman) break

      // 检查退出条件：结构化 exitCondition 由 INLINE 任务写入 exitMet
      if (loopConfig?.kind === 'loop' && loopConfig.mode === 'condition') {
        if (loopConfig.exitCondition) {
          const evalOut = state.taskOutputs[`${refName}__eval_exit`]
          const exitMet = Boolean(asRecord(evalOut?.result).exitMet)
          if (exitMet) {
            exitedByCondition = true
            break
          }
        }
      }
    }

    const endTs = state.clock
    const loopOutput = {
      iteration: executedIterations,
      maxIterations,
      exitedByCondition,
      reachedMaxWithoutExit:
        loopConfig?.kind === 'loop' &&
        loopConfig.mode === 'condition' &&
        Boolean(loopConfig.exitCondition) &&
        !exitedByCondition &&
        executedIterations >= maxIterations,
    }
    state.taskOutputs[refName] = loopOutput
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName,
      taskType: 'DO_WHILE',
      taskDefName: description,
      status: state.pausedOnHuman ? 'IN_PROGRESS' : 'COMPLETED',
      inputData: {
        mode: loopConfig?.kind === 'loop' ? loopConfig.mode : 'condition',
        maxIterations,
      },
      outputData: loopOutput,
      reasonForIncompletion: null,
      iteration: executedIterations,
      startTime: startTs,
      endTime: state.pausedOnHuman ? null : endTs,
      scheduledTime: startTs,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    return
  }

  if (taskType === 'SWITCH') {
    const decisionCases = asRecord(taskDef.decisionCases) as Record<
      string,
      Array<Record<string, unknown>>
    >
    const defaultCase = Array.isArray(taskDef.defaultCase)
      ? (taskDef.defaultCase as Array<Record<string, unknown>>)
      : []

    const resolvedInputs = asRecord(resolveTemplateValue(rawInputParams, state))
    let selectedCase = ''
    let selectedLabel = ''

    const maxGuardLoopId = extractLoopIdFromMaxGuardRef(refName)
    if (maxGuardLoopId) {
      const exitMetKey = toLoopExitMetVariableKey(maxGuardLoopId)
      const exitMet = state.variables[exitMetKey] === true
      selectedCase = exitMet ? 'passed' : 'exceeded'
      selectedLabel = exitMet ? '满足退出条件，继续下游' : '达到循环上限仍未通过，触发终止'
    } else {
      const condConfig = state.business.nodes[refName]
      if (condConfig?.kind === 'condition') {
        for (const branch of condConfig.branches) {
          if (branch.id === condConfig.defaultBranchId) continue
          const res = evaluateConditionRule(branch.rule, (expr) =>
            resolveValueExpr(expr, state)
          )
          if (res.matched) {
            selectedCase = branch.id
            selectedLabel = branch.label
            break
          }
        }
        if (!selectedCase && condConfig.defaultBranchId) {
          const defBranch = condConfig.branches.find(
            (b) => b.id === condConfig.defaultBranchId
          )
          selectedCase = condConfig.defaultBranchId
          selectedLabel = defBranch?.label ?? '默认路径'
        }
      }
    }

    const ts = state.clock
    state.clock += 20
    const switchOutput = {
      selectedCase,
      selectedLabel,
      evaluationResult: [selectedCase],
    }
    state.taskOutputs[refName] = switchOutput
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: maxGuardLoopId ?? refName,
      taskType: 'SWITCH',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: cloneJson(resolvedInputs),
      outputData: switchOutput,
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: ts + 10,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })

    const nextTasks =
      selectedCase && Array.isArray(decisionCases[selectedCase])
        ? decisionCases[selectedCase]
        : defaultCase
    executeTaskList(nextTasks, state, iteration)
    return
  }

  if (taskType === 'TERMINATE') {
    const resolvedInputs = asRecord(resolveTemplateValue(rawInputParams, state))
    const termStatus =
      typeof resolvedInputs.terminationStatus === 'string' &&
      resolvedInputs.terminationStatus
        ? resolvedInputs.terminationStatus
        : 'FAILED'
    const termReason =
      typeof resolvedInputs.terminationReason === 'string' &&
      resolvedInputs.terminationReason
        ? resolvedInputs.terminationReason
        : '工作流已终止'

    const ts = state.clock
    state.clock += 20
    const outputData = {
      terminationStatus: termStatus,
      terminationReason: termReason,
    }
    state.taskOutputs[refName] = outputData
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName.split('__')[0] || refName,
      taskType: 'TERMINATE',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: cloneJson(resolvedInputs),
      outputData,
      reasonForIncompletion: termReason,
      iteration,
      startTime: ts,
      endTime: ts + 10,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    state.terminated = true
    state.terminationStatus = termStatus
    state.terminationReason = termReason
    return
  }

  if (taskType === 'FORK_JOIN') {
    const forkTasks = Array.isArray(taskDef.forkTasks)
      ? (taskDef.forkTasks as Array<Array<Record<string, unknown>>>)
      : []
    const ts = state.clock
    state.clock += 20
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName,
      taskType: 'FORK_JOIN',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: { branchCount: forkTasks.length },
      outputData: { branchCount: forkTasks.length },
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: ts + 15,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    for (const branch of forkTasks) {
      if (state.terminated || state.pausedOnHuman) break
      executeTaskList(branch, state, iteration)
    }
    return
  }

  if (taskType === 'JOIN') {
    const joinOn = Array.isArray(taskDef.joinOn)
      ? taskDef.joinOn.filter((item): item is string => typeof item === 'string')
      : []
    const merged: Record<string, unknown> = {}
    for (const branchRef of joinOn) {
      if (state.taskOutputs[branchRef]) {
        merged[branchRef] = cloneJson(state.taskOutputs[branchRef])
      }
    }
    const ts = state.clock
    state.clock += 20
    state.taskOutputs[refName] = merged
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName,
      taskType: 'JOIN',
      taskDefName: description,
      status: 'COMPLETED',
      inputData: { joinOn },
      outputData: merged,
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: ts + 15,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'conductor-system',
      workflowInstanceId: state.runId,
    })
    return
  }

  if (taskType === 'HUMAN') {
    const resolvedInputs = asRecord(resolveTemplateValue(rawInputParams, state))
    const humanKey = `${refName}:${iteration ?? 0}`
    const submitted = state.completedHumanOutputs.get(humanKey)
    const ts = state.clock
    state.clock += 40
    if (submitted) {
      state.taskOutputs[refName] = cloneJson(submitted)
      state.tasks.push({
        taskId: crypto.randomUUID(),
        referenceTaskName: refName,
        nodeId: refName,
        taskType: 'HUMAN',
        taskDefName:
          typeof resolvedInputs.title === 'string' && resolvedInputs.title
            ? resolvedInputs.title
            : description,
        status: 'COMPLETED',
        inputData: cloneJson(resolvedInputs),
        outputData: cloneJson(submitted),
        reasonForIncompletion: null,
        iteration,
        startTime: ts,
        endTime: ts + 25,
        scheduledTime: ts,
        pollCount: 1,
        retryCount: 0,
        workerId: 'workbench-human-api',
        workflowInstanceId: state.runId,
      })
      return
    }

    state.pausedOnHuman = true
    state.tasks.push({
      taskId: crypto.randomUUID(),
      referenceTaskName: refName,
      nodeId: refName,
      taskType: 'HUMAN',
      taskDefName:
        typeof resolvedInputs.title === 'string' && resolvedInputs.title
          ? resolvedInputs.title
          : description,
      status: 'IN_PROGRESS',
      inputData: cloneJson(resolvedInputs),
      outputData: null,
      reasonForIncompletion: null,
      iteration,
      startTime: ts,
      endTime: null,
      scheduledTime: ts,
      pollCount: 1,
      retryCount: 0,
      workerId: 'local-runner',
      workflowInstanceId: state.runId,
    })
    return
  }

  // SIMPLE (Agent / Supervisor)
  const resolvedParams = asRecord(resolveTemplateValue(rawInputParams, state))
  const canvasNode = state.nodeMap.get(refName)
  const businessCfg: BusinessNodeConfig | undefined = state.business.nodes[refName]
  const nodeLabel = canvasNode?.label || description || refName
  const agentCode =
    typeof resolvedParams.agentCode === 'string' && resolvedParams.agentCode
      ? resolvedParams.agentCode
      : businessCfg?.kind === 'agent'
        ? businessCfg.agentCode
        : String(taskDef.name ?? refName)
  const instruction =
    typeof resolvedParams.instruction === 'string'
      ? resolvedParams.instruction
      : typeof resolvedParams.goal === 'string'
        ? resolvedParams.goal
        : ''
  const inputs = asRecord(resolvedParams.inputs)
  const outputSchema = Array.isArray(resolvedParams.outputSchema)
    ? (resolvedParams.outputSchema as SchemaField[])
    : businessCfg && 'outputSchema' in businessCfg && Array.isArray(businessCfg.outputSchema)
      ? businessCfg.outputSchema
      : []

  const ts = state.clock
  state.clock += 90
  const outputData = executeAgentTaskLogic({
    nodeId: refName,
    nodeLabel,
    agentCode,
    instruction,
    inputs,
    outputSchema,
    iteration,
    state,
  })
  state.taskOutputs[refName] = outputData
  state.tasks.push({
    taskId: crypto.randomUUID(),
    referenceTaskName: refName,
    nodeId: refName,
    taskType: 'SIMPLE',
    taskDefName: agentCode,
    status: 'COMPLETED',
    inputData: cloneJson({
      agentCode,
      instruction,
      inputs,
      session: resolvedParams.session ?? 'isolated',
    }),
    outputData: cloneJson(outputData),
    reasonForIncompletion: null,
    iteration,
    startTime: ts,
    endTime: ts + 75,
    scheduledTime: ts,
    pollCount: 1,
    retryCount: 0,
    workerId: 'local-conductor-worker',
    workflowInstanceId: state.runId,
  })
}

/**
 * 本地 Conductor 兼容执行引擎：
 * 直接编译并按 Conductor 原生任务树执行 DO_WHILE / SET_VARIABLE / INLINE / SWITCH / TERMINATE / FORK_JOIN / JOIN / HUMAN / SIMPLE，
 * 保证本地开发运行与真实 Conductor OSS 具备一致的数据传递、跨轮变量与超限失败行为。
 */
export function runCompiledWorkflowLocally(params: {
  runId: string
  workflowId: string
  version: number
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  input: Record<string, JsonValue>
  completedHumanOutputs?: Map<string, Record<string, unknown>>
}): RunnerExecutionSnapshot | null {
  let workflowDef: ConductorWorkflowDef
  try {
    const compiled = compileWorkflowDraft({
      workflowId: params.workflowId,
      version: params.version,
      canvas: params.canvas,
      business: params.business,
    })
    workflowDef = compiled.workflowDef
  } catch {
    return null
  }

  const state: ExecutionState = {
    runId: params.runId,
    workflowDef,
    canvas: params.canvas,
    business: params.business,
    nodeMap: new Map(params.canvas.nodes.map((n) => [n.id, n])),
    workflowInput: cloneJson(params.input),
    variables: {},
    taskOutputs: {},
    loopContext: new Map(),
    tasks: [],
    clock: Date.now(),
    terminated: false,
    terminationStatus: null,
    terminationReason: null,
    pausedOnHuman: false,
    completedHumanOutputs: params.completedHumanOutputs ?? new Map(),
  }

  executeTaskList(
    workflowDef.tasks as Array<Record<string, unknown>>,
    state,
    null
  )

  if (state.pausedOnHuman) {
    return {
      tasks: state.tasks,
      status: 'RUNNING',
      output: null,
      reasonForIncompletion: null,
      endTime: null,
      variables: cloneJson(state.variables),
    }
  }

  if (state.terminated) {
    return {
      tasks: state.tasks,
      status: state.terminationStatus ?? 'FAILED',
      output: null,
      reasonForIncompletion: state.terminationReason,
      endTime: state.clock,
      variables: cloneJson(state.variables),
    }
  }

  // 解析 workflowDef.outputParameters 生成最终结构化输出
  const rawOutParams = workflowDef.outputParameters ?? {}
  let finalOutput: Record<string, JsonValue> = {}
  if (Object.keys(rawOutParams).length > 0) {
    finalOutput = asRecord(
      resolveTemplateValue(rawOutParams, state)
    ) as Record<string, JsonValue>
  } else {
    const lastAgent = [...state.tasks]
      .reverse()
      .find((t) => t.taskType === 'SIMPLE' && t.status === 'COMPLETED' && t.outputData)
    if (lastAgent?.outputData) {
      finalOutput = cloneJson(lastAgent.outputData) as Record<string, JsonValue>
    }
  }

  return {
    tasks: state.tasks,
    status: 'COMPLETED',
    output: finalOutput,
    reasonForIncompletion: null,
    endTime: state.clock,
    variables: cloneJson(state.variables),
  }
}
