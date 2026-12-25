import type {
  BusinessNodeConfig,
  EditorCanvasDocument,
  WorkflowNodeKind,
} from '@workbench-workflow/contracts'
import type {
  EditorState,
  NodeClipboard,
  PinnedSamplesMap,
  WorkflowDraftData,
} from './editor-types'

export const HISTORY_LIMIT = 50

export const NODE_KIND_LABEL: Record<WorkflowNodeKind, string> = {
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

export function loadPinnedSamples(workflowId?: string): PinnedSamplesMap {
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

export function savePinnedSamples(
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

export function createDefaultBusinessConfig(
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

export function generateNodeId(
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

export function generateEdgeId(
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

/** 创建完整的配对并行结构（并行开始 -> 2 条初始并行分支 -> 并行汇合），兼容底层 FORK_JOIN + JOIN 契约 */
export function buildPairedParallelStructure(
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

export function sanitizeSelection(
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
export function buildNodeClipboard(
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
export function insertClipboardNodes(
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
