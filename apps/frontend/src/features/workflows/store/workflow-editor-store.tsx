import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  computeVariableVisibility,
  getConditionBranchVariables,
  getJoinBranchVariables,
  getLoopBodyVariables,
  isBusinessIdentifierField,
  validateWorkflowDraft,
  type BusinessNodeConfig,
  type EditorCanvasDocument,
  type EndOutputMapping,
  type SchemaField,
  type VisibleVariable,
  type WorkbenchBusinessConfig,
  type WorkflowNodeKind,
} from '@workbench-workflow/contracts'
import {
  DEFAULT_NODE_WIDTH,
  LOOP_HEADER_HEIGHT,
  LOOP_PADDING_X,
  computeDagreLayout,
} from '../lib/dagre-layout'
import { findPairedJoinForParallel } from '../lib/data-flow'
import type { EditorEdge, EditorNode } from '../types'
import {
  HISTORY_LIMIT,
  NODE_KIND_LABEL,
  buildNodeClipboard,
  buildPairedParallelStructure,
  createDefaultBusinessConfig,
  generateEdgeId,
  generateNodeId,
  insertClipboardNodes,
  loadPinnedSamples,
  sanitizeSelection,
  savePinnedSamples,
} from './editor-graph-helpers'
import type {
  AgentConfigPatch,
  EditorState,
  FocusNodeRequest,
  NodeClipboard,
  NodeRunStatus,
  PinnedSamplesMap,
  WorkflowDraftData,
  WorkflowEditorActions,
  WorkflowEditorProviderProps,
  WorkflowEditorStoreValue,
} from './editor-types'

export type {
  AgentConfigPatch,
  FocusNodeRequest,
  NodeRunStatus,
  PinnedSamplesMap,
  WorkflowEditorActions,
}

const WorkflowEditorContext = createContext<WorkflowEditorStoreValue | null>(
  null
)
const WorkflowEditorActionsContext =
  createContext<WorkflowEditorActions | null>(null)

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
        // 新字段按稳定 ID 跟随改名。旧字段没有 ID，删除时不能把标识转给后一项。
        const index = config.inputSchema.findIndex(
          (field) => field.name === config.businessIdentifierField
        )
        const previous = config.inputSchema[index]
        const current = previous?.id
          ? schema.find((field) => field.id === previous.id)
          : schema.length === config.inputSchema.length
            ? schema[index]
            : schema.find((field) => field.name === config.businessIdentifierField)
        const businessIdentifierField =
          current && isBusinessIdentifierField(current) ? current.name : undefined
        return {
          ...draft,
          business: {
            nodes: {
              ...draft.business.nodes,
              [nodeId]: { ...config, inputSchema: schema, businessIdentifierField },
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
