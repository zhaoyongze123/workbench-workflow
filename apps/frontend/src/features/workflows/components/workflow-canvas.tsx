import '@xyflow/react/dist/style.css'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Edge as FlowEdge,
  type EdgeTypes,
  type Node as FlowNode,
  type NodeChangeset,
  type NodeTypes,
  type OnConnectEnd,
  type OnConnectStart,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react'
import {
  Crosshair,
  LayoutGrid,
  PlayCircle,
  Plus,
  Redo2,
  Square,
  Undo2,
} from 'lucide-react'
import {
  AnimatedCopyIcon,
  AnimatedIconTrigger,
  AnimatedPlusIcon,
  AnimatedTrashIcon,
} from '@/components/animate-icons'
import { toast } from 'sonner'
import type {
  WorkflowNodeKind,
  WorkflowValidationIssue,
} from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import {
  ButtonGroup,
  ButtonGroupSeparator,
} from '@/components/ui/button-group'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Kbd } from '@/components/ui/kbd'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useAgentsQuery } from '@/features/operations/queries'
import type { WorkbenchAgentSummary } from '../api/workflows-api'
import { computeLoopContainerBounds } from '../lib/dagre-layout'
import { WORKFLOW_INPUT_PIN_KEY } from '../lib/data-pinning'
import {
  useWorkflowEditorStore,
  type PinnedSamplesMap,
} from '../store/workflow-editor-store'
import { WORKFLOW_NODE_DRAG_MIME } from './node-palette'
import {
  INSERTABLE_AGENT_OPTIONS,
  INSERTABLE_CONTROL_OPTIONS,
  WorkflowEdge,
} from './workflow-edge'
import { WorkflowNodeCard, type WorkflowFlowNodeData } from './workflow-node'

const nodeTypes: NodeTypes = {
  workflow: WorkflowNodeCard,
}

const edgeTypes: EdgeTypes = {
  workflow: WorkflowEdge,
}

// React Flow 内部同步 effect 按引用比较这些配置，必须保持稳定引用，避免无限更新
const FIT_VIEW_OPTIONS = { padding: 0.25, maxZoom: 1 }
const PRO_OPTIONS = { hideAttribution: true }

interface QuickAddMenuState {
  screenX: number
  screenY: number
  flowX: number
  flowY: number
  sourceNodeId: string
  sourceHandle?: string
}

function getSourceHandles(
  node: ReturnType<typeof useWorkflowEditorStore>['canvas']['nodes'][number],
  business: ReturnType<typeof useWorkflowEditorStore>['business'],
  connectedHandleKeys: Set<string>
): WorkflowFlowNodeData['sourceHandles'] {
  if (node.kind === 'condition') {
    const config = business.nodes[node.id]
    if (config?.kind !== 'condition') return undefined
    return config.branches.map((branch) => ({
      id: branch.id,
      label: branch.label,
      isDefault: branch.id === config.defaultBranchId,
      connected: connectedHandleKeys.has(`${node.id}::${branch.id}`),
    }))
  }
  if (node.kind === 'loop') {
    return [
      {
        id: 'body',
        label: '循环体',
        connected: connectedHandleKeys.has(`${node.id}::body`),
      },
      {
        id: 'next',
        label: '退出',
        connected: connectedHandleKeys.has(`${node.id}::next`),
      },
    ]
  }
  return undefined
}

interface EdgeTopologyIndex {
  outgoingCountByNode: Map<string, number>
  incomingCountByNode: Map<string, number>
  connectedHandleKeys: Set<string>
}

function buildEdgeTopologyIndex(
  edges: ReturnType<typeof useWorkflowEditorStore>['canvas']['edges']
): EdgeTopologyIndex {
  const outgoingCountByNode = new Map<string, number>()
  const incomingCountByNode = new Map<string, number>()
  const connectedHandleKeys = new Set<string>()
  for (const edge of edges) {
    outgoingCountByNode.set(
      edge.source,
      (outgoingCountByNode.get(edge.source) ?? 0) + 1
    )
    incomingCountByNode.set(
      edge.target,
      (incomingCountByNode.get(edge.target) ?? 0) + 1
    )
    if (edge.sourceHandle) {
      connectedHandleKeys.add(`${edge.source}::${edge.sourceHandle}`)
    }
  }
  return { outgoingCountByNode, incomingCountByNode, connectedHandleKeys }
}

function getNodeBusinessSummary(
  node: ReturnType<typeof useWorkflowEditorStore>['canvas']['nodes'][number],
  edgeIndex: EdgeTopologyIndex,
  business: ReturnType<typeof useWorkflowEditorStore>['business'],
  agentMap: Map<string, WorkbenchAgentSummary>,
  errors: string[]
): { summary: string; needsConfig: boolean } {
  const config = business.nodes[node.id]
  if (!config) {
    return { summary: '缺少节点配置', needsConfig: true }
  }
  const hasErrors = errors.length > 0
  switch (config.kind) {
    case 'start':
      return {
        summary:
          config.inputSchema.length > 0
            ? `${config.inputSchema.length} 个输入字段`
            : '流程入口',
        needsConfig: hasErrors,
      }
    case 'end':
      return {
        summary:
          config.outputs.length > 0
            ? `${config.outputs.length} 个最终结果`
            : '流程终点',
        needsConfig: hasErrors,
      }
    case 'agent': {
      const hasAgent = config.agentCode.trim().length > 0
      const hasInstruction = config.instruction.trim().length > 0
      if (!hasAgent && !hasInstruction) {
        return { summary: '待选智能体与指令', needsConfig: true }
      }
      if (!hasAgent) {
        return { summary: '待选择智能体', needsConfig: true }
      }
      if (!hasInstruction) {
        return { summary: '待填写任务指令', needsConfig: true }
      }
      const catalogAgent = agentMap.get(config.agentCode)
      const name = catalogAgent ? catalogAgent.name : config.agentCode
      const outCount = config.outputSchema?.length ?? 0
      return {
        summary: outCount > 0 ? `${name} · ${outCount} 个输出` : name,
        needsConfig: hasErrors,
      }
    }
    case 'human': {
      const hasTitle = config.title.trim().length > 0
      const validRoles = config.assigneeRoles.filter((r) => r.trim().length > 0)
      const validUsers = (config.assigneeUsers ?? []).filter(
        (u) => u.trim().length > 0
      )
      const assigneeCount = validRoles.length + validUsers.length
      if (!hasTitle || assigneeCount === 0) {
        return { summary: '待配置待办标题与处理人', needsConfig: true }
      }
      const modeLabel =
        config.mode === 'input'
          ? '信息补充'
          : config.mode === 'action'
            ? '人工处理'
            : '审批确认'
      return {
        summary: `${modeLabel} · ${config.title}`,
        needsConfig: hasErrors,
      }
    }
    case 'condition': {
      const connectedCount = config.branches.filter((branch) =>
        edgeIndex.connectedHandleKeys.has(`${node.id}::${branch.id}`)
      ).length
      return {
        summary: `${config.branches.length} 条路径 · 已连 ${connectedCount} 条`,
        needsConfig: hasErrors,
      }
    }
    case 'parallel': {
      const branchCount = edgeIndex.outgoingCountByNode.get(node.id) ?? 0
      return {
        summary:
          branchCount > 0
            ? `并行执行 ${branchCount} 条分支`
            : '待连接至少 2 条分支',
        needsConfig: hasErrors,
      }
    }
    case 'join': {
      const incomingCount = edgeIndex.incomingCountByNode.get(node.id) ?? 0
      const mappedCount = config.outputMappings?.length ?? 0
      const base =
        incomingCount > 0
          ? `等待全部 ${incomingCount} 条分支`
          : '等待全部分支完成'
      return {
        summary: mappedCount > 0 ? `${base} · 汇总 ${mappedCount} 项` : base,
        needsConfig: hasErrors,
      }
    }
    case 'loop': {
      const varCount = config.variables?.length ?? 0
      const outCount = config.outputMappings?.length ?? 0
      const extras: string[] = [`上限 ${config.maxIterations} 轮`]
      if (varCount > 0) extras.push(`${varCount} 个跨轮变量`)
      if (outCount > 0) extras.push(`${outCount} 项输出`)
      return {
        summary:
          config.mode === 'collection'
            ? `遍历列表 · ${extras.join(' · ')}`
            : `条件迭代 · ${extras.join(' · ')}`,
        needsConfig: hasErrors,
      }
    }
    case 'supervisor': {
      const missingGoal = !config.goal.trim()
      const validAgents = config.allowedAgents.filter((a) => a.trim().length > 0)
      if (missingGoal || validAgents.length === 0) {
        return { summary: '待配置协调目标与智能体', needsConfig: true }
      }
      return {
        summary: `调遣 ${validAgents.length} 个智能体 · 上限 ${config.maxSteps} 步`,
        needsConfig: hasErrors,
      }
    }
  }
}

function sameStringArray(a?: string[], b?: string[]): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sameSourceHandles(
  a?: WorkflowFlowNodeData['sourceHandles'],
  b?: WorkflowFlowNodeData['sourceHandles']
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].label !== b[i].label ||
      a[i].isDefault !== b[i].isDefault ||
      a[i].connected !== b[i].connected
    ) {
      return false
    }
  }
  return true
}

function sameNodeData(
  a: WorkflowFlowNodeData,
  b: WorkflowFlowNodeData
): boolean {
  return (
    a.label === b.label &&
    a.kind === b.kind &&
    a.summary === b.summary &&
    a.needsConfig === b.needsConfig &&
    a.hasPinnedSample === b.hasPinnedSample &&
    a.status === b.status &&
    a.loopBox?.width === b.loopBox?.width &&
    a.loopBox?.height === b.loopBox?.height &&
    a.loopBox?.childCount === b.loopBox?.childCount &&
    sameStringArray(a.validationErrors, b.validationErrors) &&
    sameStringArray(a.validationWarnings, b.validationWarnings) &&
    sameSourceHandles(a.sourceHandles, b.sourceHandles)
  )
}

function toFlowNodes(
  canvas: ReturnType<typeof useWorkflowEditorStore>['canvas'],
  business: ReturnType<typeof useWorkflowEditorStore>['business'],
  selectedNodeIds: string[],
  nodeRunStatuses: ReturnType<typeof useWorkflowEditorStore>['nodeRunStatuses'],
  pinnedSamples: PinnedSamplesMap,
  agentMap: Map<string, WorkbenchAgentSummary>,
  validationIssues: WorkflowValidationIssue[],
  prevNodes?: FlowNode[]
): FlowNode[] {
  const prevById = prevNodes
    ? new Map(prevNodes.map((item) => [item.id, item]))
    : null
  const selected = new Set(selectedNodeIds)
  const loopBounds = computeLoopContainerBounds(canvas)
  const childCountByLoop = new Map<string, number>()
  for (const node of canvas.nodes) {
    if (node.parentId) {
      childCountByLoop.set(
        node.parentId,
        (childCountByLoop.get(node.parentId) ?? 0) + 1
      )
    }
  }

  const edgeIndex = buildEdgeTopologyIndex(canvas.edges)

  const errorsByNode = new Map<string, string[]>()
  const warningsByNode = new Map<string, string[]>()
  for (const issue of validationIssues) {
    if (!issue.nodeId) continue
    const target = issue.severity === 'error' ? errorsByNode : warningsByNode
    const list = target.get(issue.nodeId) ?? []
    list.push(issue.message)
    target.set(issue.nodeId, list)
  }

  // Loop 容器放前面且使用较低 zIndex，保证子节点始终浮在子画布容器上方可点击
  const ordered = [
    ...canvas.nodes.filter((n) => n.kind === 'loop'),
    ...canvas.nodes.filter((n) => n.kind !== 'loop'),
  ]

  return ordered.map((node) => {
    const validationErrors = errorsByNode.get(node.id) ?? []
    const validationWarnings = warningsByNode.get(node.id) ?? []
    const { summary, needsConfig } = getNodeBusinessSummary(
      node,
      edgeIndex,
      business,
      agentMap,
      validationErrors
    )
    const bounds = node.kind === 'loop' ? loopBounds.get(node.id) : undefined
    const hasPinnedSample =
      node.kind === 'start'
        ? Boolean(pinnedSamples[WORKFLOW_INPUT_PIN_KEY])
        : Boolean(pinnedSamples[node.id])

    const position = bounds ? { x: bounds.x, y: bounds.y } : node.position
    const isSelected = selected.has(node.id)
    const zIndex = node.kind === 'loop' ? -1 : 10
    const nextData: WorkflowFlowNodeData = {
      label: node.label,
      kind: node.kind,
      summary,
      needsConfig,
      validationErrors,
      validationWarnings,
      hasPinnedSample,
      status: nodeRunStatuses[node.id],
      sourceHandles: getSourceHandles(
        node,
        business,
        edgeIndex.connectedHandleKeys
      ),
      ...(bounds
        ? {
            loopBox: {
              width: bounds.width,
              height: bounds.height,
              childCount: childCountByLoop.get(node.id) ?? 0,
            },
          }
        : {}),
    }

    const prev = prevById?.get(node.id)
    if (
      prev &&
      prev.position.x === position.x &&
      prev.position.y === position.y &&
      Boolean(prev.selected) === isSelected &&
      prev.zIndex === zIndex &&
      sameNodeData(prev.data as WorkflowFlowNodeData, nextData)
    ) {
      return prev
    }

    return {
      id: node.id,
      type: 'workflow',
      position,
      selected: isSelected,
      zIndex,
      data: nextData,
    }
  })
}

/**
 * 完整编辑器画布：支持拖拽添加、连线拖出空白处快捷添加节点、连线中点「+」插入节点、
 * 循环可视化子画布容器、Dagre 自动规整排版与实时状态回显。
 */
export function WorkflowCanvas({ nodeId }: { nodeId?: string }) {
  const {
    canvas,
    business,
    selectedNodeIds,
    selectedEdgeIds,
    nodeRunStatuses,
    pinnedSamples,
    liveValidation,
    focusNode,
    focusRequest,
    fitViewNonce,
    canUndo,
    canRedo,
    undo,
    redo,
    addNode,
    addNodeAndConnect,
    moveNodes,
    connectNodes,
    setSelectionFromFlow,
    deleteNode,
    deleteEdge,
    deleteSelected,
    duplicateSelected,
    autoLayout,
  } = useWorkflowEditorStore()
  const agentsQuery = useAgentsQuery()
  const agentMap = useMemo(
    () =>
      new Map((agentsQuery.data ?? []).map((agent) => [agent.code, agent])),
    [agentsQuery.data]
  )
  const { fitView, setCenter, getZoom, screenToFlowPosition } = useReactFlow()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const handledFocusNonce = useRef(0)
  const handledFitNonce = useRef(0)
  const connectingSourceRef = useRef<{
    nodeId: string
    handleId?: string
  } | null>(null)
  const [quickAddMenu, setQuickAddMenu] = useState<QuickAddMenuState | null>(
    null
  )
  const [addPopoverOpen, setAddPopoverOpen] = useState(false)

  const selectedNodeIdsKey = selectedNodeIds.join(',')
  const selectedEdgeIdsKey = selectedEdgeIds.join(',')

  const [flowNodes, setFlowNodes] = useState<FlowNode[]>(() =>
    toFlowNodes(
      canvas,
      business,
      selectedNodeIds,
      nodeRunStatuses,
      pinnedSamples,
      agentMap,
      liveValidation.issues
    )
  )
  const [flowEdges, setFlowEdges] = useState<FlowEdge[]>(() => [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFlowNodes((prevNodes) =>
      toFlowNodes(
        canvas,
        business,
        selectedNodeIds,
        nodeRunStatuses,
        pinnedSamples,
        agentMap,
        liveValidation.issues,
        prevNodes
      )
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canvas,
    business,
    selectedNodeIdsKey,
    nodeRunStatuses,
    pinnedSamples,
    agentMap,
    liveValidation,
  ])

  useEffect(() => {
    const selected = new Set(selectedEdgeIds)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFlowEdges((prevEdges) => {
      const prevById = new Map(prevEdges.map((item) => [item.id, item]))
      return canvas.edges.map((edge) => {
        const isSelected = selected.has(edge.id)
        const prev = prevById.get(edge.id)
        if (
          prev &&
          prev.source === edge.source &&
          prev.target === edge.target &&
          prev.sourceHandle === edge.sourceHandle &&
          Boolean(prev.selected) === isSelected
        ) {
          return prev
        }
        return {
          id: edge.id,
          type: 'workflow',
          source: edge.source,
          target: edge.target,
          sourceHandle: edge.sourceHandle,
          selected: isSelected,
          deletable: true,
        }
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas.edges, selectedEdgeIdsKey])

  const handleNodesChange: OnNodesChange = useCallback(
    (changes: NodeChangeset) => {
      setFlowNodes((nodes) => changes.applyTo(nodes))
    },
    []
  )

  const handleEdgesChange: OnEdgesChange = useCallback((changes) => {
    setFlowEdges((edges) => changes.applyTo(edges))
  }, [])

  const handleConnect = useCallback(
    (connection: { source: string | null; target: string | null }) => {
      connectingSourceRef.current = null
      setQuickAddMenu(null)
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

  const handleConnectStart: OnConnectStart = useCallback((_, params) => {
    setQuickAddMenu(null)
    if (params.handleType === 'source' && params.nodeId) {
      connectingSourceRef.current = {
        nodeId: params.nodeId,
        handleId:
          params.handleId && params.handleId !== 'source'
            ? params.handleId
            : undefined,
      }
    } else {
      connectingSourceRef.current = null
    }
  }, [])

  const handleConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      const origin = connectingSourceRef.current
      connectingSourceRef.current = null
      if (!origin || connectionState?.isValid) return

      const target = event.target as HTMLElement | null
      if (!target || !target.closest('.react-flow__pane')) return

      const point =
        'changedTouches' in event && event.changedTouches.length > 0
          ? event.changedTouches[0]
          : (event as MouseEvent)

      const wrapperRect = wrapperRef.current?.getBoundingClientRect()
      const flowPosition = screenToFlowPosition({
        x: point.clientX,
        y: point.clientY,
      })

      const rawX = wrapperRect ? point.clientX - wrapperRect.left : point.clientX
      const rawY = wrapperRect ? point.clientY - wrapperRect.top : point.clientY
      const clampedX = wrapperRect
        ? Math.min(Math.max(12, rawX), Math.max(12, wrapperRect.width - 248))
        : rawX
      const clampedY = wrapperRect
        ? Math.min(Math.max(12, rawY), Math.max(12, wrapperRect.height - 320))
        : rawY

      setQuickAddMenu({
        screenX: clampedX,
        screenY: clampedY,
        flowX: flowPosition.x,
        flowY: flowPosition.y - 32,
        sourceNodeId: origin.nodeId,
        sourceHandle: origin.handleId,
      })
    },
    [screenToFlowPosition]
  )

  const handleEdgeClick = useCallback(
    (_: React.MouseEvent, edge: FlowEdge) => {
      setQuickAddMenu(null)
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
      const moved = (draggedNodes ?? [node]).map((dragged) => ({
        id: dragged.id,
        position: {
          x: Math.round(dragged.position.x),
          y: Math.round(dragged.position.y),
        },
      }))
      moveNodes(moved)
    },
    [moveNodes]
  )

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: FlowNode) => {
      setQuickAddMenu(null)
      setSelectionFromFlow([node.id], [])
    },
    [setSelectionFromFlow]
  )

  const handleNodesDelete = useCallback(
    (nodes: FlowNode[]) => {
      const removable = nodes.filter((node) => {
        const data = node.data as WorkflowFlowNodeData | undefined
        return data?.kind !== 'start' && data?.kind !== 'end'
      })
      if (removable.length === 0) return
      removable.forEach((node) => deleteNode(node.id))
      toast(
        removable.length === 1
          ? `已删除「${(removable[0].data as WorkflowFlowNodeData | undefined)?.label ?? '节点'}」`
          : `已删除 ${removable.length} 个节点`,
        {
          action: {
            label: '撤销',
            onClick: () => undo(),
          },
        }
      )
    },
    [deleteNode, undo]
  )

  const handlePaneClick = useCallback(() => {
    setQuickAddMenu(null)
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

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(WORKFLOW_NODE_DRAG_MIME)) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }
  }, [])

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const kind = event.dataTransfer.getData(
        WORKFLOW_NODE_DRAG_MIME
      ) as WorkflowNodeKind
      if (!kind) return
      event.preventDefault()
      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      })
      addNode(kind, { x: position.x - 120, y: position.y - 28 })
    },
    [addNode, screenToFlowPosition]
  )

  // 从详情跳入时要等 React Flow 完成初始选区同步，否则空选区会覆盖要定位的节点。
  const initialized = useNodesInitialized()
  const handledNodeIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!initialized || !nodeId || handledNodeIdRef.current === nodeId) return
    handledNodeIdRef.current = nodeId
    if (!canvas.nodes.some((node) => node.id === nodeId)) {
      toast.error(`当前草稿已找不到该节点，请检查版本变化`)
      return
    }
    focusNode(nodeId)
  }, [initialized, nodeId, canvas.nodes, focusNode])

  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === handledFocusNonce.current) {
      return
    }
    const node = canvas.nodes.find((item) => item.id === focusRequest.nodeId)
    if (!node) return
    handledFocusNonce.current = focusRequest.nonce
    const zoom = Math.max(getZoom(), 1)
    void setCenter(node.position.x + 120, node.position.y + 45, {
      zoom,
      duration: 300,
    })
  }, [focusRequest, canvas.nodes, getZoom, setCenter])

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
      if (data?.status === 'success') return '#10b981'
      if (data?.status === 'error') return '#ef4444'
      if (data?.kind === 'loop') return '#a1a1aa'
      return '#52525b'
    },
    []
  )

  const handleAddNodeAtCenter = useCallback(
    (kind: WorkflowNodeKind) => {
      const rect = wrapperRef.current?.getBoundingClientRect()
      let position = { x: 220, y: 160 }
      if (rect) {
        position = screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        })
      }
      position = { x: position.x - 120, y: position.y - 28 }
      let attempts = 0
      while (
        attempts < 16 &&
        canvas.nodes.some(
          (node) =>
            Math.abs(node.position.x - position.x) < 24 &&
            Math.abs(node.position.y - position.y) < 24
        )
      ) {
        position = { x: position.x + 28, y: position.y + 28 }
        attempts += 1
      }
      addNode(kind, position)
      setAddPopoverOpen(false)
    },
    [addNode, canvas.nodes, screenToFlowPosition]
  )

  const hasStartNode = canvas.nodes.some((n) => n.kind === 'start')
  const hasEndNode = canvas.nodes.some((n) => n.kind === 'end')
  const selectionCount = selectedNodeIds.length + selectedEdgeIds.length
  const canDuplicate =
    selectedNodeIds.length > 0 &&
    selectedNodeIds.some((id) => {
      const node = canvas.nodes.find((item) => item.id === id)
      return node && node.kind !== 'start' && node.kind !== 'end'
    })

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className='relative h-full w-full'
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          ref={wrapperRef}
        >
      <ReactFlow
        deleteKeyCode={null}
        edgeTypes={edgeTypes}
        edges={flowEdges}
        elevateEdgesOnSelect={false}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.3}
        nodeTypes={nodeTypes}
        nodes={flowNodes}
        onConnect={handleConnect}
        onConnectEnd={handleConnectEnd}
        onConnectStart={handleConnectStart}
        onEdgeClick={handleEdgeClick}
        onEdgesChange={handleEdgesChange}
        onEdgesDelete={handleEdgesDelete}
        onNodeClick={handleNodeClick}
        onNodeDragStop={handleNodeDragStop}
        onNodesChange={handleNodesChange}
        onNodesDelete={handleNodesDelete}
        onPaneClick={handlePaneClick}
        onSelectionChange={handleSelectionChange}
        onlyRenderVisibleElements
        proOptions={PRO_OPTIONS}
      >
        <Background />
        <Controls showInteractive={false} />
        <MiniMap
          className='!bg-background/90 !border-border rounded-md border'
          nodeColor={minimapNodeColor}
          pannable
          zoomable
        />
      </ReactFlow>

      {/* 左上角悬浮：官方 Popover + Command 节点选择器，替代笨重常驻节点侧栏 */}
      <div className='absolute top-3 left-3 z-20'>
        <Popover onOpenChange={setAddPopoverOpen} open={addPopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              className='shadow-xs'
              data-testid='canvas-add-node-button'
              size='sm'
              type='button'
              variant='outline'
            >
              <AnimatedIconTrigger asChild>
                <span className='inline-flex items-center gap-1.5'>
                  <AnimatedPlusIcon className='size-3.5' />
                  添加节点
                </span>
              </AnimatedIconTrigger>
            </Button>
          </PopoverTrigger>
          {addPopoverOpen && (
            <PopoverContent align='start' className='w-56 p-0' sideOffset={6}>
              <Command>
                <CommandInput className='h-8 text-xs' placeholder='搜索节点…' />
                <CommandList>
                  <CommandEmpty>无匹配节点</CommandEmpty>
                  <CommandGroup heading='智能体'>
                    {INSERTABLE_AGENT_OPTIONS.map((option) => {
                      const Icon = option.icon
                      return (
                        <CommandItem
                          draggable
                          key={option.kind}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(
                              WORKFLOW_NODE_DRAG_MIME,
                              option.kind
                            )
                            event.dataTransfer.effectAllowed = 'move'
                          }}
                          onSelect={() => handleAddNodeAtCenter(option.kind)}
                          value={`${option.label} ${option.kind}`}
                        >
                          <Icon className='text-muted-foreground' />
                          <span>{option.label}</span>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                  <CommandGroup heading='流程控制'>
                    {INSERTABLE_CONTROL_OPTIONS.map((option) => {
                      const Icon = option.icon
                      return (
                        <CommandItem
                          draggable
                          key={option.kind}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(
                              WORKFLOW_NODE_DRAG_MIME,
                              option.kind
                            )
                            event.dataTransfer.effectAllowed = 'move'
                          }}
                          onSelect={() => handleAddNodeAtCenter(option.kind)}
                          value={`${option.label} ${option.kind}`}
                        >
                          <Icon className='text-muted-foreground' />
                          <span>{option.label}</span>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                  {(!hasStartNode || !hasEndNode) && (
                    <CommandGroup heading='起止'>
                      {!hasStartNode && (
                        <CommandItem
                          onSelect={() => handleAddNodeAtCenter('start')}
                          value='开始 start'
                        >
                          <PlayCircle className='text-muted-foreground' />
                          <span>开始</span>
                        </CommandItem>
                      )}
                      {!hasEndNode && (
                        <CommandItem
                          onSelect={() => handleAddNodeAtCenter('end')}
                          value='结束 end'
                        >
                          <Square className='text-muted-foreground' />
                          <span>结束</span>
                        </CommandItem>
                      )}
                    </CommandGroup>
                  )}
                </CommandList>
              </Command>
            </PopoverContent>
          )}
        </Popover>
      </div>

      {/* 底部居中悬浮：官方 ButtonGroup + Tooltip + Kbd 画布微工具栏 */}
      <div
        className='absolute bottom-4 left-1/2 z-20 -translate-x-1/2'
        data-testid='canvas-floating-dock'
      >
        <TooltipProvider delayDuration={200}>
          <ButtonGroup className='rounded-md bg-background shadow-sm'>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='撤销'
                  disabled={!canUndo}
                  onClick={undo}
                  size='icon-sm'
                  type='button'
                  variant='outline'
                >
                  <Undo2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent className='flex items-center gap-2'>
                <span>撤销</span>
                <Kbd>⌘Z</Kbd>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='重做'
                  disabled={!canRedo}
                  onClick={redo}
                  size='icon-sm'
                  type='button'
                  variant='outline'
                >
                  <Redo2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent className='flex items-center gap-2'>
                <span>重做</span>
                <Kbd>⇧⌘Z</Kbd>
              </TooltipContent>
            </Tooltip>

            <ButtonGroupSeparator />

            <Tooltip>
              <TooltipTrigger asChild>
                <AnimatedIconTrigger asChild>
                  <Button
                    aria-label='复制节点'
                    disabled={!canDuplicate}
                    onClick={duplicateSelected}
                    size='icon-sm'
                    type='button'
                    variant='outline'
                  >
                    <AnimatedCopyIcon className='size-4' />
                  </Button>
                </AnimatedIconTrigger>
              </TooltipTrigger>
              <TooltipContent className='flex items-center gap-2'>
                <span>复制</span>
                <Kbd>⌘D</Kbd>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <AnimatedIconTrigger asChild>
                  <Button
                    aria-label='删除选中'
                    disabled={selectionCount === 0}
                    onClick={() => {
                      const removableNodes = selectedNodeIds.filter((id) => {
                        const node = canvas.nodes.find((item) => item.id === id)
                        return (
                          node && node.kind !== 'start' && node.kind !== 'end'
                        )
                      })
                      if (
                        removableNodes.length === 0 &&
                        selectedEdgeIds.length === 0
                      ) {
                        toast('开始和结束节点不可删除')
                        return
                      }
                      deleteSelected()
                      toast('已删除选中项', {
                        action: {
                          label: '撤销',
                          onClick: () => undo(),
                        },
                      })
                    }}
                    size='icon-sm'
                    type='button'
                    variant='outline'
                  >
                    <AnimatedTrashIcon className='size-4' />
                  </Button>
                </AnimatedIconTrigger>
              </TooltipTrigger>
              <TooltipContent className='flex items-center gap-2'>
                <span>删除</span>
                <Kbd>⌫</Kbd>
              </TooltipContent>
            </Tooltip>

            <ButtonGroupSeparator />

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='自动布局'
                  data-testid='auto-layout-button'
                  onClick={autoLayout}
                  size='icon-sm'
                  title='自动布局'
                  type='button'
                  variant='outline'
                >
                  <LayoutGrid />
                </Button>
              </TooltipTrigger>
              <TooltipContent>自动布局</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label='适应画布'
                  onClick={() =>
                    void fitView({ padding: 0.25, duration: 250, maxZoom: 1 })
                  }
                  size='icon-sm'
                  title='适应画布'
                  type='button'
                  variant='outline'
                >
                  <Crosshair />
                </Button>
              </TooltipTrigger>
              <TooltipContent>适应画布</TooltipContent>
            </Tooltip>
          </ButtonGroup>
        </TooltipProvider>
      </div>

      {/* 从端口拖线松手于空白处时弹出的官方 Command 快捷添加面板 */}
      {quickAddMenu && (
        <div
          className='absolute z-30 w-52 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md'
          data-testid='connect-quick-add-menu'
          style={{ left: quickAddMenu.screenX, top: quickAddMenu.screenY }}
        >
          <Command>
            <CommandInput
              autoFocus
              className='h-8 text-xs'
              placeholder='添加下一步…'
            />
            <CommandList>
              <CommandEmpty>无匹配节点</CommandEmpty>
              <CommandGroup heading='智能体'>
                {INSERTABLE_AGENT_OPTIONS.map((option) => {
                  const Icon = option.icon
                  return (
                    <CommandItem
                      data-testid={`quick-add-${option.kind}`}
                      key={option.kind}
                      onSelect={() => {
                        addNodeAndConnect({
                          kind: option.kind,
                          position: {
                            x: quickAddMenu.flowX,
                            y: quickAddMenu.flowY,
                          },
                          sourceNodeId: quickAddMenu.sourceNodeId,
                          sourceHandle: quickAddMenu.sourceHandle,
                        })
                        setQuickAddMenu(null)
                      }}
                      value={`${option.label} ${option.kind}`}
                    >
                      <Icon className='text-muted-foreground' />
                      <span>{option.label}</span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
              <CommandGroup heading='流程控制'>
                {INSERTABLE_CONTROL_OPTIONS.map((option) => {
                  const Icon = option.icon
                  return (
                    <CommandItem
                      data-testid={`quick-add-${option.kind}`}
                      key={option.kind}
                      onSelect={() => {
                        addNodeAndConnect({
                          kind: option.kind,
                          position: {
                            x: quickAddMenu.flowX,
                            y: quickAddMenu.flowY,
                          },
                          sourceNodeId: quickAddMenu.sourceNodeId,
                          sourceHandle: quickAddMenu.sourceHandle,
                        })
                        setQuickAddMenu(null)
                      }}
                      value={`${option.label} ${option.kind}`}
                    >
                      <Icon className='text-muted-foreground' />
                      <span>{option.label}</span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
              {!hasEndNode && (
                <CommandGroup heading='起止'>
                  <CommandItem
                    data-testid='quick-add-end'
                    onSelect={() => {
                      addNodeAndConnect({
                        kind: 'end',
                        position: {
                          x: quickAddMenu.flowX,
                          y: quickAddMenu.flowY,
                        },
                        sourceNodeId: quickAddMenu.sourceNodeId,
                        sourceHandle: quickAddMenu.sourceHandle,
                      })
                      setQuickAddMenu(null)
                    }}
                    value='结束 end'
                  >
                    <Square className='text-muted-foreground' />
                    <span>结束</span>
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </div>
      )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className='w-52'>
        <ContextMenuLabel>画布快捷操作</ContextMenuLabel>
        <ContextMenuItem onClick={() => handleAddNodeAtCenter('agent')}>
          <Plus className='size-4' />
          添加智能体节点
        </ContextMenuItem>
        <ContextMenuItem onClick={() => handleAddNodeAtCenter('condition')}>
          <Plus className='size-4' />
          添加条件分支
        </ContextMenuItem>
        <ContextMenuItem onClick={() => handleAddNodeAtCenter('loop')}>
          <Plus className='size-4' />
          添加循环节点
        </ContextMenuItem>
        <ContextMenuItem onClick={() => handleAddNodeAtCenter('parallel')}>
          <Plus className='size-4' />
          添加并行节点
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={autoLayout}>
          <LayoutGrid className='size-4' />
          自动整理布局
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() =>
            void fitView({ padding: 0.25, duration: 250, maxZoom: 1 })
          }
        >
          <Crosshair className='size-4' />
          适应画布
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!canUndo} onClick={undo}>
          <Undo2 className='size-4' />
          撤销
          <ContextMenuShortcut>⌘Z</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem disabled={!canRedo} onClick={redo}>
          <Redo2 className='size-4' />
          重做
          <ContextMenuShortcut>⇧⌘Z</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
