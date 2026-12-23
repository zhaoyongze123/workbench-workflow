import '@xyflow/react/dist/style.css'
import { useEffect, useMemo, useState } from 'react'
import {
  Background,
  Controls,
  ReactFlow,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeChangeset,
} from '@xyflow/react'
import type {
  EditorCanvasDocument,
  WorkflowNodeKind,
} from '@workbench-workflow/contracts'

const NODE_KIND_LABELS: Record<WorkflowNodeKind, string> = {
  start: '开始',
  agent: 'Agent',
  condition: '条件',
  parallel: '并行',
  join: '汇聚',
  loop: '循环',
  supervisor: 'Supervisor',
  human: '人工',
  end: '结束',
}

interface WorkflowCanvasProps {
  canvas: EditorCanvasDocument
  selectedNodeId: string | null
  onSelectNode: (nodeId: string) => void
  onMoveNode: (nodeId: string, position: { x: number; y: number }) => void
}

function toFlowNodes(
  canvas: EditorCanvasDocument,
  selectedNodeId: string | null
): FlowNode[] {
  return canvas.nodes.map((node) => ({
    id: node.id,
    position: node.position,
    selected: node.id === selectedNodeId,
    data: { label: `${node.label} · ${NODE_KIND_LABELS[node.kind]}` },
  }))
}

function toFlowEdges(canvas: EditorCanvasDocument): FlowEdge[] {
  return canvas.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: edge.sourceHandle,
  }))
}

/**
 * 最小闭环画布：使用 @xyflow/react 渲染真实画布状态，
 * 节点身份来自契约层稳定节点 id，位置变更持久化到草稿。
 */
export function WorkflowCanvas({
  canvas,
  selectedNodeId,
  onSelectNode,
  onMoveNode,
}: WorkflowCanvasProps) {
  const [flowNodes, setFlowNodes] = useState<FlowNode[]>(() =>
    toFlowNodes(canvas, selectedNodeId)
  )

  useEffect(() => {
    setFlowNodes(toFlowNodes(canvas, selectedNodeId))
  }, [canvas, selectedNodeId])

  const flowEdges = useMemo(() => toFlowEdges(canvas), [canvas])

  const handleNodesChange = (changes: NodeChangeset) => {
    setFlowNodes((nodes) => changes.applyTo(nodes))
  }

  return (
    <div className='h-[360px] w-full overflow-hidden rounded-md border'>
      <ReactFlow
        edges={flowEdges}
        fitView
        nodes={flowNodes}
        nodesConnectable={false}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onNodeDragStop={(_, node) => {
          onMoveNode(node.id, { x: node.position.x, y: node.position.y })
        }}
        onNodesChange={handleNodesChange}
        proOptions={{ hideAttribution: true }}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}
