import { describe, expect, it } from 'vitest'
import type { EditorCanvasDocument, WorkbenchBusinessConfig } from '@workbench-workflow/contracts'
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
    start_1: { kind: 'start', inputSchema: [{ name: 'text', type: 'string', required: true }] },
    agent_1: { kind: 'agent', agentCode: 'a', instruction: '处理', outputSchema: [] },
    end_1: { kind: 'end', outputs: [] },
  },
}

describe('summarizePublishChanges', () => {
  it('marks first publish without pretending there is a previous version', () => {
    const result = summarizePublishChanges({ canvas, business }, null)
    expect(result.firstPublish).toBe(true)
    expect(result.majorChanges).toContain('首次发布，将创建第一个正式版本')
  })

  it('ignores layout movement and reports no change', () => {
    const moved = { ...canvas, nodes: canvas.nodes.map((node) => ({ ...node, position: { x: 100, y: 100 } })) }
    const result = summarizePublishChanges({ canvas: moved, business }, { canvas, business })
    expect(result.unchanged).toBe(true)
    expect(result.majorChanges).toEqual(['与当前正式版本无变化'])
  })

  it('reports node, edge and start schema changes', () => {
    const changedCanvas: EditorCanvasDocument = {
      nodes: [...canvas.nodes, { id: 'agent_2', kind: 'agent', label: '新增处理', position: { x: 300, y: 100 } }],
      edges: [...canvas.edges, { id: 'e3', source: 'agent_1', target: 'agent_2' }],
    }
    const changedBusiness: WorkbenchBusinessConfig = {
      nodes: { ...business.nodes, start_1: { kind: 'start', inputSchema: [] }, agent_2: { kind: 'agent', agentCode: 'b', instruction: '新处理', outputSchema: [] } },
    }
    const result = summarizePublishChanges({ canvas: changedCanvas, business: changedBusiness }, { canvas, business })
    expect(result.nodes.added).toEqual(['新增处理'])
    expect(result.edges.added).toEqual(['agent_1 → agent_2'])
    expect(result.majorChanges).toContain('「开始」修改了开始输入字段')
  })
})
