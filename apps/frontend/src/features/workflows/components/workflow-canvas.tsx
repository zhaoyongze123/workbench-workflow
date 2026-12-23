import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  useReactFlow,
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

function getSourceHandles(
  node: ReturnType<typeof useWorkflowEditorStore>['canvas']['nodes'][number],
  business: ReturnType<typeof useWorkflowEditorStore>['business']
): WorkflowFlowNodeData['sourceHandles'] {
  if (node.kind === 'condition') {
    const config = business.nodes[node.id]
    if (config?.kind !== 'condition') return undefined
    return config.branches.map((branch) => ({
      id: branch.id,
      label: branch.label,
      isDefault: branch.id === config.defaultBranchId,
    }))
  }
  if (node.kind === 'loop') {
    return [
      { id: 'body', label: '循环体' },
      { id: 'next', label: '退出' },
    ]
  }
  return undefined
}

function toFlowNodes(
  canvas: ReturnType<typeof useWorkflowEditorStore>['canvas'],
  business: ReturnType<typeof useWorkflowEditorStore>['business'],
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
      sourceHandles: getSourceHandles(node, business),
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
    business,
    selectedNodeIds,
    selectedEdgeIds,
    nodeRunStatuses,
    focusRequest,
    fitViewNonce,
    moveNode,
    connectNodes,
    setSelectionFromFlow,
    deleteNode,
    deleteEdge,
  } = useWorkflowEditorStore()
  const { fitView, setCenter, getZoom } = useReactFlow()
  const handledFocusNonce = useRef(0)
  const handledFitNonce = useRef(0)

  const selectedNodeIdsKey = selectedNodeIds.join(',')
  const selectedEdgeIdsKey = selectedEdgeIds.join(',')

  const [flowNodes, setFlowNodes] = useState<FlowNode[]>(() =>
    toFlowNodes(canvas, business, selectedNodeIds, nodeRunStatuses)
  )
  const [flowEdges, setFlowEdges] = useState<FlowEdge[]>(() => [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFlowNodes(
      toFlowNodes(canvas, business, selectedNodeIds, nodeRunStatuses)
    )
    // 依赖数组使用稳定 key，避免选择数组每次新引用导致无意义重绘
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, business, selectedNodeIdsKey, nodeRunStatuses])

  useEffect(() => {
    const selected = new Set(selectedEdgeIds)
    // eslint-disable-next-line react-hooks/set-state-in-effect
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
        const handleConnection = connection as {
          source: string | null
          target: string | null
          sourceHandle?: string | null
        }
        connectNodes(
          connection.source,
          connection.target,
          handleConnection.sourceHandle ?? undefined
        )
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

  // 定位节点：将画布平滑移动到目标节点中心
  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === handledFocusNonce.current) {
      return
    }
    const node = canvas.nodes.find((item) => item.id === focusRequest.nodeId)
    if (!node) return
    handledFocusNonce.current = focusRequest.nonce
    const zoom = Math.max(getZoom(), 1)
    void setCenter(node.position.x + 110, node.position.y + 45, {
      zoom,
      duration: 300,
    })
  }, [focusRequest, canvas.nodes, getZoom, setCenter])

  // 自动布局后等待节点位置同步到 React Flow，再适应视图
  useEffect(() => {
    if (fitViewNonce === 0 || fitViewNonce === handledFitNonce.current) return
    handledFitNonce.current = fitViewNonce
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.25, duration: 300, maxZoom: 1 })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [fitViewNonce, fitView])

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
