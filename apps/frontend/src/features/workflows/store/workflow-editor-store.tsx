import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  computeVariableVisibility,
  getConditionBranchVariables,
  getJoinBranchVariables,
  getLoopBodyVariables,
  validateWorkflowDraft,
  type BusinessNodeConfig,
  type EditorCanvasDocument,
  type EndOutputMapping,
  type JsonValue,
  type SchemaField,
  type VisibleVariable,
  type WorkbenchBusinessConfig,
  type WorkflowNodeKind,
  type WorkflowValidationResult,
} from '@workbench-workflow/contracts'
import {
  DEFAULT_NODE_WIDTH,
  LOOP_HEADER_HEIGHT,
  LOOP_PADDING_X,
  computeDagreLayout,
} from '../lib/dagre-layout'
import { findPairedJoinForParallel } from '../lib/data-flow'
import type { EditorEdge, EditorNode } from '../types'

export type NodeRunStatus = 'running' | 'success' | 'error' | 'pending'

export type PinnedSamplesMap = Record<string, Record<string, unknown>>

export interface AgentConfigPatch {
  agentCode?: string
  instruction?: string
  inheritUpstream?: boolean
  inputs?: Record<string, JsonValue>
  outputSchema?: SchemaField[]
}

interface WorkflowDraftData {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}

export interface FocusNodeRequest {
  nodeId: string
  nonce: number
}

interface EditorState {
  draft: WorkflowDraftData
  past: WorkflowDraftData[]
  future: WorkflowDraftData[]
  dirty: boolean
  selectedNodeIds: string[]
  selectedEdgeIds: string[]
  nodeRunStatuses: Record<string, NodeRunStatus>
  /** 画布定位请求（问题面板/节点菜单触发），由画布响应并居中 */
  focusRequest: FocusNodeRequest | null
  /** 自动布局后请求画布适应视图 */
  fitViewNonce: number
}

interface NodeClipboard {
  nodes: EditorCanvasDocument['nodes']
  edges: EditorCanvasDocument['edges']
  businessNodes: Record<string, BusinessNodeConfig>
}

const HISTORY_LIMIT = 50

export interface WorkflowEditorActions {
  requestTestStep: (nodeId: string) => void
  selectNode: (nodeId: string | null) => void
  selectEdge: (edgeId: string | null) => void
  clearSelection: () => void
  selectAll: () => void
  setSelectionFromFlow: (nodeIds: string[], edgeIds: string[]) => void
  focusNode: (nodeId: string) => void
  requestFitView: () => void
  moveNode: (nodeId: string, position: { x: number; y: number }) => void
  moveNodes: (
    updates: Array<{ id: string; position: { x: number; y: number } }>
  ) => void
  addNode: (
    kind: WorkflowNodeKind,
    position: { x: number; y: number }
  ) => void
  addNodeAndConnect: (params: {
    kind: WorkflowNodeKind
    position: { x: number; y: number }
    sourceNodeId: string
    sourceHandle?: string
  }) => void
  insertNodeOnEdge: (edgeId: string, kind: WorkflowNodeKind) => void
  addParallelBranch: (parallelNodeId: string) => void
  addNodeToLoop: (loopId: string, kind: WorkflowNodeKind) => void
  deleteNode: (nodeId: string) => void
  deleteEdge: (edgeId: string) => void
  deleteSelected: () => void
  connectNodes: (source: string, target: string, sourceHandle?: string) => void
  copySelected: () => void
  pasteClipboard: () => void
  duplicateSelected: () => void
  autoLayout: () => void
  updateNodeLabel: (nodeId: string, label: string) => void
  updateNodeConfig: (nodeId: string, config: BusinessNodeConfig) => void
  updateStartInputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateAgentConfig: (nodeId: string, patch: AgentConfigPatch) => void
  updateNodeOutputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateEndOutputs: (nodeId: string, outputs: EndOutputMapping[]) => void
  setNodeRunStatuses: (statuses: Record<string, NodeRunStatus>) => void
  pinNodeSample: (nodeId: string, sample: Record<string, unknown>) => void
  unpinNodeSample: (nodeId: string) => void
  markSaved: () => void
  undo: () => void
  redo: () => void
  replaceDraft: (
    canvas: EditorCanvasDocument,
    business: WorkbenchBusinessConfig
  ) => void
}

interface WorkflowEditorStoreValue extends WorkflowEditorActions {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  /** 供既有展示组件使用的派生视图 */
  nodes: EditorNode[]
  edges: EditorEdge[]
  visibleVariables: Record<string, VisibleVariable[]>
  /** 基于 contracts 权威校验器实时计算的草稿问题列表 */
  liveValidation: WorkflowValidationResult
  selectedNodeId: string | null
  selectedEdgeId: string | null
  selectedNodeIds: string[]
  selectedEdgeIds: string[]
  hasMultipleSelections: boolean
  nodeRunStatuses: Record<string, NodeRunStatus>
  pinnedSamples: PinnedSamplesMap
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  focusRequest: FocusNodeRequest | null
  fitViewNonce: number
  /** 请求跳转到单步试跑（由画布 NodeToolbar 触发，面板响应） */
  testStepRequest: { nodeId: string; nonce: number } | null
}

const WorkflowEditorContext = createContext<WorkflowEditorStoreValue | null>(
  null
)
const WorkflowEditorActionsContext =
  createContext<WorkflowEditorActions | null>(null)

interface WorkflowEditorProviderProps {
  workflowId?: string
  initialCanvas: EditorCanvasDocument
  initialBusiness: WorkbenchBusinessConfig
  children: ReactNode
}

const NODE_KIND_LABEL: Record<WorkflowNodeKind, string> = {
  start: '开始',
  agent: '智能体',
  condition: '条件分支',
  parallel: '并行开始',
  join: '并行汇合',
  loop: '循环',
  supervisor: '主管协调',
  human: '人工确认',
  end: '结束',
}

function loadPinnedSamples(workflowId?: string): PinnedSamplesMap {
  if (!workflowId || typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(
      `workbench:pinned-samples:${workflowId}`
    )
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as PinnedSamplesMap
    }
    return {}
  } catch {
    return {}
  }
}

function savePinnedSamples(
  workflowId: string | undefined,
  samples: PinnedSamplesMap
) {
  if (!workflowId || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      `workbench:pinned-samples:${workflowId}`,
      JSON.stringify(samples)
    )
  } catch {
    // 忽略本地存储空间受限异常
  }
}

function createDefaultBusinessConfig(
  kind: WorkflowNodeKind
): BusinessNodeConfig {
  switch (kind) {
    case 'agent':
      return {
        kind: 'agent',
        agentCode: '',
        instruction: '',
        inputs: {},
        outputSchema: [],
      }
    case 'condition':
      return {
        kind: 'condition',
        branches: [
          {
            id: 'branch_1',
            label: '条件 1',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'literal', value: '' },
                  operator: 'isNotEmpty',
                },
              ],
            },
          },
          {
            id: 'branch_default',
            label: '默认路径',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'literal', value: '' },
                  operator: 'isEmpty',
                },
              ],
            },
          },
        ],
        defaultBranchId: 'branch_default',
      }
    case 'parallel':
      return { kind: 'parallel' }
    case 'join':
      return {
        kind: 'join',
        waitFor: 'all',
        outputMappings: [],
        outputSchema: [],
      }
    case 'loop':
      return {
        kind: 'loop',
        mode: 'condition',
        maxIterations: 5,
        onMaxIterationsExceeded: 'fail',
        variables: [],
        outputMappings: [],
        outputSchema: [],
      }
    case 'supervisor':
      return {
        kind: 'supervisor',
        goal: '',
        allowedAgents: [],
        maxSteps: 5,
        outputSchema: [],
      }
    case 'human':
      return {
        kind: 'human',
        mode: 'approval',
        title: '人工确认',
        description: '',
        assigneeRoles: [],
        assigneeUsers: [],
        outputSchema: [],
      }
    case 'start':
      return { kind: 'start', inputSchema: [] }
    case 'end':
      return { kind: 'end', outputs: [] }
  }
}

/** 创建完整的配对并行结构（并行开始 -> 2 条初始并行分支 -> 并行汇合），兼容底层 FORK_JOIN + JOIN 契约 */
function buildPairedParallelStructure(
  draft: WorkflowDraftData,
  anchor: { x: number; y: number },
  parentId?: string
): {
  parallelId: string
  joinId: string
  newNodes: EditorCanvasDocument['nodes']
  newEdges: EditorCanvasDocument['edges']
  newBusiness: Record<string, BusinessNodeConfig>
} {
  const existingNodeIds = new Set(draft.canvas.nodes.map((node) => node.id))
  const existingEdgeIds = new Set(draft.canvas.edges.map((edge) => edge.id))

  const parallelId = generateNodeId('parallel', existingNodeIds)
  existingNodeIds.add(parallelId)
  const branchAId = generateNodeId('agent', existingNodeIds)
  existingNodeIds.add(branchAId)
  const branchBId = generateNodeId('agent', existingNodeIds)
  existingNodeIds.add(branchBId)
  const joinId = generateNodeId('join', existingNodeIds)
  existingNodeIds.add(joinId)

  const x = Math.round(anchor.x)
  const y = Math.round(anchor.y)
  const scope = parentId ? { parentId } : {}

  const newNodes: EditorCanvasDocument['nodes'] = [
    { id: parallelId, kind: 'parallel', label: '并行处理', position: { x, y }, ...scope },
    { id: branchAId, kind: 'agent', label: '并行分支 1', position: { x: x + 280, y: y - 70 }, ...scope },
    { id: branchBId, kind: 'agent', label: '并行分支 2', position: { x: x + 280, y: y + 70 }, ...scope },
    { id: joinId, kind: 'join', label: '并行汇合', position: { x: x + 560, y }, ...scope },
  ]

  const addEdge = (source: string, target: string) => {
    const id = generateEdgeId(source, target, existingEdgeIds)
    existingEdgeIds.add(id)
    return { id, source, target }
  }

  const newEdges: EditorCanvasDocument['edges'] = [
    addEdge(parallelId, branchAId),
    addEdge(parallelId, branchBId),
    addEdge(branchAId, joinId),
    addEdge(branchBId, joinId),
  ]

  const newBusiness: Record<string, BusinessNodeConfig> = {
    [parallelId]: createDefaultBusinessConfig('parallel'),
    [branchAId]: createDefaultBusinessConfig('agent'),
    [branchBId]: createDefaultBusinessConfig('agent'),
    [joinId]: createDefaultBusinessConfig('join'),
  }

  return { parallelId, joinId, newNodes, newEdges, newBusiness }
}

function generateNodeId(
  kind: WorkflowNodeKind,
  existingIds: Set<string>
): string {
  const base = kind === 'agent' ? 'agent' : kind
  let index = 1
  let candidate = `${base}_${index}`
  while (existingIds.has(candidate)) {
    index += 1
    candidate = `${base}_${index}`
  }
  return candidate
}

function generateEdgeId(
  source: string,
  target: string,
  existingIds: Set<string>
): string {
  const base = `e_${source}_${target}`
  let candidate = base
  let index = 2
  while (existingIds.has(candidate)) {
    candidate = `${base}_${index}`
    index += 1
  }
  return candidate
}

function sanitizeSelection(
  selection: Pick<EditorState, 'selectedNodeIds' | 'selectedEdgeIds'>,
  canvas: EditorCanvasDocument
): Pick<EditorState, 'selectedNodeIds' | 'selectedEdgeIds'> {
  const nodeIds = new Set(canvas.nodes.map((node) => node.id))
  const edgeIds = new Set(canvas.edges.map((edge) => edge.id))
  return {
    selectedNodeIds: selection.selectedNodeIds.filter((id) => nodeIds.has(id)),
    selectedEdgeIds: selection.selectedEdgeIds.filter((id) => edgeIds.has(id)),
  }
}

/** 复制所选节点及内部连线；Start/End 具有唯一性，不参与复制 */
function buildNodeClipboard(
  draft: WorkflowDraftData,
  selectedNodeIds: string[]
): NodeClipboard | null {
  const selectedIds = new Set(selectedNodeIds)
  const nodes = draft.canvas.nodes.filter(
    (node) =>
      selectedIds.has(node.id) &&
      node.kind !== 'start' &&
      node.kind !== 'end'
  )
  if (nodes.length === 0) return null
  const copyIds = new Set(nodes.map((node) => node.id))
  const edges = draft.canvas.edges.filter(
    (edge) => copyIds.has(edge.source) && copyIds.has(edge.target)
  )
  const businessNodes: Record<string, BusinessNodeConfig> = {}
  for (const id of copyIds) {
    const config = draft.business.nodes[id]
    if (config) businessNodes[id] = structuredClone(config)
  }
  return {
    nodes: structuredClone(nodes),
    edges: structuredClone(edges),
    businessNodes,
  }
}

/** 将剪贴板节点/连线克隆进草稿并保持内部连线与配置引用正确 */
function insertClipboardNodes(
  prev: EditorState,
  clipboard: NodeClipboard,
  offset: number
): EditorState | null {
  if (clipboard.nodes.length === 0) return null
  const draft = prev.draft
  const existingNodeIds = new Set(draft.canvas.nodes.map((node) => node.id))
  const idMap = new Map<string, string>()
  const newNodes = clipboard.nodes.map((node) => {
    const id = generateNodeId(node.kind, existingNodeIds)
    existingNodeIds.add(id)
    idMap.set(node.id, id)
    return {
      ...structuredClone(node),
      id,
      label: `${node.label} 副本`,
      position: { x: node.position.x + offset, y: node.position.y + offset },
    }
  })
  for (const node of newNodes) {
    if (node.parentId && idMap.has(node.parentId)) {
      node.parentId = idMap.get(node.parentId)
    }
  }
  const existingEdgeIds = new Set(draft.canvas.edges.map((edge) => edge.id))
  const newEdges = clipboard.edges.flatMap((edge) => {
    const source = idMap.get(edge.source)
    const target = idMap.get(edge.target)
    if (!source || !target) return []
    const id = generateEdgeId(source, target, existingEdgeIds)
    existingEdgeIds.add(id)
    return [{ ...edge, id, source, target }]
  })
  const nextBusinessNodes = { ...draft.business.nodes }
  for (const [oldId, newId] of idMap) {
    const config = clipboard.businessNodes[oldId]
    if (config) nextBusinessNodes[newId] = structuredClone(config)
  }
  const nextDraft: WorkflowDraftData = {
    canvas: {
      ...draft.canvas,
      nodes: [...draft.canvas.nodes, ...newNodes],
      edges: [...draft.canvas.edges, ...newEdges],
    },
    business: { nodes: nextBusinessNodes },
  }
  return {
    ...prev,
    draft: nextDraft,
    past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
    future: [],
    dirty: true,
    selectedNodeIds: newNodes.map((node) => node.id),
    selectedEdgeIds: [],
  }
}

/**
 * 工作流编辑器状态：唯一状态源为画布数据 + 业务配置。
 * 可见变量由 contracts 的控制结构数据流分析实时计算；
 * 历史记录（撤销/重做）保存整份草稿快照，不额外维护竞争状态。
 */
export function WorkflowEditorProvider({
  workflowId,
  initialCanvas,
  initialBusiness,
  children,
}: WorkflowEditorProviderProps) {
  const [state, setState] = useState<EditorState>(() => ({
    draft: { canvas: initialCanvas, business: initialBusiness },
    past: [],
    future: [],
    dirty: false,
    selectedNodeIds: [],
    selectedEdgeIds: [],
    nodeRunStatuses: {},
    focusRequest: null,
    fitViewNonce: 0,
  }))
  const [pinnedSamples, setPinnedSamples] = useState<PinnedSamplesMap>(() =>
    loadPinnedSamples(workflowId)
  )

  const [testStepRequest, setTestStepRequest] = useState<{
    nodeId: string
    nonce: number
  } | null>(null)

  const requestTestStep = useCallback((nodeId: string) => {
    setState((prev) => ({
      ...prev,
      selectedNodeIds: [nodeId],
      selectedEdgeIds: [],
    }))
    setTestStepRequest({ nodeId, nonce: Date.now() })
  }, [])

  const pinNodeSample = useCallback(
    (nodeId: string, sample: Record<string, unknown>) => {
      setPinnedSamples((prev) => {
        const next = { ...prev, [nodeId]: sample }
        savePinnedSamples(workflowId, next)
        return next
      })
    },
    [workflowId]
  )

  const unpinNodeSample = useCallback(
    (nodeId: string) => {
      setPinnedSamples((prev) => {
        if (!(nodeId in prev)) return prev
        const next = { ...prev }
        delete next[nodeId]
        savePinnedSamples(workflowId, next)
        return next
      })
    },
    [workflowId]
  )

  const clipboardRef = useRef<NodeClipboard | null>(null)
  const pasteCountRef = useRef(0)
  // 供同步快捷键（如连续 ⌘C/⌘V）读取最新状态，避免依赖异步 setState 回调
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  const commit = useCallback(
    (updater: (draft: WorkflowDraftData) => WorkflowDraftData | null) => {
      setState((prev) => {
        const nextDraft = updater(prev.draft)
        if (!nextDraft) return prev
        return {
          ...prev,
          draft: nextDraft,
          past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
          future: [],
          dirty: true,
        }
      })
    },
    []
  )

  const selectNode = useCallback((nodeId: string | null) => {
    setState((prev) => ({
      ...prev,
      selectedNodeIds: nodeId ? [nodeId] : [],
      selectedEdgeIds: [],
    }))
  }, [])

  const selectEdge = useCallback((edgeId: string | null) => {
    setState((prev) => ({
      ...prev,
      selectedNodeIds: [],
      selectedEdgeIds: edgeId ? [edgeId] : [],
    }))
  }, [])

  const clearSelection = useCallback(() => {
    setState((prev) => ({
      ...prev,
      selectedNodeIds: [],
      selectedEdgeIds: [],
    }))
  }, [])

  const selectAll = useCallback(() => {
    setState((prev) => ({
      ...prev,
      selectedNodeIds: prev.draft.canvas.nodes.map((node) => node.id),
      selectedEdgeIds: [],
    }))
  }, [])

  const focusNode = useCallback((nodeId: string) => {
    setState((prev) => {
      if (!prev.draft.canvas.nodes.some((node) => node.id === nodeId)) {
        return prev
      }
      return {
        ...prev,
        selectedNodeIds: [nodeId],
        selectedEdgeIds: [],
        focusRequest: { nodeId, nonce: Date.now() },
      }
    })
  }, [])

  const requestFitView = useCallback(() => {
    setState((prev) => ({ ...prev, fitViewNonce: prev.fitViewNonce + 1 }))
  }, [])

  const setSelectionFromFlow = useCallback(
    (nodeIds: string[], edgeIds: string[]) => {
      setState((prev) => {
        const same =
          prev.selectedNodeIds.length === nodeIds.length &&
          prev.selectedEdgeIds.length === edgeIds.length &&
          prev.selectedNodeIds.every((id, index) => id === nodeIds[index]) &&
          prev.selectedEdgeIds.every((id, index) => id === edgeIds[index])
        if (same) return prev
        return {
          ...prev,
          selectedNodeIds: nodeIds,
          selectedEdgeIds: edgeIds,
        }
      })
    },
    []
  )

  const moveNodes = useCallback(
    (updates: Array<{ id: string; position: { x: number; y: number } }>) => {
      if (updates.length === 0) return
      commit((draft) => {
        const positionById = new Map(
          updates.map((item) => [item.id, item.position])
        )
        const loopDeltas = new Map<string, { dx: number; dy: number }>()
        let changed = false
        for (const node of draft.canvas.nodes) {
          const nextPos = positionById.get(node.id)
          if (!nextPos) continue
          if (node.position.x !== nextPos.x || node.position.y !== nextPos.y) {
            changed = true
            if (node.kind === 'loop') {
              loopDeltas.set(node.id, {
                dx: nextPos.x - node.position.x,
                dy: nextPos.y - node.position.y,
              })
            }
          }
        }
        if (!changed) return null
        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            nodes: draft.canvas.nodes.map((item) => {
              const directPos = positionById.get(item.id)
              if (directPos) {
                return item.position.x === directPos.x &&
                  item.position.y === directPos.y
                  ? item
                  : { ...item, position: directPos }
              }
              if (item.parentId) {
                const delta = loopDeltas.get(item.parentId)
                if (delta) {
                  return {
                    ...item,
                    position: {
                      x: Math.round(item.position.x + delta.dx),
                      y: Math.round(item.position.y + delta.dy),
                    },
                  }
                }
              }
              return item
            }),
          },
        }
      })
    },
    [commit]
  )

  const moveNode = useCallback(
    (nodeId: string, position: { x: number; y: number }) => {
      moveNodes([{ id: nodeId, position }])
    },
    [moveNodes]
  )

  const addNode = useCallback(
    (kind: WorkflowNodeKind, position: { x: number; y: number }) => {
      setState((prev) => {
        const draft = prev.draft
        if (
          (kind === 'start' || kind === 'end') &&
          draft.canvas.nodes.some((node) => node.kind === kind)
        ) {
          return prev
        }
        if (kind === 'parallel') {
          const paired = buildPairedParallelStructure(draft, position)
          const nextDraft: WorkflowDraftData = {
            canvas: {
              ...draft.canvas,
              nodes: [...draft.canvas.nodes, ...paired.newNodes],
              edges: [...draft.canvas.edges, ...paired.newEdges],
            },
            business: {
              nodes: { ...draft.business.nodes, ...paired.newBusiness },
            },
          }
          return {
            ...prev,
            draft: nextDraft,
            past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
            future: [],
            dirty: true,
            selectedNodeIds: [paired.parallelId],
            selectedEdgeIds: [],
          }
        }
        const existingIds = new Set(draft.canvas.nodes.map((node) => node.id))
        const id = generateNodeId(kind, existingIds)
        const nextDraft: WorkflowDraftData = {
          canvas: {
            ...draft.canvas,
            nodes: [
              ...draft.canvas.nodes,
              {
                id,
                kind,
                label: `${NODE_KIND_LABEL[kind]} ${draft.canvas.nodes.length + 1}`,
                position,
              },
            ],
          },
          business: {
            nodes: {
              ...draft.business.nodes,
              [id]: createDefaultBusinessConfig(kind),
            },
          },
        }
        return {
          ...prev,
          draft: nextDraft,
          past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
          future: [],
          dirty: true,
          selectedNodeIds: [id],
          selectedEdgeIds: [],
        }
      })
    },
    []
  )

  const addNodeAndConnect = useCallback(
    (params: {
      kind: WorkflowNodeKind
      position: { x: number; y: number }
      sourceNodeId: string
      sourceHandle?: string
    }) => {
      setState((prev) => {
        const draft = prev.draft
        const sourceNode = draft.canvas.nodes.find(
          (node) => node.id === params.sourceNodeId
        )
        if (!sourceNode) return prev
        if (
          (params.kind === 'start' || params.kind === 'end') &&
          draft.canvas.nodes.some((node) => node.kind === params.kind)
        ) {
          return prev
        }
        const normalizedHandle = params.sourceHandle || undefined

        let parentId: string | undefined
        if (sourceNode.kind === 'loop' && normalizedHandle === 'body') {
          parentId = sourceNode.id
        } else if (
          sourceNode.parentId &&
          params.kind !== 'start' &&
          params.kind !== 'end'
        ) {
          parentId = sourceNode.parentId
        }

        if (params.kind === 'parallel') {
          const paired = buildPairedParallelStructure(
            draft,
            params.position,
            parentId
          )
          const existingEdgeIds = new Set([
            ...draft.canvas.edges.map((e) => e.id),
            ...paired.newEdges.map((e) => e.id),
          ])
          const incomingEdge = {
            id: generateEdgeId(
              params.sourceNodeId,
              paired.parallelId,
              existingEdgeIds
            ),
            source: params.sourceNodeId,
            target: paired.parallelId,
            ...(normalizedHandle ? { sourceHandle: normalizedHandle } : {}),
          }
          const nextDraft: WorkflowDraftData = {
            canvas: {
              ...draft.canvas,
              nodes: [...draft.canvas.nodes, ...paired.newNodes],
              edges: [...draft.canvas.edges, incomingEdge, ...paired.newEdges],
            },
            business: {
              nodes: { ...draft.business.nodes, ...paired.newBusiness },
            },
          }
          return {
            ...prev,
            draft: nextDraft,
            past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
            future: [],
            dirty: true,
            selectedNodeIds: [paired.parallelId],
            selectedEdgeIds: [],
          }
        }

        const existingNodeIds = new Set(draft.canvas.nodes.map((n) => n.id))
        const existingEdgeIds = new Set(draft.canvas.edges.map((e) => e.id))
        const id = generateNodeId(params.kind, existingNodeIds)

        const newNode = {
          id,
          kind: params.kind,
          label: `${NODE_KIND_LABEL[params.kind]} ${draft.canvas.nodes.length + 1}`,
          position: {
            x: Math.round(params.position.x),
            y: Math.round(params.position.y),
          },
          ...(parentId ? { parentId } : {}),
        }
        const newEdge = {
          id: generateEdgeId(params.sourceNodeId, id, existingEdgeIds),
          source: params.sourceNodeId,
          target: id,
          ...(normalizedHandle ? { sourceHandle: normalizedHandle } : {}),
        }

        const nextDraft: WorkflowDraftData = {
          canvas: {
            ...draft.canvas,
            nodes: [...draft.canvas.nodes, newNode],
            edges: [...draft.canvas.edges, newEdge],
          },
          business: {
            nodes: {
              ...draft.business.nodes,
              [id]: createDefaultBusinessConfig(params.kind),
            },
          },
        }
        return {
          ...prev,
          draft: nextDraft,
          past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
          future: [],
          dirty: true,
          selectedNodeIds: [id],
          selectedEdgeIds: [],
        }
      })
    },
    []
  )

  const insertNodeOnEdge = useCallback(
    (edgeId: string, kind: WorkflowNodeKind) => {
      if (kind === 'start' || kind === 'end') return
      setState((prev) => {
        const draft = prev.draft
        const edge = draft.canvas.edges.find((item) => item.id === edgeId)
        if (!edge) return prev
        const sourceNode = draft.canvas.nodes.find((n) => n.id === edge.source)
        const targetNode = draft.canvas.nodes.find((n) => n.id === edge.target)
        if (!sourceNode || !targetNode) return prev

        let parentId: string | undefined
        if (sourceNode.kind === 'loop' && edge.sourceHandle === 'body') {
          parentId = sourceNode.id
        } else if (
          sourceNode.parentId &&
          sourceNode.parentId === targetNode.parentId
        ) {
          parentId = sourceNode.parentId
        }

        const midX = Math.round(
          (sourceNode.position.x + targetNode.position.x) / 2
        )
        const midY = Math.round(
          (sourceNode.position.y + targetNode.position.y) / 2
        )

        if (kind === 'parallel') {
          const requiredSpan = 840
          const gap = targetNode.position.x - sourceNode.position.x
          const shiftX = gap < requiredSpan ? requiredSpan - gap : 0
          const shiftedNodes = draft.canvas.nodes.map((node) =>
            shiftX > 0 && node.position.x >= targetNode.position.x
              ? {
                  ...node,
                  position: { x: node.position.x + shiftX, y: node.position.y },
                }
              : node
          )
          const anchor = { x: sourceNode.position.x + 280, y: midY }
          const paired = buildPairedParallelStructure(draft, anchor, parentId)
          const remainingEdges = draft.canvas.edges.filter(
            (item) => item.id !== edgeId
          )
          const existingEdgeIds = new Set([
            ...remainingEdges.map((e) => e.id),
            ...paired.newEdges.map((e) => e.id),
          ])
          const firstEdgeId = generateEdgeId(
            edge.source,
            paired.parallelId,
            existingEdgeIds
          )
          existingEdgeIds.add(firstEdgeId)
          const secondEdgeId = generateEdgeId(
            paired.joinId,
            edge.target,
            existingEdgeIds
          )
          const nextDraft: WorkflowDraftData = {
            canvas: {
              ...draft.canvas,
              nodes: [...shiftedNodes, ...paired.newNodes],
              edges: [
                ...remainingEdges,
                {
                  id: firstEdgeId,
                  source: edge.source,
                  target: paired.parallelId,
                  ...(edge.sourceHandle
                    ? { sourceHandle: edge.sourceHandle }
                    : {}),
                },
                ...paired.newEdges,
                {
                  id: secondEdgeId,
                  source: paired.joinId,
                  target: edge.target,
                },
              ],
            },
            business: {
              nodes: { ...draft.business.nodes, ...paired.newBusiness },
            },
          }
          return {
            ...prev,
            draft: nextDraft,
            past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
            future: [],
            dirty: true,
            selectedNodeIds: [paired.parallelId],
            selectedEdgeIds: [],
          }
        }

        const existingNodeIds = new Set(draft.canvas.nodes.map((n) => n.id))
        const newNodeId = generateNodeId(kind, existingNodeIds)

        const gap = targetNode.position.x - sourceNode.position.x
        const shiftX = gap < DEFAULT_NODE_WIDTH + 90 ? 280 : 0
        const shiftedNodes = draft.canvas.nodes.map((node) => {
          if (shiftX > 0 && node.position.x >= targetNode.position.x) {
            return {
              ...node,
              position: { x: node.position.x + shiftX, y: node.position.y },
            }
          }
          return node
        })

        const insertedPosition =
          shiftX > 0
            ? { x: sourceNode.position.x + 280, y: midY }
            : { x: midX, y: midY }

        const remainingEdges = draft.canvas.edges.filter(
          (item) => item.id !== edgeId
        )
        const existingEdgeIds = new Set(remainingEdges.map((e) => e.id))
        const firstEdgeId = generateEdgeId(
          edge.source,
          newNodeId,
          existingEdgeIds
        )
        existingEdgeIds.add(firstEdgeId)
        const secondEdgeId = generateEdgeId(
          newNodeId,
          edge.target,
          existingEdgeIds
        )

        const outgoingHandle =
          kind === 'loop' ? 'next' : kind === 'condition' ? 'branch_1' : undefined

        const nextDraft: WorkflowDraftData = {
          canvas: {
            ...draft.canvas,
            nodes: [
              ...shiftedNodes,
              {
                id: newNodeId,
                kind,
                label: `${NODE_KIND_LABEL[kind]} ${draft.canvas.nodes.length + 1}`,
                position: insertedPosition,
                ...(parentId ? { parentId } : {}),
              },
            ],
            edges: [
              ...remainingEdges,
              {
                id: firstEdgeId,
                source: edge.source,
                target: newNodeId,
                ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
              },
              {
                id: secondEdgeId,
                source: newNodeId,
                target: edge.target,
                ...(outgoingHandle ? { sourceHandle: outgoingHandle } : {}),
              },
            ],
          },
          business: {
            nodes: {
              ...draft.business.nodes,
              [newNodeId]: createDefaultBusinessConfig(kind),
            },
          },
        }

        return {
          ...prev,
          draft: nextDraft,
          past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
          future: [],
          dirty: true,
          selectedNodeIds: [newNodeId],
          selectedEdgeIds: [],
        }
      })
    },
    []
  )

  const addParallelBranch = useCallback((parallelNodeId: string) => {
    setState((prev) => {
      const draft = prev.draft
      const parallelNode = draft.canvas.nodes.find(
        (node) => node.id === parallelNodeId && node.kind === 'parallel'
      )
      if (!parallelNode) return prev

      const existingBranchEdges = draft.canvas.edges.filter(
        (edge) => edge.source === parallelNodeId
      )
      const branchTargetNodes = existingBranchEdges
        .map((edge) => draft.canvas.nodes.find((node) => node.id === edge.target))
        .filter((node): node is NonNullable<typeof node> => Boolean(node))

      const maxBranchY =
        branchTargetNodes.length > 0
          ? Math.max(...branchTargetNodes.map((node) => node.position.y))
          : parallelNode.position.y - 70
      const branchX =
        branchTargetNodes.length > 0
          ? branchTargetNodes[0].position.x
          : parallelNode.position.x + 280

      const existingNodeIds = new Set(draft.canvas.nodes.map((node) => node.id))
      const newBranchId = generateNodeId('agent', existingNodeIds)
      const existingEdgeIds = new Set(draft.canvas.edges.map((edge) => edge.id))
      const inEdgeId = generateEdgeId(
        parallelNodeId,
        newBranchId,
        existingEdgeIds
      )
      existingEdgeIds.add(inEdgeId)

      const pairedJoinId = findPairedJoinForParallel(
        parallelNodeId,
        draft.canvas
      )
      const newEdges: EditorCanvasDocument['edges'] = [
        { id: inEdgeId, source: parallelNodeId, target: newBranchId },
      ]
      if (pairedJoinId) {
        newEdges.push({
          id: generateEdgeId(newBranchId, pairedJoinId, existingEdgeIds),
          source: newBranchId,
          target: pairedJoinId,
        })
      }

      const nextDraft: WorkflowDraftData = {
        canvas: {
          ...draft.canvas,
          nodes: [
            ...draft.canvas.nodes,
            {
              id: newBranchId,
              kind: 'agent',
              label: `并行分支 ${existingBranchEdges.length + 1}`,
              position: { x: Math.round(branchX), y: Math.round(maxBranchY + 120) },
              ...(parallelNode.parentId ? { parentId: parallelNode.parentId } : {}),
            },
          ],
          edges: [...draft.canvas.edges, ...newEdges],
        },
        business: {
          nodes: {
            ...draft.business.nodes,
            [newBranchId]: createDefaultBusinessConfig('agent'),
          },
        },
      }
      return {
        ...prev,
        draft: nextDraft,
        past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
        future: [],
        dirty: true,
        selectedNodeIds: [newBranchId],
        selectedEdgeIds: [],
      }
    })
  }, [])

  const addNodeToLoop = useCallback(
    (loopId: string, kind: WorkflowNodeKind) => {
      if (kind === 'start' || kind === 'end' || kind === 'loop') return
      setState((prev) => {
        const draft = prev.draft
        const loopNode = draft.canvas.nodes.find(
          (n) => n.id === loopId && n.kind === 'loop'
        )
        if (!loopNode) return prev

        const existingChildren = draft.canvas.nodes.filter(
          (n) => n.parentId === loopId
        )
        const lastChild = existingChildren[existingChildren.length - 1]
        const position = lastChild
          ? {
              x: lastChild.position.x + DEFAULT_NODE_WIDTH + 60,
              y: lastChild.position.y,
            }
          : {
              x: loopNode.position.x + LOOP_PADDING_X,
              y: loopNode.position.y + LOOP_HEADER_HEIGHT + 16,
            }

        const existingNodeIds = new Set(draft.canvas.nodes.map((n) => n.id))
        const newNodeId = generateNodeId(kind, existingNodeIds)
        // 若上一末节点已回连到 loop，先移除旧回边再由新末节点回连，保持合法闭环
        const baseEdges = lastChild
          ? draft.canvas.edges.filter(
              (edge) => !(edge.source === lastChild.id && edge.target === loopId)
            )
          : draft.canvas.edges
        const existingEdgeIds = new Set(baseEdges.map((e) => e.id))
        const edgeSource = lastChild ? lastChild.id : loopId
        const edgeHandle = lastChild ? undefined : 'body'
        const newEdgeId = generateEdgeId(edgeSource, newNodeId, existingEdgeIds)
        existingEdgeIds.add(newEdgeId)
        const backEdgeId = generateEdgeId(newNodeId, loopId, existingEdgeIds)

        const nextDraft: WorkflowDraftData = {
          canvas: {
            ...draft.canvas,
            nodes: [
              ...draft.canvas.nodes,
              {
                id: newNodeId,
                kind,
                label: `${NODE_KIND_LABEL[kind]} ${draft.canvas.nodes.length + 1}`,
                position,
                parentId: loopId,
              },
            ],
            edges: [
              ...baseEdges,
              {
                id: newEdgeId,
                source: edgeSource,
                target: newNodeId,
                ...(edgeHandle ? { sourceHandle: edgeHandle } : {}),
              },
              {
                id: backEdgeId,
                source: newNodeId,
                target: loopId,
              },
            ],
          },
          business: {
            nodes: {
              ...draft.business.nodes,
              [newNodeId]: createDefaultBusinessConfig(kind),
            },
          },
        }

        return {
          ...prev,
          draft: nextDraft,
          past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
          future: [],
          dirty: true,
          selectedNodeIds: [newNodeId],
          selectedEdgeIds: [],
        }
      })
    },
    []
  )

  const deleteEdge = useCallback(
    (edgeId: string) => {
      commit((draft) => {
        if (!draft.canvas.edges.some((edge) => edge.id === edgeId)) return null
        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            edges: draft.canvas.edges.filter((edge) => edge.id !== edgeId),
          },
        }
      })
      setState((prev) => ({
        ...prev,
        selectedEdgeIds: prev.selectedEdgeIds.filter((id) => id !== edgeId),
      }))
    },
    [commit]
  )

  const deleteNode = useCallback(
    (nodeId: string) => {
      commit((draft) => {
        const target = draft.canvas.nodes.find((node) => node.id === nodeId)
        if (!target || target.kind === 'start' || target.kind === 'end') {
          return null
        }
        const incoming = draft.canvas.edges.filter(
          (edge) => edge.target === nodeId
        )
        const outgoing = draft.canvas.edges.filter(
          (edge) => edge.source === nodeId
        )
        const remainingEdges = draft.canvas.edges.filter(
          (edge) => edge.source !== nodeId && edge.target !== nodeId
        )
        // 线性节点删除后自动重新连接前后节点，避免草稿出现无意义断裂
        if (incoming.length === 1 && outgoing.length === 1) {
          const source = incoming[0].source
          const target = outgoing[0].target
          const exists = remainingEdges.some(
            (edge) => edge.source === source && edge.target === target
          )
          if (!exists && source !== target) {
            const edgeIds = new Set(remainingEdges.map((edge) => edge.id))
            remainingEdges.push({
              id: generateEdgeId(source, target, edgeIds),
              source,
              target,
            })
          }
        }
        const nextBusinessNodes = { ...draft.business.nodes }
        delete nextBusinessNodes[nodeId]
        // 循环体子节点随容器删除
        const removedChildIds = new Set<string>([nodeId])
        let changed = true
        while (changed) {
          changed = false
          for (const node of draft.canvas.nodes) {
            if (node.parentId && removedChildIds.has(node.parentId)) {
              if (!removedChildIds.has(node.id)) {
                removedChildIds.add(node.id)
                changed = true
              }
            }
          }
        }
        for (const id of removedChildIds) {
          delete nextBusinessNodes[id]
        }
        const nextEdges = remainingEdges.filter(
          (edge) =>
            !removedChildIds.has(edge.source) && !removedChildIds.has(edge.target)
        )
        return {
          canvas: {
            ...draft.canvas,
            nodes: draft.canvas.nodes.filter(
              (node) => !removedChildIds.has(node.id)
            ),
            edges: nextEdges,
          },
          business: { nodes: nextBusinessNodes },
        }
      })
      setState((prev) => ({
        ...prev,
        selectedNodeIds: prev.selectedNodeIds.filter((id) => id !== nodeId),
      }))
    },
    [commit]
  )

  const deleteSelected = useCallback(() => {
    setState((prev) => {
      const draft = prev.draft
      const protectedIds = new Set(
        draft.canvas.nodes
          .filter((node) => node.kind === 'start' || node.kind === 'end')
          .map((node) => node.id)
      )
      const nodeIds = new Set(
        prev.selectedNodeIds.filter((id) => !protectedIds.has(id))
      )
      const edgeIds = new Set(prev.selectedEdgeIds)
      if (nodeIds.size === 0 && edgeIds.size === 0) return prev

      const removedChildIds = new Set(nodeIds)
      let changed = true
      while (changed) {
        changed = false
        for (const node of draft.canvas.nodes) {
          if (node.parentId && removedChildIds.has(node.parentId)) {
            if (!removedChildIds.has(node.id)) {
              removedChildIds.add(node.id)
              changed = true
            }
          }
        }
      }

      const nextBusinessNodes = { ...draft.business.nodes }
      for (const id of removedChildIds) {
        delete nextBusinessNodes[id]
      }
      const remainingNodes = draft.canvas.nodes.filter(
        (node) => !removedChildIds.has(node.id)
      )
      const remainingNodeIds = new Set(remainingNodes.map((node) => node.id))
      const remainingEdges = draft.canvas.edges.filter(
        (edge) =>
          !edgeIds.has(edge.id) &&
          remainingNodeIds.has(edge.source) &&
          remainingNodeIds.has(edge.target)
      )
      const nextDraft: WorkflowDraftData = {
        canvas: {
          ...draft.canvas,
          nodes: remainingNodes,
          edges: remainingEdges,
        },
        business: { nodes: nextBusinessNodes },
      }
      return {
        ...prev,
        draft: nextDraft,
        past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
        future: [],
        dirty: true,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        nodeRunStatuses: Object.fromEntries(
          Object.entries(prev.nodeRunStatuses).filter(([id]) =>
            remainingNodeIds.has(id)
          )
        ),
      }
    })
  }, [])

  const connectNodes = useCallback(
    (source: string, target: string, sourceHandle?: string) => {
      if (source === target) return
      commit((draft) => {
        const sourceNode = draft.canvas.nodes.find(
          (node) => node.id === source
        )
        const targetNode = draft.canvas.nodes.find(
          (node) => node.id === target
        )
        if (!sourceNode || !targetNode) return null
        const normalizedHandle = sourceHandle ?? undefined
        const duplicate = draft.canvas.edges.some(
          (edge) =>
            edge.source === source &&
            edge.target === target &&
            (edge.sourceHandle ?? undefined) === normalizedHandle
        )
        if (duplicate) return null
        const edgeIds = new Set(draft.canvas.edges.map((edge) => edge.id))

        // 控制流作用域维护：Loop“循环体”端口连线自动把目标节点纳入循环作用域，
        // 循环体内节点继续连线时继承相同 parentId，供可见性分析与编译识别循环体。
        let nextNodes = draft.canvas.nodes
        let nextParentId = targetNode.parentId
        if (sourceNode.kind === 'loop' && normalizedHandle === 'body') {
          nextParentId = source
        } else if (
          sourceNode.parentId &&
          target !== sourceNode.parentId &&
          targetNode.kind !== 'start' &&
          targetNode.kind !== 'end'
        ) {
          nextParentId = sourceNode.parentId
        }
        if (nextParentId !== targetNode.parentId) {
          nextNodes = draft.canvas.nodes.map((node) =>
            node.id === target ? { ...node, parentId: nextParentId } : node
          )
        }

        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            nodes: nextNodes,
            edges: [
              ...draft.canvas.edges,
              {
                id: generateEdgeId(source, target, edgeIds),
                source,
                target,
                ...(normalizedHandle ? { sourceHandle: normalizedHandle } : {}),
              },
            ],
          },
        }
      })
    },
    [commit]
  )

  const copySelected = useCallback(() => {
    const current = stateRef.current
    const clipboard = buildNodeClipboard(current.draft, current.selectedNodeIds)
    if (!clipboard) return
    clipboardRef.current = clipboard
    pasteCountRef.current = 0
  }, [])

  const pasteClipboard = useCallback(() => {
    const clipboard = clipboardRef.current
    if (!clipboard) return
    pasteCountRef.current += 1
    const offset = 32 * pasteCountRef.current
    setState((prev) => insertClipboardNodes(prev, clipboard, offset) ?? prev)
  }, [])

  const duplicateSelected = useCallback(() => {
    setState((prev) => {
      const clipboard = buildNodeClipboard(prev.draft, prev.selectedNodeIds)
      if (!clipboard) return prev
      return insertClipboardNodes(prev, clipboard, 32) ?? prev
    })
  }, [])

  const autoLayout = useCallback(() => {
    setState((prev) => {
      const positions = computeDagreLayout(prev.draft.canvas)
      let changed = false
      const nodes = prev.draft.canvas.nodes.map((node) => {
        const position = positions.get(node.id)
        if (
          !position ||
          (node.position.x === position.x && node.position.y === position.y)
        ) {
          return node
        }
        changed = true
        return { ...node, position }
      })
      const nextDraft: WorkflowDraftData = changed
        ? {
            ...prev.draft,
            canvas: { ...prev.draft.canvas, nodes },
          }
        : prev.draft
      return {
        ...prev,
        draft: nextDraft,
        ...(changed
          ? {
              past: [...prev.past.slice(-(HISTORY_LIMIT - 1)), prev.draft],
              future: [],
              dirty: true,
            }
          : {}),
        fitViewNonce: prev.fitViewNonce + 1,
      }
    })
  }, [])

  const updateNodeLabel = useCallback(
    (nodeId: string, label: string) => {
      commit((draft) => {
        const node = draft.canvas.nodes.find((item) => item.id === nodeId)
        if (!node || node.label === label) return null
        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            nodes: draft.canvas.nodes.map((item) =>
              item.id === nodeId ? { ...item, label } : item
            ),
          },
        }
      })
    },
    [commit]
  )

  const updateNodeConfig = useCallback(
    (nodeId: string, config: BusinessNodeConfig) => {
      commit((draft) => {
        const node = draft.canvas.nodes.find((item) => item.id === nodeId)
        if (!node || node.kind !== config.kind) return null
        let nextCanvas = draft.canvas
        if (config.kind === 'condition') {
          // 删除分支时同步清理该分支对应的连线，避免留下悬空 sourceHandle
          const branchIds = new Set(config.branches.map((branch) => branch.id))
          const edges = draft.canvas.edges.filter(
            (edge) =>
              edge.source !== nodeId ||
              !edge.sourceHandle ||
              branchIds.has(edge.sourceHandle)
          )
          if (edges.length !== draft.canvas.edges.length) {
            nextCanvas = { ...draft.canvas, edges }
          }
        }
        return {
          ...draft,
          canvas: nextCanvas,
          business: {
            nodes: { ...draft.business.nodes, [nodeId]: config },
          },
        }
      })
    },
    [commit]
  )

  const updateStartInputSchema = useCallback(
    (nodeId: string, schema: SchemaField[]) => {
      commit((draft) => {
        const config = draft.business.nodes[nodeId]
        if (!config || config.kind !== 'start') return null
        return {
          ...draft,
          business: {
            nodes: {
              ...draft.business.nodes,
              [nodeId]: { ...config, inputSchema: schema },
            },
          },
        }
      })
    },
    [commit]
  )

  const updateAgentConfig = useCallback(
    (nodeId: string, patch: AgentConfigPatch) => {
      commit((draft) => {
        const config = draft.business.nodes[nodeId]
        if (!config || config.kind !== 'agent') return null
        return {
          ...draft,
          business: {
            nodes: {
              ...draft.business.nodes,
              [nodeId]: { ...config, ...patch },
            },
          },
        }
      })
    },
    [commit]
  )

  const updateNodeOutputSchema = useCallback(
    (nodeId: string, schema: SchemaField[]) => {
      commit((draft) => {
        const config = draft.business.nodes[nodeId]
        if (
          !config ||
          !(
            config.kind === 'agent' ||
            config.kind === 'condition' ||
            config.kind === 'join' ||
            config.kind === 'loop' ||
            config.kind === 'supervisor' ||
            config.kind === 'human'
          )
        ) {
          return null
        }
        return {
          ...draft,
          business: {
            nodes: {
              ...draft.business.nodes,
              [nodeId]: { ...config, outputSchema: schema },
            },
          },
        }
      })
    },
    [commit]
  )

  const updateEndOutputs = useCallback(
    (nodeId: string, outputs: EndOutputMapping[]) => {
      commit((draft) => {
        const config = draft.business.nodes[nodeId]
        if (!config || config.kind !== 'end') return null
        return {
          ...draft,
          business: {
            nodes: {
              ...draft.business.nodes,
              [nodeId]: { ...config, outputs },
            },
          },
        }
      })
    },
    [commit]
  )

  const setNodeRunStatuses = useCallback(
    (statuses: Record<string, NodeRunStatus>) => {
      setState((prev) => ({ ...prev, nodeRunStatuses: statuses }))
    },
    []
  )

  const markSaved = useCallback(() => {
    setState((prev) => ({ ...prev, dirty: false }))
  }, [])

  const undo = useCallback(() => {
    setState((prev) => {
      if (prev.past.length === 0) return prev
      const previous =
        prev.past[prev.past.length - 1]
      const nextDraft = previous
      return {
        ...prev,
        draft: nextDraft,
        past: prev.past.slice(0, -1),
        future: [prev.draft, ...prev.future],
        dirty: true,
        ...sanitizeSelection(prev, nextDraft.canvas),
      }
    })
  }, [])

  const redo = useCallback(() => {
    setState((prev) => {
      if (prev.future.length === 0) return prev
      const nextDraft = prev.future[0]
      return {
        ...prev,
        draft: nextDraft,
        past: [...prev.past, prev.draft],
        future: prev.future.slice(1),
        dirty: true,
        ...sanitizeSelection(prev, nextDraft.canvas),
      }
    })
  }, [])

  const replaceDraft = useCallback(
    (
      nextCanvas: EditorCanvasDocument,
      nextBusiness: WorkbenchBusinessConfig
    ) => {
      setState({
        draft: { canvas: nextCanvas, business: nextBusiness },
        past: [],
        future: [],
        dirty: false,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        nodeRunStatuses: {},
        focusRequest: null,
        fitViewNonce: 0,
      })
    },
    []
  )

  const { canvas, business } = state.draft

  const nodes = useMemo<EditorNode[]>(
    () =>
      canvas.nodes.map((node) => {
        const config = business.nodes[node.id]
        const outputSchema =
          config && 'outputSchema' in config ? config.outputSchema : undefined
        return {
          id: node.id,
          data: { label: node.label, type: node.kind, outputSchema },
        }
      }),
    [canvas.nodes, business]
  )

  const edges = useMemo<EditorEdge[]>(
    () =>
      canvas.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle,
      })),
    [canvas.edges]
  )

  const visibleVariables = useMemo(
    () => computeVariableVisibility(canvas, business),
    [canvas, business]
  )

  const deferredDraft = useDeferredValue(state.draft)

  const liveValidation = useMemo(
    () =>
      validateWorkflowDraft({
        workflowId: workflowId ?? 'draft',
        canvas: deferredDraft.canvas,
        business: deferredDraft.business,
      }),
    [workflowId, deferredDraft]
  )

  const actions = useMemo<WorkflowEditorActions>(
    () => ({
      requestTestStep,
      selectNode,
      selectEdge,
      clearSelection,
      selectAll,
      setSelectionFromFlow,
      focusNode,
      requestFitView,
      moveNode,
      moveNodes,
      addNode,
      addNodeAndConnect,
      insertNodeOnEdge,
      addParallelBranch,
      addNodeToLoop,
      deleteNode,
      deleteEdge,
      deleteSelected,
      connectNodes,
      copySelected,
      pasteClipboard,
      duplicateSelected,
      autoLayout,
      updateNodeLabel,
      updateNodeConfig,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
      setNodeRunStatuses,
      pinNodeSample,
      unpinNodeSample,
      markSaved,
      undo,
      redo,
      replaceDraft,
    }),
    [
      requestTestStep,
      selectNode,
      selectEdge,
      clearSelection,
      selectAll,
      setSelectionFromFlow,
      focusNode,
      requestFitView,
      moveNode,
      moveNodes,
      addNode,
      addNodeAndConnect,
      insertNodeOnEdge,
      addParallelBranch,
      addNodeToLoop,
      deleteNode,
      deleteEdge,
      deleteSelected,
      connectNodes,
      copySelected,
      pasteClipboard,
      duplicateSelected,
      autoLayout,
      updateNodeLabel,
      updateNodeConfig,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
      setNodeRunStatuses,
      pinNodeSample,
      unpinNodeSample,
      markSaved,
      undo,
      redo,
      replaceDraft,
    ]
  )

  const value = useMemo<WorkflowEditorStoreValue>(
    () => ({
      canvas,
      business,
      nodes,
      edges,
      visibleVariables,
      liveValidation,
      selectedNodeId:
        state.selectedNodeIds.length === 1 ? state.selectedNodeIds[0] : null,
      selectedEdgeId:
        state.selectedEdgeIds.length === 1 ? state.selectedEdgeIds[0] : null,
      selectedNodeIds: state.selectedNodeIds,
      selectedEdgeIds: state.selectedEdgeIds,
      hasMultipleSelections:
        state.selectedNodeIds.length + state.selectedEdgeIds.length > 1,
      nodeRunStatuses: state.nodeRunStatuses,
      pinnedSamples,
      dirty: state.dirty,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      focusRequest: state.focusRequest,
      fitViewNonce: state.fitViewNonce,
      testStepRequest,
      ...actions,
    }),
    [
      canvas,
      business,
      nodes,
      edges,
      visibleVariables,
      liveValidation,
      state.selectedNodeIds,
      state.selectedEdgeIds,
      state.nodeRunStatuses,
      pinnedSamples,
      state.dirty,
      state.past.length,
      state.future.length,
      state.focusRequest,
      state.fitViewNonce,
      testStepRequest,
      actions,
    ]
  )

  return (
    <WorkflowEditorActionsContext.Provider value={actions}>
      <WorkflowEditorContext.Provider value={value}>
        {children}
      </WorkflowEditorContext.Provider>
    </WorkflowEditorActionsContext.Provider>
  )
}

export function useOptionalWorkflowEditorActions(): WorkflowEditorActions | null {
  return useContext(WorkflowEditorActionsContext)
}

export function useWorkflowEditorActions(): WorkflowEditorActions {
  const context = useContext(WorkflowEditorActionsContext)
  if (!context) {
    throw new Error(
      'useWorkflowEditorActions must be used within WorkflowEditorProvider'
    )
  }
  return context
}

export function useOptionalWorkflowEditorStore(): WorkflowEditorStoreValue | null {
  return useContext(WorkflowEditorContext)
}

export function useWorkflowEditorStore(): WorkflowEditorStoreValue {
  const context = useContext(WorkflowEditorContext)
  if (!context) {
    throw new Error(
      'useWorkflowEditorStore must be used within WorkflowEditorProvider'
    )
  }
  return context
}

export function useEditorNodes(): EditorNode[] {
  return useWorkflowEditorStore().nodes
}

export function useEditorEdges(): EditorEdge[] {
  return useWorkflowEditorStore().edges
}

export function useSelectedNodeId(): string | null {
  return useWorkflowEditorStore().selectedNodeId
}

export function useVisibleVariables(
  nodeId: string | null | undefined
): VisibleVariable[] {
  const { visibleVariables } = useWorkflowEditorStore()
  if (!nodeId) return []
  return visibleVariables[nodeId] ?? []
}

export function useLoopBodyVariables(
  loopId: string | null | undefined
): VisibleVariable[] {
  const { canvas, business } = useWorkflowEditorStore()
  return useMemo(() => {
    if (!loopId) return []
    return getLoopBodyVariables(canvas, business, loopId)
  }, [canvas, business, loopId])
}

export function useJoinBranchVariables(
  joinId: string | null | undefined
): VisibleVariable[] {
  const { canvas, business } = useWorkflowEditorStore()
  return useMemo(() => {
    if (!joinId) return []
    return getJoinBranchVariables(canvas, business, joinId)
  }, [canvas, business, joinId])
}

export function useConditionBranchVariables(
  conditionId: string | null | undefined,
  branchId: string | null | undefined
): VisibleVariable[] {
  const { canvas, business } = useWorkflowEditorStore()
  return useMemo(() => {
    if (!conditionId || !branchId) return []
    return getConditionBranchVariables(canvas, business, conditionId, branchId)
  }, [canvas, business, conditionId, branchId])
}
