import { expect, test } from 'vitest'

const assert = {
  ok: (v: unknown, msg?: string) => expect(Boolean(v), msg).toBe(true),
  equal: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toBe(b),
}
import type { EditorCanvasDocument } from '@workbench-workflow/contracts'
import {
  DEFAULT_NODE_WIDTH,
  computeDagreLayout,
  computeLoopContainerBounds,
} from './dagre-layout'

test('computeDagreLayout orders linear workflow left-to-right without overlap', () => {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 400, y: 300 } },
      { id: 'agent_1', kind: 'agent', label: 'Agent A', position: { x: 50, y: 20 } },
      { id: 'agent_2', kind: 'agent', label: 'Agent B', position: { x: 50, y: 20 } },
      { id: 'end', kind: 'end', label: '结束', position: { x: 10, y: 10 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'agent_1' },
      { id: 'e2', source: 'agent_1', target: 'agent_2' },
      { id: 'e3', source: 'agent_2', target: 'end' },
    ],
  }

  const positions = computeDagreLayout(canvas)
  const start = positions.get('start')!
  const a1 = positions.get('agent_1')!
  const a2 = positions.get('agent_2')!
  const end = positions.get('end')!

  assert.ok(start.x < a1.x, 'start should be left of agent_1')
  assert.ok(a1.x + DEFAULT_NODE_WIDTH < a2.x, 'agent_1 should not overlap agent_2')
  assert.ok(a2.x + DEFAULT_NODE_WIDTH < end.x, 'agent_2 should not overlap end')
})

test('computeDagreLayout places parallel branches vertically separated in the same column', () => {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      { id: 'branch_a', kind: 'agent', label: '分支 A', position: { x: 0, y: 0 } },
      { id: 'branch_b', kind: 'agent', label: '分支 B', position: { x: 0, y: 0 } },
      { id: 'end', kind: 'end', label: '结束', position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'branch_a' },
      { id: 'e2', source: 'start', target: 'branch_b' },
      { id: 'e3', source: 'branch_a', target: 'end' },
      { id: 'e4', source: 'branch_b', target: 'end' },
    ],
  }

  const positions = computeDagreLayout(canvas)
  const a = positions.get('branch_a')!
  const b = positions.get('branch_b')!
  assert.equal(a.x, b.x)
  assert.ok(Math.abs(a.y - b.y) >= 100, 'parallel branches must be separated vertically')
})

test('computeDagreLayout encloses loop child nodes inside loop container bounds', () => {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      { id: 'loop_1', kind: 'loop', label: '循环处理', position: { x: 0, y: 0 } },
      {
        id: 'agent_in_loop',
        kind: 'agent',
        label: '循环内 Agent',
        parentId: 'loop_1',
        position: { x: 0, y: 0 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'loop_1' },
      { id: 'e2', source: 'loop_1', target: 'agent_in_loop', sourceHandle: 'body' },
      { id: 'e3', source: 'loop_1', target: 'end', sourceHandle: 'next' },
    ],
  }

  const positions = computeDagreLayout(canvas)
  const laidOutCanvas: EditorCanvasDocument = {
    ...canvas,
    nodes: canvas.nodes.map((node) => ({
      ...node,
      position: positions.get(node.id) ?? node.position,
    })),
  }
  const bounds = computeLoopContainerBounds(laidOutCanvas).get('loop_1')!
  const childPos = positions.get('agent_in_loop')!

  assert.ok(childPos.x >= bounds.x, 'child x must be inside loop bounds')
  assert.ok(childPos.y >= bounds.y, 'child y must be inside loop bounds')
  assert.ok(
    childPos.x + DEFAULT_NODE_WIDTH <= bounds.x + bounds.width,
    'child right edge must fit inside loop bounds'
  )
})
