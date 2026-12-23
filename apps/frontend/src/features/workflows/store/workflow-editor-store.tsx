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
  type EditorCanvasDocument,
  type EndOutputMapping,
  type JsonValue,
  type SchemaField,
  type VisibleVariable,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import type { EditorEdge, EditorNode } from '../types'

export interface AgentConfigPatch {
  agentCode?: string
  instruction?: string
  inputs?: Record<string, JsonValue>
  outputSchema?: SchemaField[]
}

interface WorkflowEditorStoreValue {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  /** 供既有展示组件使用的派生视图 */
  nodes: EditorNode[]
  edges: EditorEdge[]
  visibleVariables: Record<string, VisibleVariable[]>
  selectedNodeId: string | null
  selectNode: (nodeId: string | null) => void
  moveNode: (nodeId: string, position: { x: number; y: number }) => void
  updateNodeLabel: (nodeId: string, label: string) => void
  updateStartInputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateAgentConfig: (nodeId: string, patch: AgentConfigPatch) => void
  updateNodeOutputSchema: (nodeId: string, schema: SchemaField[]) => void
  updateEndOutputs: (nodeId: string, outputs: EndOutputMapping[]) => void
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

/**
 * 工作流编辑器状态：唯一状态源为画布数据 + 业务配置，
 * 可见变量由 contracts 的控制结构数据流分析实时计算，组件不再自行做图可达性推断。
 */
export function WorkflowEditorProvider({
  initialCanvas,
  initialBusiness,
  children,
}: WorkflowEditorProviderProps) {
  const [canvas, setCanvas] = useState<EditorCanvasDocument>(initialCanvas)
  const [business, setBusiness] =
    useState<WorkbenchBusinessConfig>(initialBusiness)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialCanvas.nodes.find((node) => node.kind === 'start')?.id ??
      initialCanvas.nodes[0]?.id ??
      null
  )

  const selectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId)
  }, [])

  const moveNode = useCallback(
    (nodeId: string, position: { x: number; y: number }) => {
      setCanvas((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId ? { ...node, position } : node
        ),
      }))
    },
    []
  )

  const updateNodeLabel = useCallback((nodeId: string, label: string) => {
    setCanvas((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) =>
        node.id === nodeId ? { ...node, label } : node
      ),
    }))
  }, [])

  const updateStartInputSchema = useCallback(
    (nodeId: string, schema: SchemaField[]) => {
      setBusiness((prev) => {
        const config = prev.nodes[nodeId]
        if (!config || config.kind !== 'start') return prev
        return {
          ...prev,
          nodes: {
            ...prev.nodes,
            [nodeId]: { ...config, inputSchema: schema },
          },
        }
      })
    },
    []
  )

  const updateAgentConfig = useCallback(
    (nodeId: string, patch: AgentConfigPatch) => {
      setBusiness((prev) => {
        const config = prev.nodes[nodeId]
        if (!config || config.kind !== 'agent') return prev
        return {
          ...prev,
          nodes: {
            ...prev.nodes,
            [nodeId]: { ...config, ...patch },
          },
        }
      })
    },
    []
  )

  const updateNodeOutputSchema = useCallback(
    (nodeId: string, schema: SchemaField[]) => {
      setBusiness((prev) => {
        const config = prev.nodes[nodeId]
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
          return prev
        }
        return {
          ...prev,
          nodes: {
            ...prev.nodes,
            [nodeId]: { ...config, outputSchema: schema },
          },
        }
      })
    },
    []
  )

  const updateEndOutputs = useCallback(
    (nodeId: string, outputs: EndOutputMapping[]) => {
      setBusiness((prev) => {
        const config = prev.nodes[nodeId]
        if (!config || config.kind !== 'end') return prev
        return {
          ...prev,
          nodes: {
            ...prev.nodes,
            [nodeId]: { ...config, outputs },
          },
        }
      })
    },
    []
  )

  const replaceDraft = useCallback(
    (
      nextCanvas: EditorCanvasDocument,
      nextBusiness: WorkbenchBusinessConfig
    ) => {
      setCanvas(nextCanvas)
      setBusiness(nextBusiness)
    },
    []
  )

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
      selectedNodeId,
      selectNode,
      moveNode,
      updateNodeLabel,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
      replaceDraft,
    }),
    [
      canvas,
      business,
      nodes,
      edges,
      visibleVariables,
      selectedNodeId,
      selectNode,
      moveNode,
      updateNodeLabel,
      updateStartInputSchema,
      updateAgentConfig,
      updateNodeOutputSchema,
      updateEndOutputs,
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
