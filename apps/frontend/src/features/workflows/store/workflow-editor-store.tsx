import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { EditorEdge, EditorNode, SchemaField } from '../types'

interface WorkflowEditorStoreValue {
  nodes: EditorNode[]
  edges: EditorEdge[]
  selectedNodeId: string | null
  selectNode: (nodeId: string | null) => void
  updateNodeOutputSchema: (nodeId: string, schema: SchemaField[]) => void
}

const WorkflowEditorContext = createContext<WorkflowEditorStoreValue | null>(
  null
)

interface WorkflowEditorProviderProps {
  initialNodes: EditorNode[]
  initialEdges?: EditorEdge[]
  children: ReactNode
}

/**
 * 工作流编辑器本地状态。
 * Spike 阶段用 React Context 替代模板中的 Jotai + api-client，
 * 后续接入后端草稿 API 时替换持久化实现，不改变组件用法。
 */
export function WorkflowEditorProvider({
  initialNodes,
  initialEdges = [],
  children,
}: WorkflowEditorProviderProps) {
  const [nodes, setNodes] = useState<EditorNode[]>(initialNodes)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialNodes[0]?.id ?? null
  )

  const selectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId)
  }, [])

  const updateNodeOutputSchema = useCallback(
    (nodeId: string, schema: SchemaField[]) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId
            ? { ...node, data: { ...node.data, outputSchema: schema } }
            : node
        )
      )
    },
    []
  )

  const value = useMemo<WorkflowEditorStoreValue>(
    () => ({
      nodes,
      edges: initialEdges,
      selectedNodeId,
      selectNode,
      updateNodeOutputSchema,
    }),
    [nodes, initialEdges, selectedNodeId, selectNode, updateNodeOutputSchema]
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
