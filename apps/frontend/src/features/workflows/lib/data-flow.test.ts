import { expect, test } from 'vitest'

const assert = {
  equal: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toBe(b),
  deepEqual: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toEqual(b),
}
import {
  computeVariableVisibility,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import {
  computeNodeDataFlowSummary,
  findPairedJoinForParallel,
  findPairedParallelForJoin,
} from './data-flow'

test('computeNodeDataFlowSummary tracks upstream sources, downstream consumers, and invalid refs', () => {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      { id: 'agent_1', kind: 'agent', label: '调研', position: { x: 260, y: 0 } },
      { id: 'agent_2', kind: 'agent', label: '撰写', position: { x: 520, y: 0 } },
      { id: 'end_1', kind: 'end', label: '结束', position: { x: 780, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start_1', target: 'agent_1' },
      { id: 'e2', source: 'agent_1', target: 'agent_2' },
      { id: 'e3', source: 'agent_2', target: 'end_1' },
    ],
  }
  const business: WorkbenchBusinessConfig = {
    nodes: {
      start_1: {
        kind: 'start',
        inputSchema: [{ name: 'topic', type: 'string', required: true }],
      },
      agent_1: {
        kind: 'agent',
        agentCode: 'research-agent',
        instruction: '调研 ${workflow.input.topic}',
        outputSchema: [{ name: 'brief', type: 'string', required: true }],
      },
      agent_2: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction: '依据 ${agent_1.output.brief} 和 ${missing.output.foo} 撰写',
        outputSchema: [{ name: 'article', type: 'string', required: true }],
      },
      end_1: {
        kind: 'end',
        outputs: [{ name: 'final', value: '${agent_2.output.article}' }],
      },
    },
  }
  const visibility = computeVariableVisibility(canvas, business)

  const agent1Flow = computeNodeDataFlowSummary('agent_1', canvas, business, visibility)
  assert.equal(agent1Flow.upstreamSources.length, 1)
  assert.equal(agent1Flow.upstreamSources[0].label, '启动输入')
  assert.equal(agent1Flow.downstreamConsumers.length, 1)
  assert.equal(agent1Flow.downstreamConsumers[0].nodeId, 'agent_2')
  assert.deepEqual(agent1Flow.downstreamConsumers[0].fields, ['brief'])
  assert.equal(agent1Flow.invalidReferences.length, 0)

  const agent2Flow = computeNodeDataFlowSummary('agent_2', canvas, business, visibility)
  assert.equal(agent2Flow.upstreamSources.length, 2)
  assert.deepEqual(agent2Flow.invalidReferences, ['${missing.output.foo}'])
  assert.equal(agent2Flow.downstreamConsumers.length, 1)
  assert.equal(agent2Flow.downstreamConsumers[0].nodeId, 'end_1')
})

test('findPairedJoinForParallel and findPairedParallelForJoin resolve paired parallel structures', () => {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      { id: 'parallel_1', kind: 'parallel', label: '并行', position: { x: 200, y: 0 } },
      { id: 'agent_a', kind: 'agent', label: '分支A', position: { x: 400, y: -60 } },
      { id: 'agent_b', kind: 'agent', label: '分支B', position: { x: 400, y: 60 } },
      { id: 'join_1', kind: 'join', label: '汇合', position: { x: 600, y: 0 } },
      { id: 'end_1', kind: 'end', label: '结束', position: { x: 800, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start_1', target: 'parallel_1' },
      { id: 'e2', source: 'parallel_1', target: 'agent_a' },
      { id: 'e3', source: 'parallel_1', target: 'agent_b' },
      { id: 'e4', source: 'agent_a', target: 'join_1' },
      { id: 'e5', source: 'agent_b', target: 'join_1' },
      { id: 'e6', source: 'join_1', target: 'end_1' },
    ],
  }

  assert.equal(findPairedJoinForParallel('parallel_1', canvas), 'join_1')
  assert.equal(findPairedParallelForJoin('join_1', canvas), 'parallel_1')
})
