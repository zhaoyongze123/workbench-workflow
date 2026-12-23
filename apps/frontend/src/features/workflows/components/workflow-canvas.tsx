import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeChangeset,
  type NodeTypes,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'
import { WorkflowNodeCard, type WorkflowFlowNodeData } from './workflow-node'

const nodeTypes: NodeTypes = {
  workflow: WorkflowNodeCard,
}

// React Flow 内部同步 effect 按引用比较这些配置，必须保持稳定引用，避免无限更新
const FIT_VIEW_OPTIONS = { padding: 0.25, maxZoom: 1 }
const PRO_OPTIONS = { hideAttribution: true }

function toFlowNodes(
  canvas: ReturnType<typeof useWorkflowEditorStore>['canvas'],
  selectedNodeIds: string[],
  nodeRunStatuses: ReturnType<typeof useWorkflowEditorStore>['nodeRunStatuses']
): FlowNode[] {
  const selected = new Set(selectedNodeIds)
  return canvas.nodes.map((node) => ({
    id: node.id,
    type: 'workflow',
    position: node.position,
    selected: selected.has(node.id),
    data: {
      label: node.label,
      kind: node.kind,
      status: nodeRunStatuses[node.id],
    } satisfies WorkflowFlowNodeData,
  }))
}

/**
 * 完整编辑器画布：受控于 Editor Store，支持节点拖动、选择、连线、点击选中边、
 * MiniMap/Controls 与运行状态回显；节点位置变更持久化到草稿历史。
 */
export function WorkflowCanvas() {
  const {
    canvas,
    selectedNodeIds,
    selectedEdgeIds,
    nodeRunStatuses,
    moveNode,
    connectNodes,
    setSelectionFromFlow,
    deleteNode,
    deleteEdge,
  } = useWorkflowEditorStore()

  const selectedNodeIdsKey = selectedNodeIds.join(',')
  const selectedEdgeIdsKey = selectedEdgeIds.join(',')

  const [flowNodes, setFlowNodes] = useState<FlowNode[]>(() =>
    toFlowNodes(canvas, selectedNodeIds, nodeRunStatuses)
  )
  const [flowEdges, setFlowEdges] = useState<FlowEdge[]>(() => [])

  useEffect(() => {
    setFlowNodes(toFlowNodes(canvas, selectedNodeIds, nodeRunStatuses))
    // 依赖数组使用稳定 key，避免选择数组每次新引用导致无意义重绘
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, selectedNodeIdsKey, nodeRunStatuses])

  useEffect(() => {
    const selected = new Set(selectedEdgeIds)
    setFlowEdges(
      canvas.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle,
        selected: selected.has(edge.id),
        deletable: true,
      }))
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas.edges, selectedEdgeIdsKey])

  const handleNodesChange: OnNodesChange = useCallback((changes: NodeChangeset) => {
    setFlowNodes((nodes) => changes.applyTo(nodes))
  }, [])

  const handleEdgesChange: OnEdgesChange = useCallback((changes) => {
    setFlowEdges((edges) => changes.applyTo(edges))
  }, [])

  const handleConnect = useCallback(
    (connection: { source: string | null; target: string | null }) => {
      if (connection.source && connection.target) {
        connectNodes(connection.source, connection.target)
      }
    },
    [connectNodes]
  )

  const handleEdgeClick = useCallback(
    (_: React.MouseEvent, edge: FlowEdge) => {
      setSelectionFromFlow([], [edge.id])
    },
    [setSelectionFromFlow]
  )

  const handleEdgesDelete = useCallback(
    (edges: FlowEdge[]) => {
      edges.forEach((edge) => deleteEdge(edge.id))
    },
    [deleteEdge]
  )

  const handleNodeDragStop: OnNodeDrag = useCallback(
    (_, node, draggedNodes) => {
      // 多选拖动时每个被拖动节点都保存最终位置
      for (const dragged of draggedNodes ?? [node]) {
        moveNode(dragged.id, {
          x: dragged.position.x,
          y: dragged.position.y,
        })
      }
    },
    [moveNode]
  )

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: FlowNode) => {
      setSelectionFromFlow([node.id], [])
    },
    [setSelectionFromFlow]
  )

  const handleNodesDelete = useCallback(
    (nodes: FlowNode[]) => {
      nodes.forEach((node) => deleteNode(node.id))
    },
    [deleteNode]
  )

  const handlePaneClick = useCallback(() => {
    setSelectionFromFlow([], [])
  }, [setSelectionFromFlow])

  const handleSelectionChange = useCallback(
    ({ nodes, edges }: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
      setSelectionFromFlow(
        nodes.map((node) => node.id),
        edges.map((edge) => edge.id)
      )
    },
    [setSelectionFromFlow]
  )

  const minimapNodeColor = useMemo(
    () => (node: FlowNode) => {
      const data = node.data as WorkflowFlowNodeData | undefined
      switch (data?.kind) {
        case 'start':
        case 'end':
          return '#94a3b8'
        case 'agent':
          return '#3b82f6'
        case 'human':
          return '#f97316'
        default:
          return '#a855f7'
      }
    },
    []
  )

  return (
    <div className='h-full w-full'>
      <ReactFlow
        edges={flowEdges}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.3}
        nodeTypes={nodeTypes}
        nodes={flowNodes}
        onConnect={handleConnect}
        onEdgeClick={handleEdgeClick}
        onEdgesChange={handleEdgesChange}
        onEdgesDelete={handleEdgesDelete}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={handleNodeClick}
        onNodesChange={handleNodesChange}
        onNodesDelete={handleNodesDelete}
        onPaneClick={handlePaneClick}
        onSelectionChange={handleSelectionChange}
        proOptions={PRO_OPTIONS}
        deleteKeyCode={null}
      >
        <Background />
        <Controls showInteractive={false} />
        <MiniMap
          className='!bg-background/80 !border-border rounded-md border'
          nodeColor={minimapNodeColor}
          pannable
          zoomable
        />
      </ReactFlow>
    </div>
  )
}
