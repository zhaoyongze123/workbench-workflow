import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  computeVariableVisibility,
  type BusinessNodeConfig,
  type EditorCanvasDocument,
  type EndOutputMapping,
  type JsonValue,
  type SchemaField,
  type VisibleVariable,
  type WorkbenchBusinessConfig,
  type WorkflowNodeKind,
} from '@workbench-workflow/contracts'
import type { EditorEdge, EditorNode } from '../types'

export type NodeRunStatus = 'running' | 'success' | 'error' | 'pending'

export interface AgentConfigPatch {
  agentCode?: string
  instruction?: string
  inputs?: Record<string, JsonValue>
  outputSchema?: SchemaField[]
}

interface WorkflowDraftData {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}

interface EditorState {
  draft: WorkflowDraftData
  past: WorkflowDraftData[]
  future: WorkflowDraftData[]
  dirty: boolean
  selectedNodeIds: string[]
  selectedEdgeIds: string[]
  nodeRunStatuses: Record<string, NodeRunStatus>
}

const HISTORY_LIMIT = 50

interface WorkflowEditorStoreValue {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  /** 供既有展示组件使用的派生视图 */
  nodes: EditorNode[]
  edges: EditorEdge[]
  visibleVariables: Record<string, VisibleVariable[]>
  selectedNodeId: string | null
  selectedEdgeId: string | null
  selectedNodeIds: string[]
  selectedEdgeIds: string[]
  hasMultipleSelections: boolean
  nodeRunStatuses: Record<string, NodeRunStatus>
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  selectNode: (nodeId: string | null) => void
  selectEdge: (edgeId: string | null) => void
  clearSelection: () => void
  setSelectionFromFlow: (nodeIds: string[], edgeIds: string[]) => void
  moveNode: (nodeId: string, position: { x: number; y: number }) => void
  addNode: (
    kind: WorkflowNodeKind,
    position: { x: number; y: number }
  ) => void
  deleteNode: (nodeId: string) => void
  deleteEdge: (edgeId: string) => void
  deleteSelected: () => void
  connectNodes: (source: string, target: string) => void
  updateNodeLabel: (nodeId: string, label: string) => void
  updateNodeConfig: (nodeId: string, config: BusinessNodeConfig) => void
  updateStartInputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateAgentConfig: (nodeId: string, patch: AgentConfigPatch) => void
  updateNodeOutputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateEndOutputs: (nodeId: string, outputs: EndOutputMapping[]) => void
  setNodeRunStatuses: (statuses: Record<string, NodeRunStatus>) => void
  markSaved: () => void
  undo: () => void
  redo: () => void
  replaceDraft: (
    canvas: EditorCanvasDocument,
    business: WorkbenchBusinessConfig
  ) => void
}

const WorkflowEditorContext = createContext<WorkflowEditorStoreValue | null>(
  null
)

interface WorkflowEditorProviderProps {
  initialCanvas: EditorCanvasDocument
  initialBusiness: WorkbenchBusinessConfig
  children: ReactNode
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
            label: '分支 1',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'workflowInput', path: [] },
                  operator: 'isNotEmpty',
                },
              ],
            },
          },
        ],
      }
    case 'parallel':
      return { kind: 'parallel' }
    case 'join':
      return { kind: 'join', waitFor: 'all', outputSchema: [] }
    case 'loop':
      return {
        kind: 'loop',
        mode: 'condition',
        condition: '(function () { return false; })()',
        maxIterations: 3,
        outputSchema: [],
      }
    case 'supervisor':
      return {
        kind: 'supervisor',
        goal: '',
        allowedAgents: [''],
        maxSteps: 3,
        outputSchema: [],
      }
    case 'human':
      return {
        kind: 'human',
        title: '人工确认',
        description: '',
        assigneeRoles: ['待填写'],
        outputSchema: [],
      }
    case 'start':
      return { kind: 'start', inputSchema: [] }
    case 'end':
      return { kind: 'end', outputs: [] }
  }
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

/**
 * 工作流编辑器状态：唯一状态源为画布数据 + 业务配置。
 * 可见变量由 contracts 的控制结构数据流分析实时计算；
 * 历史记录（撤销/重做）保存整份草稿快照，不额外维护竞争状态。
 */
export function WorkflowEditorProvider({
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
  }))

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

  const moveNode = useCallback(
    (nodeId: string, position: { x: number; y: number }) => {
      commit((draft) => {
        const node = draft.canvas.nodes.find((item) => item.id === nodeId)
        if (
          !node ||
          (node.position.x === position.x && node.position.y === position.y)
        ) {
          return null
        }
        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            nodes: draft.canvas.nodes.map((item) =>
              item.id === nodeId ? { ...item, position } : item
            ),
          },
        }
      })
    },
    [commit]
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
        const existingIds = new Set(draft.canvas.nodes.map((node) => node.id))
        const id = generateNodeId(kind, existingIds)
        const kindLabel: Record<WorkflowNodeKind, string> = {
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
        const nextDraft: WorkflowDraftData = {
          canvas: {
            ...draft.canvas,
            nodes: [
              ...draft.canvas.nodes,
              {
                id,
                kind,
                label: `${kindLabel[kind]} ${draft.canvas.nodes.length + 1}`,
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
        if (!target) return null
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
      const nodeIds = new Set(prev.selectedNodeIds)
      const edgeIds = new Set(prev.selectedEdgeIds)
      if (nodeIds.size === 0 && edgeIds.size === 0) return prev

      const draft = prev.draft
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
    (source: string, target: string) => {
      if (source === target) return
      commit((draft) => {
        const sourceNode = draft.canvas.nodes.find(
          (node) => node.id === source
        )
        const targetNode = draft.canvas.nodes.find(
          (node) => node.id === target
        )
        if (!sourceNode || !targetNode) return null
        const duplicate = draft.canvas.edges.some(
          (edge) => edge.source === source && edge.target === target
        )
        if (duplicate) return null
        const edgeIds = new Set(draft.canvas.edges.map((edge) => edge.id))
        return {
          ...draft,
          canvas: {
            ...draft.canvas,
            edges: [
              ...draft.canvas.edges,
              {
                id: generateEdgeId(source, target, edgeIds),
                source,
                target,
              },
            ],
          },
        }
      })
    },
    [commit]
  )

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
        return {
          ...draft,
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

  const value = useMemo<WorkflowEditorStoreValue>(
    () => ({
      canvas,
      business,
      nodes,
      edges,
      visibleVariables,
      selectedNodeId:
        state.selectedNodeIds.length === 1 ? state.selectedNodeIds[0] : null,
      selectedEdgeId:
        state.selectedEdgeIds.length === 1 ? state.selectedEdgeIds[0] : null,
      selectedNodeIds: state.selectedNodeIds,
      selectedEdgeIds: state.selectedEdgeIds,
      hasMultipleSelections:
        state.selectedNodeIds.length + state.selectedEdgeIds.length > 1,
      nodeRunStatuses: state.nodeRunStatuses,
      dirty: state.dirty,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      selectNode,
      selectEdge,
      clearSelection,
      setSelectionFromFlow,
      moveNode,
      addNode,
      deleteNode,
      deleteEdge,
      deleteSelected,
      connectNodes,
      updateNodeLabel,
      updateNodeConfig,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
      setNodeRunStatuses,
      markSaved,
      undo,
      redo,
      replaceDraft,
    }),
    [
      canvas,
      business,
      nodes,
      edges,
      visibleVariables,
      state.selectedNodeIds,
      state.selectedEdgeIds,
      state.nodeRunStatuses,
      state.dirty,
      state.past.length,
      state.future.length,
      selectNode,
      selectEdge,
      clearSelection,
      setSelectionFromFlow,
      moveNode,
      addNode,
      deleteNode,
      deleteEdge,
      deleteSelected,
      connectNodes,
      updateNodeLabel,
      updateNodeConfig,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
      setNodeRunStatuses,
      markSaved,
      undo,
      redo,
      replaceDraft,
    ]
  )

  return (
    <WorkflowEditorContext.Provider value={value}>
      {children}
    </WorkflowEditorContext.Provider>
  )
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
