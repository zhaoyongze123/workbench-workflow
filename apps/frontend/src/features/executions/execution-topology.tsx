import '@xyflow/react/dist/style.css'
import { useMemo } from 'react'
import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeTypes,
} from '@xyflow/react'
import type { EditorCanvasDocument } from '@workbench-workflow/contracts'
import type { RunView } from '@/features/workflows/api/workflows-api'
import {
  WorkflowNodeCard,
  type WorkflowFlowNodeData,
} from '@/features/workflows/components/workflow-node'
import { normalizeBaseNodeId } from './execution-failure'
import type { NodeRunStatus } from '@/features/workflows/store/workflow-editor-store'

const nodeTypes: NodeTypes = {
  workflow: WorkflowNodeCard,
}

const FIT_VIEW_OPTIONS = { padding: 0.25, maxZoom: 0.9 }
const PRO_OPTIONS = { hideAttribution: true }

function resolveNodeStatuses(run: RunView): Record<string, NodeRunStatus> {
  const statuses: Record<string, NodeRunStatus> = {}
  const priority: Record<NodeRunStatus, number> = {
    pending: 0,
    success: 1,
    running: 2,
    error: 3,
  }
  for (const task of run.tasks) {
    if (!task.referenceTaskName) continue
    const nodeId = normalizeBaseNodeId(task.referenceTaskName, run.definitionSnapshot?.canvas)
    let next: NodeRunStatus = 'pending'
    if (task.status === 'COMPLETED') next = 'success'
    else if (
      task.status === 'FAILED' ||
      task.status === 'FAILED_WITH_TERMINAL_ERROR' ||
      task.status === 'TIMED_OUT' ||
      task.status === 'TERMINATED'
    ) {
      next = 'error'
    } else if (task.status === 'IN_PROGRESS') {
      next = 'running'
    }
    const existing = statuses[nodeId]
    if (!existing || priority[next] >= priority[existing]) {
      statuses[nodeId] = next
    }
  }
  return statuses
}

interface ExecutionTopologyProps {
  canvas: EditorCanvasDocument
  run: RunView
  selectedNodeId?: string | null
  onSelectNode?: (nodeId: string) => void
}

function ExecutionTopologyInner({
  canvas,
  run,
  selectedNodeId,
  onSelectNode,
}: ExecutionTopologyProps) {
  const { nodes, edges } = useMemo(() => {
    const taskStatuses = resolveNodeStatuses(run)
    const flowNodes: FlowNode[] = canvas.nodes.map((node) => {
      let status: NodeRunStatus | undefined = taskStatuses[node.id]
      if (node.kind === 'start') {
        status = 'success'
      } else if (node.kind === 'end') {
        status =
          run.status === 'COMPLETED'
            ? 'success'
            : ['FAILED', 'TERMINATED', 'TIMED_OUT'].includes(run.status)
              ? 'error'
              : 'pending'
      }
      const statusSummary =
        status === 'success'
          ? '已完成'
          : status === 'running'
            ? '执行中'
            : status === 'error'
              ? '执行异常'
              : '待执行'

      return {
        id: node.id,
        type: 'workflow',
        position: node.position,
        selected: selectedNodeId === node.id,
        data: {
          label: node.label,
          kind: node.kind,
          summary: statusSummary,
          status,
        } satisfies WorkflowFlowNodeData,
      }
    })

    const flowEdges: FlowEdge[] = canvas.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle,
      animated: taskStatuses[edge.target] === 'running',
    }))

    return { nodes: flowNodes, edges: flowEdges }
  }, [canvas, run, selectedNodeId])

  return (
    <div className='overflow-hidden rounded-lg border bg-muted/20'>
      <div className='flex flex-wrap items-center justify-between gap-2 border-b bg-background/70 px-3 py-2 text-xs'>
        <span className='font-medium'>执行拓扑视图</span>
        <div className='flex items-center gap-3 text-[11px] text-muted-foreground'>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-full bg-emerald-500' />
            已完成
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-full bg-blue-500' />
            执行中
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-full bg-slate-400' />
            待执行
          </span>
          <span className='inline-flex items-center gap-1'>
            <span className='size-2 rounded-full bg-red-500' />
            失败
          </span>
        </div>
      </div>
      <div className='h-56 w-full'>
        <ReactFlow
          edges={edges}
          elementsSelectable={Boolean(onSelectNode)}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={0.25}
          nodeTypes={nodeTypes}
          nodes={nodes}
          nodesConnectable={false}
          nodesDraggable={false}
          onNodeClick={(_, node) => {
            if (onSelectNode && node.data?.kind !== 'start' && node.data?.kind !== 'end') {
              onSelectNode(node.id)
            }
          }}
          panOnDrag
          proOptions={PRO_OPTIONS}
          zoomOnScroll
        >
          <Background />
        </ReactFlow>
      </div>
    </div>
  )
}

/** 运行详情只读拓扑视图：展示流程节点实时状态，点击节点可跳转查看对应步骤输入输出 */
export function ExecutionTopology(props: ExecutionTopologyProps) {
  return (
    <ReactFlowProvider>
      <ExecutionTopologyInner {...props} />
    </ReactFlowProvider>
  )
}
