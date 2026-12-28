import { describe, expect, it } from 'vitest'
import { agentInputSizeHint } from '@/features/agent-session/agent-input-size'
import { buildSkeletonDraft } from '../default-skeleton'
import { WORKFLOW_EXAMPLES } from '../examples'
import { previewAgentInput } from './agent-input-preview'
import { WORKFLOW_INPUT_PIN_KEY, resolveTokenFromPinned } from './data-pinning'
import { describeNodeTest } from './test-scope'
import { workflowSuggestion, failureSuggestion } from './workflow-guidance'

describe('节点输入与运行范围', () => {
  it('区分自动交接、指令与指定输入，关闭自动接收不丢失明确选择的字段', () => {
    const draft = buildSkeletonDraft()
    const samples = {
      [WORKFLOW_INPUT_PIN_KEY]: { topic: '节能' },
      agent_a: { score: 0, privateField: '内部备注' },
    }
    const labels = new Map([
      ['${workflow.input.topic}', '启动输入.主题'],
      ['${agent_a.output.score}', '初审.评分'],
    ])
    const config = draft.business.nodes.agent_b
    if (config.kind !== 'agent') throw new Error()
    config.instruction = '分析${workflow.input.topic}'
    config.inputs = { result: { scores: ['${agent_a.output.score}'] } }
    const preview = () => previewAgentInput(draft, 'agent_b', samples, labels)
    expect(preview()).toMatchObject({
      instruction: '分析节能',
      inputs: { result: { scores: [0] } },
      overlap: true,
      handoff: [{ label: 'Agent A', output: samples.agent_a }],
    })
    config.inheritUpstream = false
    expect(preview()).toMatchObject({
      handoff: [],
      overlap: false,
      inputs: { result: { scores: [0] } },
    })
    expect(JSON.stringify(preview())).not.toContain('内部备注')
    expect(
      resolveTokenFromPinned('${loop.output.loopIndex}', {})
    ).toMatchObject({ found: false })
  })

  it('汇聚只展示映射字段，缺少值时不填虚构结果', () => {
    const draft = buildSkeletonDraft()
    draft.canvas.nodes[1].kind = 'join'
    draft.business.nodes.agent_a = {
      kind: 'join',
      waitFor: 'all',
      outputMappings: [{ name: 'risk', value: '${branch.output.result}' }],
    }
    const preview = (samples: Record<string, Record<string, unknown>>) =>
      previewAgentInput(draft, 'agent_b', samples, new Map())
    expect(
      preview({ branch: { result: false, extra: 1 } }).handoff[0].output
    ).toEqual({ risk: false })
    expect(preview({}).handoff[0].output).toEqual({ risk: '[待运行 · risk]' })
  })

  it('检测上游调用，排除下游，并限制依赖完整结构的节点', () => {
    const { canvas } = buildSkeletonDraft()
    canvas.nodes[2].kind = 'human'
    expect(describeNodeTest(canvas, 'agent_b')).toMatchObject({
      callsAgent: true,
      disabled: false,
    })
    expect(describeNodeTest(canvas, 'agent_b').warning).toContain('Agent A')
    expect(describeNodeTest(canvas, 'agent_a').warning).not.toContain('Agent B')
    canvas.nodes[2].kind = 'join'
    expect(describeNodeTest(canvas, 'agent_b').disabled).toBe(true)
    canvas.edges = []
    expect(describeNodeTest(canvas, 'agent_a').disabled).toBe(true)
  })

  it('不截断分支内部任务，但允许试跑到汇聚之后', () => {
    const { canvas } = WORKFLOW_EXAMPLES.find(
      (item) => item.id === 'parallel-market-research'
    )!.document.workflow
    const agents = canvas.nodes.filter((node) => node.kind === 'agent')
    expect(describeNodeTest(canvas, agents[0].id).disabled).toBe(true)
    expect(
      describeNodeTest(canvas, agents[agents.length - 1].id).disabled
    ).toBe(false)
  })

  it('按 UTF-8 字节提醒大输入，仅对已知错误给出建议', () => {
    expect(agentInputSizeHint('简短', {}, {})).toBeNull()
    expect(agentInputSizeHint('大'.repeat(12000), {}, {})).toContain('32 KB')
    expect(workflowSuggestion('INVALID_VARIABLE_REFERENCE')).toContain('@')
    expect(failureSuggestion('Agent 输出不满足输出约定: 缺少报价')).toContain(
      '字段'
    )
    expect(failureSuggestion('未分类错误')).toBeUndefined()
  })
})
