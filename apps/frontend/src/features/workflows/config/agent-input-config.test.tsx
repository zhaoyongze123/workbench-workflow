import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { WorkflowEditorProvider } from '../store/workflow-editor-store'
import {
  AgentInputConfigSection,
  formatAgentInputSummary,
} from './agent-input-config'

describe('AgentInputConfigSection', () => {
  it('正确展示四种输入组合摘要', () => {
    expect(formatAgentInputSummary(true, 0)).toBe('当前输入：上游任务成果')
    expect(formatAgentInputSummary(true, 2)).toBe(
      '当前输入：上游任务成果 + 2 个指定输入'
    )
    expect(formatAgentInputSummary(false, 2)).toBe('当前输入：2 个指定输入')
    expect(formatAgentInputSummary(false, 0)).toBe('当前输入：无额外输入')
  })

  it('支持切换自动接收上游成果并添加指定输入', async () => {
    const onInheritUpstreamChange = vi.fn()
    const onInputsChange = vi.fn()

    const screen = await render(
      <WorkflowEditorProvider
        initialBusiness={{
          nodes: {
            first: {
              kind: 'agent',
              agentCode: '',
              instruction: '处理主题',
              inputs: { standard: '${workflow.input.standard}' },
            },
            start: { kind: 'start', inputSchema: [] },
            end: { kind: 'end', outputs: [] },
          },
        }}
        initialCanvas={{
          nodes: [
            {
              id: 'start',
              kind: 'start',
              label: '开始',
              position: { x: 0, y: 0 },
            },
            {
              id: 'first',
              kind: 'agent',
              label: '初审',
              position: { x: 50, y: 0 },
            },
            {
              id: 'end',
              kind: 'end',
              label: '结束',
              position: { x: 100, y: 0 },
            },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'first' }],
        }}
        workflowId='test-wf'
      >
        <AgentInputConfigSection
          nodeId='first'
          inheritUpstream={true}
          inputs={{ standard: '${workflow.input.standard}' }}
          onInheritUpstreamChange={onInheritUpstreamChange}
          onInputsChange={onInputsChange}
        />
      </WorkflowEditorProvider>
    )

    await expect
      .element(screen.getByTestId('agent-input-summary'))
      .toHaveTextContent('当前输入：1 个指定输入')

    await screen.getByTestId('agent-input-preview-trigger').click()
    await expect
      .element(screen.getByTestId('agent-input-preview'))
      .toHaveTextContent('处理主题')
    await expect
      .element(screen.getByTestId('agent-input-preview'))
      .toHaveTextContent('引用不可用')
    await screen.getByTestId('agent-inherit-upstream-switch').click()
    expect(onInheritUpstreamChange).toHaveBeenCalledWith(false)
  })
})
