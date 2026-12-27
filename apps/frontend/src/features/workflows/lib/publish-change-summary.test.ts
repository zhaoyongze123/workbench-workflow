import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { describe, expect, it } from 'vitest'
import { summarizePublishChanges } from './publish-change-summary'

const canvas: EditorCanvasDocument = {
  nodes: [
    { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
    { id: 'agent_1', kind: 'agent', label: '处理', position: { x: 200, y: 0 } },
    { id: 'end_1', kind: 'end', label: '结束', position: { x: 400, y: 0 } },
  ],
  edges: [
    { id: 'e1', source: 'start_1', target: 'agent_1' },
    { id: 'e2', source: 'agent_1', target: 'end_1' },
  ],
}
const business: WorkbenchBusinessConfig = {
  nodes: {
    start_1: {
      kind: 'start',
      inputSchema: [{ name: 'text', type: 'string', required: true }],
    },
    agent_1: {
      kind: 'agent',
      agentCode: 'a',
      instruction: '处理',
      outputSchema: [],
    },
    end_1: { kind: 'end', outputs: [] },
  },
}

describe('summarizePublishChanges', () => {
  it('marks first publish without pretending there is a previous version', () => {
    const result = summarizePublishChanges({ canvas, business }, null)
    expect(result).toContain('首次发布，将创建第一个正式版本')
  })

  it('ignores layout movement and reports no change', () => {
    const moved = {
      ...canvas,
      nodes: canvas.nodes.map((node) => ({
        ...node,
        position: { x: 100, y: 100 },
      })),
    }
    const result = summarizePublishChanges(
      { canvas: moved, business },
      { canvas, business }
    )
    expect(result).toEqual(['与当前正式版本无变化'])
  })

  it('reports node, edge and start schema changes', () => {
    const changedCanvas: EditorCanvasDocument = {
      nodes: [
        ...canvas.nodes,
        {
          id: 'agent_2',
          kind: 'agent',
          label: '新增处理',
          position: { x: 300, y: 100 },
        },
      ],
      edges: [
        ...canvas.edges,
        { id: 'e3', source: 'agent_1', target: 'agent_2' },
      ],
    }
    const changedBusiness: WorkbenchBusinessConfig = {
      nodes: {
        ...business.nodes,
        start_1: { kind: 'start', inputSchema: [] },
        agent_2: {
          kind: 'agent',
          agentCode: 'b',
          instruction: '新处理',
          outputSchema: [],
        },
      },
    }
    const result = summarizePublishChanges(
      { canvas: changedCanvas, business: changedBusiness },
      { canvas, business }
    )
    expect(result).toContain('新增节点「新增处理」')
    expect(result).toContain('新增 1 条连线')
    expect(result).toContain('「开始」修改了开始输入字段')
  })
  it('区分标识变更、智能体配置与节点改名，不展示指令正文', () => {
    const next = structuredClone({ canvas, business })
    const start = next.business.nodes.start_1
    if (start.kind === 'start') start.businessIdentifierField = 'text'
    const agent = next.business.nodes.agent_1
    if (agent.kind === 'agent') agent.instruction = '只在编辑器查看正文'
    next.canvas.nodes[1].label = '审核'
    expect(summarizePublishChanges(next, { canvas, business })).toEqual([
      '「开始」修改了业务标识',
      '「处理」改名为「审核」',
      '「审核」修改了指令',
    ])
  })
})
