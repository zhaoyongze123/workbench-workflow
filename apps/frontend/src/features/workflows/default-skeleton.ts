import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

/** 新建工作流的最小线性草稿骨架：开始 → Agent A → Agent B → 结束 */
export function buildSkeletonDraft(): {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
} {
  return {
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
        { id: 'agent_a', kind: 'agent', label: 'Agent A', position: { x: 260, y: 120 } },
        { id: 'agent_b', kind: 'agent', label: 'Agent B', position: { x: 520, y: 120 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 780, y: 120 } },
      ],
      edges: [
        { id: 'e_start_a', source: 'start', target: 'agent_a' },
        { id: 'e_a_b', source: 'agent_a', target: 'agent_b' },
        { id: 'e_b_end', source: 'agent_b', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [
            {
              name: 'topic',
              type: 'string',
              required: true,
              description: '需要处理的主题',
            },
          ],
        },
        agent_a: {
          kind: 'agent',
          agentCode: '',
          instruction: '',
          inputs: {},
          outputSchema: [],
        },
        agent_b: {
          kind: 'agent',
          agentCode: '',
          instruction: '',
          inputs: {},
          outputSchema: [],
        },
        end: { kind: 'end', outputs: [] },
      },
    },
  }
}
