import dagre from '@dagrejs/dagre'
import type { EditorCanvasDocument } from '@workbench-workflow/contracts'

export const DEFAULT_NODE_WIDTH = 240
export const DEFAULT_NODE_HEIGHT = 82
export const LOOP_EMPTY_WIDTH = 340
export const LOOP_EMPTY_HEIGHT = 172
export const LOOP_HEADER_HEIGHT = 56
export const LOOP_PADDING_X = 32
export const LOOP_PADDING_BOTTOM = 36

export interface NodeBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * 计算每个 Loop 节点的可视化子画布外框（基于其子节点绝对坐标，或空循环时的默认尺寸）。
 * 保证 canvas.nodes 中始终保留标准绝对坐标，兼容后端编译与已有快照。
 */
export function computeLoopContainerBounds(
  canvas: EditorCanvasDocument
): Map<string, NodeBounds> {
  const result = new Map<string, NodeBounds>()
  const childrenByLoop = new Map<string, EditorCanvasDocument['nodes']>()

  for (const node of canvas.nodes) {
    if (node.parentId) {
      const list = childrenByLoop.get(node.parentId) ?? []
      list.push(node)
      childrenByLoop.set(node.parentId, list)
    }
  }

  for (const node of canvas.nodes) {
    if (node.kind !== 'loop') continue
    const children = childrenByLoop.get(node.id) ?? []
    if (children.length === 0) {
      result.set(node.id, {
        x: node.position.x,
        y: node.position.y,
        width: LOOP_EMPTY_WIDTH,
        height: LOOP_EMPTY_HEIGHT,
      })
      continue
    }

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const child of children) {
      minX = Math.min(minX, child.position.x)
      minY = Math.min(minY, child.position.y)
      maxX = Math.max(maxX, child.position.x + DEFAULT_NODE_WIDTH)
      maxY = Math.max(maxY, child.position.y + DEFAULT_NODE_HEIGHT)
    }

    const boxX = Math.min(node.position.x, minX - LOOP_PADDING_X)
    const boxY = Math.min(node.position.y, minY - LOOP_HEADER_HEIGHT - 20)
    const boxRight = Math.max(
      boxX + LOOP_EMPTY_WIDTH,
      maxX + LOOP_PADDING_X
    )
    const boxBottom = Math.max(
      boxY + LOOP_EMPTY_HEIGHT,
      maxY + LOOP_PADDING_BOTTOM
    )

    result.set(node.id, {
      x: Math.round(boxX),
      y: Math.round(boxY),
      width: Math.round(boxRight - boxX),
      height: Math.round(boxBottom - boxY),
    })
  }

  return result
}

function layoutGraphSubset(
  nodes: Array<{ id: string; width: number; height: number }>,
  edges: Array<{ source: string; target: string }>,
  options: { ranksep: number; nodesep: number }
): Map<string, { x: number; y: number }> {
  const graph = new dagre.graphlib.Graph()
  graph.setDefaultEdgeLabel(() => ({}))
  graph.setGraph({
    rankdir: 'LR',
    ranksep: options.ranksep,
    nodesep: options.nodesep,
    marginx: 24,
    marginy: 24,
  })

  const idSet = new Set<string>()
  for (const node of nodes) {
    idSet.add(node.id)
    graph.setNode(node.id, { width: node.width, height: node.height })
  }

  for (const edge of edges) {
    if (
      edge.source !== edge.target &&
      idSet.has(edge.source) &&
      idSet.has(edge.target)
    ) {
      graph.setEdge(edge.source, edge.target)
    }
  }

  dagre.layout(graph)

  const positions = new Map<string, { x: number; y: number }>()
  for (const node of nodes) {
    const pos = graph.node(node.id)
    if (pos) {
      positions.set(node.id, {
        x: Math.round(pos.x - node.width / 2),
        y: Math.round(pos.y - node.height / 2),
      })
    }
  }
  return positions
}

/**
 * 基于 Dagre 的自动规整排版：
 * 1) 先独立排布每个 Loop 子画布内部的节点，得到紧凑的容器尺寸；
 * 2) 再将顶层节点与各 Loop 容器整体进行 LR 层次排版；
 * 3) 最后把 Loop 内部节点的相对坐标还原为画布绝对坐标。
 */
export function computeDagreLayout(
  canvas: EditorCanvasDocument
): Map<string, { x: number; y: number }> {
  if (canvas.nodes.length === 0) {
    return new Map()
  }

  const loopIds = new Set(
    canvas.nodes.filter((n) => n.kind === 'loop').map((n) => n.id)
  )
  const childrenByLoop = new Map<string, EditorCanvasDocument['nodes']>()
  for (const node of canvas.nodes) {
    if (node.parentId && loopIds.has(node.parentId)) {
      const list = childrenByLoop.get(node.parentId) ?? []
      list.push(node)
      childrenByLoop.set(node.parentId, list)
    }
  }

  // 第一步：排版每个循环内部子节点，计算循环子画布所需尺寸与相对偏移
  const loopSizeMap = new Map<string, { width: number; height: number }>()
  const loopChildRelativePos = new Map<
    string,
    Map<string, { x: number; y: number }>
  >()

  for (const loopId of loopIds) {
    const children = childrenByLoop.get(loopId) ?? []
    if (children.length === 0) {
      loopSizeMap.set(loopId, {
        width: LOOP_EMPTY_WIDTH,
        height: LOOP_EMPTY_HEIGHT,
      })
      continue
    }

    const childIds = new Set(children.map((c) => c.id))
    const internalEdges = canvas.edges.filter(
      (e) => childIds.has(e.source) && childIds.has(e.target)
    )
    const laidOut = layoutGraphSubset(
      children.map((c) => ({
        id: c.id,
        width: DEFAULT_NODE_WIDTH,
        height: DEFAULT_NODE_HEIGHT,
      })),
      internalEdges,
      { ranksep: 64, nodesep: 40 }
    )

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const child of children) {
      const p = laidOut.get(child.id) ?? { x: 0, y: 0 }
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x + DEFAULT_NODE_WIDTH)
      maxY = Math.max(maxY, p.y + DEFAULT_NODE_HEIGHT)
    }

    const relMap = new Map<string, { x: number; y: number }>()
    for (const child of children) {
      const p = laidOut.get(child.id) ?? { x: 0, y: 0 }
      relMap.set(child.id, {
        x: Math.round(p.x - minX + LOOP_PADDING_X),
        y: Math.round(p.y - minY + LOOP_HEADER_HEIGHT + 16),
      })
    }

    const contentWidth = Math.max(
      LOOP_EMPTY_WIDTH,
      maxX - minX + LOOP_PADDING_X * 2
    )
    const contentHeight = Math.max(
      LOOP_EMPTY_HEIGHT,
      maxY - minY + LOOP_HEADER_HEIGHT + 16 + LOOP_PADDING_BOTTOM
    )
    loopSizeMap.set(loopId, {
      width: Math.round(contentWidth),
      height: Math.round(contentHeight),
    })
    loopChildRelativePos.set(loopId, relMap)
  }

  // 第二步：顶层图排版（不含循环体内部子节点）
  const topLevelNodes = canvas.nodes.filter(
    (node) => !node.parentId || !loopIds.has(node.parentId)
  )
  const topLevelIds = new Set(topLevelNodes.map((n) => n.id))
  const topLevelEdges = canvas.edges.filter(
    (edge) => topLevelIds.has(edge.source) && topLevelIds.has(edge.target)
  )

  const topPositions = layoutGraphSubset(
    topLevelNodes.map((node) => {
      const loopSize = loopSizeMap.get(node.id)
      return {
        id: node.id,
        width: loopSize?.width ?? DEFAULT_NODE_WIDTH,
        height: loopSize?.height ?? DEFAULT_NODE_HEIGHT,
      }
    }),
    topLevelEdges,
    { ranksep: 88, nodesep: 56 }
  )

  // 第三步：合并顶层与循环体内子节点的绝对坐标
  const finalPositions = new Map<string, { x: number; y: number }>(topPositions)
  for (const [loopId, relMap] of loopChildRelativePos) {
    const loopOrigin = topPositions.get(loopId) ?? { x: 0, y: 0 }
    for (const [childId, rel] of relMap) {
      finalPositions.set(childId, {
        x: loopOrigin.x + rel.x,
        y: loopOrigin.y + rel.y,
      })
    }
  }

  return finalPositions
}
