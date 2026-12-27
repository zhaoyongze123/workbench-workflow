import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Repeat,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { AgentSessionInspector } from '@/features/agent-session/agent-session-inspector'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { RichResultView } from '@/components/rich-result-view'
import { StatusIndicator } from '@/components/status-indicator'
import { durationBetween, formatDuration } from '@/features/operations/run-status'
import type { RunTaskView } from '@/features/workflows/api/workflows-api'
import { cn } from '@/lib/utils'
import { failedTask, normalizeBaseNodeId } from './execution-failure'

function focusStep(element: HTMLDivElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'center' })
}

export interface ExecutionStepsViewProps {
  runId?: string
  tasks: RunTaskView[]
  canvas?: EditorCanvasDocument | null
  business?: WorkbenchBusinessConfig | null
  focusedNodeId?: string | null
  onCompleteHuman?: (task: {
    taskId: string
    referenceTaskName: string | null
    inputData: Record<string, unknown>
  }) => void
  compact?: boolean
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function readableReason(reason: string | null): string {
  if (!reason) return ''
  const cleaned = reason.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '').trim()
  return cleaned || reason
}

function isPendingHumanTask(task: RunTaskView): boolean {
  return (
    task.taskType === 'HUMAN' &&
    (task.status === 'IN_PROGRESS' || task.status === 'SCHEDULED') &&
    Boolean(task.taskId)
  )
}

function taskTypeLabel(type: string | null, refName?: string | null): string {
  if (refName?.endsWith('__outputs')) return '输出归一化'
  switch (type) {
    case 'HUMAN':
      return '人工处理'
    case 'AGENT':
    case 'SIMPLE':
      return 'Agent'
    case 'FORK_JOIN':
      return '并行分叉'
    case 'JOIN':
      return '分支汇聚'
    case 'SWITCH':
      return '条件路由'
    case 'SET_VARIABLE':
      return '变量映射'
    case 'TERMINATE':
      return '流程终止'
    case 'DO_WHILE':
      return '循环容器'
    case 'INLINE':
      return '条件求值'
    default:
      return type ?? '步骤'
  }
}

/** 从 Conductor 内部变量名解析出人类可读的变量标识 */
function parseInternalVariableName(
  rawKey: string,
  loopId: string,
  business?: WorkbenchBusinessConfig | null
): { name: string; label: string; isInternalMeta: boolean } {
  const safeLoopId = loopId.replace(/[^a-zA-Z0-9_]/g, '_')
  if (rawKey.endsWith('_exit_met') || rawKey === `__loop_${safeLoopId}_exit_met`) {
    return { name: rawKey, label: '退出条件满足', isInternalMeta: true }
  }
  const varPrefix = `__loop_${safeLoopId}_var_`
  const outPrefix = `__loop_${safeLoopId}_out_`
  let fieldName = rawKey
  let isOutput = false
  if (rawKey.startsWith(varPrefix)) {
    fieldName = rawKey.slice(varPrefix.length)
  } else if (rawKey.startsWith(outPrefix)) {
    fieldName = rawKey.slice(outPrefix.length)
    isOutput = true
  }

  const loopConfig = business?.nodes[loopId]
  if (loopConfig?.kind === 'loop') {
    if (isOutput) {
      const mapping = (loopConfig.outputMappings ?? []).find(
        (m) => m.name === fieldName
      )
      if (mapping?.label) {
        return { name: fieldName, label: mapping.label, isInternalMeta: false }
      }
    } else {
      const variable = (loopConfig.variables ?? []).find(
        (v) => v.name === fieldName
      )
      if (variable?.label) {
        return { name: fieldName, label: variable.label, isInternalMeta: false }
      }
    }
  }
  return { name: fieldName, label: fieldName, isInternalMeta: false }
}

function formatCompactValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '（空）'
  if (typeof value === 'boolean') return value ? '是 (true)' : '否 (false)'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') {
    return value.length > 72 ? `${value.slice(0, 72)}…` : value
  }
  try {
    const str = JSON.stringify(value)
    return str.length > 72 ? `${str.slice(0, 72)}…` : str
  } catch {
    return String(value)
  }
}

function collectBusinessFieldLabels(
  business?: WorkbenchBusinessConfig | null
): Record<string, string> {
  const labels: Record<string, string> = {}
  if (!business) return labels
  for (const config of Object.values(business.nodes)) {
    if (config.kind === 'start') {
      for (const f of config.inputSchema) {
        if (f.label?.trim()) labels[f.name] = f.label.trim()
      }
    } else if (
      config.kind === 'agent' ||
      config.kind === 'supervisor' ||
      config.kind === 'human'
    ) {
      for (const f of config.outputSchema ?? []) {
        if (f.label?.trim()) labels[f.name] = f.label.trim()
      }
    } else if (config.kind === 'loop' || config.kind === 'join') {
      for (const m of config.outputMappings ?? []) {
        if (m.label?.trim()) labels[m.name] = m.label.trim()
      }
    } else if (config.kind === 'end') {
      for (const o of config.outputs) {
        if (o.label?.trim()) labels[o.name] = o.label.trim()
      }
    }
  }
  return labels
}

interface LoopRoundGroup {
  iteration: number
  agentTasks: RunTaskView[]
  evalTask: RunTaskView | null
  updateVarsTask: RunTaskView | null
}

interface LoopExecutionBlock {
  kind: 'loop'
  loopId: string
  initVarsTask: RunTaskView | null
  doWhileTask: RunTaskView | null
  maxGuardTask: RunTaskView | null
  maxExceededTask: RunTaskView | null
  rounds: LoopRoundGroup[]
}

interface SingleTaskBlock {
  kind: 'single'
  task: RunTaskView
  index: number
}

type RenderBlock = LoopExecutionBlock | SingleTaskBlock

/**
 * 将平铺的 Conductor 执行任务重构为业务可读的结构化轨迹：
 * - 循环节点的 __init_vars / 按轮次（iteration）执行的 Agent / __eval_exit / __update_vars / DO_WHILE / __max_guard / __max_exceeded 聚合为一个清晰的循环块
 * - 其他普通节点保持原有执行顺序
 */
function buildExecutionBlocks(
  tasks: RunTaskView[],
  canvas?: EditorCanvasDocument | null
): RenderBlock[] {
  // 1. 识别所有出现过的 loopId 以及属于每个 loop 的子节点
  const loopChildToLoopId = new Map<string, string>()
  const knownLoopIds = new Set<string>()

  for (const node of canvas?.nodes ?? []) {
    if (node.kind === 'loop') {
      knownLoopIds.add(node.id)
    }
    if (node.parentId) {
      loopChildToLoopId.set(node.id, node.parentId)
    }
  }

  for (const task of tasks) {
    const ref = (task.referenceTaskName ?? '').replace(/(__\d+)+$/, '')
    if (task.taskType === 'DO_WHILE' && ref) {
      knownLoopIds.add(ref)
    }
    for (const suffix of [
      '__init_vars',
      '__eval_exit',
      '__update_vars',
      '__max_guard',
      '__max_exceeded',
    ]) {
      if (ref.endsWith(suffix)) {
        knownLoopIds.add(ref.slice(0, -suffix.length))
      }
    }
    for (const prefix of [
      'loop_init_',
      'loop_eval_',
      'loop_update_',
      'loop_guard_',
      'loop_exceeded_',
    ]) {
      if (ref.startsWith(prefix)) {
        knownLoopIds.add(ref.slice(prefix.length))
      }
    }
  }

  if (knownLoopIds.size === 0) {
    return tasks.map((task, index) => ({ kind: 'single', task, index }))
  }

  // 辅助判断某任务归属于哪个 loopId
  const detectTaskLoopId = (task: RunTaskView): string | null => {
    const ref = (task.referenceTaskName ?? '').replace(/(__\d+)+$/, '')
    if (knownLoopIds.has(ref)) return ref
    for (const suffix of [
      '__init_vars',
      '__eval_exit',
      '__update_vars',
      '__max_guard',
      '__max_exceeded',
    ]) {
      if (ref.endsWith(suffix)) {
        const base = ref.slice(0, -suffix.length)
        if (knownLoopIds.has(base)) return base
      }
    }
    for (const prefix of [
      'loop_init_',
      'loop_eval_',
      'loop_update_',
      'loop_guard_',
      'loop_exceeded_',
    ]) {
      if (ref.startsWith(prefix)) {
        const base = ref.slice(prefix.length)
        if (knownLoopIds.has(base)) return base
      }
    }
    const baseNode = normalizeBaseNodeId(ref)
    const parentLoop = loopChildToLoopId.get(baseNode)
    if (parentLoop && knownLoopIds.has(parentLoop)) {
      return parentLoop
    }
    // 兜底：若任务带有 iteration > 0 且当前仅有一个循环节点，归属该循环
    if (
      task.iteration !== null &&
      task.iteration > 0 &&
      knownLoopIds.size === 1
    ) {
      return Array.from(knownLoopIds)[0]
    }
    return null
  }

  const loopBlocks = new Map<string, LoopExecutionBlock>()
  const blocks: RenderBlock[] = []

  const getOrCreateLoopBlock = (loopId: string): LoopExecutionBlock => {
    let block = loopBlocks.get(loopId)
    if (!block) {
      block = {
        kind: 'loop',
        loopId,
        initVarsTask: null,
        doWhileTask: null,
        maxGuardTask: null,
        maxExceededTask: null,
        rounds: [],
      }
      loopBlocks.set(loopId, block)
      blocks.push(block)
    }
    return block
  }

  const getOrCreateRound = (
    block: LoopExecutionBlock,
    iteration: number
  ): LoopRoundGroup => {
    let round = block.rounds.find((r) => r.iteration === iteration)
    if (!round) {
      round = {
        iteration,
        agentTasks: [],
        evalTask: null,
        updateVarsTask: null,
      }
      block.rounds.push(round)
    }
    return round
  }

  tasks.forEach((task, index) => {
    const loopId = detectTaskLoopId(task)
    if (!loopId) {
      blocks.push({ kind: 'single', task, index })
      return
    }
    const block = getOrCreateLoopBlock(loopId)
    const ref = (task.referenceTaskName ?? '').replace(/(__\d+)+$/, '')
    if (ref === `${loopId}__init_vars` || ref === `loop_init_${loopId}`) {
      block.initVarsTask = task
      return
    }
    if (ref === loopId && task.taskType === 'DO_WHILE') {
      block.doWhileTask = task
      return
    }
    if (ref === `${loopId}__max_guard` || ref === `loop_guard_${loopId}`) {
      block.maxGuardTask = task
      return
    }
    if (ref === `${loopId}__max_exceeded` || ref === `loop_exceeded_${loopId}`) {
      block.maxExceededTask = task
      return
    }

    const iter =
      task.iteration !== null && task.iteration > 0
        ? task.iteration
        : Math.max(1, block.rounds.length)
    const round = getOrCreateRound(block, iter)

    if (ref === `${loopId}__eval_exit` || ref === `loop_eval_${loopId}`) {
      round.evalTask = task
    } else if (ref === `${loopId}__update_vars` || ref === `loop_update_${loopId}`) {
      round.updateVarsTask = task
    } else {
      round.agentTasks.push(task)
    }
  })

  for (const block of loopBlocks.values()) {
    block.rounds.sort((a, b) => a.iteration - b.iteration)
  }

  return blocks
}

function AgentStepHighlight({ outputData }: { outputData: unknown }) {
  const out = asRecord(outputData)
  const hasVerdict =
    typeof out.approved === 'boolean' || typeof out.passed === 'boolean'
  const approved =
    typeof out.approved === 'boolean'
      ? out.approved
      : typeof out.passed === 'boolean'
        ? out.passed
        : null
  const feedback =
    typeof out.feedback === 'string' && out.feedback.trim().length > 0
      ? out.feedback.trim()
      : null
  const planSummary =
    typeof out.planSummary === 'string' && out.planSummary.trim().length > 0
      ? out.planSummary.trim()
      : null

  if (!hasVerdict && !planSummary) return null

  return (
    <div className='mt-1.5 flex flex-col gap-1 text-xs'>
      {planSummary && (
        <div className='rounded-md border bg-muted/25 px-2.5 py-1.5 text-foreground'>
          {planSummary}
        </div>
      )}
      {hasVerdict && approved !== null && (
        <div
          className={cn(
            'flex items-start gap-2 rounded-md border px-2.5 py-1.5',
            approved
              ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
              : 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-400'
          )}
        >
          {approved ? (
            <CheckCircle2 className='mt-0.5 size-3.5 shrink-0' />
          ) : (
            <AlertCircle className='mt-0.5 size-3.5 shrink-0' />
          )}
          <div className='min-w-0 flex-1 space-y-0.5'>
            <span className='font-medium'>
              {approved ? '审核通过' : '审核不通过'}
            </span>
            {feedback && (
              <p className='text-[11px] leading-relaxed text-foreground/85'>
                {feedback}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function TaskRowItem({
  runId,
  task,
  resolveNodeLabel,
  focusedTask,
  fieldLabels,
  onCompleteHuman,
  nested = false,
}: {
  runId?: string
  task: RunTaskView
  resolveNodeLabel: (nodeId: string) => string
  focusedTask?: RunTaskView
  fieldLabels?: Record<string, string>
  onCompleteHuman?: ExecutionStepsViewProps['onCompleteHuman']
  nested?: boolean
}) {
  const taskDuration = durationBetween(task.startTime, task.endTime)
  const pendingHuman = isPendingHumanTask(task)
  const nodeId = normalizeBaseNodeId(task.referenceTaskName)
  const displayName = nodeId ? resolveNodeLabel(nodeId) : '步骤'
  const isFocused = task === focusedTask
  const [detailsOpen, setDetailsOpen] = useState(isFocused)
  const isAgentTask =
    Boolean(runId && task.taskId) &&
    (task.taskType === 'workbench_agent' ||
      task.taskType === 'SIMPLE' ||
      task.taskType === 'AGENT')

  const inputObj = asRecord(task.inputData)
  const nestedInputs = asRecord(inputObj.inputs)
  const rawFeedbackInInput =
    inputObj.reviewFeedback ?? nestedInputs.reviewFeedback
  const feedbackInInput =
    typeof rawFeedbackInInput === 'string' &&
    rawFeedbackInInput.trim().length > 0
      ? rawFeedbackInInput.trim()
      : null

  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 text-xs',
        nested ? 'p-2.5' : 'p-3',
        isFocused && 'bg-primary/5'
      )}
      ref={isFocused ? focusStep : undefined}
      tabIndex={isFocused ? -1 : undefined}
      data-testid={`execution-task-${nodeId || 'step'}`}
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-sm font-medium'>{displayName}</span>
          <span className='text-muted-foreground'>
            {taskTypeLabel(task.taskType, task.referenceTaskName)}
          </span>
          <StatusIndicator kind='task' status={task.status} />
          {!nested && task.iteration !== null && task.iteration > 0 && (
            <span className='text-muted-foreground tabular-nums'>
              · 第 {task.iteration} 轮
            </span>
          )}
          {task.retryCount !== null && task.retryCount > 0 && (
            <span className='text-red-600 tabular-nums dark:text-red-400'>
              · 重试 {task.retryCount} 次
            </span>
          )}
        </div>
        <div className='flex items-center gap-3 text-muted-foreground tabular-nums'>
          <span>{formatDuration(taskDuration)}</span>
          {pendingHuman && onCompleteHuman && (
            <Button
              data-testid='execution-complete-human'
              onClick={() =>
                onCompleteHuman({
                  taskId: task.taskId!,
                  referenceTaskName: task.referenceTaskName,
                  inputData: task.inputData,
                })
              }
              size='sm'
            >
              <UserCheck data-icon='inline-start' />
              处理人工任务
            </Button>
          )}
        </div>
      </div>

      {feedbackInInput && (
        <div className='rounded-md border border-dashed bg-muted/20 px-2.5 py-1.5 text-[11px] text-muted-foreground'>
          <span className='font-medium text-foreground'>本轮收到上轮审核意见：</span>
          {feedbackInInput}
        </div>
      )}

      <AgentStepHighlight outputData={task.outputData} />

      {task.reasonForIncompletion && (
        <p className='text-destructive'>
          {readableReason(task.reasonForIncompletion)}
        </p>
      )}

      <Collapsible onOpenChange={setDetailsOpen} open={detailsOpen}>
        <CollapsibleTrigger asChild>
          <Button className='-ml-2 h-7 w-fit text-xs' size='sm' variant='ghost'>
            <ChevronDown data-icon='inline-start' />
            {isAgentTask ? '查看会话与输入输出' : '查看输入与输出'}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          {isAgentTask && runId && task.taskId ? (
            <div className='mt-2'>
              <AgentSessionInspector
                enabled={detailsOpen}
                fieldLabels={fieldLabels}
                runId={runId}
                taskId={task.taskId}
              />
            </div>
          ) : (
            <div className='mt-2 space-y-3'>
              <div className='space-y-1'>
                <span className='text-[11px] font-medium text-muted-foreground'>
                  步骤输入
                </span>
                <RichResultView
                  compact
                  data={task.inputData}
                  emptyText='无输入数据'
                  labels={fieldLabels}
                />
              </div>
              <div className='space-y-1'>
                <span className='text-[11px] font-medium text-muted-foreground'>
                  步骤输出
                </span>
                <RichResultView
                  compact
                  data={task.outputData}
                  emptyText='暂无输出'
                  labels={fieldLabels}
                />
              </div>
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function LoopExecutionCard({
  runId,
  block,
  business,
  fieldLabels,
  resolveNodeLabel,
  focusedTask,
  onCompleteHuman,
}: {
  runId?: string
  block: LoopExecutionBlock
  business?: WorkbenchBusinessConfig | null
  fieldLabels?: Record<string, string>
  resolveNodeLabel: (nodeId: string) => string
  focusedTask?: RunTaskView
  onCompleteHuman?: ExecutionStepsViewProps['onCompleteHuman']
}) {
  const focusLoop = focusedTask && normalizeBaseNodeId(focusedTask.referenceTaskName) === block.loopId
  const loopLabel = resolveNodeLabel(block.loopId)
  const doWhileOut = asRecord(block.doWhileTask?.outputData)
  const totalRounds =
    typeof doWhileOut.iteration === 'number'
      ? doWhileOut.iteration
      : block.rounds.length
  const maxIterations =
    typeof doWhileOut.maxIterations === 'number'
      ? doWhileOut.maxIterations
      : business?.nodes[block.loopId]?.kind === 'loop'
        ? (business.nodes[block.loopId] as { maxIterations: number })
            .maxIterations
        : null
  const exitedByCondition = doWhileOut.exitedByCondition === true
  const exceeded =
    Boolean(block.maxExceededTask) || doWhileOut.reachedMaxWithoutExit === true

  const initVarsRecord = asRecord(
    asRecord(block.initVarsTask?.outputData).variables ??
      block.initVarsTask?.inputData
  )
  const initEntries = Object.entries(initVarsRecord)
    .map(([key, value]) => ({
      ...parseInternalVariableName(key, block.loopId, business),
      value,
    }))
    .filter((entry) => !entry.isInternalMeta)

  const terminationReason =
    block.maxExceededTask?.reasonForIncompletion ||
    (typeof asRecord(block.maxExceededTask?.outputData).terminationReason ===
    'string'
      ? String(asRecord(block.maxExceededTask?.outputData).terminationReason)
      : null)

  return (
    <div
      className='flex flex-col gap-3 p-3 text-xs'
      ref={focusLoop ? focusStep : undefined}
      tabIndex={focusLoop ? -1 : undefined}
      data-testid={`loop-execution-block-${block.loopId}`}
    >
      {/* 循环概览头 */}
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <Repeat className='size-4 text-muted-foreground' />
          <span className='text-sm font-semibold'>{loopLabel}</span>
          <span className='text-muted-foreground tabular-nums'>
            共执行 {totalRounds} 轮
            {maxIterations !== null ? ` / 上限 ${maxIterations} 轮` : ''}
          </span>
        </div>
        <div className='flex items-center gap-1.5 font-medium'>
          {exceeded ? (
            <span
              className='inline-flex items-center gap-1 text-destructive'
              data-testid='loop-outcome-exceeded'
            >
              <XCircle className='size-3.5' />
              达上限终止失败
            </span>
          ) : exitedByCondition ? (
            <span
              className='inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400'
              data-testid='loop-outcome-passed'
            >
              <CheckCircle2 className='size-3.5' />
              满足退出条件
            </span>
          ) : (
            <StatusIndicator
              kind='task'
              status={block.doWhileTask?.status ?? 'IN_PROGRESS'}
            />
          )}
        </div>
      </div>

      {/* 初始变量 */}
      {initEntries.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button
              className='-ml-2 h-7 w-fit text-xs text-muted-foreground'
              size='sm'
              variant='ghost'
            >
              <ChevronDown data-icon='inline-start' />
              循环初始变量（{initEntries.length} 项）
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className='mt-1.5 divide-y rounded-md border bg-muted/20'>
              {initEntries.map((entry) => (
                <div
                  className='flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs'
                  key={entry.name}
                >
                  <span className='text-muted-foreground'>{entry.label}</span>
                  <span className='truncate font-mono text-foreground'>
                    {formatCompactValue(entry.value)}
                  </span>
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* 按轮次展示 */}
      <div className='flex flex-col gap-2.5'>
        {block.rounds.map((round) => {
          const evalOut = asRecord(round.evalTask?.outputData)
          const evalExitMet =
            evalOut.exitMet === true ||
            asRecord(evalOut.result).exitMet === true
          const hasEval = Boolean(round.evalTask)

          const rawChanges = asRecord(
            asRecord(round.updateVarsTask?.outputData).changes
          )
          const varChanges = Object.entries(rawChanges)
            .map(([key, val]) => {
              const pair = asRecord(val)
              return {
                ...parseInternalVariableName(key, block.loopId, business),
                before: pair.before,
                after: pair.after,
              }
            })
            .filter((item) => !item.isInternalMeta)

          return (
            <Collapsible
              className='overflow-hidden rounded-md border bg-card'
              data-testid={`loop-round-${round.iteration}`}
              defaultOpen
              key={round.iteration}
            >
              <CollapsibleTrigger asChild>
                <button
                  className='flex w-full items-center justify-between gap-2 bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/50'
                  type='button'
                >
                  <div className='flex items-center gap-2'>
                    <ChevronDown className='size-3.5 text-muted-foreground' />
                    <span className='font-medium tabular-nums'>
                      第 {round.iteration} 轮
                    </span>
                    <span className='text-muted-foreground tabular-nums'>
                      · {round.agentTasks.length} 个步骤
                    </span>
                  </div>
                  {hasEval && (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 text-[11px] font-medium',
                        evalExitMet
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      )}
                    >
                      {evalExitMet ? (
                        <>
                          <CheckCircle2 className='size-3' />
                          满足退出条件 → 退出循环
                        </>
                      ) : (
                        <>
                          <AlertCircle className='size-3' />
                          未满足退出条件 → 进入下一轮
                        </>
                      )}
                    </span>
                  )}
                </button>
              </CollapsibleTrigger>

              <CollapsibleContent>
                <div className='divide-y border-t'>
                  {round.agentTasks.map((task, idx) => (
                    <TaskRowItem
                      fieldLabels={fieldLabels}
                      focusedTask={focusedTask}
                      key={task.taskId ?? `${task.referenceTaskName}-${idx}`}
                      nested
                      onCompleteHuman={onCompleteHuman}
                      resolveNodeLabel={resolveNodeLabel}
                      runId={runId}
                      task={task}
                    />
                  ))}

                  {/* 本轮跨轮变量更新记录 */}
                  {varChanges.length > 0 && (
                    <div
                      className='space-y-1.5 bg-muted/15 px-3 py-2'
                      data-testid={`loop-round-vars-${round.iteration}`}
                    >
                      <span className='text-[11px] font-medium text-muted-foreground'>
                        本轮变量更新（传递至下一轮 / 输出）
                      </span>
                      <div className='space-y-1'>
                        {varChanges.map((change) => (
                          <div
                            className='flex flex-wrap items-center gap-1.5 text-[11px]'
                            key={change.name}
                          >
                            <span className='font-medium text-foreground'>
                              {change.label}：
                            </span>
                            <span className='max-w-44 truncate font-mono text-muted-foreground'>
                              {formatCompactValue(change.before)}
                            </span>
                            <ArrowRight className='size-3 shrink-0 text-muted-foreground' />
                            <span className='max-w-60 truncate font-mono text-foreground'>
                              {formatCompactValue(change.after)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )
        })}
      </div>

      {/* 超过最大循环次数终止提示 */}
      {exceeded && (
        <div
          className='flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive'
          data-testid='loop-max-exceeded-banner'
        >
          <XCircle className='mt-0.5 size-4 shrink-0' />
          <div className='space-y-0.5'>
            <div className='font-medium'>
              达到最大循环次数仍未满足退出条件，已终止并阻断后续流程
            </div>
            {terminationReason && (
              <p className='text-[11px] leading-relaxed text-destructive/90'>
                {readableReason(terminationReason)}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 统一执行步骤轨迹视图（供执行中心与编辑器内运行面板共用）：
 * 自动识别多 Agent 动态条件循环，按「第 1 轮 / 第 2 轮 / ...」分组展示各 Agent 输入输出、
 * 审核结论、退出条件评估、跨轮变量变化与达上限终止状态。
 */
export function ExecutionStepsView({
  runId,
  tasks,
  canvas,
  business,
  focusedNodeId,
  onCompleteHuman,
}: ExecutionStepsViewProps) {
  const resolveNodeLabel = (nodeId: string): string => {
    const node = canvas?.nodes.find((item) => item.id === nodeId)
    return node?.label ?? nodeId
  }

  const matches = focusedNodeId
    ? tasks.filter((task) => normalizeBaseNodeId(task.referenceTaskName, canvas) === focusedNodeId)
    : []
  const focusedTask = failedTask(matches) ?? matches[matches.length - 1]
  const blocks = useMemo(
    () => buildExecutionBlocks(tasks, canvas),
    [tasks, canvas]
  )
  const fieldLabels = useMemo(
    () => collectBusinessFieldLabels(business),
    [business]
  )

  if (tasks.length === 0) {
    return <p className='text-sm text-muted-foreground'>暂无步骤记录</p>
  }

  return (
    <div
      className='divide-y rounded-lg border'
      data-testid='execution-steps-view'
    >
      {blocks.map((block) =>
        block.kind === 'loop' ? (
          <LoopExecutionCard
            block={block}
            business={business}
            fieldLabels={fieldLabels}
            focusedTask={focusedTask}
            key={`loop-${block.loopId}`}
            onCompleteHuman={onCompleteHuman}
            resolveNodeLabel={resolveNodeLabel}
            runId={runId}
          />
        ) : (
          <TaskRowItem
            fieldLabels={fieldLabels}
            focusedTask={focusedTask}
            key={
              block.task.taskId ??
              `${block.task.referenceTaskName}-${block.index}`
            }
            onCompleteHuman={onCompleteHuman}
            resolveNodeLabel={resolveNodeLabel}
            runId={runId}
            task={block.task}
          />
        )
      )}
    </div>
  )
}
