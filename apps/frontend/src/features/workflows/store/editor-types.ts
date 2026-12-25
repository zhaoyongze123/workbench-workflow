import type { ReactNode } from 'react'
import type {
  BusinessNodeConfig,
  EditorCanvasDocument,
  EndOutputMapping,
  JsonValue,
  SchemaField,
  VisibleVariable,
  WorkbenchBusinessConfig,
  WorkflowNodeKind,
  WorkflowValidationResult,
} from '@workbench-workflow/contracts'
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

export interface WorkflowDraftData {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}

export interface FocusNodeRequest {
  nodeId: string
  nonce: number
}

export interface EditorState {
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

export interface NodeClipboard {
  nodes: EditorCanvasDocument['nodes']
  edges: EditorCanvasDocument['edges']
  businessNodes: Record<string, BusinessNodeConfig>
}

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

export interface WorkflowEditorStoreValue extends WorkflowEditorActions {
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

export interface WorkflowEditorProviderProps {
  workflowId?: string
  initialCanvas: EditorCanvasDocument
  initialBusiness: WorkbenchBusinessConfig
  children: ReactNode
}
