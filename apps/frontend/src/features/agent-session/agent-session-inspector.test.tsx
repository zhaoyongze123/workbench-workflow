import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { AgentSessionInspector } from './agent-session-inspector'
import type { AgentSessionView } from './agent-session-reducer'

const mockSession: AgentSessionView = {
  runId: 'run-1',
  workflowId: 'wf-1',
  activeTaskId: 'task-2',
  nodeId: 'review_agent',
  agentCode: 'reviewer-agent',
  conversationId: 'conv-a82f1234',
  hasLiveStream: false,
  turns: [
    {
      turnIndex: 1,
      taskId: 'task-1',
      referenceTaskName: 'review_agent__1',
      remoteRunId: 'remote-1',
      status: 'succeeded',
      sourceLabel: '工作流 · 报价计算',
      inputMessage: '请审核第 1 版报价单',
      answer: '毛利率偏低，建议上调报价。',
      inputData: { amount: 1000 },
      outputData: { approved: false },
      modelName: 'gemini-pro',
      interactionRequired: false,
      usage: null,
      error: null,
      startedAt: 1735100000000,
      endedAt: 1735100005000,
    },
    {
      turnIndex: 2,
      taskId: 'task-2',
      referenceTaskName: 'review_agent__2',
      remoteRunId: 'remote-2',
      status: 'succeeded',
      sourceLabel: '工作流 · 报价计算',
      inputMessage: '请审核第 2 版报价单',
      answer: '第 2 版符合合规要求，审核通过。',
      inputData: { instruction: '按合同复核', upstreamHandoff: { quote: { label: '报价计算', output: { amount: 1200 } } }, inputs: { standard: '合同附件' } },
      outputData: { approved: true },
      modelName: 'gemini-pro',
      interactionRequired: false,
      usage: { run: { totalTokens: '210' } },
      error: null,
      startedAt: 1735100010000,
      endedAt: 1735100015000,
    },
  ],
}

describe('AgentSessionInspector', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders multi-turn read-only session context, metadata, tabs, and footer slot', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(mockSession), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const screen = await render(
      <AgentSessionInspector
        fieldLabels={{ amount: '报价金额', approved: '审核结果' }}
        footerSlot={<button type='button'>固定为下游样本</button>}
        runId='run-1'
        taskId='task-2'
      />
    )

    await expect.element(screen.getByTestId('agent-session-inspector')).toBeVisible()
    await expect.element(screen.getByText('Session #conv-a')).toBeVisible()
    await expect.element(screen.getByText('共 2 轮')).toBeVisible()
    await expect.element(screen.getByText('请审核第 1 版报价单')).toBeVisible()
    await expect
      .element(screen.getByText('第 2 版符合合规要求，审核通过。'))
      .toBeVisible()
    await expect
      .element(screen.getByText('只读执行会话 · 由工作流自动驱动'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '固定为下游样本' }))
      .toBeVisible()

    await screen.getByRole('tab', { name: '输入' }).click()
    await expect.element(screen.getByTestId('agent-actual-input')).toHaveTextContent('自动接收 · 报价计算')
    await expect.element(screen.getByTestId('agent-actual-input')).toHaveTextContent('合同附件')
    await expect.element(screen.getByText('报价金额')).toBeVisible()

    // 切换到「输出」Tab 展示结构化业务字段
    await screen.getByRole('tab', { name: '输出' }).click()
    await expect.element(screen.getByText('审核结果')).toBeVisible()
  })

  it('renders historical rich toolTraces with displayName, durationMs, and errorCode', async () => {
    const richSession: AgentSessionView = {
      ...mockSession,
      turns: [
        {
          ...mockSession.turns[1],
          turnIndex: 1,
          toolTraces: [
            {
              toolCallId: 'exec-1',
              toolKey: 'workbench_action_execute',
              displayName: 'Studio · 分页查询Base',
              actionKey: 'app.studio.base.query',
              status: 'completed',
              durationMs: 245,
              resultSuccess: true,
            },
            {
              toolCallId: 'exec-2',
              toolKey: 'workbench_action_execute',
              displayName: 'OA · 发起审批',
              status: 'failed',
              errorCode: 'TOOL_EXECUTION_FAILED',
              errorMessage: '缺少审批模板参数',
            },
          ],
        },
      ],
    }

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(richSession), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )

    const screen = await render(
      <AgentSessionInspector runId='run-1' taskId='task-2' />
    )

    await expect.element(screen.getByText('已完成 2 次工具调用')).toBeVisible()
    await screen.getByText('已完成 2 次工具调用').click()
    await expect.element(screen.getByText('Studio · 分页查询Base')).toBeVisible()
    await expect.element(screen.getByText('已完成 · 245ms')).toBeVisible()
    await expect.element(screen.getByText('OA · 发起审批')).toBeVisible()
    await expect.element(screen.getByText('TOOL_EXECUTION_FAILED · 失败')).toBeVisible()
  })
})
