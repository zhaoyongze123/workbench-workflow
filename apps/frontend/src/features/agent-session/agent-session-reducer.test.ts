import { describe, expect, it } from 'vitest'
import {
  createInitialAgentSessionState,
  reduceAgentSessionSnapshot,
  reduceAgentStreamEvent,
  resolveTurnDisplayAnswer,
  type AgentSessionView,
} from './agent-session-reducer'

const baseSession: AgentSessionView = {
  runId: 'run-1',
  workflowId: 'wf-1',
  activeTaskId: 'task-2',
  nodeId: 'review_agent',
  agentCode: 'reviewer-agent',
  conversationId: 'conv-abc',
  hasLiveStream: true,
  turns: [
    {
      turnIndex: 1,
      taskId: 'task-1',
      referenceTaskName: 'review_agent__1',
      remoteRunId: 'remote-1',
      status: 'succeeded',
      sourceLabel: '工作流 · calc_agent',
      inputMessage: '第 1 轮报价审核',
      answer: '毛利率不足，建议调整折扣。',
      inputData: {},
      outputData: null,
      modelName: 'gemini-pro',
      interactionRequired: false,
      usage: null,
      error: null,
      startedAt: 1000,
      endedAt: 2000,
    },
    {
      turnIndex: 2,
      taskId: 'task-2',
      referenceTaskName: 'review_agent__2',
      remoteRunId: 'remote-2',
      status: 'running',
      sourceLabel: '工作流 · calc_agent',
      inputMessage: '第 2 轮报价审核',
      answer: null,
      inputData: {},
      outputData: null,
      modelName: null,
      interactionRequired: false,
      usage: null,
      error: null,
      startedAt: 3000,
      endedAt: null,
    },
  ],
}

describe('agent-session-reducer', () => {
  it('accumulates message deltas, calibrates on segment completed, and updates tool states', () => {
    let state = createInitialAgentSessionState(baseSession)

    state = reduceAgentStreamEvent(state, {
      type: 'tool.started',
      runId: 'remote-2',
      toolCallId: 'call_1',
      toolKey: 'write',
      arguments: { path: 'report.md' },
    })
    expect(state.liveByTaskId['task-2'].toolsById['call_1']).toMatchObject({
      toolKey: 'write',
      status: 'running',
    })

    state = reduceAgentStreamEvent(state, {
      type: 'tool.completed',
      runId: 'remote-2',
      toolCallId: 'call_1',
      toolKey: 'write',
      result: { content: 'ok' },
    })
    expect(state.liveByTaskId['task-2'].toolsById['call_1'].status).toBe(
      'completed'
    )

    state = reduceAgentStreamEvent(state, {
      type: 'message.delta',
      runId: 'remote-2',
      messageId: 'm1',
      delta: '审核',
    })
    state = reduceAgentStreamEvent(state, {
      type: 'message.delta',
      runId: 'remote-2',
      messageId: 'm1',
      delta: '通过',
    })
    expect(
      resolveTurnDisplayAnswer(
        state.session!.turns[1],
        state.liveByTaskId['task-2']
      )
    ).toBe('审核通过')

    // segment.completed 用完整段替换临时拼接，避免重复
    state = reduceAgentStreamEvent(state, {
      type: 'message.segment.completed',
      runId: 'remote-2',
      messageId: 'm1',
      content: '审核通过！',
    })
    expect(
      resolveTurnDisplayAnswer(
        state.session!.turns[1],
        state.liveByTaskId['task-2']
      )
    ).toBe('审核通过！')
  })

  it('replaces baseline on terminal session snapshot while preserving tool traces', () => {
    let state = createInitialAgentSessionState(baseSession)
    state = reduceAgentStreamEvent(state, {
      type: 'tool.failed',
      runId: 'remote-2',
      toolCallId: 'call_err',
      toolKey: 'sql',
      code: 'TIMEOUT',
      message: '查询超时',
    })

    const finalSnapshot: AgentSessionView = {
      ...baseSession,
      hasLiveStream: false,
      turns: [
        baseSession.turns[0],
        {
          ...baseSession.turns[1],
          status: 'succeeded',
          answer: '最终核对文本',
          endedAt: 5000,
        },
      ],
    }

    state = reduceAgentSessionSnapshot(state, finalSnapshot)
    expect(
      resolveTurnDisplayAnswer(
        state.session!.turns[1],
        state.liveByTaskId['task-2']
      )
    ).toBe('最终核对文本')
    expect(state.liveByTaskId['task-2'].toolsById['call_err']).toMatchObject({
      status: 'failed',
      errorMessage: '查询超时',
    })
  })

  it('handles run.started, run.progress, and run.snapshot without answer without wiping baseline', () => {
    let state = createInitialAgentSessionState(baseSession)

    state = reduceAgentStreamEvent(state, {
      type: 'run.snapshot',
      runId: 'remote-2',
      status: 'streaming',
      answer: '已生成草稿',
      interactionRequired: false,
    })
    state = reduceAgentStreamEvent(state, {
      type: 'run.started',
      runId: 'remote-2',
      summary: 'run.started',
    })
    state = reduceAgentStreamEvent(state, {
      type: 'run.progress',
      runId: 'remote-2',
      summary: 'attempt.started',
    })
    state = reduceAgentStreamEvent(state, {
      type: 'run.snapshot',
      runId: 'remote-2',
      status: 'completed',
      interactionRequired: false,
    })

    expect(state.liveByTaskId['task-2'].status).toBe('completed')
    expect(state.liveByTaskId['task-2'].progressSummary).toBe('attempt.started')
    expect(
      resolveTurnDisplayAnswer(
        state.session!.turns[1],
        state.liveByTaskId['task-2']
      )
    ).toBe('已生成草稿')
  })
})
