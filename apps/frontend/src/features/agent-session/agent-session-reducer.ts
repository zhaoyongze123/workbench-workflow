/**
 * Workbench Agent Session 协议归约器：
 * 严格遵循平台源码核查文档第 3.2 节归约规则：
 * - session_snapshot：整体替换已显示基线并清空临时 delta 分段；
 * - message.delta：按 messageId 实时追加文字；
 * - message.segment.completed：用完整 content 校准对应分段避免重复拼接；
 * - tool.started / tool.completed / tool.failed：按 toolCallId 维护工具轨迹状态；
 * - 终态帧更新状态与错误，并等待后端核对 resultUrl 后下发最终 snapshot。
 */

export interface AgentUsageSummary {
  inputTokens?: string | null
  outputTokens?: string | null
  totalTokens?: string | null
  cacheReadTokens?: string | null
  cacheWriteTokens?: string | null
  cachedTokens?: string | null
  credits?: string | null
  partial?: boolean
}

export interface AgentExecutionUsageRecord {
  run?: AgentUsageSummary
  conversation?: AgentUsageSummary
}

export interface AgentSessionTurnView {
  turnIndex: number
  taskId: string
  referenceTaskName: string | null
  remoteRunId: string | null
  status: string
  sourceLabel: string
  inputMessage: string
  answer: string | null
  inputData: Record<string, unknown>
  outputData: Record<string, unknown> | null
  modelName: string | null
  interactionRequired: boolean
  usage: AgentExecutionUsageRecord | null
  error: string | null
  startedAt: number | null
  endedAt: number | null
}

export interface AgentSessionView {
  runId: string
  workflowId: string
  activeTaskId: string
  nodeId: string
  agentCode: string
  conversationId: string | null
  hasLiveStream: boolean
  turns: AgentSessionTurnView[]
}

export type AgentStreamEvent =
  | {
      type: 'run.snapshot'
      runId: string
      status: string
      answer?: string
      interactionRequired: boolean
    }
  | {
      type: 'run.started'
      runId: string
      summary?: string
    }
  | {
      type: 'run.progress'
      runId: string
      summary?: string
    }
  | {
      type: 'artifact.created'
      runId: string
      outputId?: string
      name?: string
    }
  | {
      type: 'message.delta'
      runId: string
      messageId: string
      delta: string
    }
  | {
      type: 'message.segment.completed'
      runId: string
      messageId: string
      content: string
    }
  | {
      type: 'interaction.requested'
      runId: string
      interactionRequired: boolean
    }
  | {
      type: 'tool.started'
      runId: string
      toolCallId: string
      toolExecutionId?: string
      toolKey: string
      arguments?: Record<string, unknown>
      argumentsTruncated?: boolean
    }
  | {
      type: 'tool.completed'
      runId: string
      toolCallId: string
      toolExecutionId?: string
      toolKey: string
      result?: {
        content?: string | null
        details?: Record<string, unknown> | null
      }
      resultContentTruncated?: boolean
      resultDetailsTruncated?: boolean
    }
  | {
      type: 'tool.failed'
      runId: string
      toolCallId: string
      toolExecutionId?: string
      toolKey: string
      code?: string | null
      message?: string | null
    }
  | {
      type: 'run.completed'
      runId: string
      status: string
    }
  | {
      type: 'run.failed'
      runId: string
      status: string
      errorCode?: string | null
      errorMessage?: string | null
    }
  | {
      type: 'run.cancelled'
      runId: string
      status: string
    }

export interface AgentToolTraceItem {
  toolCallId: string
  toolKey: string
  status: 'running' | 'completed' | 'failed'
  arguments?: Record<string, unknown>
  resultContent?: string | null
  resultDetails?: Record<string, unknown> | null
  errorCode?: string | null
  errorMessage?: string | null
}

export interface AgentTurnLiveOverlay {
  status?: string
  interactionRequired?: boolean
  error?: string | null
  progressSummary?: string
  /** 已确认的快照基线文本 */
  baselineAnswer?: string
  /** 正在流式接收的分段（按 messageId 归集） */
  segmentOrder: string[]
  segmentsById: Record<string, string>
  /** 工具调用轨迹（按 toolCallId 去重更新） */
  toolOrder: string[]
  toolsById: Record<string, AgentToolTraceItem>
}

export interface AgentSessionState {
  session: AgentSessionView | null
  /** 以 taskId 为键的实时增量叠加态 */
  liveByTaskId: Record<string, AgentTurnLiveOverlay>
}

export function createInitialAgentSessionState(
  session: AgentSessionView | null = null
): AgentSessionState {
  return {
    session,
    liveByTaskId: {},
  }
}

function emptyOverlay(): AgentTurnLiveOverlay {
  return {
    segmentOrder: [],
    segmentsById: {},
    toolOrder: [],
    toolsById: {},
  }
}

function findTargetTaskId(
  session: AgentSessionView,
  eventRunId: string
): string {
  const matched = session.turns.find((t) => t.remoteRunId === eventRunId)
  return matched?.taskId ?? session.activeTaskId
}

export function isTurnTerminalStatus(status: string | undefined): boolean {
  if (!status) return false
  return [
    'succeeded',
    'completed',
    'failed',
    'cancelled',
    'terminated',
    'timed_out',
  ].includes(status.toLowerCase())
}

export function isTurnRunningStatus(status: string | undefined): boolean {
  if (!status) return false
  return [
    'running',
    'submitting',
    'queued',
    'streaming',
    'recovering',
    'scheduled',
    'in_progress',
    'pending',
  ].includes(status.toLowerCase())
}

export function resolveTurnDisplayAnswer(
  turn: AgentSessionTurnView,
  overlay?: AgentTurnLiveOverlay
): string | null {
  if (overlay && overlay.segmentOrder.length > 0) {
    return overlay.segmentOrder
      .map((id) => overlay.segmentsById[id] ?? '')
      .join('\n')
  }
  if (overlay?.baselineAnswer !== undefined && overlay.baselineAnswer !== '') {
    return overlay.baselineAnswer
  }
  return turn.answer
}

export function reduceAgentSessionSnapshot(
  state: AgentSessionState,
  snapshot: AgentSessionView
): AgentSessionState {
  // 收到完整快照时，保留工具轨迹（后端 snapshot 不含瞬态工具帧），清空临时文本分段
  const nextLive: Record<string, AgentTurnLiveOverlay> = {}
  for (const [taskId, prevOverlay] of Object.entries(state.liveByTaskId)) {
    if (prevOverlay.toolOrder.length > 0) {
      nextLive[taskId] = {
        ...emptyOverlay(),
        toolOrder: prevOverlay.toolOrder,
        toolsById: prevOverlay.toolsById,
      }
    }
  }
  return {
    session: snapshot,
    liveByTaskId: nextLive,
  }
}

export function reduceAgentStreamEvent(
  state: AgentSessionState,
  event: AgentStreamEvent
): AgentSessionState {
  if (!state.session) return state
  const taskId = findTargetTaskId(state.session, event.runId)
  const prev = state.liveByTaskId[taskId] ?? emptyOverlay()
  let next: AgentTurnLiveOverlay = prev

  switch (event.type) {
    case 'run.snapshot': {
      next = {
        ...prev,
        status: event.status,
        interactionRequired: event.interactionRequired,
        ...(typeof event.answer === 'string'
          ? { baselineAnswer: event.answer }
          : {}),
        segmentOrder: [],
        segmentsById: {},
      }
      break
    }
    case 'run.started': {
      next = {
        ...prev,
        status: 'streaming',
        ...(event.summary ? { progressSummary: event.summary } : {}),
      }
      break
    }
    case 'run.progress': {
      next = {
        ...prev,
        ...(event.summary ? { progressSummary: event.summary } : {}),
      }
      break
    }
    case 'artifact.created': {
      next = prev
      break
    }
    case 'message.delta': {
      const msgKey = event.messageId || '__default__'
      const exists = prev.segmentOrder.includes(msgKey)
      next = {
        ...prev,
        status: prev.status ?? 'streaming',
        segmentOrder: exists
          ? prev.segmentOrder
          : [...prev.segmentOrder, msgKey],
        segmentsById: {
          ...prev.segmentsById,
          [msgKey]: (prev.segmentsById[msgKey] ?? '') + event.delta,
        },
      }
      break
    }
    case 'message.segment.completed': {
      const msgKey = event.messageId || '__default__'
      const exists = prev.segmentOrder.includes(msgKey)
      next = {
        ...prev,
        segmentOrder: exists
          ? prev.segmentOrder
          : [...prev.segmentOrder, msgKey],
        segmentsById: {
          ...prev.segmentsById,
          [msgKey]: event.content,
        },
      }
      break
    }
    case 'interaction.requested': {
      next = {
        ...prev,
        interactionRequired: event.interactionRequired,
        status: 'waiting_human',
      }
      break
    }
    case 'tool.started': {
      const exists = prev.toolOrder.includes(event.toolCallId)
      next = {
        ...prev,
        toolOrder: exists
          ? prev.toolOrder
          : [...prev.toolOrder, event.toolCallId],
        toolsById: {
          ...prev.toolsById,
          [event.toolCallId]: {
            toolCallId: event.toolCallId,
            toolKey: event.toolKey,
            status: 'running',
            arguments: event.arguments,
          },
        },
      }
      break
    }
    case 'tool.completed': {
      const existing = prev.toolsById[event.toolCallId]
      const exists = prev.toolOrder.includes(event.toolCallId)
      next = {
        ...prev,
        toolOrder: exists
          ? prev.toolOrder
          : [...prev.toolOrder, event.toolCallId],
        toolsById: {
          ...prev.toolsById,
          [event.toolCallId]: {
            toolCallId: event.toolCallId,
            toolKey: event.toolKey || existing?.toolKey || 'tool',
            status: 'completed',
            arguments: existing?.arguments,
            resultContent: event.result?.content ?? null,
            resultDetails: event.result?.details ?? null,
          },
        },
      }
      break
    }
    case 'tool.failed': {
      const existing = prev.toolsById[event.toolCallId]
      const exists = prev.toolOrder.includes(event.toolCallId)
      next = {
        ...prev,
        toolOrder: exists
          ? prev.toolOrder
          : [...prev.toolOrder, event.toolCallId],
        toolsById: {
          ...prev.toolsById,
          [event.toolCallId]: {
            toolCallId: event.toolCallId,
            toolKey: event.toolKey || existing?.toolKey || 'tool',
            status: 'failed',
            arguments: existing?.arguments,
            errorCode: event.code ?? null,
            errorMessage: event.message ?? null,
          },
        },
      }
      break
    }
    case 'run.completed':
      next = { ...prev, status: event.status }
      break
    case 'run.failed':
      next = {
        ...prev,
        status: event.status,
        error: event.errorMessage ?? prev.error ?? 'Agent 执行失败',
      }
      break
    case 'run.cancelled':
      next = { ...prev, status: event.status }
      break
  }

  return {
    ...state,
    liveByTaskId: {
      ...state.liveByTaskId,
      [taskId]: next,
    },
  }
}
